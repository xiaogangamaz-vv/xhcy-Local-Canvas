/**
 * 拖拽对齐吸附（ComfyReel #7）：拖动中的节点集合包围盒的左/中/右、上/中/下
 * 与静止节点的同名锚线比对，距离在阈值内时把偏移量吸附到锚线，并给出要画的
 * 辅助线。纯函数：调用方传当前原始偏移，拿回吸附后偏移与辅助线；按住 Alt 时
 * 调用方不调用本函数（临时关闭吸附）。
 */
export type SnapRect = { x: number; y: number; width: number; height: number };
export type SnapGuide = { orientation: "vertical" | "horizontal"; position: number; from: number; to: number };

const GUIDE_PAD = 24;

function anchors(start: number, size: number): number[] {
    return [start, start + size / 2, start + size];
}

function bestSnap(movingAnchors: number[], offset: number, staticAnchors: Array<{ value: number; rect: SnapRect }>, threshold: number): { delta: number; value: number; rects: SnapRect[] } | null {
    let best: { delta: number; value: number; rects: SnapRect[] } | null = null;
    for (const anchor of movingAnchors) {
        for (const candidate of staticAnchors) {
            const delta = candidate.value - (anchor + offset);
            if (Math.abs(delta) > threshold) continue;
            if (!best || Math.abs(delta) < Math.abs(best.delta)) {
                best = { delta, value: candidate.value, rects: [candidate.rect] };
            } else if (candidate.value === best.value && !best.rects.includes(candidate.rect)) {
                best.rects.push(candidate.rect);
            }
        }
    }
    return best;
}

export function computeSnapOffset(moving: SnapRect[], statics: SnapRect[], dx: number, dy: number, threshold: number): { dx: number; dy: number; guides: SnapGuide[] } {
    if (!moving.length || !statics.length || threshold <= 0) return { dx, dy, guides: [] };
    const left = Math.min(...moving.map((rect) => rect.x));
    const top = Math.min(...moving.map((rect) => rect.y));
    const right = Math.max(...moving.map((rect) => rect.x + rect.width));
    const bottom = Math.max(...moving.map((rect) => rect.y + rect.height));
    const guides: SnapGuide[] = [];
    let nextDx = dx;
    let nextDy = dy;

    const vertical = bestSnap(
        anchors(left, right - left),
        dx,
        statics.flatMap((rect) => anchors(rect.x, rect.width).map((value) => ({ value, rect }))),
        threshold,
    );
    if (vertical) {
        nextDx = dx + vertical.delta;
        const from = Math.min(top + dy, ...vertical.rects.map((rect) => rect.y)) - GUIDE_PAD;
        const to = Math.max(bottom + dy, ...vertical.rects.map((rect) => rect.y + rect.height)) + GUIDE_PAD;
        guides.push({ orientation: "vertical", position: vertical.value, from, to });
    }
    const horizontal = bestSnap(
        anchors(top, bottom - top),
        dy,
        statics.flatMap((rect) => anchors(rect.y, rect.height).map((value) => ({ value, rect }))),
        threshold,
    );
    if (horizontal) {
        nextDy = dy + horizontal.delta;
        const from = Math.min(left + nextDx, ...horizontal.rects.map((rect) => rect.x)) - GUIDE_PAD;
        const to = Math.max(right + nextDx, ...horizontal.rects.map((rect) => rect.x + rect.width)) + GUIDE_PAD;
        guides.push({ orientation: "horizontal", position: horizontal.value, from, to });
    }
    return { dx: nextDx, dy: nextDy, guides };
}
