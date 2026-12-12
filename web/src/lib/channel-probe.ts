import { fetchAgentModelList } from "@/services/api/canvas-agent";
import { scrubPresentedErrorText } from "@/services/api/request";
import { fetchChannelModels } from "@/services/api/image";
import { useAgentStore } from "@/stores/use-agent-store";
import type { ModelChannel } from "@/stores/use-config-store";

/** 渠道「测试连接」的整体超时：与 Agent 代理拉取模型列表的服务端 15 秒口径对齐。超时后界面按超时失败展示，底层请求无法中断（既有取模型函数不接受 AbortSignal），只影响本次探测结果的呈现。 */
export const CHANNEL_PROBE_TIMEOUT_MS = 15_000;

export type ChannelDraftErrors = {
    baseUrl?: "required" | "invalid";
    apiKey?: "required";
};

/** 与 use-config-store 渠道导入路径同口径：trim 后用 URL 解析归一，去掉末尾斜杠；解析失败时返回 trim 后的原值（合法性由 validateChannelDraft 单独判定）。 */
export function normalizeChannelBaseUrl(value: string) {
    const trimmed = value.trim();
    try {
        const url = new URL(trimmed);
        url.hash = "";
        return url.toString().replace(/\/+$/, "");
    } catch {
        return trimmed;
    }
}

/** 保存前/探测前的字段校验：baseUrl 必填且必须是带 hostname 的 http/https 地址（与 store 的 isHttpBaseUrl 同口径），API Key 必填。 */
export function validateChannelDraft(channel: Pick<ModelChannel, "baseUrl" | "apiKey">): ChannelDraftErrors {
    const errors: ChannelDraftErrors = {};
    const baseUrl = channel.baseUrl.trim();
    if (!baseUrl) {
        errors.baseUrl = "required";
    } else {
        try {
            const url = new URL(baseUrl);
            if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) errors.baseUrl = "invalid";
        } catch {
            errors.baseUrl = "invalid";
        }
    }
    if (!channel.apiKey.trim()) errors.apiKey = "required";
    return errors;
}

export type ChannelProbeFailureKind = "auth" | "timeout" | "network" | "http" | "unknown";

/**
 * 把取模型链路归一后的错误文案粗分为界面标签；原文始终完整展示，分类只决定前缀标签。
 * 文案来源是 readAxiosError 的归一结果：优先上游响应体原文，其次按 HTTP 状态推断的中/英文案，再次是 axios 自身信息。
 */
export function classifyChannelProbeError(message: string): ChannelProbeFailureKind {
    if (/401|403|unauthori[sz]ed|authentication|invalid[ _-]?api[ _-]?key|鉴权|未授权|身份验证/i.test(message)) return "auth";
    if (/timeout|timed out|ETIMEDOUT|ECONNABORTED|超时/i.test(message)) return "timeout";
    if (/HTTP\s*\d{3}|\(\d{3}\)|\b[45]\d{2}\b/.test(message)) return "http";
    if (/network|failed to fetch|ERR_NETWORK|CORS|跨域|请求失败|request failed/i.test(message)) return "network";
    return "unknown";
}

export type ChannelProbeResult = { ok: true; models: string[]; via: "direct" | "agent" } | { ok: false; kind: ChannelProbeFailureKind; message: string };

export type ChannelProbeDeps = {
    /** 直连取模型；默认 fetchChannelModels（与「选择模型」弹窗同一条路径）。 */
    fetchDirect?: (channel: ModelChannel) => Promise<string[]>;
    /** Agent 代理取模型；返回 null 表示代理不可用（未连接或协议不支持）。默认与 ModelSelectModal 的回退条件一致。 */
    fetchViaAgent?: (channel: ModelChannel) => Promise<string[] | null>;
    timeoutMs?: number;
    /** 超时时展示的文案，由调用方按当前语言传入。 */
    timeoutMessage?: string;
};

async function defaultFetchViaAgent(channel: ModelChannel): Promise<string[] | null> {
    const agent = useAgentStore.getState();
    const endpoint = agent.url.trim().replace(/\/$/, "");
    const agentToken = agent.token.trim();
    if (!endpoint || !agentToken || channel.apiFormat === "gemini") return null;
    return fetchAgentModelList(endpoint, agentToken, channel.baseUrl, channel.apiKey);
}

function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error || "");
}

/**
 * 用与「选择模型」弹窗完全相同的口径探测渠道连通性：先直连拉模型列表，直连失败且本地 Agent
 * 可用时改走 Agent 代理；两边都失败时报直连的原始错误。整体受 CHANNEL_PROBE_TIMEOUT_MS 约束。
 * 本函数不抛错，失败统一归一为 { ok: false, kind, message }。
 */
export async function probeChannelConnection(channel: ModelChannel, deps: ChannelProbeDeps = {}): Promise<ChannelProbeResult> {
    const fetchDirect = deps.fetchDirect || fetchChannelModels;
    const fetchViaAgent = deps.fetchViaAgent || defaultFetchViaAgent;
    const timeoutMs = deps.timeoutMs ?? CHANNEL_PROBE_TIMEOUT_MS;

    const run = async (): Promise<ChannelProbeResult> => {
        try {
            const models = await fetchDirect(channel);
            return { ok: true, models, via: "direct" };
        } catch (directError) {
            try {
                const models = await fetchViaAgent(channel);
                if (models) return { ok: true, models, via: "agent" };
            } catch {
                // 代理也失败时按既有口径报直连错误，代理错误不覆盖它。
            }
            const message = scrubPresentedErrorText(errorMessage(directError), [channel.apiKey]);
            return { ok: false, kind: classifyChannelProbeError(message), message };
        }
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<ChannelProbeResult>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, kind: "timeout", message: deps.timeoutMessage || `Connection timed out after ${Math.round(timeoutMs / 1000)}s` }), timeoutMs);
    });
    try {
        return await Promise.race([run(), timeout]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}
