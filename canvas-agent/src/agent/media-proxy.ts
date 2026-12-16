import { normalizeChatBaseUrl } from "./native.js";

/**
 * 音视频代理：与生图代理（image-proxy.ts）同一问题、同一解法——浏览器直连模型服务会被跨域
 * 预检/Cloudflare 挡住，本地 Agent 不受跨域限制，用渠道自己的 Key 在 Node 侧代发请求。
 * 音频是单发合成请求，代发后把音频字节原样回给前端；视频是任务式接口（建任务/轮询/取内容
 * 多步），代理不理解任务语义，只做带鉴权的通用转发，由 web 侧驱动每一步。
 * MiniMax 原生语音（/t2a_v2）是第三种形态：请求/响应都是 JSON（音频在 data.audio 的 hex 串里），
 * 代理只做带鉴权的原样转发并以信封回 {status, data}，hex 解码与错误语义都归 web 侧。
 * 文本对话（/chat/completions）是第四种形态：图片节点「优化/翻译」走文本模型，同样被跨域预检
 * 挡死；请求/响应都是 JSON，代理带鉴权原样转发（仅强制 stream:false 回完整 JSON），
 * 以信封回 {status, data}，响应解析与错误语义归 web 侧。
 *
 * 边界值（明示）：
 * - AUDIO_PROXY_TIMEOUT_MS = 120_000（120 秒）：TTS 合成常态秒级返回，120 秒是上游卡死时的等待上限，超时即报错，不无限等。
 * - VIDEO_PROXY_TIMEOUT_MS = 120_000（120 秒）：视频建任务/查状态/删任务都是短请求，与音频同口径封顶 120 秒。
 * - VIDEO_CONTENT_PROXY_TIMEOUT_MS = 300_000（300 秒）：视频内容下载可能是几十 MB 的文件，对齐生图代理的 300 秒时限。
 * - CHAT_PROXY_TIMEOUT_MS = 300_000（300 秒）：文本生成（优化/翻译）可长于语音合成的 120 秒，与生图代理同量级封顶 300 秒，超时即报错，不无限等。
 * - UPSTREAM_ERROR_BODY_LIMIT = 2_000（字符）：上游非 2xx 时响应体原文透传的截断上限（音频合成失败、视频取内容失败时），避免把整页 HTML 拦截页塞进错误文案。
 * - 视频 path 长度上限 512 字符，且只准站内相对路径（必须以 "/" 开头，禁 ".."、"\\"、"://"）：
 *   代理只转发到渠道 baseUrl 之下，不给借道访问任意地址的机会。
 * - apiKey 只进 Authorization 头，不写日志、不进任何错误文案。
 */
export const AUDIO_PROXY_TIMEOUT_MS = 120_000;
export const VIDEO_PROXY_TIMEOUT_MS = 120_000;
export const VIDEO_CONTENT_PROXY_TIMEOUT_MS = 300_000;
export const CHAT_PROXY_TIMEOUT_MS = 300_000;
const UPSTREAM_ERROR_BODY_LIMIT = 2_000;
const VIDEO_PATH_LIMIT = 512;

export class MediaProxyValidationError extends Error {}

/** 上游非 2xx 且调用方需要拿到原文时抛出：携带状态码与截断后的响应体原文，路由据此回 502 并透传 bodyText。 */
export class MediaProxyUpstreamError extends Error {
    readonly status: number;
    readonly bodyText: string;

    constructor(status: number, bodyText: string) {
        super(bodyText || `上游返回 HTTP ${status}`);
        this.status = status;
        this.bodyText = bodyText;
    }
}

export interface AudioSpeechRequest {
    baseUrl: string;
    apiKey: string;
    model: string;
    input: string;
    voice?: string;
    responseFormat?: string;
    speed?: number;
    instructions?: string;
}

export interface AudioT2aRequest {
    baseUrl: string;
    apiKey: string;
    /** MiniMax 原生形 body（model / text / voice_setting / audio_setting），代理不理解语义、原样转发。 */
    body: Record<string, unknown>;
}

export interface AudioT2aResult {
    status: number;
    data: unknown;
}

export interface AudioGetVoiceRequest {
    baseUrl: string;
    apiKey: string;
}

export type AudioGetVoiceResult = AudioT2aResult;

export interface ChatCompletionsRequest {
    baseUrl: string;
    apiKey: string;
    /** OpenAI 形对话 body（model / messages 及可选参数），代理只验 model/messages 形状，其余原样转发。 */
    body: Record<string, unknown>;
}

export type ChatCompletionsResult = AudioT2aResult;

export interface VideoProxyRequest {
    baseUrl: string;
    apiKey: string;
    method: "GET" | "POST" | "DELETE";
    path: string;
    body?: unknown;
    binary: boolean;
}

export interface AudioSpeechResult {
    bytes: Buffer;
    contentType: string;
}

export interface VideoProxyResult {
    status: number;
    data?: unknown;
    bytes?: Buffer;
    contentType?: string;
}

interface MediaProxyOptions {
    fetchFn?: typeof fetch;
    timeoutMs?: number;
}

function bodyRecord(body: unknown): Record<string, unknown> {
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
}

function requiredText(record: Record<string, unknown>, field: string, label: string): string {
    const value = typeof record[field] === "string" ? (record[field] as string).trim() : "";
    if (!value) throw new MediaProxyValidationError(`缺少${label}`);
    return value;
}

function optionalText(record: Record<string, unknown>, field: string, label: string): string | undefined {
    if (record[field] === undefined || record[field] === null) return undefined;
    if (typeof record[field] !== "string") throw new MediaProxyValidationError(`${label}格式不对：必须是文本`);
    const value = (record[field] as string).trim();
    return value ? value : undefined;
}

/** 与生图代理 parseCommon 同口径校验渠道两件套：地址必须是 http/https，Key 必填且不许混入非法字符。 */
function parseChannel(record: Record<string, unknown>): { baseUrl: string; apiKey: string } {
    const baseUrl = requiredText(record, "baseUrl", "渠道地址");
    const apiKey = requiredText(record, "apiKey", " API Key");
    if (/[^\x21-\x7E]/.test(apiKey)) throw new MediaProxyValidationError("API Key 格式不对：里面混了中文或空格等非法字符，请到渠道设置里换成模型站点生成的真实 Key");
    let parsed: URL;
    try {
        parsed = new URL(baseUrl);
    } catch {
        throw new MediaProxyValidationError("渠道地址格式不对：必须是完整的 http/https 地址");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new MediaProxyValidationError("渠道地址必须是 http/https 地址");
    return { baseUrl, apiKey };
}

/** 校验音频合成入参：model/input 必填；可选字段类型不对明确报错，不静默丢。baseUrl 在此按 normalizeChatBaseUrl 归一（补 /v1），代发时直接拼 /audio/speech。 */
export function parseAudioSpeechRequest(body: unknown): AudioSpeechRequest {
    const record = bodyRecord(body);
    const { baseUrl, apiKey } = parseChannel(record);
    const model = requiredText(record, "model", "模型");
    const input = requiredText(record, "input", "待合成文本");
    const voice = optionalText(record, "voice", "音色");
    const responseFormat = optionalText(record, "responseFormat", "音频格式");
    const instructions = optionalText(record, "instructions", "语音指令");
    let speed: number | undefined;
    if (record.speed !== undefined && record.speed !== null) {
        if (typeof record.speed !== "number" || !Number.isFinite(record.speed)) throw new MediaProxyValidationError("语速格式不对：必须是数字");
        speed = record.speed;
    }
    return { baseUrl: normalizeChatBaseUrl(baseUrl), apiKey, model, input, voice, responseFormat, speed, instructions };
}

/** 校验原生语音转发入参：渠道两件套与音频代理同口径；body 必须是 JSON 对象（原生形 body 由 web 侧组装，代理只验形状不验字段）。baseUrl 同音频代理解析时归一补 /v1，代发时拼 /t2a_v2。 */
export function parseAudioT2aRequest(body: unknown): AudioT2aRequest {
    const record = bodyRecord(body);
    const { baseUrl, apiKey } = parseChannel(record);
    const inner = record.body;
    if (!inner || typeof inner !== "object" || Array.isArray(inner)) throw new MediaProxyValidationError("缺少合成请求体：body 必须是 JSON 对象");
    return { baseUrl: normalizeChatBaseUrl(baseUrl), apiKey, body: inner as Record<string, unknown> };
}

/** 校验音色列表转发入参：只要渠道两件套（与 t2a 同口径）；voice_type 由代理固定发 "all"，不接受调用方指定。baseUrl 同音频代理解析时归一补 /v1，代发时拼 /get_voice。 */
export function parseAudioGetVoiceRequest(body: unknown): AudioGetVoiceRequest {
    const record = bodyRecord(body);
    const { baseUrl, apiKey } = parseChannel(record);
    return { baseUrl: normalizeChatBaseUrl(baseUrl), apiKey };
}

/** 校验文本对话转发入参：渠道两件套与音频代理同口径；body 必须是 JSON 对象，且 body.model 为非空文本、body.messages 为非空数组（其余字段不验、原样转发）。baseUrl 同音频代理解析时归一补 /v1，代发时拼 /chat/completions。 */
export function parseChatCompletionsRequest(body: unknown): ChatCompletionsRequest {
    const record = bodyRecord(body);
    const { baseUrl, apiKey } = parseChannel(record);
    const inner = record.body;
    if (!inner || typeof inner !== "object" || Array.isArray(inner)) throw new MediaProxyValidationError("缺少文本请求体：body 必须是 JSON 对象");
    const chatBody = inner as Record<string, unknown>;
    if (typeof chatBody.model !== "string" || !chatBody.model.trim()) throw new MediaProxyValidationError("缺少文本模型：body.model 必须是非空文本");
    if (!Array.isArray(chatBody.messages) || chatBody.messages.length === 0) throw new MediaProxyValidationError("缺少对话消息：body.messages 必须是非空数组");
    return { baseUrl: normalizeChatBaseUrl(baseUrl), apiKey, body: chatBody };
}

/** 校验视频通用转发入参：method 只收 GET/POST/DELETE；path 只准站内相对路径（校验规则见文件头）。baseUrl 只去掉尾部斜杠，不补 /v1——path 由 web 侧给全。 */
export function parseVideoRequest(body: unknown): VideoProxyRequest {
    const record = bodyRecord(body);
    const { baseUrl, apiKey } = parseChannel(record);
    const method = record.method;
    if (method !== "GET" && method !== "POST" && method !== "DELETE") throw new MediaProxyValidationError("视频请求方法不对：只支持 GET / POST / DELETE");
    const path = record.path;
    if (typeof path !== "string" || !path) throw new MediaProxyValidationError("缺少视频请求路径");
    if (!path.startsWith("/")) throw new MediaProxyValidationError("视频请求路径必须以 / 开头");
    if (path.length > VIDEO_PATH_LIMIT) throw new MediaProxyValidationError(`视频请求路径过长（上限 ${VIDEO_PATH_LIMIT} 字符）`);
    if (path.includes("..") || path.includes("\\") || path.includes("://")) throw new MediaProxyValidationError("视频请求路径不合法：只能是渠道站内的相对路径");
    let binary = false;
    if (record.binary !== undefined && record.binary !== null) {
        if (typeof record.binary !== "boolean") throw new MediaProxyValidationError("binary 格式不对：必须是布尔值");
        binary = record.binary;
    }
    return { baseUrl: baseUrl.replace(/\/+$/, ""), apiKey, method, path, body: record.body, binary };
}

/**
 * 代发一次语音合成：POST {baseUrl}/audio/speech（baseUrl 已在解析时归一），JSON 体字段名与 web 直连版
 * requestAudioGeneration 同口径（voice / response_format / speed，instructions 非空才带）。
 * 2xx 返回音频字节与类型；非 2xx 抛 MediaProxyUpstreamError 透传原文；网络/超时错误原样抛，由路由兜底。
 */
export async function proxyAudioSpeech(input: AudioSpeechRequest, options: MediaProxyOptions = {}): Promise<AudioSpeechResult> {
    const fetchFn = options.fetchFn ?? fetch;
    const timeoutMs = options.timeoutMs ?? AUDIO_PROXY_TIMEOUT_MS;
    const response = await fetchFn(`${input.baseUrl}/audio/speech`, {
        method: "POST",
        headers: { Authorization: `Bearer ${input.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
            model: input.model,
            input: input.input,
            voice: input.voice,
            response_format: input.responseFormat,
            speed: input.speed,
            ...(input.instructions ? { instructions: input.instructions } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
        const bodyText = (await response.text().catch(() => "")).slice(0, UPSTREAM_ERROR_BODY_LIMIT);
        throw new MediaProxyUpstreamError(response.status, bodyText);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const contentType = (response.headers.get("content-type") || "").split(";")[0].trim() || "audio/mpeg";
    return { bytes, contentType };
}

/**
 * 转发一次 MiniMax 原生语音合成：POST {baseUrl}/t2a_v2，带渠道 Key，body 原样 JSON 转发。
 * 原生响应是 JSON（音频在 data.audio 的 hex 串里），所以与视频非二进制转发同口径：任何上游状态
 * 都回 {status, data} 不抛错——上游错误原文随 data 交回 web 侧透出；data 优先解析为 JSON，
 * 解析不了回原文字符串。网络/超时错误原样抛，由路由兜底。超时沿用音频代理的 120 秒口径。
 */
export async function proxyAudioT2a(input: AudioT2aRequest, options: MediaProxyOptions = {}): Promise<AudioT2aResult> {
    const fetchFn = options.fetchFn ?? fetch;
    const timeoutMs = options.timeoutMs ?? AUDIO_PROXY_TIMEOUT_MS;
    const response = await fetchFn(`${input.baseUrl}/t2a_v2`, {
        method: "POST",
        headers: { Authorization: `Bearer ${input.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(input.body),
        signal: AbortSignal.timeout(timeoutMs),
    });
    const raw = await response.text().catch(() => "");
    let data: unknown = raw;
    try {
        data = JSON.parse(raw);
    } catch {
        // 上游回的不是 JSON（如拦截页/纯文本状态）：原文字符串交回 web 侧判断。
    }
    return { status: response.status, data };
}

/**
 * 转发一次 MiniMax 音色列表查询：POST {baseUrl}/get_voice，body 固定 {voice_type:"all"}。
 * 响应是上游 JSON 原样透传（system_voice / voice_cloning / voice_generation 三数组），与 t2a
 * 同口径回 {status, data} 不抛错——上游错误原文随 data 交回 web 侧透出；data 优先解析为 JSON，
 * 解析不了回原文字符串。超时沿用音频代理的 120 秒口径。
 */
export async function proxyAudioGetVoice(input: AudioGetVoiceRequest, options: MediaProxyOptions = {}): Promise<AudioGetVoiceResult> {
    const fetchFn = options.fetchFn ?? fetch;
    const timeoutMs = options.timeoutMs ?? AUDIO_PROXY_TIMEOUT_MS;
    const response = await fetchFn(`${input.baseUrl}/get_voice`, {
        method: "POST",
        headers: { Authorization: `Bearer ${input.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ voice_type: "all" }),
        signal: AbortSignal.timeout(timeoutMs),
    });
    const raw = await response.text().catch(() => "");
    let data: unknown = raw;
    try {
        data = JSON.parse(raw);
    } catch {
        // 上游回的不是 JSON（如拦截页/纯文本状态）：原文字符串交回 web 侧判断。
    }
    return { status: response.status, data };
}

/**
 * 转发一次文本对话：POST {baseUrl}/chat/completions，带渠道 Key，body 原样 JSON 转发，
 * 仅强制 stream:false——代理回完整 JSON 信封，不做流式透传（web 侧优化/翻译只要最终文本）。
 * 与 t2a 同口径：任何上游状态都回 {status, data} 不抛错——上游错误原文随 data 交回 web 侧
 * 透出；data 优先解析为 JSON，解析不了回原文字符串。网络/超时错误原样抛，由路由兜底。
 * 超时用 CHAT_PROXY_TIMEOUT_MS（300 秒，文本生成可长于语音）。
 */
export async function proxyChatCompletions(input: ChatCompletionsRequest, options: MediaProxyOptions = {}): Promise<ChatCompletionsResult> {
    const fetchFn = options.fetchFn ?? fetch;
    const timeoutMs = options.timeoutMs ?? CHAT_PROXY_TIMEOUT_MS;
    const response = await fetchFn(`${input.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${input.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...input.body, stream: false }),
        signal: AbortSignal.timeout(timeoutMs),
    });
    const raw = await response.text().catch(() => "");
    let data: unknown = raw;
    try {
        data = JSON.parse(raw);
    } catch {
        // 上游回的不是 JSON（如拦截页/纯文本状态）：原文字符串交回 web 侧判断。
    }
    return { status: response.status, data };
}

/**
 * 通用转发一次视频接口请求：{baseUrl}{path}，带渠道 Key；POST 有 body 时发 JSON 体。
 * - binary=false（建任务/轮询等短请求）：任何上游状态都回 {status, data}，不抛错——任务失败语义归 web 侧按上游响应判断；data 优先解析为 JSON，解析不了回原文字符串。
 * - binary=true（取内容）：2xx 回 {status, bytes, contentType}；非 2xx 抛 MediaProxyUpstreamError 透传原文。
 * 网络/超时错误原样抛，由路由兜底。
 */
export async function proxyVideoRequest(input: VideoProxyRequest, options: MediaProxyOptions = {}): Promise<VideoProxyResult> {
    const fetchFn = options.fetchFn ?? fetch;
    const timeoutMs = options.timeoutMs ?? (input.binary ? VIDEO_CONTENT_PROXY_TIMEOUT_MS : VIDEO_PROXY_TIMEOUT_MS);
    const hasBody = input.method === "POST" && input.body !== undefined;
    const response = await fetchFn(`${input.baseUrl}${input.path}`, {
        method: input.method,
        headers: { Authorization: `Bearer ${input.apiKey}`, ...(hasBody ? { "Content-Type": "application/json" } : {}) },
        ...(hasBody ? { body: JSON.stringify(input.body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (input.binary) {
        if (!response.ok) {
            const bodyText = (await response.text().catch(() => "")).slice(0, UPSTREAM_ERROR_BODY_LIMIT);
            throw new MediaProxyUpstreamError(response.status, bodyText);
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        const contentType = (response.headers.get("content-type") || "").split(";")[0].trim() || "application/octet-stream";
        return { status: response.status, bytes, contentType };
    }
    const raw = await response.text().catch(() => "");
    let data: unknown = raw;
    try {
        data = JSON.parse(raw);
    } catch {
        // 上游回的不是 JSON（如拦截页/纯文本状态）：原文字符串交回 web 侧判断。
    }
    return { status: response.status, data };
}
