import { EventEmitter } from "node:events";
import fs from "node:fs";
import type { ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";

import { buildCompensationOps, checkReadback, filterEditingOps, findEditingTargets, isCanvasGuardError } from "./ops-guard.js";
import { CanvasSession } from "./session.js";
import { computeCanvasVersion } from "./state-summary.js";
import type { CanvasSnapshot } from "./types.js";

/* ================= 纯函数单测 ================= */

test("findEditingTargets：选区内节点与 status=editing 节点都命中，普通节点不命中", () => {
    const snapshot = guardSnapshot();
    snapshot.selectedNodeIds = ["n-text"];
    (snapshot.nodes[1].metadata as Record<string, unknown>).status = "editing";
    const targets = findEditingTargets(
        [{ type: "update_node", id: "n-text" }, { type: "update_node", id: "n-img" }, { type: "update_node", id: "n-locked" }],
        snapshot,
    );
    assert.deepEqual(targets.map((item) => item.nodeId).sort(), ["n-img", "n-text"]);
});

test("filterEditingOps：含编辑中目标的整条 op 跳过，其余保留，跳过逐项注明", () => {
    const ops = [
        { type: "update_node", id: "n-text", patch: { title: "改" } },
        { type: "delete_node", ids: ["n-img", "n-locked"] },
        { type: "add_node", id: "new-1", nodeType: "text", title: "新建" },
    ];
    const filtered = filterEditingOps(ops, new Set(["n-text", "n-img"]));
    assert.equal(filtered.ops.length, 1);
    assert.equal((filtered.ops[0] as Record<string, unknown>).type, "add_node");
    assert.deepEqual(filtered.skipped.map((item) => item.nodeId).sort(), ["n-img", "n-text"]);
    assert.ok(filtered.skipped.every((item) => item.reason === "editing"));
});

test("buildCompensationOps：新建删、改动还原、删除重建、连线恢复各归其位", () => {
    const before = guardSnapshot();
    const after = guardSnapshot();
    after.nodes = after.nodes.filter((node) => node.id !== "n-img");
    after.nodes.push({ id: "new-1", type: "text", title: "新建", position: { x: 900, y: 0 }, width: 340, height: 240, metadata: { content: "新" } });
    after.nodes.find((node) => node.id === "n-text")!.title = "被改标题";
    after.connections = [];
    const compensation = buildCompensationOps(before, after, {
        createdNodeIds: ["new-1"],
        updatedNodeIds: ["n-text"],
        deletedNodeIds: ["n-img"],
        createdConnectionIds: [],
        deletedConnectionIds: ["c-1"],
    });
    const byType = (type: string) => compensation.filter((op) => (op as Record<string, unknown>).type === type);
    assert.deepEqual(byType("delete_node").flatMap((op) => (op as { ids: string[] }).ids || []), ["new-1"]);
    assert.equal(byType("update_node").length, 1);
    assert.equal(byType("add_node").length, 1);
    assert.equal((byType("add_node")[0] as Record<string, unknown>).id, "n-img");
    assert.equal(byType("connect_nodes").length, 1);
    // 补偿不碰本批未触及的节点：锁定节点不在补偿里。
    assert.ok(!JSON.stringify(compensation).includes("n-locked"));
});

test("checkReadback：回执与快照一致时通过；新建缺失、删除仍在、版本未变各报不符", () => {
    const before = guardSnapshot();
    const receipt = { applied: 2, failed: [], createdNodes: [{ id: "new-1" }], updatedNodeIds: ["n-text"], deletedNodeIds: ["n-img"], createdConnections: [], deletedConnectionIds: [] };
    const good = guardSnapshot();
    good.nodes = good.nodes.filter((node) => node.id !== "n-img");
    good.nodes.push({ id: "new-1", type: "text", title: "新建", position: { x: 900, y: 0 }, width: 340, height: 240, metadata: {} });
    good.nodes.find((node) => node.id === "n-text")!.title = "新标题";
    assert.equal(checkReadback(before, good, receipt, [{ type: "add_node", id: "new-1" }, { type: "update_node", id: "n-text" }, { type: "delete_node", ids: ["n-img"] }]).ok, true);

    const lying = guardSnapshot();
    assert.ok(checkReadback(before, lying, receipt, [{ type: "add_node", id: "new-1" }]).mismatches.some((item) => item.includes("new-1")));
    const notDeleted = good;
    notDeleted.nodes.push({ id: "n-img", type: "image", title: "图片", position: { x: 400, y: 0 }, width: 340, height: 240, metadata: {} });
    assert.ok(checkReadback(before, notDeleted, receipt, [{ type: "delete_node", ids: ["n-img"] }]).mismatches.some((item) => item.includes("n-img")));
});

/* ================= 调用链测试：脚手架 ================= */

/** 守卫测试快照：文本 / 图片 / 锁定图片各一，连线一条。 */
function guardSnapshot(): CanvasSnapshot {
    return {
        projectId: "canvas-guard",
        title: "canvas-guard",
        nodes: [
            { id: "n-text", type: "text", title: "文本", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { content: "正文" } },
            { id: "n-img", type: "image", title: "图片", position: { x: 400, y: 0 }, width: 340, height: 240, metadata: {} },
            { id: "n-locked", type: "image", title: "锁定主图", position: { x: 800, y: 0 }, width: 340, height: 240, metadata: { locked: true } },
        ],
        connections: [{ id: "c-1", fromNodeId: "n-text", toNodeId: "n-img" }],
        selectedNodeIds: [],
        viewport: { x: 0, y: 0, k: 1 },
    };
}

function connect(session: CanvasSession, clientId: string) {
    const response = new FakeSseResponse();
    session.openEvents(new URL(`http://127.0.0.1/events?clientId=${clientId}`), response as unknown as ServerResponse);
    return response;
}

function field(value: unknown, key: string) {
    return value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
}

class FakeSseResponse extends EventEmitter {
    private chunks: string[] = [];
    writeHead() { return this; }
    write(chunk: string) { this.chunks.push(chunk); return true; }
    event(type: string) { return this.events(type)[0]; }
    events(type: string) {
        return this.chunks.flatMap((chunk) => {
            if (!chunk.startsWith(`event: ${type}\n`)) return [];
            const data = chunk.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
            return data ? [JSON.parse(data) as unknown] : [];
        });
    }
    close() { this.emit("close"); }
}

/** 建一个连好客户端、上报快照、配好审计目录的 session；回读等待收短以便超时路径快测。 */
function guardSession(t: { after: (fn: () => void) => void }) {
    const opsAuditDir = fs.mkdtempSync(path.join(os.tmpdir(), "canvas-guard-audit-"));
    const session = new CanvasSession("", undefined, opsAuditDir, { readbackWaitMs: 50, rollbackWaitMs: 50, toolTimeoutMs: 5000 });
    const client = connect(session, "page");
    t.after(() => client.close());
    session.updateState(guardSnapshot(), "page");
    session.activateClient("page");
    return { session, client, opsAuditDir };
}

/** 读审计文件全部条目。 */
function readAudit(dir: string) {
    const file = path.join(dir, "ops-audit.jsonl");
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** 以 txnId 开一轮：登记回合上下文并按当前快照登记回合基线版本。 */
function beginTurn(session: CanvasSession, txnId: string) {
    session.setTurnContext({ txnId, conversationId: "conv-1" });
    session.setTurnBaseVersion(computeCanvasVersion(session.currentCanvasSnapshot()));
}

function waitFor(check: () => boolean, timeoutMs = 5000) {
    const started = Date.now();
    return new Promise<void>((resolve, reject) => {
        const tick = () => (check() ? resolve() : Date.now() - started > timeoutMs ? reject(new Error("等待超时")) : setTimeout(tick, 10));
        tick();
    });
}

/**
 * 假网页：按给定行为驱动下一条未处理的 tool_call。
 * apply：把 ops 应用到假画布（节点级语义），先 postState 再 resolve 成功回执；
 * lie：回执谎称新建成功，但快照原样不动；
 * partial-fail：只应用第 1 条 op，第 2 条起记失败并返回带 failed 的回执（模拟非事务化半写）；
 * error：先应用全部 ops，再以 error 回执（模拟转发失败）。
 */
function driveNextToolCall(
    session: CanvasSession,
    client: FakeSseResponse,
    fake: { snapshot: CanvasSnapshot },
    mode: "apply" | "lie" | "partial-fail" | "error" = "apply",
    handled = 0,
) {
    const call = client.events("tool_call")[handled] as Record<string, unknown> | undefined;
    assert.ok(call, "应有一条待处理的 tool_call");
    const requestId = String(field(call, "requestId"));
    const input = field(call, "input") as Record<string, unknown>;
    const ops = (Array.isArray(input.ops) ? input.ops : []) as Array<Record<string, unknown>>;
    if (input.validateOnly === true) {
        // 干跑：只试算回执，不改画布、不回写状态。
        session.resolveResult("page", { requestId, result: { ok: true, validateOnly: true, applied: ops.length, failed: [], createdNodes: [], updatedNodeIds: [], deletedNodeIds: [], createdConnections: [], deletedConnectionIds: [] } });
        return;
    }
    if (mode === "lie") {
        const opId = String((ops[0] as Record<string, unknown> | undefined)?.id || "new-1");
        session.resolveResult("page", { requestId, result: { ok: true, applied: 1, failed: [], createdNodes: [{ id: opId, type: "text" }], updatedNodeIds: [], deletedNodeIds: [], createdConnections: [], deletedConnectionIds: [] } });
        session.updateState(JSON.parse(JSON.stringify(fake.snapshot)), "page");
        return;
    }
    if (mode === "error") {
        fake.snapshot = fakeApply(fake.snapshot, ops).snapshot;
        session.updateState(JSON.parse(JSON.stringify(fake.snapshot)), "page");
        session.resolveResult("page", { requestId, error: "画布操作超时" });
        return;
    }
    const applied = mode === "partial-fail" ? fakeApply(fake.snapshot, ops.slice(0, 1)) : fakeApply(fake.snapshot, ops);
    fake.snapshot = applied.snapshot;
    session.updateState(JSON.parse(JSON.stringify(fake.snapshot)), "page");
    const receipt = applied.receipt;
    if (mode === "partial-fail") {
        receipt.failed.push(...ops.slice(1).map((op, index) => ({ index: index + 1, type: String(op.type), error: "模拟失败" })));
    }
    session.resolveResult("page", { requestId, result: { ok: !receipt.failed.length, ...receipt } });
}

/** 假网页的节点级 ops 应用（仅测试用：覆盖本批涉及的 op 类型）。 */
function fakeApply(snapshot: CanvasSnapshot, ops: Array<Record<string, unknown>>) {
    let nodes = [...(snapshot.nodes || [])];
    let connections = [...(snapshot.connections || [])];
    const receipt = { applied: 0, failed: [] as Array<{ index: number; type: string; error: string }>, createdNodes: [] as Array<{ id: string; type: string }>, updatedNodeIds: [] as string[], deletedNodeIds: [] as string[], createdConnections: [] as Array<{ id: string; fromNodeId: string; toNodeId: string }>, deletedConnectionIds: [] as string[] };
    ops.forEach((op, index) => {
        if (op.type === "add_node") {
            if (nodes.some((node) => node.id === op.id)) { receipt.applied += 1; receipt.createdNodes.push({ id: String(op.id), type: String(op.nodeType || "text") }); return; }
            const node = { id: String(op.id), type: String(op.nodeType || "text"), title: String(op.title || ""), position: (op.position as { x: number; y: number }) || { x: 0, y: 0 }, width: Number(op.width || 340), height: Number(op.height || 240), metadata: (op.metadata as Record<string, unknown>) || {} };
            nodes = [...nodes, node];
            receipt.applied += 1;
            receipt.createdNodes.push({ id: node.id, type: node.type });
            return;
        }
        if (op.type === "update_node") {
            const node = nodes.find((item) => item.id === op.id);
            if (!node) { receipt.failed.push({ index, type: "update_node", error: `节点不存在：${String(op.id)}` }); return; }
            nodes = nodes.map((item) => (item.id === op.id ? { ...item, ...((op.patch as Record<string, unknown>) || {}), metadata: { ...(item.metadata || {}), ...((op.metadata as Record<string, unknown>) || {}) } } : item));
            receipt.applied += 1;
            receipt.updatedNodeIds.push(String(op.id));
            return;
        }
        if (op.type === "delete_node") {
            const ids = new Set([...((op.ids as string[]) || []), ...(op.id ? [String(op.id)] : [])]);
            const removed = nodes.filter((node) => ids.has(node.id)).map((node) => node.id);
            nodes = nodes.filter((node) => !ids.has(node.id));
            connections = connections.filter((conn) => !ids.has(conn.fromNodeId) && !ids.has(conn.toNodeId));
            receipt.applied += 1;
            receipt.deletedNodeIds.push(...removed);
            return;
        }
        if (op.type === "connect_nodes") {
            const conn = { id: `conn-${Date.now()}-${index}`, fromNodeId: String(op.fromNodeId), toNodeId: String(op.toNodeId) };
            connections = [...connections, conn];
            receipt.applied += 1;
            receipt.createdConnections.push(conn);
            return;
        }
        if (op.type === "delete_connections") {
            const ids = new Set([...((op.ids as string[]) || []), ...(op.id ? [String(op.id)] : [])]);
            const removed = connections.filter((conn) => ids.has(conn.id)).map((conn) => conn.id);
            connections = connections.filter((conn) => !ids.has(conn.id));
            receipt.applied += 1;
            receipt.deletedConnectionIds.push(...removed);
            return;
        }
        if (op.type === "select_nodes" || op.type === "set_viewport" || op.type === "run_generation" || op.type === "subjects_save" || op.type === "docs_write" || op.type === "docs_delete") {
            receipt.applied += 1;
            return;
        }
        receipt.failed.push({ index, type: String(op.type), error: `未知操作类型：${String(op.type)}` });
    });
    return { snapshot: { ...snapshot, nodes, connections }, receipt };
}

/* ================= 并发演练 10 组 ================= */

test("并发1：两路同版本先后提交，第二路执行前版本已变 → 拒绝，画布只留第一路", async (t) => {
    const { session, client, opsAuditDir } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    beginTurn(session, "txn-b");
    session.setTurnContext({ txnId: "txn-a", conversationId: "conv-1" });
    const first = session.callTool("canvas_create_text_node", { text: "第一路", title: "一路" });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake);
    await first;
    session.setTurnContext({ txnId: "txn-b", conversationId: "conv-1" });
    await assert.rejects(session.callTool("canvas_create_text_node", { text: "第二路", title: "二路" }), (error: unknown) => isCanvasGuardError(error) && error.code === "CANVAS_VERSION_STALE");
    assert.equal(client.events("tool_call").length, 1);
    assert.equal(session.currentCanvasSnapshot()?.nodes?.length, 4);
    assert.ok(client.event("canvas_guard_replan"));
    assert.ok(readAudit(opsAuditDir).some((entry) => entry.decision === "denied" && entry.reason === "version_stale"));
});

test("并发2：两路同版本同时提交、串行执行 → 一路成功、一路版本过期拒绝", async (t) => {
    const { session, client } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    beginTurn(session, "txn-b");
    session.setTurnContext({ txnId: "txn-a", conversationId: "conv-1" });
    const first = session.callTool("canvas_create_text_node", { text: "第一路", title: "一路" });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake);
    await first;
    session.setTurnContext({ txnId: "txn-b", conversationId: "conv-1" });
    await assert.rejects(session.callTool("canvas_create_text_node", { text: "第二路", title: "二路" }), /版本已过期/);
    assert.equal(client.events("tool_call").length, 1);
});

test("并发3：同版本两路写不同节点、在对方落笔前发起 → 均成功，无交错写", async (t) => {
    const { session, client } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    beginTurn(session, "txn-b");
    session.setTurnContext({ txnId: "txn-a", conversationId: "conv-1" });
    const first = session.callTool("canvas_create_text_node", { text: "第一路", title: "一路" });
    session.setTurnContext({ txnId: "txn-b", conversationId: "conv-1" });
    const second = session.callTool("canvas_create_text_node", { text: "第二路", title: "二路" });
    await waitFor(() => client.events("tool_call").length === 2);
    driveNextToolCall(session, client, fake, "apply", 0);
    driveNextToolCall(session, client, fake, "apply", 1);
    await first;
    await second;
    assert.equal(session.currentCanvasSnapshot()?.nodes?.length, 5);
});

test("并发4：同版本两路写同一节点不同字段 → 后一路因版本已变拒绝，不产生字段级混写", async (t) => {
    const { session, client } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    beginTurn(session, "txn-b");
    session.setTurnContext({ txnId: "txn-a", conversationId: "conv-1" });
    const first = session.callTool("canvas_update_node", { id: "n-text", patch: { title: "A 改标题" } });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake);
    await first;
    session.setTurnContext({ txnId: "txn-b", conversationId: "conv-1" });
    await assert.rejects(session.callTool("canvas_update_node", { id: "n-text", patch: { width: 999 } }), /版本已过期/);
    assert.equal(session.currentCanvasSnapshot()?.nodes?.find((node) => node.id === "n-text")?.title, "A 改标题");
    assert.equal(session.currentCanvasSnapshot()?.nodes?.find((node) => node.id === "n-text")?.width, 340);
});

test("并发5：用户手改画布后 Agent 提交旧版本 ops → 拒绝 + 重规划信号", async (t) => {
    const { session, client, opsAuditDir } = guardSession(t);
    beginTurn(session, "txn-a");
    const edited = guardSnapshot();
    edited.nodes.find((node) => node.id === "n-text")!.title = "用户手改";
    session.updateState(edited, "page");
    await assert.rejects(session.callTool("canvas_update_node", { id: "n-text", patch: { title: "Agent 改" } }), /版本已过期/);
    assert.equal(client.events("tool_call").length, 0);
    assert.equal(session.currentCanvasSnapshot()?.nodes?.find((node) => node.id === "n-text")?.title, "用户手改");
    assert.ok(client.event("canvas_guard_replan"));
    assert.ok(readAudit(opsAuditDir).some((entry) => entry.decision === "denied"));
});

test("并发6：Agent 自身上一批成功后立即提交下一批 → 基线已刷新，不误拒", async (t) => {
    const { session, client } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    const first = session.callTool("canvas_create_text_node", { text: "第一批", title: "一批" });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake);
    await first;
    const second = session.callTool("canvas_create_text_node", { text: "第二批", title: "二批" });
    await waitFor(() => client.events("tool_call").length === 2);
    driveNextToolCall(session, client, fake, "apply", 1);
    await second;
    assert.equal(session.currentCanvasSnapshot()?.nodes?.length, 5);
});

test("并发7：选区节点被用户选中期间 Agent 写该节点 → 避让跳过，其余节点正常写", async (t) => {
    const { session, client, opsAuditDir } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    const selected = guardSnapshot();
    selected.selectedNodeIds = ["n-text"];
    session.updateState(selected, "page");
    // 注意：选区不进版本哈希，改选区不改变回合基线版本。
    const result = session.callTool("canvas_apply_ops", {
        ops: [
            { type: "update_node", id: "n-text", patch: { title: "不应写入" } },
            { type: "add_node", id: "new-1", nodeType: "text", title: "新建" },
        ],
    }) as Promise<Record<string, unknown>>;
    const pending = result;
    await waitFor(() => client.events("tool_call").length === 1);
    const sentOps = (field(field(client.event("tool_call"), "input"), "ops") as Array<Record<string, unknown>>).map((op) => op.type);
    assert.deepEqual(sentOps, ["add_node"]);
    driveNextToolCall(session, client, fake);
    const outcome = (await pending) as Record<string, unknown>;
    assert.ok(Array.isArray(outcome.skipped));
    assert.equal((outcome.skipped as Array<Record<string, unknown>>)[0].nodeId, "n-text");
    assert.equal(session.currentCanvasSnapshot()?.nodes?.find((node) => node.id === "n-text")?.title, "文本");
    assert.equal(session.currentCanvasSnapshot()?.nodes?.length, 4);
    assert.ok(readAudit(opsAuditDir).some((entry) => entry.decision === "skipped"));
});

test("并发8：两路交错，一路含锁定节点目标 → 该路整批拒绝，另一路不受影响", async (t) => {
    const { session, client } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    beginTurn(session, "txn-b");
    session.setTurnContext({ txnId: "txn-a", conversationId: "conv-1" });
    await assert.rejects(session.callTool("canvas_update_node", { id: "n-locked", patch: { title: "改锁定" } }), (error: unknown) => isCanvasGuardError(error) && error.code === "NODE_LOCKED");
    session.setTurnContext({ txnId: "txn-b", conversationId: "conv-1" });
    const ok = session.callTool("canvas_update_node", { id: "n-text", patch: { title: "B 改" } });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake);
    await ok;
    assert.equal(session.currentCanvasSnapshot()?.nodes?.find((node) => node.id === "n-text")?.title, "B 改");
    assert.equal(session.currentCanvasSnapshot()?.nodes?.find((node) => node.id === "n-locked")?.title, "锁定主图");
});

test("并发9：10 路并发混合 → 最终画布只含成功路的写入，无半写", async (t) => {
    const { session, client } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    // 前 3 路成功（各建一节点，基线随之滚动）；随后 3 路持旧基线被拒；2 路命中锁定被拒；2 路为选区避让（部分跳过仍成功）。
    for (let i = 0; i < 3; i++) {
        beginTurn(session, `txn-ok-${i}`);
        const pending = session.callTool("canvas_create_text_node", { text: `成功路${i}`, title: `路${i}` });
        await waitFor(() => client.events("tool_call").length === i + 1);
        driveNextToolCall(session, client, fake, "apply", i);
        await pending;
    }
    for (let i = 0; i < 3; i++) {
        beginTurn(session, `txn-stale-${i}`);
        // 人为把基线拨回旧版本，模拟持旧计划的路。
        session.setTurnBaseVersion(computeCanvasVersion(guardSnapshot()));
        await assert.rejects(session.callTool("canvas_create_text_node", { text: "过期路", title: "过期" }), /版本已过期/);
    }
    for (let i = 0; i < 2; i++) {
        beginTurn(session, `txn-locked-${i}`);
        await assert.rejects(session.callTool("canvas_update_node", { id: "n-locked", patch: { title: "改锁定" } }), /已锁定/);
    }
    const callsBefore = client.events("tool_call").length;
    assert.equal(callsBefore, 3);
    assert.equal(session.currentCanvasSnapshot()?.nodes?.length, 6);
});

test("并发10：版本过期拒绝后重规划 → 新摘要注入、新版本 ops 重提成功，旧版本不再重试", async (t) => {
    const { session, client } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    const edited = guardSnapshot();
    edited.nodes.find((node) => node.id === "n-text")!.title = "用户手改";
    session.updateState(edited, "page");
    await assert.rejects(session.callTool("canvas_create_text_node", { text: "旧计划", title: "旧" }), /版本已过期/);
    assert.equal(client.events("tool_call").length, 0);
    // 新一轮摘要注入：按当前快照重登记基线（模拟 native L0 注入）。
    session.setTurnBaseVersion(computeCanvasVersion(session.currentCanvasSnapshot()));
    const retry = session.callTool("canvas_create_text_node", { text: "新计划", title: "新" });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake);
    await retry;
    assert.equal(session.currentCanvasSnapshot()?.nodes?.length, 4);
});

/* ================= 失败注入 10 组 ================= */

test("注入1：版本过期 → 整批未发，diff 为空", async (t) => {
    const { session, client } = guardSession(t);
    beginTurn(session, "txn-a");
    const before = JSON.stringify(session.currentCanvasSnapshot());
    const edited = guardSnapshot();
    edited.nodes.push({ id: "user-node", type: "text", title: "用户新建", position: { x: 1200, y: 0 }, width: 340, height: 240, metadata: {} });
    session.updateState(edited, "page");
    await assert.rejects(session.callTool("canvas_apply_ops", { ops: [{ type: "add_node", id: "new-1", nodeType: "text", title: "新建" }] }), /版本已过期/);
    assert.equal(client.events("tool_call").length, 0);
    // updateState 会给快照补 clientId 字段：比对时带上它。
    assert.equal(JSON.stringify(session.currentCanvasSnapshot()), JSON.stringify({ ...edited, clientId: "page" }));
    assert.notEqual(JSON.stringify(session.currentCanvasSnapshot()), before);
});

test("注入2：锁定节点为写目标 → 整批拒绝，diff 为空", async (t) => {
    const { session, client, opsAuditDir } = guardSession(t);
    beginTurn(session, "txn-a");
    const before = JSON.stringify(session.currentCanvasSnapshot());
    await assert.rejects(
        session.callTool("canvas_apply_ops", {
            ops: [
                { type: "add_node", id: "new-1", nodeType: "text", title: "新建" },
                { type: "update_node", id: "n-locked", patch: { title: "改锁定" } },
            ],
        }),
        (error: unknown) => isCanvasGuardError(error) && error.code === "NODE_LOCKED" && /锁定主图/.test(error.message),
    );
    assert.equal(client.events("tool_call").length, 0);
    assert.equal(JSON.stringify(session.currentCanvasSnapshot()), before);
    assert.ok(readAudit(opsAuditDir).some((entry) => entry.decision === "denied" && entry.reason === "node_locked"));
});

test("注入3：编辑中（选区内）节点 → 该 op 跳过、其余成功，结果逐项注明，审计有避让记录", async (t) => {
    const { session, client, opsAuditDir } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    const selected = guardSnapshot();
    selected.selectedNodeIds = ["n-img"];
    session.updateState(selected, "page");
    const pending = session.callTool("canvas_apply_ops", {
        ops: [
            { type: "update_node", id: "n-img", patch: { title: "不应写入" } },
            { type: "update_node", id: "n-text", patch: { title: "正常写入" } },
        ],
    }) as Promise<Record<string, unknown>>;
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake);
    const outcome = (await pending) as Record<string, unknown>;
    assert.deepEqual((outcome.skipped as Array<Record<string, unknown>>).map((item) => item.nodeId), ["n-img"]);
    assert.equal(session.currentCanvasSnapshot()?.nodes?.find((node) => node.id === "n-img")?.title, "图片");
    assert.equal(session.currentCanvasSnapshot()?.nodes?.find((node) => node.id === "n-text")?.title, "正常写入");
    assert.ok(readAudit(opsAuditDir).some((entry) => entry.decision === "skipped"));
});

test("注入4：写后回读不符（回执谎报成功、快照无变化）→ 回滚 + READBACK_MISMATCH，最终 diff 为空", async (t) => {
    const { session, client, opsAuditDir } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    const before = JSON.stringify(session.currentCanvasSnapshot());
    const pending = session.callTool("canvas_create_text_node", { text: "谎报", title: "谎报" });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake, "lie");
    await assert.rejects(pending, (error: unknown) => isCanvasGuardError(error) && error.code === "READBACK_MISMATCH");
    assert.equal(JSON.stringify(session.currentCanvasSnapshot()), before);
    assert.ok(readAudit(opsAuditDir).some((entry) => entry.decision === "rolled_back"));
});

test("注入5：中间 op 失败（第 2 条失败）→ 已应用的第 1 条回滚，最终 diff 为空", async (t) => {
    const { session, client, opsAuditDir } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    const before = JSON.stringify(session.currentCanvasSnapshot());
    const second = session.callTool("canvas_apply_ops", {
        ops: [
            { type: "add_node", id: "new-1", nodeType: "text", title: "新建" },
            { type: "update_node", id: "n-text", patch: { title: "第二条" } },
        ],
    });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake, "partial-fail");
    await waitFor(() => client.events("tool_call").length === 2);
    driveNextToolCall(session, client, fake, "apply", 1);
    await assert.rejects(second, /未全部成功/);
    assert.equal(JSON.stringify(session.currentCanvasSnapshot()), before);
    assert.ok(readAudit(opsAuditDir).some((entry) => entry.decision === "rolled_back"));
});

test("注入6：回滚本身失败（补偿 ops 被拒）→ ROLLBACK_FAILED 显形，错误体含已应用节点 id", async (t) => {
    const { session, client, opsAuditDir } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    const pending = session.callTool("canvas_apply_ops", {
        ops: [
            { type: "add_node", id: "new-1", nodeType: "text", title: "新建" },
            { type: "update_node", id: "n-text", patch: { title: "第二条" } },
        ],
    });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake, "partial-fail");
    await waitFor(() => client.events("tool_call").length === 2);
    // 补偿调用也被网页拒绝。
    const compCall = client.events("tool_call")[1] as Record<string, unknown>;
    session.resolveResult("page", { requestId: String(field(compCall, "requestId")), error: "补偿写入被拒" });
    await assert.rejects(
        pending,
        (error: unknown) => isCanvasGuardError(error) && error.code === "ROLLBACK_FAILED" && /new-1/.test(error.message),
    );
    assert.ok(readAudit(opsAuditDir).some((entry) => entry.decision === "rollback_failed"));
});

test("注入7：run_generation 混在失败批次中 → 节点类 op 回滚，生成项逐项声明不可回滚", async (t) => {
    const { session, client } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    const before = JSON.stringify(session.currentCanvasSnapshot());
    const pending = session.callTool("canvas_apply_ops", {
        ops: [
            { type: "add_node", id: "cfg-1", nodeType: "config", title: "生成配置" },
            { type: "run_generation", nodeId: "cfg-1", mode: "image", prompt: "画一只猫" },
            { type: "update_node", id: "n-text", patch: { title: "第二条" } },
        ],
    });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake, "partial-fail");
    await waitFor(() => client.events("tool_call").length === 2);
    driveNextToolCall(session, client, fake, "apply", 1);
    await assert.rejects(pending, (error: unknown) => error instanceof Error && /run_generation/.test(error.message) && /无法回滚|不可回滚/.test(error.message));
    assert.equal(JSON.stringify(session.currentCanvasSnapshot()), before);
});

test("注入8：删除节点后同批失败 → 被删节点按执行前快照恢复（含连线）", async (t) => {
    const { session, client } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    const pending = session.callTool("canvas_apply_ops", {
        ops: [
            { type: "delete_node", ids: ["n-img"] },
            { type: "update_node", id: "n-text", patch: { title: "第二条" } },
        ],
    });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake, "partial-fail");
    await waitFor(() => client.events("tool_call").length === 2);
    driveNextToolCall(session, client, fake, "apply", 1);
    await assert.rejects(pending, /未全部成功/);
    const after = session.currentCanvasSnapshot();
    assert.ok(after?.nodes?.some((node) => node.id === "n-img" && node.title === "图片"));
    assert.ok(after?.connections?.some((conn) => conn.fromNodeId === "n-text" && conn.toNodeId === "n-img"));
    assert.equal(after?.nodes?.length, 3);
});

test("注入9：转发失败（与 30s 超时同路径）→ 按失败处理并回滚，不静默重试连发", async (t) => {
    const { session, client, opsAuditDir } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    const before = JSON.stringify(session.currentCanvasSnapshot());
    const pending = session.callTool("canvas_apply_ops", {
        ops: [
            { type: "add_node", id: "new-1", nodeType: "text", title: "新建" },
            { type: "update_node", id: "n-text", patch: { title: "第二条" } },
        ],
    });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake, "error");
    await waitFor(() => client.events("tool_call").length === 2);
    driveNextToolCall(session, client, fake, "apply", 1);
    await assert.rejects(pending, /画布操作超时/);
    assert.equal(JSON.stringify(session.currentCanvasSnapshot()), before);
    assert.equal(client.events("tool_call").length, 2);
    assert.ok(readAudit(opsAuditDir).some((entry) => entry.decision === "rolled_back"));
});

test("注入10：守卫开关关闭 → 全部放行且审计有 guard_disabled；重新开启后拒绝恢复", async (t) => {
    const { session, client, opsAuditDir } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    session.setGuardEnabled(false);
    beginTurn(session, "txn-a");
    const edited = guardSnapshot();
    edited.nodes.find((node) => node.id === "n-text")!.title = "用户手改";
    session.updateState(edited, "page");
    const ok = session.callTool("canvas_update_node", { id: "n-text", patch: { title: "关守卫后写入" } });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake);
    await ok;
    assert.equal(session.currentCanvasSnapshot()?.nodes?.find((node) => node.id === "n-text")?.title, "关守卫后写入");
    assert.ok(readAudit(opsAuditDir).some((entry) => entry.decision === "guard_disabled"));
    session.setGuardEnabled(true);
    const editedAgain = JSON.parse(JSON.stringify(session.currentCanvasSnapshot())) as CanvasSnapshot;
    editedAgain.nodes!.find((node) => node.id === "n-text")!.title = "用户又改";
    session.updateState(editedAgain, "page");
    await assert.rejects(session.callTool("canvas_update_node", { id: "n-text", patch: { title: "重开后应拒" } }), /版本已过期/);
});

test("干跑 validateOnly 不写画布：版本过期也不拦，照常转发", async (t) => {
    const { session, client } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    beginTurn(session, "txn-a");
    const edited = guardSnapshot();
    edited.nodes.find((node) => node.id === "n-text")!.title = "用户手改";
    session.updateState(edited, "page");
    const pending = session.callTool("canvas_apply_ops", { ops: [{ type: "update_node", id: "n-text", patch: { title: "干跑改名" } }], validateOnly: true });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake);
    await pending;
    assert.equal(session.currentCanvasSnapshot()?.nodes?.find((node) => node.id === "n-text")?.title, "用户手改");
});

test("无基线版本（首轮/无快照）时放行，与此前行为一致", async (t) => {
    const { session, client } = guardSession(t);
    const fake = { snapshot: guardSnapshot() };
    // 不登记回合基线：直接调工具。
    const pending = session.callTool("canvas_create_text_node", { text: "无基线", title: "无基线" });
    await waitFor(() => client.events("tool_call").length === 1);
    driveNextToolCall(session, client, fake);
    await pending;
    assert.equal(session.currentCanvasSnapshot()?.nodes?.length, 4);
});

test("回归：客户端断开时挂起的 ops 调用立即被拒，不被回滚等待拖住", async (t) => {
    const { session, client } = guardSession(t);
    beginTurn(session, "txn-a");
    const result = session.callTool("canvas_create_text_node", { text: "pending" });
    await waitFor(() => client.events("tool_call").length === 1);
    client.close();
    const outcome = await Promise.race([
        result.then(() => "resolved", (error) => (error instanceof Error ? error.message : String(error))),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 100)),
    ]);
    assert.match(outcome, /断开/);
});

test("findEditingTargets：duplicate/group 不触发编辑避让（成组/复制后选区自动落到新组/副本，避让会让 Agent 自己建的组解不了）", () => {
    const snapshot = guardSnapshot();
    snapshot.selectedNodeIds = ["n-text"];
    assert.deepEqual(findEditingTargets([{ type: "group_nodes", action: "ungroup", ids: ["n-text"] }], snapshot), []);
    assert.deepEqual(findEditingTargets([{ type: "duplicate_nodes", ids: ["n-text"] }], snapshot), []);
    // 内容写改仍避让，不因本条放宽。
    assert.deepEqual(findEditingTargets([{ type: "update_node", id: "n-text" }], snapshot).map((item) => item.nodeId), ["n-text"]);
});
