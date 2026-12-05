import { nanoid } from "nanoid";

import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import { readImageMeta } from "@/lib/image-utils";
import { requestEdit } from "@/services/api/image";
import { isPlatformImageChannel, platformDeclaresBackground } from "@/services/api/image-platform-compat";
import { resolveModelRequestConfig, resolveModelScript, type AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";

/**
 * 图像工具编排层（去背景 / 扩图 / 擦除）：三件都没有本地算力，全部骑现有云端编辑渠道
 * （services/api/image.ts 的 requestEdit），本模块只负责组装请求与跑通调用，不新建节点、不碰 UI。
 *
 * 能力边界（先说清，免得 UI 层误导用户）：
 * - 去背景：只有「普通 OpenAI 兼容渠道 + 模型认 background=transparent」与「插件脚本渠道」能出真透明；
 *   平台渠道（ai.xhcyai.org）按模型声明放行 background——声明了 background 的模型同样能出真透明，
 *   未声明的模型参数整形会剥掉 background；Gemini 渠道根本不发这个参数。后两类只能退化为提示词
 *   白底图，不是透明图（见 resolveRemoveBackgroundRoute）。
 * - 擦除：requestEdit 没有 alpha 蒙版参数，平台登记参数里也没有 mask；本仓库既有约定是
 *   「标注图」——原图 + 蓝色半透明涂抹的合成图作为第二张参考图（见画布的局部编辑流程），
 *   擦除沿用这一约定。它不是真蒙版：模型靠颜色标注推断区域，精度取决于模型。
 * - 扩图：浏览器侧把原图贴到扩展画布（纯色边距）上，再让编辑模型补全边距；输出尺寸按
 *   生图接口的尺寸口径（16 的倍数）对齐，实际校验与报错由 image.ts 负责、原文透传。
 *
 * 提示词模板暂以中文常量写在本模块（与局部编辑的 maskPrompt 同性质的模型侧文案），
 * 集成时如需多语言再迁入 i18n。
 */

/** 工具入参的源图：dataUrl 必填；storageKey 有则透传，requestEdit 内部按 dataUrl 优先解析。 */
export type ImageToolSource = {
    dataUrl: string;
    name?: string;
    type?: string;
    storageKey?: string;
};

/** 一次编辑调用的完整组装结果：提示词 + 参考图 + 需要覆盖的渠道配置。 */
export type ImageToolEditRequest = {
    prompt: string;
    references: ReferenceImage[];
    configOverrides: Partial<AiConfig>;
};

export function toImageToolReference(source: ImageToolSource, fallbackName: string): ReferenceImage {
    return {
        id: nanoid(),
        name: source.name || fallbackName,
        type: source.type || "image/png",
        dataUrl: source.dataUrl,
        ...(source.storageKey ? { storageKey: source.storageKey } : {}),
    };
}

/**
 * 三件共用的 runner：合并配置覆盖后走 requestEdit，返回第一张结果图 dataUrl。
 * requestEdit 抛出的上游原文错误（平台登记拒绝、鉴权、上游文案等）原样向上抛，不吞不改写。
 */
export async function runImageToolEdit(config: AiConfig, request: ImageToolEditRequest, options?: { signal?: AbortSignal }): Promise<string> {
    const images = await requestEdit({ ...config, ...request.configOverrides }, request.prompt, request.references, options);
    const dataUrl = images[0]?.dataUrl;
    if (!dataUrl) throw new Error("图片编辑没有返回结果");
    return dataUrl;
}

/** 与 image.ts 内部同口径解析当前生图模型实际命中的渠道（路由判定与真实请求保持一致）。 */
export function resolveImageToolChannel(config: AiConfig): { baseUrl: string; apiFormat: string; hasScript: boolean; model: string } {
    const model = config.model || config.imageModel;
    const resolved = resolveModelRequestConfig(config, model);
    return { baseUrl: resolved.baseUrl, apiFormat: resolved.apiFormat, hasScript: Boolean(resolveModelScript(config, model)), model };
}

// ---------------------------------------------------------------------------
// C1 去背景
// ---------------------------------------------------------------------------

export type RemoveBackgroundRoute = {
    /** native-transparent = background 参数能到达上游、可期待真透明；prompt-only = 只能出白底图。 */
    mode: "native-transparent" | "prompt-only";
    /** background=transparent 是否真的会出现在发往上游的请求里（被整形层剥掉 / 渠道不发时为 false）。 */
    transparentParamForwarded: boolean;
    reason: "plugin-script" | "platform-channel" | "gemini-channel" | "openai-channel";
};

/**
 * 判定去背景在当前渠道下的真实路径（与 requestEdit 的分支顺序一致：脚本 → Gemini → 平台整形 / 通用表单）：
 * - 插件脚本：background 随 params 传给脚本，能否出透明图取决于脚本实现；
 * - 平台渠道：按模型声明分流——声明了 background 的模型（声明表内，见 platformDeclaresBackground），
 *   平台整形（buildPlatformGenerationBody）与代理回退都会放行 background=transparent，可期待真透明；
 *   未声明的模型整形层剥掉 background（未登记参数发出去会被平台 400），只能白底。未传 model 时
 *   按未声明处理（保守口径，不谎报透明）；
 * - Gemini 渠道：requestGeminiImages 不发送 background；
 * - 其余 OpenAI 兼容渠道：requestEdit 会把 background=transparent 写进 /images/edits 表单，
 *   是否被模型兑现（gpt-image 系列支持）取决于模型本身，不支持的模型可能忽略或报错，错误原文透传。
 */
export function resolveRemoveBackgroundRoute(channel: { baseUrl: string; apiFormat?: string; hasScript?: boolean; model?: string }): RemoveBackgroundRoute {
    if (channel.hasScript) return { mode: "native-transparent", transparentParamForwarded: true, reason: "plugin-script" };
    if (isPlatformImageChannel(channel.baseUrl)) {
        if (channel.model && platformDeclaresBackground(channel.model)) return { mode: "native-transparent", transparentParamForwarded: true, reason: "platform-channel" };
        return { mode: "prompt-only", transparentParamForwarded: false, reason: "platform-channel" };
    }
    if (channel.apiFormat === "gemini") return { mode: "prompt-only", transparentParamForwarded: false, reason: "gemini-channel" };
    return { mode: "native-transparent", transparentParamForwarded: true, reason: "openai-channel" };
}

export function buildRemoveBackgroundPrompt(mode: RemoveBackgroundRoute["mode"], extraPrompt?: string): string {
    const base =
        mode === "native-transparent"
            ? "请把这张图片处理成透明背景抠图：只保留画面中的主体本身，主体以外的背景全部去除并设为完全透明。主体的形状、颜色、光影、材质和细节与原图保持完全一致，不要裁剪、缩放或重绘主体，不要添加任何新元素。"
            : "请移除这张图片中主体以外的全部背景，只保留主体本身，并把背景替换为纯白色（#FFFFFF）纯色背景。主体的形状、颜色、光影、材质和细节与原图保持完全一致，不要裁剪、缩放或重绘主体，不要添加任何新元素。注意：输出是白底图，不是透明图。";
    const extra = extraPrompt?.trim();
    return extra ? `${base}\n补充要求：${extra}` : base;
}

export function buildRemoveBackgroundRequest(
    source: ImageToolSource,
    channel: { baseUrl: string; apiFormat?: string; hasScript?: boolean; model?: string },
    options?: { extraPrompt?: string; size?: string },
): ImageToolEditRequest & { route: RemoveBackgroundRoute } {
    const route = resolveRemoveBackgroundRoute(channel);
    return {
        route,
        prompt: buildRemoveBackgroundPrompt(route.mode, options?.extraPrompt),
        references: [toImageToolReference(source, "source.png")],
        // 即使当前渠道会剥掉/忽略 background 也照常声明：换渠道时口径不变，且整形规则以 image.ts 为准，本层不绕过它。
        configOverrides: { background: "transparent", count: "1", size: options?.size ?? "auto" },
    };
}

export async function runRemoveBackground(
    config: AiConfig,
    source: ImageToolSource,
    options?: { extraPrompt?: string; size?: string; signal?: AbortSignal },
): Promise<{ dataUrl: string; route: RemoveBackgroundRoute }> {
    const request = buildRemoveBackgroundRequest(source, resolveImageToolChannel(config), options);
    const dataUrl = await runImageToolEdit(config, request, options);
    return { dataUrl, route: request.route };
}

// ---------------------------------------------------------------------------
// C2 扩图
// ---------------------------------------------------------------------------

export type OutpaintPads = { left: number; top: number; right: number; bottom: number };

export type OutpaintGeometry = {
    sourceWidth: number;
    sourceHeight: number;
    canvasWidth: number;
    canvasHeight: number;
    /** 原图左上角在扩展画布上的位置。 */
    offsetX: number;
    offsetY: number;
    /** 对齐后的实际边距（右/下边距吸收了尺寸对齐的余量）。 */
    pads: OutpaintPads;
    /** 直接给编辑请求的 size 参数（WxH，已按生图接口的 16 步进对齐）。 */
    size: string;
};

/** 与 services/api/image.ts 的 IMAGE_SIZE_STEP 对齐：显式尺寸必须是 16 的倍数，否则 image.ts 会在发送前报错。 */
const OUTPAINT_SIZE_STEP = 16;

/** 解析目标画幅："16:9" 或纯数字字符串 / 数字；非法值直接抛错，不猜。 */
export function parseOutpaintRatio(value: string | number): number {
    if (typeof value === "number") {
        if (!Number.isFinite(value) || value <= 0) throw new Error(`扩图目标画幅不合法：${value}`);
        return value;
    }
    const text = value.trim();
    if (!text.includes(":")) {
        const numeric = Number(text);
        if (!Number.isFinite(numeric) || numeric <= 0) throw new Error(`扩图目标画幅不合法：${value}`);
        return numeric;
    }
    const parts = text.split(":");
    const width = Number(parts[0]);
    const height = Number(parts[1]);
    if (parts.length !== 2 || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new Error(`扩图目标画幅不合法：${value}`);
    }
    return width / height;
}

function normalizePads(pads: OutpaintPads): OutpaintPads {
    const side = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);
    return { left: side(pads.left), top: side(pads.top), right: side(pads.right), bottom: side(pads.bottom) };
}

/** 居中扩展到目标画幅（与对标 ComfyReel 的 centerPads 同口径：只扩不裁，差值两边均分，奇数余量给右/下）。 */
function centerPads(sourceWidth: number, sourceHeight: number, targetRatio: number): OutpaintPads {
    const growWidth = sourceWidth / sourceHeight < targetRatio;
    const targetWidth = growWidth ? Math.round(sourceHeight * targetRatio) : sourceWidth;
    const targetHeight = growWidth ? sourceHeight : Math.round(sourceWidth / targetRatio);
    const padX = Math.max(0, targetWidth - sourceWidth);
    const padY = Math.max(0, targetHeight - sourceHeight);
    return { left: Math.floor(padX / 2), right: Math.ceil(padX / 2), top: Math.floor(padY / 2), bottom: Math.ceil(padY / 2) };
}

/**
 * 扩图几何（纯函数）：给原图尺寸 + 目标画幅（居中扩展）或四边像素边距，
 * 算出扩展画布尺寸、原图落位与最终边距。画布尺寸向上对齐到 16 的倍数以满足生图接口的
 * 尺寸口径，对齐余量并入右/下边距；其余尺寸约束（最大边长、总像素、画幅比上限）不在本层
 * 拦截，由 image.ts 在发送前校验并原文报错。
 */
export function resolveOutpaintGeometry(
    sourceWidth: number,
    sourceHeight: number,
    options?: { targetRatio?: string | number; pads?: OutpaintPads },
): OutpaintGeometry {
    if (!Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
        throw new Error(`扩图需要有效的原图尺寸，收到 ${sourceWidth}x${sourceHeight}`);
    }
    const base = options?.pads ? normalizePads(options.pads) : centerPads(sourceWidth, sourceHeight, parseOutpaintRatio(options?.targetRatio ?? "16:9"));
    const rawWidth = sourceWidth + base.left + base.right;
    const rawHeight = sourceHeight + base.top + base.bottom;
    const canvasWidth = Math.ceil(rawWidth / OUTPAINT_SIZE_STEP) * OUTPAINT_SIZE_STEP;
    const canvasHeight = Math.ceil(rawHeight / OUTPAINT_SIZE_STEP) * OUTPAINT_SIZE_STEP;
    const pads: OutpaintPads = {
        left: base.left,
        top: base.top,
        right: canvasWidth - sourceWidth - base.left,
        bottom: canvasHeight - sourceHeight - base.top,
    };
    return {
        sourceWidth,
        sourceHeight,
        canvasWidth,
        canvasHeight,
        offsetX: pads.left,
        offsetY: pads.top,
        pads,
        size: `${canvasWidth}x${canvasHeight}`,
    };
}

export function buildOutpaintPrompt(geometry: OutpaintGeometry, extraPrompt?: string): string {
    const { sourceWidth, sourceHeight, canvasWidth, canvasHeight, offsetX, offsetY, pads } = geometry;
    const base = `参考${imageReferenceLabel(0)}是一张扩图画布：原图（${sourceWidth}x${sourceHeight}）位于画布左上角偏移（${offsetX}, ${offsetY}）处，四周留有纯色空白边距（左 ${pads.left}px、上 ${pads.top}px、右 ${pads.right}px、下 ${pads.bottom}px）。请把全部空白边距自然补全为与原图无缝衔接的画面：延续原图的场景、构图、光线、色调与风格，衔接处不要出现接缝、色块或重复纹理；原图区域的内容保持完全不变，不要移动、缩放或重绘原图。输出完整的 ${canvasWidth}x${canvasHeight} 图片，不要保留任何纯色边距。`;
    const extra = extraPrompt?.trim();
    return extra ? `${base}\n补充要求：${extra}` : base;
}

export function buildOutpaintRequest(paddedSource: ImageToolSource, geometry: OutpaintGeometry, options?: { extraPrompt?: string }): ImageToolEditRequest {
    return {
        prompt: buildOutpaintPrompt(geometry, options?.extraPrompt),
        references: [toImageToolReference(paddedSource, "outpaint.png")],
        configOverrides: { count: "1", size: geometry.size },
    };
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("源图加载失败，无法组装扩图画布"));
        image.src = dataUrl;
    });
}

/** 浏览器侧组装待编辑图：按几何把原图原样贴到扩展画布上，边距填纯色（默认白色），返回 PNG dataUrl。 */
export async function composeOutpaintCanvasImage(sourceDataUrl: string, geometry: OutpaintGeometry, fillColor = "#ffffff"): Promise<string> {
    const image = await loadImageElement(sourceDataUrl);
    const canvas = document.createElement("canvas");
    canvas.width = geometry.canvasWidth;
    canvas.height = geometry.canvasHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器不支持 Canvas 2D，无法组装扩图画布");
    context.fillStyle = fillColor;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, geometry.offsetX, geometry.offsetY, geometry.sourceWidth, geometry.sourceHeight);
    return canvas.toDataURL("image/png");
}

export async function runOutpaint(
    config: AiConfig,
    source: ImageToolSource,
    options?: { targetRatio?: string | number; pads?: OutpaintPads; fillColor?: string; extraPrompt?: string; signal?: AbortSignal },
): Promise<{ dataUrl: string; geometry: OutpaintGeometry }> {
    const meta = await readImageMeta(source.dataUrl);
    const geometry = resolveOutpaintGeometry(meta.width, meta.height, options);
    const paddedDataUrl = await composeOutpaintCanvasImage(source.dataUrl, geometry, options?.fillColor);
    const dataUrl = await runImageToolEdit(config, buildOutpaintRequest({ ...source, dataUrl: paddedDataUrl }, geometry, options), options);
    return { dataUrl, geometry };
}

// ---------------------------------------------------------------------------
// C3 擦除
// ---------------------------------------------------------------------------

/**
 * 蒙版标注色：与 components/canvas/canvas-node-mask-edit-dialog.tsx 的 maskOverlayColor 保持一致
 * （该组件未导出此常量，改色时两处同改）。擦除的「蒙版」就是该弹窗产出的标注图：
 * 原图同尺寸合成图，待处理区域被该色以半透明覆盖——不是带 alpha 通道的真蒙版。
 */
export const IMAGE_TOOL_MASK_MARK_COLOR = "#2563eb";

export function buildErasePrompt(target?: string): string {
    const targetText = target?.trim() ? `待移除的物体：${target.trim()}。` : "";
    return `参考${imageReferenceLabel(0)}为原图，${imageReferenceLabel(1)}是在原图上用蓝色半透明标注出的待移除区域。${targetText}请把蓝色标注覆盖区域内的物体完全移除，并依据周围画面自然补全被移除区域的背景（纹理、光线、透视保持一致）；标注区域以外的内容与原图保持完全一致，输出与原图相同尺寸的完整图片，结果中不要保留任何蓝色标注。`;
}

/**
 * 组装擦除请求：源图 + 标注图两张参考图（与画布现有局部编辑流程同一约定），
 * 提示词指向「移除标注区物体并补全背景」。标注图由现有蒙版弹窗产出（maskDataUrl），
 * 本层只消费不重绘；真 alpha 蒙版通道在 requestEdit 与平台登记参数里都不存在，属已知缺口。
 */
export function buildEraseRequest(source: ImageToolSource, markedDataUrl: string, options?: { target?: string; size?: string }): ImageToolEditRequest {
    return {
        prompt: buildErasePrompt(options?.target),
        references: [toImageToolReference(source, "source.png"), toImageToolReference({ dataUrl: markedDataUrl }, "mask.png")],
        configOverrides: { count: "1", size: options?.size ?? "auto" },
    };
}

export async function runErase(
    config: AiConfig,
    source: ImageToolSource,
    markedDataUrl: string,
    options?: { target?: string; size?: string; signal?: AbortSignal },
): Promise<string> {
    return runImageToolEdit(config, buildEraseRequest(source, markedDataUrl, options), options);
}
