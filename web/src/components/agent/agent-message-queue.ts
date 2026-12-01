import type { AgentMessageQueue, AgentQueuedMessage } from "@/stores/use-agent-store";

/**
 * 忙时消息队列的纯逻辑（native/claude 专用）：入队、取出、接续决策、失败回队。
 * 队列状态机本体在 local-agent-panel.tsx，这里只放可单测的无副作用部分。
 * 语义对齐 ComfyReel 的回合排队：回合结束自动按 FIFO 接续；用户停止则暂停保留；
 * 条目绑定入队时的 runtime+conversationId，上下文已变时不自动发、留给用户处理。
 */

export type AgentQueueContext = { runtime: string; conversationId: string };

export type AgentQueueContextStatus = "match" | "runtime" | "conversation";

export type AgentQueueDrainPlan = { action: "send"; entry: AgentQueuedMessage } | { action: "blocked"; reason: "empty" | "busy" | "paused" | "context" };

export function emptyAgentMessageQueue(): AgentMessageQueue {
    return { items: [], paused: false, contextChanged: false, priorityId: "" };
}

export function enqueueQueuedMessage(queue: AgentMessageQueue, entry: AgentQueuedMessage): AgentMessageQueue {
    return { ...queue, items: [...queue.items, entry] };
}

export function removeQueuedMessage(queue: AgentMessageQueue, id: string): AgentMessageQueue {
    if (!queue.items.some((item) => item.id === id)) return queue;
    return {
        ...queue,
        items: queue.items.filter((item) => item.id !== id),
        priorityId: queue.priorityId === id ? "" : queue.priorityId,
    };
}

/** 取出一条（发送前先出队）：返回新队列与条目；不存在时 entry 为 undefined、队列原样返回。 */
export function takeQueuedMessage(queue: AgentMessageQueue, id: string): { queue: AgentMessageQueue; entry?: AgentQueuedMessage } {
    const entry = queue.items.find((item) => item.id === id);
    if (!entry) return { queue };
    return { queue: removeQueuedMessage(queue, id), entry };
}

/** 本轮接续的目标：有优先条目（立即发送）取优先条目，否则取队首（FIFO）。 */
export function peekDrainEntry(queue: AgentMessageQueue): AgentQueuedMessage | undefined {
    if (queue.priorityId) {
        const priority = queue.items.find((item) => item.id === queue.priorityId);
        if (priority) return priority;
    }
    return queue.items[0];
}

export function queueContextStatus(entry: AgentQueuedMessage, context: AgentQueueContext): AgentQueueContextStatus {
    if (entry.runtime !== context.runtime) return "runtime";
    if (entry.conversationId !== context.conversationId) return "conversation";
    return "match";
}

/**
 * 接续决策（纯函数，面板在 agent_done / 继续 / 立即发送时调用）：
 * 空队列、回合仍忙、已暂停依次拦下；上下文核对——普通队首必须 runtime+conversationId 全对，
 * 优先条目是用户显式点的「立即发送」，只要求 runtime 一致（允许发进当前会话），runtime 不一致照样拦。
 */
export function planQueueDrain(queue: AgentMessageQueue, context: AgentQueueContext, busy: boolean): AgentQueueDrainPlan {
    const entry = peekDrainEntry(queue);
    if (!entry) return { action: "blocked", reason: "empty" };
    if (busy) return { action: "blocked", reason: "busy" };
    if (queue.paused) return { action: "blocked", reason: "paused" };
    const status = queueContextStatus(entry, context);
    const isPriority = Boolean(queue.priorityId) && entry.id === queue.priorityId;
    if (status === "runtime" || (status === "conversation" && !isPriority)) return { action: "blocked", reason: "context" };
    return { action: "send", entry };
}

/**
 * 重放发送失败：条目回到队首并标错，队列转暂停——不静默吞、不自动连环重试，
 * 留给用户删除或点「继续发送」重试。priorityId 一并清掉，避免恢复时又先发这条失败的。
 */
export function markQueuedMessageFailed(queue: AgentMessageQueue, entry: AgentQueuedMessage, error: string): AgentMessageQueue {
    const rest = queue.items.filter((item) => item.id !== entry.id);
    return { ...queue, items: [{ ...entry, failed: error }, ...rest], paused: true, priorityId: "" };
}
