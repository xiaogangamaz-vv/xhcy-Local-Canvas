import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { NativeHistoryStore, type NativeMessage } from "./native-history.js";
import { runNativeTurn } from "./native.js";

const testCostDir = fs.mkdtempSync(path.join(os.tmpdir(), "native-compact-cost-"));

type SeenRequest = { body: { stream?: boolean; messages: Array<{ role: string; content?: unknown; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> }> } };

function listen(server: Server) {
    return new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
}

function sseText(res: import("node:http").ServerResponse, text: string) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
}

function sseToolCall(res: import("node:http").ServerResponse, id: string, name: string, args = "{}") {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: args } }] } }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
}

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
    return new Promise((resolve) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => resolve(raw));
    });
}

const userMsg = (text: string): NativeMessage => ({ role: "user", content: text });
const assistantMsg = (text: string): NativeMessage => ({ role: "assistant", content: text });

test("compaction folds early turns into a structured summary with anchor backfill and keeps the recent tail", async () => {
    const seen: SeenRequest[] = [];
    const server = createServer(async (req, res) => {
        const body = JSON.parse(await readBody(req)) as SeenRequest["body"];
        seen.push({ body });
        const systemText = typeof body.messages[0]?.content === "string" ? body.messages[0].content : "";
        if (systemText.includes("检查点摘要器")) {
            // 摘要故意漏掉 config-333-2，验证确定性回填把它补回来。
            sseText(res, "## 当前任务与画布\n继续电商套图。\n\n## 资产与节点标识\n卖点库节点 text-111-0、成品图 image-222-1。");
            return;
        }
        sseText(res, "好的，继续。");
    });
    const baseUrl = await listen(server);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-compact-"));
    try {
        const store = new NativeHistoryStore(dir);
        const history: NativeMessage[] = [];
        for (let turn = 1; turn <= 8; turn++) {
            history.push(userMsg(`第 ${turn} 轮需求`));
            if (turn === 1) {
                history.push({
                    role: "assistant",
                    content: null,
                    tool_calls: [{ id: "call-a", type: "function", function: { name: "canvas_apply_ops", arguments: JSON.stringify({ ops: [{ type: "add_node", id: "text-111-0" }] }) } }],
                });
                history.push({ role: "tool", tool_call_id: "call-a", content: JSON.stringify({ createdNodes: [{ id: "image-222-1" }, { id: "config-333-2" }] }) });
                history.push(assistantMsg("卖点库和第一张图已建好。"));
            } else {
                history.push(assistantMsg(`第 ${turn} 轮回复`));
            }
        }
        store.set("conv-compact", history);
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("继续下一轮", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "k", model: "m" },
            historyStore: store,
            costLedgerDir: testCostDir,
        }, { conversationId: "conv-compact" });

        const entry = store.getEntry("conv-compact");
        assert.ok(entry?.summary, "summary should be stored");
        assert.ok(entry.summary.text.includes("text-111-0"));
        assert.ok(entry.summary.text.includes("config-333-2"), "missing anchor id must be backfilled");
        assert.equal(entry.summary.coversMessages, history.length - 6);
        // 尾巴保留最近 3 轮（6 条）+ 本轮 2 条。
        assert.equal(entry.messages.length, 8);
        // 主请求里应带上摘要系统消息。
        const mainRequest = seen.find((request) => !(typeof request.body.messages[0]?.content === "string" && request.body.messages[0].content.includes("检查点摘要器")));
        assert.ok(mainRequest?.body.messages.some((message) => message.role === "system" && typeof message.content === "string" && message.content.includes("结构化摘要")));
        assert.ok(events.some((event) => event.type === "agent_done" && event.payload.code === 0));
    } finally {
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("tool-step budget returns a wrap-up note instead of executing beyond the cap", async () => {
    const server = createServer(async (req, res) => {
        const body = JSON.parse(await readBody(req)) as SeenRequest["body"];
        const last = body.messages[body.messages.length - 1];
        if (last?.role === "tool" && typeof last.content === "string" && last.content.includes("已达上限")) {
            sseText(res, "已收尾。");
            return;
        }
        sseToolCall(res, `call-${body.messages.length}`, "canvas_get_state");
    });
    const baseUrl = await listen(server);
    try {
        let executions = 0;
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("一直读画布", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => {
                executions += 1;
                return { nodes: [] };
            },
            modelConfig: { baseUrl, apiKey: "k", model: "m" },
            costLedgerDir: testCostDir,
            budgetCaps: { requests: 40, toolSteps: 2, generations: 10 },
        });
        assert.equal(executions, 2);
        assert.ok(events.some((event) => event.type === "agent_done" && event.payload.code === 0));
    } finally {
        server.close();
    }
});

test("request budget stops the turn with a readable error once attempts exceed the cap", async () => {
    const server = createServer(async (req, res) => {
        await readBody(req);
        sseToolCall(res, `call-${Math.random()}`, "canvas_get_state");
    });
    const baseUrl = await listen(server);
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("无限调用", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({ nodes: [] }),
            modelConfig: { baseUrl, apiKey: "k", model: "m" },
            costLedgerDir: testCostDir,
            budgetCaps: { requests: 2, toolSteps: 60, generations: 10 },
        });
        const error = events.find((event) => event.type === "agent_error");
        assert.ok(String(error?.payload.message || "").includes("已达上限 2 次"));
        assert.ok(events.some((event) => event.type === "agent_done" && event.payload.code === 1));
    } finally {
        server.close();
    }
});

test("generation budget skips extra generations with a wrap-up note", async () => {
    const server = createServer(async (req, res) => {
        const body = JSON.parse(await readBody(req)) as SeenRequest["body"];
        const last = body.messages[body.messages.length - 1];
        if (last?.role === "tool" && typeof last.content === "string" && last.content.includes("生成次数已达上限")) {
            sseText(res, "已收尾。");
            return;
        }
        sseToolCall(res, `gen-${body.messages.length}`, "canvas_generate_image", JSON.stringify({ prompt: "一只猫" }));
    });
    const baseUrl = await listen(server);
    try {
        let generations = 0;
        await runNativeTurn("不停生图", () => {}, {
            callTool: async (name) => {
                if (name === "canvas_generate_image") generations += 1;
                return { ok: true };
            },
            modelConfig: { baseUrl, apiKey: "k", model: "m" },
            costLedgerDir: testCostDir,
            skipGenerationApproval: true,
            budgetCaps: { requests: 40, toolSteps: 60, generations: 1 },
        });
        assert.equal(generations, 1);
    } finally {
        server.close();
    }
});

test("completed tool steps persist incrementally even when the turn later fails, and a dangling tail is sanitized on load", async () => {
    let call = 0;
    const server = createServer(async (req, res) => {
        await readBody(req);
        call += 1;
        if (call === 1) {
            sseToolCall(res, "call-1", "canvas_get_state");
            return;
        }
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "boom" } }));
    });
    const baseUrl = await listen(server);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-incremental-"));
    try {
        const store = new NativeHistoryStore(dir);
        await runNativeTurn("先读画布", () => {}, {
            callTool: async () => ({ nodes: [1] }),
            modelConfig: { baseUrl, apiKey: "k", model: "m" },
            historyStore: store,
            costLedgerDir: testCostDir,
            retryDelaysMs: [],
        }, { conversationId: "conv-inc" });
        const saved = store.get("conv-inc");
        assert.ok(saved.some((message) => message.role === "tool"), "the completed tool step should already be persisted");

        // 残尾清理：手工写入一个未完成往返，下轮请求不得带上它。
        store.set("conv-dangle", [
            userMsg("你好"),
            assistantMsg("你好！"),
            userMsg("帮我读画布"),
            { role: "assistant", content: null, tool_calls: [{ id: "call-x", type: "function", function: { name: "canvas_get_state", arguments: "{}" } }] },
        ]);
        const seen: SeenRequest[] = [];
        const textServer = createServer(async (req, res) => {
            const body = JSON.parse(await readBody(req)) as SeenRequest["body"];
            seen.push({ body });
            sseText(res, "好的");
        });
        const textBase = await listen(textServer);
        try {
            await runNativeTurn("继续", () => {}, {
                callTool: async () => ({}),
                modelConfig: { baseUrl: textBase, apiKey: "k", model: "m" },
                historyStore: store,
                costLedgerDir: testCostDir,
            }, { conversationId: "conv-dangle" });
            const sent = seen[0].body.messages;
            assert.ok(!sent.some((message) => message.tool_calls?.some((toolCall) => toolCall.id === "call-x")), "dangling tool call must be dropped before sending");
        } finally {
            textServer.close();
        }
    } finally {
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
