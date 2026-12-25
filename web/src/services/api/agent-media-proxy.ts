import i18n from "@/i18n";
import { useAgentStore } from "@/stores/use-agent-store";
import { AgentApiError, fetchAgentBinary, fetchAgentJson } from "./canvas-agent";
import { scrubPresentedErrorText } from "./request";

const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

type RequestOptions = { signal?: AbortSignal };

// 代理音频/视频状态查询的整体超时：必须大于 agent 侧的上游超时，留出回程余量；
// 视频成片下载可能很大，给到与生图代理同一量级（320 秒）。
const AGENT_MEDIA_PROXY_TIMEOUT_MS = 140_000;
const AGENT_VIDEO_BINARY_PROXY_TIMEOUT_MS = 320_000;
// 文本代理整体超时与 Agent 侧 CHAT_PROXY_TIMEOUT_MS 对齐（300 秒）：文本生成可能长思考，
// 不用音频/视频状态查询的 140 秒口径截断。
const AGENT_CHAT_PROXY_TIMEOUT_MS = 300_000;

/** 与 image.ts 同一实现：组合「整体超时 + 调用方取消」的 AbortSignal；cleanup 必须在请求结束后调用。 */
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

/** 与「选择模型」弹窗同一口径：本地 Agent 在 store 里有 url + token 才算已连接（与 image.ts 的回退共用同一连接来源）。 */
function resolveConnectedAgent() {
    const agent = useAgentStore.getState();
    const endpoint = agent.url.trim().replace(/\/$/, "");
    const token = agent.token.trim();
    return endpoint && token ? { endpoint, token } : null;
}

/** 本地 Agent 代理当前是否可用（B3：已知需代理的渠道据此首次即选代理路径，只发一次）。 */
export function isAgentMediaProxyConnected() {
    return resolveConnectedAgent() !== null;
}

export type AgentAudioSpeechParams = {
    baseUrl: string;
    apiKey: string;
    model: string;
    input: string;
    voice: string;
    responseFormat: string;
    speed: number;
    instructions?: string;
};

/**
 * 经本地 Agent 代理语音合成（契约见 /agent/audio/speech）：Agent 未连接返回 null；
 * 代理失败把服务端原文直抛（AgentApiError 的 message 即服务端 error 原文）。
 */
export async function tryAgentAudioSpeech(params: AgentAudioSpeechParams, options?: RequestOptions): Promise<Blob | null> {
    const agent = resolveConnectedAgent();
    if (!agent) return null;
    const { signal, cleanup } = withTimeoutSignal(AGENT_MEDIA_PROXY_TIMEOUT_MS, options?.signal);
    try {
        const { blob, contentType } = await fetchAgentBinary(agent.endpoint, agent.token, "/agent/audio/speech", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(params),
            signal,
        });
        return contentType ? new Blob([blob], { type: contentType }) : blob;
    } catch (error) {
        if (error instanceof AgentApiError) throw new Error(scrubPresentedErrorText(error.message));
        if (error instanceof DOMException && error.name === "TimeoutError") throw new Error(apiText("audioProxyTimeout"));
        if (error instanceof DOMException && error.name === "AbortError") throw new Error(apiText("requestCanceled"));
        throw error;
    } finally {
        cleanup();
    }
}

export type AgentAudioT2aParams = {
    baseUrl: string;
    apiKey: string;
    /** MiniMax 原生形 body（model / text / voice_setting / audio_setting），代理原样转发到 {baseUrl}/t2a_v2。 */
    body: unknown;
};

type AgentAudioT2aEnvelope = { ok?: boolean; status?: number; data?: unknown; error?: string };

/**
 * 经本地 Agent 代理一次 MiniMax 原生语音合成（契约见 /agent/audio/t2a）：Agent 未连接返回 null。
 * 原生响应是 JSON 不是音频字节，所以照视频代理的信封约定回 {status, data}：上游业务错误也照此
 * 返回、状态码原样保留，由调用方解析 data.audio 或透出 error.message。代理自身拒绝
 * （AgentApiError）抛原文；超时/取消按音频代理同一口径抛错，不吞成 null。
 */
export async function tryAgentAudioT2a(params: AgentAudioT2aParams, options?: RequestOptions): Promise<{ status: number; data: unknown } | null> {
    const agent = resolveConnectedAgent();
    if (!agent) return null;
    const { signal, cleanup } = withTimeoutSignal(AGENT_MEDIA_PROXY_TIMEOUT_MS, options?.signal);
    try {
        const data = await fetchAgentJson<AgentAudioT2aEnvelope>(agent.endpoint, agent.token, "/agent/audio/t2a", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(params),
            signal,
        });
        if (data.ok === false) throw new Error(scrubPresentedErrorText(data.error || apiText("requestFailed")));
        return { status: data.status ?? 200, data: data.data };
    } catch (error) {
        if (error instanceof AgentApiError) throw new Error(scrubPresentedErrorText(error.message));
        if (error instanceof DOMException && error.name === "TimeoutError") throw new Error(apiText("audioProxyTimeout"));
        if (error instanceof DOMException && error.name === "AbortError") throw new Error(apiText("requestCanceled"));
        throw error;
    } finally {
        cleanup();
    }
}

export type AgentAudioGetVoiceParams = {
    baseUrl: string;
    apiKey: string;
};

type AgentAudioGetVoiceEnvelope = { ok?: boolean; status?: number; data?: unknown; error?: string };

/**
 * 经本地 Agent 拉一次 MiniMax 音色列表（契约见 /agent/audio/get-voice）：Agent 未连接返回 null。
 * 与 t2a 同口径回 {status, data}：上游业务错误也照此返回、状态码原样保留，由调用方解析
 * system_voice / voice_cloning / voice_generation 或透出 error.message。代理自身拒绝
 * （AgentApiError）抛原文；超时/取消按音频代理同一口径抛错，不吞成 null。
 */
export async function tryAgentAudioGetVoice(params: AgentAudioGetVoiceParams, options?: RequestOptions): Promise<{ status: number; data: unknown } | null> {
    const agent = resolveConnectedAgent();
    if (!agent) return null;
    const { signal, cleanup } = withTimeoutSignal(AGENT_MEDIA_PROXY_TIMEOUT_MS, options?.signal);
    try {
        const data = await fetchAgentJson<AgentAudioGetVoiceEnvelope>(agent.endpoint, agent.token, "/agent/audio/get-voice", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(params),
            signal,
        });
        if (data.ok === false) throw new Error(scrubPresentedErrorText(data.error || apiText("requestFailed")));
        return { status: data.status ?? 200, data: data.data };
    } catch (error) {
        if (error instanceof AgentApiError) throw new Error(scrubPresentedErrorText(error.message));
        if (error instanceof DOMException && error.name === "TimeoutError") throw new Error(apiText("audioProxyTimeout"));
        if (error instanceof DOMException && error.name === "AbortError") throw new Error(apiText("requestCanceled"));
        throw error;
    } finally {
        cleanup();
    }
}

export type AgentVideoRequestParams = {
    baseUrl: string;
    apiKey: string;
    method: string;
    path: string;
    body?: unknown;
    binary?: boolean;
};

type AgentVideoProxyEnvelope = { ok?: boolean; status?: number; data?: unknown; error?: string };

export function proxyVideoRequest(params: AgentVideoRequestParams & { binary: true }, options?: RequestOptions): Promise<Blob | null>;
export function proxyVideoRequest(params: AgentVideoRequestParams, options?: RequestOptions): Promise<{ status: number; data: unknown } | null>;
/**
 * 经本地 Agent 转发一次视频接口请求（契约见 /agent/video/request）：Agent 未连接返回 null。
 * binary=false 回 JSON 信封，解出上游的 {status, data}（上游业务错误也照此返回，由调用方按状态码处理）；
 * binary=true 成功回二进制 Blob。代理自身拒绝（AgentApiError）抛原文；连不上 Agent、超时等
 * 传输层失败返回 null，调用方据此沿用原直连错误或轮询容错，不在这里编造文案。
 */
export async function proxyVideoRequest(params: AgentVideoRequestParams, options?: RequestOptions): Promise<{ status: number; data: unknown } | Blob | null> {
    const agent = resolveConnectedAgent();
    if (!agent) return null;
    const { signal, cleanup } = withTimeoutSignal(params.binary ? AGENT_VIDEO_BINARY_PROXY_TIMEOUT_MS : AGENT_MEDIA_PROXY_TIMEOUT_MS, options?.signal);
    try {
        const init: RequestInit = {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(params),
            signal,
        };
        if (params.binary) {
            const { blob, contentType } = await fetchAgentBinary(agent.endpoint, agent.token, "/agent/video/request", init);
            return contentType ? new Blob([blob], { type: contentType }) : blob;
        }
        const data = await fetchAgentJson<AgentVideoProxyEnvelope>(agent.endpoint, agent.token, "/agent/video/request", init);
        if (data.ok === false) throw new Error(scrubPresentedErrorText(data.error || apiText("requestFailed")));
        return { status: data.status ?? 200, data: data.data };
    } catch (error) {
        if (error instanceof AgentApiError) throw new Error(scrubPresentedErrorText(error.message));
        if (error instanceof DOMException && error.name === "AbortError") throw error;
        // fetch 连不上 Agent 是 TypeError，整体超时是 TimeoutError：都按传输层失败回 null。
        if (error instanceof TypeError || error instanceof DOMException) return null;
        throw error;
    } finally {
        cleanup();
    }
}

export type AgentChatCompletionsParams = {
    baseUrl: string;
    apiKey: string;
    /** chat completions 形 body（model / messages / 文本参数 / stream:false），代理原样转发到 {baseUrl}/chat/completions。 */
    body: unknown;
};

type AgentChatCompletionsEnvelope = { ok?: boolean; status?: number; data?: unknown; error?: string };

/**
 * 经本地 Agent 代理一次 chat completions（契约见 /agent/chat/completions）：Agent 未连接返回 null。
 * 与 t2a 同口径回 {status, data} 信封：data 为上游 chat completions JSON，上游业务错误也照此
 * 返回、状态码原样保留，由调用方解析 choices 或透出 error.message。代理自身拒绝
 * （AgentApiError / ok:false）抛 scrub 后原文；超时抛 chatProxyTimeout、取消抛 requestCanceled，
 * 不吞成 null。
 */
export async function tryAgentChatCompletions(params: AgentChatCompletionsParams, options?: RequestOptions): Promise<{ status: number; data: unknown } | null> {
    const agent = resolveConnectedAgent();
    if (!agent) return null;
    const { signal, cleanup } = withTimeoutSignal(AGENT_CHAT_PROXY_TIMEOUT_MS, options?.signal);
    try {
        const data = await fetchAgentJson<AgentChatCompletionsEnvelope>(agent.endpoint, agent.token, "/agent/chat/completions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(params),
            signal,
        });
        if (data.ok === false) throw new Error(scrubPresentedErrorText(data.error || apiText("requestFailed")));
        return { status: data.status ?? 200, data: data.data };
    } catch (error) {
        if (error instanceof AgentApiError) throw new Error(scrubPresentedErrorText(error.message));
        if (error instanceof DOMException && error.name === "TimeoutError") throw new Error(apiText("chatProxyTimeout"));
        if (error instanceof DOMException && error.name === "AbortError") throw new Error(apiText("requestCanceled"));
        throw error;
    } finally {
        cleanup();
    }
}
