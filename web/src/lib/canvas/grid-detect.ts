// 宫格切分自动识别纯逻辑（ComfyReel 第一批泳道1）：灰度行列投影检测等距分隔线。
// 判据：分隔线所在行/列近乎均匀（低方差），且其灰度与两侧格内区域有明显反差；
// 按 2..8 格逐档验证等距位置，取「全部线都成立」的最大格数（真 4 格时 2 格也成立，须取 4）。
// 识别不到返回 ok:false + 原因，调用方必须显形提示，禁止拿默认行列冒充识别成功。

export type GridDetectResult =
    | { ok: true; rows: number; columns: number; horizontalLines: number[]; verticalLines: number[]; lowContrast?: boolean }
    | { ok: false; reason: "invalidInput" | "tooSmall" | "noSeparators" };

export type GridDetectOptions = {
    /** 单轴最大格数，默认 8。 */
    maxCells?: number;
    /** 分隔线行/列允许的灰度标准差上限，默认 20。 */
    maxLineStd?: number;
    /** 分隔线与格内灰度差下限，默认 20。 */
    minContrast?: number;
};

const MIN_AXIS = 24;

/** RGBA 像素 → 灰度（透明像素按白底计，避免透明边被误判为黑分隔线）。 */
export function pixelsToGrayscale(data: ArrayLike<number>, width: number, height: number): Float64Array {
    const gray = new Float64Array(width * height);
    for (let index = 0; index < width * height; index += 1) {
        const offset = index * 4;
        const alpha = (data[offset + 3] ?? 255) / 255;
        const luminance = 0.2126 * (data[offset] ?? 0) + 0.7152 * (data[offset + 1] ?? 0) + 0.0722 * (data[offset + 2] ?? 0);
        gray[index] = luminance * alpha + 255 * (1 - alpha);
    }
    return gray;
}

export function detectGridFromPixels(data: ArrayLike<number>, width: number, height: number, options?: GridDetectOptions): GridDetectResult {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || data.length < width * height * 4) {
        return { ok: false, reason: "invalidInput" };
    }
    return detectGridFromGrayscale(pixelsToGrayscale(data, width, height), width, height, options);
}

export function detectGridFromGrayscale(gray: ArrayLike<number>, width: number, height: number, options?: GridDetectOptions): GridDetectResult {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || gray.length < width * height) {
        return { ok: false, reason: "invalidInput" };
    }
    if (width < MIN_AXIS || height < MIN_AXIS) return { ok: false, reason: "tooSmall" };
    const maxCells = Math.min(12, Math.max(2, Math.round(options?.maxCells ?? 8)));
    const maxLineStd = options?.maxLineStd ?? 20;
    const minContrast = options?.minContrast ?? 20;
    const rowStats = axisStats(gray, width, height, "row");
    const columnStats = axisStats(gray, width, height, "column");
    let horizontalLines = detectAxisLines(rowStats, height, maxCells, maxLineStd, minContrast);
    let verticalLines = detectAxisLines(columnStats, width, maxCells, maxLineStd, minContrast);
    // 低对比第二遍（泳道 E）：分隔线与格内灰度差不足 minContrast 时，改用相对判据——
    // 线带本身近乎均匀（std 低）且明显比两侧格内更均匀（std 凹陷），反差下限降到 5。
    // 只补第一遍为空的轴；两遍都无果仍报 noSeparators，调用方保留手填+失败原因。
    let lowContrast = false;
    if (!horizontalLines.length) {
        horizontalLines = detectAxisLines(rowStats, height, maxCells, 10, 5, true);
        if (horizontalLines.length) lowContrast = true;
    }
    if (!verticalLines.length) {
        verticalLines = detectAxisLines(columnStats, width, maxCells, 10, 5, true);
        if (verticalLines.length) lowContrast = true;
    }
    if (!horizontalLines.length && !verticalLines.length) return { ok: false, reason: "noSeparators" };
    return {
        ok: true,
        rows: horizontalLines.length + 1,
        columns: verticalLines.length + 1,
        horizontalLines,
        verticalLines,
        ...(lowContrast ? { lowContrast: true } : {}),
    };
}

type AxisStat = { mean: number; std: number };

/** 每行（或每列）的灰度均值与标准差投影。 */
function axisStats(gray: ArrayLike<number>, width: number, height: number, axis: "row" | "column"): AxisStat[] {
    const length = axis === "row" ? height : width;
    const span = axis === "row" ? width : height;
    const stats: AxisStat[] = [];
    for (let index = 0; index < length; index += 1) {
        let sum = 0;
        let squareSum = 0;
        for (let offset = 0; offset < span; offset += 1) {
            const value = gray[axis === "row" ? index * width + offset : offset * width + index] ?? 0;
            sum += value;
            squareSum += value * value;
        }
        const mean = sum / span;
        stats.push({ mean, std: Math.sqrt(Math.max(0, squareSum / span - mean * mean)) });
    }
    return stats;
}

/**
 * 单轴检测：返回归一化分隔线位置（0..1，已按实际线带中心微调）；无分隔返回 []。
 * 从大到小试格数，全部等距线成立即取该档——真格数的约数档也会成立，故必须取最大。
 */
function detectAxisLines(stats: AxisStat[], length: number, maxCells: number, maxLineStd: number, minContrast: number, requireStdDip = false): number[] {
    for (let cells = maxCells; cells >= 2; cells -= 1) {
        const cellSize = length / cells;
        if (cellSize < 12) continue;
        const lines: number[] = [];
        let allFound = true;
        for (let index = 1; index < cells; index += 1) {
            const found = findLineNear(stats, length, (index * length) / cells, cellSize, maxLineStd, minContrast, requireStdDip);
            if (found === null) {
                allFound = false;
                break;
            }
            lines.push(found / length);
        }
        if (allFound) return lines;
    }
    return [];
}

/** 在预期位置容差窗内找最像分隔线的行/列：均匀且与两侧格内反差足够；找不到返回 null。 */
function findLineNear(stats: AxisStat[], length: number, expected: number, cellSize: number, maxLineStd: number, minContrast: number, requireStdDip = false): number | null {
    const tolerance = Math.max(3, Math.round(length * 0.02));
    const innerOffset = Math.min(Math.max(6, cellSize * 0.3), cellSize * 0.45);
    let best: { position: number; score: number } | null = null;
    for (let position = Math.max(1, Math.round(expected) - tolerance); position <= Math.min(length - 2, Math.round(expected) + tolerance); position += 1) {
        const stat = stats[position];
        if (!stat || stat.std > maxLineStd) continue;
        // 分隔线是一个有限宽的均匀色带：向两侧扩张到灰度跳变处，带太宽说明是渐变/纯色背景而非分隔线。
        let bandStart = position;
        while (bandStart > 0 && isBandRow(stats[bandStart - 1], stat.mean, maxLineStd)) bandStart -= 1;
        let bandEnd = position;
        while (bandEnd < length - 1 && isBandRow(stats[bandEnd + 1], stat.mean, maxLineStd)) bandEnd += 1;
        if (bandEnd - bandStart + 1 > Math.max(16, cellSize * 0.3)) continue;
        const center = (bandStart + bandEnd) / 2;
        const before = sampleMean(stats, center - innerOffset);
        const after = sampleMean(stats, center + innerOffset);
        const localBefore = sampleMean(stats, bandStart - 3);
        const localAfter = sampleMean(stats, bandEnd + 3);
        if (before === null || after === null || localBefore === null || localAfter === null) continue;
        const contrast = Math.min(Math.abs(stat.mean - before), Math.abs(stat.mean - after));
        const localContrast = Math.min(Math.abs(stat.mean - localBefore), Math.abs(stat.mean - localAfter));
        if (contrast < minContrast || localContrast < minContrast) continue;
        if (requireStdDip) {
            // 低对比判据：格内须有纹理（std 足够大），线带 std 须凹陷到格内的一半以下；
            // 纯色/渐变图格内 std 同样低，不会误报。
            const neighborStd = Math.min(sampleStd(stats, center - innerOffset), sampleStd(stats, center + innerOffset));
            if (neighborStd < 12 || stat.std > neighborStd * 0.5) continue;
        }
        // 分数：反差为主、越均匀越好、越靠近预期位置越好；位置取色带中心。
        const score = contrast + localContrast - stat.std - Math.abs(center - expected) * 0.5;
        if (!best || score > best.score) best = { position: center, score };
    }
    return best?.position ?? null;
}

function isBandRow(stat: AxisStat | undefined, bandMean: number, maxLineStd: number): boolean {
    return Boolean(stat) && stat!.std <= maxLineStd && Math.abs(stat!.mean - bandMean) <= 8;
}

/** 格内采样：目标位置上下各 2 行/列的均值均值，压掉单行噪声。 */
function sampleMean(stats: AxisStat[], center: number): number | null {
    const values: number[] = [];
    for (let offset = -2; offset <= 2; offset += 1) {
        const stat = stats[Math.round(center) + offset];
        if (stat) values.push(stat.mean);
    }
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

/** 格内采样标准差均值（低对比第二遍的均匀度凹陷判据）。 */
function sampleStd(stats: AxisStat[], center: number): number {
    const values: number[] = [];
    for (let offset = -2; offset <= 2; offset += 1) {
        const stat = stats[Math.round(center) + offset];
        if (stat) values.push(stat.std);
    }
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}
