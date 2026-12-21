import { getNodeSpec, NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { deriveTextNodeSize } from "@/lib/canvas/text-node-size";
import type { AiConfig } from "@/stores/use-config-store";
import type { UploadedImage } from "@/services/image-storage";
import type { UploadedFile } from "@/services/file-storage";
import type { ReferenceImage } from "@/types/image";
import { CanvasNodeType, type CanvasImageGenerationType, type CanvasNodeData, type CanvasNodeMetadata, type CanvasNodeTypeId, type Position } from "@/types/canvas";

export function createCanvasNode(type: CanvasNodeTypeId, position: Position, metadata?: CanvasNodeMetadata): CanvasNodeData {
    const spec = getNodeSpec(type);
    const id = `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const mergedMetadata = { ...spec.metadata, ...metadata };
    // 文本节点建时即按标题+正文派生尺寸（空文本中档、短文小卡），中心对齐落点不跳动；
    // 派生不了（生成中占位等）回落规格尺寸，之后由画布收敛 effect 接管。
    const textSize = type === CanvasNodeType.Text ? deriveTextNodeSize({ id, type, title: spec.title, position, width: spec.width, height: spec.height, metadata: mergedMetadata }) : null;
    const width = textSize?.width ?? spec.width;
    const height = textSize?.height ?? spec.height;

    return {
        id,
        type,
        title: spec.title,
        position: {
            x: position.x - width / 2,
            y: position.y - height / 2,
        },
        width,
        height,
        metadata: mergedMetadata,
    };
}

export function imageMetadata(image: UploadedImage): CanvasNodeMetadata {
    return { content: image.url, storageKey: image.storageKey, status: "success", naturalWidth: image.width, naturalHeight: image.height, bytes: image.bytes, mimeType: image.mimeType };
}

export function videoMetadata(video: UploadedFile): CanvasNodeMetadata {
    return { content: video.url, storageKey: video.storageKey, status: "success", naturalWidth: video.width, naturalHeight: video.height, bytes: video.bytes, mimeType: video.mimeType || "video/mp4", durationMs: video.durationMs };
}

export function audioMetadata(audio: UploadedFile): CanvasNodeMetadata {
    return { content: audio.url, storageKey: audio.storageKey, status: "success", bytes: audio.bytes, mimeType: audio.mimeType || "audio/mpeg", durationMs: audio.durationMs };
}

export function referenceUrl(image: ReferenceImage) {
    return image.storageKey || image.url || (!image.dataUrl.startsWith("data:") ? image.dataUrl : undefined);
}

export function buildImageGenerationMetadata(type: CanvasImageGenerationType, config: AiConfig, count: number, references: ReferenceImage[]): CanvasNodeMetadata {
    return {
        generationType: type,
        model: config.model,
        size: config.size,
        quality: config.quality,
        ...(config.background ? { background: config.background } : {}),
        // seed / 负面提示词留痕：记当次实际带上的值（seed 留空 = 随机、不可复现，故不记），便于按结果节点复现。
        ...(config.seed?.trim() ? { seed: config.seed.trim() } : {}),
        ...(config.negativePrompt?.trim() ? { negativePrompt: config.negativePrompt.trim() } : {}),
        count,
        references: references.map(referenceUrl).filter((url): url is string => Boolean(url)),
    };
}

export function buildAudioGenerationMetadata(config: AiConfig): CanvasNodeMetadata {
    return {
        model: config.model,
        audioVoice: config.audioVoice,
        audioFormat: config.audioFormat,
        audioSpeed: config.audioSpeed,
        audioInstructions: config.audioInstructions,
        // MiniMax 语音参数留痕：只记实际设置过的值（空/缺省不记，与请求体默认不发送同口径）。
        ...(config.audioEmotion ? { audioEmotion: config.audioEmotion } : {}),
        ...(config.audioPitch ? { audioPitch: config.audioPitch } : {}),
        ...(config.audioVol ? { audioVol: config.audioVol } : {}),
        ...(config.audioModifyPitch ? { audioModifyPitch: config.audioModifyPitch } : {}),
        ...(config.audioModifyIntensity ? { audioModifyIntensity: config.audioModifyIntensity } : {}),
        ...(config.audioModifyTimbre ? { audioModifyTimbre: config.audioModifyTimbre } : {}),
        ...(config.audioSoundEffect ? { audioSoundEffect: config.audioSoundEffect } : {}),
    };
}

export function applyNodeConfigPatch(node: CanvasNodeData, patch: Partial<CanvasNodeData["metadata"]>) {
    const safePatch = patch || {};
    const next = { ...node, metadata: { ...node.metadata, ...safePatch } };
    const spec = node.type === CanvasNodeType.Video ? NODE_DEFAULT_SIZE[CanvasNodeType.Video] : NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const size = typeof safePatch.size === "string" && !node.metadata?.content ? nodeSizeFromRatio(safePatch.size, spec.width, spec.height) : null;
    return size && (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video) ? { ...next, ...size, position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 } } : next;
}
