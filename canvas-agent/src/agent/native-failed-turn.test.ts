import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { NativeHistoryStore } from "./native-history.js";
import { runNativeTurn } from "./native.js";

/** 测试专用的成本账本目录，避免测试数据写进真实配置目录。 */
const testCostDir = fs.mkdtempSync(path.join(os.tmpdir(), "native-failed-turn-cost-"));

type SeenMessage = { role: string; content?: unknown; tool_calls?: Array<{ id?: string; function?: { name?: string } }>; failed?: unknown };
type SeenRequest = { body: { stream?: boolean; messages: SeenMessage[] } };

function listen(server: Server) {
    return new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
}

/** 启动一个永远返回 401 的假模型服务（模拟上游鉴权失败：不可重试、回合在首个请求处中断）。 */
function startFailingModelServer(seen: SeenRequest[]) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            seen.push({ body: JSON.parse(raw) });
            res.writeHead(401, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "upstream provider authentication failed" } }));
        });
    });
    return listen(server).then((baseUrl) => ({ server, baseUrl }));
}

/** 启动一个只回固定文本的假模型服务（SSE 流式）。 */
function startTextModelServer(seen: SeenRequest[], text = "好的") {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            seen.push({ body: JSON.parse(raw) });
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
            res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
        });
    });
    return listen(server).then((baseUrl) => ({ server, baseUrl }));
}

/** 启动一个「先给工具调用、收到工具结果后改口 401」的假模型服务（模拟回合中途失败）。 */
function startToolThenFailModelServer(seen: SeenRequest[]) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            const body = JSON.parse(raw);
            seen.push({ body });
            if (body.messages.some((message: { role: string }) => message.role === "tool")) {
                res.writeHead(401, { "content-type": "application/json" });
                res.end(JSON.stringify({ error: { message: "upstream provider authentication failed" } }));
                return;
            }
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "canvas_get_state", arguments: "{}" } }] } }] })}\n\n`);
            res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
        });
    });
    return listen(server).then((baseUrl) => ({ server, baseUrl }));
}

function makeDeps(baseUrl: string, historyStore: NativeHistoryStore) {
    return {
        historyStore,
        callTool: async () => ({ nodes: [] }),
        modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
        costLedgerDir: testCostDir,
        retryDelaysMs: [] as number[],
    };
}

function collectEvents() {
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const emit = (type: string, payload: unknown) => events.push({ type, payload: payload as Record<string, unknown> });
    return { events, emit };
}

test("a first turn that fails upstream still lands in history and can be rewound", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-failed-turn-"));
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startFailingModelServer(seen);
    try {
        const store = new NativeHistoryStore(dir);
        const { events, emit } = collectEvents();
        await runNativeTurn("做一张电商主图", emit, makeDeps(baseUrl, store), { conversationId: "conv-fail-first" });

        assert.equal(events.some((event) => event.type === "agent_error"), true);
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 1 } });

        // 失败回合必须已落盘：会话存在、含本轮用户消息与一条带 failed 标记的占位。
        const entry = store.getEntry("conv-fail-first");
        assert.ok(entry, "failed turn must be persisted");
        assert.equal(entry.messages.length, 2);
        assert.deepEqual(entry.messages[0], { role: "user", content: "做一张电商主图" });
        const placeholder = entry.messages[1];
        assert.equal(placeholder.role, "assistant");
        assert.equal(placeholder.role === "assistant" && placeholder.failed, true);
        assert.match(placeholder.role === "assistant" && typeof placeholder.content === "string" ? placeholder.content : "", /请求失败/);
        assert.equal(store.list().find((item) => item.id === "conv-fail-first")?.turns, 1);

        // 落盘文件重载后标记仍在，且 rewind 到该回合成功（面板重新生成的链路第一步）。
        const reloaded = new NativeHistoryStore(dir);
        const reloadedEntry = reloaded.getEntry("conv-fail-first");
        assert.equal(reloadedEntry?.messages[1].role === "assistant" && reloadedEntry.messages[1].failed, true);
        const result = reloaded.rewind("conv-fail-first", 0);
        assert.deepEqual(result, { userText: "做一张电商主图", deleted: true });
        assert.equal(reloaded.getEntry("conv-fail-first"), undefined);
    } finally {
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("regenerating a failed last turn keeps earlier turns and the resent turn runs in the same conversation", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-failed-turn-"));
    const okSeen: SeenRequest[] = [];
    const failSeen: SeenRequest[] = [];
    const ok = await startTextModelServer(okSeen);
    const fail = await startFailingModelServer(failSeen);
    try {
        const store = new NativeHistoryStore(dir);
        const { emit } = collectEvents();
        await runNativeTurn("第一问", emit, makeDeps(ok.baseUrl, store), { conversationId: "conv-regen" });
        await runNativeTurn("第二问", emit, makeDeps(fail.baseUrl, store), { conversationId: "conv-regen" });

        const before = store.getEntry("conv-regen");
        assert.equal(before?.messages.length, 4);
        assert.equal(before?.messages[3].role === "assistant" && before.messages[3].failed, true);

        // 回退到失败回合：返回该轮原文、保留第一轮、会话不删。
        const result = store.rewind("conv-regen", 1);
        assert.deepEqual(result, { userText: "第二问", deleted: false });
        assert.deepEqual(store.get("conv-regen"), [
            { role: "user", content: "第一问" },
            { role: "assistant", content: "好的" },
        ]);

        // 用回退拿到的原文在同一会话重发：正常完成，且发给上游的上下文干净（无存储标记）。
        await runNativeTurn(result!.userText, emit, makeDeps(ok.baseUrl, store), { conversationId: "conv-regen" });
        const resent = okSeen.at(-1)!;
        assert.equal(JSON.stringify(resent.body.messages).includes('"failed"'), false);
        assert.deepEqual(
            resent.body.messages.filter((message) => message.role !== "system").map((message) => [message.role, message.content]),
            [
                ["user", "第一问"],
                ["assistant", "好的"],
                ["user", "第二问"],
            ],
        );
        assert.equal(store.getEntry("conv-regen")?.messages.length, 4);
    } finally {
        ok.server.close();
        fail.server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("a follow-up turn after a failed turn sends the failure note without the storage marker", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-failed-turn-"));
    const okSeen: SeenRequest[] = [];
    const failSeen: SeenRequest[] = [];
    const ok = await startTextModelServer(okSeen);
    const fail = await startFailingModelServer(failSeen);
    try {
        const store = new NativeHistoryStore(dir);
        const { events, emit } = collectEvents();
        await runNativeTurn("第一问", emit, makeDeps(fail.baseUrl, store), { conversationId: "conv-followup" });
        await runNativeTurn("继续", emit, makeDeps(ok.baseUrl, store), { conversationId: "conv-followup" });

        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 0 } });
        // 上下文组装：占位以无标记的普通 assistant 说明出现，user/assistant 保持交替。
        const sent = okSeen.at(-1)!.body.messages.filter((message) => message.role !== "system");
        assert.deepEqual(
            sent.map((message) => message.role),
            ["user", "assistant", "user"],
        );
        assert.equal(sent[0].content, "第一问");
        assert.match(String(sent[1].content), /请求失败/);
        assert.equal(sent.every((message) => !("failed" in message)), true);
        assert.equal(sent[2].content, "继续");

        // 存储层仍保留原始形态（带标记的占位不被上下文组装改写掉）。
        const stored = store.getEntry("conv-followup");
        assert.equal(stored?.messages[1].role === "assistant" && stored.messages[1].failed, true);
        assert.equal(stored?.messages.length, 4);
    } finally {
        ok.server.close();
        fail.server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("a turn failing after a completed tool step persists the step plus placeholder and rewinds", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-failed-turn-"));
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startToolThenFailModelServer(seen);
    try {
        const store = new NativeHistoryStore(dir);
        const { events, emit } = collectEvents();
        await runNativeTurn("看看画布", emit, makeDeps(baseUrl, store), { conversationId: "conv-tool-fail" });

        assert.equal(events.some((event) => event.type === "agent_error"), true);
        const entry = store.getEntry("conv-tool-fail");
        assert.ok(entry, "failed turn with a completed tool step must be persisted");
        assert.equal(entry.messages.length, 4);
        assert.deepEqual(entry.messages[0], { role: "user", content: "看看画布" });
        const toolCallMessage = entry.messages[1];
        assert.equal(toolCallMessage.role === "assistant" && toolCallMessage.tool_calls?.[0]?.id, "call-1");
        assert.deepEqual(entry.messages[2], { role: "tool", tool_call_id: "call-1", content: JSON.stringify({ nodes: [] }) });
        assert.equal(entry.messages[3].role === "assistant" && entry.messages[3].failed, true);

        const result = store.rewind("conv-tool-fail", 0);
        assert.deepEqual(result, { userText: "看看画布", deleted: true });
    } finally {
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
