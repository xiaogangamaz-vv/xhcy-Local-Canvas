import { normalizeChatBaseUrl } from "./native.js";
import { errorMessage } from "../utils/value.js";

/**
 * 生图代理：浏览器直连模型服务会被跨域预检/Cloudflare 挡住（与 /agent/models/list 代拉同一问题），
 * 本地 Agent 不受跨域限制，用渠道自己的 Key 在 Node 侧代发一次生图/编辑请求，并把结果统一转成 dataUrl 返回。
 *
 * 边界值（明示）：
 * - IMAGE_PROXY_TIMEOUT_MS = 300_000（300 秒）：上游生图常态耗时 1–2 分钟，生成/编辑请求与结果图下载共用此时限，超时即报错，不无限等。
 * - UPSTREAM_ERROR_BODY_LIMIT = 2_000（字符）：上游非 2xx 时响应体原文透传给前端的截断上限，避免把整页 HTML 拦截页塞进错误文案。
 * - 上游一律要求 response_format="url"（平台对在售生图模型只收 url，b64_json 会被参数门 400）；返回若仍给 b64_json 也照常接收。
 * - 尺寸字段：web 回退请求体若带 aspectRatio/imageSize（平台 nano-banana 家族已在 web 侧整形），
 *   代理只透传为 aspect_ratio/image_size 并省略像素 size；代理自己不做比例/档位推导。
 * - seed / negativePrompt：与 web 直连同一渠道矩阵——其余渠道按 seed / negative_prompt
 *   （multipart 同名）转发上游；平台渠道请求面没有这两个字段，解析时即剥离、组装时再判
 *   一次（双保险），发了会被平台参数门 400 param_not_supported。seed 非整数在解析时
 *   明确报错（ImageProxyValidationError），不静默丢弃。
 * - quality / background / outputFormat：非平台渠道按 web 直连通用路径同口径转发（JSON 体
 *   quality / background / output_format，multipart 同名）；平台渠道改按 ImageExtraParams 声明
 *   表放行（内嵌表与 web 侧声明表逐项一致、双份必对账，见 PLATFORM_EXTRA_PARAM_DECLARATIONS）：
 *   声明了且值在值域内才转发，未声明剥离，值越界在解析时明确报错（文案与 web 预检一致）。
 *   平台渠道直连恒被跨域拒、真实流量全走代理，只在直连放行触达不了用户；这三项是平台已声明
 *   参数，与 seed 那种未声明字段的全剥纪律不同。
 * - n 拆分：平台渠道按模型 n 上限（PLATFORM_IMAGE_N_MAX，与 web 侧 platformImageNChunks
 *   同表）拆成多次顺序上游请求合并结果——原样转发 n 对上限 1 的主力模型必吃平台
 *   400 n_not_within_range；编辑路径同口径（此前不带 n、count>1 静默只出 1 张）。
 *   非平台渠道无登记表、整单 n 透传。固定框四模型提示词上限 4000 字节（UTF-8，
 *   与平台 Go len(prompt) 同口径）在解析时预检。
 * - apiKey 只进 Authorization 头，不写日志、不进任何错误文案。
 */
export const IMAGE_PROXY_TIMEOUT_MS = 300_000;
const UPSTREAM_ERROR_BODY_LIMIT = 2_000;

/** 平台自有渠道固定域名，与 web 侧 image-platform-compat 的 isPlatformImageChannel 同口径：hostname 恰为 ai.xhcyai.org，子域名与仿冒域名都不算。 */
const PLATFORM_IMAGE_HOST = "ai.xhcyai.org";

function isPlatformImageChannel(baseUrl: string): boolean {
    try {
        return new URL(baseUrl).hostname === PLATFORM_IMAGE_HOST;
    } catch {
        return false;
    }
}

/**
 * 平台 ImageExtraParams 声明表：与 web 侧 image-platform-compat.ts 的 PLATFORM_EXTRA_PARAM_DECLARATIONS
 * 逐项一致的双份内嵌（双份必对账——两侧测试各内嵌同一份期望 fixture，任一侧改表而另一侧没跟，
 * 对账测试即红）。只有表中模型声明了对应参数；值域：quality 标准枚举 {auto, low, medium, high}，
 * ExtendedQuality 的 flare/sunburst 另加 {xhigh, max}；background 共享 {auto, opaque, transparent}；
 * output_format 共享 {png, jpeg, webp}，seedream-v5.5 被 OutputFormats 收窄为 {png, jpeg} 且未声明 quality。
 * 2026-12-24 对平台仓登记代码复核（与 web 侧同批）：gpt-image-2-vip 不在后端登记表内、
 * 已移除（三项全不发，否则恒发 output_format 必吃 param_not_supported；运营 overlay
 * 生产配置查不到，按代码登记口径）；gemini-nano-banana-3 后端已声明 background +
 * output_format（png/jpeg），入表；grok-imagine-image-2.0 只声明 quality；
 * seedream-v5-flash/pro 未声明不入表；gpt-image-2.5-flare quality 按文案收窄标准值域。
 */
const PLATFORM_QUALITY_STANDARD = ["auto", "low", "medium", "high"];
const PLATFORM_QUALITY_EXTENDED = [...PLATFORM_QUALITY_STANDARD, "xhigh", "max"];
const PLATFORM_BACKGROUND_VALUES = ["auto", "opaque", "transparent"];
const PLATFORM_OUTPUT_FORMAT_VALUES = ["png", "jpeg", "webp"];

const PLATFORM_EXTRA_PARAM_DECLARATIONS: Record<string, { quality?: string[]; background?: string[]; outputFormats?: string[] }> = {
    "gpt-image-2": { quality: PLATFORM_QUALITY_STANDARD, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.5": { quality: PLATFORM_QUALITY_STANDARD, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.5-flare": { quality: PLATFORM_QUALITY_STANDARD, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "grok-imagine-image-2.0": { quality: PLATFORM_QUALITY_STANDARD },
    "gpt-image-2.5-sunburst": { quality: PLATFORM_QUALITY_EXTENDED, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.6-flare": { quality: PLATFORM_QUALITY_EXTENDED, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.6-sunburst": { quality: PLATFORM_QUALITY_EXTENDED, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "seedream-v5.5": { background: PLATFORM_BACKGROUND_VALUES, outputFormats: ["png", "jpeg"] },
    "gemini-nano-banana-3": { background: PLATFORM_BACKGROUND_VALUES, outputFormats: ["png", "jpeg"] },
};

/**
 * 平台各模型单次 n 上限：与 web 侧 image-platform-compat 的 PLATFORM_IMAGE_N_MAX 同表
 * （双份必对账，两侧测试内嵌同一 fixture）。只登记 >1 的，其余按 1 拆。
 */
const PLATFORM_IMAGE_N_MAX: Record<string, number> = {
    "grok-imagine-image-2.0": 10,
    "seedream-v5-pro": 10,
    "seedream-v5-flash": 10,
    "ali-stable-diffusion-xl": 4,
    "ali-stable-diffusion-v1.5": 4,
    "wanx-v1": 4,
};

function platformImageNChunks(model: string, n: number): number[] {
    const total = Math.max(1, Math.floor(n) || 1);
    const max = PLATFORM_IMAGE_N_MAX[model] || 1;
    const chunks: number[] = [];
    for (let remaining = total; remaining > 0; remaining -= max) chunks.push(Math.min(max, remaining));
    return chunks;
}

/** 固定框四模型提示词上限（平台登记 ImagePromptLengthLimitations，UTF-8 字节计）。 */
const PLATFORM_FIXED_PROMPT_BYTE_LIMIT_MODELS = new Set(["ali-stable-diffusion-xl", "ali-stable-diffusion-v1.5", "wanx-v1", "step-1x-medium"]);
const PLATFORM_FIXED_PROMPT_BYTE_LIMIT = 4000;

/**
 * 平台渠道单个额外参数的按表裁决：未传值或参数未对该模型声明 → 剥离（返回 undefined）；
 * 已声明但取值不在值域内 → 抛 ImageProxyValidationError，文案与 web 直连预检
 * （platformExtraParamFields）逐字一致，点名模型与字段取值；已声明且在域内 → 原样保留。
 */
function platformExtraParamValue(model: string, field: "quality" | "background" | "output_format", value: string | undefined, allowed: string[] | undefined): string | undefined {
    if (!value) return undefined;
    if (!allowed) return undefined;
    if (!allowed.includes(value)) throw new ImageProxyValidationError(`平台 ${model} 模型不支持 ${field}=${value}，请改用其他取值或模型`);
    return value;
}

/** 平台渠道三项额外参数的按表裁决（解析与组装共用）：模型不在声明表里 → 三项全剥。 */
function platformReleasedExtraParams(model: string, input: { quality?: string; background?: string; outputFormat?: string }): { quality?: string; background?: string; outputFormat?: string } {
    const declared = PLATFORM_EXTRA_PARAM_DECLARATIONS[model];
    if (!declared) return {};
    return {
        quality: platformExtraParamValue(model, "quality", input.quality, declared.quality),
        background: platformExtraParamValue(model, "background", input.background, declared.background),
        outputFormat: platformExtraParamValue(model, "output_format", input.outputFormat, declared.outputFormats),
    };
}

export class ImageProxyValidationError extends Error {}

export interface ImageGenerateRequest {
    baseUrl: string;
    apiKey: string;
    model: string;
    prompt: string;
    size?: string;
    aspectRatio?: string;
    imageSize?: string;
    seed?: number;
    negativePrompt?: string;
    quality?: string;
    background?: string;
    outputFormat?: string;
    n: number;
    clientOperationId?: string;
}

export interface ImageEditRequest {
    baseUrl: string;
    apiKey: string;
    model: string;
    prompt: string;
    size?: string;
    aspectRatio?: string;
    imageSize?: string;
    seed?: number;
    negativePrompt?: string;
    quality?: string;
    background?: string;
    outputFormat?: string;
    n: number;
    images: string[];
    clientOperationId?: string;
}

interface ImageProxyOptions {
    fetchFn?: typeof fetch;
    timeoutMs?: number;
}

function bodyRecord(body: unknown): Record<string, unknown> {
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
}

function requiredText(record: Record<string, unknown>, field: string, label: string): string {
    const value = typeof record[field] === "string" ? (record[field] as string).trim() : "";
    if (!value) throw new ImageProxyValidationError(`缺少${label}`);
    return value;
}

/** 与 /agent/models/list 同口径校验渠道三件套，再补出生图必需的 model/prompt；校验不过抛 ImageProxyValidationError（路由回 400）。 */
function parseCommon(record: Record<string, unknown>) {
    const baseUrl = requiredText(record, "baseUrl", "渠道地址");
    const apiKey = requiredText(record, "apiKey", " API Key");
    if (/[^\x21-\x7E]/.test(apiKey)) throw new ImageProxyValidationError("API Key 格式不对：里面混了中文或空格等非法字符，请到渠道设置里换成模型站点生成的真实 Key");
    let parsed: URL;
    try {
        parsed = new URL(baseUrl);
    } catch {
        throw new ImageProxyValidationError("渠道地址格式不对：必须是完整的 http/https 地址");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new ImageProxyValidationError("渠道地址必须是 http/https 地址");
    const model = requiredText(record, "model", "模型");
    const prompt = typeof record.prompt === "string" ? record.prompt : "";
    if (!prompt.trim()) throw new ImageProxyValidationError("缺少提示词");
    const size = typeof record.size === "string" && record.size.trim() ? record.size.trim() : undefined;
    const aspectRatio = typeof record.aspectRatio === "string" && record.aspectRatio.trim() ? record.aspectRatio.trim() : undefined;
    const imageSize = typeof record.imageSize === "string" && record.imageSize.trim() ? record.imageSize.trim() : undefined;
    const clientOperationId = typeof record.clientOperationId === "string" && record.clientOperationId.trim() ? record.clientOperationId.trim() : undefined;
    let seed: number | undefined;
    if (record.seed !== undefined && record.seed !== null && record.seed !== "") {
        const parsedSeed = Number(record.seed);
        if (!Number.isInteger(parsedSeed)) throw new ImageProxyValidationError("seed 必须为整数");
        seed = parsedSeed;
    }
    const negativePrompt = typeof record.negativePrompt === "string" && record.negativePrompt.trim() ? record.negativePrompt.trim() : undefined;
    const quality = typeof record.quality === "string" && record.quality.trim() ? record.quality.trim() : undefined;
    const background = typeof record.background === "string" && record.background.trim() ? record.background.trim() : undefined;
    const outputFormat = typeof record.outputFormat === "string" && record.outputFormat.trim() ? record.outputFormat.trim() : undefined;
    // 平台请求面没有 seed / negative_prompt 字段：平台渠道在解析处即剥离（组装处再判一次），避免被参数门 400。
    // quality / background / outputFormat 对平台渠道改按声明表裁决：声明了且值在域内保留、未声明剥离、
    // 值越界明确报错——平台渠道真实流量全走代理，代理不放行等于放行触达不了用户。
    const platform = isPlatformImageChannel(baseUrl);
    if (platform && PLATFORM_FIXED_PROMPT_BYTE_LIMIT_MODELS.has(model)) {
        const bytes = Buffer.byteLength(prompt, "utf8");
        if (bytes > PLATFORM_FIXED_PROMPT_BYTE_LIMIT) {
            throw new ImageProxyValidationError(`平台 ${model} 模型提示词过长：当前 ${bytes.toLocaleString("en-US")} 字节，超过上限 ${PLATFORM_FIXED_PROMPT_BYTE_LIMIT.toLocaleString("en-US")} 字节（平台按 UTF-8 字节计，中文一字 3 字节），请缩短提示词后再生成`);
        }
    }
    const released = platform ? platformReleasedExtraParams(model, { quality, background, outputFormat }) : undefined;
    return {
        baseUrl, apiKey, model, prompt, size, aspectRatio, imageSize, clientOperationId,
        seed: platform ? undefined : seed,
        negativePrompt: platform ? undefined : negativePrompt,
        quality: platform ? released?.quality : quality,
        background: platform ? released?.background : background,
        outputFormat: platform ? released?.outputFormat : outputFormat,
    };
}

function parseImageCount(record: Record<string, unknown>): number {
    if (record.n === undefined || record.n === null) return 1;
    const n = Number(record.n);
    if (!Number.isInteger(n) || n < 1) throw new ImageProxyValidationError("n 必须为正整数");
    return n;
}

export function parseImageGenerateRequest(body: unknown): ImageGenerateRequest {
    const record = bodyRecord(body);
    const common = parseCommon(record);
    return { ...common, n: parseImageCount(record) };
}

export function parseImageEditRequest(body: unknown): ImageEditRequest {
    const record = bodyRecord(body);
    const common = parseCommon(record);
    const images = Array.isArray(record.images) ? record.images.filter((item): item is string => typeof item === "string") : [];
    if (!images.length) throw new ImageProxyValidationError("缺少参考图");
    images.forEach((dataUrl, index) => decodeReferenceImage(dataUrl, index));
    return { ...common, n: parseImageCount(record), images };
}

const REFERENCE_IMAGE_PATTERN = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i;

/** 把参考图 dataUrl 解码为二进制部件；格式坏或解码为空即明确报错（序号从 1 起，与用户看到的张数一致）。 */
function decodeReferenceImage(dataUrl: string, index: number): { mime: string; bytes: Buffer } {
    const match = REFERENCE_IMAGE_PATTERN.exec(dataUrl.trim());
    if (!match) throw new ImageProxyValidationError(`参考图数据格式不正确（第 ${index + 1} 张）：必须是图片 dataUrl`);
    const bytes = Buffer.from(match[2], "base64");
    if (!bytes.length) throw new ImageProxyValidationError(`参考图数据为空（第 ${index + 1} 张）`);
    return { mime: match[1], bytes };
}

/**
 * 组装上游请求体的尺寸字段：入参带 aspect 形式（aspectRatio/imageSize 任一）时只发 aspect 字段、
 * 不发像素 size——平台见到 aspect 形式会跳过像素 size 闸门，且像素框与比例/档位同时发自相矛盾；
 * 没有 aspect 形式时沿用像素 size 老口径。
 */
function sizeFields(input: { size?: string; aspectRatio?: string; imageSize?: string }): Record<string, string> {
    if (input.aspectRatio || input.imageSize) {
        return {
            ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
            ...(input.imageSize ? { image_size: input.imageSize } : {}),
        };
    }
    return input.size ? { size: input.size } : {};
}

/**
 * 组装上游 JSON 体的 seed / 负面提示词字段：与 web 直连同名字段（seed / negative_prompt）、
 * 同一矩阵——平台渠道恒为空（parseCommon 已剥离，这里对未经解析直组装的入参再判一次作双保险）。
 */
function seedNegativeFields(input: { baseUrl: string; seed?: number; negativePrompt?: string }): Record<string, unknown> {
    if (isPlatformImageChannel(input.baseUrl)) return {};
    return {
        ...(input.seed !== undefined ? { seed: input.seed } : {}),
        ...(input.negativePrompt ? { negative_prompt: input.negativePrompt } : {}),
    };
}

/**
 * 组装上游 JSON 体的 quality / background / output_format 字段：与 web 直连同一矩阵——
 * 非平台渠道按通用路径口径、填了才带；平台渠道按声明表裁决（parseCommon 已裁过，这里对未经
 * 解析直组装的入参再判一次作双保险：未声明剥离、已声明且在域内才带、值越界明确报错）；
 * outputFormat 是代理契约的 camelCase，转发上游时换成 output_format。
 */
function extraParamFields(input: { baseUrl: string; model: string; quality?: string; background?: string; outputFormat?: string }): Record<string, unknown> {
    const source = isPlatformImageChannel(input.baseUrl) ? platformReleasedExtraParams(input.model, input) : input;
    return {
        ...(source.quality ? { quality: source.quality } : {}),
        ...(source.background ? { background: source.background } : {}),
        ...(source.outputFormat ? { output_format: source.outputFormat } : {}),
    };
}

function upstreamHeaders(apiKey: string, clientOperationId?: string, contentType?: string): Record<string, string> {
    return {
        Authorization: `Bearer ${apiKey}`,
        ...(contentType ? { "Content-Type": contentType } : {}),
        ...(clientOperationId ? { "Idempotency-Key": clientOperationId } : {}),
    };
}

function isTimeoutError(error: unknown): boolean {
    return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

/** 发一次上游请求并收齐图片；超时与连接失败在此归一为可读错误，上游非 2xx 交给 collectUpstreamImages 透传原文。 */
async function postUpstream(url: string, init: RequestInit, fetchFn: typeof fetch, timeoutMs: number): Promise<Response> {
    try {
        return await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
        if (isTimeoutError(error)) throw new Error(`上游生图请求超时（${Math.round(timeoutMs / 1000)} 秒内没有返回），上游可能仍在处理中，请稍后重试或换模型`);
        throw new Error(`生图代理请求失败：连接模型服务出错（${errorMessage(error)}）`);
    }
}

/** 把上游图片结果里的 url 在 Agent 侧下载成 dataUrl（带同一 Key，平台内容链接可能需要鉴权）；下载失败带状态码/原文报错。 */
async function downloadImageAsDataUrl(url: string, apiKey: string, fetchFn: typeof fetch, timeoutMs: number): Promise<string> {
    let response: Response;
    try {
        response = await fetchFn(url, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
        if (isTimeoutError(error)) throw new Error(`下载上游图片超时（${Math.round(timeoutMs / 1000)} 秒内没有返回）：${url}`);
        throw new Error(`下载上游图片失败：连接出错（${errorMessage(error)}）：${url}`);
    }
    if (!response.ok) {
        const raw = (await response.text().catch(() => "")).slice(0, UPSTREAM_ERROR_BODY_LIMIT);
        throw new Error(`下载上游图片失败：HTTP ${response.status}${raw ? `：${raw}` : ""}`);
    }
    const mime = (response.headers.get("content-type") || "").split(";")[0].trim() || "image/png";
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) throw new Error(`下载上游图片失败：内容为空：${url}`);
    return `data:${mime};base64,${bytes.toString("base64")}`;
}

/** 解析上游生图响应：非 2xx 透传响应体原文（截断见文件头）；2xx 逐项收 b64_json/url，两者都没有则明确报错。 */
async function collectUpstreamImages(response: Response, apiKey: string, fetchFn: typeof fetch, timeoutMs: number): Promise<string[]> {
    const raw = await response.text().catch(() => "");
    if (!response.ok) throw new Error(`生图上游返回 HTTP ${response.status}${raw ? `：${raw.slice(0, UPSTREAM_ERROR_BODY_LIMIT)}` : ""}`);
    let data: Array<{ b64_json?: string; url?: string; mime_type?: string; content_type?: string }> = [];
    try {
        data = (JSON.parse(raw) as { data?: typeof data }).data || [];
    } catch {
        throw new Error(`生图上游返回的不是 JSON（HTTP ${response.status}），多半是渠道地址不对或被站点拦截页顶替`);
    }
    const images: string[] = [];
    for (const item of data) {
        if (typeof item?.b64_json === "string" && item.b64_json) {
            images.push(`data:${item.mime_type || item.content_type || "image/png"};base64,${item.b64_json}`);
        } else if (typeof item?.url === "string" && item.url) {
            images.push(await downloadImageAsDataUrl(item.url, apiKey, fetchFn, timeoutMs));
        }
    }
    if (!images.length) throw new Error("生图上游没有返回可用图片（响应里既没有 b64_json 也没有 url），请检查模型与参数后重试");
    return images;
}

/**
 * 代发文生图：POST {baseUrl}/v1/images/generations（baseUrl 未以 /v1 结尾时按
 * normalizeChatBaseUrl 补齐，与代拉模型列表同规则）。平台渠道按模型 n 上限拆成多次
 * 顺序请求合并结果（Idempotency-Key 多块带序号后缀）；非平台渠道整单 n 透传。
 * 中途一块失败整单抛错显形，已成功块不冒充整单成功（与 web 直连拆分同口径）。
 */
export async function proxyImageGenerate(input: ImageGenerateRequest, options: ImageProxyOptions = {}): Promise<string[]> {
    const fetchFn = options.fetchFn ?? fetch;
    const timeoutMs = options.timeoutMs ?? IMAGE_PROXY_TIMEOUT_MS;
    const chunks = isPlatformImageChannel(input.baseUrl) ? platformImageNChunks(input.model, input.n) : [input.n];
    const images: string[] = [];
    for (let run = 0; run < chunks.length; run++) {
        const response = await postUpstream(
            `${normalizeChatBaseUrl(input.baseUrl)}/images/generations`,
            {
                method: "POST",
                headers: upstreamHeaders(input.apiKey, input.clientOperationId && chunks.length > 1 ? `${input.clientOperationId}:${run}` : input.clientOperationId, "application/json"),
                body: JSON.stringify({ model: input.model, prompt: input.prompt, n: chunks[run], ...sizeFields(input), ...seedNegativeFields(input), ...extraParamFields(input), response_format: "url" }),
            },
            fetchFn,
            timeoutMs,
        );
        images.push(...(await collectUpstreamImages(response, input.apiKey, fetchFn, timeoutMs)));
    }
    return images;
}

/**
 * 代发一次带参考图的编辑：
 * - 平台渠道（ai.xhcyai.org）：平台 /images/edits 除 gpt-image-2.6-flare / gpt-image-2.6-sunburst 外无条件 501，
 *   改发 POST {baseUrl}/v1/images/generations（JSON），参考图放 image 字段（data URL 数组，与 web 直连版同口径）；
 *   入参 images 在 parseImageEditRequest 已逐张校验为图片 dataUrl，这里原样转发。
 * - 其余渠道：POST {baseUrl}/v1/images/edits，multipart 形状与 web 直连版 requestEdit 同形——
 *   文本字段 model/prompt/n + 尺寸字段（与 generate 同一 sizeFields 组装：像素 size 或 aspect 形式），
 *   seed / negative_prompt / quality / background / output_format 填了才带（与直连同口径），文件部件名单图 "image"、多图 "image[]"，文件名 reference-N.<扩展名>；
 *   唯一差别是 response_format 按代理契约固定 "url"（直连版的 b64_json 会被平台参数门拒绝）。
 */
export async function proxyImageEdit(input: ImageEditRequest, options: ImageProxyOptions = {}): Promise<string[]> {
    const fetchFn = options.fetchFn ?? fetch;
    const timeoutMs = options.timeoutMs ?? IMAGE_PROXY_TIMEOUT_MS;
    if (isPlatformImageChannel(input.baseUrl)) {
        // 与生图同口径按模型 n 上限拆分合并，count>1 不再静默只出 1 张。
        const chunks = platformImageNChunks(input.model, input.n);
        const images: string[] = [];
        for (let run = 0; run < chunks.length; run++) {
            const response = await postUpstream(
                `${normalizeChatBaseUrl(input.baseUrl)}/images/generations`,
                {
                    method: "POST",
                    headers: upstreamHeaders(input.apiKey, input.clientOperationId && chunks.length > 1 ? `${input.clientOperationId}:${run}` : input.clientOperationId, "application/json"),
                    body: JSON.stringify({ model: input.model, prompt: input.prompt, n: chunks[run], ...sizeFields(input), ...seedNegativeFields(input), ...extraParamFields(input), response_format: "url", image: input.images }),
                },
                fetchFn,
                timeoutMs,
            );
            images.push(...(await collectUpstreamImages(response, input.apiKey, fetchFn, timeoutMs)));
        }
        return images;
    }
    const formData = new FormData();
    formData.set("model", input.model);
    formData.set("prompt", input.prompt);
    formData.set("n", String(input.n));
    formData.set("response_format", "url");
    // 尺寸与 generate 路径同一组装（sizeFields）：带 aspect 形式时发 aspect_ratio / image_size、不发像素 size，
    // 此前 multipart 分支只发 size，web 回退请求体里的 aspect 字段在这里被丢掉（D8）。
    for (const [field, value] of Object.entries(sizeFields(input))) formData.set(field, value);
    if (input.seed !== undefined) formData.set("seed", String(input.seed));
    if (input.negativePrompt) formData.set("negative_prompt", input.negativePrompt);
    if (input.quality) formData.set("quality", input.quality);
    if (input.background) formData.set("background", input.background);
    if (input.outputFormat) formData.set("output_format", input.outputFormat);
    const files = input.images.map((dataUrl, index) => ({ ...decodeReferenceImage(dataUrl, index), index }));
    const imageField = files.length > 1 ? "image[]" : "image";
    for (const file of files) {
        const extension = file.mime.split("/")[1] || "png";
        formData.append(imageField, new Blob([new Uint8Array(file.bytes)], { type: file.mime }), `reference-${file.index + 1}.${extension}`);
    }
    const response = await postUpstream(
        `${normalizeChatBaseUrl(input.baseUrl)}/images/edits`,
        { method: "POST", headers: upstreamHeaders(input.apiKey, input.clientOperationId), body: formData },
        fetchFn,
        timeoutMs,
    );
    return collectUpstreamImages(response, input.apiKey, fetchFn, timeoutMs);
}
