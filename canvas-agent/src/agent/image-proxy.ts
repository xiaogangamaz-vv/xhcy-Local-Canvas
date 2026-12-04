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
    // 平台请求面没有 seed / negative_prompt 字段：平台渠道在解析处即剥离（组装处再判一次），避免被参数门 400。
    const platform = isPlatformImageChannel(baseUrl);
    return { baseUrl, apiKey, model, prompt, size, aspectRatio, imageSize, clientOperationId, seed: platform ? undefined : seed, negativePrompt: platform ? undefined : negativePrompt };
}

export function parseImageGenerateRequest(body: unknown): ImageGenerateRequest {
    const record = bodyRecord(body);
    const common = parseCommon(record);
    let n = 1;
    if (record.n !== undefined && record.n !== null) {
        n = Number(record.n);
        if (!Number.isInteger(n) || n < 1) throw new ImageProxyValidationError("n 必须为正整数");
    }
    return { ...common, n };
}

export function parseImageEditRequest(body: unknown): ImageEditRequest {
    const record = bodyRecord(body);
    const common = parseCommon(record);
    const images = Array.isArray(record.images) ? record.images.filter((item): item is string => typeof item === "string") : [];
    if (!images.length) throw new ImageProxyValidationError("缺少参考图");
    images.forEach((dataUrl, index) => decodeReferenceImage(dataUrl, index));
    return { ...common, images };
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

/** 代发一次文生图：POST {baseUrl}/v1/images/generations（baseUrl 未以 /v1 结尾时按 normalizeChatBaseUrl 补齐，与代拉模型列表同规则）。 */
export async function proxyImageGenerate(input: ImageGenerateRequest, options: ImageProxyOptions = {}): Promise<string[]> {
    const fetchFn = options.fetchFn ?? fetch;
    const timeoutMs = options.timeoutMs ?? IMAGE_PROXY_TIMEOUT_MS;
    const response = await postUpstream(
        `${normalizeChatBaseUrl(input.baseUrl)}/images/generations`,
        {
            method: "POST",
            headers: upstreamHeaders(input.apiKey, input.clientOperationId, "application/json"),
            body: JSON.stringify({ model: input.model, prompt: input.prompt, n: input.n, ...sizeFields(input), ...seedNegativeFields(input), response_format: "url" }),
        },
        fetchFn,
        timeoutMs,
    );
    return collectUpstreamImages(response, input.apiKey, fetchFn, timeoutMs);
}

/**
 * 代发一次带参考图的编辑：
 * - 平台渠道（ai.xhcyai.org）：平台 /images/edits 除 gpt-image-2.6-flare / gpt-image-2.6-sunburst 外无条件 501，
 *   改发 POST {baseUrl}/v1/images/generations（JSON），参考图放 image 字段（data URL 数组，与 web 直连版同口径）；
 *   入参 images 在 parseImageEditRequest 已逐张校验为图片 dataUrl，这里原样转发。
 * - 其余渠道：POST {baseUrl}/v1/images/edits，multipart 形状与 web 直连版 requestEdit 同形——
 *   文本字段 model/prompt/n/size（seed / negative_prompt 填了才带，与直连同口径），文件部件名单图 "image"、多图 "image[]"，文件名 reference-N.<扩展名>；
 *   唯一差别是 response_format 按代理契约固定 "url"（直连版的 b64_json 会被平台参数门拒绝）。
 */
export async function proxyImageEdit(input: ImageEditRequest, options: ImageProxyOptions = {}): Promise<string[]> {
    const fetchFn = options.fetchFn ?? fetch;
    const timeoutMs = options.timeoutMs ?? IMAGE_PROXY_TIMEOUT_MS;
    if (isPlatformImageChannel(input.baseUrl)) {
        const response = await postUpstream(
            `${normalizeChatBaseUrl(input.baseUrl)}/images/generations`,
            {
                method: "POST",
                headers: upstreamHeaders(input.apiKey, input.clientOperationId, "application/json"),
                body: JSON.stringify({ model: input.model, prompt: input.prompt, n: 1, ...sizeFields(input), ...seedNegativeFields(input), response_format: "url", image: input.images }),
            },
            fetchFn,
            timeoutMs,
        );
        return collectUpstreamImages(response, input.apiKey, fetchFn, timeoutMs);
    }
    const formData = new FormData();
    formData.set("model", input.model);
    formData.set("prompt", input.prompt);
    formData.set("n", "1");
    formData.set("response_format", "url");
    if (input.size) formData.set("size", input.size);
    if (input.seed !== undefined) formData.set("seed", String(input.seed));
    if (input.negativePrompt) formData.set("negative_prompt", input.negativePrompt);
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
