/**
 * 风格配色（ComfyReel 风格行「配色自建/图片提取/调色分级」）：
 * - 自建配色：用户手填的 hex 色组，消毒后存节点 metadata.stylePalette；
 * - 图片提取：前端取色算法（像素直方图量化 + 近色合并），纯函数可单测，不发请求；
 * - 调色分级预设：提示词口径的调色倾向。现有生成 API 没有可下发的调色参数
 *   （对比度/饱和度/色温等数值只作 UI 展示的倾向说明，不冒充参数下发），
 *   实际生效方式与导演维度一致——拼进提示词后缀，效果以模型为准，UI 必须明示。
 * 三者与导演勾选同路消费：生成定稿时由 canvas-node-generation 拼后缀，只拼一次。
 */

export const STYLE_PALETTE_MAX_COLORS = 8;

const HEX = /^#[0-9a-fA-F]{6}$/;

/** 消毒任意来源的自建配色：只留合法 #rrggbb、转小写、去重、截到上限；非数组返回空数组。 */
export function sanitizeStylePalette(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of value) {
        if (typeof item !== "string") continue;
        const color = item.trim().toLowerCase();
        if (!HEX.test(color) || seen.has(color)) continue;
        seen.add(color);
        result.push(color);
        if (result.length >= STYLE_PALETTE_MAX_COLORS) break;
    }
    return result;
}

export type RgbaPixel = { r: number; g: number; b: number; a?: number };

function toHex(r: number, g: number, b: number): string {
    const part = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
    return `#${part(r)}${part(g)}${part(b)}`;
}

/**
 * 从像素集提取主色板（确定性算法，同一输入永远同一输出）：
 * 1) 跳过透明像素（a < 128）与非法值；2) 按每通道高 4 位量化分桶，桶内取均值、按像素数排序；
 * 3) 贪心选色：与已选色的 RGB 欧氏距离 < minDistance 的候选跳过（近色合并），直到取满 count 或候选耗尽；
 * 4) 候选不足 count 时放宽距离再补一轮，保证小图/纯色图也能给出可用色板（至少 1 色，空输入返回 []）。
 */
export function extractPaletteFromPixels(pixels: readonly RgbaPixel[], count = 5, minDistance = 48): string[] {
    const buckets = new Map<string, { r: number; g: number; b: number; n: number }>();
    for (const pixel of pixels) {
        if (!pixel || typeof pixel.r !== "number" || typeof pixel.g !== "number" || typeof pixel.b !== "number") continue;
        if (typeof pixel.a === "number" && pixel.a < 128) continue;
        const r = Math.max(0, Math.min(255, pixel.r));
        const g = Math.max(0, Math.min(255, pixel.g));
        const b = Math.max(0, Math.min(255, pixel.b));
        const key = `${r >> 4},${g >> 4},${b >> 4}`;
        const bucket = buckets.get(key) || { r: 0, g: 0, b: 0, n: 0 };
        bucket.r += r;
        bucket.g += g;
        bucket.b += b;
        bucket.n += 1;
        buckets.set(key, bucket);
    }
    if (!buckets.size) return [];
    const candidates = [...buckets.values()]
        .map((bucket) => ({ r: bucket.r / bucket.n, g: bucket.g / bucket.n, b: bucket.b / bucket.n, n: bucket.n }))
        .sort((a, b) => b.n - a.n || a.r - b.r || a.g - b.g || a.b - b.b);
    const target = Math.max(1, Math.min(STYLE_PALETTE_MAX_COLORS, Math.floor(count) || 5));
    const picked: typeof candidates = [];
    for (const distance of [minDistance, 0]) {
        for (const candidate of candidates) {
            if (picked.length >= target) break;
            if (picked.includes(candidate)) continue;
            const tooClose = picked.some((item) => Math.hypot(item.r - candidate.r, item.g - candidate.g, item.b - candidate.b) < distance);
            if (!tooClose) picked.push(candidate);
        }
        if (picked.length >= target) break;
    }
    return picked.map((item) => toHex(item.r, item.g, item.b));
}

/**
 * 调色分级预设：promptZh/En 是实际拼进后缀的调色倾向；
 * tendency 是给 UI 展示的数值倾向（-100..100），不下发给任何 API——现有渠道无对应参数，见文件头。
 */
export type StyleGradingPreset = {
    id: string;
    name: { zh: string; en: string };
    prompt: { zh: string; en: string };
    tendency: { contrast: number; saturation: number; temperature: number };
};

export const STYLE_GRADING_PRESETS: readonly StyleGradingPreset[] = [
    {
        id: "teal-orange",
        name: { zh: "青橙大片", en: "Teal & Orange" },
        prompt: { zh: "调色分级：青橙大片调，暗部偏青、肤色与高光偏橙，肤色保持自然", en: "colour grade: teal-and-orange blockbuster look, shadows toward teal, skin and highlights toward orange, skin kept natural" },
        tendency: { contrast: 20, saturation: 15, temperature: 10 },
    },
    {
        id: "faded-film",
        name: { zh: "褪色胶片", en: "Faded Film" },
        prompt: { zh: "调色分级：褪色胶片调，黑位抬起、饱和度降低，高光带暖黄，像旧照片", en: "colour grade: faded film, lifted blacks, lowered saturation, warm-yellow highlights, like an old photograph" },
        tendency: { contrast: -25, saturation: -30, temperature: 15 },
    },
    {
        id: "cold-steel",
        name: { zh: "冷钢蓝", en: "Cold Steel" },
        prompt: { zh: "调色分级：冷钢蓝调，整体偏冷蓝、去饱和，暗部压沉", en: "colour grade: cold steel blue, overall cool and desaturated, shadows crushed" },
        tendency: { contrast: 25, saturation: -35, temperature: -40 },
    },
    {
        id: "warm-sunset",
        name: { zh: "暖阳金", en: "Warm Sunset Gold" },
        prompt: { zh: "调色分级：暖阳金调，整体偏暖金，高光柔和发光，阴影带紫褐", en: "colour grade: warm sunset gold, golden overall cast, soft glowing highlights, purple-brown shadows" },
        tendency: { contrast: -5, saturation: 20, temperature: 45 },
    },
    {
        id: "mono-silver",
        name: { zh: "银盐黑白", en: "Silver Mono" },
        prompt: { zh: "调色分级：银盐黑白，高反差黑白，中间调层次丰富，带胶片颗粒", en: "colour grade: silver gelatin black-and-white, high contrast with rich midtones and film grain" },
        tendency: { contrast: 35, saturation: -100, temperature: 0 },
    },
    {
        id: "pastel-soft",
        name: { zh: "奶油粉彩", en: "Creamy Pastel" },
        prompt: { zh: "调色分级：奶油粉彩调，低对比、亮部奶油化，色彩柔和偏粉", en: "colour grade: creamy pastel, low contrast, creamy highlights, soft pink-leaning colours" },
        tendency: { contrast: -30, saturation: -10, temperature: 10 },
    },
    {
        id: "vivid-pop",
        name: { zh: "高饱和波普", en: "Vivid Pop" },
        prompt: { zh: "调色分级：高饱和波普调，色彩浓烈跳跃，对比强，接近海报印刷", en: "colour grade: vivid pop, punchy saturated colour and strong contrast, close to poster print" },
        tendency: { contrast: 30, saturation: 45, temperature: 0 },
    },
    {
        id: "muted-earth",
        name: { zh: "低饱和大地", en: "Muted Earth" },
        prompt: { zh: "调色分级：低饱和大地调，色彩沉稳偏土色，肤色保留血色", en: "colour grade: muted earth tones, calm desaturated colour, skin keeping its warmth" },
        tendency: { contrast: 5, saturation: -25, temperature: 5 },
    },
];

export function getStyleGradingPreset(id: unknown): StyleGradingPreset | undefined {
    return typeof id === "string" ? STYLE_GRADING_PRESETS.find((preset) => preset.id === id) : undefined;
}

/**
 * 自建配色 + 调色分级的后缀片段（与导演维度片段同级拼接，顺序：导演维度 → 自建配色 → 调色分级）。
 * 两者皆空返回 ""，保证未设置节点的定稿与此前逐字节一致。
 */
export function buildStyleExtrasSuffix(palette: readonly string[], gradingId: unknown, locale: "zh" | "en"): string {
    const fragments: string[] = [];
    const colors = sanitizeStylePalette([...palette]);
    if (colors.length) {
        fragments.push(locale === "en" ? `custom palette: ${colors.join(", ")} as the dominant colours` : `自建配色：以 ${colors.join("、")} 为画面主色`);
    }
    const grading = getStyleGradingPreset(gradingId);
    if (grading) fragments.push(locale === "en" ? grading.prompt.en : grading.prompt.zh);
    return fragments.join(locale === "en" ? "; " : "；");
}
