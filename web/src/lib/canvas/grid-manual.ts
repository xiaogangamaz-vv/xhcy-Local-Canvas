/**
 * 宫格切分手动辅助纯逻辑（续批泳道 C）：分隔线增删/拖动/吸附与切分格矩形。
 * 自动识别失败（纯白底白线等）或用户选手动时，切图弹窗用本模块驱动手动 UI；
 * 确认后仍走既有 splitDataUrl 切分链（canvas-image-data），格子像素矩形与
 * buildSplitCuts 同一取整口径（Math.round(line * size)），预览与产出对账。
 *
 * 线位口径：归一化 0..1、升序、相邻线与边缘最小间隔 GRID_MIN_LINE_GAP，
 * 单轴最多 GRID_MAX_CELLS 格。所有函数纯函数，不改入参。
 */

/** 单轴最大格数（与切图弹窗行列输入上限一致）。 */
export const GRID_MAX_CELLS = 12;
/** 分隔线与相邻线/边缘的最小归一化间隔。 */
export const GRID_MIN_LINE_GAP = 0.01;
/** 拖动吸附阈值（归一化）：靠近等分位在此距离内自动吸附。 */
export const GRID_SNAP_THRESHOLD = 0.008;

const round4 = (value: number) => Math.round(value * 10000) / 10000;

/** 等分线位：count 格 → count-1 条线（count<2 时为空）。 */
export function buildEqualGridLines(count: number): number[] {
    const cells = Math.max(1, Math.floor(Number.isFinite(count) ? count : 1));
    return Array.from({ length: cells - 1 }, (_, index) => round4((index + 1) / cells));
}

/** 线位钳制到相邻线/边缘之间（保留最小间隔）；区间过窄时取中点。 */
export function clampGridLine(value: number, prev: number, next: number): number {
    const low = prev + GRID_MIN_LINE_GAP;
    const high = next - GRID_MIN_LINE_GAP;
    if (high < low) return round4((prev + next) / 2);
    return round4(Math.min(high, Math.max(low, Number.isFinite(value) ? value : (prev + next) / 2)));
}

/** 等分吸附候选：k/n（n=2..6，0<k<n）去重升序。 */
export function gridSnapCandidates(): number[] {
    const values = new Set<number>();
    for (let cells = 2; cells <= 6; cells += 1) {
        for (let index = 1; index < cells; index += 1) values.add(round4(index / cells));
    }
    return [...values].sort((a, b) => a - b);
}

/** 靠近等分位（阈值内）吸附到该等分位，否则原样返回。 */
export function snapGridLineValue(value: number, threshold = GRID_SNAP_THRESHOLD): number {
    if (!Number.isFinite(value)) return value;
    let best: number | null = null;
    for (const candidate of gridSnapCandidates()) {
        if (Math.abs(candidate - value) <= threshold && (best === null || Math.abs(candidate - value) < Math.abs(best - value))) best = candidate;
    }
    return best ?? value;
}

/**
 * 拖动/键盘微调一条线：可选吸附等分位，再钳制到相邻线之间。
 * 吸附目标越过相邻线间隔时不吸附（钳制结果优先，避免线被吸到邻线身上）。
 */
export function moveGridLine(lines: readonly number[], index: number, value: number, options?: { snap?: boolean }): number[] {
    if (index < 0 || index >= lines.length) return [...lines];
    const prev = lines[index - 1] ?? 0;
    const next = lines[index + 1] ?? 1;
    let target = value;
    if (options?.snap !== false) {
        const snapped = snapGridLineValue(value);
        if (snapped >= prev + GRID_MIN_LINE_GAP && snapped <= next - GRID_MIN_LINE_GAP) target = snapped;
    }
    const nextLines = [...lines];
    nextLines[index] = clampGridLine(target, prev, next);
    return nextLines;
}

export type AddGridLineResult = { ok: true; lines: number[]; index: number; position: number } | { ok: false; reason: "max-cells" | "too-close" };

/**
 * 新增一条分隔线：position 给定时在该位置加（标尺点击），与已有线/边缘
 * 间隔不足最小间隔则拒绝并报 too-close（调用方显形，不静默挪位）；
 * 未给 position 时加在最大间隔中点（按钮加线）。单轴达上限报 max-cells。
 */
export function addGridLine(lines: readonly number[], position?: number): AddGridLineResult {
    if (lines.length + 1 >= GRID_MAX_CELLS) return { ok: false, reason: "max-cells" };
    const cuts = [0, ...lines, 1];
    let spot: number;
    if (position === undefined) {
        spot = 0.5;
        let maxGap = 0;
        for (let index = 0; index < cuts.length - 1; index += 1) {
            const gap = cuts[index + 1] - cuts[index];
            if (gap > maxGap) {
                maxGap = gap;
                spot = cuts[index] + gap / 2;
            }
        }
    } else {
        if (!Number.isFinite(position)) return { ok: false, reason: "too-close" };
        spot = position;
        for (const cut of cuts) {
            if (Math.abs(cut - spot) < GRID_MIN_LINE_GAP) return { ok: false, reason: "too-close" };
        }
    }
    const nextLines = [...lines, round4(spot)].sort((a, b) => a - b);
    return { ok: true, lines: nextLines, index: nextLines.indexOf(round4(spot)), position: round4(spot) };
}

/** 删除一条线（下标越界原样返回副本）。 */
export function removeGridLine(lines: readonly number[], index: number): number[] {
    return lines.filter((_, itemIndex) => itemIndex !== index);
}

export type GridCellRect = {
    row: number;
    column: number;
    /** 归一化矩形（0..1）。 */
    left: number;
    top: number;
    width: number;
    height: number;
    /** 像素矩形（给图片尺寸时）：与 splitDataUrl 的 buildSplitCuts 同取整口径。 */
    pixel?: { x: number; y: number; width: number; height: number };
};

/** 线位 → 切分格矩形（行优先）：实时预览标注与产出格子一一对应。 */
export function gridCellRects(horizontalLines: readonly number[], verticalLines: readonly number[], imageSize?: { width: number; height: number }): GridCellRect[] {
    const rowCuts = [0, ...horizontalLines, 1];
    const columnCuts = [0, ...verticalLines, 1];
    const pixelCuts = (lines: readonly number[], size: number) => [0, ...lines.map((line) => Math.round(line * size)), size];
    const yPixels = imageSize ? pixelCuts(horizontalLines, imageSize.height) : null;
    const xPixels = imageSize ? pixelCuts(verticalLines, imageSize.width) : null;
    const cells: GridCellRect[] = [];
    for (let row = 0; row < rowCuts.length - 1; row += 1) {
        for (let column = 0; column < columnCuts.length - 1; column += 1) {
            cells.push({
                row,
                column,
                left: columnCuts[column],
                top: rowCuts[row],
                width: round4(columnCuts[column + 1] - columnCuts[column]),
                height: round4(rowCuts[row + 1] - rowCuts[row]),
                ...(xPixels && yPixels
                    ? { pixel: { x: xPixels[column], y: yPixels[row], width: xPixels[column + 1] - xPixels[column], height: yPixels[row + 1] - yPixels[row] } }
                    : {}),
            });
        }
    }
    return cells;
}

/** 线位对应的像素坐标（与 buildSplitCuts 同口径：Math.round(line * size)）。 */
export function gridLinePixelPosition(line: number, size: number): number {
    return Math.round(line * size);
}
