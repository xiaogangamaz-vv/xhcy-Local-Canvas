import { useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Checkbox, Modal, Radio } from "antd";
import { Check, LoaderCircle, Mic, Square, TriangleAlert } from "lucide-react";
import { nanoid } from "nanoid";
import { useTranslation } from "react-i18next";

import { AudioSettingsPanel } from "@/components/audio-settings-panel";
import { ModelPicker } from "@/components/model-picker";
import { canvasThemes } from "@/lib/canvas-theme";
import { audioMetadata, buildAudioGenerationMetadata } from "@/lib/canvas/canvas-node-factory";
import { NODE_STATUS_ERROR } from "@/lib/canvas/canvas-generation-helpers";
import {
    buildDubbingNodeSpecs,
    dubbingSourceText,
    registerDubbingTaskController,
    runDubbingSegments,
    splitTextSegments,
    storyboardDubbingSegments,
    unregisterDubbingTaskController,
    type DubbingSegment,
    type DubbingSegmentStatus,
} from "@/lib/canvas/dubbing";
import { acquireGenerationSlot, releaseGenerationSlot } from "@/lib/canvas/generation-scheduler";
import { readNodeStoryboardMirror } from "@/lib/canvas/storyboard-mirror";
import type { VoicePreset } from "@/lib/canvas/voice-library";
import { requestAudioGeneration, storeGeneratedAudio } from "@/services/api/audio";
import { useAgentStore } from "@/stores/use-agent-store";
import { isGenerationTaskTerminal, useGenerationTaskStore } from "@/stores/use-generation-task-store";
import { defaultConfig, resolveModelForCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

import { useVoiceLibrary, VoicePresetBar } from "./voice-preset-bar";

type DubbingMode = "whole" | "lines" | "shots";

type SegmentUiState = { status: DubbingSegmentStatus; error?: string };

type CanvasDubbingDialogProps = {
    node: CanvasNodeData;
    open: boolean;
    onClose: () => void;
};

/** 与提示词面板 buildNodeConfig 相同的音频参数优先级：节点 metadata > 全局配置 > 默认。 */
function initialDubbingConfig(globalConfig: AiConfig, node: CanvasNodeData): AiConfig {
    return {
        ...globalConfig,
        model: resolveModelForCapability(globalConfig, node.metadata?.model, "audio"),
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        audioEmotion: node.metadata?.audioEmotion ?? globalConfig.audioEmotion,
        audioPitch: node.metadata?.audioPitch ?? globalConfig.audioPitch,
        audioVol: node.metadata?.audioVol ?? globalConfig.audioVol,
        audioModifyPitch: node.metadata?.audioModifyPitch ?? globalConfig.audioModifyPitch,
        audioModifyIntensity: node.metadata?.audioModifyIntensity ?? globalConfig.audioModifyIntensity,
        audioModifyTimbre: node.metadata?.audioModifyTimbre ?? globalConfig.audioModifyTimbre,
        audioSoundEffect: node.metadata?.audioSoundEffect ?? globalConfig.audioSoundEffect,
    };
}

export function CanvasDubbingDialog({ node, open, onClose }: CanvasDubbingDialogProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const library = useVoiceLibrary();

    const [config, setConfig] = useState<AiConfig>(() => initialDubbingConfig(globalConfig, node));
    const [appliedPresetId, setAppliedPresetId] = useState<string | null>(null);
    const [running, setRunning] = useState(false);
    const [segmentStates, setSegmentStates] = useState<Record<string, SegmentUiState>>({});
    const [summary, setSummary] = useState<string | null>(null);
    const abortRef = useRef<AbortController | null>(null);

    const sourceText = useMemo(() => dubbingSourceText(node), [node]);
    const mirror = useMemo(() => readNodeStoryboardMirror(node), [node]);
    const shotSegments = useMemo(() => (mirror ? storyboardDubbingSegments(mirror) : []), [mirror]);
    const lineSegments = useMemo(() => splitTextSegments(sourceText), [sourceText]);

    const [mode, setMode] = useState<DubbingMode>(() => (shotSegments.length ? "shots" : "whole"));
    const segments = useMemo<DubbingSegment[]>(() => {
        if (mode === "shots") return shotSegments;
        if (mode === "lines") return lineSegments;
        return sourceText ? [{ key: "whole", text: sourceText, label: node.title || t("canvas.dubbing.modeWhole") }] : [];
    }, [mode, shotSegments, lineSegments, sourceText, node.title, t]);

    const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set());
    const segmentSignature = `${mode}:${segments.map((segment) => segment.key).join(",")}`;
    useEffect(() => {
        setCheckedKeys(new Set(segments.map((segment) => segment.key)));
        setSegmentStates({});
        setSummary(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [segmentSignature]);

    useEffect(
        () => () => {
            abortRef.current?.abort();
        },
        [],
    );

    const selectedSegments = segments.filter((segment) => checkedKeys.has(segment.key));
    const doneCount = segments.filter((segment) => segmentStates[segment.key]?.status === "succeeded" || segmentStates[segment.key]?.status === "failed").length;

    const applyPreset = (presetConfig: { model: string; audioVoice: string; audioFormat: string; audioSpeed: string; audioInstructions: string }, preset: VoicePreset) => {
        setConfig((current) => ({
            ...current,
            ...(presetConfig.model ? { model: presetConfig.model } : {}),
            audioVoice: presetConfig.audioVoice,
            audioFormat: presetConfig.audioFormat,
            audioSpeed: presetConfig.audioSpeed,
            audioInstructions: presetConfig.audioInstructions,
        }));
        setAppliedPresetId(preset.id);
    };

    const run = async () => {
        const applyOps = useAgentStore.getState().canvasContext?.applyOps;
        if (!applyOps) {
            message.error(t("canvas.dubbing.bridgeMissing"));
            return;
        }
        if (!selectedSegments.length || running) return;
        const runConfig = { ...config };
        // 预设溯源只在参数与预设逐项一致时才记：选过预设又手改了参数，就按手工参数处理、不冒名。
        const preset = appliedPresetId ? library.presets.find((item) => item.id === appliedPresetId) : undefined;
        const provenance =
            preset && preset.voice === runConfig.audioVoice && preset.format === runConfig.audioFormat && preset.speed === runConfig.audioSpeed && preset.instructions === runConfig.audioInstructions && (!preset.model || preset.model === runConfig.model)
                ? { voicePresetId: preset.id, voicePresetName: preset.name }
                : undefined;

        const controller = new AbortController();
        abortRef.current = controller;
        setRunning(true);
        setSummary(null);
        setSegmentStates((current) => {
            const next = { ...current };
            selectedSegments.forEach((segment) => {
                next[segment.key] = { status: "pending" };
            });
            return next;
        });

        const specs = buildDubbingNodeSpecs(node, selectedSegments, nanoid, provenance);

        // B3 收编：整批一条任务记录（source="dubbing"），整批占一个调度槽——调度器按记录
        // 状态放行，同一条记录二次 acquire 会被拒，所以段间不释放、整批结束才 release。
        // 任务中心取消经注册表转发到本 controller（排队中则先由调度器结清排队记录）。
        // 终态口径与工作台批次一致：有成功记 succeeded + 成败计数，全败记 failed + 首条
        // 失败原文；失败原文同时已落在各失败节点的 errorDetails 上，不静默。
        const task = useGenerationTaskStore.getState().startTask({ source: "dubbing", kind: "audio", nodeId: node.id, model: runConfig.model, promptSummary: selectedSegments[0]?.text, status: "queued" });
        registerDubbingTaskController(task.id, controller);
        let progressSucceeded = 0;
        let progressFailed = 0;
        try {
            try {
                await acquireGenerationSlot(task.id, controller.signal);
            } catch {
                // 排队期间被取消：任务中心取消已由调度器把记录结清为 cancelled，不覆盖该状态；
                // 对话框内点停止时记录还停在 queued，由这里结清。
                const current = useGenerationTaskStore.getState().tasks.find((item) => item.id === task.id);
                if (current && !isGenerationTaskTerminal(current.status)) useGenerationTaskStore.getState().finishTask(task.id, { status: "cancelled" });
                setSummary(t("canvas.dubbing.cancelledSummary", { ok: 0 }));
                return;
            }
            const result = await runDubbingSegments(selectedSegments, specs, {
                createNode: async (spec) => {
                    const snapshot = applyOps([{ type: "add_node", id: spec.id, nodeType: CanvasNodeType.Audio, title: spec.title, position: spec.position, width: spec.width, height: spec.height, metadata: spec.metadata }]);
                    return Boolean(snapshot.receipt) && !snapshot.receipt?.failed.length;
                },
                connectNode: async (nodeId) => {
                    // 连线尽力而为：kind 准入不收的组合（如音频→音频）回执失败也无妨，节点已落盘。
                    applyOps([{ type: "connect_nodes", fromNodeId: node.id, toNodeId: nodeId }]);
                },
                generate: async (text, signal) => storeGeneratedAudio(await requestAudioGeneration(runConfig, text, { signal }), runConfig.audioFormat),
                completeNode: async (nodeId, audio) => {
                    applyOps([{ type: "update_node", id: nodeId, metadata: { ...audioMetadata(audio), ...buildAudioGenerationMetadata(runConfig) } }]);
                },
                failNode: async (nodeId, error) => {
                    applyOps([{ type: "update_node", id: nodeId, metadata: { status: NODE_STATUS_ERROR, errorDetails: error } }]);
                },
                removeNode: async (nodeId) => {
                    applyOps([{ type: "delete_node", id: nodeId }]);
                },
                onSegmentStatus: (index, status, error) => {
                    const segment = selectedSegments[index];
                    if (!segment) return;
                    setSegmentStates((current) => ({ ...current, [segment.key]: { status, error } }));
                    if (status === "succeeded" || status === "failed") {
                        if (status === "succeeded") progressSucceeded += 1;
                        else progressFailed += 1;
                        useGenerationTaskStore.getState().upsertTask({ id: task.id, successCount: progressSucceeded, failCount: progressFailed });
                    }
                },
            }, controller.signal);

            if (result.createdNodeIds.length) applyOps([{ type: "select_nodes", ids: result.createdNodeIds }]);
            setSummary(
                result.cancelled
                    ? t("canvas.dubbing.cancelledSummary", { ok: result.succeeded })
                    : t("canvas.dubbing.doneSummary", { ok: result.succeeded, fail: result.failed.length }),
            );
            const failPatch = result.failed.length ? { failCount: result.failed.length, error: result.failed[0].error } : { failCount: 0 };
            if (result.cancelled) useGenerationTaskStore.getState().finishTask(task.id, { status: "cancelled", successCount: result.succeeded, ...failPatch });
            else if (result.succeeded === 0 && result.failed.length) useGenerationTaskStore.getState().finishTask(task.id, { status: "failed", successCount: 0, ...failPatch });
            else useGenerationTaskStore.getState().finishTask(task.id, { status: "succeeded", successCount: result.succeeded, ...failPatch });
        } catch (error) {
            // 编排层预期外的异常也不静默：原文进任务记录，对话框给出失败汇总。
            const errorMessage = error instanceof Error ? error.message : String(error);
            useGenerationTaskStore.getState().finishTask(task.id, { status: "failed", error: errorMessage, successCount: progressSucceeded, failCount: progressFailed });
            setSummary(t("canvas.dubbing.doneSummary", { ok: progressSucceeded, fail: progressFailed }));
        } finally {
            releaseGenerationSlot(task.id);
            unregisterDubbingTaskController(task.id);
            setRunning(false);
            abortRef.current = null;
        }
    };

    return (
        <Modal
            title={
                <span className="flex items-center gap-2">
                    <Mic className="size-4" />
                    {t("canvas.dubbing.title")}
                </span>
            }
            open={open}
            centered
            width={700}
            onCancel={() => {
                if (!running) onClose();
            }}
            closable={!running}
            maskClosable={!running}
            destroyOnHidden
            footer={
                <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 truncate text-left text-sm" style={{ color: theme.node.muted }}>
                        {running ? t("canvas.dubbing.generating", { done: doneCount, total: selectedSegments.length }) : summary || ""}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                        <Button onClick={onClose} disabled={running}>
                            {t("canvas.dubbing.close")}
                        </Button>
                        {running ? (
                            <Button danger icon={<Square className="size-3.5" />} onClick={() => abortRef.current?.abort()}>
                                {t("canvas.dubbing.stop")}
                            </Button>
                        ) : (
                            <Button type="primary" icon={<Mic className="size-3.5" />} disabled={!selectedSegments.length} onClick={() => void run()}>
                                {t("canvas.dubbing.generate", { count: selectedSegments.length })}
                            </Button>
                        )}
                    </div>
                </div>
            }
        >
            <div data-canvas-no-zoom className="space-y-5 pt-2" style={{ color: theme.node.text }} onWheelCapture={(event) => event.stopPropagation()}>
                <div className="space-y-2.5">
                    <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                        {t("canvas.dubbing.sourceMode")}
                    </div>
                    <Radio.Group value={mode} onChange={(event) => setMode(event.target.value as DubbingMode)} disabled={running}>
                        <Radio.Button value="whole">{t("canvas.dubbing.modeWhole")}</Radio.Button>
                        <Radio.Button value="lines" disabled={lineSegments.length < 2}>
                            {t("canvas.dubbing.modeLines")}
                        </Radio.Button>
                        <Radio.Button value="shots" disabled={!shotSegments.length}>
                            {t("canvas.dubbing.modeShots")}
                        </Radio.Button>
                    </Radio.Group>
                    {mode === "shots" && !shotSegments.length ? (
                        <div className="text-xs" style={{ color: theme.node.muted }}>
                            {t("canvas.dubbing.noShots")}
                        </div>
                    ) : null}
                </div>

                <div className="space-y-2">
                    <div className="flex items-center justify-between">
                        <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                            {t("canvas.dubbing.segments")}
                        </div>
                        <Checkbox
                            checked={segments.length > 0 && checkedKeys.size === segments.length}
                            indeterminate={checkedKeys.size > 0 && checkedKeys.size < segments.length}
                            disabled={running || !segments.length}
                            onChange={(event) => setCheckedKeys(event.target.checked ? new Set(segments.map((segment) => segment.key)) : new Set())}
                        >
                            {t("canvas.dubbing.selectAll")}
                        </Checkbox>
                    </div>
                    <div className="thin-scrollbar max-h-56 space-y-1.5 overflow-y-auto pr-1">
                        {segments.length ? (
                            segments.map((segment) => {
                                const state = segmentStates[segment.key];
                                return (
                                    <div key={segment.key} className="rounded-xl px-3 py-2" style={{ background: theme.node.fill }}>
                                        <div className="flex items-start gap-2.5">
                                            <Checkbox
                                                className="mt-0.5"
                                                checked={checkedKeys.has(segment.key)}
                                                disabled={running}
                                                onChange={(event) =>
                                                    setCheckedKeys((current) => {
                                                        const next = new Set(current);
                                                        if (event.target.checked) next.add(segment.key);
                                                        else next.delete(segment.key);
                                                        return next;
                                                    })
                                                }
                                            />
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-2">
                                                    <span className="truncate text-sm font-medium">{segment.label}</span>
                                                    {segment.speaker ? (
                                                        <span className="shrink-0 rounded-full px-1.5 py-0.5 text-[11px]" style={{ background: theme.toolbar.panel, color: theme.node.muted }}>
                                                            {t("canvas.dubbing.speaker")}：{segment.speaker}
                                                        </span>
                                                    ) : null}
                                                    {state?.status === "running" ? <LoaderCircle className="size-3.5 shrink-0 animate-spin" /> : null}
                                                    {state?.status === "succeeded" ? <Check className="size-3.5 shrink-0" /> : null}
                                                    {state?.status === "failed" ? <TriangleAlert className="size-3.5 shrink-0" style={{ color: theme.error.strong }} /> : null}
                                                </div>
                                                <div className="mt-0.5 line-clamp-2 text-xs leading-5" style={{ color: theme.node.muted }}>
                                                    {segment.text}
                                                </div>
                                                {state?.status === "failed" && state.error ? (
                                                    <div className="mt-1 text-xs leading-5" style={{ color: theme.error.strong }}>
                                                        {state.error}
                                                    </div>
                                                ) : null}
                                            </div>
                                        </div>
                                    </div>
                                );
                            })
                        ) : (
                            <div className="text-sm" style={{ color: theme.node.muted }}>
                                {t("canvas.dubbing.noText")}
                            </div>
                        )}
                    </div>
                </div>

                <div className="space-y-3">
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-medium" style={{ color: theme.node.muted }}>
                            {t("settingsPanels.model.select")}
                        </span>
                        <ModelPicker config={config} value={config.model} onChange={(model) => setConfig((current) => ({ ...current, model }))} capability="audio" onMissingConfig={() => openConfigDialog(true)} className="max-w-[220px]" />
                    </div>
                    <VoicePresetBar
                        theme={theme}
                        library={library}
                        current={{ model: config.model, audioVoice: config.audioVoice, audioFormat: config.audioFormat, audioSpeed: config.audioSpeed, audioInstructions: config.audioInstructions }}
                        onApply={applyPreset}
                    />
                    <AudioSettingsPanel
                        config={config}
                        theme={theme}
                        showTitle={false}
                        showPresets={false}
                        className="space-y-4"
                        onConfigChange={(key, value) => setConfig((current) => ({ ...current, [key]: value }))}
                    />
                </div>
            </div>
        </Modal>
    );
}
