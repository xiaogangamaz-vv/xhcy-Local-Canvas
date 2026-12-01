import { EventEmitter } from "node:events";
import fs from "node:fs";
import type { ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";

import { buildCanvasToolRequest } from "./operations.js";
import { CanvasSession } from "./session.js";

/** 构造带 locked/finalized 动态字段的测试快照（字段由 web 侧立、经快照透传，agent 侧按动态字段读）。 */
function guardSnapshot() {
    return {
        projectId: "canvas-guard",
        title: "canvas-guard",
        nodes: [
            { id: "locked-1", type: "image", title: "锁定主图", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { locked: true } },
            { id: "free-1", type: "text", title: "普通文本", position: { x: 400, y: 0 }, width: 340, height: 240, metadata: { content: "正文" } },
        ],
        connections: [{ id: "conn-1", fromNodeId: "locked-1", toNodeId: "free-1" }],
        selectedNodeIds: [],
        viewport: { x: 0, y: 0, k: 1 },
    };
}

/** 建一个连好客户端并上报了快照的 session。 */
function guardSession(t: { after: (fn: () => void) => void }, opsAuditDir?: string) {
    const session = new CanvasSession("", undefined, opsAuditDir);
    const client = connect(session, "page");
    t.after(() => client.close());
    session.updateState(guardSnapshot(), "page");
    session.activateClient("page");
    return { session, client };
}

test("locked 节点：update/delete/move/run_generation 全部硬拒绝且原因带标题，不转发页面", async (t) => {
    const { session, client } = guardSession(t);
    await assert.rejects(session.callTool("canvas_update_node", { id: "locked-1", patch: { title: "改名" } }), /已锁定.*锁定主图/);
    await assert.rejects(session.callTool("canvas_update_node_text", { id: "locked-1", text: "新正文" }), /已锁定/);
    await assert.rejects(session.callTool("canvas_delete_nodes", { ids: ["locked-1"] }), /已锁定/);
    await assert.rejects(session.callTool("canvas_move_nodes", { items: [{ id: "locked-1", x: 10, y: 10 }] }), /已锁定/);
    await assert.rejects(session.callTool("canvas_run_generation", { nodeId: "locked-1" }), /已锁定/);
    assert.equal(client.event("tool_call"), undefined);
});

test("locked 节点：新增连线放行，未锁定节点照常可改", async (t) => {
    const { session, client } = guardSession(t);
    const connectResult = session.callTool("canvas_connect_nodes", { connections: [{ fromNodeId: "locked-1", toNodeId: "free-1" }] });
    const connectCall = client.event("tool_call");
    assert.equal(field(connectCall, "name"), "canvas_apply_ops");
    session.resolveResult("page", { requestId: String(field(connectCall, "requestId")), result: { ok: true } });
    assert.deepEqual(await connectResult, { ok: true });

    const updateResult = session.callTool("canvas_update_node", { id: "free-1", patch: { title: "新标题" } });
    const updateCall = client.events("tool_call").at(-1);
    session.resolveResult("page", { requestId: String(field(updateCall, "requestId")), result: { ok: true } });
    assert.deepEqual(await updateResult, { ok: true });
});

test("locked 检查在快照缺失时跳过，行为与此前一致", async (t) => {
    const session = new CanvasSession();
    const client = connect(session, "page");
    t.after(() => client.close());
    const result = session.callTool("canvas_update_node", { id: "anything", patch: { title: "x" } });
    const call = client.event("tool_call");
    assert.equal(field(call, "name"), "canvas_apply_ops");
    session.resolveResult("page", { requestId: String(field(call, "requestId")), result: { ok: true } });
    assert.deepEqual(await result, { ok: true });
});

test("硬校验：单批 ops 超过 100 条被拦截并说明上限", async (t) => {
    const { session, client } = guardSession(t);
    const ops = Array.from({ length: 101 }, () => ({ type: "add_node", nodeType: "text", title: "x" }));
    await assert.rejects(session.callTool("canvas_apply_ops", { ops }), /批量操作数量超限：本次提交了 101 条 ops，单批上限 100 条/);
    assert.equal(client.event("tool_call"), undefined);
});

test("硬校验：数组字段超过 50 项被拦截（批量创建文本节点）", async (t) => {
    const { session, client } = guardSession(t);
    const items = Array.from({ length: 51 }, (_, index) => ({ text: `段落 ${index}` }));
    await assert.rejects(session.callTool("canvas_create_text_nodes", { items }), /数量超限：本次 51 项，单次上限 50 项/);
    assert.equal(client.event("tool_call"), undefined);
});

test("硬校验：坐标越界被拦截并指出字段（工具入参与 ops 内各一例）", async (t) => {
    const { session, client } = guardSession(t);
    await assert.rejects(session.callTool("canvas_create_node", { nodeType: "text", x: 200_000 }), /入参\.x 不合法：200000/);
    await assert.rejects(
        session.callTool("canvas_apply_ops", { ops: [{ type: "update_node", id: "free-1", patch: { position: { x: 0, y: -200_000 } } }] }),
        /第 1 条 op 的 patch\.position\.y 不合法：-200000/,
    );
    assert.equal(client.event("tool_call"), undefined);
});

test("硬校验：不存在的目标 id 被一次列清（单个工具与批量删除各一例）", async (t) => {
    const { session, client } = guardSession(t);
    await assert.rejects(session.callTool("canvas_update_node", { id: "ghost-1", patch: { title: "x" } }), /目标节点不存在：ghost-1/);
    await assert.rejects(session.callTool("canvas_delete_nodes", { ids: ["free-1", "ghost-a", "ghost-b"] }), /目标节点不存在：ghost-a、ghost-b/);
    assert.equal(client.event("tool_call"), undefined);
});

test("硬校验：同一批 ops 里先建后连不被存在性误拦", async (t) => {
    const { session, client } = guardSession(t);
    const result = session.callTool("canvas_apply_ops", {
        ops: [
            { type: "add_node", id: "new-1", nodeType: "text", title: "新建" },
            { type: "connect_nodes", fromNodeId: "new-1", toNodeId: "free-1" },
        ],
    });
    const call = client.event("tool_call");
    assert.equal(field(call, "name"), "canvas_apply_ops");
    session.resolveResult("page", { requestId: String(field(call, "requestId")), result: { ok: true } });
    assert.deepEqual(await result, { ok: true });
});

test("create 幂等：相同创建调用重放派生同一节点 id，不同入参不同 id，同批相同条目靠序号区分", async (t) => {
    const opsOf = (request: ReturnType<typeof buildCanvasToolRequest>) => request.input.ops as Array<Record<string, unknown>>;
    const first = buildCanvasToolRequest("canvas_create_text_node", { text: "同一段话", title: "标题" }, null);
    const replay = buildCanvasToolRequest("canvas_create_text_node", { text: "同一段话", title: "标题" }, null);
    const different = buildCanvasToolRequest("canvas_create_text_node", { text: "另一段话", title: "标题" }, null);
    const firstId = field(opsOf(first)[0], "id");
    assert.ok(typeof firstId === "string" && firstId);
    assert.equal(field(opsOf(replay)[0], "id"), firstId);
    assert.notEqual(field(opsOf(different)[0], "id"), firstId);

    const batch = buildCanvasToolRequest("canvas_create_text_nodes", { items: [{ text: "重复" }, { text: "重复" }] }, null);
    assert.notEqual(field(opsOf(batch)[0], "id"), field(opsOf(batch)[1], "id"));

    // 经 session 重放两次同参数调用，转发给页面的 ops id 必须一致（web 侧据此返回既有节点）。
    const { session, client } = guardSession(t);
    for (let round = 0; round < 2; round++) {
        const pending = session.callTool("canvas_create_text_node", { text: "重放我", title: "幂等" });
        const call = client.events("tool_call").at(-1);
        const ops = field(field(call, "input"), "ops") as Array<Record<string, unknown>>;
        const expected = buildCanvasToolRequest("canvas_create_text_node", { text: "重放我", title: "幂等" }, null).input.ops as Array<Record<string, unknown>>;
        assert.equal(ops[0].id, expected[0].id);
        session.resolveResult("page", { requestId: String(field(call, "requestId")), result: { ok: true } });
        await pending;
    }
});

test("操作审计：ops 执行后落盘且字段齐，失败调用记 ok:false，无回合上下文时归属为 null", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ops-audit-"));
    const { session, client } = guardSession(t, dir);
    session.setTurnContext({ txnId: "txn-test-1", conversationId: "conv-1" });

    const created = session.callTool("canvas_create_text_node", { text: "审计我" });
    const createdCall = client.event("tool_call");
    session.resolveResult("page", {
        requestId: String(field(createdCall, "requestId")),
        result: { ok: true, applied: 1, failed: [], createdNodes: [{ id: "text-abc", type: "text", title: "审计我", x: 0, y: 0, width: 340, height: 240 }], updatedNodeIds: [], deletedNodeIds: [] },
    });
    await created;

    const failed = session.callTool("canvas_create_text_node", { text: "会失败" });
    const failedCall = client.events("tool_call").at(-1);
    session.resolveResult("page", { requestId: String(field(failedCall, "requestId")), error: "页面执行失败" });
    await assert.rejects(failed, /页面执行失败/);

    session.setTurnContext(null);
    const orphan = session.callTool("canvas_create_text_node", { text: "无归属" });
    const orphanCall = client.events("tool_call").at(-1);
    session.resolveResult("page", { requestId: String(field(orphanCall, "requestId")), result: { ok: true, applied: 1, failed: [], createdNodes: [], updatedNodeIds: [], deletedNodeIds: [] } });
    await orphan;

    const lines = fs.readFileSync(path.join(dir, "ops-audit.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(lines.length, 3);
    assert.equal(lines[0].txnId, "txn-test-1");
    assert.equal(lines[0].conversationId, "conv-1");
    assert.equal(lines[0].tool, "canvas_create_text_node");
    assert.equal(lines[0].ok, true);
    assert.deepEqual(lines[0].createdNodeIds, ["text-abc"]);
    assert.deepEqual(lines[0].updatedNodeIds, []);
    assert.deepEqual(lines[0].deletedNodeIds, []);
    assert.equal(typeof lines[0].ts, "string");
    assert.equal(lines[1].ok, false);
    assert.deepEqual(lines[1].createdNodeIds, []);
    assert.equal(lines[2].txnId, null);
    assert.equal(lines[2].conversationId, null);
});

/** 创建用于测试的画布 SSE 连接。 */
function connect(session: CanvasSession, clientId: string) {
    const response = new FakeSseResponse();
    session.openEvents(new URL(`http://127.0.0.1/events?clientId=${clientId}`), response as unknown as ServerResponse);
    return response;
}

/** 安全读取测试对象字段。 */
function field(value: unknown, key: string) {
    return value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
}

/** 模拟 Node SSE 响应并提供事件读取能力。 */
class FakeSseResponse extends EventEmitter {
    private chunks: string[] = [];

    writeHead() {
        return this;
    }

    write(chunk: string) {
        this.chunks.push(chunk);
        return true;
    }

    event(type: string) {
        return this.events(type)[0];
    }

    events(type: string) {
        return this.chunks.flatMap((chunk) => {
            if (!chunk.startsWith(`event: ${type}\n`)) return [];
            const data = chunk.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
            return data ? [JSON.parse(data) as unknown] : [];
        });
    }

    close() {
        this.emit("close");
    }
}
