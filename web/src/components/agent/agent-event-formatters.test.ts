// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { fromBotEventEnvelope, type BotEventEnvelope } from "./agent-event-formatters";

/** F2 对账：面板侧 BotEvent 信封还原表（与 canvas-agent bot-events.ts 的翻译表成对锁定）。 */
describe("fromBotEventEnvelope", () => {
    const envelope = (event: BotEventEnvelope["event"], extra: Partial<BotEventEnvelope> = {}): BotEventEnvelope => ({ v: 1, agent: "claude", threadId: "th-1", turnId: "tu-1", ...extra, event });

    test("作用域同时写 camel 与 snake 两份（plan.updated 分支读 turn_id）", () => {
        const dispatch = fromBotEventEnvelope(envelope({ t: "plan", plan: [{ step: "一" }] }));
        expect(dispatch.kind).toBe("event");
        if (dispatch.kind !== "event") return;
        expect(dispatch.payload.threadId).toBe("th-1");
        expect(dispatch.payload.thread_id).toBe("th-1");
        expect(dispatch.payload.turnId).toBe("tu-1");
        expect(dispatch.payload.turn_id).toBe("tu-1");
        expect(dispatch.payload.type).toBe("plan.updated");
        expect(dispatch.payload.plan).toEqual([{ step: "一" }]);
    });

    test("正文增量还原为 delta、snapshot 还原为 text、定稿还原为 item.completed", () => {
        const delta = fromBotEventEnvelope(envelope({ t: "delta", id: "m1", text: "增" }));
        expect(delta.kind === "event" && delta.payload.item).toEqual({ id: "m1", type: "agent_message", delta: "增" });
        const snapshot = fromBotEventEnvelope(envelope({ t: "delta", id: "m1", text: "全文", snapshot: true }));
        expect(snapshot.kind === "event" && snapshot.payload.item).toEqual({ id: "m1", type: "agent_message", text: "全文" });
        const message = fromBotEventEnvelope(envelope({ t: "message", id: "m1", text: "定稿" }));
        expect(message.kind === "event" && message.payload.type).toBe("item.completed");
        expect(message.kind === "event" && message.payload.item).toEqual({ id: "m1", type: "agent_message", text: "定稿" });
    });

    test("思考定稿还原为带 summary 的 reasoning completed", () => {
        const dispatch = fromBotEventEnvelope(envelope({ t: "thinking", id: "r1", text: "想完了", done: true }));
        expect(dispatch.kind === "event" && dispatch.payload.item).toEqual({ id: "r1", type: "reasoning", summary: "想完了", text: "想完了" });
    });

    test("工具事件优先用原始 item（生图 savedPath 等富字段不丢）", () => {
        const item = { id: "img1", type: "image_generation", savedPath: "D:/a.png" };
        const dispatch = fromBotEventEnvelope(envelope({ t: "tool_result", id: "img1", is_error: false, itemType: "image_generation", item }));
        expect(dispatch.kind === "event" && dispatch.payload.type).toBe("item.completed");
        expect(dispatch.kind === "event" && dispatch.payload.item).toEqual(item);
    });

    test("fatal 错误走 error 分发带错误码；item 级错误走 event 分发", () => {
        const fatal = fromBotEventEnvelope(envelope({ t: "error", message: "上游超时", code: "UPSTREAM_TIMEOUT", fatal: true }));
        expect(fatal.kind).toBe("error");
        if (fatal.kind === "error") {
            expect(fatal.payload.message).toBe("上游超时");
            expect(fatal.payload.code).toBe("UPSTREAM_TIMEOUT");
        }
        const itemError = fromBotEventEnvelope(envelope({ t: "error", id: "e1", message: "条目错误" }));
        expect(itemError.kind === "event" && itemError.payload.item).toEqual({ id: "e1", type: "error", message: "条目错误" });
    });

    test("done 走 done 分发；session/raw 与空信封被忽略；usage 与 turn_completed 还原", () => {
        const done = fromBotEventEnvelope(envelope({ t: "done", code: 1 }));
        expect(done).toEqual({ kind: "done", agent: "claude", code: 1 });
        expect(fromBotEventEnvelope(envelope({ t: "session", resumeToken: "x" })).kind).toBe("ignore");
        expect(fromBotEventEnvelope(envelope({ t: "raw", type: "future", payload: {} })).kind).toBe("ignore");
        expect(fromBotEventEnvelope(null).kind).toBe("ignore");
        const usage = fromBotEventEnvelope(envelope({ t: "usage", usage: { input_tokens: 5 } }));
        expect(usage.kind === "event" && usage.payload.type).toBe("usage.updated");
        const completed = fromBotEventEnvelope(envelope({ t: "turn_completed", status: "failed", error: { message: "炸了", code: "UPSTREAM_ERROR" } }));
        expect(completed.kind === "event" && completed.payload.type).toBe("turn.completed");
        expect(completed.kind === "event" && completed.payload.error).toEqual({ message: "炸了", code: "UPSTREAM_ERROR" });
    });
});
