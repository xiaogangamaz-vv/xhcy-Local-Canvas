export const mediaScaleOptions = ["1k", "2k", "4k", "auto"] as const;
/**
 * 图片宽高比选项（11 种 + auto）。口径对齐平台 aspect 枚举（image-platform-compat.ts 的
 * PLATFORM_ASPECT_RATIOS：1:1/3:2/2:3/3:4/4:3/4:5/5:4/9:16/16:9/21:9）与像素框模型
 * （gpt-image 家族）的可达范围：4:5 / 5:4 是电商主图常用比例且在平台枚举内，补齐；
 * 9:21 不在平台枚举内，平台 aspect 模型选中时由 platformAspectParams 抛明确错误（不静默降级），
 * 像素框模型仍可达，故保留。
 * nano-banana-2 / gemini-nano-banana-2.1 另有 1:4 / 4:1 / 1:8 / 8:1 极端比例，单独放
 * extremeMediaRatioOptions：不进像素预设表（长宽比 >3 的像素框过不了生图尺寸闸门），
 * 选中时 size 存比例串、由 aspect 整形/Gemini imageConfig 承接；面板按模型矩阵
 * （imageRatioSupport）逐个放行或选择前拦截说明。
 */
export const extremeMediaRatioOptions = [
    { value: "1:4", width: 1, height: 4 },
    { value: "4:1", width: 4, height: 1 },
    { value: "1:8", width: 1, height: 8 },
    { value: "8:1", width: 8, height: 1 },
] as const;

export const mediaRatioOptions = [
    { value: "1:1", width: 1, height: 1 },
    { value: "2:3", width: 2, height: 3 },
    { value: "3:2", width: 3, height: 2 },
    { value: "4:3", width: 4, height: 3 },
    { value: "3:4", width: 3, height: 4 },
    { value: "4:5", width: 4, height: 5 },
    { value: "5:4", width: 5, height: 4 },
    { value: "16:9", width: 16, height: 9 },
    { value: "9:16", width: 9, height: 16 },
    { value: "21:9", width: 21, height: 9 },
    { value: "9:21", width: 9, height: 21 },
    { value: "auto", width: 0, height: 0 },
] as const;

/**
 * 各分辨率档的像素框。约束（media-size.test.ts 逐条校验）：
 * - 每框宽高均为 16 的倍数（生图接口尺寸步进）；
 * - 全部档位 × 比例的框互不重复——platformAspectParams 靠像素框精确反查（档位, 比例），
 *   重复框会串档；
 * - 每框落在 image.ts 尺寸闸门内（长边 ≤3840、长宽比 ≤3、总像素 655360–8294400）。
 * 4:5 / 5:4 三档均为精确比例：1k 1024x1280、2k 1600x2000、4k 2560x3200（及镜像）。
 */
export const imageSizePresets: Record<string, Record<string, string>> = {
    "1k": { "1:1": "1024x1024", "2:3": "1024x1536", "3:2": "1536x1024", "4:3": "1024x768", "3:4": "768x1024", "4:5": "1024x1280", "5:4": "1280x1024", "16:9": "1536x864", "9:16": "864x1536", "21:9": "2016x864", "9:21": "864x2016" },
    "2k": { "1:1": "2048x2048", "2:3": "1360x2048", "3:2": "2048x1360", "4:3": "2048x1536", "3:4": "1536x2048", "4:5": "1600x2000", "5:4": "2000x1600", "16:9": "2048x1152", "9:16": "1152x2048", "21:9": "2688x1152", "9:21": "1152x2688" },
    "4k": { "1:1": "2880x2880", "2:3": "2336x3520", "3:2": "3520x2336", "4:3": "3312x2480", "3:4": "2480x3312", "4:5": "2560x3200", "5:4": "3200x2560", "16:9": "3840x2160", "9:16": "2160x3840", "21:9": "3840x1648", "9:21": "1648x3840" },
};

/**
 * 背景语义档（对标 ComfyReel 的自动 / 保留 / 透明）：画布只有两档真实语义——
 * - "keep"（保留原背景）：等价于平台 background=auto / 不下发该参数。现有链路里
 *   config.background 为空串时 image.ts 的 normalizeBackground 返回 undefined、请求不带
 *   background 字段，模型按默认处理（编辑时即保留原背景、生成时为默认不透明背景）。
 *   平台声明值域虽含 auto / opaque，但画布从不下发，保留档不新造发往上游的值。
 * - "transparent"（透明）：config.background="transparent"，按渠道/模型声明放行。
 */
export type ImageBackgroundMode = "keep" | "transparent";

export function imageBackgroundMode(configBackground: string | undefined): ImageBackgroundMode {
    return configBackground?.trim().toLowerCase() === "transparent" ? "transparent" : "keep";
}

export function imageBackgroundConfigValue(mode: ImageBackgroundMode): string {
    return mode === "transparent" ? "transparent" : "";
}

export function parsePixelSize(value: string) {
    const match = String(value || "").match(/^(\d+)x(\d+)$/i);
    if (!match) return null;
    return { width: Number(match[1]), height: Number(match[2]) };
}

export function parseAspectRatio(value: string) {
    const match = String(value || "").match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!width || !height) return null;
    return { width, height };
}

export const videoRatioOptions = [
    { value: "1:1", width: 1, height: 1 },
    { value: "3:4", width: 3, height: 4 },
    { value: "4:3", width: 4, height: 3 },
    { value: "16:9", width: 16, height: 9 },
    { value: "9:16", width: 9, height: 16 },
    { value: "21:9", width: 21, height: 9 },
    { value: "auto", width: 0, height: 0 },
] as const;

export const VIDEO_SECONDS_MIN = 4;
export const VIDEO_SECONDS_MAX = 30;

export function normalizeMediaScale(value: string | undefined) {
    const scale = String(value || "")
        .trim()
        .toLowerCase();
    if (scale === "2k" || scale === "2048") return "2k";
    if (scale === "4k" || scale === "3840") return "4k";
    if (scale === "auto") return "auto";
    if (mediaScaleOptions.includes(scale as (typeof mediaScaleOptions)[number])) return scale;
    return "1k";
}

export function inferMediaScale(size: string, storedScale?: string) {
    if (storedScale) return normalizeMediaScale(storedScale);
    if (!size || size === "auto") return "auto";
    if (parseAspectRatio(size)) return "auto";
    const pixels = parsePixelSize(size);
    if (!pixels) return "auto";
    const presetScale = Object.keys(imageSizePresets).find((scale) => Object.values(imageSizePresets[scale]).includes(`${pixels.width}x${pixels.height}`));
    if (presetScale) return presetScale;
    const longSide = Math.max(pixels.width, pixels.height);
    if (longSide >= 3072) return "4k";
    if (longSide >= 1536) return "2k";
    return "1k";
}

export function inferMediaRatio(size: string, fallback = "1:1") {
    if (!size || size === "auto") return "auto";
    if (mediaRatioOptions.some((item) => item.value === size)) return size;
    if (extremeMediaRatioOptions.some((item) => item.value === size)) return size;
    const pixels = parsePixelSize(size) || parseAspectRatio(size);
    if (!pixels) return fallback;
    const target = pixels.width / pixels.height;
    return mediaRatioOptions
        .filter((item) => item.value !== "auto")
        .reduce((best, item) => {
            const current = item.width / item.height;
            const bestOption = mediaRatioOptions.find((option) => option.value === best);
            const bestRatio = (bestOption?.width || 1) / Math.max(1, bestOption?.height || 1);
            return Math.abs(current - target) < Math.abs(bestRatio - target) ? item.value : best;
        }, fallback);
}

export function computeMediaSize(scale: string, ratio: string) {
    if (ratio === "auto" || !ratio) return "auto";
    const normalizedScale = normalizeMediaScale(scale);
    if (normalizedScale === "auto") return ratio;
    // 极端比例无像素预设：回退比例串（aspect 整形承接），不返回 undefined 丢尺寸。
    return imageSizePresets[normalizedScale][ratio] || ratio;
}

export function readMediaDimensions(size: string, scale: string, ratio: string) {
    const pixels = parsePixelSize(size);
    if (pixels) return pixels;
    const computed = computeMediaSize(scale === "auto" ? "1k" : scale, ratio === "auto" ? "1:1" : ratio);
    return parsePixelSize(computed) || { width: 0, height: 0 };
}

export function clampVideoSeconds(value: string) {
    const seconds = Math.floor(Number(value) || 6);
    return String(Math.max(VIDEO_SECONDS_MIN, Math.min(VIDEO_SECONDS_MAX, seconds)));
}

export function parseVideoResolution(value: string | undefined) {
    const raw = String(value || "")
        .trim()
        .toLowerCase();
    if (raw === "low") return "480";
    if (raw === "auto" || raw === "high" || raw === "medium") return "720";
    if (raw === "4k") return "2160";
    if (raw === "2k") return "1440";
    const number = raw.replace(/p$/i, "");
    return /^\d+$/.test(number) && Number(number) > 0 ? number : "720";
}

export function inferVideoRatio(size: string) {
    if (!size || size === "auto") return "auto";
    if (videoRatioOptions.some((item) => item.value === size)) return size;
    const pixels = parsePixelSize(size) || parseAspectRatio(size);
    if (!pixels) return "16:9";
    const target = pixels.width / pixels.height;
    return videoRatioOptions
        .filter((item) => item.value !== "auto")
        .reduce((best, item) => {
            const current = item.width / item.height;
            const bestOption = videoRatioOptions.find((option) => option.value === best);
            const bestRatio = (bestOption?.width || 16) / (bestOption?.height || 9);
            return Math.abs(current - target) < Math.abs(bestRatio - target) ? item.value : best;
        }, "16:9");
}

export function computeVideoSize(resolution: string, ratio: string) {
    if (ratio === "auto" || !ratio) return "auto";
    const parsed = parseAspectRatio(ratio);
    if (!parsed) return "auto";
    const p = Math.max(1, Math.floor(Number(parseVideoResolution(resolution)) || 720));
    const landscape = parsed.width >= parsed.height;
    const width = evenRound(landscape ? (p * parsed.width) / parsed.height : p);
    const height = evenRound(landscape ? p : (p * parsed.height) / parsed.width);
    return `${width}x${height}`;
}

export function readVideoDimensions(size: string, resolution: string, ratio: string) {
    const pixels = parsePixelSize(size);
    if (pixels) return pixels;
    const computed = computeVideoSize(resolution, ratio === "auto" ? "16:9" : ratio);
    return parsePixelSize(computed) || { width: 0, height: 0 };
}

function evenRound(value: number) {
    return Math.max(2, Math.round(value / 2) * 2);
}
