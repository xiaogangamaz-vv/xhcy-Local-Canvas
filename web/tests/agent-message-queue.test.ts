import { describe, expect, test } from "bun:test";

import {
    emptyAgentMessageQueue,
    enqueueQueuedMessage,
    markQueuedMessageFailed,
    peekDrainEntry,
    planQueueDrain,
    removeQueuedMessage,
    takeQueuedMessage,
} from "../src/components/agent/agent-message-queue";
import type { AgentMessageQueue, AgentQueuedMessage } from "../src/stores/use-agent-store";

function entry(id: string, overrides: Partial<AgentQueuedMessage> = {}): AgentQueuedMessage {
    return {
        id,
        runtime: "native",
        conversationId: "conv-1",
        requestPrompt: `请求 ${id}`,
        rawPrompt: `原文 ${id}`,
        files: [],
        canvasReferences: [],
        skillName: "",
        ...overrides,
    };
}

function queueOf(...items: AgentQueuedMessage[]): AgentMessageQueue {
    return items.reduce((queue, item) => enqueueQueuedMessage(queue, item), emptyAgentMessageQueue());
}

const nativeCtx = { runtime: "native", conversationId: "conv-1" };

describe("忙时消息队列纯逻辑", () => {
    test("入队按 FIFO 追加，接续目标是队首", () => {
        const queue = queueOf(entry("a"), entry("b"), entry("c"));
        expect(queue.items.map((item) => item.id)).toEqual(["a", "b", "c"]);
        expect(peekDrainEntry(queue)?.id).toBe("a");
        expect(planQueueDrain(queue, nativeCtx, false)).toEqual({ action: "send", entry: queue.items[0] });
    });

    test("空队列、回合忙、已暂停依次拦下接续", () => {
        expect(planQueueDrain(emptyAgentMessageQueue(), nativeCtx, false)).toEqual({ action: "blocked", reason: "empty" });
        const queue = queueOf(entry("a"));
        expect(planQueueDrain(queue, nativeCtx, true)).toEqual({ action: "blocked", reason: "busy" });
        expect(planQueueDrain({ ...queue, paused: true }, nativeCtx, false)).toEqual({ action: "blocked", reason: "paused" });
        // 解除暂停（继续发送）后恢复可发
        expect(planQueueDrain({ ...queue, paused: false }, nativeCtx, false).action).toBe("send");
    });

    test("上下文已变不自动发：会话不一致或运行时不一致都拦", () => {
        const queue = queueOf(entry("a"));
        expect(planQueueDrain(queue, { runtime: "native", conversationId: "conv-2" }, false)).toEqual({ action: "blocked", reason: "context" });
        expect(planQueueDrain(queue, { runtime: "claude", conversationId: "conv-1" }, false)).toEqual({ action: "blocked", reason: "context" });
        // 条目本身是 claude 入队的、当前也是 claude 同会话 → 可发
        const claudeQueue = queueOf(entry("a", { runtime: "claude", conversationId: "c-1" }));
        expect(planQueueDrain(claudeQueue, { runtime: "claude", conversationId: "c-1" }, false).action).toBe("send");
    });

    test("立即发送的优先条目越过队首；会话不一致可发、运行时不一致仍拦", () => {
        const base = queueOf(entry("a"), entry("b"), entry("c"));
        const queue = { ...base, priorityId: "c" };
        expect(peekDrainEntry(queue)?.id).toBe("c");
        // 优先条目绑定的是旧会话：用户显式点发 → 允许发进当前会话
        expect(planQueueDrain(queue, { runtime: "native", conversationId: "conv-2" }, false)).toEqual({ action: "send", entry: base.items[2] });
        // 运行时不一致：优先也不能跨运行时发
        expect(planQueueDrain(queue, { runtime: "claude", conversationId: "conv-1" }, false)).toEqual({ action: "blocked", reason: "context" });
        // priorityId 指向已不存在的条目时回落到队首
        expect(peekDrainEntry({ ...base, priorityId: "gone" })?.id).toBe("a");
    });

    test("取出条目即出队并清优先标记；删除不存在的条目原样返回", () => {
        const base = { ...queueOf(entry("a"), entry("b")), priorityId: "b" };
        const taken = takeQueuedMessage(base, "b");
        expect(taken.entry?.id).toBe("b");
        expect(taken.queue.items.map((item) => item.id)).toEqual(["a"]);
        expect(taken.queue.priorityId).toBe("");
        const missing = takeQueuedMessage(base, "zzz");
        expect(missing.entry).toBeUndefined();
        expect(missing.queue).toBe(base);
        expect(removeQueuedMessage(base, "zzz")).toBe(base);
        expect(removeQueuedMessage(base, "a").items.map((item) => item.id)).toEqual(["b"]);
    });

    test("发送失败回队：回队首标错、队列暂停、优先标记清除，其余顺序不变", () => {
        const failedEntry = entry("b");
        const queue = { ...queueOf(entry("a"), entry("c")), priorityId: "b" };
        const next = markQueuedMessageFailed(queue, failedEntry, "发送失败");
        expect(next.items.map((item) => item.id)).toEqual(["b", "a", "c"]);
        expect(next.items[0].failed).toBe("发送失败");
        expect(next.paused).toBe(true);
        expect(next.priorityId).toBe("");
        // 同 id 已在队列里时不产生重复条目
        const again = markQueuedMessageFailed(queueOf(entry("b"), entry("a")), failedEntry, "发送失败");
        expect(again.items.map((item) => item.id)).toEqual(["b", "a"]);
    });
});
