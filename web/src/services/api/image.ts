import axios from "axios";

import i18n from "@/i18n";
import { buildApiUrl, resolveModelRequestConfig, resolveModelScript, withLocalProxy, type AiConfig, type ModelChannel } from "@/stores/use-config-store";
import { useAgentStore } from "@/stores/use-agent-store";
import { AgentApiError, fetchAgentJson } from "./canvas-agent";
import { readApiErrorMessage, readAxiosError as readSharedAxiosError, readStatusError, scrubPresentedErrorText } from "./request";
import { tryAgentChatCompletions } from "./agent-media-proxy";
import { buildLayerDecompositionBody, buildPlatformGenerationBody, imageRatioSupport, isExtremeImageRatio, isLayerDecompositionModel, isNetworkLayerFailure, isPlatformImageChannel, parseLayerDecompositionPayload, platformAspectParams, platformExtraParamFields, platformFixedImageSizes, platformImageNChunks, type LayerDecompositionLayer, type LayerDecompositionSizeTier } from "./image-platform-compat";
import { normalizePluginImages, runModelPlugin } from "./model-plugin";
import { nanoid } from "nanoid";
import { dataUrlToFile } from "@/lib/image-utils";
import { buildImageReferencePromptText } from "@/lib/image-reference-prompt";
import { imageToDataUrl } from "@/services/image-storage";
import { imageSizePresets, inferMediaScale } from "@/lib/media-size";
import type { ReferenceImage } from "@/types/image";

const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

export type AiTextMessage = {
    role: "system" | "user" | "assistant";
    content: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
};

type ResponseToolCall = {
    id: string;
    type: "function";
    function: { name: string; arguments: string };
    thoughtSignature?: string;
};

type ResponseInputMessage =
    | AiTextMessage
    | { type: "function_call"; call_id: string; name: string; arguments: string; thoughtSignature?: string }
    | { role: "tool"; tool_call_id: string; content: string };

type ResponseFunctionTool = {
    type: "function";
    function: {
        name: string;
        description?: string;
        parameters: Record<string, unknown>;
        strict?: boolean;
    };
};

type ToolResponseResult = {
    content: string;
    toolCalls: ResponseToolCall[];
};

type ToolChoice = "auto" | "required" | { type: "function"; name: string };
type ResponseMessageContent = AiTextMessage["content"] | string;
type ResponseInputContent = { type: "input_text"; text: string } | { type: "input_image"; image_url: string };
type ResponseInputItem =
    | { role: "system" | "user" | "assistant"; content: string | ResponseInputContent[] }
    | { type: "function_call"; call_id: string; name: string; arguments: string }
    | { type: "function_call_output"; call_id: string; output: string };
type ResponseApiToolDefinition = {
    type: "function";
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
    strict?: boolean;
};
type ResponseApiOutputItem =
    | { type?: "message"; content?: Array<{ type?: string; text?: string }> }
    | { type?: "function_call"; id?: string; call_id?: string; name?: string; arguments?: string };
type ResponseApiPayload = {
    id?: string;
    output?: ResponseApiOutputItem[];
    output_text?: string;
    error?: { message?: string };
    code?: number;
    msg?: string;
};
type ResponseStreamState = { buffer: string; text: string; payload?: ResponseApiPayload; error?: string };

type ImageApiResponse = {
    data?: Array<Record<string, unknown>>;
    error?: { message?: string };
    code?: number;
    msg?: string;
};
type GeminiPart = {
    text?: string;
    inlineData?: { mimeType?: string; data?: string };
    inline_data?: { mime_type?: string; mimeType?: string; data?: string };
    fileData?: { mimeType?: string; fileUri?: string };
    functionCall?: { id?: string; name?: string; args?: Record<string, unknown> };
    functionResponse?: { id?: string; name?: string; response?: Record<string, unknown> };
    thoughtSignature?: string;
    thought_signature?: string;
};
type GeminiContent = { role?: "user" | "model"; parts: GeminiPart[] };
type GeminiPayload = {
    candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
    models?: Array<{ name?: string }>;
    error?: { message?: string };
    promptFeedback?: { blockReason?: string };
};
type GeminiStreamState = { buffer: string; text: string; toolCalls: ResponseToolCall[]; error?: string };
// clientOperationId is forwarded as an Idempotency-Key header on submit requests. Most channels
// ignore it, so it is best-effort only; the real duplicate-charge guard is the task-store flow
// discipline (submission_unknown), not this header.
type RequestOptions = { signal?: AbortSignal; clientOperationId?: string };

const IMAGE_QUALITY_VALUES = ["low", "medium", "high", "xhigh", "max"];
const DEFAULT_IMAGE_SHORT_SIDE = 1024;
const IMAGE_SIZE_STEP = 16;
const IMAGE_MIN_PIXELS = 655360;
const IMAGE_MAX_PIXELS = 8294400;
const IMAGE_MAX_EDGE = 3840;
const IMAGE_MAX_RATIO = 3;
const IMAGE_OUTPUT_FORMAT = "png";
// 与 image-storage 的下载超时保持一致，避免接口挂起时节点一直停在生成中。
const IMAGE_REQUEST_TIMEOUT_MS = 10 * 60_000;
// Agent 代理生图的整体超时：必须大于 agent 侧的上游超时（300 秒），留出服务端归一与回程余量；
// 到点仍无结果按生图超时报错，不再继续等。
const AGENT_IMAGE_PROXY_TIMEOUT_MS = 320_000;

const GEMINI_SUPPORTED_RATIOS = ["1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "16:9", "21:9"];

function normalizeQuality(quality: string) {
    const value = quality.trim().toLowerCase();
    return IMAGE_QUALITY_VALUES.includes(value) ? value : undefined;
}

/** Only "transparent" is forwarded; any other value (incl. empty) means keep the default opaque background. */
/**
 * seed / 负面提示词的渠道矩阵（以各渠道请求面代码为准，不猜）：
 * - 平台渠道（ai.xhcyai.org）：平台 ImageRequest 结构体里根本没有 seed / negative_prompt 字段，
 *   参数闸门只认结构体字段，这两个参数在平台无处落地——整形层不发，UI 亦如实标注不支持；
 * - Gemini 原生格式：generateContent 的 generationConfig 有正式 seed 字段，可下发；没有
 *   negative_prompt 字段，不发（负面要求只能写进提示词正文）；
 * - OpenAI 兼容渠道：随请求下发 seed / negative_prompt，用户显式填写才发，是否被上游
 *   采纳取决于该渠道实现（不少兼容实现支持，官方实现忽略未知字段）；
 * - 模型插件脚本渠道：放进 params，脚本自行取用；
 * - 网络层失败回退的 Agent 代理：按同一矩阵下发——平台渠道不带（web 侧不放进代理请求体，
 *   Agent 侧解析时对平台 host 再剥离一次，双保险）；OpenAI 兼容渠道带 seed / negativePrompt
 *   （代理契约的 camelCase），Agent 转发上游时换成与直连相同的字段名（JSON 体
 *   seed / negative_prompt、multipart 同名）。Gemini 路径没有代理回退点，不受影响。
 */
export function parseImageSeed(value?: string): number | undefined {
    const text = (value || "").trim();
    if (!text) return undefined;
    const parsed = Number(text);
    return Number.isInteger(parsed) ? parsed : undefined;
}

function resolveImageSeedNegative(config: AiConfig) {
    return { seed: parseImageSeed(config.seed), negativePrompt: (config.negativePrompt || "").trim() || undefined };
}

/**
 * 文本生成参数（temperature / top_p / max_tokens / seed）：只取已设置且合法的值，
 * 未设置即不发送、不给默认值填充。temperature 钳制 0–2、topP 钳制 0–1（与面板控件
 * 范围一致），maxTokens 只收正整数，seed 复用图片口径的整数文本解析（config.seed）。
 * 平台渠道与通用渠道在文本参数上不做区别对待：上游对 chat 请求体透传，口径一致。
 */
export function resolveTextGenerationParams(config: AiConfig) {
    const temperature = typeof config.temperature === "number" && Number.isFinite(config.temperature) ? Math.min(2, Math.max(0, config.temperature)) : undefined;
    const topP = typeof config.topP === "number" && Number.isFinite(config.topP) ? Math.min(1, Math.max(0, config.topP)) : undefined;
    const maxTokens = typeof config.maxTokens === "number" && Number.isInteger(config.maxTokens) && config.maxTokens > 0 ? config.maxTokens : undefined;
    return { temperature, topP, maxTokens, seed: parseImageSeed(config.seed) };
}

/** chat-completions 请求体片段：字段名用 OpenAI 口径；reasoningEffort 仅在用户显式设置（非 auto）时补 reasoning_effort。 */
export function buildChatCompletionTextParams(config: AiConfig): Record<string, unknown> {
    const { temperature, topP, maxTokens, seed } = resolveTextGenerationParams(config);
    return {
        ...(temperature !== undefined ? { temperature } : {}),
        ...(topP !== undefined ? { top_p: topP } : {}),
        ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
        ...(seed !== undefined ? { seed } : {}),
        ...(config.reasoningEffort && config.reasoningEffort !== "auto" ? { reasoning_effort: config.reasoningEffort } : {}),
    };
}

/**
 * Responses 请求体片段：maxTokens 映射为 max_output_tokens（Responses 口径）；
 * reasoning:{effort} 由调用点单独组装，不在此处理。
 * seed 不下发：Responses 路径无 seed 落点，平台收到也会静默丢弃——控件侧
 * 已明示无效（text-settings-panel），这里不发假参数。seed 只在
 * chat-completions / Gemini / 模型脚本路径生效。
 */
export function buildResponsesTextParams(config: AiConfig): Record<string, unknown> {
    const { temperature, topP, maxTokens } = resolveTextGenerationParams(config);
    return {
        ...(temperature !== undefined ? { temperature } : {}),
        ...(topP !== undefined ? { top_p: topP } : {}),
        ...(maxTokens !== undefined ? { max_output_tokens: maxTokens } : {}),
    };
}

/** Gemini 文本 generationConfig：maxTokens 映射为 maxOutputTokens；reasoningEffort 不映射（保持不发）。 */
export function buildGeminiTextGenerationConfig(config: AiConfig): Record<string, unknown> {
    const { temperature, topP, maxTokens, seed } = resolveTextGenerationParams(config);
    return {
        ...(temperature !== undefined ? { temperature } : {}),
        ...(topP !== undefined ? { topP } : {}),
        ...(maxTokens !== undefined ? { maxOutputTokens: maxTokens } : {}),
        ...(seed !== undefined ? { seed } : {}),
    };
}

/** 模型脚本路径的文本参数对象：脚本经 params 局部变量取用（params.temperature 等），键名用画布内部口径。 */
export function buildTextPluginParams(config: AiConfig): Record<string, unknown> {
    const { temperature, topP, maxTokens, seed } = resolveTextGenerationParams(config);
    return {
        ...(temperature !== undefined ? { temperature } : {}),
        ...(topP !== undefined ? { topP } : {}),
        ...(maxTokens !== undefined ? { maxTokens } : {}),
        ...(seed !== undefined ? { seed } : {}),
    };
}

function normalizeBackground(background: string | undefined) {
    return background?.trim().toLowerCase() === "transparent" ? "transparent" : undefined;
}

/** Map a bare ratio such as "1:1" to an explicit pixel dimension like "1024x1024". */
function resolveSize(ratio: string): string {
    const parsedRatio = parseImageRatio(ratio);
    const preset = imageSizePresets["1k"][ratio];
    if (preset) return preset;
    const isLandscape = parsedRatio.width >= parsedRatio.height;
    const longRatio = isLandscape ? parsedRatio.width / parsedRatio.height : parsedRatio.height / parsedRatio.width;
    const shortSide = DEFAULT_IMAGE_SHORT_SIDE;
    const longSide = Math.round((shortSide * longRatio) / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
    const width = isLandscape ? longSide : shortSide;
    const height = isLandscape ? shortSide : longSide;
    validateImageSize(width, height);
    return `${width}x${height}`;
}

function parseRatioValue(value: string) {
    const parts = value.split(":");
    if (parts.length !== 2) throw new Error(apiText("invalidImageSizeFormat"));
    const w = Number(parts[0]);
    const h = Number(parts[1]);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) throw new Error(apiText("positiveImageRatio"));
    return { width: w, height: h };
}

function parseImageRatio(value: string) {
    const ratio = parseRatioValue(value);
    if (Math.max(ratio.width, ratio.height) / Math.min(ratio.width, ratio.height) > IMAGE_MAX_RATIO) throw new Error(apiText("imageRatioLimit"));
    return ratio;
}

function parseImageDimensions(value: string) {
    const match = value.match(/^(\d+)x(\d+)$/i);
    if (!match) return null;
    return { width: Number(match[1]), height: Number(match[2]) };
}

function validateImageSize(width: number, height: number) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error(apiText("positiveImageDimensions"));
    if (width % IMAGE_SIZE_STEP !== 0 || height % IMAGE_SIZE_STEP !== 0) throw new Error(apiText("imageDimensionStep"));
    if (Math.max(width, height) > IMAGE_MAX_EDGE) throw new Error(apiText("imageEdgeLimit"));
    if (Math.max(width, height) / Math.min(width, height) > IMAGE_MAX_RATIO) throw new Error(apiText("imageRatioLimit"));
    const pixels = width * height;
    if (pixels < IMAGE_MIN_PIXELS || pixels > IMAGE_MAX_PIXELS) throw new Error(apiText("imagePixelLimit"));
}

function resolveRequestSize(size: string) {
    const value = size.trim();
    if (!value || value.toLowerCase() === "auto") return undefined;
    const dimensions = parseImageDimensions(value);
    if (dimensions) {
        validateImageSize(dimensions.width, dimensions.height);
        return `${dimensions.width}x${dimensions.height}`;
    }
    if (value.includes(":")) return resolveSize(value);
    throw new Error(apiText("invalidImageSizeFormat"));
}

/**
 * 极端比例（1:4/4:1/1:8/8:1）逐模型放行（泳道 E，矩阵见 imageRatioSupport）：
 * 放行时不解析像素 size——平台 aspect 家族靠 configSize 原值整形 aspect_ratio，
 * Gemini 直连靠 imageConfig.aspectRatio；不放行在发送前抛明确错误点名模型与出路，
 * 不静默换比例。非极端尺寸走原 resolveRequestSize 口径不变。
 */
function resolveChannelRequestSize(size: string, requestConfig: { model: string; baseUrl: string; apiFormat: string }): string | undefined {
    const value = size.trim();
    // 平台固定框四模型的合法框（如 step-1x-medium 256x256、ali 512x1024）低于画布通用
    // 像素闸门下限，登记合法即原样放行，不套通用校验误拦；非法框仍走通用路径并由
    // buildPlatformGenerationBody 的固定框预检中文拦截。
    if (isPlatformImageChannel(requestConfig.baseUrl) && platformFixedImageSizes(requestConfig.model)?.includes(value)) return value;
    const dimensions = parseImageDimensions(value);
    const ratioText = dimensions ? `${dimensions.width}:${dimensions.height}` : value;
    if (isExtremeImageRatio(ratioText)) {
        const support = imageRatioSupport({ model: requestConfig.model, baseUrl: requestConfig.baseUrl, apiFormat: requestConfig.apiFormat, ratio: ratioText });
        if (!support.supported) throw new Error(support.message);
        return undefined;
    }
    return resolveRequestSize(size);
}

function resolveGeminiImageConfig(config: AiConfig) {
    const value = config.size.trim();
    const dimensions = parseImageDimensions(value);
    const ratio = dimensions ? `${dimensions.width}:${dimensions.height}` : value;
    const aspectRatio = value && value.toLowerCase() !== "auto" ? closestGeminiAspectRatio(ratio) : undefined;
    const imageSize = resolveGeminiImageSize(dimensions);
    const image = { ...(aspectRatio ? { aspectRatio } : {}), ...(imageSize ? { imageSize } : {}) };
    return Object.keys(image).length ? { imageConfig: image } : {};
}

function closestGeminiAspectRatio(value: string) {
    // Gemini aspectRatio 枚举含 1:4/4:1/1:8/8:1 极端比例，此处不套像素框的长宽比≤3 闸门。
    const ratio = parseRatioValue(value);
    const target = ratio.width / ratio.height;
    return GEMINI_SUPPORTED_RATIOS.reduce((best, item) => {
        const current = parseRatioValue(item);
        const bestRatio = parseRatioValue(best);
        return Math.abs(current.width / current.height - target) < Math.abs(bestRatio.width / bestRatio.height - target) ? item : best;
    });
}

/** Gemini takes the resolution tier and the ratio separately; the tier comes from the size presets. */
function resolveGeminiImageSize(dimensions: { width: number; height: number } | null) {
    if (!dimensions) return undefined;
    const size = `${dimensions.width}x${dimensions.height}`;
    const scale = Object.keys(imageSizePresets).find((key) => Object.values(imageSizePresets[key]).includes(size));
    if (scale) return scale.toUpperCase();
    const edge = Math.max(dimensions.width, dimensions.height);
    if (edge <= 768) return "512";
    if (edge <= 1536) return "1K";
    if (edge <= 3072) return "2K";
    return "4K";
}

function resolveImageSource(item: Record<string, unknown>) {
    if (typeof item.b64_json === "string" && item.b64_json) {
        return `data:image/png;base64,${item.b64_json}`;
    }
    if (typeof item.url === "string" && item.url) {
        return item.url;
    }
    return null;
}

function parseImagePayload(payload: ImageApiResponse) {
    if (typeof payload.code === "number" && payload.code !== 0) {
        throw new Error(scrubPresentedErrorText(payload.msg || apiText("requestFailed")));
    }
    // Support data, images, and results response fields used by different APIs.
    const imageList = payload.data
        || (payload as Record<string, unknown>).images as Array<Record<string, unknown>> | undefined
        || (payload as Record<string, unknown>).results as Array<Record<string, unknown>> | undefined
        || [];
    const images = imageList
        .map(resolveImageSource)
        .filter((value): value is string => Boolean(value))
        .map((dataUrl) => ({ id: nanoid(), dataUrl }));

    if (images.length === 0) {
        // Check whether the response contains data in an unrecognized format.
        const rawKeys = Object.keys(payload).filter((k) => k !== "code" && k !== "msg" && k !== "error");
        throw new Error(rawKeys.length > 0
            ? apiText("unknownImageResponse", { fields: rawKeys.join(", ") })
            : apiText("noImageReturned"));
    }

    return images;
}

/** 组合「整体超时 + 调用方取消」的 AbortSignal；cleanup 必须在请求结束后调用，避免定时器与监听泄漏。 */
function withTimeoutSignal(timeoutMs: number, outer?: AbortSignal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), timeoutMs);
    const onOuterAbort = () => controller.abort(outer?.reason);
    if (outer) {
        if (outer.aborted) controller.abort(outer.reason);
        else outer.addEventListener("abort", onOuterAbort, { once: true });
    }
    return {
        signal: controller.signal,
        cleanup: () => {
            clearTimeout(timer);
            outer?.removeEventListener("abort", onOuterAbort);
        },
    };
}

async function blobToDataUrl(blob: Blob) {
    const buffer = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    const CHUNK = 0x8000;
    for (let offset = 0; offset < buffer.length; offset += CHUNK) {
        binary += String.fromCharCode(...buffer.subarray(offset, offset + CHUNK));
    }
    return `data:${blob.type || "image/png"};base64,${btoa(binary)}`;
}

/**
 * 平台渠道以 response_format=url 返回的是远程链接，必须取回成本地 dataUrl 才能进既有存储链，
 * 不许把远程链接静默留给调用方。取回失败带原文报错：HTTP 错误带状态与响应体，
 * 网络层失败（跨域拦截等）原样抛出 TypeError，由调用方的代理回退判定接住。
 */
async function localizeImageUrl(value: string, outerSignal?: AbortSignal) {
    if (!/^https?:\/\//i.test(value)) return value;
    const { signal, cleanup } = withTimeoutSignal(IMAGE_REQUEST_TIMEOUT_MS, outerSignal);
    try {
        const response = await fetch(value, { signal });
        if (!response.ok) {
            const text = await response.text().catch(() => "");
            throw new Error(scrubPresentedErrorText(text.slice(0, 300) || apiText("httpFailed", { status: response.status })));
        }
        return await blobToDataUrl(await response.blob());
    } catch (error) {
        if (error instanceof DOMException && error.name === "TimeoutError") throw new Error(apiText("imageTimeout"));
        if (error instanceof DOMException && error.name === "AbortError") throw new Error(apiText("requestCanceled"));
        throw error;
    } finally {
        cleanup();
    }
}

async function localizePlatformImages(images: Array<{ id: string; dataUrl: string }>, outerSignal?: AbortSignal) {
    const localized: Array<{ id: string; dataUrl: string }> = [];
    for (const image of images) {
        localized.push({ ...image, dataUrl: await localizeImageUrl(image.dataUrl, outerSignal) });
    }
    return localized;
}

/** 与「选择模型」弹窗同一口径：本地 Agent 在 store 里有 url + token 才算已连接。 */
function resolveConnectedAgent() {
    const agent = useAgentStore.getState();
    const endpoint = agent.url.trim().replace(/\/$/, "");
    const token = agent.token.trim();
    return endpoint && token ? { endpoint, token } : null;
}

type AgentImageProxyResponse = { ok?: boolean; images?: string[]; error?: string };

/**
 * 代理回退请求体的尺寸字段：平台 aspect 家族模型带在这里整形好的 aspect 字段（代理只透传）、
 * 不带像素 size；其余情况沿用已解析的像素 size。只在网络层回退里调用——直连整形若因比例
 * 不受支持抛错，根本走不到回退（那种错误不是网络层失败），所以这里不会二次抛错盖住原错误。
 */
function proxySizeFields(platform: boolean, model: string, configSize: string, requestSize?: string): Record<string, unknown> {
    const aspect = platform ? platformAspectParams(model, configSize) : undefined;
    if (aspect) {
        return { ...(aspect.aspectRatio ? { aspectRatio: aspect.aspectRatio } : {}), ...(aspect.imageSize ? { imageSize: aspect.imageSize } : {}) };
    }
    return requestSize ? { size: requestSize } : {};
}

/**
 * 代理回退请求体的 seed / 负面提示词字段：与直连同一矩阵——平台渠道不带（平台请求面
 * 无此二字段，带了会被参数门拒绝），其余渠道带已解析的值；Agent 侧对平台 host 另有剥离兜底。
 */
function proxySeedNegativeFields(platform: boolean, seed?: number, negativePrompt?: string): Record<string, unknown> {
    if (platform) return {};
    return { ...(seed !== undefined ? { seed } : {}), ...(negativePrompt ? { negativePrompt } : {}) };
}

/**
 * 代理回退请求体的 quality / background / outputFormat 字段：与直连同一矩阵——
 * 平台渠道按声明表放行（platformExtraParamFields，与直连成形 buildPlatformGenerationBody 同一
 * 结果：声明了且值在域内才带、未声明剥离；值越界在直连整形时已抛错、根本走不到回退）。
 * 平台渠道直连恒被跨域拒、真实流量全走代理，只在直连放行等于放行触达不了用户；这三项是平台
 * 已声明参数，与 seed 那种未声明字段的全剥纪律不同。Agent 侧对平台 host 另按同一声明表解析
 * 与组装（双份内嵌表，两侧对账测试兜底）。其余渠道按直连通用路径同口径带：quality /
 * background 已设置才带，outputFormat 恒为直连固定下发的 IMAGE_OUTPUT_FORMAT。
 */
function proxyExtraParamFields(platform: boolean, model: string, quality?: string, background?: string): Record<string, unknown> {
    if (platform) {
        const released = platformExtraParamFields(model, { quality, background, outputFormat: IMAGE_OUTPUT_FORMAT });
        return {
            ...(released.quality ? { quality: released.quality } : {}),
            ...(released.background ? { background: released.background } : {}),
            ...(released.output_format ? { outputFormat: released.output_format } : {}),
        };
    }
    return { ...(quality ? { quality } : {}), ...(background ? { background } : {}), outputFormat: IMAGE_OUTPUT_FORMAT };
}

/**
 * 经本地 Agent 代理生图/编辑（契约见 /agent/images/generate|edit）：Agent 未连接返回 null；
 * 代理失败把服务端原文直抛（AgentApiError 的 message 即服务端 error 原文）。
 */
async function tryAgentImageProxy(path: "/agent/images/generate" | "/agent/images/edit", body: Record<string, unknown>, options?: RequestOptions) {
    const agent = resolveConnectedAgent();
    if (!agent) return null;
    const { signal, cleanup } = withTimeoutSignal(AGENT_IMAGE_PROXY_TIMEOUT_MS, options?.signal);
    try {
        const data = await fetchAgentJson<AgentImageProxyResponse>(agent.endpoint, agent.token, path, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal,
        });
        if (data.ok === false) throw new Error(scrubPresentedErrorText(data.error || apiText("requestFailed")));
        return (data.images || []).map((dataUrl) => ({ id: nanoid(), dataUrl }));
    } catch (error) {
        if (error instanceof AgentApiError) throw new Error(scrubPresentedErrorText(error.message));
        if (error instanceof DOMException && error.name === "TimeoutError") throw new Error(apiText("imageTimeout"));
        if (error instanceof DOMException && error.name === "AbortError") throw new Error(apiText("requestCanceled"));
        throw error;
    } finally {
        cleanup();
    }
}

/**
 * 代理回退的 n 拆分：平台渠道按模型 n 上限拆成多次顺序代理请求合并结果（真实流量全走
 * 代理，整单转发 n 对上限 1 的主力模型必吃平台 400 n_not_within_range）；编辑路径同口径，
 * count>1 不再静默只出 1 张。非平台渠道无登记表、整单 n 透传（与直连同口径）。
 * Agent 未连接（首块即 null）返回 null 交调用方抛直连原错；中途断开抛错显形，
 * 已生成的块不静默冒充整单成功。Idempotency-Key 多块时带序号后缀防误判重复提交。
 */
async function tryAgentImageProxyChunks(path: "/agent/images/generate" | "/agent/images/edit", body: Record<string, unknown>, input: { platform: boolean; model: string; n: number }, options?: RequestOptions) {
    const chunks = input.platform ? platformImageNChunks(input.model, input.n) : [input.n];
    const images: Array<{ id: string; dataUrl: string }> = [];
    for (let run = 0; run < chunks.length; run++) {
        const proxied = await tryAgentImageProxy(
            path,
            {
                ...body,
                n: chunks[run],
                ...(options?.clientOperationId ? { clientOperationId: chunks.length > 1 ? `${options.clientOperationId}:${run}` : options.clientOperationId } : {}),
            },
            options,
        );
        if (!proxied) {
            if (run === 0) return null;
            throw new Error(apiText("requestFailed"));
        }
        images.push(...proxied);
    }
    return images;
}

/** 错误呈现走 services/api/request 的共享实现（三条生成路径一份口径），图像路径只多带一条生图超时文案。 */
function readAxiosError(error: unknown, fallback: string) {
    return readSharedAxiosError(error, fallback, { timeoutMessageKey: "imageTimeout" });
}

function withSystemPrompt(config: AiConfig, prompt: string) {
    const systemPrompt = config.systemPrompt.trim();
    return systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
}

function aiApiUrl(config: AiConfig, path: string) {
    return buildApiUrl(config.baseUrl, path);
}

function aiHeaders(config: AiConfig, contentType?: string) {
    return {
        Authorization: `Bearer ${config.apiKey}`,
        ...(contentType ? { "Content-Type": contentType } : {}),
    };
}

function geminiBaseUrl(config: Pick<AiConfig, "baseUrl">) {
    const normalizedBaseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    return lowerBaseUrl.endsWith("/v1") || lowerBaseUrl.endsWith("/v1beta") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1beta`;
}

function geminiModelName(model: string) {
    return model.trim().replace(/^models\//, "");
}

function geminiApiUrl(config: Pick<AiConfig, "baseUrl" | "model">, action?: "generateContent" | "streamGenerateContent") {
    const baseUrl = geminiBaseUrl(config);
    if (!action) return withLocalProxy(`${baseUrl}/models`);
    return withLocalProxy(`${baseUrl}/models/${encodeURIComponent(geminiModelName(config.model))}:${action}`);
}

function geminiHeaders(config: Pick<AiConfig, "apiKey">) {
    return {
        "x-goog-api-key": config.apiKey,
        "Content-Type": "application/json",
    };
}

function withSystemMessage<T extends ResponseInputMessage>(config: AiConfig, messages: T[]): ResponseInputMessage[] {
    const systemPrompt = config.systemPrompt.trim();
    return systemPrompt ? [{ role: "system" as const, content: systemPrompt }, ...messages] : messages;
}

function toResponseInput(messages: ResponseInputMessage[]): ResponseInputItem[] {
    return messages.flatMap((message): ResponseInputItem[] => {
        if ("type" in message) return [message];
        if (message.role === "tool") return [{ type: "function_call_output", call_id: message.tool_call_id, output: message.content }];
        return [{ role: message.role, content: toResponseContent(message.content || "") }];
    });
}

function toResponseContent(content: ResponseMessageContent): string | ResponseInputContent[] {
    if (!Array.isArray(content)) return String(content || "");
    return content.map((item) => (item.type === "text" ? { type: "input_text" as const, text: item.text } : { type: "input_image" as const, image_url: item.image_url.url }));
}

function toResponseTool(tool: ResponseFunctionTool): ResponseApiToolDefinition {
    return {
        type: "function",
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
        strict: tool.function.strict,
    };
}

function parseToolResponse(payload: ResponseApiPayload): ToolResponseResult {
    const output = payload.output || [];
    const content =
        payload.output_text ||
        output
            .flatMap((item) => (item.type === "message" ? item.content || [] : []))
            .map((item) => item.text || "")
            .join("");
    const toolCalls = output
        .filter((item): item is Extract<ResponseApiOutputItem, { type?: "function_call" }> => item.type === "function_call")
        .map((item) => ({
            id: item.call_id || item.id || "",
            type: "function" as const,
            function: { name: item.name || "", arguments: item.arguments || "{}" },
        }))
        .filter((item) => item.id && item.function.name);
    return { content, toolCalls };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function responseErrorMessage(value: unknown) {
    if (!isRecord(value)) return "";
    const error = isRecord(value.error) ? value.error : undefined;
    const response = isRecord(value.response) ? value.response : undefined;
    const responseError = response && isRecord(response.error) ? response.error : undefined;
    return scrubPresentedErrorText(stringValue(value.msg) || stringValue(error?.message) || stringValue(responseError?.message));
}

function stringValue(value: unknown) {
    return typeof value === "string" ? value : "";
}

function validateResponsePayload(payload: ResponseApiPayload) {
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(scrubPresentedErrorText(payload.msg || apiText("requestFailed")));
    if (payload.error?.message) throw new Error(scrubPresentedErrorText(payload.error.message));
}

function validateGeminiPayload(payload: GeminiPayload) {
    if (payload.error?.message) throw new Error(scrubPresentedErrorText(payload.error.message));
    if (payload.promptFeedback?.blockReason) throw new Error(scrubPresentedErrorText(apiText("geminiRejected", { reason: payload.promptFeedback.blockReason })));
}

async function readFetchError(response: Response, fallback: string) {
    const text = await response.text();
    if (!text) return readStatusError(response.status, fallback);
    try {
        return responseErrorMessage(JSON.parse(text)) || readStatusError(response.status, fallback);
    } catch {
        return scrubPresentedErrorText(text.slice(0, 300) || readStatusError(response.status, fallback));
    }
}

function consumeResponseStreamBlock(block: string, state: ResponseStreamState, onDelta?: (text: string) => void) {
    const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n")
        .trim();
    if (!data || data === "[DONE]") return;
    const event = JSON.parse(data) as Record<string, unknown>;
    const type = stringValue(event.type);
    const errorMessage = responseErrorMessage(event);
    if (errorMessage) state.error = errorMessage;
    if (type === "response.output_text.delta" && typeof event.delta === "string") {
        state.text += event.delta;
        onDelta?.(state.text);
    }
    if (type === "response.output_text.done" && !state.text && typeof event.text === "string") {
        state.text = event.text;
        onDelta?.(state.text);
    }
    if (type === "response.completed" && isRecord(event.response)) {
        state.payload = event.response as ResponseApiPayload;
    } else if (Array.isArray(event.output)) {
        state.payload = event as ResponseApiPayload;
    }
}

function consumeResponseStreamText(state: ResponseStreamState, text: string, onDelta?: (text: string) => void, flush = false) {
    state.buffer += text;
    for (;;) {
        const match = state.buffer.match(/\r?\n\r?\n/);
        if (!match) break;
        const index = match.index ?? 0;
        consumeResponseStreamBlock(state.buffer.slice(0, index), state, onDelta);
        state.buffer = state.buffer.slice(index + match[0].length);
    }
    if (flush && state.buffer.trim()) {
        consumeResponseStreamBlock(state.buffer, state, onDelta);
        state.buffer = "";
    }
}

async function requestStreamingResponse(config: AiConfig, body: Record<string, unknown>, onDelta?: (text: string) => void, options?: RequestOptions): Promise<ToolResponseResult> {
    const response = await fetch(aiApiUrl(config, "/responses"), {
        method: "POST",
        headers: { ...aiHeaders(config, "application/json"), Accept: "text/event-stream" },
        body: JSON.stringify({ ...body, stream: true }),
        signal: options?.signal,
    });
    if (!response.ok) throw new Error(await readFetchError(response, apiText("requestFailed")));
    if (!response.body) {
        const payload = (await response.json()) as ResponseApiPayload;
        validateResponsePayload(payload);
        return parseToolResponse(payload);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const state: ResponseStreamState = { buffer: "", text: "" };
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        consumeResponseStreamText(state, decoder.decode(value, { stream: true }), onDelta);
        if (state.error) throw new Error(state.error);
    }
    consumeResponseStreamText(state, decoder.decode(), onDelta, true);
    if (state.error) throw new Error(state.error);
    if (!state.payload) return { content: state.text, toolCalls: [] };
    validateResponsePayload(state.payload);
    const result = parseToolResponse(state.payload);
    return { ...result, content: state.text || result.content };
}

function toGeminiBody(config: AiConfig, messages: ResponseInputMessage[], extra?: Record<string, unknown>) {
    const systemText = [
        config.systemPrompt.trim(),
        ...messages.flatMap((message) => (!("type" in message) && message.role === "system" ? [geminiTextContent(message.content)] : [])),
    ]
        .filter(Boolean)
        .join("\n\n");
    const contents = toGeminiContents(messages.filter((message) => ("type" in message ? true : message.role !== "system")));
    return {
        contents,
        ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
        ...extra,
    };
}

function toGeminiContents(messages: ResponseInputMessage[]): GeminiContent[] {
    const callNameById = new Map<string, string>();
    return messages.flatMap((message): GeminiContent[] => {
        if ("type" in message) {
            callNameById.set(message.call_id, message.name);
            return [{ role: "model", parts: [{ functionCall: { id: message.call_id, name: message.name, args: jsonObject(message.arguments) }, ...(message.thoughtSignature ? { thoughtSignature: message.thoughtSignature } : {}) }] }];
        }
        if (message.role === "tool") {
            const name = callNameById.get(message.tool_call_id) || "tool_result";
            return [{ role: "user", parts: [{ functionResponse: { id: message.tool_call_id, name, response: { result: jsonValue(message.content) } } }] }];
        }
        return [{ role: message.role === "assistant" ? "model" : "user", parts: toGeminiParts(message.content) }];
    });
}

function toGeminiParts(content: ResponseMessageContent): GeminiPart[] {
    if (!Array.isArray(content)) return [{ text: String(content || "") }];
    return content.map((item) => (item.type === "text" ? { text: item.text } : toGeminiImagePart(item.image_url.url)));
}

function toGeminiImagePart(url: string): GeminiPart {
    const match = url.match(/^data:([^;,]+);base64,(.+)$/);
    if (match) return { inlineData: { mimeType: match[1], data: match[2] } };
    return { fileData: { fileUri: url, mimeType: "image/png" } };
}

function geminiTextContent(content: ResponseMessageContent) {
    if (!Array.isArray(content)) return String(content || "");
    return content.map((item) => (item.type === "text" ? item.text : item.image_url.url)).join("\n");
}

function jsonObject(value: string): Record<string, unknown> {
    const parsed = jsonValue(value);
    return isRecord(parsed) ? parsed : {};
}

function jsonValue(value: string): unknown {
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

function toGeminiToolOptions(tools: ResponseFunctionTool[], toolChoice: ToolChoice) {
    if (!tools.length) return {};
    const functionDeclarations = tools.map((tool) => ({
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
    }));
    const functionCallingConfig =
        typeof toolChoice === "object"
            ? { mode: "ANY", allowedFunctionNames: [toolChoice.name] }
            : { mode: toolChoice === "required" ? "ANY" : "AUTO" };
    return {
        tools: [{ functionDeclarations }],
        toolConfig: { functionCallingConfig },
    };
}

async function requestGeminiStreamingResponse(config: AiConfig, body: Record<string, unknown>, onDelta?: (text: string) => void, options?: RequestOptions): Promise<ToolResponseResult> {
    const response = await fetch(`${geminiApiUrl(config, "streamGenerateContent")}?alt=sse`, {
        method: "POST",
        headers: geminiHeaders(config),
        body: JSON.stringify(body),
        signal: options?.signal,
    });
    if (!response.ok) throw new Error(await readFetchError(response, apiText("requestFailed")));
    if (!response.body) {
        const payload = (await response.json()) as GeminiPayload;
        return parseGeminiToolResponse(payload);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const state: GeminiStreamState = { buffer: "", text: "", toolCalls: [] };
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        consumeGeminiStreamText(state, decoder.decode(value, { stream: true }), onDelta);
        if (state.error) throw new Error(state.error);
    }
    consumeGeminiStreamText(state, decoder.decode(), onDelta, true);
    if (state.error) throw new Error(state.error);
    return { content: state.text, toolCalls: state.toolCalls };
}

function consumeGeminiStreamText(state: GeminiStreamState, text: string, onDelta?: (text: string) => void, flush = false) {
    state.buffer += text;
    for (;;) {
        const match = state.buffer.match(/\r?\n\r?\n/);
        if (!match) break;
        const index = match.index ?? 0;
        consumeGeminiStreamBlock(state.buffer.slice(0, index), state, onDelta);
        state.buffer = state.buffer.slice(index + match[0].length);
    }
    if (flush && state.buffer.trim()) {
        consumeGeminiStreamBlock(state.buffer, state, onDelta);
        state.buffer = "";
    }
}

function consumeGeminiStreamBlock(block: string, state: GeminiStreamState, onDelta?: (text: string) => void) {
    const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n")
        .trim();
    if (!data || data === "[DONE]") return;
    const result = parseGeminiToolResponse(JSON.parse(data) as GeminiPayload);
    if (result.content) {
        state.text += result.content;
        onDelta?.(state.text);
    }
    state.toolCalls.push(...result.toolCalls);
}

function parseGeminiToolResponse(payload: GeminiPayload): ToolResponseResult {
    validateGeminiPayload(payload);
    const parts = payload.candidates?.flatMap((candidate) => candidate.content?.parts || []) || [];
    const content = parts.map((part) => part.text || "").join("");
    const toolCalls = parts
        .map((part) => part.functionCall)
        .filter((call): call is NonNullable<GeminiPart["functionCall"]> => Boolean(call?.name))
        .map((call) => {
            const part = parts.find((item) => item.functionCall === call);
            const thoughtSignature = part?.thoughtSignature || part?.thought_signature;
            return {
                id: call.id || nanoid(),
                type: "function" as const,
                function: { name: call.name || "", arguments: JSON.stringify(call.args || {}) },
                ...(thoughtSignature ? { thoughtSignature } : {}),
            };
        });
    return { content, toolCalls };
}

async function requestGeminiImages(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const requests = Array.from({ length: count }, () => requestGeminiImagesOnce(config, prompt, references, options));
    return (await Promise.all(requests)).flat();
}

async function requestGeminiImagesOnce(config: AiConfig, prompt: string, references: ReferenceImage[], options?: RequestOptions) {
    const parts: GeminiPart[] = [{ text: prompt }];
    for (const image of references) {
        parts.push(toGeminiImagePart(await imageToDataUrl(image)));
    }
    const { seed } = resolveImageSeedNegative(config);
    const response = await axios.post<GeminiPayload>(
        geminiApiUrl(config, "generateContent"),
        {
            ...toGeminiBody(config, [{ role: "user", content: prompt }], { generationConfig: { responseModalities: ["TEXT", "IMAGE"], ...resolveGeminiImageConfig(config), ...(seed !== undefined ? { seed } : {}) } }),
            contents: [{ role: "user", parts }],
        },
        { headers: geminiHeaders(config), signal: options?.signal, timeout: IMAGE_REQUEST_TIMEOUT_MS },
    );
    return parseGeminiImagePayload(response.data);
}

function parseGeminiImagePayload(payload: GeminiPayload) {
    validateGeminiPayload(payload);
    const images =
        payload.candidates
            ?.flatMap((candidate) => candidate.content?.parts || [])
            .map((part) => {
                const inlineData = part.inlineData || (part.inline_data ? { mimeType: part.inline_data.mimeType || part.inline_data.mime_type, data: part.inline_data.data } : undefined);
                if (inlineData?.data) return `data:${inlineData.mimeType || "image/png"};base64,${inlineData.data}`;
                return part.fileData?.fileUri || null;
            })
            .filter((value): value is string => Boolean(value))
            .map((dataUrl) => ({ id: nanoid(), dataUrl })) || [];
    if (!images.length) throw new Error(apiText("geminiNoImage"));
    return images;
}

export async function requestGeneration(config: AiConfig, prompt: string, options?: RequestOptions) {
    const requestConfig = resolveModelRequestConfig(config, config.model || config.imageModel);
    const n = Math.max(1, Math.min(15, Math.floor(Math.abs(Number(config.count)) || 1)));
    const script = resolveModelScript(config, config.model || config.imageModel);
    if (script) {
        const quality = normalizeQuality(config.quality);
        const requestSize = isExtremeImageRatio(config.size.trim()) ? config.size.trim() : resolveRequestSize(config.size);
        const background = normalizeBackground(config.background);
        const { seed, negativePrompt } = resolveImageSeedNegative(config);
        try {
            const result = await runModelPlugin({
                capability: "image",
                script,
                config: requestConfig,
                prompt: withSystemPrompt(requestConfig, prompt),
                images: [],
                params: { size: requestSize, resolution: inferMediaScale(config.size), quality, count: n, ...(background ? { background } : {}), ...(seed !== undefined ? { seed } : {}), ...(negativePrompt ? { negativePrompt } : {}) },
                signal: options?.signal,
            });
            return normalizePluginImages(result).map((dataUrl) => ({ id: nanoid(), dataUrl }));
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }
    if (requestConfig.apiFormat === "gemini") {
        try {
            return await requestGeminiImages(requestConfig, prompt, [], n, options);
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }
    const quality = normalizeQuality(config.quality);
    const requestSize = resolveChannelRequestSize(config.size, requestConfig);
    const background = normalizeBackground(config.background);
    const { seed, negativePrompt } = resolveImageSeedNegative(config);
    const platform = isPlatformImageChannel(requestConfig.baseUrl);
    try {
        if (platform) {
            // 平台渠道：参数整形（只发已登记参数）+ 按模型 n 上限拆成多次顺序请求合并结果，
            // 拆分不改变总张数；拆分时 Idempotency-Key 带序号后缀，避免平台把后续块误判为重复提交。
            const images: Array<{ id: string; dataUrl: string }> = [];
            const chunks = platformImageNChunks(requestConfig.model, n);
            for (let run = 0; run < chunks.length; run++) {
                const response = await axios.post<ImageApiResponse>(
                    aiApiUrl(requestConfig, "/images/generations"),
                    buildPlatformGenerationBody({ model: requestConfig.model, prompt: withSystemPrompt(requestConfig, prompt), size: requestSize, configSize: config.size, quality, background, outputFormat: IMAGE_OUTPUT_FORMAT, n: chunks[run] }),
                    {
                        headers: { ...aiHeaders(requestConfig, "application/json"), ...(options?.clientOperationId ? { "Idempotency-Key": chunks.length > 1 ? `${options.clientOperationId}:${run}` : options.clientOperationId } : {}) },
                        signal: options?.signal,
                        timeout: IMAGE_REQUEST_TIMEOUT_MS,
                    },
                );
                images.push(...(await localizePlatformImages(parseImagePayload(response.data), options?.signal)));
            }
            return images;
        }
        const response = await axios.post<ImageApiResponse>(
            aiApiUrl(requestConfig, "/images/generations"),
            {
                model: requestConfig.model,
                prompt: withSystemPrompt(requestConfig, prompt),
                n,
                ...(quality ? { quality } : {}),
                ...(requestSize ? { size: requestSize } : {}),
                ...(background ? { background } : {}),
                ...(seed !== undefined ? { seed } : {}),
                ...(negativePrompt ? { negative_prompt: negativePrompt } : {}),
                // gpt-image models reject response_format; they always return b64.
                ...(/gpt-image/.test(requestConfig.model) ? {} : { response_format: "b64_json" }),
                output_format: IMAGE_OUTPUT_FORMAT,
            },
            {
                headers: { ...aiHeaders(requestConfig, "application/json"), ...(options?.clientOperationId ? { "Idempotency-Key": options.clientOperationId } : {}) },
                signal: options?.signal,
                timeout: IMAGE_REQUEST_TIMEOUT_MS,
            },
        );
        const images = await parseImagePayload(response.data);
        return images;
    } catch (error) {
        // 直连死在网络层（跨域预检被拒、断网等）且本地 Agent 已连接时，回退 Agent 代理整单重发一次，
        // 代理带同一个 clientOperationId；超时不回退——请求可能已送达并计费。
        if (isNetworkLayerFailure(error)) {
            const proxied = await tryAgentImageProxyChunks(
                "/agent/images/generate",
                {
                    baseUrl: requestConfig.baseUrl,
                    apiKey: requestConfig.apiKey,
                    model: requestConfig.model,
                    prompt: withSystemPrompt(requestConfig, prompt),
                    ...proxySizeFields(platform, requestConfig.model, config.size, requestSize),
                    ...proxySeedNegativeFields(platform, seed, negativePrompt),
                    ...proxyExtraParamFields(platform, requestConfig.model, quality, background),
                    responseFormat: "url",
                },
                { platform, model: requestConfig.model, n },
                options,
            );
            if (proxied) return proxied;
        }
        throw new Error(readAxiosError(error, apiText("requestFailed")));
    }
}

export async function requestEdit(config: AiConfig, prompt: string, references: ReferenceImage[], options?: RequestOptions) {
    const requestConfig = resolveModelRequestConfig(config, config.model || config.imageModel);
    const n = Math.max(1, Math.min(15, Math.floor(Math.abs(Number(config.count)) || 1)));
    const requestPrompt = buildImageReferencePromptText(prompt, references);
    const script = resolveModelScript(config, config.model || config.imageModel);
    if (script) {
        const quality = normalizeQuality(config.quality);
        const requestSize = isExtremeImageRatio(config.size.trim()) ? config.size.trim() : resolveRequestSize(config.size);
        const background = normalizeBackground(config.background);
        const { seed, negativePrompt } = resolveImageSeedNegative(config);
        const refs = await Promise.all(references.map((image) => imageToDataUrl(image)));
        try {
            const result = await runModelPlugin({
                capability: "image",
                script,
                config: requestConfig,
                prompt: withSystemPrompt(requestConfig, requestPrompt),
                images: refs,
                params: { size: requestSize, resolution: inferMediaScale(config.size), quality, count: n, ...(background ? { background } : {}), ...(seed !== undefined ? { seed } : {}), ...(negativePrompt ? { negativePrompt } : {}) },
                signal: options?.signal,
            });
            return normalizePluginImages(result).map((dataUrl) => ({ id: nanoid(), dataUrl }));
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }
    if (requestConfig.apiFormat === "gemini") {
        try {
            return await requestGeminiImages(requestConfig, requestPrompt, references, n, options);
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }

    const quality = normalizeQuality(config.quality);
    const requestSize = resolveChannelRequestSize(config.size, requestConfig);
    const background = normalizeBackground(config.background);
    const { seed, negativePrompt } = resolveImageSeedNegative(config);
    const referenceDataUrls = await Promise.all(references.map((image) => imageToDataUrl(image)));
    const platform = isPlatformImageChannel(requestConfig.baseUrl);

    try {
        if (platform) {
            // 平台渠道：/images/edits 除 gpt-image-2.6 两模型外无条件 501，带参考图改走 generations + image 字段（JSON），
            // 与生图同口径整形 + n 拆分（见 requestGeneration 的说明）。参考图照原样放进 image 数组，不在此丢弃或转换。
            const images: Array<{ id: string; dataUrl: string }> = [];
            const chunks = platformImageNChunks(requestConfig.model, n);
            for (let run = 0; run < chunks.length; run++) {
                const body = buildPlatformGenerationBody({ model: requestConfig.model, prompt: withSystemPrompt(requestConfig, requestPrompt), size: requestSize, configSize: config.size, images: referenceDataUrls, quality, background, outputFormat: IMAGE_OUTPUT_FORMAT, n: chunks[run] });
                const response = await axios.post<ImageApiResponse>(aiApiUrl(requestConfig, "/images/generations"), body, {
                    headers: { ...aiHeaders(requestConfig, "application/json"), ...(options?.clientOperationId ? { "Idempotency-Key": chunks.length > 1 ? `${options.clientOperationId}:${run}` : options.clientOperationId } : {}) },
                    signal: options?.signal,
                    timeout: IMAGE_REQUEST_TIMEOUT_MS,
                });
                images.push(...(await localizePlatformImages(parseImagePayload(response.data), options?.signal)));
            }
            return images;
        }
        const files = await Promise.all(references.map(async (image, index) => dataUrlToFile({ ...image, dataUrl: referenceDataUrls[index] })));
        const imageField = files.length > 1 ? "image[]" : "image";
        const formData = new FormData();
        formData.set("model", requestConfig.model);
        formData.set("prompt", withSystemPrompt(requestConfig, requestPrompt));
        formData.set("n", String(n));
        // gpt-image models reject response_format; they always return b64.
        if (!/gpt-image/.test(requestConfig.model)) {
            formData.set("response_format", "b64_json");
        }
        formData.set("output_format", IMAGE_OUTPUT_FORMAT);
        if (quality) {
            formData.set("quality", quality);
        }
        if (requestSize) {
            formData.set("size", requestSize);
        }
        if (background) {
            formData.set("background", background);
        }
        if (seed !== undefined) {
            formData.set("seed", String(seed));
        }
        if (negativePrompt) {
            formData.set("negative_prompt", negativePrompt);
        }
        files.forEach((file) => formData.append(imageField, file));

        const response = await axios.post<ImageApiResponse>(aiApiUrl(requestConfig, "/images/edits"), formData, { headers: { ...aiHeaders(requestConfig), ...(options?.clientOperationId ? { "Idempotency-Key": options.clientOperationId } : {}) }, signal: options?.signal, timeout: IMAGE_REQUEST_TIMEOUT_MS });
        const images = await parseImagePayload(response.data);
        return images;
    } catch (error) {
        // 与生图同一回退口径：网络层失败 + Agent 已连接 → 代理整单重发一次（同 clientOperationId），超时不回退。
        if (isNetworkLayerFailure(error)) {
            const proxied = await tryAgentImageProxyChunks(
                "/agent/images/edit",
                {
                    baseUrl: requestConfig.baseUrl,
                    apiKey: requestConfig.apiKey,
                    model: requestConfig.model,
                    prompt: withSystemPrompt(requestConfig, requestPrompt),
                    ...proxySizeFields(platform, requestConfig.model, config.size, requestSize),
                    ...proxySeedNegativeFields(platform, seed, negativePrompt),
                    ...proxyExtraParamFields(platform, requestConfig.model, quality, background),
                    images: referenceDataUrls,
                },
                { platform, model: requestConfig.model, n },
                options,
            );
            if (proxied) return proxied;
        }
        throw new Error(readAxiosError(error, apiText("requestFailed")));
    }
}

export type { LayerDecompositionLayer };

/**
 * 图层分离（泳道 E）：平台 seedream-v5-flash/pro layer-decomposition 两模型，
 * 契约见 image-platform-compat.ts。直连保留 z_index/name/bounding_box 元数据；
 * 网络层失败回退 Agent 代理 edit 路径（模型 id 即模式编码，size 档位经 size 字段透传），
 * 代理只回图片数组、图层元数据丢失，顺序即返回顺序，宿主须明示。
 * 非平台渠道/非图层模型在发送前拦截说明，不冒充可用。真调用验收未做（付费挂账）。
 */
export async function requestLayerDecomposition(
    config: AiConfig,
    sourceDataUrl: string,
    options?: RequestOptions & { model?: string; prompt?: string; sizeTier?: LayerDecompositionSizeTier },
): Promise<LayerDecompositionLayer[]> {
    const model = options?.model || config.model || config.imageModel;
    let requestConfig = { ...resolveModelRequestConfig(config, model), model };
    // 图层模型未必已加入渠道模型列表：解析落到非平台渠道时，改找已配置的平台渠道承接。
    if (!isPlatformImageChannel(requestConfig.baseUrl)) {
        const platformChannel = config.channels.find((channel) => isPlatformImageChannel(channel.baseUrl));
        if (platformChannel) requestConfig = { ...requestConfig, baseUrl: platformChannel.baseUrl, apiKey: platformChannel.apiKey, apiFormat: platformChannel.apiFormat };
    }
    if (!isLayerDecompositionModel(model)) {
        throw new Error(`图层分离只支持 seedream-v5-flash/layer-decomposition / seedream-v5-pro/layer-decomposition，当前模型 ${model} 不在契约内，请先切到图层分离模型`);
    }
    if (!isPlatformImageChannel(requestConfig.baseUrl)) {
        throw new Error(`图层分离模型 ${model} 只在平台渠道（ai.xhcyai.org）登记，当前渠道不是平台渠道，请切换渠道后再分离`);
    }
    const body = buildLayerDecompositionBody({ model, image: sourceDataUrl, prompt: options?.prompt, sizeTier: options?.sizeTier });
    try {
        const response = await axios.post(aiApiUrl(requestConfig, "/images/generations"), body, {
            headers: { ...aiHeaders(requestConfig, "application/json"), ...(options?.clientOperationId ? { "Idempotency-Key": options.clientOperationId } : {}) },
            signal: options?.signal,
            timeout: IMAGE_REQUEST_TIMEOUT_MS,
        });
        return parseLayerDecompositionPayload(response.data);
    } catch (error) {
        if (isNetworkLayerFailure(error)) {
            const proxied = await tryAgentImageProxy(
                "/agent/images/edit",
                {
                    baseUrl: requestConfig.baseUrl,
                    apiKey: requestConfig.apiKey,
                    model,
                    prompt: body.prompt,
                    ...("size" in body && body.size ? { size: body.size } : {}),
                    images: [sourceDataUrl],
                    responseFormat: "url",
                    ...(options?.clientOperationId ? { clientOperationId: options.clientOperationId } : {}),
                },
                options,
            );
            if (proxied) {
                return parseLayerDecompositionPayload({ data: proxied.map((image, index) => ({ url: image.dataUrl, z_index: index })) });
            }
        }
        throw new Error(readAxiosError(error, apiText("requestFailed")));
    }
}

async function requestChatCompletions(
    config: AiConfig,
    messages: unknown[],
    onDelta?: (text: string) => void,
    options?: RequestOptions,
): Promise<{ content: string }> {
    const normalizedMessages = (messages as Array<{ role?: string; content?: unknown }>)
        .map((message) => ({
            role: message?.role || "user",
            content: typeof message?.content === "string" ? message.content : message?.content ?? "",
        }))
        .filter((message) => message.content !== "");
    const response = await fetch(aiApiUrl(config, "/chat/completions"), {
        method: "POST",
        headers: { ...aiHeaders(config, "application/json"), Accept: "text/event-stream" },
        body: JSON.stringify({
            model: config.model,
            messages: normalizedMessages,
            stream: true,
            ...buildChatCompletionTextParams(config),
        }),
        signal: options?.signal,
    });
    if (!response.ok) throw new Error(await readFetchError(response, apiText("requestFailed")));
    const contentType = response.headers.get("content-type") || "";
    if (!response.body || contentType.includes("application/json")) {
        const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const content = payload.choices?.[0]?.message?.content || "";
        if (content) onDelta?.(content);
        return { content };
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (;;) {
            const match = buffer.match(/\r?\n\r?\n/);
            if (!match) break;
            const index = match.index ?? 0;
            const block = buffer.slice(0, index);
            buffer = buffer.slice(index + match[0].length);
            const data = block
                .split(/\r?\n/)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).trim())
                .join("")
                .trim();
            if (!data || data === "[DONE]") continue;
            try {
                const event = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }> };
                const delta = event.choices?.[0]?.delta?.content;
                if (typeof delta === "string" && delta) {
                    text += delta;
                    onDelta?.(text);
                }
            } catch {
                // 忽略无法解析的片段（心跳、注释等）
            }
        }
    }
    return { content: text };
}

function channelHost(baseUrl: string) {
    try {
        return new URL(baseUrl.trim()).host;
    } catch {
        return baseUrl.trim();
    }
}

/**
 * 文本直连网络层失败（跨域预检被拒等 fetch TypeError）时的 Agent 代理回退，与生图/音频同一口径：
 * 经本地 Agent 代发一次 chat completions（非流式）。Agent 未连接（或连不上）不假装成功——抛带
 * 模型名、渠道 host 与 networkUnreachable 原文的增强错误，明示启动本地 Agent 或开启本地代理；
 * 上游 HTTP 错误透出原文/状态文案；成功把全文经 onDelta 回填一次，空内容走 noContent 口径。
 */
async function requestChatCompletionsViaAgentProxy(requestConfig: AiConfig, messages: AiTextMessage[], onDelta: (text: string) => void, options?: RequestOptions) {
    let proxied: { status: number; data: unknown } | null;
    try {
        proxied = await tryAgentChatCompletions(
            {
                baseUrl: requestConfig.baseUrl,
                apiKey: requestConfig.apiKey,
                body: {
                    model: requestConfig.model,
                    messages: withSystemMessage(requestConfig, messages),
                    ...buildChatCompletionTextParams(requestConfig),
                    stream: false,
                },
            },
            options,
        );
    } catch (error) {
        // Agent 已配置但连不上（fetch TypeError）与未连接同 remedy：走下面的增强错误，不漏英文原文。
        if (!(error instanceof TypeError)) throw new Error(readAxiosError(error, apiText("requestFailed")));
        proxied = null;
    }
    if (!proxied) {
        throw new Error(scrubPresentedErrorText(apiText("textNetworkHint", { model: requestConfig.model, host: channelHost(requestConfig.baseUrl), error: apiText("networkUnreachable") }), [requestConfig.apiKey]));
    }
    if (proxied.status >= 400) {
        throw new Error(scrubPresentedErrorText(readApiErrorMessage(proxied.data) || readStatusError(proxied.status, apiText("requestFailed")), [requestConfig.apiKey]));
    }
    const payload = proxied.data as { choices?: Array<{ message?: { content?: unknown } }> } | null;
    const rawContent = payload?.choices?.[0]?.message?.content;
    const content = typeof rawContent === "string" ? rawContent : Array.isArray(rawContent) ? rawContent.map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text ?? "") : "")).join("") : "";
    const answer = content || apiText("noContent");
    onDelta(answer);
    return answer;
}

export async function requestImageQuestion(config: AiConfig, messages: AiTextMessage[], onDelta: (text: string) => void, options?: RequestOptions) {
    const requestConfig = resolveModelRequestConfig(config, config.model || config.textModel);
    const script = resolveModelScript(config, config.model || config.textModel);
    if (script) {
        try {
            const answer = await runModelPlugin<string>({
                capability: "text",
                script,
                config: requestConfig,
                messages: withSystemMessage(requestConfig, messages),
                params: buildTextPluginParams(requestConfig),
                signal: options?.signal,
                onDelta,
            });
            const text = String(answer ?? "").trim() || apiText("noContent");
            if (text === apiText("noContent")) onDelta(text);
            return text;
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }
    try {
        if (requestConfig.apiFormat === "openai-compat") {
            const answer = (await requestChatCompletions(requestConfig, withSystemMessage(requestConfig, messages), onDelta, options)).content || apiText("noContent");
            if (answer === apiText("noContent")) onDelta(answer);
            return answer;
        }
        if (requestConfig.apiFormat === "gemini") {
            const generationConfig = buildGeminiTextGenerationConfig(requestConfig);
            const answer = (await requestGeminiStreamingResponse(requestConfig, toGeminiBody(requestConfig, messages, Object.keys(generationConfig).length ? { generationConfig } : undefined), onDelta, options)).content || apiText("noContent");
            if (answer === apiText("noContent")) onDelta(answer);
            return answer;
        }
        const answer = (await requestStreamingResponse(requestConfig, {
            model: requestConfig.model,
            input: toResponseInput(withSystemMessage(requestConfig, messages)),
            ...buildResponsesTextParams(requestConfig),
            ...(requestConfig.reasoningEffort === "auto" ? {} : { reasoning: { effort: requestConfig.reasoningEffort } }),
        }, onDelta, options)).content || apiText("noContent");
        if (answer === apiText("noContent")) onDelta(answer);
        return answer;
    } catch (error) {
        // 只回退网络层失败（fetch TypeError 等，isNetworkLayerFailure 口径）：HTTP 4xx/5xx 是上游
        // 真实错误，回退会重复计费并掩盖问题；取消不回退；gemini 协议不同不回退，原样抛。
        if ((requestConfig.apiFormat === "openai" || requestConfig.apiFormat === "openai-compat") && !options?.signal?.aborted && isNetworkLayerFailure(error)) {
            return requestChatCompletionsViaAgentProxy(requestConfig, messages, onDelta, options);
        }
        throw new Error(readAxiosError(error, apiText("requestFailed")));
    }
}

export async function fetchImageModels(config: Pick<AiConfig, "baseUrl" | "apiKey" | "apiFormat">) {
    try {
        if (config.apiFormat === "gemini") {
            const response = await axios.get<GeminiPayload>(geminiApiUrl({ ...defaultGeminiConfig, ...config }), { headers: geminiHeaders({ ...defaultGeminiConfig, ...config }) });
            validateGeminiPayload(response.data);
            return (response.data.models || [])
                .map((model) => model.name?.replace(/^models\//, ""))
                .filter((id): id is string => Boolean(id))
                .sort((a, b) => a.localeCompare(b));
        }
        const response = await axios.get<{ data?: Array<{ id?: string }>; error?: { message?: string } }>(buildApiUrl(config.baseUrl, "/models"), {
            headers: {
                Authorization: `Bearer ${config.apiKey}`,
            },
        });
        return (response.data.data || [])
            .map((model) => model.id)
            .filter((id): id is string => Boolean(id))
            .sort((a, b) => a.localeCompare(b));
    } catch (error) {
        throw new Error(scrubPresentedErrorText(readAxiosError(error, apiText("modelReadFailed")), [config.apiKey]));
    }
}

export async function fetchChannelModels(channel: ModelChannel) {
    return fetchImageModels({ baseUrl: channel.baseUrl, apiKey: channel.apiKey, apiFormat: channel.apiFormat });
}

const defaultGeminiConfig: Pick<AiConfig, "baseUrl" | "apiKey" | "apiFormat" | "model" | "systemPrompt"> = {
    baseUrl: "https://generativelanguage.googleapis.com",
    apiKey: "",
    apiFormat: "gemini",
    model: "",
    systemPrompt: "",
};
