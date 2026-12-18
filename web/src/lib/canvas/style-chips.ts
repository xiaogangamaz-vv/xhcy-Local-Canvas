/**
 * 风格/特效芯片 + 参数预设 + 批量优化纯逻辑（收尾批泳道 A 第 4 项）。
 * 芯片是提示词片段开关：点选把片段拼到提示词尾（逗号分隔），再点移除；
 * 片段文案自写中英双份，按界面语言取。参数预设是 size/quality/count 的一键组合，
 * 只写节点参数不触发生成。批量优化逐项调用注入的优化函数，单项失败不连坐、
 * 失败原文逐条带回（与分镜批量同口径）；实际文本模型调用由接线方注入并先经用户确认。
 */

export type StyleChipKind = "style" | "effect";

export type StyleChip = {
    id: string;
    kind: StyleChipKind;
    label: { zh: string; en: string };
    fragment: { zh: string; en: string };
};

export const STYLE_CHIPS: readonly StyleChip[] = [
    { id: "photo-real", kind: "style", label: { zh: "写实摄影", en: "Photoreal" }, fragment: { zh: "写实摄影质感，真实皮肤纹理与自然光影", en: "photorealistic, real skin texture and natural light" } },
    { id: "cinematic", kind: "style", label: { zh: "电影感", en: "Cinematic" }, fragment: { zh: "电影感构图与调色，浅景深，氛围光", en: "cinematic composition and grading, shallow depth of field, atmospheric light" } },
    { id: "anime", kind: "style", label: { zh: "动漫", en: "Anime" }, fragment: { zh: "日系动漫风格，干净线条与平涂上色", en: "anime style, clean line art and flat cel shading" } },
    { id: "watercolor", kind: "style", label: { zh: "水彩", en: "Watercolor" }, fragment: { zh: "水彩插画，纸纹与晕染边缘", en: "watercolor illustration, paper texture and bleeding edges" } },
    { id: "minimal", kind: "style", label: { zh: "极简", en: "Minimal" }, fragment: { zh: "极简构图，大量留白，只保留主体", en: "minimal composition, generous negative space, subject only" } },
    { id: "product-hero", kind: "style", label: { zh: "电商主图", en: "E-commerce hero" }, fragment: { zh: "电商主图风格，纯净背景，主体居中突出，卖点一目了然", en: "e-commerce hero shot, clean background, centred product, selling point at a glance" } },
    { id: "golden-hour", kind: "effect", label: { zh: "黄金时刻", en: "Golden hour" }, fragment: { zh: "黄金时刻暖光，长影与轮廓光", en: "golden-hour warm light, long shadows and rim light" } },
    { id: "neon", kind: "effect", label: { zh: "霓虹夜景", en: "Neon night" }, fragment: { zh: "霓虹夜景，湿润地面反射彩色光晕", en: "neon night scene, coloured reflections on wet ground" } },
    { id: "fog", kind: "effect", label: { zh: "雾气氛围", en: "Fog" }, fragment: { zh: "薄雾氛围，远景渐隐，空气感", en: "soft fog, distant layers fading, airy atmosphere" } },
    { id: "motion-blur", kind: "effect", label: { zh: "动态模糊", en: "Motion blur" }, fragment: { zh: "动态模糊表现速度感，主体保持清晰", en: "motion blur conveying speed while the subject stays sharp" } },
    { id: "bokeh", kind: "effect", label: { zh: "光斑虚化", en: "Bokeh" }, fragment: { zh: "背景光斑虚化，梦幻散景", en: "bokeh background, dreamy out-of-focus highlights" } },
    { id: "studio-light", kind: "effect", label: { zh: "影棚布光", en: "Studio light" }, fragment: { zh: "影棚三点布光，柔光箱质感，无杂乱阴影", en: "studio three-point lighting, softbox quality, no messy shadows" } },
];

export function styleChipFragment(chip: StyleChip, locale: string): string {
    return locale.toLowerCase().startsWith("en") ? chip.fragment.en : chip.fragment.zh;
}

export function isChipActive(prompt: string, chip: StyleChip, locale: string): boolean {
    return prompt.includes(styleChipFragment(chip, locale));
}

/** 芯片开关：已含片段则移除（连同相邻分隔符），否则拼到尾部。空提示词直接置为片段。 */
export function toggleStyleChip(prompt: string, chip: StyleChip, locale: string): string {
    const fragment = styleChipFragment(chip, locale);
    if (prompt.includes(fragment)) {
        return prompt
            .replace(fragment, "")
            .replace(/，\s*，/g, "，")
            .replace(/,\s*,/g, ",")
            .replace(/^[，,\s]+|[，,\s]+$/g, "")
            .trim();
    }
    const base = prompt.trim().replace(/[，,]+$/, "");
    if (!base) return fragment;
    return locale.toLowerCase().startsWith("en") ? `${base}, ${fragment}` : `${base}，${fragment}`;
}

export type ImageParamPreset = {
    id: string;
    label: { zh: string; en: string };
    patch: { size: string; quality: string; count: number };
};

/** 参数预设：尺寸走 media-size 既有档位口径（1k/2k 精确像素），质量 auto/high 与图片设置面板同值域。 */
export const IMAGE_PARAM_PRESETS: readonly ImageParamPreset[] = [
    { id: "square-1k", label: { zh: "方图 1K ×4", en: "Square 1K ×4" }, patch: { size: "1024x1024", quality: "auto", count: 4 } },
    { id: "portrait-2k", label: { zh: "竖图 2K ×2", en: "Portrait 2K ×2" }, patch: { size: "1360x2048", quality: "high", count: 2 } },
    { id: "landscape-2k", label: { zh: "横图 2K ×2", en: "Landscape 2K ×2" }, patch: { size: "2048x1152", quality: "high", count: 2 } },
    { id: "detail-4k", label: { zh: "细节 4K ×1", en: "Detail 4K ×1" }, patch: { size: "2880x2880", quality: "high", count: 1 } },
];

export type BatchOptimizeItem = { nodeId: string; title: string; prompt: string };

export type BatchOptimizeOutcome = {
    optimized: Array<{ nodeId: string; prompt: string }>;
    failed: Array<{ nodeId: string; title: string; message: string }>;
    skipped: Array<{ nodeId: string; title: string }>;
};

/**
 * 批量优化执行：空提示词跳过并点名；逐项顺序调用（文本模型限流友好、进度可报），
 * 单项失败不连坐，原文带回。optimize 返回空串视为失败显形，不覆盖原提示词。
 */
export async function runBatchOptimize(
    items: readonly BatchOptimizeItem[],
    optimize: (item: BatchOptimizeItem) => Promise<string>,
    onProgress?: (done: number, total: number) => void,
): Promise<BatchOptimizeOutcome> {
    const outcome: BatchOptimizeOutcome = { optimized: [], failed: [], skipped: [] };
    let done = 0;
    for (const item of items) {
        if (!item.prompt.trim()) {
            outcome.skipped.push({ nodeId: item.nodeId, title: item.title });
        } else {
            try {
                const result = (await optimize(item)).trim();
                if (!result) throw new Error("优化结果为空，未覆盖原提示词");
                outcome.optimized.push({ nodeId: item.nodeId, prompt: result });
            } catch (error) {
                outcome.failed.push({ nodeId: item.nodeId, title: item.title, message: error instanceof Error ? error.message : String(error) });
            }
        }
        done += 1;
        onProgress?.(done, items.length);
    }
    return outcome;
}
