import { getImageBlob } from "@/services/image-storage";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export type CanvasImageSource = {
    content?: string;
    storageKey?: string;
};

/**
 * 取节点「要复制的那张图」的来源，口径与 canvas-node.tsx 的主图渲染一致：
 * 批量图组取 primaryImageId 指向的条目（缺省第一张），条目缺字段时回落节点自身；
 * 单图取节点自身。content 是下载动作（saveAs）用的同一份原图引用，storageKey 指向
 * image-storage 里存的原图 Blob；画布上渲染的 WebP 预览图不在此列，绝不复制预览图。
 */
export function primaryImageSource(node: CanvasNodeData): CanvasImageSource | undefined {
    if (node.type !== CanvasNodeType.Image) return undefined;
    const metadata = node.metadata;
    if (!metadata) return undefined;
    const images = metadata.images || [];
    if (images.length) {
        const primary = images.find((image) => image.id === metadata.primaryImageId) || images[0];
        const source: CanvasImageSource = { content: primary?.content || metadata.content, storageKey: primary?.storageKey || metadata.storageKey };
        return source.content || source.storageKey ? source : undefined;
    }
    const source: CanvasImageSource = { content: metadata.content, storageKey: metadata.storageKey };
    return source.content || source.storageKey ? source : undefined;
}

export type ClipboardWritePlan = { action: "write"; mode: "direct" | "reencode" } | { action: "error"; reason: "unsupported" };

/**
 * 写入载荷决策（纯函数）：系统剪贴板只保证 PNG 图片可被其他应用粘贴——
 * 原图本身是 PNG 时直写原字节；其余格式（JPEG/WebP 等）先解码再重编码为 PNG
 * （从解码像素重编码是无损的）。浏览器没有 clipboard.write 或 ClipboardItem 时不可写。
 */
export function planClipboardWrite(sourceType: string, capability: { hasWrite: boolean; hasClipboardItem: boolean }): ClipboardWritePlan {
    if (!capability.hasWrite || !capability.hasClipboardItem) return { action: "error", reason: "unsupported" };
    return { action: "write", mode: sourceType === "image/png" ? "direct" : "reencode" };
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
    const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(dataUrl);
    if (!match) return null;
    const type = match[1] || "application/octet-stream";
    if (match[2]) {
        const binary = atob(match[3].replace(/\s/g, ""));
        const buffer = new ArrayBuffer(binary.length);
        const bytes = new Uint8Array(buffer);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return new Blob([buffer], { type });
    }
    return new Blob([new TextEncoder().encode(decodeURIComponent(match[3]))], { type });
}

// 与下载同一条取原图路径：优先 image-storage 里按 storageKey 存的原图 Blob，
// 否则用节点 content 本身（dataUrl 解码，或 blob:/远程 URL 拉取），全程不经预览图。
async function resolveOriginalBlob(source: CanvasImageSource): Promise<Blob> {
    if (source.storageKey) {
        const stored = await getImageBlob(source.storageKey).catch(() => null);
        if (stored) return stored;
    }
    const content = source.content || "";
    if (content.startsWith("data:")) {
        const blob = dataUrlToBlob(content);
        if (blob) return blob;
        throw new Error("图片数据已损坏，无法复制原图");
    }
    if (content) {
        const response = await fetch(content);
        if (!response.ok) throw new Error(`读取原图失败（HTTP ${response.status}）`);
        return response.blob();
    }
    throw new Error("这个图片节点没有可复制的原图");
}

async function reencodeToPng(blob: Blob): Promise<Blob> {
    const bitmap = await createImageBitmap(blob);
    try {
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法创建画布来转换图片格式");
        context.drawImage(bitmap, 0, 0);
        return await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => (result ? resolve(result) : reject(new Error("PNG 编码失败"))), "image/png"));
    } finally {
        bitmap.close();
    }
}

/** 把图片节点的原图（批量图组为主图）写入系统剪贴板；失败时抛带明确中文原因的错误，不静默。 */
export async function copyNodeImageToClipboard(node: CanvasNodeData): Promise<void> {
    const source = primaryImageSource(node);
    if (!source) throw new Error("这个图片节点没有可复制的原图");
    const original = await resolveOriginalBlob(source);
    const plan = planClipboardWrite(original.type, {
        hasWrite: typeof navigator !== "undefined" && typeof navigator.clipboard?.write === "function",
        hasClipboardItem: typeof ClipboardItem !== "undefined",
    });
    if (plan.action === "error") throw new Error("当前浏览器不支持把图片写入剪贴板（请在 HTTPS 或 localhost 环境下使用支持图片剪贴板的浏览器打开）");
    const payload = plan.mode === "direct" ? original : await reencodeToPng(original);
    try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": payload })]);
    } catch (error) {
        throw new Error(`当前浏览器不允许写入图片到剪贴板：${error instanceof Error ? error.message : String(error)}`);
    }
}
