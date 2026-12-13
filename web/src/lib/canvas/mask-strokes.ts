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
