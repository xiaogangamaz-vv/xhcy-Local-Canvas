import { defaultConfig, resolveModelForCapability, type AiConfig } from "@/stores/use-config-store";
import { useGenerationTaskStore } from "@/stores/use-generation-task-store";
import i18n from "@/i18n";
import { ensureImagePreview, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { resolveMediaUrl, type UploadedFile } from "@/services/file-storage";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { imageMetadata, referenceUrl, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import type { NodeGenerationInput } from "@/components/canvas/canvas-node-generation";
import type { CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import type { CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import type { ReferenceImage } from "@/types/image";
import { CanvasNodeType, type CanvasAssistantSession, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import { clampGenerationCount } from "@/lib/canvas/generation-count";

export const NODE_STATUS_IDLE = "idle" as const;
export const NODE_STATUS_LOADING = "loading" as const;
export const NODE_STATUS_SUCCESS = "success" as const;
export const NODE_STATUS_ERROR = "error" as const;

export const VIDEO_NODE_MAX_WIDTH = 420;
export const VIDEO_NODE_MAX_HEIGHT = 420;

export function applyGeneratedVideo(item: CanvasNodeData, video: UploadedFile, extra: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    const videoSize = fitNodeSize(video.width || item.width, video.height || item.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
    return {
        ...item,
        width: videoSize.width,
        height: videoSize.height,
        position: { x: item.position.x + item.width / 2 - videoSize.width / 2, y: item.position.y + item.height / 2 - videoSize.height / 2 },
        metadata: { ...item.metadata, ...videoMetadata(video), ...extra },
    };
}

export function imageExtension(dataUrl: string) {
    return dataUrl.match(/^data:image[/]([^;]+)/)?.[1] || dataUrl.match(/image[/]([^;]+)/)?.[1] || "png";
}

export function audioExtension(mimeType?: string) {
    if (mimeType?.includes("wav")) return "wav";
    if (mimeType?.includes("opus")) return "opus";
    if (mimeType?.includes("aac")) return "aac";
    if (mimeType?.includes("flac")) return "flac";
    if (mimeType?.includes("pcm")) return "pcm";
    return "mp3";
}

export function generationReferenceUrls(context: { referenceImages: ReferenceImage[]; referenceVideos: Array<{ storageKey?: string; url?: string }>; referenceAudios?: Array<{ storageKey?: string; url?: string }> }) {
    return [
        ...context.referenceImages.map(referenceUrl).filter((url): url is string => Boolean(url)),
        ...context.referenceVideos.map((video) => video.storageKey || video.url).filter((url): url is string => Boolean(url)),
        ...(context.referenceAudios || []).map((audio) => audio.storageKey || audio.url).filter((url): url is string => Boolean(url)),
    ];
}

export async function resolveMetadataReferences(metadata: CanvasNodeMetadata) {
    if (metadata.generationType !== "edit") return [];
    if (!metadata.references?.length) return null;
    const references = await Promise.all(
        metadata.references.map(async (url, index) => {
            const dataUrl = url.startsWith("image:") ? await resolveImageUrl(url, "") : url;
            return dataUrl ? { id: `${index}`, name: `reference-${index}.png`, type: "image/png", dataUrl, storageKey: url.startsWith("image:") ? url : undefined } : null;
        }),
    );
    return references.every(Boolean) ? (references as ReferenceImage[]) : null;
}

// dataUrl 图片落本地存储必须串行：首次打开含多张 dataUrl 图的项目时，并行 uploadImage 会同时触发
// localforage 为 image_files/image_previews 建表升级，升级互相阻塞可让项目打开永久停在骨架屏（实测 18 张必现、8 张正常）。
// 串行队列只约束落存储这一步，storageKey 解析仍并行。
function createUploadQueue() {
    let tail: Promise<unknown> = Promise.resolve();
    return (content: string) => {
        const run = tail.then(() => uploadImage(content));
        tail = run.catch(() => undefined);
        return run;
    };
}

export async function hydrateCanvasImages(nodes: CanvasNodeData[]) {
    const uploadQueued = createUploadQueue();
    return Promise.all(
        nodes.map(async (node) => {
            const metadata = node.metadata;
            const content = metadata?.content;
            if ((node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) && metadata?.storageKey) return { ...node, metadata: { ...metadata, content: await resolveMediaUrl(metadata.storageKey, content) } };
            // 角色卡锁定图走图片存储（uploadImage/imageMetadata）：重载后旧 blob URL 必死，必须与图片同口径 resolveImageUrl 换新，
            // 否则正常角色卡也会破图、并被源缺失提示误报。无 storageKey（外链/dataURL）时 resolveImageUrl 原样返回 fallback。
            if (node.type === CanvasNodeType.Character && metadata?.storageKey) {
                void ensureImagePreview(metadata.storageKey);
                // 多图批次（生图面板数量 >1）同口径换新地址，否则重开后批次切换只剩死 blob。
                const images = await Promise.all(
                    (metadata.images || []).map(async (image) => {
                        if (!image.content) return image;
                        void ensureImagePreview(image.storageKey);
                        return { ...image, content: await resolveImageUrl(image.storageKey, image.content) };
                    }),
                );
                return { ...node, metadata: { ...metadata, content: await resolveImageUrl(metadata.storageKey, content), images } };
            }
            if (node.type !== CanvasNodeType.Image || !metadata || !content) return node;
            const images = await Promise.all(
                (metadata.images || []).map(async (image) => {
                    if (!image.content) return image;
                    void ensureImagePreview(image.storageKey);
                    return { ...image, content: await resolveImageUrl(image.storageKey, image.content) };
                }),
            );
            if (metadata.storageKey) {
                void ensureImagePreview(metadata.storageKey);
                return { ...node, metadata: { ...metadata, content: await resolveImageUrl(metadata.storageKey, content), images } };
            }
            if (!content.startsWith("data:image/")) return node;
            try {
                return { ...node, metadata: { ...metadata, ...imageMetadata(await uploadQueued(content)) } };
            } catch {
                // 单张图片落存储失败（如 SVG 解码/预览生成失败）不许拖垮整个项目打开：
                // 保留原 dataUrl 内容照常渲染，节点面失败态会如实显形。
                return node;
            }
        }),
    );
}

export async function hydrateAssistantImages(sessions: CanvasAssistantSession[]) {
    const uploadQueued = createUploadQueue();
    const hydrateItem = async <T extends { dataUrl?: string; storageKey?: string }>(item: T) => {
        if (item.storageKey) return { ...item, dataUrl: await resolveImageUrl(item.storageKey, item.dataUrl) };
        if (item.dataUrl?.startsWith("data:image/")) {
            try {
                const image = await uploadQueued(item.dataUrl);
                return { ...item, dataUrl: image.url, storageKey: image.storageKey };
            } catch {
                return item;
            }
        }
        return item;
    };
    return Promise.all(
        sessions.map(async (session) => ({
            ...session,
            messages: await Promise.all(
                session.messages.map(async (message) => ({
                    ...message,
                    references: await Promise.all((message.references || []).map(hydrateItem)),
                })),
            ),
        })),
    );
}

export function getGenerationCount(count: string) {
    return clampGenerationCount(count);
}

export function getInputSummary(inputs: NodeGenerationInput[]) {
    const resources = [...new Map(inputs.flatMap((input) => (input.type === "group" ? input.children : [input])).map((input) => [input.nodeId, input])).values()];
    return {
        textCount: resources.filter((input) => input.type === "text").length,
        imageCount: resources.filter((input) => input.type === "image").length,
        videoCount: resources.filter((input) => input.type === "video").length,
        audioCount: resources.filter((input) => input.type === "audio").length,
    };
}

export function buildGenerationConfig(config: AiConfig, node: CanvasNodeData | undefined, mode: CanvasNodeGenerationMode): AiConfig {
    return {
        ...config,
        model: resolveModelForCapability(config, node?.metadata?.model, mode),
        reasoningEffort: node?.metadata?.reasoningEffort || config.reasoningEffort || defaultConfig.reasoningEffort,
        temperature: node?.metadata?.temperature ?? config.temperature,
        topP: node?.metadata?.topP ?? config.topP,
        maxTokens: node?.metadata?.maxTokens ?? config.maxTokens,
        quality: node?.metadata?.quality || config.quality || defaultConfig.quality,
        size: node?.metadata?.size || config.size || defaultConfig.size,
        background: node?.metadata?.background ?? config.background ?? defaultConfig.background,
        seed: node?.metadata?.seed || config.seed || "",
        layerSizeTier: node?.metadata?.layerSizeTier ?? config.layerSizeTier,
        negativePrompt: node?.metadata?.negativePrompt || config.negativePrompt || "",
        videoSeconds: node?.metadata?.seconds || config.videoSeconds || defaultConfig.videoSeconds,
        vquality: node?.metadata?.vquality || config.vquality || defaultConfig.vquality,
        videoGenerateAudio: node?.metadata?.generateAudio || config.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node?.metadata?.watermark || config.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node?.metadata?.videoMode || config.videoMode || defaultConfig.videoMode,
        videoSubMode: node?.metadata?.videoSubMode ?? config.videoSubMode,
        videoModelVersion: node?.metadata?.videoModelVersion ?? config.videoModelVersion,
        videoMotionMode: node?.metadata?.videoMotionMode ?? config.videoMotionMode,
        videoTtsSpeakerId: node?.metadata?.videoTtsSpeakerId ?? config.videoTtsSpeakerId,
        videoTtsContent: node?.metadata?.videoTtsContent ?? config.videoTtsContent,
        videoRestyleId: node?.metadata?.videoRestyleId ?? config.videoRestyleId,
        videoOriginalSound: node?.metadata?.videoOriginalSound ?? config.videoOriginalSound,
        videoKeyframeId: node?.metadata?.videoKeyframeId ?? config.videoKeyframeId,
        videoMaskId: node?.metadata?.videoMaskId ?? config.videoMaskId,
        audioVoice: node?.metadata?.audioVoice || config.audioVoice || defaultConfig.audioVoice,
        audioFormat: node?.metadata?.audioFormat || config.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node?.metadata?.audioSpeed || config.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node?.metadata?.audioInstructions || config.audioInstructions || defaultConfig.audioInstructions,
        audioEmotion: node?.metadata?.audioEmotion ?? config.audioEmotion,
        audioPitch: node?.metadata?.audioPitch ?? config.audioPitch,
        audioVol: node?.metadata?.audioVol ?? config.audioVol,
        audioModifyPitch: node?.metadata?.audioModifyPitch ?? config.audioModifyPitch,
        audioModifyIntensity: node?.metadata?.audioModifyIntensity ?? config.audioModifyIntensity,
        audioModifyTimbre: node?.metadata?.audioModifyTimbre ?? config.audioModifyTimbre,
        audioSoundEffect: node?.metadata?.audioSoundEffect ?? config.audioSoundEffect,
        count: String(node?.metadata?.count || (mode === "image" ? config.canvasImageCount || config.count : config.count) || defaultConfig.count),
    };
}

export function hasResumableVideoTask(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Video && Boolean(node.metadata?.videoTaskId) && !node.metadata?.content;
}

export function resetInterruptedGeneration(nodes: CanvasNodeData[]) {
    const taskStore = useGenerationTaskStore.getState();
    return nodes.map((node) => {
        if (node.metadata?.status !== "loading") return node;
        if (hasResumableVideoTask(node)) return node;
        const task = node.metadata?.taskId ? taskStore.tasks.find((item) => item.id === node.metadata?.taskId) : undefined;
        if (task?.upstreamTaskId && node.type === CanvasNodeType.Video && !node.metadata?.content) {
            // The task record kept the upstream id even if the node metadata lost it; restore it so
            // the existing video resume polling picks this node up with unchanged behavior.
            return { ...node, metadata: { ...node.metadata, videoTaskId: task.upstreamTaskId } };
        }
        // Synchronous generations (image/text/audio) have no upstream id to resume from: the result
        // is lost with the page, but the provider may already have charged. Say so honestly and mark
        // the bound task submission_unknown instead of a plain failure.
        const kind = node.metadata?.generationMode || (node.type === CanvasNodeType.Image ? "image" : node.type === CanvasNodeType.Text ? "text" : node.type === CanvasNodeType.Audio ? "audio" : node.type === CanvasNodeType.Video ? "video" : undefined);
        const isSyncKind = kind === "image" || kind === "text" || kind === "audio";
        const errorDetails = i18n.t(isSyncKind ? "canvas.generation.interruptedUnknown" : "canvas.generation.interrupted");
        if (task && (task.status === "running" || task.status === "queued")) {
            taskStore.finishTask(task.id, isSyncKind ? { status: "submission_unknown", error: errorDetails } : { status: "failed", error: errorDetails });
        }
        return {
            ...node,
            metadata: {
                ...node.metadata,
                status: "error" as const,
                errorDetails,
                images: node.metadata.images?.map((image) => (image.status === "loading" ? { ...image, status: "error" as const, errorDetails } : image)),
                texts: node.metadata.texts?.map((text) => (text.status === "loading" ? { ...text, status: "error" as const, errorDetails } : text)),
            },
        };
    });
}

export function isGenerationCanceled(error: unknown) {
    return error instanceof Error && (error.message === i18n.t("common.requestCanceled") || error.name === "AbortError");
}

export function findRetrySourceNode(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const queue = connections.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId);
    const visited = new Set<string>();
    while (queue.length) {
        const id = queue.shift()!;
        if (visited.has(id)) continue;
        visited.add(id);
        const node = nodes.find((item) => item.id === id);
        if (node?.type === CanvasNodeType.Config) return node;
        connections.filter((connection) => connection.toNodeId === id).forEach((connection) => queue.push(connection.fromNodeId));
    }
    return null;
}

export function sourceNodeReferenceImages(node: CanvasNodeData | null) {
    if (!node || node.type !== CanvasNodeType.Image || !node.metadata?.content) return [];
    return [
        {
            id: node.id,
            name: `${node.title || node.id}.png`,
            type: node.metadata.mimeType || "image/png",
            dataUrl: node.metadata.content,
            storageKey: node.metadata.storageKey,
        },
    ];
}

export function isAudioFile(file: File) {
    return file.type.startsWith("audio/") || /\.(mp3|wav)$/i.test(file.name);
}

export function buildAngleLabel(params: CanvasImageAngleParams) {
    const horizontal = params.horizontalAngle === 0 ? i18n.t("canvas.generation.front") : params.horizontalAngle > 0 ? i18n.t("canvas.generation.rotateRight", { angle: params.horizontalAngle }) : i18n.t("canvas.generation.rotateLeft", { angle: Math.abs(params.horizontalAngle) });
    const pitch = params.pitchAngle === 0 ? i18n.t("canvas.generation.level") : params.pitchAngle > 0 ? i18n.t("canvas.generation.topDown", { angle: params.pitchAngle }) : i18n.t("canvas.generation.lowAngle", { angle: Math.abs(params.pitchAngle) });
    return i18n.t("canvas.generation.angleLabel", { horizontal, pitch, distance: params.cameraDistance.toFixed(1), lens: i18n.t(params.wideAngle ? "canvas.editors.wide" : "canvas.editors.standard") });
}

export function buildAnglePrompt(params: CanvasImageAngleParams) {
    return i18n.t("canvas.generation.anglePrompt", { angle: buildAngleLabel(params) });
}
