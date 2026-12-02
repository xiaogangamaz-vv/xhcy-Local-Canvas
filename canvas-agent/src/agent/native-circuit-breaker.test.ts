import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { NativeHistoryStore } from "./native-history.js";
import { runNativeTurn } from "./native.js";

/** 测试专用的成本账本目录，避免测试数据写进真实配置目录。 */
const testCostDir = fs.mkdtempSync(path.join(os.tmpdir(), "native-breaker-cost-"));

type SeenMessage = { role: string; content?: unknown };
type SeenRequest = { body: { messages: SeenMessage[] } };
type Decision = { tool: { name: string; arguments: string } } | { text: string };

/** 启动一个按脚本应答的假模型服务：每收到一次请求，按当前消息列表决定回工具调用还是最终文本。 */
function startScriptedModelServer(seen: SeenRequest[], decide: (messages: SeenMessage[]) => Decision) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            const body = JSON.parse(raw) as SeenRequest["body"];
            seen.push({ body });
            const decision = decide(body.messages);
            res.writeHead(200, { "content-type": "text/event-stream" });
            if ("tool" in decision) {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call-${seen.length}`, type: "function", function: { name: decision.tool.name, arguments: decision.tool.arguments } }] } }] })}\n\n`);
                res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
            } else {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: decision.text } }] })}\n\n`);
                res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
            }
        });
    });
    return new Promise<{ server: Server; baseUrl: string }>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}` });
        });
    });
}

/** 组装一轮测试用的 deps：历史与账本都隔离到临时目录。 */
function makeDeps(baseUrl: string, callTool: (name: unknown, input: unknown) => Promise<unknown>) {
    return {
        historyStore: new NativeHistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), "native-breaker-history-"))),
        callTool,
        modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
        costLedgerDir: testCostDir,
        skipGenerationApproval: true,
    };
}

type CollectedEvent = { type: string; payload: Record<string, unknown> };

function collectEvents() {
    const events: CollectedEvent[] = [];
    return { events, emit: (type: string, payload: unknown) => events.push({ type, payload: payload as Record<string, unknown> }) };
}

function toolResultCount(messages: SeenMessage[]) {
    return messages.filter((message) => message.role === "tool").length;
}

test("同指纹工具失败两次后熔断停轮，上游请求次数有界", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, () => ({ tool: { name: "canvas_get_state", arguments: "{}" } }));
    try {
        let executions = 0;
        const { events, emit } = collectEvents();
        await runNativeTurn("读一下画布", emit, makeDeps(baseUrl, async () => {
            executions += 1;
            throw new Error("画布服务炸了");
        }));
        assert.equal(executions, 2);
        assert.equal(seen.length, 2);
        const error = events.find((event) => event.type === "agent_error");
        assert.match(String(error?.payload.message || ""), /同一操作已用相同参数失败两次（canvas_get_state）/);
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 1 } });
    } finally {
        server.close();
    }
});

test("附件缺失 id 被短路：同 id 第二次落图调用不再真正执行", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, (messages) =>
        toolResultCount(messages) >= 2 ? { text: "已换路完成" } : { tool: { name: "canvas_create_attachment_nodes", arguments: JSON.stringify({ attachmentIds: ["att-x"] }) } },
    );
    try {
        let executions = 0;
        const { events, emit } = collectEvents();
        await runNativeTurn("把图放上画布", emit, makeDeps(baseUrl, async () => {
            executions += 1;
            throw new Error("找不到本轮图片附件：att-x。本轮可用附件 id：（无）");
        }));
        assert.equal(executions, 1);
        assert.equal(seen.length, 3);
        const toolMessages = seen[2].body.messages.filter((message) => message.role === "tool");
        assert.equal(toolMessages.length, 2);
        assert.match(String(toolMessages[0].content), /工具调用失败：找不到本轮图片附件：att-x/);
        assert.match(String(toolMessages[0].content), /系统提示：该附件 id 在本轮不存在/);
        assert.match(String(toolMessages[1].content), /^（系统提示：该附件 id 在本轮不存在/);
        assert.equal(events.some((event) => event.type === "agent_error"), false);
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 0 } });
    } finally {
        server.close();
    }
});

test("附件缺失失败累计三次后停轮并提示重新上传", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, (messages) => ({
        tool: { name: "canvas_create_attachment_nodes", arguments: JSON.stringify({ attachmentIds: [`att-${toolResultCount(messages) + 1}`] }) },
    }));
    try {
        let executions = 0;
        const { events, emit } = collectEvents();
        await runNativeTurn("把图放上画布", emit, makeDeps(baseUrl, async (_name, input) => {
            executions += 1;
            const id = String((input as { attachmentIds: string[] }).attachmentIds[0]);
            throw new Error(`找不到本轮图片附件：${id}。本轮可用附件 id：（无）`);
        }));
        assert.equal(executions, 3);
        assert.equal(seen.length, 3);
        const error = events.find((event) => event.type === "agent_error");
        assert.match(String(error?.payload.message || ""), /附件多次调用失败（图片附件可能已失效），已停止本轮，请重新上传图片后再试/);
    } finally {
        server.close();
    }
});

test("预落画布：上传图在第一次模型请求前落成节点，引用图只追加说明", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, () => ({ text: "好的" }));
    try {
        const calls: Array<{ name: unknown; input: unknown }> = [];
        const { events, emit } = collectEvents();
        await runNativeTurn("用这张图做一张海报", emit, makeDeps(baseUrl, async (name, input) => {
            calls.push({ name, input });
            return { nodes: [{ id: "node-placed-1", attachmentId: "att-1", title: "商品.png" }], missingAttachmentIds: [] };
        }), { attachmentRefs: [{ id: "att-1", name: "商品.png" }, { id: "att-9", name: "参考.png", nodeId: "node-ref-9" }] });
        assert.equal(calls.length, 1);
        assert.equal(calls[0].name, "canvas_create_attachment_nodes");
        assert.deepEqual((calls[0].input as { attachmentIds: string[] }).attachmentIds, ["att-1"]);
        assert.equal(seen.length, 1);
        const user = seen[0].body.messages.find((message) => message.role === "user");
        assert.match(String(user?.content), /本轮上传的图片已放上画布：商品\.png → 节点 node-placed-1/);
        assert.match(String(user?.content), /不要再调用 canvas_create_attachment_nodes 重复落图/);
        assert.match(String(user?.content), /本轮引用的画布图片：参考\.png → 节点 node-ref-9/);
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 0 } });
    } finally {
        server.close();
    }
});

test("预落画布：内部截图附件（kind=canvas-view）被跳过，混合附件只落普通上传图", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, () => ({ text: "好的" }));
    try {
        const calls: Array<{ name: unknown; input: unknown }> = [];
        const { emit } = collectEvents();
        await runNativeTurn("看看画布并用这张图做海报", emit, makeDeps(baseUrl, async (name, input) => {
            calls.push({ name, input });
            return { nodes: [{ id: "node-placed-1", attachmentId: "att-1", title: "商品.png" }], missingAttachmentIds: [] };
        }), { attachmentRefs: [{ id: "att-1", name: "商品.png" }, { id: "shot-1", name: "canvas-view.jpg", kind: "canvas-view" }] });
        assert.equal(calls.length, 1);
        assert.deepEqual((calls[0].input as { attachmentIds: string[] }).attachmentIds, ["att-1"]);
        const user = seen[0].body.messages.find((message) => message.role === "user");
        assert.match(String(user?.content), /本轮上传的图片已放上画布：商品\.png → 节点 node-placed-1/);
        assert.doesNotMatch(String(user?.content), /canvas-view/);
    } finally {
        server.close();
    }
});

test("预落画布：只有内部截图附件时不调用落图工具", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, () => ({ text: "好的" }));
    try {
        const calls: Array<{ name: unknown; input: unknown }> = [];
        const { emit } = collectEvents();
        await runNativeTurn("看看画布现在什么样", emit, makeDeps(baseUrl, async (name, input) => {
            calls.push({ name, input });
            return {};
        }), { attachmentRefs: [{ id: "shot-1", name: "canvas-view.jpg", kind: "canvas-view" }] });
        assert.equal(calls.length, 0);
        assert.equal(seen.length, 1);
    } finally {
        server.close();
    }
});

test("预落画布失败不中断回合，提示随 prompt 发给模型", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startScriptedModelServer(seen, () => ({ text: "好的" }));
    try {
        const { events, emit } = collectEvents();
        await runNativeTurn("用这张图做一张海报", emit, makeDeps(baseUrl, async () => {
            throw new Error("找不到本轮图片附件：att-1。本轮可用附件 id：（无）");
        }), { attachmentRefs: [{ id: "att-1", name: "商品.png" }] });
        assert.equal(seen.length, 1);
        const user = seen[0].body.messages.find((message) => message.role === "user");
        assert.match(String(user?.content), /附件预落画布未成功（找不到本轮图片附件：att-1/);
        assert.equal(events.some((event) => event.type === "agent_error"), false);
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 0 } });
    } finally {
        server.close();
    }
});
