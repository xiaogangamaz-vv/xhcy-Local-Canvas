import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { zodToJsonSchema } from "zod-to-json-schema";

import { toolDescriptions, toolInputSchemas, toolNames } from "../canvas/schemas.js";
import { AGENT_PROMPT } from "../config.js";
import { errorMessage } from "../utils/value.js";
import { appendCostEntry, GENERATION_TOOL_NAMES } from "./cost-ledger.js";
import { getDefaultNativeHistoryStore, type NativeContentPart, type NativeHistoryStore, type NativeMessage, type NativeToolCall } from "./native-history.js";
import type { AgentEmit } from "./types.js";

/** 原生模式使用的 OpenAI 兼容模型配置；apiKey 只进请求头，不写日志、不落盘。 */
export type NativeModelConfig = { baseUrl: string; apiKey: string; model: string };

/** 原生模式的外部依赖：画布工具执行入口、模型配置与站点工作区路径。 */
export type NativeDeps = {
    callTool: (name: unknown, input: unknown) => Promise<unknown>;
    modelConfig: NativeModelConfig;
    workspacePath?: string;
    /** 会话历史存储；默认用配置目录的落盘存储，测试可注入临时目录的实例。 */
    historyStore?: NativeHistoryStore;
    /** 成本账本所在目录；默认配置目录，测试可注入临时目录。 */
    costLedgerDir?: string;
    /** 模型服务空闲超时（毫秒）；默认 UPSTREAM_IDLE_TIMEOUT_MS，测试可注入更小值。 */
    idleTimeoutMs?: number;
    /** 上游可重试失败的退避间隔（毫秒）；默认 [1000, 3000]（最多再试 2 次），测试可注入更小值。 */
    retryDelaysMs?: number[];
    /** 跳过生成类工具的付费确认关卡；默认不跳过（关卡开启），仅测试等无面板场景显式设置。 */
    skipGenerationApproval?: boolean;
};

/** 用户随本轮消息附带的文件；原生模式只把图片转成多模态内容发给模型。 */
export type NativeAttachment = { name?: string; type?: string; dataUrl?: string };

/** 单轮任务的可选参数：跨轮会话、启用技能与附件。 */
export type NativeTurnOptions = {
    conversationId?: string;
    skillName?: string;
    attachments?: NativeAttachment[];
};

/** 单轮任务内模型与工具的最大往返轮数，防止模型无限调用工具。 */
const MAX_ROUNDS = 24;

/** 模型服务空闲超时：连续无任何数据返回超过 90 秒判定请求卡死，中断并报错；流式输出只要持续有数据就不受影响，用户手动停止优先。 */
const UPSTREAM_IDLE_TIMEOUT_MS = 90_000;

const NATIVE_MODE_NOTE = "你现在运行在画布的原生模式下：没有外部编程工具，所有画布操作都通过本轮提供的工具完成，工具结果会直接返回给你。完成任务后，用简洁中文向用户汇报做了什么；涉及费用的生成动作，仍按上文纪律先经用户确认再执行。";

/** 正在运行的原生任务的中断控制器，按 conversationId（无会话时用随机键）索引。 */
const activeNativeTurns = new Map<string, AbortController>();

/**
 * 中断正在运行的原生任务：给出 conversationId 时只停该会话，否则停全部。
 * 返回是否确有任务被中断。
 */
export function interruptNativeTurn(conversationId?: string) {
    if (conversationId) {
        const controller = activeNativeTurns.get(conversationId);
        if (!controller) return false;
        controller.abort();
        return true;
    }
    if (!activeNativeTurns.size) return false;
    for (const controller of activeNativeTurns.values()) controller.abort();
    return true;
}

/** 沿用 Codex 客户端的定位逻辑，判断随包的 Codex CLI 执行文件是否存在。 */
export function isCodexAvailable() {
    try {
        const require = createRequire(import.meta.url);
        const bin = path.join(path.dirname(require.resolve("@openai/codex/package.json")), "bin", "codex.js");
        return fs.existsSync(bin);
    } catch {
        return false;
    }
}

let cachedTools: unknown[] | null = null;

/** 将现有画布工具定义转换为 OpenAI tools 格式（全量构建一次后缓存）。 */
function nativeTools() {
    cachedTools ??= toolNames.map((name) => {
        const parameters = zodToJsonSchema(toolInputSchemas[name], { target: "openApi3", $refStrategy: "none" }) as Record<string, unknown>;
        delete parameters.$schema;
        return { type: "function", function: { name, description: toolDescriptions[name], parameters } };
    });
    return cachedTools;
}

/** 技能 references 注入上限：单文件与总量都设上限，避免参考文件把上下文撑爆（数值已在变更说明中告知用户）。 */
const SKILL_REFERENCE_FILE_MAX_BYTES = 32_000;
const SKILL_REFERENCES_TOTAL_MAX_BYTES = 64_000;

/** 读取工作区技能的 SKILL.md 正文与 references/ 参考文件；找不到 SKILL.md 时记一条日志并返回 null，不中断任务。 */
async function loadSkillPack(workspacePath: string | undefined, skillName: string, emit: AgentEmit) {
    if (!workspacePath || /[/\\]/.test(skillName) || skillName === "." || skillName === "..") {
        emit("agent_log", { text: `技能「${skillName}」名称无效或工作区未知，本轮不注入技能正文` });
        return null;
    }
    const skillDir = path.join(workspacePath, ".agents", "skills", skillName);
    let body: string;
    try {
        body = await fs.promises.readFile(path.join(skillDir, "SKILL.md"), "utf8");
    } catch {
        emit("agent_log", { text: `未找到技能「${skillName}」的 SKILL.md，本轮不注入技能正文` });
        return null;
    }
    const references: { name: string; content: string }[] = [];
    try {
        const entries = (await fs.promises.readdir(path.join(skillDir, "references"), { withFileTypes: true }))
            .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
            .map((entry) => entry.name)
            .sort();
        let totalBytes = 0;
        for (const name of entries) {
            if (totalBytes >= SKILL_REFERENCES_TOTAL_MAX_BYTES) {
                emit("agent_log", { text: `技能「${skillName}」的参考文件总量已达注入上限，其余文件本轮不注入` });
                break;
            }
            const raw = await fs.promises.readFile(path.join(skillDir, "references", name), "utf8");
            const truncated = Buffer.byteLength(raw, "utf8") > SKILL_REFERENCE_FILE_MAX_BYTES ? `${raw.slice(0, SKILL_REFERENCE_FILE_MAX_BYTES)}\n（该参考文件过长，已截断）` : raw;
            totalBytes += Buffer.byteLength(truncated, "utf8");
            references.push({ name, content: truncated });
        }
    } catch {
        /* 没有 references 目录的技能很常见，静默跳过即可。 */
    }
    return { body, references };
}

/** 把本轮附件转成用户消息内容：图片转 image_url 部分，非图片忽略并记日志。 */
function buildUserContent(prompt: string, attachments: NativeAttachment[] | undefined, emit: AgentEmit): string | NativeContentPart[] {
    const images: NativeContentPart[] = [];
    for (const attachment of attachments || []) {
        const type = String(attachment?.type || "");
        const dataUrl = String(attachment?.dataUrl || "");
        if (type.startsWith("image/") && dataUrl.startsWith("data:") && dataUrl.includes(";base64,")) {
            images.push({ type: "image_url", image_url: { url: dataUrl } });
        } else {
            emit("agent_log", { text: `已忽略附件「${String(attachment?.name || "未命名")}」：原生模式只接收图片附件` });
        }
    }
    return images.length ? [{ type: "text", text: prompt }, ...images] : prompt;
}

/** 使用用户自己的 OpenAI 兼容模型执行一轮带画布工具的 Agent 任务。 */
export async function runNativeTurn(prompt: string, emit: AgentEmit, deps: NativeDeps, options: NativeTurnOptions = {}) {
    if (!prompt.trim()) return;
    const conversationId = String(options.conversationId || "").trim();
    const controller = new AbortController();
    const registryKey = conversationId || crypto.randomUUID();
    activeNativeTurns.set(registryKey, controller);
    const historyStore = deps.historyStore ?? getDefaultNativeHistoryStore();
    const history = conversationId ? historyStore.get(conversationId) : [];
    /** 本轮成本累计：每收到一次模型回复记一行 call，整轮结束再记一行 turn 汇总。 */
    const cost = { modelCalls: 0, promptTokens: 0, completionTokens: 0, hasUsage: false, toolCalls: 0, generationCalls: 0 };
    try {
        const messages: NativeMessage[] = [{ role: "system", content: `${AGENT_PROMPT}\n\n${NATIVE_MODE_NOTE}` }];
        if (options.skillName) {
            const skillName = String(options.skillName).trim();
            const pack = await loadSkillPack(deps.workspacePath, skillName, emit);
            if (pack) {
                const referenceText = pack.references.length ? `\n\n以下是该技能的参考文件，同样按它执行：${pack.references.map((ref) => `\n\n--- references/${ref.name} ---\n${ref.content}`).join("")}` : "";
                messages.push({
                    role: "system",
                    content: `以下是本轮启用的技能「${skillName}」的 SKILL.md 正文，请按它执行。\n\n${pack.body}${referenceText}`,
                });
            }
        }
        messages.push(...history);
        const turnStart = messages.length;
        messages.push({ role: "user", content: buildUserContent(prompt, options.attachments, emit) });
        emit("agent_log", { text: `正在请求模型服务：${chatCompletionsUrl(deps.modelConfig)}（模型 ${deps.modelConfig.model}）` });
        const turnKey = crypto.randomUUID();
        for (let round = 0; round < MAX_ROUNDS; round++) {
            if (controller.signal.aborted) throw new Error("已被用户停止");
            const itemId = `${turnKey}-message-${round}`;
            const reply = await requestChatCompletion(deps.modelConfig, messages, (delta) => {
                emit("agent_event", { agent: "native", type: "item.updated", item: { type: "agent_message", id: itemId, delta } });
            }, controller.signal, deps.idleTimeoutMs, deps.retryDelaysMs, (attempt, error) => {
                emit("agent_log", { text: `模型服务暂时不可用（${errorMessage(error)}），正在进行第 ${attempt} 次重试…` });
            });
            const callGenerationCalls = reply.toolCalls.filter((call) => GENERATION_TOOL_NAMES.has(call.function.name)).length;
            cost.modelCalls += 1;
            cost.toolCalls += reply.toolCalls.length;
            cost.generationCalls += callGenerationCalls;
            if (reply.usage) {
                cost.hasUsage = true;
                cost.promptTokens += reply.usage.promptTokens || 0;
                cost.completionTokens += reply.usage.completionTokens || 0;
            }
            appendCostEntry({
                type: "call",
                ts: new Date().toISOString(),
                conversationId: conversationId || null,
                model: deps.modelConfig.model,
                promptTokens: reply.usage?.promptTokens ?? null,
                completionTokens: reply.usage?.completionTokens ?? null,
                toolCalls: reply.toolCalls.length,
                generationCalls: callGenerationCalls,
            }, deps.costLedgerDir);
            messages.push({ role: "assistant", content: reply.content || null, ...(reply.toolCalls.length ? { tool_calls: reply.toolCalls } : {}) });
            if (reply.content) emit("agent_event", { agent: "native", type: "item.completed", item: { type: "agent_message", id: itemId, text: reply.content } });
            if (!reply.toolCalls.length) {
                if (conversationId) historyStore.set(conversationId, [...history, ...messages.slice(turnStart)], { model: deps.modelConfig.model });
                emit("agent_done", { agent: "native", code: 0 });
                return;
            }
            for (const call of reply.toolCalls) {
                messages.push({ role: "tool", tool_call_id: call.id, content: await runNativeToolCall(call, emit, deps, { conversationId, signal: controller.signal }) });
                if (controller.signal.aborted) throw new Error("已被用户停止");
            }
        }
        emit("agent_error", { message: `已达到单轮最大工具调用轮数（${MAX_ROUNDS} 轮），本次任务已停止` });
        emit("agent_done", { agent: "native", code: 1 });
    } catch (error) {
        if (controller.signal.aborted) {
            emit("agent_error", { message: "已被用户停止" });
        } else {
            emit("agent_error", { message: errorMessage(error) });
        }
        emit("agent_done", { agent: "native", code: 1 });
    } finally {
        if (cost.modelCalls > 0) {
            appendCostEntry({
                type: "turn",
                ts: new Date().toISOString(),
                conversationId: conversationId || null,
                model: deps.modelConfig.model,
                promptTokens: cost.hasUsage ? cost.promptTokens : null,
                completionTokens: cost.hasUsage ? cost.completionTokens : null,
                toolCalls: cost.toolCalls,
                generationCalls: cost.generationCalls,
            }, deps.costLedgerDir);
        }
        if (activeNativeTurns.get(registryKey) === controller) activeNativeTurns.delete(registryKey);
    }
}

/** 付费确认等待上限：5 分钟无人应答按拒绝处理，避免回合无限挂起（数值已在变更说明中告知用户）。 */
const NATIVE_APPROVAL_TIMEOUT_MS = 300_000;

/** 等待面板应答的付费确认请求：requestId → 决策兑现函数。 */
const pendingNativeApprovals = new Map<string, (decision: string) => void>();

/** 已选择「本会话不再询问」的会话（Agent 进程存活期内有效）。 */
const generationApprovedConversations = new Set<string>();

/** 面板回传付费确认决定时兑现等待中的请求；请求不存在或已超时返回 false。 */
export function resolveNativeApproval(requestId: string, decision: string): boolean {
    const finish = pendingNativeApprovals.get(requestId);
    if (!finish) return false;
    finish(decision);
    return true;
}

/** 生成类工具的人话摘要，展示在付费确认卡上。 */
function generationApprovalSummary(name: string, input: unknown): string {
    const label = name === "canvas_run_generation" ? "运行生成节点" : name.includes("video") ? "生成视频" : name.includes("image") ? "生成图片" : name.includes("audio") ? "生成音频" : "生成文本";
    const prompt = input && typeof input === "object" && "prompt" in input ? String((input as { prompt?: unknown }).prompt || "") : "";
    const flat = prompt.replace(/\s+/g, " ").trim();
    return flat ? `即将${label}（会产生费用）：${flat.length > 80 ? `${flat.slice(0, 80)}…` : flat}` : `即将${label}（会产生费用）`;
}

/**
 * 生成类工具执行前向面板发确认请求并原地等待决定（复用 Codex 审批卡通道）。
 * 拒绝/超时/被停止都按「跳过本次生成」处理并把原因回给模型收尾，不算工具失败；关卡自身异常一律按拒绝处理（fail-closed）。
 */
function requestNativeApproval(call: NativeToolCall, input: unknown, emit: AgentEmit, signal?: AbortSignal): Promise<string> {
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
        let settled = false;
        const finish = (decision: string) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            pendingNativeApprovals.delete(requestId);
            emit("codex_approval_resolved", { requestId, decision });
            resolve(decision);
        };
        const timer = setTimeout(() => finish("decline"), NATIVE_APPROVAL_TIMEOUT_MS);
        timer.unref?.();
        pendingNativeApprovals.set(requestId, finish);
        signal?.addEventListener("abort", () => finish("cancel"), { once: true });
        emit("codex_approval", { requestId, method: "native_generation", reason: generationApprovalSummary(call.function.name, input), agent: "native" });
    });
}

/** 执行一次工具调用，广播工具活动事件，并返回回填给模型的结果文本。生成类工具先过付费确认关卡。 */
async function runNativeToolCall(call: NativeToolCall, emit: AgentEmit, deps: NativeDeps, gate: { conversationId?: string; signal?: AbortSignal } = {}) {
    const name = call.function.name;
    let input: unknown = {};
    try {
        input = JSON.parse(call.function.arguments || "{}");
    } catch {
        input = {};
    }
    if (!deps.skipGenerationApproval && GENERATION_TOOL_NAMES.has(name) && !(gate.conversationId && generationApprovedConversations.has(gate.conversationId))) {
        let decision = "decline";
        try {
            decision = await requestNativeApproval(call, input, emit, gate.signal);
        } catch {
            decision = "decline";
        }
        if (decision === "acceptForSession" && gate.conversationId) generationApprovedConversations.add(gate.conversationId);
        if (decision !== "accept" && decision !== "acceptForSession") {
            const skipped = "用户未确认本次生成，已跳过。请勿重试这次生成，向用户说明情况并等待下一步指示。";
            emit("agent_event", { agent: "native", type: "item.started", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input } });
            emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, result: skipped } });
            return skipped;
        }
    }
    emit("agent_event", { agent: "native", type: "item.started", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input } });
    try {
        const result = await deps.callTool(name, input);
        emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, result } });
        return typeof result === "string" ? result : JSON.stringify(result ?? null);
    } catch (error) {
        const message = errorMessage(error);
        emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, error: { message } } });
        return `工具调用失败：${message}`;
    }
}

/** 流式请求失败且疑似不支持流式时，回退为非流式请求。 */
class StreamFallbackError extends Error {}

/** 上游 HTTP 失败（带状态码与响应摘要），供重试分类使用；message 与原先的报错文案一致。 */
class UpstreamHttpError extends Error {
    constructor(readonly status: number, readonly detail: string) {
        super(`模型服务请求失败（HTTP ${status}）${detail ? `：${detail}` : ""}`);
    }
}

/** 上游失败的退避间隔默认值：最多再试 2 次（数值已在变更说明中告知用户）。 */
const UPSTREAM_RETRY_DELAYS_MS = [1000, 3000];

/**
 * 判断上游失败是否值得重试：限流（余额/配额耗尽伪装的 429 除外）、网关与服务不可用、网络层错误。
 * 空闲超时不在此列（上游已挂起，重试只会让用户等更久）；参数/鉴权类错误重试也不会变好。
 */
function isRetryableUpstreamError(error: unknown): boolean {
    if (error instanceof UpstreamHttpError) {
        if (![429, 502, 503, 504].includes(error.status)) return false;
        return !/insufficient|quota|balance|余额|配额|欠费/i.test(error.detail);
    }
    return error instanceof TypeError;
}

/** 可被用户停止打断的等待。 */
function sleepWithAbort(ms: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(new Error("已被用户停止"));
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(new Error("已被用户停止"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

/**
 * 请求一次聊天补全，优先流式输出文本增量，不支持流式时自动回退。
 * 上游可重试失败（限流/5xx/网络抖动）且本轮尚未产出任何文本时，按退避间隔重试流式请求；
 * 已产出文本绝不重试（会重复输出、可能重复执行工具）；流式重试用尽后仍走一次非流式回退。
 */
async function requestChatCompletion(config: NativeModelConfig, messages: NativeMessage[], onDelta: (text: string) => void, signal: AbortSignal, idleTimeoutMs?: number, retryDelaysMs: number[] = UPSTREAM_RETRY_DELAYS_MS, onRetry?: (attempt: number, error: unknown) => void) {
    let emitted = false;
    const trackingDelta = (text: string) => {
        if (text) emitted = true;
        onDelta(text);
    };
    for (let attempt = 0; ; attempt++) {
        try {
            return await postChatCompletion(config, messages, true, trackingDelta, signal, idleTimeoutMs);
        } catch (error) {
            if (error instanceof StreamFallbackError && !signal.aborted) return postChatCompletion(config, messages, false, trackingDelta, signal, idleTimeoutMs);
            if (emitted || signal.aborted || !isRetryableUpstreamError(error)) throw error;
            if (attempt >= retryDelaysMs.length) return postChatCompletion(config, messages, false, trackingDelta, signal, idleTimeoutMs);
            onRetry?.(attempt + 1, error);
            await sleepWithAbort(retryDelaysMs[attempt] + Math.floor(Math.random() * 500), signal);
        }
    }
}

/** 模型服务返回的 token 用量；服务不给 usage 时为 null。 */
type NativeUsage = { promptTokens: number | null; completionTokens: number | null };

/** 把 OpenAI 形状的 usage 字段转成内部记录；两个字段都没有时返回 null。 */
function toNativeUsage(usage: { prompt_tokens?: number; completion_tokens?: number } | undefined): NativeUsage | null {
    if (!usage || (typeof usage.prompt_tokens !== "number" && typeof usage.completion_tokens !== "number")) return null;
    return { promptTokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : null, completionTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : null };
}

/**
 * 在用户停止信号之上叠一层空闲超时：poke() 表示刚收到数据、重置计时；
 * 连续 UPSTREAM_IDLE_TIMEOUT_MS 无数据则自动中断，并用 timedOut() 与用户手动停止区分。
 */
function createIdleAbort(upstream: AbortSignal, idleTimeoutMs: number) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const onUpstreamAbort = () => controller.abort();
    if (upstream.aborted) controller.abort();
    else upstream.addEventListener("abort", onUpstreamAbort, { once: true });
    const poke = () => {
        if (controller.signal.aborted) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, idleTimeoutMs);
        timer.unref?.();
    };
    poke();
    return {
        signal: controller.signal,
        poke,
        timedOut: () => timedOut,
        dispose: () => {
            if (timer) clearTimeout(timer);
            upstream.removeEventListener("abort", onUpstreamAbort);
        },
    };
}

/** 与网页端 buildApiUrl 同规则：渠道地址未以 /v1 结尾时补上，避免只填域名时请求落到站点首页而非 API。 */
export function normalizeChatBaseUrl(baseUrl: string) {
    const trimmed = baseUrl.trim().replace(/\/+$/, "");
    return trimmed.toLowerCase().endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

/** 本轮实际请求的聊天补全地址（不含密钥），用于日志与报错定位。 */
function chatCompletionsUrl(config: NativeModelConfig) {
    return `${normalizeChatBaseUrl(config.baseUrl)}/chat/completions`;
}

/** 向 {baseUrl}/chat/completions 发送一次请求并解析回复；上游长时间无响应时中断并给出可读原因，不再无限等待。 */
async function postChatCompletion(config: NativeModelConfig, messages: NativeMessage[], stream: boolean, onDelta: (text: string) => void, signal: AbortSignal, idleTimeoutMs = UPSTREAM_IDLE_TIMEOUT_MS) {
    const idle = createIdleAbort(signal, idleTimeoutMs);
    const url = chatCompletionsUrl(config);
    try {
        const response = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
            body: JSON.stringify({ model: config.model, messages, tools: nativeTools(), stream, ...(stream ? { stream_options: { include_usage: true } } : {}) }),
            signal: idle.signal,
        });
        if (!response.ok) {
            const detail = (await response.text().catch(() => "")).slice(0, 300);
            if (stream && [400, 404, 405, 415, 422].includes(response.status)) throw new StreamFallbackError();
            throw new UpstreamHttpError(response.status, detail);
        }
        if (stream && response.headers.get("content-type")?.includes("text/event-stream") && response.body) {
            return await readStreamingCompletion(response.body, onDelta, idle.poke);
        }
        let data: { choices?: Array<{ message?: { content?: string | null; tool_calls?: NativeToolCall[] } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
        try {
            data = (await response.json()) as typeof data;
        } catch {
            throw new Error(`模型服务返回的不是 JSON（HTTP ${response.status}），多半是渠道地址不对：本次请求 ${url}，渠道地址应以 /v1 结尾`);
        }
        const message = data.choices?.[0]?.message;
        const content = message?.content || "";
        if (content) onDelta(content);
        return { content, toolCalls: message?.tool_calls || [], usage: toNativeUsage(data.usage) };
    } catch (error) {
        if (idle.timedOut()) {
            throw new Error(`模型服务连续 ${Math.round(idleTimeoutMs / 1000)} 秒没有任何响应，已中断本次请求；请检查网络与模型配置（例如纯文本模型收到图片输入时，上游可能直接不响应）`);
        }
        throw error;
    } finally {
        idle.dispose();
    }
}

/** 解析 SSE 流式补全，累积文本增量与分片到达的工具调用；每收到一块数据回调 onChunk 以重置空闲超时。 */
async function readStreamingCompletion(body: ReadableStream<Uint8Array>, onDelta: (text: string) => void, onChunk?: () => void) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let usage: NativeUsage | null = null;
    const toolCalls = new Map<number, NativeToolCall>();
    const consume = (line: string) => {
        if (!line.startsWith("data:")) return;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") return;
        let chunk: { choices?: Array<{ delta?: { content?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
        try {
            chunk = JSON.parse(data);
        } catch {
            return;
        }
        if (chunk.usage) usage = toNativeUsage(chunk.usage) ?? usage;
        const delta = chunk.choices?.[0]?.delta;
        if (!delta) return;
        if (delta.content) {
            content += delta.content;
            onDelta(delta.content);
        }
        for (const part of delta.tool_calls || []) {
            const index = part.index ?? 0;
            const current = toolCalls.get(index) || { id: "", type: "function" as const, function: { name: "", arguments: "" } };
            if (part.id) current.id = part.id;
            if (part.function?.name) current.function.name += part.function.name;
            if (part.function?.arguments) current.function.arguments += part.function.arguments;
            toolCalls.set(index, current);
        }
    };
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        onChunk?.();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        lines.forEach(consume);
    }
    if (buffer) consume(buffer);
    const calls = [...toolCalls.values()].filter((call) => call.function.name);
    calls.forEach((call, index) => {
        if (!call.id) call.id = `native-tool-${index}`;
    });
    return { content, toolCalls: calls, usage };
}
