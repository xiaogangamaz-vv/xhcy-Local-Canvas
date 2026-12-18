import type { LayerDecompositionLayer } from "@/services/api/image-platform-compat";

/**
 * 泳道 E 纯逻辑：图层分离输入预检、透明底 alpha 检查、元素编辑候选链判定。
 * 契约出处见 image-platform-compat.ts 的图层分离/极端比例注释（2026-12-18 核查）；
 * 本模块不发请求、不碰 UI，付费真调用验收前不宣称任何上游结果已通过。
 */

// ---------------------------------------------------------------------------
// 图层分离输入预检（上游公开规格：恰 1 张 png/jpeg、总像素 512x512–6000x6000、
// 宽高比 1/16–16、≤30MB）。发送前拦截并说明，不等上游 400 才知道。
// ---------------------------------------------------------------------------

export type LayerInputMeta = { width: number; height: number; mimeType?: string; byteSize?: number };

export type LayerInputCheck = { ok: true } | { ok: false; reason: "format" | "pixels" | "ratio" | "bytes" | "dimensions"; message: string };

export const LAYER_INPUT_MIN_PIXELS = 512 * 512;
export const LAYER_INPUT_MAX_PIXELS = 6000 * 6000;
export const LAYER_INPUT_MAX_BYTES = 30 * 1024 * 1024;

export function checkLayerDecompositionInput(meta: LayerInputMeta): LayerInputCheck {
    const { width, height } = meta;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return { ok: false, reason: "dimensions", message: `图层分离读不到源图尺寸（${width}x${height}），请换一张图片节点再试` };
    }
    const mime = (meta.mimeType || "").toLowerCase();
    if (mime && mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/jpg") {
        return { ok: false, reason: "format", message: `图层分离只收 PNG / JPEG 输入，当前源图是 ${meta.mimeType}；请先裁剪/转换得到位图副本再分离` };
    }
    const pixels = width * height;
    if (pixels < LAYER_INPUT_MIN_PIXELS || pixels > LAYER_INPUT_MAX_PIXELS) {
        return { ok: false, reason: "pixels", message: `图层分离输入总像素需在 512x512–6000x6000 之间，当前 ${width}x${height}（${pixels} 像素）不在契约内` };
    }
    const ratio = width / height;
    if (ratio < 1 / 16 || ratio > 16) {
        return { ok: false, reason: "ratio", message: `图层分离输入宽高比需在 1:16–16:1 之间，当前 ${width}x${height} 超出契约` };
    }
    if (meta.byteSize !== undefined && meta.byteSize > LAYER_INPUT_MAX_BYTES) {
        return { ok: false, reason: "bytes", message: `图层分离输入不超过 30MB，当前约 ${(meta.byteSize / 1024 / 1024).toFixed(1)}MB，请先压缩/缩小再分离` };
    }
    return { ok: true };
}

// ---------------------------------------------------------------------------
// 透明底 alpha 检查：抠图/图层结果落节点前验真透明。
// 判据：存在 alpha<250 的像素才算带透明；全不透明 = 假透明（白底/实底），
// 必须明示，不得宣称抠图成功。采样步进压大图成本，结论口径不变。
// ---------------------------------------------------------------------------

export type AlphaCheckResult = {
    /** true = 检出透明/半透明像素；false = 全不透明（假透明）。 */
    hasTransparency: boolean;
    /** 透明+半透明像素占比（采样口径，0–1）。 */
    transparentRatio: number;
    sampledPixels: number;
};

export function checkAlphaTransparency(data: ArrayLike<number>, width: number, height: number, maxSamples = 65536): AlphaCheckResult {
    const total = Math.max(0, Math.floor(width) * Math.floor(height));
    if (!total || data.length < total * 4) return { hasTransparency: false, transparentRatio: 0, sampledPixels: 0 };
    const step = Math.max(1, Math.floor(total / Math.max(1, maxSamples)));
    let sampled = 0;
    let transparent = 0;
    for (let index = 0; index < total; index += step) {
        sampled += 1;
        if ((data[index * 4 + 3] ?? 255) < 250) transparent += 1;
    }
    return { hasTransparency: transparent > 0, transparentRatio: sampled ? transparent / sampled : 0, sampledPixels: sampled };
}

/** 浏览器侧：dataUrl → alpha 检查。加载/解码失败抛错显形，不返回假结论。 */
export async function checkDataUrlAlpha(dataUrl: string): Promise<AlphaCheckResult> {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const element = new Image();
        element.onload = () => resolve(element);
        element.onerror = () => reject(new Error("结果图加载失败，无法检查透明通道"));
        element.src = dataUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("浏览器不支持 Canvas 2D，无法检查透明通道");
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    return checkAlphaTransparency(pixels.data, canvas.width, canvas.height);
}

// ---------------------------------------------------------------------------
// 元素编辑候选链：先走图层分离拿真图层，目标元素命中图层（名称/描述匹配）时
// 以该图层为编辑对象；分离失败/未命中时回退现有提示词预设，并明示非真分割。
// 本模块只做判定与文案组装，请求由宿主按判定执行。
// ---------------------------------------------------------------------------

export type ElementEditChainDecision =
    | { route: "layer"; layer: LayerDecompositionLayer; notice: string }
    | { route: "preset-fallback"; notice: string };

export function decideElementEditChain(input: {
    target?: string;
    layers?: LayerDecompositionLayer[];
    layerError?: string;
}): ElementEditChainDecision {
    const target = input.target?.trim();
    if (input.layerError) {
        return { route: "preset-fallback", notice: `图层分离候选链失败（${input.layerError}），已回退提示词预设编辑：非真分割，精度取决于模型对标注/描述的理解。` };
    }
    const candidates = (input.layers || []).filter((layer) => !layer.isBase);
    if (!candidates.length) {
        return { route: "preset-fallback", notice: "图层分离没有返回可用图层，已回退提示词预设编辑：非真分割，精度取决于模型对标注/描述的理解。" };
    }
    if (target) {
        const hit = candidates.find((layer) => `${layer.name || ""} ${layer.description || ""}`.toLowerCase().includes(target.toLowerCase()));
        if (hit) return { route: "layer", layer: hit, notice: `已命中图层「${hit.name || `z${hit.zIndex}`}」，将只编辑该透明图层，其余图层与底图不动。` };
        return { route: "preset-fallback", notice: `图层分离返回 ${candidates.length} 个图层，但没有与「${target}」匹配的图层，已回退提示词预设编辑：非真分割。` };
    }
    return { route: "preset-fallback", notice: `图层分离返回 ${candidates.length} 个图层，但未指定目标元素，已回退提示词预设编辑：非真分割；填目标元素名可走图层链。` };
}
