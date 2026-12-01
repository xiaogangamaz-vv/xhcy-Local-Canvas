import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { NativeHistoryStore } from "./native-history.js";
import { resolveNativeApproval, runNativeTurn, type NativeDeps } from "./native.js";
import type { CanvasSnapshot } from "../canvas/types.js";

/** 测试快照：两个已定稿节点（final-1 带 2 条关联连线）与一个普通节点；locked/finalized 是 web 侧字段，经快照透传。 */
const snapshot: CanvasSnapshot = {
    projectId: "canvas-finalized",
    title: "canvas-finalized",
    nodes: [
        { id: "final-1", type: "image", title: "定稿主图", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { finalized: true } },
        { id: "final-2", type: "text", title: "定稿文案", position: { x: 400, y: 0 }, width: 340, height: 240, metadata: { finalized: true } },
        { id: "normal-1", type: "text", title: "普通节点", position: { x: 800, y: 0 }, width: 340, height: 240, metadata: {} },
    ],
    connections: [
        { id: "conn-1", fromNodeId: "final-1", toNodeId: "normal-1" },
        { id: "conn-2", fromNodeId: "normal-1", toNodeId: "final-1" },
    ],
    selectedNodeIds: [],
    viewport: { x: 0, y: 0, k: 1 },
};

type ScriptStep = { tool: string; args: Record<string, unknown> };
type SeenRequest = { body: { messages: Array<{ role: string; content?: unknown }> } };

/** 假模型服务：按请求里已有 tool 结果的条数依次发出 script 里的工具调用，脚本用完后回最终文本。 */
function startScriptedModelServer(seen: SeenRequest[], script: ScriptStep[]) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            const body = JSON.parse(raw);
            seen.push({ body });
            res.writeHead(200, { "content-type": "text/event-stream" });
            const toolResults = body.messages.filter((message: { role: string }) => message.role === "tool").length;
            const step = script[toolResults];
            if (step) {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call-${toolResults + 1}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } }] } }] })}\n\n`);
                res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
                return;
            }
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "处理完毕" } }] })}\n\n`);
            res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
        });
    });
    return new Promise<{ server: Server; baseUrl: string }>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}` });
        });
    });
}

/** 组装一轮 native 依赖：工具调用只记录不真执行，快照用上面的定稿夹具。 */
function makeDeps(baseUrl: string, toolCalls: Array<{ name: unknown; input: unknown }>, extra: Partial<NativeDeps> = {}): NativeDeps {
    return {
        callTool: async (name, input) => {
            toolCalls.push({ name, input });
            return { ok: true };
        },
        modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
        costLedgerDir: fs.mkdtempSync(path.join(os.tmpdir(), "finalized-cost-")),
        historyStore: new NativeHistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), "finalized-history-"))),
        getCanvasSnapshot: () => snapshot,
        ...extra,
    };
}

/** 造一个按 decisions 队列依次答复审批的 emit，并把每次审批载荷记进 approvals。 */
function makeEmit(decisions: string[], approvals: Array<Record<string, unknown>>) {
    return (type: string, payload: unknown) => {
        if (type !== "codex_approval") return;
        const record = payload as Record<string, unknown>;
        approvals.push(record);
        const decision = decisions[approvals.length - 1] ?? "decline";
        setTimeout(() => resolveNativeApproval(String(record.requestId || ""), decision), 0);
    };
}

/** 取某次请求里最后一条 tool 结果的内容。 */
function lastToolContent(seen: SeenRequest[], requestIndex: number) {
    const tools = seen[requestIndex].body.messages.filter((message) => message.role === "tool");
    return String(tools.at(-1)?.content || "");
}

test("删除已定稿节点：先弹强确认且 detail 带影响清单，用户拒绝时工具不执行、模型收到说明", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, [{ tool: "canvas_delete_nodes", args: { ids: ["final-1"] } }]);
    try {
        const toolCalls: Array<{ name: unknown; input: unknown }> = [];
        const approvals: Array<Record<string, unknown>> = [];
        await runNativeTurn("删掉定稿主图", makeEmit(["decline"], approvals), makeDeps(baseUrl, toolCalls), { conversationId: "conv-final-decline" });
        assert.equal(approvals.length, 1);
        assert.equal(approvals[0].approvalKind, "finalized");
        assert.match(String(approvals[0].detail || ""), /删除「定稿主图」（final-1），关联连线 2 条/);
        assert.deepEqual(toolCalls, []);
        assert.match(lastToolContent(seen, 1), /用户未确认对已定稿节点的操作，已跳过本次调用/);
        assert.match(lastToolContent(seen, 1), /定稿主图/);
    } finally {
        server.close();
    }
});

test("删除已定稿节点：用户接受后正常执行", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, [{ tool: "canvas_delete_nodes", args: { ids: ["final-1"] } }]);
    try {
        const toolCalls: Array<{ name: unknown; input: unknown }> = [];
        const approvals: Array<Record<string, unknown>> = [];
        await runNativeTurn("删掉定稿主图", makeEmit(["accept"], approvals), makeDeps(baseUrl, toolCalls), { conversationId: "conv-final-accept" });
        assert.equal(approvals.length, 1);
        assert.deepEqual(toolCalls.map((call) => call.name), ["canvas_delete_nodes"]);
    } finally {
        server.close();
    }
});

test("acceptForSession 对定稿门不生效：同一轮第二次删定稿仍要确认", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, [
        { tool: "canvas_delete_nodes", args: { ids: ["final-1"] } },
        { tool: "canvas_delete_nodes", args: { ids: ["final-2"] } },
    ]);
    try {
        const toolCalls: Array<{ name: unknown; input: unknown }> = [];
        const approvals: Array<Record<string, unknown>> = [];
        await runNativeTurn("把两张定稿都删了", makeEmit(["acceptForSession", "decline"], approvals), makeDeps(baseUrl, toolCalls), { conversationId: "conv-final-session" });
        assert.equal(approvals.length, 2);
        assert.deepEqual(toolCalls.map((call) => call.name), ["canvas_delete_nodes"]);
        assert.match(lastToolContent(seen, 2), /用户未确认对已定稿节点的操作/);
    } finally {
        server.close();
    }
});

test("生成审批被跳过（skipGenerationApproval）时定稿门仍触发，与审批模式互不影响", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, [{ tool: "canvas_delete_nodes", args: { ids: ["final-1"] } }]);
    try {
        const toolCalls: Array<{ name: unknown; input: unknown }> = [];
        const approvals: Array<Record<string, unknown>> = [];
        await runNativeTurn("删掉定稿主图", makeEmit(["decline"], approvals), makeDeps(baseUrl, toolCalls, { skipGenerationApproval: true }), { conversationId: "conv-final-skip" });
        assert.equal(approvals.length, 1);
        assert.deepEqual(toolCalls, []);
    } finally {
        server.close();
    }
});

test("覆盖已定稿节点（改文本）同样触发强确认，清单动作记为覆盖", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, [{ tool: "canvas_update_node_text", args: { id: "final-2", text: "新文案" } }]);
    try {
        const toolCalls: Array<{ name: unknown; input: unknown }> = [];
        const approvals: Array<Record<string, unknown>> = [];
        await runNativeTurn("改定稿文案", makeEmit(["decline"], approvals), makeDeps(baseUrl, toolCalls), { conversationId: "conv-final-update" });
        assert.equal(approvals.length, 1);
        assert.match(String(approvals[0].detail || ""), /覆盖「定稿文案」（final-2）/);
        assert.deepEqual(toolCalls, []);
    } finally {
        server.close();
    }
});

test("删除普通节点不触发定稿确认，直接执行", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, [{ tool: "canvas_delete_nodes", args: { ids: ["normal-1"] } }]);
    try {
        const toolCalls: Array<{ name: unknown; input: unknown }> = [];
        const approvals: Array<Record<string, unknown>> = [];
        await runNativeTurn("删掉普通节点", makeEmit([], approvals), makeDeps(baseUrl, toolCalls), { conversationId: "conv-final-normal" });
        assert.equal(approvals.length, 0);
        assert.deepEqual(toolCalls.map((call) => call.name), ["canvas_delete_nodes"]);
    } finally {
        server.close();
    }
});
