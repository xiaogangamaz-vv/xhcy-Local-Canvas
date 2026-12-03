import { SCREENSHOT_EDGE_LADDER, SCREENSHOT_JPEG_QUALITY, SCREENSHOT_MAX_DATA_URL_LENGTH, screenshotEncodeDecision } from "@/lib/canvas/canvas-screenshot";
import { imageToDataUrl } from "@/services/image-storage";
import { useGenerationTaskStore, type GenerationTaskRecord } from "@/stores/use-generation-task-store";
import type { CanvasNodeData, CanvasNodeImage } from "@/types/canvas";

// Pull look-back for Agent-triggered generations: generation_get_status hands a finished Agent
// task's result image back to the Agent exactly once, so the Agent can verify the output against
// its own must-preserve list. Compression reuses the canvas-screenshot numbers (JPEG q0.85,
// longest-edge ladder 1280→896→640, 1.2M-char dataUrl cap) — the same set the history replay uses.

export function isGenerationResultImageEligible(task: GenerationTaskRecord) {
    return task.source === "agent" && task.kind === "image" && task.status === "succeeded" && !task.deliveredResult;
}

export type GenerationResultImageSource = { url?: string; dataUrl?: string; storageKey?: string };

function usableEntry(entry?: CanvasNodeImage) {
    return entry && (entry.content || entry.storageKey) ? entry : undefined;
}

/** The result image a finished node holds: its primary batch image first, node-level content as fallback. */
export function generationResultImageSource(node?: CanvasNodeData | null): GenerationResultImageSource | undefined {
    const metadata = node?.metadata;
    if (!metadata) return undefined;
    const entries = metadata.images || [];
    const primary = usableEntry(entries.find((entry) => entry.id === metadata.primaryImageId)) || usableEntry(entries.find((entry) => entry.status === "success" && Boolean(entry.content || entry.storageKey)));
    if (primary) return { url: primary.content || undefined, storageKey: primary.storageKey };
    if (metadata.content || metadata.storageKey) return { url: metadata.content || undefined, storageKey: metadata.storageKey };
    return undefined;
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("结果图解码失败"));
        image.src = dataUrl;
    });
}

/**
 * Re-encode a result image under the shared caps: JPEG q0.85, stepping the longest edge down the
 * 1280→896→640 ladder until the dataUrl fits 1.2M chars (last rung is accepted oversized, mirroring
 * screenshotEncodeDecision). An already-JPEG input within the cap is returned untouched.
 */
export async function compressGenerationResultImage(dataUrl: string): Promise<string> {
    if (dataUrl.startsWith("data:image/jpeg") && dataUrl.length <= SCREENSHOT_MAX_DATA_URL_LENGTH) return dataUrl;
    const image = await loadImageElement(dataUrl);
    const naturalWidth = image.naturalWidth || image.width;
    const naturalHeight = image.naturalHeight || image.height;
    let fallback = dataUrl;
    for (let rung = 0; rung < SCREENSHOT_EDGE_LADDER.length; rung += 1) {
        const scale = Math.min(1, SCREENSHOT_EDGE_LADDER[rung] / Math.max(naturalWidth, naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(naturalHeight * scale));
        const context = canvas.getContext("2d");
        if (!context) return fallback;
        // JPEG has no alpha: lay white under transparent pixels instead of black.
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const encoded = canvas.toDataURL("image/jpeg", SCREENSHOT_JPEG_QUALITY);
        fallback = encoded;
        if (screenshotEncodeDecision(encoded.length, rung) !== "step-down") return encoded;
    }
    return fallback;
}

export type GenerationResultImageDeps = {
    toDataUrl: (source: GenerationResultImageSource) => Promise<string>;
    compress: (dataUrl: string) => Promise<string>;
};

const defaultDeps: GenerationResultImageDeps = {
    toDataUrl: (source) => imageToDataUrl(source),
    compress: compressGenerationResultImage,
};

/**
 * Take a finished Agent task's result image for delivery: resolves the result node's image,
 * compresses it, and stamps deliveredResult so later status queries never hand it out again.
 * Returns undefined (and stamps nothing) when the task is ineligible or the image is unreachable.
 */
export async function takeGenerationResultImage(task: GenerationTaskRecord, nodes: CanvasNodeData[], deps: GenerationResultImageDeps = defaultDeps): Promise<string | undefined> {
    if (!isGenerationResultImageEligible(task)) return undefined;
    const node = task.nodeId ? nodes.find((item) => item.id === task.nodeId) : undefined;
    const source = generationResultImageSource(node);
    if (!source) return undefined;
    const dataUrl = await deps.toDataUrl(source);
    if (!dataUrl) return undefined;
    const compressed = await deps.compress(dataUrl);
    if (!compressed) return undefined;
    useGenerationTaskStore.getState().upsertTask({ id: task.id, deliveredResult: true });
    return compressed;
}
