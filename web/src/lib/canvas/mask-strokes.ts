import { declaredReferenceLimit } from "@/lib/canvas/reference-limit";
import type { CanvasMaskStroke } from "@/types/canvas";

// 标注保持可编辑（ComfyReel 中项 #15）：mask 笔触持久化在节点 metadata，重开弹窗恢复为可撤销/续画的笔触，
// 而不是压平的图片。读出时消毒并限量，防止损坏/超大存档拖垮编辑器。
const MAX_STROKES = 500;
const MAX_POINTS_PER_STROKE = 5000;

export function sanitizeMaskStrokes(value: unknown): CanvasMaskStroke[] {
    if (!Array.isArray(value)) return [];
    const strokes: CanvasMaskStroke[] = [];
    for (const item of value.slice(0, MAX_STROKES)) {
        if (!item || typeof item !== "object") continue;
        const stroke = item as Partial<CanvasMaskStroke>;
        if (stroke.mode !== "paint" && stroke.mode !== "erase") continue;
        if (typeof stroke.size !== "number" || !Number.isFinite(stroke.size) || stroke.size <= 0) continue;
        if (!Array.isArray(stroke.points)) continue;
        const points = stroke.points
            .slice(0, MAX_POINTS_PER_STROKE)
            .filter((point): point is { x: number; y: number } => Boolean(point) && typeof point === "object" && Number.isFinite((point as { x: unknown }).x) && Number.isFinite((point as { y: unknown }).y))
            .map((point) => ({ x: point.x, y: point.y }));
        if (points.length) strokes.push({ mode: stroke.mode, size: stroke.size, points });
    }
    return strokes;
}

/**
 * 蒙版笔触喂入编辑链（泳道 B）：此前自定义动作只复制笔触、不喂模型（明示降级）。
 * 现在支持蒙版的编辑链按既有约定喂入——原图为第一张参考图、蓝色半透明标注图
 * （与蒙版弹窗 maskOverlayColor / image-tools IMAGE_TOOL_MASK_MARK_COLOR 同色）
 * 为第二张参考图，提示词指明标注区域。平台图片接口没有原生 mask 参数通道，
 * 这是现有编辑链唯一真实的蒙版喂入形态，不冒充原生 mask。
 * 不支持的情形逐项拦截并说明，禁止静默丢弃笔触：
 * - 来源无笔触 / 来源不是图片节点；
 * - 目标不是图片编辑链（非 config/image 节点，或生成模式不是 image）；
 * - 目标模型已核参考图上限 < 2（原图+标注图放不下）。
 * 模型上限未核时不拦截（与 reference-limit 口径一致，宁可撞上游原文）。
 */
export const MASK_OVERLAY_COLOR = "#2563eb";
export const MASK_OVERLAY_ALPHA = 0.4;

export type MaskFeedBlockReason = "no-strokes" | "source-not-image" | "target-not-image-edit" | "mode-not-image" | "reference-limit";

export type MaskFeedPlan =
    | { ok: true; strokes: CanvasMaskStroke[]; promptNote: string }
    | { ok: false; reason: MaskFeedBlockReason; message: string };

export function planMaskFeed(input: {
    strokes: unknown;
    sourceType: string;
    sourceTitle: string;
    targetType: string;
    /** 目标生成模式（run_generation 显式模式）；缺省视为图片编辑链默认。 */
    mode?: string;
    /** 目标图片模型（查已核参考上限）；缺省/未核不拦截。 */
    model?: string;
}): MaskFeedPlan {
    const strokes = sanitizeMaskStrokes(input.strokes);
    if (input.sourceType !== "image") {
        return { ok: false, reason: "source-not-image", message: `蒙版来源「${input.sourceTitle}」不是图片节点，笔触无法喂入编辑链` };
    }
    if (!strokes.length || !strokes.some((stroke) => stroke.mode === "paint")) {
        return { ok: false, reason: "no-strokes", message: `蒙版来源「${input.sourceTitle}」没有可用的蒙版笔触，未喂入（请先在蒙版弹窗涂抹区域）` };
    }
    if (input.targetType !== "config" && input.targetType !== "image") {
        return { ok: false, reason: "target-not-image-edit", message: `蒙版只能喂入图片编辑链，目标节点类型「${input.targetType}」不支持，笔触未丢弃、整步拦截` };
    }
    if (input.mode && input.mode !== "image") {
        return { ok: false, reason: "mode-not-image", message: `蒙版只能喂入图片生成，目标生成模式「${input.mode}」不支持蒙版，笔触未丢弃、整步拦截` };
    }
    const limit = declaredReferenceLimit(input.model);
    if (limit !== undefined && limit < 2) {
        return { ok: false, reason: "reference-limit", message: `模型「${input.model}」已核参考图上限为 ${limit}，放不下原图+蒙版标注图两张参考，笔触未丢弃、整步拦截` };
    }
    return {
        ok: true,
        strokes,
        promptNote: `参考图 1 为原图，参考图 2 是在原图上用蓝色半透明（${MASK_OVERLAY_COLOR}）标注出的蒙版区域；只修改蓝色标注区域内的内容，标注区域以外与原图保持完全一致，输出与原图相同尺寸的完整图片，结果中不要保留任何蓝色标注。`,
    };
}

/** 笔触包围盒（源图像素坐标，含笔刷半径）；无笔触返回 null。 */
export function maskStrokeBounds(strokes: readonly CanvasMaskStroke[]): { x: number; y: number; width: number; height: number } | null {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const stroke of strokes) {
        const radius = stroke.size / 2;
        for (const point of stroke.points) {
            minX = Math.min(minX, point.x - radius);
            minY = Math.min(minY, point.y - radius);
            maxX = Math.max(maxX, point.x + radius);
            maxY = Math.max(maxY, point.y + radius);
        }
    }
    if (!Number.isFinite(minX)) return null;
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * 把笔触栅格化为蓝色半透明标注图 data URL（浏览器 canvas，约定同蒙版弹窗
 * buildMaskOverlay：原图打底 + 笔触区域蓝色半透明覆盖）。
 * 源图加载失败/跨域污染时抛原文，调用方逐项显形，不静默跳过蒙版。
 */
export async function rasterizeMaskOverlayDataUrl(sourceUrl: string, strokes: readonly CanvasMaskStroke[]): Promise<string> {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const element = new Image();
        element.crossOrigin = "anonymous";
        element.onload = () => resolve(element);
        element.onerror = () => reject(new Error("蒙版标注图生成失败：源图加载失败"));
        element.src = sourceUrl;
    });
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) throw new Error(`蒙版标注图生成失败：源图尺寸为 ${width}x${height}`);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("蒙版标注图生成失败：canvas 2d 上下文不可用");
    context.drawImage(image, 0, 0, width, height);
    const overlay = document.createElement("canvas");
    overlay.width = width;
    overlay.height = height;
    const overlayContext = overlay.getContext("2d");
    if (!overlayContext) throw new Error("蒙版标注图生成失败：canvas 2d 上下文不可用");
    overlayContext.lineCap = "round";
    overlayContext.lineJoin = "round";
    for (const stroke of strokes) {
        overlayContext.globalCompositeOperation = stroke.mode === "paint" ? "source-over" : "destination-out";
        overlayContext.strokeStyle = MASK_OVERLAY_COLOR;
        overlayContext.fillStyle = MASK_OVERLAY_COLOR;
        overlayContext.lineWidth = stroke.size;
        overlayContext.beginPath();
        stroke.points.forEach((point, index) => {
            if (index === 0) overlayContext.moveTo(point.x, point.y);
            else overlayContext.lineTo(point.x, point.y);
        });
        if (stroke.points.length === 1) {
            overlayContext.arc(stroke.points[0].x, stroke.points[0].y, stroke.size / 2, 0, Math.PI * 2);
            overlayContext.fill();
        } else {
            overlayContext.stroke();
        }
    }
    context.globalAlpha = MASK_OVERLAY_ALPHA;
    context.drawImage(overlay, 0, 0);
    return canvas.toDataURL("image/png");
}
