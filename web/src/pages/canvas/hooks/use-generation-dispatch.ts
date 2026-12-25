import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { App } from "antd";
import { useTranslation } from "react-i18next";
import { nanoid } from "nanoid";

import { requestEdit, requestGeneration, requestImageQuestion } from "@/services/api/image";
import { scrubPresentedErrorText } from "@/services/api/request";
import { requestAudioGeneration, storeGeneratedAudio } from "@/services/api/audio";
import { createVideoGenerationTask, isVideoSubmissionUnknown, isVideoTaskFailed, isVideoTaskLost, storeGeneratedVideo, waitForVideoGenerationTask } from "@/services/api/video";
import { uploadImage } from "@/services/image-storage";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { buildNodeGenerationContext, buildNodeResponseMessages, hydrateNodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import type { CanvasNodeGenerationMode, CanvasNodeGenerateOptions } from "@/components/canvas/canvas-node-prompt-panel";
import { declaredReferenceLimit } from "@/lib/canvas/reference-limit";
import { audioMetadata, buildAudioGenerationMetadata, buildImageGenerationMetadata, imageMetadata } from "@/lib/canvas/canvas-node-factory";
import {
    NODE_STATUS_ERROR,
    NODE_STATUS_IDLE,
    NODE_STATUS_LOADING,
    NODE_STATUS_SUCCESS,
    applyGeneratedVideo,
    buildGenerationConfig,
    findRetrySourceNode,
    generationReferenceUrls,
    getGenerationCount,
    hasResumableVideoTask,
    isGenerationCanceled,
    resolveMetadataReferences,
    sourceNodeReferenceImages,
} from "@/lib/canvas/canvas-generation-helpers";
import { buildInputFingerprintParts, computeInputFingerprint } from "@/lib/canvas/input-fingerprint";
import { fitNodeSize, nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { registerGenerationControls } from "@/lib/canvas/generation-controls";
import { acquireGenerationSlot, cancelQueuedGeneration, releaseGenerationSlot } from "@/lib/canvas/generation-scheduler";
import { planParallelVideoGeneration } from "@/lib/canvas/video-generation-params";
import { applyStackSlot, createStackSlots } from "@/lib/canvas/result-stack";
import { appendTextVersion } from "@/lib/canvas/text-node-appearance";
import { generationCanceledNoteKey, generationStopCopyKeys, resolveGenerationStopPhase } from "@/lib/canvas/generation-stop-copy";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { decodeChannelModel, resolveModelChannel, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { useGenerationTaskStore, type GenerationTaskOrigin, type GenerationTaskRecord } from "@/stores/use-generation-task-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeImage, type CanvasNodeText } from "@/types/canvas";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";

type CanvasGenerationRequest = {
    targetNodeId: string;
    originNodeId: string;
    runningNodeId: string;
    controller: AbortController;
};

function findActiveGenerationTask(nodeId: string) {
    return useGenerationTaskStore.getState().tasks.find((task) => task.nodeId === nodeId && (task.status === "running" || task.status === "queued"));
}

function finishBoundGenerationTask(node: CanvasNodeData, patch: Partial<GenerationTaskRecord>) {
    const taskStore = useGenerationTaskStore.getState();
    const task = (node.metadata?.taskId ? taskStore.tasks.find((item) => item.id === node.metadata?.taskId) : undefined) || findActiveGenerationTask(node.id);
    if (task && (task.status === "running" || task.status === "queued")) taskStore.finishTask(task.id, patch);
}

type GenerateNodeFn = (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, origin?: GenerationTaskOrigin, options?: CanvasNodeGenerateOptions) => Promise<void>;

type GenerationDispatchParams = {
    projectId: string;
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    effectiveConfig: ReturnType<typeof useEffectiveConfig>;
    isAiConfigReady: (config: AiConfig, model: string) => boolean;
    openConfigDialog: (shouldPromptContinue?: boolean) => void;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setConnections: Dispatch<SetStateAction<CanvasConnection[]>>;
    setRunningNodeId: Dispatch<SetStateAction<string | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setExpandedBatchNodeIds: Dispatch<SetStateAction<Set<string>>>;
    generateNodeRef: MutableRefObject<GenerateNodeFn | null>;
};

// Canvas generation dispatch: node generation, retry, video task adoption polling, stop/cancel
// plumbing, and the task-center controls registration. Every new submission registers its task
// as "queued" and passes through the generation scheduler (see generation-scheduler.ts) before
// issuing upstream requests; adoption polling of already-submitted video tasks is exempt.
export function useGenerationDispatch(params: GenerationDispatchParams) {
    const { projectId, nodesRef, connectionsRef, effectiveConfig, isAiConfigReady, openConfigDialog, setNodes, setConnections, setRunningNodeId, setDialogNodeId, setSelectedNodeIds, setSelectedConnectionId, setExpandedBatchNodeIds, generateNodeRef } = params;
    const { message, modal } = App.useApp();
    const { t } = useTranslation();
    const generationRequestsRef = useRef(new Map<string, CanvasGenerationRequest>());
    const videoPollIdsRef = useRef(new Set<string>());

    // registryKey 与 targetNodeId 分离：堆叠槽位多请求同挂一个根节点，键用 root:slot，
    // targetNodeId 仍是根节点 id，停止/任务中心按节点匹配不受影响。
    const startGenerationRequest = useCallback((targetNodeId: string, originNodeId: string, runningId = originNodeId, controller = new AbortController(), registryKey = targetNodeId) => {
        const previous = generationRequestsRef.current.get(registryKey);
        if (previous?.controller !== controller) previous?.controller.abort();
        generationRequestsRef.current.set(registryKey, { targetNodeId, originNodeId, runningNodeId: runningId, controller });
        return controller;
    }, []);

    const finishGenerationRequest = useCallback((targetNodeId: string, controller: AbortController, registryKey = targetNodeId) => {
        const request = generationRequestsRef.current.get(registryKey);
        if (request?.controller === controller) generationRequestsRef.current.delete(registryKey);
    }, []);

    const completeVideoNodeTask = useCallback(
        async (nodeId: string, config: Parameters<typeof buildGenerationConfig>[0], prompt: string, images: Parameters<typeof createVideoGenerationTask>[2], signal: AbortSignal, extra: CanvasNodeData["metadata"] = {}, videos: ReferenceVideo[] = [], audios: ReferenceAudio[] = [], slot?: { slotId: string; taskRecordId: string }) => {
            const task = await createVideoGenerationTask(config, prompt, images, { signal, videos, audios });
            if (task.provider !== "plugin") {
                // 堆叠槽位各自记上游任务 ID（节点级 videoTaskId 镜像主槽位，见 result-stack）。
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === nodeId
                            ? slot
                                ? applyStackSlot({ ...item, metadata: { ...item.metadata, videoTaskProvider: task.provider === "gemini" ? "gemini" : "openai", model: config.model } }, slot.slotId, { videoTaskId: task.id })
                                : { ...item, metadata: { ...item.metadata, videoTaskId: task.id, videoTaskProvider: task.provider === "gemini" ? "gemini" : "openai", model: config.model } }
                            : item,
                    ),
                );
                const activeTask = slot ? useGenerationTaskStore.getState().tasks.find((item) => item.id === slot.taskRecordId) : findActiveGenerationTask(nodeId);
                if (activeTask) useGenerationTaskStore.getState().upsertTask({ id: activeTask.id, upstreamTaskId: task.id });
            }
            const video = await storeGeneratedVideo(await waitForVideoGenerationTask(config, task, { signal }));
            // B2：下载落盘即登记 storageKey（不等整批结束），刷新后只做关联不重查。
            const boundTask = slot ? useGenerationTaskStore.getState().tasks.find((item) => item.id === slot.taskRecordId) : findActiveGenerationTask(nodeId);
            if (boundTask) useGenerationTaskStore.getState().upsertTask({ id: boundTask.id, storageKey: video.storageKey, upstreamTaskId: task.provider === "plugin" ? boundTask.upstreamTaskId : task.id });
            // seed 留痕与图像同口径：记当次实际带上的值（留空 = 随机、不可复现，故不记）。
            setNodes((prev) =>
                prev.map((item) => {
                    if (item.id !== nodeId) return item;
                    if (!slot) return applyGeneratedVideo(item, video, { prompt, model: config.model, ...(config.seed?.trim() ? { seed: config.seed.trim() } : {}), ...extra });
                    const withExtra = { ...item, metadata: { ...item.metadata, prompt, model: config.model, ...extra } };
                    return applyStackSlot(withExtra, slot.slotId, { status: NODE_STATUS_SUCCESS, content: video.url, storageKey: video.storageKey, mimeType: video.mimeType || "video/mp4", bytes: video.bytes, durationMs: video.durationMs, naturalWidth: video.width, naturalHeight: video.height, errorDetails: undefined });
                }),
            );
        },
        [],
    );

    // B2：按候选续查已受理任务。slotId 给定时只查该槽（主槽已成功也不挡备槽），
    // 去重键含节点+槽+上游 ID，重复挂载/切项目不重复轮询；原渠道对不上时等待配置，
    // 不换另一渠道查。未提交/待核实候选不在这里自动重发（见 video-recovery）。
    const pollVideoNodeTask = useCallback(
        async (node: CanvasNodeData, silent = false, recovery?: { slotId?: string; upstreamTaskId?: string; taskId?: string; channelId?: string }) => {
            const slot = recovery?.slotId ? node.metadata?.videos?.find((item) => item.id === recovery.slotId) : undefined;
            const taskId = recovery?.upstreamTaskId || slot?.videoTaskId || node.metadata?.videoTaskId;
            const slotStored = slot ? Boolean(slot.storageKey && slot.content) : Boolean(node.metadata?.content);
            if (!taskId || slotStored) return;
            const pollKey = `${node.id}:${recovery?.slotId || "primary"}:${taskId}`;
            if (videoPollIdsRef.current.has(pollKey)) return;
            if (!recovery?.slotId && generationRequestsRef.current.has(node.id)) return;
            videoPollIdsRef.current.add(pollKey);
            let controller: AbortController | undefined;
            const finishRecoveryTask = (patch: Partial<GenerationTaskRecord>) => {
                const store = useGenerationTaskStore.getState();
                const task = (recovery?.taskId ? store.tasks.find((item) => item.id === recovery.taskId) : undefined)
                    || store.tasks.find((item) => item.nodeId === node.id && item.upstreamTaskId === taskId && (item.status === "running" || item.status === "queued" || item.status === "submission_unknown"));
                if (task) store.finishTask(task.id, patch);
                else if (!recovery?.slotId) finishBoundGenerationTask(node, patch);
            };
            try {
                const generationConfig = buildGenerationConfig(effectiveConfig, node, "video");
                const currentChannelId = resolveModelChannel(effectiveConfig, generationConfig.model)?.id;
                if (recovery?.channelId && currentChannelId !== recovery.channelId) {
                    if (!silent) message.warning(t("canvas.generation.recoveryChannelMismatch", { defaultValue: "该候选原渠道当前不可用，已保留上游任务 ID，等待原渠道配置恢复后再续查，不会换渠道查询" }));
                    return;
                }
                if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                    if (!silent) openConfigDialog(true);
                    return;
                }
                setRunningNodeId(node.id);
                if (recovery?.slotId) {
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? applyStackSlot(item, recovery.slotId!, { status: NODE_STATUS_LOADING, errorDetails: undefined }) : item)));
                } else {
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } } : item)));
                }
                controller = startGenerationRequest(node.id, node.id, node.id, new AbortController(), pollKey);
                const video = await storeGeneratedVideo(await waitForVideoGenerationTask(generationConfig, { id: taskId, provider: node.metadata?.videoTaskProvider === "gemini" ? "gemini" : "openai", model: generationConfig.model }, { signal: controller.signal }));
                setNodes((prev) =>
                    prev.map((item) => {
                        if (item.id !== node.id) return item;
                        // 迟到响应只回绑原槽：槽已被删则 applyStackSlot 原样返回，不串到其他候选。
                        if (recovery?.slotId) return applyStackSlot(item, recovery.slotId, { status: NODE_STATUS_SUCCESS, content: video.url, storageKey: video.storageKey, mimeType: video.mimeType || "video/mp4", bytes: video.bytes, durationMs: video.durationMs, naturalWidth: video.width, naturalHeight: video.height, errorDetails: undefined });
                        return applyGeneratedVideo(item, video, {
                            prompt: item.metadata?.prompt,
                            model: generationConfig.model,
                            size: generationConfig.size,
                            seconds: generationConfig.videoSeconds,
                            vquality: generationConfig.vquality,
                            generateAudio: generationConfig.videoGenerateAudio,
                            watermark: generationConfig.videoWatermark,
                            videoMode: generationConfig.videoMode,
                            ...(generationConfig.seed?.trim() ? { seed: generationConfig.seed.trim() } : {}),
                        });
                    }),
                );
                finishRecoveryTask({ status: "succeeded", storageKey: video.storageKey });
            } catch (error) {
                if (isGenerationCanceled(error)) {
                    finishRecoveryTask({ status: "cancelled" });
                    return;
                }
                const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                finishRecoveryTask({ status: "failed", error: errorDetails });
                message.error(errorDetails);
                setNodes((prev) =>
                    prev.map((item) => {
                        if (item.id !== node.id) return item;
                        if (recovery?.slotId) return applyStackSlot(item, recovery.slotId, { status: NODE_STATUS_ERROR, errorDetails, ...(isVideoTaskFailed(error) || isVideoTaskLost(error) ? { videoTaskId: undefined } : {}) });
                        return {
                            ...item,
                            metadata: {
                                ...item.metadata,
                                status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                errorDetails: item.metadata?.content ? undefined : errorDetails,
                                ...(isVideoTaskFailed(error) || isVideoTaskLost(error) ? { videoTaskId: undefined } : {}),
                            },
                        };
                    }),
                );
            } finally {
                videoPollIdsRef.current.delete(pollKey);
                if (controller) {
                    finishGenerationRequest(node.id, controller, pollKey);
                    setRunningNodeId((current) => (current === node.id ? null : current));
                }
            }
        },
        [effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, startGenerationRequest, t],
    );

    const stopGenerationByRunningId = useCallback((runningId: string) => {
        const affectedNodeIds = new Set<string>();
        generationRequestsRef.current.forEach((request, registryKey) => {
            if (request.runningNodeId !== runningId) return;
            request.controller.abort();
            generationRequestsRef.current.delete(registryKey);
            affectedNodeIds.add(request.targetNodeId);
            affectedNodeIds.add(request.originNodeId);
        });
        setRunningNodeId((current) => (current === runningId ? null : current));
        if (!affectedNodeIds.size) return;
        // Mark bound tasks cancelled, with the note matching how far each task got (see
        // generation-stop-copy): a queued task never submitted anything, so its record and its
        // loading slots say no generation was started and nothing is charged; a running non-video
        // task only detaches the local wait and may still charge upstream. Aborting a queued
        // task's controller rejects its scheduler wait (see generation-scheduler).
        const taskStore = useGenerationTaskStore.getState();
        const boundTasks = taskStore.tasks.filter((task) => (task.status === "running" || task.status === "queued") && task.nodeId && affectedNodeIds.has(task.nodeId));
        boundTasks.forEach((task) => {
            const noteKey = generationCanceledNoteKey(task);
            taskStore.finishTask(task.id, { status: "cancelled", ...(noteKey ? { error: t(noteKey) } : {}) });
        });
        // Slot note per node; a running task's upstream note wins over a queued note on the same
        // node, and nodes without a bound active task keep the honest upstream fallback.
        const noteKeyByNodeId = new Map<string, string>();
        boundTasks.forEach((task) => {
            if (!task.nodeId) return;
            const noteKey = generationCanceledNoteKey(task) ?? "canvas.generation.canceledUpstreamNote";
            if (noteKeyByNodeId.get(task.nodeId) !== "canvas.generation.canceledUpstreamNote") noteKeyByNodeId.set(task.nodeId, noteKey);
        });
        // Task-center queued cancel settles the record inside cancelQueuedGeneration before this
        // runs, so the task is already cancelled with no note. Recover that case through the
        // node's own taskId binding (still-loading node, record bound to this node, non-video,
        // no note recorded): it never left the queue, so label slots and backfill the record
        // with the queued note instead of the false upstream-billing fallback.
        affectedNodeIds.forEach((nodeId) => {
            if (noteKeyByNodeId.has(nodeId)) return;
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node || node.metadata?.status !== NODE_STATUS_LOADING || !node.metadata.taskId) return;
            const task = taskStore.tasks.find((item) => item.id === node.metadata?.taskId);
            if (!task || task.nodeId !== nodeId || task.status !== "cancelled" || task.kind === "video" || task.error) return;
            const noteKey = generationCanceledNoteKey({ status: "queued", kind: task.kind })!;
            noteKeyByNodeId.set(nodeId, noteKey);
            taskStore.finishTask(task.id, { status: "cancelled", error: t(noteKey) });
        });
        setNodes((prev) =>
            prev.map((node) => {
                if (!affectedNodeIds.has(node.id) || node.metadata?.status !== NODE_STATUS_LOADING) return node;
                const note = t(noteKeyByNodeId.get(node.id) ?? "canvas.generation.canceledUpstreamNote");
                return {
                    ...node,
                    metadata: {
                        ...node.metadata,
                        status: NODE_STATUS_IDLE,
                        errorDetails: undefined,
                        images: node.metadata.images?.map((image) => (image.status === NODE_STATUS_LOADING ? { ...image, status: NODE_STATUS_ERROR, errorDetails: note } : image)),
                        texts: node.metadata.texts?.map((text) => (text.status === NODE_STATUS_LOADING ? { ...text, status: NODE_STATUS_ERROR, errorDetails: note } : text)),
                        videos: node.metadata.videos?.map((video) => (video.status === NODE_STATUS_LOADING ? { ...video, status: NODE_STATUS_ERROR, errorDetails: note } : video)),
                        audios: node.metadata.audios?.map((audio) => (audio.status === NODE_STATUS_LOADING ? { ...audio, status: NODE_STATUS_ERROR, errorDetails: note } : audio)),
                    },
                };
            }),
        );
    }, [nodesRef, t]);

    const confirmStopGeneration = useCallback(
        (nodeId: string) => {
            // The panel passes the running (origin) node id, while task records bind to the
            // result node; resolve every node this stop would affect through the request
            // registry, then pick queued vs running copy from the bound active tasks. No bound
            // task found falls back to the running copy (never promise no charge unconfirmed).
            const affectedNodeIds = new Set<string>([nodeId]);
            generationRequestsRef.current.forEach((request) => {
                if (request.runningNodeId !== nodeId) return;
                affectedNodeIds.add(request.targetNodeId);
                affectedNodeIds.add(request.originNodeId);
            });
            const boundTasks = useGenerationTaskStore.getState().tasks.filter((task) => (task.status === "running" || task.status === "queued") && task.nodeId && affectedNodeIds.has(task.nodeId));
            const keys = generationStopCopyKeys({ phase: resolveGenerationStopPhase(boundTasks.map((task) => task.status)), kind: boundTasks[0]?.kind });
            modal.confirm({
                title: t(keys.title),
                content: t(keys.description),
                okText: t(keys.ok),
                cancelText: t(keys.cancel),
                okButtonProps: { danger: true },
                onOk: () => stopGenerationByRunningId(nodeId),
            });
        },
        [modal, stopGenerationByRunningId, t],
    );

    const handleGenerateNode = useCallback(
        async (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, origin?: GenerationTaskOrigin, options?: CanvasNodeGenerateOptions) => {
            // 只有 Agent 桥接调用会带 origin；面板手动生成一律记 "canvas"。本链内所有 startTask 共用这一份。
            const taskOrigin: { source: "canvas" | "agent"; agentTurnId?: string } = origin?.source === "agent" ? { source: "agent", ...(origin.agentTurnId ? { agentTurnId: origin.agentTurnId } : {}) } : { source: "canvas" };
            const sourceNode = nodesRef.current.find((node) => node.id === nodeId);
            const generationConfig = buildGenerationConfig(effectiveConfig, sourceNode, mode);
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }

            // useBuiltinPanel.writeBackToSelf reuses built-in generation while writing the result back to the plugin node.
            // Image mode supports display-only nodes such as panoramas (useBuiltinPanel.promptPrefix)
            // and character cards (re-edit panel): the character's current image rides as the first
            // reference (identity), the prompt draft lives in composerContent and only lands in
            // metadata.prompt on success, and status stays off loading/error so the card face
            // (prompt/image/voice) is never skeleton-replaced; characterImageStatus carries it.
            const builtinPanel = sourceNode ? getNodeDefinition(sourceNode.type)?.useBuiltinPanel : undefined;
            if (sourceNode && builtinPanel?.writeBackToSelf && builtinPanel.mode === "image") {
                const scene = prompt.trim();
                if (!scene) return;
                const isCharacter = sourceNode.type === CanvasNodeType.Character;
                setRunningNodeId(nodeId);
                const controller = startGenerationRequest(nodeId, nodeId, nodeId);
                const fullPrompt = (builtinPanel.promptPrefix || "") + scene;
                const context = await hydrateNodeGenerationContext(buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, fullPrompt));
                const selfReference =
                    isCharacter && sourceNode.metadata?.content
                        ? [{ id: sourceNode.id, name: `${sourceNode.title || sourceNode.id}.png`, type: sourceNode.metadata.mimeType || "image/png", dataUrl: sourceNode.metadata.content, storageKey: sourceNode.metadata.storageKey }]
                        : [];
                const mergedReferences = [...new Map([...selfReference, ...context.referenceImages].map((image) => [image.id, image])).values()];
                const declaredLimit = declaredReferenceLimit(generationConfig.model);
                if (declaredLimit !== undefined && mergedReferences.length > declaredLimit && options?.referenceLimit === undefined) {
                    message.error(t("canvas.referenceLimit.dispatchBlocked", { model: generationConfig.model, count: mergedReferences.length, limit: declaredLimit }));
                    finishGenerationRequest(nodeId, controller);
                    setRunningNodeId(null);
                    return;
                }
                const refs = options?.referenceLimit !== undefined ? mergedReferences.slice(0, Math.max(0, options.referenceLimit)) : mergedReferences;
                const count = getGenerationCount(generationConfig.count);
                const builtinTask = useGenerationTaskStore.getState().startTask({ ...taskOrigin, kind: "image", nodeId, projectId, model: generationConfig.model, promptSummary: scene, status: "queued" });
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === nodeId
                            ? {
                                  ...node,
                                  metadata: {
                                      ...node.metadata,
                                      ...(isCharacter
                                          ? { characterImageStatus: "generating" as const, characterImageError: undefined }
                                          : { prompt: scene, status: NODE_STATUS_LOADING, errorDetails: undefined }),
                                      taskId: builtinTask.id,
                                      taskClientOperationId: builtinTask.clientOperationId,
                                  },
                              }
                            : node,
                    ),
                );
                try {
                    await acquireGenerationSlot(builtinTask.id, controller.signal);
                    const items = refs.length
                        ? await requestEdit({ ...generationConfig, count: String(count) }, context.prompt, refs, { signal: controller.signal, clientOperationId: builtinTask.clientOperationId })
                        : await requestGeneration({ ...generationConfig, count: String(count) }, context.prompt, { signal: controller.signal, clientOperationId: builtinTask.clientOperationId });
                    if (!items.length) throw new Error(t("canvas.projectPage.generationFailed"));
                    // 串行落存储（localforage 并行建表互锁，见 hydrateCanvasImages 注释）。
                    const uploadedItems: Awaited<ReturnType<typeof uploadImage>>[] = [];
                    for (const item of items) uploadedItems.push(await uploadImage(item.dataUrl, { signal: controller.signal }));
                    const batch = uploadedItems.map((uploaded) => ({
                        id: nanoid(),
                        status: NODE_STATUS_SUCCESS,
                        content: uploaded.url,
                        storageKey: uploaded.storageKey,
                        naturalWidth: uploaded.width,
                        naturalHeight: uploaded.height,
                        bytes: uploaded.bytes,
                        mimeType: uploaded.mimeType,
                    }));
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === nodeId
                                ? {
                                      ...node,
                                      metadata: {
                                          ...node.metadata,
                                          ...imageMetadata(uploadedItems[0]),
                                          prompt: scene,
                                          ...(isCharacter ? { composerContent: scene, characterImageStatus: undefined, characterImageError: undefined } : {}),
                                          images: batch.length > 1 ? batch : undefined,
                                          primaryImageId: batch.length > 1 ? batch[0].id : undefined,
                                          model: generationConfig.model,
                                          status: NODE_STATUS_SUCCESS,
                                          errorDetails: undefined,
                                      },
                                  }
                                : node,
                        ),
                    );
                    useGenerationTaskStore.getState().finishTask(builtinTask.id, { status: "succeeded" });
                    setDialogNodeId(null);
                } catch (error) {
                    if (isGenerationCanceled(error)) {
                        useGenerationTaskStore.getState().finishTask(builtinTask.id, { status: "cancelled" });
                        if (isCharacter) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, characterImageStatus: undefined } } : node)));
                    } else {
                        const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                        useGenerationTaskStore.getState().finishTask(builtinTask.id, { status: "failed", error: errorDetails });
                        message.error(errorDetails);
                        setNodes((prev) =>
                            prev.map((node) =>
                                node.id === nodeId
                                    ? {
                                          ...node,
                                          metadata: {
                                              ...node.metadata,
                                              ...(isCharacter
                                                  ? { characterImageStatus: "error" as const, characterImageError: errorDetails }
                                                  : { status: NODE_STATUS_ERROR, errorDetails }),
                                          },
                                      }
                                    : node,
                            ),
                        );
                    }
                } finally {
                    releaseGenerationSlot(builtinTask.id);
                    finishGenerationRequest(nodeId, controller);
                    // finishGenerationRequest 只清请求登记不清 runningNodeId：不清则重开面板
                    // 仍是红色「停止」假运行态（全景/角色回写分支此前漏清）。
                    setRunningNodeId((current) => (current === nodeId ? null : current));
                }
                return;
            }

            setRunningNodeId(nodeId);
            const overwriteExisting = effectiveConfig.nodeRegenerateBehavior === "overwrite";
            const runController = startGenerationRequest(nodeId, nodeId, nodeId);
            const sourceTextContent = sourceNode?.type === CanvasNodeType.Text ? sourceNode.metadata?.content?.trim() || "" : "";
            const editingTextNode = mode === "text" && Boolean(sourceTextContent);
            const generationContext = await hydrateNodeGenerationContext(
                buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, editingTextNode ? t("canvas.projectPage.editTextPrompt", { source: sourceTextContent, prompt }) : prompt),
            );
            const effectivePrompt = generationContext.prompt.trim();
            // 定稿实际拼上了导演后缀时，结果节点如实记下来源配置节点与风格标签（面板据此显示来源 chip）。
            const directorProvenance: CanvasNodeData["metadata"] = generationContext.directorLabel ? { configNodeId: nodeId, directorStyle: generationContext.directorLabel } : {};
            // 输入指纹（N5）：结果节点记住产出它的那份输入，源节点日后改动时结果出「输入已变」徽标。
            // 外产（新建结果节点）：按原始提示词参数构建的上下文推导，与比较侧按 owner 当前状态重算的口径一致；
            // 自产（复用源节点本身）：生成后 metadata.prompt 会被写成定稿提示词，故按定稿提示词重建上下文推导，
            // 保证生成刚落盘时比较必然命中、不一落地就亮标。写回型插件面板分支不写指纹（提示词带前缀，无从对齐）。
            const inputFingerprint = computeInputFingerprint(buildInputFingerprintParts(buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, prompt), sourceNode, generationConfig, mode, mode === "image"));
            const selfInputFingerprint = computeInputFingerprint(buildInputFingerprintParts(buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, effectivePrompt), sourceNode, generationConfig, mode, false));
            const fingerprintMetadata = (reuseSelf: boolean): CanvasNodeData["metadata"] => ({ inputFingerprint: reuseSelf ? selfInputFingerprint : inputFingerprint, inputOwnerId: nodeId });
            if (runController.signal.aborted) {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
                return;
            }
            const markSourceStatus = sourceNode?.type !== CanvasNodeType.Image && !editingTextNode;
            if (!effectivePrompt && (mode === "text" || mode === "audio")) {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
                return;
            }
            let pendingChildIds: string[] = [];
            let activeTask: GenerationTaskRecord | null = null;
            const finishActiveTask = (patch: Partial<GenerationTaskRecord>) => {
                if (!activeTask) return;
                const taskId = activeTask.id;
                activeTask = null;
                useGenerationTaskStore.getState().finishTask(taskId, patch);
            };
            if (markSourceStatus) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...(node.type === CanvasNodeType.Config ? {} : { prompt }), status: NODE_STATUS_LOADING, errorDetails: undefined } } : node)));

            try {
                if (mode === "image") {
                    const count = getGenerationCount(generationConfig.count);
                    const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                    const isImageNode = sourceNode?.type === CanvasNodeType.Image;
                    const isEmptyImageNode = isImageNode && !sourceNode?.metadata?.content;
                    const reuseImageNode = isImageNode && (overwriteExisting || isEmptyImageNode);
                    const sourceReference =
                        isImageNode && sourceNode?.metadata?.content && !overwriteExisting
                            ? [{ id: sourceNode.id, name: `${sourceNode.title || sourceNode.id}.png`, type: sourceNode.metadata.mimeType || "image/png", dataUrl: sourceNode.metadata.content, storageKey: sourceNode.metadata.storageKey }]
                            : [];
                    const mergedReferenceImages = [...new Map([...sourceReference, ...generationContext.referenceImages].map((image) => [image.id, image])).values()];
                    // 参考限额兜底拦截：面板路径已在警告条拦截并给出「只用前 N 个/切模型」出口，
                    // 配置节点等无警告条入口在此兜底——超已核上限且用户未明确选截断时显形报错，
                    // 不建节点、不建任务、不静默截断。未核模型 declaredLimit 为 undefined 不拦。
                    const declaredLimit = declaredReferenceLimit(generationConfig.model);
                    if (declaredLimit !== undefined && mergedReferenceImages.length > declaredLimit && options?.referenceLimit === undefined) {
                        message.error(t("canvas.referenceLimit.dispatchBlocked", { model: generationConfig.model, count: mergedReferenceImages.length, limit: declaredLimit }));
                        if (markSourceStatus) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_IDLE, errorDetails: undefined } } : node)));
                        finishGenerationRequest(nodeId, runController);
                        setRunningNodeId(null);
                        return;
                    }
                    const referenceImages = options?.referenceLimit !== undefined ? mergedReferenceImages.slice(0, Math.max(0, options.referenceLimit)) : mergedReferenceImages;
                    const generationType = referenceImages.length ? ("edit" as const) : ("generation" as const);
                    const generationMetadata = buildImageGenerationMetadata(generationType, generationConfig, count, referenceImages);
                    const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : isImageNode ? CanvasNodeType.Image : CanvasNodeType.Text];
                    const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                    const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                    const rootId = reuseImageNode ? nodeId : nanoid();
                    const imageIds = Array.from({ length: count }, () => nanoid());
                    pendingChildIds = [rootId];
                    activeTask = useGenerationTaskStore.getState().startTask({ ...taskOrigin, kind: "image", nodeId: rootId, projectId, model: generationConfig.model, promptSummary: effectivePrompt, status: "queued" });
                    const rootNode: CanvasNodeData = {
                        id: rootId,
                        type: CanvasNodeType.Image,
                        title: effectivePrompt.slice(0, 32) || "Generated Image",
                        position: {
                            x: reuseImageNode ? parentPosition.x : parentPosition.x + parentConfig.width + 96,
                            y: parentPosition.y + parentConfig.height / 2 - imageConfig.height / 2,
                        },
                        width: reuseImageNode ? sourceNode?.width || imageConfig.width : imageConfig.width,
                        height: reuseImageNode ? sourceNode?.height || imageConfig.height : imageConfig.height,
                        metadata: {
                            prompt: effectivePrompt,
                            status: NODE_STATUS_LOADING,
                            images: imageIds.map((id) => ({ id, status: NODE_STATUS_LOADING, content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" })),
                            primaryImageId: undefined,
                            taskId: activeTask.id,
                            taskClientOperationId: activeTask.clientOperationId,
                            ...generationMetadata,
                            ...directorProvenance,
                            ...fingerprintMetadata(reuseImageNode),
                        },
                    };

                    setNodes((prev) => [
                        ...prev.map((node) =>
                            node.id === nodeId
                                ? isConfigNode
                                    ? {
                                          ...node,
                                          metadata: { ...node.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined },
                                      }
                                    : reuseImageNode
                                      ? {
                                            ...node,
                                            position: rootNode.position,
                                            width: rootNode.width,
                                            height: rootNode.height,
                                            title: rootNode.title,
                                            metadata: { ...node.metadata, ...rootNode.metadata, content: undefined, storageKey: undefined, naturalWidth: undefined, naturalHeight: undefined, bytes: undefined, mimeType: undefined, errorDetails: undefined },
                                        }
                                      : isImageNode
                                        ? {
                                              ...node,
                                              metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined },
                                          }
                                        : {
                                              ...node,
                                              type: CanvasNodeType.Text,
                                              title: prompt.slice(0, 32) || "Prompt",
                                              width: parentConfig.width,
                                              height: parentConfig.height,
                                              metadata: { ...node.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS, fontSize: 14, errorDetails: undefined },
                                          }
                                : node,
                        ),
                        ...(reuseImageNode ? [] : [rootNode]),
                    ]);
                    if (!reuseImageNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]);
                    setSelectedNodeIds(new Set([nodeId]));
                    setSelectedConnectionId(null);
                    setDialogNodeId(nodeId);

                    const controller = rootId === nodeId ? runController : startGenerationRequest(rootId, nodeId, nodeId, runController);
                    let hasSuccess = false;
                    let hasFailure = false;
                    let firstError = "";
                    try {
                        await acquireGenerationSlot(activeTask.id, controller.signal);
                        await Promise.all(
                            imageIds.map(async (imageId, index) => {
                                // 多图并行逐张发送时每张图派生自己的 clientOperationId（任务键:序号，与 image.ts 整单拆分的
                                // 后缀约定一致）：共用任务裸键会让第 2 张起与第 1 张带同一个 Idempotency-Key，被平台判为
                                // 重复计费请求拒绝。单图沿用任务裸键。该图直连若死在网络层，image.ts 会带这个派生键经
                                // Agent 代理重发（同一计费请求复用同键），不另换键。
                                const imageClientOperationId = activeTask ? (imageIds.length > 1 ? `${activeTask.clientOperationId}:${index}` : activeTask.clientOperationId) : undefined;
                                try {
                                    const image = referenceImages.length
                                        ? await requestEdit({ ...generationConfig, count: "1" }, effectivePrompt, referenceImages, { signal: controller.signal, clientOperationId: imageClientOperationId }).then((items) => items[0])
                                        : await requestGeneration({ ...generationConfig, count: "1" }, effectivePrompt, { signal: controller.signal, clientOperationId: imageClientOperationId }).then((items) => items[0]);
                                    const uploaded = await uploadImage(image.dataUrl, { signal: controller.signal });
                                    const imageSize = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                                    const item: CanvasNodeImage = { id: imageId, status: NODE_STATUS_SUCCESS, content: uploaded.url, storageKey: uploaded.storageKey, naturalWidth: uploaded.width, naturalHeight: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType };
                                    setNodes((prev) =>
                                        prev.map((node) => {
                                            if (node.id !== rootId) return node;
                                            const images = node.metadata?.images?.map((image) => (image.id === imageId ? item : image)) || [];
                                            if (node.metadata?.primaryImageId) return { ...node, metadata: { ...node.metadata, images } };
                                            const center = { x: node.position.x + node.width / 2, y: node.position.y + node.height / 2 };
                                            return {
                                                ...node,
                                                position: { x: center.x - imageSize.width / 2, y: center.y - imageSize.height / 2 },
                                                ...imageSize,
                                                metadata: {
                                                    ...node.metadata,
                                                    content: item.content,
                                                    storageKey: item.storageKey,
                                                    naturalWidth: item.naturalWidth,
                                                    naturalHeight: item.naturalHeight,
                                                    bytes: item.bytes,
                                                    mimeType: item.mimeType,
                                                    images,
                                                    primaryImageId: imageId,
                                                },
                                            };
                                        }),
                                    );
                                    hasSuccess = true;
                                    if (isConfigNode) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : node)));
                                    return true;
                                } catch (error) {
                                    if (isGenerationCanceled(error)) return false;
                                    const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                                    if (!firstError) firstError = errorDetails;
                                    hasFailure = true;
                                    setNodes((prev) => prev.map((node) => (node.id === rootId ? { ...node, metadata: { ...node.metadata, images: node.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails } : image)) } } : node)));
                                }
                                return false;
                            }),
                        );
                    } finally {
                        releaseGenerationSlot(activeTask.id);
                        if (rootId !== nodeId) finishGenerationRequest(rootId, controller);
                    }
                    if (controller.signal.aborted) {
                        finishActiveTask({ status: "cancelled" });
                        setNodes((prev) => prev.map((node) => (node.id === nodeId && isConfigNode && node.metadata?.status === NODE_STATUS_LOADING ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_IDLE, errorDetails: undefined } } : node)));
                        return;
                    }
                    finishActiveTask(hasSuccess ? { status: "succeeded", ...(hasFailure ? { error: firstError } : {}) } : { status: "failed", error: firstError || t("canvas.projectPage.generationFailed") });
                    if (hasFailure) {
                        message.error(hasSuccess ? t("canvas.shell.partialVideoFailed") : firstError || t("canvas.projectPage.generationFailed"));
                    }
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === nodeId && isConfigNode
                                ? { ...node, metadata: { ...node.metadata, status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : firstError || t("canvas.projectPage.generationFailed") } }
                                : node.id === rootId
                                  ? { ...node, metadata: { ...node.metadata, status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : firstError || t("canvas.projectPage.allFailed") } }
                                    : node,
                        ),
                    );
                    return;
                }

                if (mode === "video") {
                    const spec = nodeSizeFromRatio(generationConfig.size, NODE_DEFAULT_SIZE[CanvasNodeType.Video].width, NODE_DEFAULT_SIZE[CanvasNodeType.Video].height) || NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                    const isEmptyVideoNode = sourceNode?.type === CanvasNodeType.Video && !sourceNode.metadata?.content;
                    const reuseVideoNode = sourceNode?.type === CanvasNodeType.Video && (overwriteExisting || isEmptyVideoNode);
                    // 视频数量 2–4：渠道不支持单请求多条，并行派发 count 个独立任务（独立计费、seed 错开、
                    // 全局并发排队），结果进同一节点的 videos 堆叠槽位（收尾批泳道 A，与图片批次同口径）；
                    // count=1 走下方既有单任务路径不变。
                    // 数量只认节点级 count：全局 count 是图片数量口径，吃进来会让视频意外多条多扣费。
                    const videoPlan = planParallelVideoGeneration(String(sourceNode?.metadata?.count || 1), generationConfig.seed);
                    if (videoPlan.count > 1) {
                        const parent = sourceNode?.position || { x: 0, y: 0 };
                        const rootId = reuseVideoNode ? nodeId : nanoid();
                        const slotIds = Array.from({ length: videoPlan.taskCount }, () => nanoid());
                        const jobs = slotIds.map((slotId, index) => ({
                            slotId,
                            task: useGenerationTaskStore.getState().startTask({ ...taskOrigin, kind: "video", nodeId: rootId, projectId, slotId, shotId: sourceNode?.metadata?.shotId, channelId: decodeChannelModel(generationConfig.model)?.channelId, model: generationConfig.model, promptSummary: effectivePrompt, status: "queued" }),
                            jobConfig: { ...generationConfig, seed: videoPlan.seeds[index] ?? "" },
                        }));
                        const rootNode: CanvasNodeData = {
                            id: rootId,
                            type: CanvasNodeType.Video,
                            title: effectivePrompt.slice(0, 32) || "Generated Video",
                            position: reuseVideoNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y },
                            width: reuseVideoNode ? sourceNode.width : spec.width,
                            height: reuseVideoNode ? sourceNode.height : spec.height,
                            metadata: {
                                prompt: effectivePrompt,
                                status: NODE_STATUS_LOADING,
                                model: generationConfig.model,
                                size: generationConfig.size,
                                seconds: generationConfig.videoSeconds,
                                vquality: generationConfig.vquality,
                                generateAudio: generationConfig.videoGenerateAudio,
                                watermark: generationConfig.videoWatermark,
                                videoMode: generationConfig.videoMode,
                                count: videoPlan.count,
                                videos: createStackSlots(slotIds),
                                primaryVideoId: slotIds[0],
                                content: "",
                                references: generationReferenceUrls(generationContext),
                                taskId: jobs[0].task.id,
                                taskClientOperationId: jobs[0].task.clientOperationId,
                                ...directorProvenance,
                                ...fingerprintMetadata(reuseVideoNode),
                            },
                        };
                        pendingChildIds = [rootId];
                        setNodes((prev) => (reuseVideoNode ? prev.map((node) => (node.id === nodeId ? { ...node, ...rootNode } : node)) : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), rootNode]));
                        if (!reuseVideoNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]);
                        // 单任务失败只标该槽位/该任务，不连坐其余（allSettled 汇总后统一提示）。
                        const settled = await Promise.allSettled(
                            jobs.map(async (job) => {
                                const controller = startGenerationRequest(rootId, nodeId, nodeId, new AbortController(), `${rootId}:${job.slotId}`);
                                try {
                                    await acquireGenerationSlot(job.task.id, controller.signal);
                                    await completeVideoNodeTask(
                                        rootId,
                                        job.jobConfig,
                                        effectivePrompt,
                                        generationContext.referenceImages,
                                        controller.signal,
                                        {
                                            size: generationConfig.size,
                                            seconds: generationConfig.videoSeconds,
                                            vquality: generationConfig.vquality,
                                            generateAudio: generationConfig.videoGenerateAudio,
                                            watermark: generationConfig.videoWatermark,
                                            videoMode: generationConfig.videoMode,
                                            count: videoPlan.count,
                                            references: generationReferenceUrls(generationContext),
                                            ...directorProvenance,
                                        },
                                        generationContext.referenceVideos,
                                        generationContext.referenceAudios,
                                        { slotId: job.slotId, taskRecordId: job.task.id },
                                    );
                                    useGenerationTaskStore.getState().finishTask(job.task.id, { status: "succeeded" });
                                } catch (error) {
                                    const canceled = isGenerationCanceled(error);
                                    const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                                    useGenerationTaskStore.getState().finishTask(job.task.id, canceled ? { status: "cancelled" } : isVideoSubmissionUnknown(error) ? { status: "submission_unknown", error: errorDetails } : { status: "failed", error: errorDetails });
                                    setNodes((prev) => prev.map((node) => (node.id === rootId ? applyStackSlot(node, job.slotId, { status: NODE_STATUS_ERROR, errorDetails: canceled ? t("canvas.generation.canceledUpstreamNote") : errorDetails, ...(isVideoTaskFailed(error) || isVideoTaskLost(error) ? { videoTaskId: undefined } : {}) }) : node)));
                                    throw error;
                                } finally {
                                    releaseGenerationSlot(job.task.id);
                                    finishGenerationRequest(rootId, controller, `${rootId}:${job.slotId}`);
                                }
                            }),
                        );
                        const failures = settled.filter((item): item is PromiseRejectedResult => item.status === "rejected" && !isGenerationCanceled(item.reason));
                        if (failures.length) {
                            const firstError = scrubPresentedErrorText(failures[0].reason instanceof Error ? failures[0].reason.message : t("canvas.projectPage.generationFailed"));
                            message.error(failures.length < jobs.length ? t("canvas.shell.partialVideoFailed") : firstError);
                        }
                        return;
                    }
                    const videoId = reuseVideoNode ? nodeId : nanoid();
                    const parent = sourceNode?.position || { x: 0, y: 0 };
                    activeTask = useGenerationTaskStore.getState().startTask({ ...taskOrigin, kind: "video", nodeId: videoId, projectId, shotId: sourceNode?.metadata?.shotId, channelId: decodeChannelModel(generationConfig.model)?.channelId, model: generationConfig.model, promptSummary: effectivePrompt, status: "queued" });
                    // finishActiveTask 调用后会把 activeTask 置 null，finally 释放调度槽必须用这里预存的 id，不能再读 activeTask.id。
                    const videoSlotTaskId = activeTask.id;
                    const videoNode: CanvasNodeData = {
                        id: videoId,
                        type: CanvasNodeType.Video,
                        title: effectivePrompt.slice(0, 32) || "Generated Video",
                        position: reuseVideoNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y },
                        width: reuseVideoNode ? sourceNode.width : spec.width,
                        height: reuseVideoNode ? sourceNode.height : spec.height,
                        metadata: {
                            prompt: effectivePrompt,
                            status: NODE_STATUS_LOADING,
                            model: generationConfig.model,
                            size: generationConfig.size,
                            seconds: generationConfig.videoSeconds,
                            vquality: generationConfig.vquality,
                            generateAudio: generationConfig.videoGenerateAudio,
                            watermark: generationConfig.videoWatermark,
                            videoMode: generationConfig.videoMode,
                            ...(generationConfig.seed?.trim() ? { seed: generationConfig.seed.trim() } : {}),
                            references: generationReferenceUrls(generationContext),
                            taskId: activeTask.id,
                            taskClientOperationId: activeTask.clientOperationId,
                            ...directorProvenance,
                            ...fingerprintMetadata(reuseVideoNode),
                        },
                    };
                    pendingChildIds = [videoId];
                    setNodes((prev) =>
                        reuseVideoNode
                            ? prev.map((node) => (node.id === nodeId ? { ...node, ...videoNode } : node))
                            : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), videoNode],
                    );
                    if (!reuseVideoNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: videoId }]);
                    const controller = startGenerationRequest(videoId, nodeId, nodeId, runController);
                    try {
                        await acquireGenerationSlot(activeTask.id, controller.signal);
                        await completeVideoNodeTask(videoId, generationConfig, effectivePrompt, generationContext.referenceImages, controller.signal, {
                            size: generationConfig.size,
                            seconds: generationConfig.videoSeconds,
                            vquality: generationConfig.vquality,
                            generateAudio: generationConfig.videoGenerateAudio,
                            watermark: generationConfig.videoWatermark,
                            videoMode: generationConfig.videoMode,
                            references: generationReferenceUrls(generationContext),
                            ...directorProvenance,
                        }, generationContext.referenceVideos, generationContext.referenceAudios);
                        finishActiveTask({ status: "succeeded" });
                    } catch (error) {
                        finishActiveTask(isGenerationCanceled(error) ? { status: "cancelled" } : isVideoSubmissionUnknown(error) ? { status: "submission_unknown", error: error instanceof Error ? scrubPresentedErrorText(error.message) : undefined } : { status: "failed", error: error instanceof Error ? scrubPresentedErrorText(error.message) : undefined });
                        throw error;
                    } finally {
                        releaseGenerationSlot(videoSlotTaskId);
                        finishGenerationRequest(videoId, controller);
                    }
                    return;
                }

                if (mode === "audio") {
                    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                    const isEmptyAudioNode = sourceNode?.type === CanvasNodeType.Audio && !sourceNode.metadata?.content;
                    const reuseAudioNode = sourceNode?.type === CanvasNodeType.Audio && (overwriteExisting || isEmptyAudioNode);
                    // 音频数量 2–4（收尾批泳道 A）：并行独立任务进同一节点 audios 堆叠槽位，与视频同口径。
                    const audioCount = Math.min(4, getGenerationCount(String(sourceNode?.metadata?.count || 1)));
                    if (audioCount > 1) {
                        const parent = sourceNode?.position || { x: 0, y: 0 };
                        const rootId = reuseAudioNode ? nodeId : nanoid();
                        const slotIds = Array.from({ length: audioCount }, () => nanoid());
                        const jobs = slotIds.map((slotId) => ({
                            slotId,
                            task: useGenerationTaskStore.getState().startTask({ ...taskOrigin, kind: "audio", nodeId: rootId, projectId, model: generationConfig.model, promptSummary: effectivePrompt, status: "queued" }),
                        }));
                        const rootNode: CanvasNodeData = {
                            id: rootId,
                            type: CanvasNodeType.Audio,
                            title: effectivePrompt.slice(0, 32) || "Generated Audio",
                            position: reuseAudioNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y + ((sourceNode?.height || spec.height) - spec.height) / 2 },
                            width: reuseAudioNode ? sourceNode.width : spec.width,
                            height: reuseAudioNode ? sourceNode.height : spec.height,
                            metadata: { prompt: effectivePrompt, status: NODE_STATUS_LOADING, count: audioCount, audios: createStackSlots(slotIds), primaryAudioId: slotIds[0], content: "", taskId: jobs[0].task.id, taskClientOperationId: jobs[0].task.clientOperationId, ...buildAudioGenerationMetadata(generationConfig), ...fingerprintMetadata(reuseAudioNode) },
                        };
                        pendingChildIds = [rootId];
                        setNodes((prev) => (reuseAudioNode ? prev.map((node) => (node.id === nodeId ? { ...node, ...rootNode } : node)) : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), rootNode]));
                        if (!reuseAudioNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]);
                        const settled = await Promise.allSettled(
                            jobs.map(async (job) => {
                                const controller = startGenerationRequest(rootId, nodeId, nodeId, new AbortController(), `${rootId}:${job.slotId}`);
                                try {
                                    await acquireGenerationSlot(job.task.id, controller.signal);
                                    const audio = await storeGeneratedAudio(await requestAudioGeneration(generationConfig, effectivePrompt, { signal: controller.signal }), generationConfig.audioFormat);
                                    setNodes((prev) => prev.map((node) => (node.id === rootId ? applyStackSlot({ ...node, metadata: { ...node.metadata, prompt: effectivePrompt, ...buildAudioGenerationMetadata(generationConfig) } }, job.slotId, { status: NODE_STATUS_SUCCESS, content: audio.url, storageKey: audio.storageKey, mimeType: audio.mimeType || "audio/mpeg", bytes: audio.bytes, durationMs: audio.durationMs, errorDetails: undefined }) : node)));
                                    useGenerationTaskStore.getState().finishTask(job.task.id, { status: "succeeded" });
                                } catch (error) {
                                    const canceled = isGenerationCanceled(error);
                                    const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                                    useGenerationTaskStore.getState().finishTask(job.task.id, canceled ? { status: "cancelled" } : isVideoSubmissionUnknown(error) ? { status: "submission_unknown", error: errorDetails } : { status: "failed", error: errorDetails });
                                    setNodes((prev) => prev.map((node) => (node.id === rootId ? applyStackSlot(node, job.slotId, { status: NODE_STATUS_ERROR, errorDetails: canceled ? t("canvas.generation.canceledUpstreamNote") : errorDetails }) : node)));
                                    throw error;
                                } finally {
                                    releaseGenerationSlot(job.task.id);
                                    finishGenerationRequest(rootId, controller, `${rootId}:${job.slotId}`);
                                }
                            }),
                        );
                        const failures = settled.filter((item): item is PromiseRejectedResult => item.status === "rejected" && !isGenerationCanceled(item.reason));
                        if (failures.length) {
                            const firstError = scrubPresentedErrorText(failures[0].reason instanceof Error ? failures[0].reason.message : t("canvas.projectPage.generationFailed"));
                            message.error(failures.length < jobs.length ? t("canvas.shell.partialAudioFailed", { defaultValue: "部分音频生成失败，其余已完成，可展开堆叠查看失败原因" }) : firstError);
                        }
                        return;
                    }
                    const audioId = reuseAudioNode ? nodeId : nanoid();
                    const parent = sourceNode?.position || { x: 0, y: 0 };
                    activeTask = useGenerationTaskStore.getState().startTask({ ...taskOrigin, kind: "audio", nodeId: audioId, projectId, model: generationConfig.model, promptSummary: effectivePrompt, status: "queued" });
                    // 同视频分支：finally 释放调度槽用预存 id，finishActiveTask 之后 activeTask 已为 null。
                    const audioSlotTaskId = activeTask.id;
                    const audioNode: CanvasNodeData = {
                        id: audioId,
                        type: CanvasNodeType.Audio,
                        title: effectivePrompt.slice(0, 32) || "Generated Audio",
                        position: reuseAudioNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y + ((sourceNode?.height || spec.height) - spec.height) / 2 },
                        width: reuseAudioNode ? sourceNode.width : spec.width,
                        height: reuseAudioNode ? sourceNode.height : spec.height,
                        metadata: { prompt: effectivePrompt, status: NODE_STATUS_LOADING, taskId: activeTask.id, taskClientOperationId: activeTask.clientOperationId, ...buildAudioGenerationMetadata(generationConfig), ...fingerprintMetadata(reuseAudioNode) },
                    };
                    pendingChildIds = [audioId];
                    setNodes((prev) =>
                        reuseAudioNode
                            ? prev.map((node) => (node.id === nodeId ? { ...node, ...audioNode } : node))
                            : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), audioNode],
                    );
                    if (!reuseAudioNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: audioId }]);
                    const controller = startGenerationRequest(audioId, nodeId, nodeId, runController);
                    try {
                        await acquireGenerationSlot(activeTask.id, controller.signal);
                        const audio = await storeGeneratedAudio(await requestAudioGeneration(generationConfig, effectivePrompt, { signal: controller.signal }), generationConfig.audioFormat);
                        setNodes((prev) => prev.map((node) => (node.id === audioId ? { ...node, metadata: { ...node.metadata, ...audioMetadata(audio), prompt: effectivePrompt, ...buildAudioGenerationMetadata(generationConfig) } } : node)));
                        finishActiveTask({ status: "succeeded" });
                    } catch (error) {
                        finishActiveTask(isGenerationCanceled(error) ? { status: "cancelled" } : { status: "failed", error: error instanceof Error ? scrubPresentedErrorText(error.message) : undefined });
                        throw error;
                    } finally {
                        releaseGenerationSlot(audioSlotTaskId);
                        finishGenerationRequest(audioId, controller);
                    }
                    return;
                }

                const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                const textCount = getGenerationCount(String(sourceNode?.metadata?.textCount || 1));
                const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : CanvasNodeType.Text];
                const textConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
                const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                const isEmptyTextNode = sourceNode?.type === CanvasNodeType.Text && !sourceTextContent;
                const reuseTextNode = sourceNode?.type === CanvasNodeType.Text && (overwriteExisting || isEmptyTextNode);
                const rootId = reuseTextNode ? nodeId : nanoid();
                const textIds = Array.from({ length: textCount }, () => nanoid());
                activeTask = useGenerationTaskStore.getState().startTask({ ...taskOrigin, kind: "text", nodeId: rootId, projectId, model: generationConfig.model, promptSummary: effectivePrompt, status: "queued" });
                const rootNode: CanvasNodeData = {
                    id: rootId,
                    type: CanvasNodeType.Text,
                    title: effectivePrompt.slice(0, 32) || "Generated Text",
                    position: reuseTextNode ? sourceNode.position : { x: parentPosition.x + parentConfig.width + 96, y: parentPosition.y + parentConfig.height / 2 - textConfig.height / 2 },
                    width: reuseTextNode ? sourceNode.width : textConfig.width,
                    height: reuseTextNode ? sourceNode.height : textConfig.height,
                    metadata: {
                        prompt: effectivePrompt,
                        status: NODE_STATUS_LOADING,
                        fontSize: 14,
                        model: generationConfig.model,
                        reasoningEffort: generationConfig.reasoningEffort,
                        textCount,
                        // 改写已有文本（第二批泳道B）：原文先立为旧版本保留，新稿流式写入新版本槽，
                        // 完成时 appendTextVersion 追加为当前版，翻页可回看原文，不覆盖丢失。
                        texts: [
                            ...(editingTextNode ? (sourceNode?.metadata?.texts?.length ? sourceNode.metadata.texts : [{ id: nanoid(), status: NODE_STATUS_SUCCESS, content: sourceTextContent }]) : []),
                            ...textIds.map((id) => ({ id, status: NODE_STATUS_LOADING, content: "" })),
                        ],
                        primaryTextId: editingTextNode ? (sourceNode?.metadata?.primaryTextId ?? undefined) : textIds[0],
                        taskId: activeTask.id,
                        taskClientOperationId: activeTask.clientOperationId,
                        ...fingerprintMetadata(reuseTextNode),
                    },
                };
                pendingChildIds = [rootId];
                setNodes((prev) =>
                    reuseTextNode
                        ? prev.map((node) => (node.id === nodeId ? { ...node, ...rootNode } : node))
                        : [...prev.map((node) => (node.id === nodeId && isConfigNode ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } } : node)), rootNode],
                );
                if (!reuseTextNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]);
                setSelectedNodeIds(new Set([nodeId]));
                setSelectedConnectionId(null);
                setDialogNodeId(nodeId);

                const controller = rootId === nodeId ? runController : startGenerationRequest(rootId, nodeId, nodeId, runController);
                let results: (CanvasNodeText | null)[] = [];
                try {
                    await acquireGenerationSlot(activeTask.id, controller.signal);
                    results = await Promise.all(
                        textIds.map(async (textId): Promise<CanvasNodeText | null> => {
                            let streamed = "";
                            try {
                                const answer = await requestImageQuestion(
                                    generationConfig,
                                    buildNodeResponseMessages({ ...generationContext, prompt: effectivePrompt }),
                                    (text) => {
                                        streamed = text;
                                        setNodes((prev) =>
                                            prev.map((node) =>
                                                node.id === rootId
                                                    ? {
                                                          ...node,
                                                          metadata: {
                                                              ...node.metadata,
                                                              ...(node.metadata?.primaryTextId === textId ? { content: text } : {}),
                                                              texts: node.metadata?.texts?.map((item) => (item.id === textId ? { ...item, content: text } : item)),
                                                          },
                                                      }
                                                    : node,
                                            ),
                                        );
                                    },
                                    { signal: controller.signal },
                                );
                                const content = answer || streamed;
                                setNodes((prev) =>
                                    prev.map((node) =>
                                        node.id === rootId
                                            ? {
                                                  ...node,
                                                  metadata: {
                                                      ...node.metadata,
                                                      ...(node.metadata?.primaryTextId === textId ? { content } : {}),
                                                      texts: node.metadata?.texts?.map((item) => (item.id === textId ? { ...item, content, status: NODE_STATUS_SUCCESS } : item)),
                                                  },
                                              }
                                            : node,
                                    ),
                                );
                                return { id: textId, status: NODE_STATUS_SUCCESS, content } satisfies CanvasNodeText;
                            } catch (error) {
                                if (isGenerationCanceled(error)) return null;
                                const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                                setNodes((prev) => prev.map((node) => (node.id === rootId ? { ...node, metadata: { ...node.metadata, texts: node.metadata?.texts?.map((item) => (item.id === textId ? { ...item, status: NODE_STATUS_ERROR, errorDetails } : item)) } } : node)));
                                return { id: textId, status: NODE_STATUS_ERROR, content: "", errorDetails } satisfies CanvasNodeText;
                            }
                        }),
                    );
                } finally {
                    releaseGenerationSlot(activeTask.id);
                    if (rootId !== nodeId) finishGenerationRequest(rootId, controller);
                }
                if (controller.signal.aborted) {
                    finishActiveTask({ status: "cancelled" });
                    return;
                }
                const completedTexts = results.flatMap((item) => (item?.status === NODE_STATUS_SUCCESS ? [item] : []));
                const failedTexts = results.filter((item) => item?.status === NODE_STATUS_ERROR);
                const firstText = completedTexts[0];
                finishActiveTask(firstText ? { status: "succeeded", ...(failedTexts.length ? { error: failedTexts[0]?.errorDetails } : {}) } : { status: "failed", error: failedTexts[0]?.errorDetails || t("canvas.projectPage.generationFailed") });
                if (completedTexts.length <= 1) setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== rootId)));
                if (failedTexts.length) message.error(firstText ? t("canvas.projectPage.partialTextFailed") : failedTexts[0]?.errorDetails || t("canvas.projectPage.generationFailed"));
                setNodes((prev) =>
                    prev.map((node) => {
                        if (node.id === rootId) {
                            const primaryText = completedTexts.find((text) => text.id === node.metadata?.primaryTextId) || firstText;
                            // 改写留版本：旧版本表 + 新稿逐条 appendTextVersion 追加（新稿与当前版相同不重复追加）。
                            let versionedTexts: CanvasNodeText[] = completedTexts;
                            let versionedPrimaryId: string | undefined = primaryText?.id;
                            if (editingTextNode && completedTexts.length) {
                                let versionMeta: CanvasNodeData["metadata"] = sourceNode?.metadata;
                                for (const completed of completedTexts) {
                                    const patch = appendTextVersion(versionMeta, completed.content, nanoid);
                                    if (patch.texts) versionMeta = { ...versionMeta, ...patch };
                                }
                                if (versionMeta?.texts?.length) {
                                    versionedTexts = versionMeta.texts;
                                    versionedPrimaryId = versionMeta.primaryTextId;
                                }
                            }
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    content: primaryText?.content || "",
                                    texts: versionedTexts,
                                    primaryTextId: versionedPrimaryId,
                                    status: primaryText ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                    // 节点级错误必须落第一条失败原文（与任务记录、toast 同一份），不许压成泛化文案。
                                    errorDetails: primaryText ? undefined : failedTexts[0]?.errorDetails || t("canvas.projectPage.generationFailed"),
                                },
                            };
                        }
                        return node.id === nodeId && isConfigNode ? { ...node, metadata: { ...node.metadata, status: firstText ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: firstText ? undefined : failedTexts[0]?.errorDetails || t("canvas.projectPage.generationFailed") } } : node;
                    }),
                );
            } catch (error) {
                if (isGenerationCanceled(error)) {
                    finishActiveTask({ status: "cancelled" });
                    return;
                }
                const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                finishActiveTask({ status: "failed", error: errorDetails });
                message.error(errorDetails);
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === nodeId || pendingChildIds.includes(node.id)
                            ? node.id === nodeId && !markSourceStatus
                                ? node
                                : {
                                      ...node,
                                      metadata: {
                                          ...node.metadata,
                                          status: NODE_STATUS_ERROR,
                                          errorDetails,
                                          ...((isVideoTaskFailed(error) || isVideoTaskLost(error)) && node.type === CanvasNodeType.Video ? { videoTaskId: undefined } : {}),
                                      },
                                  }
                            : node,
                    ),
                );
            } finally {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
            }
        },
        [completeVideoNodeTask, effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, startGenerationRequest, t],
    );
    useEffect(() => {
        generateNodeRef.current = handleGenerateNode;
    }, [handleGenerateNode]);

    const handleRetryNode = useCallback(
        async (node: CanvasNodeData, imageId?: string) => {
            if (hasResumableVideoTask(node)) {
                await pollVideoNodeTask(node);
                return;
            }
            const sourceNode = findRetrySourceNode(node.id, nodesRef.current, connectionsRef.current) || node;
            const savedImageMetadata = node.type === CanvasNodeType.Image ? node.metadata : undefined;
            const hasSavedImageMetadata = Boolean(savedImageMetadata?.generationType);
            const generationConfig =
                hasSavedImageMetadata && savedImageMetadata
                    ? {
                          ...effectiveConfig,
                          model: savedImageMetadata.model || effectiveConfig.imageModel || effectiveConfig.model,
                          quality: savedImageMetadata.quality || effectiveConfig.quality,
                          size: savedImageMetadata.size || effectiveConfig.size,
                          background: savedImageMetadata.background ?? effectiveConfig.background,
                          // 冻结口径重试要能复现：结果节点留痕的 seed / 负面提示词一并带上。
                          seed: savedImageMetadata.seed || "",
                          negativePrompt: savedImageMetadata.negativePrompt || "",
                          count: "1",
                      }
                    : { ...buildGenerationConfig(effectiveConfig, sourceNode, node.type === CanvasNodeType.Text ? "text" : node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }

            const context = hasSavedImageMetadata ? null : await hydrateNodeGenerationContext(buildNodeGenerationContext(sourceNode.id, nodesRef.current, connectionsRef.current, sourceNode.metadata?.prompt || node.metadata?.prompt || ""));
            const prompt = (savedImageMetadata?.prompt || context?.prompt || "").trim();
            if (!prompt) {
                message.warning(t("canvas.projectPage.retryPromptMissing"));
                return;
            }
            const generationType = savedImageMetadata?.generationType;
            const useReferenceImages = generationType ? generationType === "edit" : Boolean(context?.referenceImages.length);
            const retryReferenceImages =
                hasSavedImageMetadata && savedImageMetadata ? await resolveMetadataReferences(savedImageMetadata) : useReferenceImages ? (context?.referenceImages.length ? context.referenceImages : sourceNodeReferenceImages(sourceNode)) : [];
            if (useReferenceImages && !retryReferenceImages) {
                message.error(t("canvas.projectPage.referenceMissing"));
                setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: item.metadata?.content ? undefined : t("canvas.projectPage.referenceMissing"), images: item.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails: t("canvas.projectPage.referenceMissing") } : image)) } } : item)));
                return;
            }
            const retryImages = retryReferenceImages || [];

            // Retries chain onto the node's previous task record (same attempt group) instead of
            // starting an untracked new submission. The retry also inherits the original task's
            // source: retrying an Agent-triggered task stays an Agent task (with its turn id),
            // even when the user clicks the retry button by hand.
            const retryKind = node.type === CanvasNodeType.Text ? "text" : node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : "image";
            const previousTask = node.metadata?.taskId ? useGenerationTaskStore.getState().tasks.find((item) => item.id === node.metadata?.taskId) : undefined;
            const retryOrigin: { source: "canvas" | "agent"; agentTurnId?: string } = previousTask?.source === "agent" ? { source: "agent", ...(previousTask.agentTurnId ? { agentTurnId: previousTask.agentTurnId } : {}) } : { source: "canvas" };
            const retryTask = useGenerationTaskStore.getState().startTask({ ...retryOrigin, kind: retryKind, retryOf: node.metadata?.taskId, nodeId: node.id, projectId, slotId: imageId && node.metadata?.videos?.some((item) => item.id === imageId) ? imageId : undefined, shotId: node.metadata?.shotId, channelId: decodeChannelModel(generationConfig.model)?.channelId, model: generationConfig.model, promptSummary: prompt, status: "queued" });
            let retryTaskFinished = false;
            const finishRetryTask = (patch: Partial<GenerationTaskRecord>) => {
                if (retryTaskFinished) return;
                retryTaskFinished = true;
                useGenerationTaskStore.getState().finishTask(retryTask.id, patch);
            };
            setRunningNodeId(node.id);
            setNodes((prev) =>
                prev.map((item) => {
                    if (item.id !== node.id) return item;
                    const base = { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined, taskId: retryTask.id, taskClientOperationId: retryTask.clientOperationId, images: item.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_LOADING, errorDetails: undefined } : image)) } };
                    // 视频/音频堆叠槽位重试（imageId 即槽位 id）：只标该槽位生成中。
                    return imageId && (item.metadata?.videos?.some((slot) => slot.id === imageId) || item.metadata?.audios?.some((slot) => slot.id === imageId)) ? applyStackSlot(base, imageId, { status: NODE_STATUS_LOADING, errorDetails: undefined }) : base;
                }),
            );
            const controller = startGenerationRequest(node.id, sourceNode.id, node.id);

            try {
                await acquireGenerationSlot(retryTask.id, controller.signal);
                if (node.type === CanvasNodeType.Text) {
                    if (!context) {
                        finishRetryTask({ status: "failed", error: t("canvas.projectPage.generationFailed") });
                        return;
                    }
                    let streamed = "";
                    const answer = await requestImageQuestion(
                        generationConfig,
                        buildNodeResponseMessages({ ...context, prompt }),
                        (text) => {
                            streamed = text;
                            setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, type: CanvasNodeType.Text, metadata: { ...item.metadata, content: text, status: NODE_STATUS_LOADING } } : item)));
                        },
                        { signal: controller.signal },
                    );
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, type: CanvasNodeType.Text, metadata: { ...item.metadata, content: answer || streamed, prompt, status: NODE_STATUS_SUCCESS } } : item)));
                    finishRetryTask({ status: "succeeded" });
                    return;
                }
                if (node.type === CanvasNodeType.Video) {
                    const slot = imageId && node.metadata?.videos?.some((item) => item.id === imageId) ? { slotId: imageId, taskRecordId: retryTask.id } : undefined;
                    await completeVideoNodeTask(node.id, generationConfig, prompt, retryImages, controller.signal, {
                        size: generationConfig.size,
                        seconds: generationConfig.videoSeconds,
                        vquality: generationConfig.vquality,
                        generateAudio: generationConfig.videoGenerateAudio,
                        watermark: generationConfig.videoWatermark,
                        videoMode: generationConfig.videoMode,
                    }, context?.referenceVideos || [], context?.referenceAudios || [], slot);
                    finishRetryTask({ status: "succeeded" });
                    return;
                }
                if (node.type === CanvasNodeType.Audio) {
                    const audio = await storeGeneratedAudio(await requestAudioGeneration(generationConfig, prompt, { signal: controller.signal }), generationConfig.audioFormat);
                    setNodes((prev) =>
                        prev.map((item) => {
                            if (item.id !== node.id) return item;
                            if (imageId && item.metadata?.audios?.some((slot) => slot.id === imageId)) return applyStackSlot({ ...item, metadata: { ...item.metadata, prompt, ...buildAudioGenerationMetadata(generationConfig) } }, imageId, { status: NODE_STATUS_SUCCESS, content: audio.url, storageKey: audio.storageKey, mimeType: audio.mimeType || "audio/mpeg", bytes: audio.bytes, durationMs: audio.durationMs, errorDetails: undefined });
                            return { ...item, metadata: { ...item.metadata, ...audioMetadata(audio), prompt, ...buildAudioGenerationMetadata(generationConfig) } };
                        }),
                    );
                    finishRetryTask({ status: "succeeded" });
                    return;
                }

                const image = useReferenceImages
                    ? await requestEdit(generationConfig, prompt, retryImages, { signal: controller.signal, clientOperationId: retryTask.clientOperationId }).then((items) => items[0])
                    : await requestGeneration(generationConfig, prompt, { signal: controller.signal, clientOperationId: retryTask.clientOperationId }).then((items) => items[0]);
                const uploadedImage = await uploadImage(image.dataUrl, { signal: controller.signal });
                const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                const retryImage: CanvasNodeImage = {
                    id: imageId || node.metadata?.primaryImageId || nanoid(),
                    status: NODE_STATUS_SUCCESS,
                    content: uploadedImage.url,
                    storageKey: uploadedImage.storageKey,
                    naturalWidth: uploadedImage.width,
                    naturalHeight: uploadedImage.height,
                    bytes: uploadedImage.bytes,
                    mimeType: uploadedImage.mimeType,
                };
                const generationMetadata = savedImageMetadata?.generationType
                    ? {
                          generationType: savedImageMetadata.generationType,
                          model: generationConfig.model,
                          size: generationConfig.size,
                          quality: generationConfig.quality,
                          ...(generationConfig.background ? { background: generationConfig.background } : {}),
                          count: savedImageMetadata.count || 1,
                          references: savedImageMetadata.references,
                      }
                    : buildImageGenerationMetadata(useReferenceImages ? "edit" : "generation", generationConfig, 1, retryImages);
                setNodes((prev) =>
                    prev.map((item) => {
                        if (item.id !== node.id) return item;
                        const makePrimary = !imageId || !item.metadata?.content;
                        const edge = imageId ? Math.max(item.width, item.height) : 0;
                        const imageSize = imageId && item.metadata?.freeResize ? { width: item.width, height: item.height } : imageId ? fitNodeSize(uploadedImage.width, uploadedImage.height, edge, edge) : fitNodeSize(uploadedImage.width, uploadedImage.height, imageConfig.width, imageConfig.height);
                        return {
                            ...item,
                            type: CanvasNodeType.Image,
                            ...(makePrimary ? { width: imageSize.width, height: imageSize.height, ...(imageId ? { position: { x: item.position.x + item.width / 2 - imageSize.width / 2, y: item.position.y + item.height / 2 - imageSize.height / 2 } } : {}) } : {}),
                            metadata: {
                                ...item.metadata,
                                ...(makePrimary ? imageMetadata(uploadedImage) : { status: NODE_STATUS_SUCCESS }),
                                images: item.metadata?.images?.map((current) => (current.id === retryImage.id ? retryImage : current)),
                                primaryImageId: makePrimary ? retryImage.id : item.metadata?.primaryImageId,
                                prompt,
                                ...generationMetadata,
                            },
                        };
                    }),
                );
                finishRetryTask({ status: "succeeded" });
            } catch (error) {
                if (isGenerationCanceled(error)) {
                    finishRetryTask({ status: "cancelled" });
                    return;
                }
                const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                finishRetryTask(isVideoSubmissionUnknown(error) ? { status: "submission_unknown", error: errorDetails } : { status: "failed", error: errorDetails });
                message.error(errorDetails);
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                      errorDetails: item.metadata?.content ? undefined : errorDetails,
                                      images: item.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails } : image)),
                                      videos: item.metadata?.videos?.map((slot) => (slot.id === imageId ? { ...slot, status: NODE_STATUS_ERROR, errorDetails } : slot)),
                                      audios: item.metadata?.audios?.map((slot) => (slot.id === imageId ? { ...slot, status: NODE_STATUS_ERROR, errorDetails } : slot)),
                                      ...((isVideoTaskFailed(error) || isVideoTaskLost(error)) && item.type === CanvasNodeType.Video ? { videoTaskId: undefined } : {}),
                                  },
                              }
                            : item,
                    ),
                );
            } finally {
                releaseGenerationSlot(retryTask.id);
                finishGenerationRequest(node.id, controller);
                setRunningNodeId(null);
            }
        },
        [completeVideoNodeTask, effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, pollVideoNodeTask, startGenerationRequest, t],
    );

    // Expose cancel/retry to the generation task center overlay while this page is mounted.
    useEffect(() => {
        registerGenerationControls({
            cancel: (taskId) => {
                // A queued task has issued no request yet: dequeue it first so its record is
                // cancelled cleanly, then let the usual path below reset the loading node state.
                cancelQueuedGeneration(taskId);
                const task = useGenerationTaskStore.getState().tasks.find((item) => item.id === taskId);
                if (!task?.nodeId) return;
                const runningIds = new Set<string>();
                generationRequestsRef.current.forEach((request) => {
                    if (request.targetNodeId === task.nodeId || request.originNodeId === task.nodeId) runningIds.add(request.runningNodeId);
                });
                runningIds.forEach((runningId) => stopGenerationByRunningId(runningId));
            },
            retry: (task) => {
                const node = task.nodeId ? nodesRef.current.find((item) => item.id === task.nodeId) : undefined;
                if (node) void handleRetryNode(node);
            },
            resumeUnknown: (task, upstreamTaskId) => {
                const node = task.nodeId ? nodesRef.current.find((item) => item.id === task.nodeId) : undefined;
                if (!node || !upstreamTaskId.trim()) return;
                const upstream = upstreamTaskId.trim();
                useGenerationTaskStore.getState().upsertTask({ id: task.id, upstreamTaskId: upstream, status: "running" });
                setNodes((prev) => prev.map((item) => {
                    if (item.id !== node.id) return item;
                    return task.slotId ? applyStackSlot(item, task.slotId, { videoTaskId: upstream, status: NODE_STATUS_LOADING, errorDetails: undefined }) : { ...item, metadata: { ...item.metadata, videoTaskId: upstream, status: NODE_STATUS_LOADING, errorDetails: undefined } };
                }));
                void pollVideoNodeTask(node, false, { slotId: task.slotId, upstreamTaskId: upstream, taskId: task.id, channelId: task.channelId });
            },
        });
        return () => registerGenerationControls(null);
    }, [handleRetryNode, pollVideoNodeTask, stopGenerationByRunningId]);
    return { startGenerationRequest, finishGenerationRequest, pollVideoNodeTask, confirmStopGeneration, handleGenerateNode, handleRetryNode };
}
