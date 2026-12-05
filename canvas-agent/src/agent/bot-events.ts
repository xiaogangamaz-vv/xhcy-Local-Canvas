import { isAgentErrorCode, type AgentErrorCode, type BotEvent, type BotEventEnvelope } from "./host.js";
import type { JsonRecord } from "../utils/value.js";

/**
 * F2 协议翻译层：把 provider 内部的既有方言事件（SSE 的 agent_event / agent_error / agent_done 三种）
 * 在宿主边界收敛为统一的 BotEvent 信封（SSE 单一 bot_event 通道）。provider 内部 emit 保持各自方言
 * 不动（各自的单测与 TurnResult 派生逻辑都建立在方言上），翻译只发生在两个宿主出口：
 * http.ts 的 emit（provider 路由与 Codex appEmit）与 Codex 专属路由的 lifecycleEmit。
 * 映射纪律：面板既有消费面逐项无损——正文/思考的增量与定稿分开（delta/message、thinking/thinking done）、
 * 工具与活动类 item 的原始形状整份保留在 item 字段里（面板按 itemType 选渲染），归一字段（name/input/
 * is_error/text）只是便利视图；认不出的方言进 raw 兜底，不静默丢弃。
 */

/** 是否是回合事件通道的方言类型（需要翻译的三种）；其余 SSE 类型（hello/chat_message/codex_approval 等）不经翻译。 */
export function isLegacyTurnEventType(type: string): boolean {
    return type === "agent_event" || type === "agent_error" || type === "agent_done";
}

function record(value: unknown): JsonRecord {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function text(value: unknown): string {
    return typeof value === "string" ? value : "";
}

/** 把上游 turn 错误（字符串或 {message, code?} 形状）归一成 {message, code?}；无有效 message 时返回 undefined。 */
function turnError(value: unknown): { message: string; code?: AgentErrorCode } | undefined {
    if (typeof value === "string") return value ? { message: value } : undefined;
    const item = record(value);
    const message = text(item.message);
    if (!message) return undefined;
    return { message, ...(isAgentErrorCode(item.code) ? { code: item.code } : {}) };
}

/**
 * 翻译一条方言事件为 BotEvent；type 不是回合方言时返回 null（调用方按原样放行）。
 * payload 里的 agent/threadId/turnId/sourceClientId/replayed 是作用域，不进事件体，由 botEventEnvelope 装信封。
 */
export function translateLegacyTurnEvent(type: string, payload: unknown): BotEvent | null {
    const data = record(payload);
    if (type === "agent_error") {
        return { t: "error", message: text(data.message), ...(isAgentErrorCode(data.code) ? { code: data.code } : {}), fatal: true };
    }
    if (type === "agent_done") {
        const code = typeof data.code === "number" ? data.code : 0;
        const usage = data.usage && typeof data.usage === "object" && !Array.isArray(data.usage) ? (data.usage as Record<string, unknown>) : undefined;
        return { t: "done", code, ...(usage ? { usage } : {}) };
    }
    if (type !== "agent_event") return null;
    const eventType = text(data.type);
    const item = record(data.item);
    switch (eventType) {
        case "thread.started":
            return { t: "thread_started" };
        case "turn.started":
            return { t: "turn_started" };
        case "turn.completed": {
            const error = turnError(data.error);
            return {
                t: "turn_completed",
                ...(text(data.status) ? { status: text(data.status) } : {}),
                ...(error ? { error } : {}),
                ...(typeof data.duration_ms === "number" ? { duration_ms: data.duration_ms } : {}),
            };
        }
        case "plan.updated":
            return { t: "plan", plan: data.plan, ...(data.explanation !== undefined ? { explanation: data.explanation } : {}), ...(text(data.status) ? { status: text(data.status) } : {}) };
        case "plan.detail":
            // AG-1 批 2：完整计划原样下发，面板渲染计划卡；缺 plan 字段时仍翻译、面板侧降级渲染。
            return { t: "plan_detail", plan: data.plan };
        case "review.updated":
            // AG-4：自检报告原样下发，面板下一批渲染；缺 review 字段时仍翻译、面板侧忽略。
            return { t: "review", review: data.review, ...(text(data.status) ? { status: text(data.status) } : {}) };
        case "usage.updated":
            return { t: "usage", usage: record(data.usage) };
        case "server.request":
            return { t: "server_request", method: text(data.method), params: data.params, result: data.result };
        case "error": {
            const error = turnError(data.error) || (text(data.message) ? { message: text(data.message), ...(isAgentErrorCode(data.code) ? { code: data.code } : {}) } : undefined);
            // 重连中的错误（will_retry 为真）不是失败呈现：上游还在重连、回合未终局，收敛为消费者
            // 忽略的 raw 留痕——若映射成非致命 error，面板恢复层会把它还原成 item 级错误条、
            // 照样逐条生成「处理失败」日志（PT-041 二轮复验实测）；重连状态由 app-server 自身的
            // agent_log 行在日志页呈现。老事件无 will_retry 字段时维持致命口径不变。
            if (data.will_retry === true) return { t: "raw", type: eventType, payload: data };
            return { t: "error", message: error?.message || text(item.message), ...(error?.code ? { code: error.code } : {}), fatal: true };
        }
        case "item.started":
            return { t: "tool_use", id: text(item.id), name: text(item.tool), input: item.arguments, itemType: text(item.type), item };
        case "item.updated": {
            // 方言里 delta 是真增量、text 是全文更新：统一协议用 snapshot 标记区分，消费者与 replay 累计都靠它判别。
            if (item.type === "agent_message") {
                return text(item.delta) ? { t: "delta", id: text(item.id), text: text(item.delta) } : { t: "delta", id: text(item.id), text: text(item.text), snapshot: true };
            }
            if (item.type === "reasoning") {
                return text(item.delta) ? { t: "thinking", id: text(item.id), text: text(item.delta) } : { t: "thinking", id: text(item.id), text: text(item.text), snapshot: true };
            }
            return { t: "tool_update", item };
        }
        case "item.completed": {
            if (item.type === "agent_message") return { t: "message", id: text(item.id), text: text(item.text) };
            if (item.type === "reasoning") return { t: "thinking", id: text(item.id), text: text(item.summary) || text(item.text), done: true };
            if (item.type === "error") return { t: "error", ...(text(item.id) ? { id: text(item.id) } : {}), message: text(item.message) };
            const errorMessage = text(record(item.error).message);
            const isError = Boolean(errorMessage) || item.success === false;
            return {
                t: "tool_result",
                id: text(item.id),
                is_error: isError,
                ...(typeof item.result === "string" ? { text: item.result } : {}),
                itemType: text(item.type),
                item,
            };
        }
        default:
            return { t: "raw", type: eventType, payload: data };
    }
}

/** 把作用域与 BotEvent 装成线上信封；agent 优先取 payload 自带的 agent 字段，缺失时用调用方给的兜底（通道归属）。 */
export function botEventEnvelope(type: string, payload: unknown, fallbackAgent = ""): BotEventEnvelope | null {
    const event = translateLegacyTurnEvent(type, payload);
    if (!event) return null;
    const data = record(payload);
    const envelope: BotEventEnvelope = {
        v: 1,
        agent: text(data.agent) || fallbackAgent,
        event,
    };
    const threadId = text(data.threadId) || text(data.thread_id);
    const turnId = text(data.turnId) || text(data.turn_id);
    if (threadId) envelope.threadId = threadId;
    if (turnId) envelope.turnId = turnId;
    if (text(data.sourceClientId)) envelope.sourceClientId = text(data.sourceClientId);
    if (data.replayed === true) envelope.replayed = true;
    return envelope;
}
