import { getDataUrlByteSize } from "@/lib/image-utils";

/**
 * 附件图发给对话模型前的压缩口径（边界值，2026-12-04 用户确认新增；实测动因：11812×8351 / 19MB 原图直发，
 * 上游视觉服务连续 90 秒零响应、被面板看门狗中断——base64 后请求体约 25MB，远超视觉上游
 * 按「长边两千像素、数 MB 以内」设计的接入规格）。
 * 触发：dataUrl 长度 > 1,200,000 字符（与画布截图上限同值）或最长边 > 2560px；达标小图原样直达、零重编码。
 * 压缩：JPEG 质量 0.85（同截图口径），最长边阶梯逐档重编，第一个体积达标的档位即采用；
 * 全不达标用最后一档并标记 oversized（同截图 accept-oversized 口径，宁可发一张小图也不让整轮无响应）。
 * 透明像素铺白底（JPEG 无 alpha 通道，模型看图口径下白底最中性）；GIF / SVG 直达不压缩
 * （canvas 重编 GIF 只剩首帧会丢动画，SVG 是矢量文本不走位图管线）。
 * 本压缩只作用于「发给模型的副本」：用户原文件、画布节点原图、面板预览均不受影响。
 */
export const ATTACHMENT_IMAGE_MAX_DATA_URL_LENGTH = 1_200_000;
export const ATTACHMENT_IMAGE_MAX_EDGE = 2560;
export const ATTACHMENT_IMAGE_EDGE_LADDER: readonly number[] = [2560, 2048, 1536, 1024, 768];
export const ATTACHMENT_IMAGE_JPEG_QUALITY = 0.85;

export type AttachmentImageCopy = {
    dataUrl: string;
    type: string;
    size: number;
    width: number;
    height: number;
    compressed: boolean;
    oversized: boolean;
};

/** 纯函数：该图是否需要压缩（非位图格式与达标小图直达）。 */
export function attachmentImageNeedsCompression(mimeType: string, width: number, height: number, dataUrlLength: number): boolean {
    if (!mimeType.startsWith("image/") || mimeType === "image/gif" || mimeType === "image/svg+xml") return false;
    return dataUrlLength > ATTACHMENT_IMAGE_MAX_DATA_URL_LENGTH || Math.max(width, height) > ATTACHMENT_IMAGE_MAX_EDGE;
}

/** 纯函数：第 rung 档的目标尺寸，只缩不放大。 */
export function planAttachmentImageSize(width: number, height: number, rung: number): { width: number; height: number } {
    const target = ATTACHMENT_IMAGE_EDGE_LADDER[Math.min(Math.max(rung, 0), ATTACHMENT_IMAGE_EDGE_LADDER.length - 1)];
    const scale = Math.min(1, target / Math.max(1, width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 纯函数：第 rung 档编码出的 dataUrl 长度如何处置（口径同 screenshotEncodeDecision）。 */
export function attachmentImageEncodeDecision(dataUrlLength: number, rung: number): "accept" | "step-down" | "accept-oversized" {
    if (dataUrlLength <= ATTACHMENT_IMAGE_MAX_DATA_URL_LENGTH) return "accept";
    return rung < ATTACHMENT_IMAGE_EDGE_LADDER.length - 1 ? "step-down" : "accept-oversized";
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("附件图片解码失败"));
        image.src = dataUrl;
    });
}

/**
 * 把一张图片 dataUrl 压到模型可接受的体积，返回发给模型的副本信息；
 * 不需要压缩时原样返回（compressed=false）。解码失败抛错，由调用方按既有错误面明示，不静默丢图。
 */
export async function compressAttachmentImageDataUrl(dataUrl: string): Promise<AttachmentImageCopy> {
    const mimeType = dataUrl.match(/^data:([^;,]+)/)?.[1] || "";
    const image = await loadImage(dataUrl);
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const original: AttachmentImageCopy = { dataUrl, type: mimeType, size: getDataUrlByteSize(dataUrl), width, height, compressed: false, oversized: false };
    if (!attachmentImageNeedsCompression(mimeType, width, height, dataUrl.length)) return original;
    let fallback: AttachmentImageCopy | null = null;
    for (let rung = 0; rung < ATTACHMENT_IMAGE_EDGE_LADDER.length; rung += 1) {
        const plan = planAttachmentImageSize(width, height, rung);
        const canvas = document.createElement("canvas");
        canvas.width = plan.width;
        canvas.height = plan.height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("浏览器不支持 canvas 2d");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, plan.width, plan.height);
        context.drawImage(image, 0, 0, plan.width, plan.height);
        const encoded = canvas.toDataURL("image/jpeg", ATTACHMENT_IMAGE_JPEG_QUALITY);
        const copy: AttachmentImageCopy = { dataUrl: encoded, type: "image/jpeg", size: getDataUrlByteSize(encoded), width: plan.width, height: plan.height, compressed: true, oversized: false };
        fallback = copy;
        const decision = attachmentImageEncodeDecision(encoded.length, rung);
        if (decision === "accept") return copy;
        if (decision === "accept-oversized") return { ...copy, oversized: true };
    }
    return fallback ? { ...fallback, oversized: true } : original;
}
