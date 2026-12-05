import assert from "node:assert/strict";
import test from "node:test";

import { botEventEnvelope, isLegacyTurnEventType, translateLegacyTurnEvent } from "./bot-events.js";

test("只有三种回合方言类型需要翻译", () => {
    assert.equal(isLegacyTurnEventType("agent_event"), true);
    assert.equal(isLegacyTurnEventType("agent_error"), true);
    assert.equal(isLegacyTurnEventType("agent_done"), true);
    assert.equal(isLegacyTurnEventType("chat_message"), false);
    assert.equal(isLegacyTurnEventType("codex_approval"), false);
    assert.equal(translateLegacyTurnEvent("chat_message", { text: "x" }), null);
});

test("agent_error 翻译为 fatal 错误事件，合法错误码保留、非法错误码丢弃", () => {
    assert.deepEqual(translateLegacyTurnEvent("agent_error", { message: "上游超时", code: "UPSTREAM_TIMEOUT" }), { t: "error", message: "上游超时", code: "UPSTREAM_TIMEOUT", fatal: true });
    assert.deepEqual(translateLegacyTurnEvent("agent_error", { message: "未知错误", code: "NOT_A_CODE" }), { t: "error", message: "未知错误", fatal: true });
});

test("agent_event error：重连中（will_retry）收敛为 raw 留痕不生成失败条、终局致命且码保留（PT-041 二轮）", () => {
    // 重连中的错误不是失败条：收敛为消费者忽略的 raw（面板恢复层会把非致命 error 还原成
    // item 级错误条、照样逐条记「处理失败」日志，复验实测后改此口径）；原始形状整份留在 payload。
    const retryPayload = { type: "error", message: "Reconnecting... 1/5", will_retry: true };
    assert.deepEqual(translateLegacyTurnEvent("agent_event", retryPayload), { t: "raw", type: "error", payload: retryPayload });
    // data.error 形状同样受 will_retry 支配。
    const retryPayload2 = { type: "error", error: { message: "Reconnecting... 2/5" }, will_retry: true };
    assert.deepEqual(translateLegacyTurnEvent("agent_event", retryPayload2), { t: "raw", type: "error", payload: retryPayload2 });
    // 终局错误（will_retry 为假）：fatal 成立，错误码无损保留。
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "error", message: "unexpected status 401", code: "AUTH_REQUIRED", will_retry: false }), { t: "error", message: "unexpected status 401", code: "AUTH_REQUIRED", fatal: true });
});

test("agent_done 翻译为 done 事件，带退出码与用量", () => {
    assert.deepEqual(translateLegacyTurnEvent("agent_done", { code: 1, usage: { input_tokens: 3 } }), { t: "done", code: 1, usage: { input_tokens: 3 } });
    assert.deepEqual(translateLegacyTurnEvent("agent_done", {}), { t: "done", code: 0 });
});

test("回合生命周期与计划/用量/服务端请求事件逐项映射", () => {
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "thread.started" }), { t: "thread_started" });
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "turn.started" }), { t: "turn_started" });
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "turn.completed", status: "failed", error: { message: "炸了", code: "UPSTREAM_ERROR" }, duration_ms: 42 }), { t: "turn_completed", status: "failed", error: { message: "炸了", code: "UPSTREAM_ERROR" }, duration_ms: 42 });
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "turn.completed", error: "字符串错误" }), { t: "turn_completed", error: { message: "字符串错误" } });
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "plan.updated", plan: [{ step: "一", status: "pending" }], explanation: "说明" }), { t: "plan", plan: [{ step: "一", status: "pending" }], explanation: "说明" });
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "usage.updated", usage: { input_tokens: 10, output_tokens: 2 } }), { t: "usage", usage: { input_tokens: 10, output_tokens: 2 } });
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "server.request", method: "item/tool/requestUserInput", params: { a: 1 }, result: { b: 2 } }), { t: "server_request", method: "item/tool/requestUserInput", params: { a: 1 }, result: { b: 2 } });
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "error", error: { message: "事件级错误", code: "INTERNAL" } }), { t: "error", message: "事件级错误", code: "INTERNAL", fatal: true });
});

test("正文与思考：真增量不带 snapshot、全文更新带 snapshot、定稿分开", () => {
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "item.updated", item: { id: "m1", type: "agent_message", delta: "增" } }), { t: "delta", id: "m1", text: "增" });
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "item.updated", item: { id: "m1", type: "agent_message", text: "全文" } }), { t: "delta", id: "m1", text: "全文", snapshot: true });
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "item.completed", item: { id: "m1", type: "agent_message", text: "定稿" } }), { t: "message", id: "m1", text: "定稿" });
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "item.updated", item: { id: "r1", type: "reasoning", delta: "想" } }), { t: "thinking", id: "r1", text: "想" });
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "item.completed", item: { id: "r1", type: "reasoning", summary: "想完了" } }), { t: "thinking", id: "r1", text: "想完了", done: true });
});

test("工具与活动类 item：原始形状整份保留在 item 里，归一字段只是便利视图", () => {
    const started = { id: "t1", type: "mcp_tool_call", tool: "canvas_get_state", arguments: { depth: 1 } };
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "item.started", item: started }), { t: "tool_use", id: "t1", name: "canvas_get_state", input: { depth: 1 }, itemType: "mcp_tool_call", item: started });
    const updated = { id: "c1", type: "command_execution", delta: "输出" };
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "item.updated", item: updated }), { t: "tool_update", item: updated });
    const completed = { id: "t1", type: "mcp_tool_call", result: "结果文本" };
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "item.completed", item: completed }), { t: "tool_result", id: "t1", is_error: false, text: "结果文本", itemType: "mcp_tool_call", item: completed });
    const failed = { id: "t2", type: "mcp_tool_call", error: { message: "工具失败" } };
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "item.completed", item: failed }), { t: "tool_result", id: "t2", is_error: true, itemType: "mcp_tool_call", item: failed });
    // Codex 富事件（生图）走 tool_result，item 原样保留供面板导入图片。
    const image = { id: "img1", type: "image_generation", savedPath: "D:/a.png" };
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "item.completed", item: image }), { t: "tool_result", id: "img1", is_error: false, itemType: "image_generation", item: image });
    // item 级错误不是回合级 fatal。
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "item.completed", item: { id: "e1", type: "error", message: "条目错误" } }), { t: "error", id: "e1", message: "条目错误" });
});

test("认不出的方言进 raw 兜底不丢弃；信封装入作用域字段", () => {
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "future.thing", extra: 1 }), { t: "raw", type: "future.thing", payload: { type: "future.thing", extra: 1 } });
    const envelope = botEventEnvelope("agent_event", { agent: "claude", thread_id: "th-1", turnId: "tu-1", sourceClientId: "web-1", type: "turn.started" });
    assert.deepEqual(envelope, { v: 1, agent: "claude", threadId: "th-1", turnId: "tu-1", sourceClientId: "web-1", event: { t: "turn_started" } });
    assert.equal(botEventEnvelope("chat_message", { text: "x" }), null);
});

test("AG-1 批 2：plan.detail 翻译为 plan_detail 事件，完整 Plan 原样下发", () => {
    const plan = {
        id: "plan-1", version: 2, intent: "create", title: "背心主图套图",
        steps: [
            { index: 1, action: "分析卖点", expectedOutput: "卖点清单", estimatedPaidCalls: 0, status: "done" },
            { index: 2, action: "生成白底主图", expectedOutput: "主图节点", estimatedPaidCalls: 2, status: "running" },
        ],
        status: "executing", canvasVersion: "cv-abc", createdAt: 1, updatedAt: 2,
    };
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "plan.detail", plan }), { t: "plan_detail", plan });
    const envelope = botEventEnvelope("agent_event", { agent: "native", thread_id: "th-1", turnId: "tu-1", type: "plan.detail", plan });
    assert.deepEqual(envelope, { v: 1, agent: "native", threadId: "th-1", turnId: "tu-1", event: { t: "plan_detail", plan } });
});

test("AG-1 批 2：plan.detail 缺 plan 字段时仍翻译（面板侧降级渲染、不报错）", () => {
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "plan.detail" }), { t: "plan_detail", plan: undefined });
});

test("AG-1 批 2：未知事件类型仍进 raw 兜底（回归锁）", () => {
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "plan.unknown", plan: {} }), { t: "raw", type: "plan.unknown", payload: { type: "plan.unknown", plan: {} } });
});

test("AG-4：review.updated 翻译为 review 事件，完整报告原样下发", () => {
    const review = {
        checklistId: "fc-1", round: 1,
        results: [{ itemId: "it-1", verdict: "fail", evidence: "相机框是白色的，不是粉色" }],
        passed: 0, failed: 1, needsUser: true, repairs: [{ itemId: "it-1", path: "edit", reason: "优先走编辑路径" }],
        reviewedAt: 1,
    };
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "review.updated", review }), { t: "review", review });
    const envelope = botEventEnvelope("agent_event", { agent: "native", thread_id: "th-1", turnId: "tu-1", type: "review.updated", review });
    assert.deepEqual(envelope, { v: 1, agent: "native", threadId: "th-1", turnId: "tu-1", event: { t: "review", review } });
});

test("AG-4：review.updated 缺 review 字段时仍翻译（面板侧忽略、不报错）", () => {
    assert.deepEqual(translateLegacyTurnEvent("agent_event", { type: "review.updated" }), { t: "review", review: undefined });
});
