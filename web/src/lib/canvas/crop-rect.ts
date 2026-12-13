// 裁剪矩形纯逻辑（归一化坐标 0..1）：图片裁剪弹窗、全屏查看器内裁剪、视频播放器裁剪共用同一份，
// 避免三处手柄数学漂移。原实现在 canvas-node-crop-dialog 内，ComfyReel 中项 #15 抽出。
export type CropRect = { x: number; y: number; width: number; height: number };
export type CropHandle = "n" | "e" | "s" | "w" | "ne" | "nw" | "se" | "sw";

export const CROP_HANDLES: CropHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
export const CROP_MIN_SIZE = 0.06;
export const DEFAULT_CROP: CropRect = { x: 0.12, y: 0.12, width: 0.76, height: 0.76 };

export function clampCropValue(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}

export function moveCrop(crop: CropRect, dx: number, dy: number): CropRect {
    return { ...crop, x: clampCropValue(crop.x + dx, 0, 1 - crop.width), y: clampCropValue(crop.y + dy, 0, 1 - crop.height) };
}

export function resizeCrop(crop: CropRect, dx: number, dy: number, handle: CropHandle, aspectRatio: number | null, box: { width: number; height: number }): CropRect {
    let next = { ...crop };
    if (handle.includes("e")) next.width = crop.width + dx;
    if (handle.includes("s")) next.height = crop.height + dy;
    if (handle.includes("w")) {
        next.x = crop.x + dx;
        next.width = crop.width - dx;
    }
    if (handle.includes("n")) {
        next.y = crop.y + dy;
        next.height = crop.height - dy;
    }
    if (aspectRatio) {
        const normalizedRatio = aspectRatio * (box.height / box.width);
        const horizontalOnly = (handle.includes("e") || handle.includes("w")) && !handle.includes("n") && !handle.includes("s");
        const useWidth = horizontalOnly || (handle.length > 1 && Math.abs(dx * box.width) >= Math.abs(dy * box.height));
        if (useWidth) next.height = next.width / normalizedRatio;
        else next.width = next.height * normalizedRatio;
        if (handle.includes("w")) next.x = crop.x + crop.width - next.width;
        if (handle.includes("n")) next.y = crop.y + crop.height - next.height;
        const scaleDown = Math.min(1, 1 / Math.max(next.width, 0.001), 1 / Math.max(next.height, 0.001));
        next.width *= scaleDown;
        next.height *= scaleDown;
        if (next.width < CROP_MIN_SIZE || next.height < CROP_MIN_SIZE) {
            const minimumScale = Math.max(CROP_MIN_SIZE / Math.max(next.width, 0.001), CROP_MIN_SIZE / Math.max(next.height, 0.001));
            next.width *= minimumScale;
            next.height *= minimumScale;
        }
        next.width = Math.min(next.width, next.height * normalizedRatio);
        next.height = next.width / normalizedRatio;
    } else {
        next.width = clampCropValue(next.width, CROP_MIN_SIZE, 1);
        next.height = clampCropValue(next.height, CROP_MIN_SIZE, 1);
    }
    next.x = clampCropValue(next.x, 0, 1 - next.width);
    next.y = clampCropValue(next.y, 0, 1 - next.height);
    return next;
}

export function fitCropToRatio(crop: CropRect, ratio: number, image: { width: number; height: number }): CropRect {
    const normalizedRatio = ratio * (image.height / image.width);
    let width = crop.width;
    let height = width / normalizedRatio;
    if (height > crop.height) {
        height = crop.height;
        width = height * normalizedRatio;
    }
    if (width > 1) {
        width = 1;
        height = width / normalizedRatio;
    }
    if (height > 1) {
        height = 1;
        width = height * normalizedRatio;
    }
    return {
        x: clampCropValue(crop.x + (crop.width - width) / 2, 0, 1 - width),
        y: clampCropValue(crop.y + (crop.height - height) / 2, 0, 1 - height),
        width,
        height,
    };
}

/** 归一化裁剪框 → 源像素矩形（钳制在源内，至少 1px）。 */
export function cropPixelRect(crop: CropRect, sourceWidth: number, sourceHeight: number) {
    const x = clampCropValue(Math.round(crop.x * sourceWidth), 0, Math.max(0, sourceWidth - 1));
    const y = clampCropValue(Math.round(crop.y * sourceHeight), 0, Math.max(0, sourceHeight - 1));
    const width = clampCropValue(Math.round(crop.width * sourceWidth), 1, sourceWidth - x);
    const height = clampCropValue(Math.round(crop.height * sourceHeight), 1, sourceHeight - y);
    return { x, y, width, height };
}
