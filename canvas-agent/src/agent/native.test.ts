import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { NativeHistoryStore } from "./native-history.js";
import { interruptNativeTurn, listUpstreamModels, normalizeChatBaseUrl, resolveNativeApproval, runNativeTurn } from "./native.js";

/** 测试专用的成本账本目录，避免测试数据写进真实配置目录。 */
const testCostDir = fs.mkdtempSync(path.join(os.tmpdir(), "native-cost-"));

type SeenMessage = { role: string; content?: unknown; tool_calls?: Array<{ id?: string; function?: { name?: string } }> };
type SeenRequest = { authorization?: string; body: { stream?: boolean; tools?: unknown[]; messages: SeenMessage[] } };

/** 启动一个只回固定文本的假模型服务（SSE 流式）。 */
function startTextModelServer(seen: SeenRequest[], text = "好的") {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            seen.push({ authorization: req.headers.authorization, body: JSON.parse(raw) });
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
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

/** 启动一个假的 OpenAI 兼容服务：首轮返回工具调用，次轮返回最终文本。 */
function startFakeModelServer(seen: SeenRequest[]) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            const body = JSON.parse(raw);
            seen.push({ authorization: req.headers.authorization, body });
            res.writeHead(200, { "content-type": "text/event-stream" });
            const hasToolResult = body.messages.some((message: { role: string }) => message.role === "tool");
            if (!hasToolResult) {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "canvas_get_state", arguments: "{}" } }] } }] })}\n\n`);
                res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
                return;
            }
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "画布已读取" } }] })}\n\n`);
            res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "，任务完成" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
        });
    });
    return new Promise<{ server: Server; baseUrl: string }>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}` });
        });
    });
}

test("runNativeTurn executes tool calls and streams the final reply", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startFakeModelServer(seen);
    try {
        const toolCalls: Array<{ name: unknown; input: unknown }> = [];
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("看看画布上有什么", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async (name, input) => {
                toolCalls.push({ name, input });
                return { nodes: [] };
            },
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
        });

        assert.equal(toolCalls.length, 1);
        assert.equal(toolCalls[0].name, "canvas_get_state");
        assert.equal(seen.length, 2);
        assert.equal(seen[0].authorization, "Bearer test-key");
        assert.equal(seen[0].body.stream, true);
        assert.equal(seen[0].body.tools?.length, 48);
        const toolMessage = seen[1].body.messages.find((message) => message.role === "tool");
        assert.equal(toolMessage?.content, JSON.stringify({ nodes: [] }));

        const agentEvents = events.filter((event) => event.type === "agent_event").map((event) => event.payload);
        const deltas = agentEvents.filter((event) => event.type === "item.updated").map((event) => (event.item as { delta?: string }).delta || "");
        assert.equal(deltas.join(""), "画布已读取，任务完成");
        const completed = agentEvents.find((event) => event.type === "item.completed" && (event.item as { type?: string }).type === "agent_message");
        assert.equal((completed?.item as { text?: string }).text, "画布已读取，任务完成");
        const toolCompleted = agentEvents.find((event) => event.type === "item.completed" && (event.item as { type?: string }).type === "mcp_tool_call");
        assert.equal((toolCompleted?.item as { tool?: string }).tool, "canvas_get_state");
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 0 } });
        assert.equal(events.some((event) => event.type === "agent_error"), false);
    } finally {
        server.close();
    }
});

test("runNativeTurn carries conversation history (including tool round-trips) into the next turn", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startFakeModelServer(seen);
    try {
        const deps = {
            historyStore: new NativeHistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), "native-history-"))),
            callTool: async () => ({ nodes: [] }),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
        };
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        const emit = (type: string, payload: unknown) => events.push({ type, payload: payload as Record<string, unknown> });
        await runNativeTurn("看看画布上有什么", emit, deps, { conversationId: "conv-history" });
        await runNativeTurn("再确认一下", emit, deps, { conversationId: "conv-history" });

        // 第一轮 2 次请求（工具往返），第二轮因历史里已有 tool 结果只发 1 次。
        assert.equal(seen.length, 3);
        const secondTurnMessages = seen[2].body.messages;
        const firstUser = secondTurnMessages.find((message) => message.role === "user");
        assert.equal(firstUser?.content, "看看画布上有什么");
        const historyAssistant = secondTurnMessages.find((message) => message.role === "assistant" && message.tool_calls?.length);
        assert.equal(historyAssistant?.tool_calls?.[0]?.function?.name, "canvas_get_state");
        const historyTool = secondTurnMessages.find((message) => message.role === "tool");
        assert.equal(historyTool?.content, JSON.stringify({ nodes: [] }));
        const historyReply = secondTurnMessages.filter((message) => message.role === "assistant").at(-1);
        assert.equal(historyReply?.content, "画布已读取，任务完成");
        const lastUser = secondTurnMessages.at(-1);
        assert.equal(lastUser?.role, "user");
        assert.equal(lastUser?.content, "再确认一下");
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 0 } });
    } finally {
        server.close();
    }
});

test("runNativeTurn injects the requested skill body into the request", async () => {
    const workspacePath = fs.mkdtempSync(path.join(os.tmpdir(), "native-skill-"));
    const skillDir = path.join(workspacePath, ".agents", "skills", "demo-skill");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# 演示技能\n\n技能特征文本：先列卖点库再出图。\n", "utf8");
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startTextModelServer(seen);
    try {
        await runNativeTurn("帮我做主图", () => undefined, {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
            workspacePath,
        }, { skillName: "demo-skill" });
        const systemMessages = seen[0].body.messages.filter((message) => message.role === "system");
        assert.equal(systemMessages.length, 2);
        assert.match(String(systemMessages[1].content), /技能特征文本：先列卖点库再出图/);
    } finally {
        server.close();
        fs.rmSync(workspacePath, { recursive: true, force: true });
    }
});

test("runNativeTurn injects skill references after the body and skips non-markdown files", async () => {
    const workspacePath = fs.mkdtempSync(path.join(os.tmpdir(), "native-skill-ref-"));
    const skillDir = path.join(workspacePath, ".agents", "skills", "demo-skill");
    fs.mkdirSync(path.join(skillDir, "references"), { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# 演示技能\n\n正文要求：细节见参考文件。\n", "utf8");
    fs.writeFileSync(path.join(skillDir, "references", "guide.md"), "参考特征文本：卖点必须逐条计数。\n", "utf8");
    fs.writeFileSync(path.join(skillDir, "references", "notes.txt"), "不应注入的文本文件内容。\n", "utf8");
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startTextModelServer(seen);
    try {
        await runNativeTurn("帮我做主图", () => undefined, {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
            workspacePath,
        }, { skillName: "demo-skill" });
        const systemMessages = seen[0].body.messages.filter((message) => message.role === "system");
        assert.equal(systemMessages.length, 2);
        const injected = String(systemMessages[1].content);
        assert.match(injected, /--- references\/guide\.md ---/);
        assert.match(injected, /参考特征文本：卖点必须逐条计数/);
        assert.doesNotMatch(injected, /不应注入的文本文件内容/);
    } finally {
        server.close();
        fs.rmSync(workspacePath, { recursive: true, force: true });
    }
});

test("runNativeTurn converts image attachments to image_url parts and ignores other files", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startTextModelServer(seen);
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        const imageDataUrl = "data:image/png;base64,iVBORw0KGgo=";
        await runNativeTurn("看图说话", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
        }, {
            attachments: [
                { name: "产品图.png", type: "image/png", dataUrl: imageDataUrl },
                { name: "说明.pdf", type: "application/pdf", dataUrl: "data:application/pdf;base64,AAAA" },
            ],
        });
        const user = seen[0].body.messages.find((message) => message.role === "user");
        const parts = user?.content as Array<Record<string, unknown>>;
        assert.ok(Array.isArray(parts));
        assert.deepEqual(parts[0], { type: "text", text: "看图说话" });
        assert.deepEqual(parts[1], { type: "image_url", image_url: { url: imageDataUrl } });
        assert.equal(parts.length, 2);
        const log = events.find((event) => event.type === "agent_log");
        assert.match(String(log?.payload.text || ""), /说明\.pdf/);
    } finally {
        server.close();
    }
});

test("interruptNativeTurn stops a running turn with the stopped error", async () => {
    const seen: SeenRequest[] = [];
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            seen.push({ authorization: req.headers.authorization, body: JSON.parse(raw) });
            const timer = setTimeout(() => {
                if (res.destroyed) return;
                res.writeHead(200, { "content-type": "text/event-stream" });
                res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "太晚了" } }] })}\n\ndata: [DONE]\n\n`);
            }, 3000);
            timer.unref();
        });
    });
    const baseUrl = await new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
    try {
        assert.equal(interruptNativeTurn("conv-stop"), false);
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        const turn = runNativeTurn("慢任务", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
        }, { conversationId: "conv-stop" });
        for (let i = 0; i < 100 && !seen.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(seen.length, 1);
        assert.equal(interruptNativeTurn("conv-stop"), true);
        await turn;
        const error = events.find((event) => event.type === "agent_error");
        assert.equal(error?.payload.message, "已被用户停止");
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 1 } });
        assert.equal(interruptNativeTurn("conv-stop"), false);
    } finally {
        server.close();
    }
});

test("runNativeTurn aborts with a readable error when the model service never responds", async () => {
    const server = createServer((req) => {
        req.resume();
        // 故意不写任何响应，模拟上游卡死不回话。
    });
    const baseUrl = await new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        const startedAt = Date.now();
        await runNativeTurn("你好", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir, idleTimeoutMs: 100,
        });
        assert.ok(Date.now() - startedAt < 5000, "空闲超时应迅速中断，而不是无限等待");
        const error = events.find((event) => event.type === "agent_error");
        assert.match(String(error?.payload.message || ""), /没有任何响应/);
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 1 } });
    } finally {
        server.close();
    }
});

test("runNativeTurn reports model errors via agent_error", async () => {
    const server = createServer((_req, res) => {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "boom" } }));
    });
    const baseUrl = await new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("你好", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
        });
        const error = events.find((event) => event.type === "agent_error");
        assert.match(String(error?.payload.message || ""), /HTTP 500/);
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 1 } });
    } finally {
        server.close();
    }
});

test("normalizeChatBaseUrl appends /v1 like the web client", () => {
    assert.equal(normalizeChatBaseUrl("https://ai.xhcyai.org"), "https://ai.xhcyai.org/v1");
    assert.equal(normalizeChatBaseUrl("https://ai.xhcyai.org/"), "https://ai.xhcyai.org/v1");
    assert.equal(normalizeChatBaseUrl("https://ai.xhcyai.org/v1"), "https://ai.xhcyai.org/v1");
    assert.equal(normalizeChatBaseUrl("https://ai.xhcyai.org/v1/"), "https://ai.xhcyai.org/v1");
});

test("runNativeTurn reports a readable error when the endpoint returns HTML", async () => {
    const seenPaths: string[] = [];
    const server: Server = createServer((req, res) => {
        seenPaths.push(String(req.url || ""));
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html><body>gateway home</body></html>");
    });
    const baseUrl = await new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("你好", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
        });
        assert.deepEqual(seenPaths, ["/v1/chat/completions"]);
        const error = events.find((event) => event.type === "agent_error");
        assert.match(String(error?.payload.message || ""), /不是 JSON/);
        assert.match(String(error?.payload.message || ""), /\/v1\/chat\/completions/);
    } finally {
        server.close();
    }
});

/** 启动一个前 failCount 次返回指定 HTTP 错误、之后正常流式回复的假模型服务。 */
function startFlakyModelServer(seen: SeenRequest[], failCount: number, failStatus: number, failBody: string) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            seen.push({ authorization: req.headers.authorization, body: JSON.parse(raw) });
            if (seen.length <= failCount) {
                res.writeHead(failStatus, { "content-type": "application/json" });
                res.end(failBody);
                return;
            }
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "恢复了" } }] })}\n\n`);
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

test("runNativeTurn retries a transient 503 before any output and then succeeds", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startFlakyModelServer(seen, 1, 503, JSON.stringify({ error: { message: "server busy" } }));
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("你好", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
            retryDelaysMs: [10, 20],
        });
        assert.equal(seen.length, 2);
        assert.equal(events.some((event) => event.type === "agent_error"), false);
        assert.equal(events.some((event) => event.type === "agent_log" && String(event.payload.text || "").includes("重试")), true);
    } finally {
        server.close();
    }
});

test("runNativeTurn does not retry a quota-exhausted 429", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startFlakyModelServer(seen, 99, 429, JSON.stringify({ error: { code: "insufficient_quota", message: "余额不足" } }));
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("你好", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
            retryDelaysMs: [10, 20],
        });
        assert.equal(seen.length, 1);
        const error = events.find((event) => event.type === "agent_error");
        assert.match(String(error?.payload.message || ""), /HTTP 429/);
    } finally {
        server.close();
    }
});

test("runNativeTurn never retries after partial output was already streamed", async () => {
    const seen: SeenRequest[] = [];
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            seen.push({ authorization: req.headers.authorization, body: JSON.parse(raw) });
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "先说一半" } }] })}\n\n`, () => {
                res.socket?.destroy();
            });
        });
    });
    const baseUrl = await new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("你好", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
            retryDelaysMs: [10, 20],
        });
        assert.equal(seen.length, 1);
        assert.equal(events.some((event) => event.type === "agent_error"), true);
    } finally {
        server.close();
    }
});

/** 启动一个先要求生成图片、拿到工具结果后回最终文本的假模型服务。 */
function startGenerationModelServer(seen: SeenRequest[]) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            const body = JSON.parse(raw);
            seen.push({ authorization: req.headers.authorization, body });
            res.writeHead(200, { "content-type": "text/event-stream" });
            const hasToolResult = body.messages[body.messages.length - 1]?.role === "tool";
            if (!hasToolResult) {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-g1", type: "function", function: { name: "canvas_generate_image", arguments: JSON.stringify({ prompt: "一只猫" }) } }] } }] })}\n\n`);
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

test("runNativeTurn skips a generation tool call when the user declines the cost approval", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startGenerationModelServer(seen);
    try {
        const toolCalls: string[] = [];
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("生成一张猫图", (type, payload) => {
            events.push({ type, payload: payload as Record<string, unknown> });
            if (type === "codex_approval") {
                const requestId = String((payload as { requestId?: string }).requestId || "");
                setTimeout(() => resolveNativeApproval(requestId, "decline"), 0);
            }
        }, {
            callTool: async (name) => { toolCalls.push(String(name)); return { ok: true }; },
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
            historyStore: new NativeHistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), "native-history-"))),
        }, { conversationId: "conv-approval-decline" });
        assert.deepEqual(toolCalls, []);
        assert.equal(events.some((event) => event.type === "codex_approval"), true);
        const secondRequest = seen[1];
        const toolMessage = secondRequest.body.messages.find((message) => message.role === "tool");
        assert.match(String(toolMessage?.content || ""), /未确认本次生成/);
    } finally {
        server.close();
    }
});

test("runNativeTurn runs the generation after approval, and acceptForSession covers later turns", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startGenerationModelServer(seen);
    try {
        const toolCalls: string[] = [];
        let approvals = 0;
        const emit = (type: string, payload: unknown) => {
            if (type === "codex_approval") {
                approvals += 1;
                const requestId = String((payload as { requestId?: string }).requestId || "");
                setTimeout(() => resolveNativeApproval(requestId, "acceptForSession"), 0);
            }
        };
        const deps = {
            callTool: async (name: unknown) => { toolCalls.push(String(name)); return { ok: true }; },
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
            historyStore: new NativeHistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), "native-history-"))),
        };
        await runNativeTurn("生成一张猫图", emit, deps, { conversationId: "conv-approval-accept" });
        await runNativeTurn("再生成一张", emit, deps, { conversationId: "conv-approval-accept" });
        assert.deepEqual(toolCalls, ["canvas_generate_image", "canvas_generate_image"]);
        assert.equal(approvals, 1);
    } finally {
        server.close();
    }
});

test("runNativeTurn rejects an apiKey containing non-ASCII characters before any request", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startTextModelServer(seen);
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("你好", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "粘贴你的KEY", model: "test-model" }, costLedgerDir: testCostDir,
        });
        assert.equal(seen.length, 0);
        const error = events.find((event) => event.type === "agent_error");
        assert.ok(error, "应发出 agent_error");
        assert.match(String(error.payload.message || ""), /API Key 格式不对/);
    } finally {
        server.close();
    }
});

test("runNativeTurn trims surrounding whitespace from the apiKey", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startTextModelServer(seen);
    try {
        await runNativeTurn("你好", () => {}, {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "  test-key\n", model: "test-model" }, costLedgerDir: testCostDir,
        });
        assert.equal(seen.length, 1);
        assert.equal(seen[0].authorization, "Bearer test-key");
    } finally {
        server.close();
    }
});

/** 子任务测试的路由应答：文本 / 工具调用 / HTTP 错误 / 挂起（3 秒后才回，模拟慢任务）四种。 */
type RoutedReply = { text: string } | { tool: string; args: unknown } | { status: number } | "hang";

/** 启动一个按请求内容路由应答的假模型服务：route 看请求体决定回文本、工具调用、错误还是挂起。 */
function startRoutedModelServer(seen: SeenRequest[], route: (body: SeenRequest["body"]) => RoutedReply) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            const body = JSON.parse(raw) as SeenRequest["body"];
            seen.push({ authorization: req.headers.authorization, body });
            const reply = route(body);
            if (reply === "hang") {
                const timer = setTimeout(() => {
                    if (res.destroyed) return;
                    res.writeHead(200, { "content-type": "text/event-stream" });
                    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "太晚了" } }] })}\n\ndata: [DONE]\n\n`);
                }, 3000);
                timer.unref();
                return;
            }
            if ("status" in reply) {
                res.writeHead(reply.status, { "content-type": "application/json" });
                res.end(JSON.stringify({ error: { message: "boom" } }));
                return;
            }
            res.writeHead(200, { "content-type": "text/event-stream" });
            if ("tool" in reply) {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call-${seen.length}`, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }] } }] })}\n\n`);
                res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
                return;
            }
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.text } }] })}\n\n`);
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

/** 请求里第一条 user 消息的文本（子回合的用户消息就是 guide+task，靠它区分父/子请求）。 */
function firstUserText(body: SeenRequest["body"]) {
    const user = body.messages.find((message) => message.role === "user");
    return typeof user?.content === "string" ? user.content : "";
}

/** 请求里全部 tool 结果消息。 */
function toolResultsOf(body: SeenRequest["body"]) {
    return body.messages.filter((message) => message.role === "tool");
}

/** 请求下发的工具名清单。 */
function toolNamesOf(body: SeenRequest["body"]) {
    return (body.tools || []).map((tool) => (tool as { function: { name: string } }).function.name);
}

test("run_subagents dispatches parallel child turns, trims their toolset and merges the results", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startRoutedModelServer(seen, (body) => {
        const firstUser = firstUserText(body);
        if (firstUser.startsWith("请分发")) {
            if (!toolResultsOf(body).length) return { tool: "run_subagents", args: { guide: "共同背景：只读调研", tasks: [{ name: "甲", task: "调研甲：查画布状态" }, { name: "乙", task: "调研乙：直接回答" }] } };
            return { text: "汇总完成" };
        }
        if (firstUser.includes("调研甲")) {
            if (!toolResultsOf(body).length) return { tool: "canvas_get_state", args: {} };
            return { text: "甲结论：画布为空" };
        }
        if (firstUser.includes("调研乙")) return { text: "乙结论：无需查画布" };
        return { text: "兜底回复" };
    });
    const subCostDir = fs.mkdtempSync(path.join(os.tmpdir(), "native-sub-cost-"));
    try {
        const toolCalls: Array<{ name: unknown; input: unknown }> = [];
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("请分发两路调研", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async (name, input) => {
                toolCalls.push({ name, input });
                return { nodes: [] };
            },
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: subCostDir,
            historyStore: new NativeHistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), "native-history-"))),
        }, { conversationId: "conv-subagents" });

        // 父回合第二请求里应有汇总结果：两条 done、回复与工具数如实。
        const parentSecond = seen.find((request) => firstUserText(request.body).startsWith("请分发") && toolResultsOf(request.body).length);
        const summary = JSON.parse(String(toolResultsOf(parentSecond!.body)[0].content)) as { results: Array<{ name: string; status: string; reply: string; toolCalls: number }> };
        assert.deepEqual(summary.results, [
            { name: "甲", status: "done", reply: "甲结论：画布为空", toolCalls: 1 },
            { name: "乙", status: "done", reply: "乙结论：无需查画布", toolCalls: 0 },
        ]);
        // 子回合的用户消息是 guide + task；工具集已裁剪（无分发/提问/生成域），且保留画布读写工具。
        const childRequests = seen.filter((request) => firstUserText(request.body).includes("调研甲") || firstUserText(request.body).includes("调研乙"));
        assert.equal(childRequests.length, 3);
        assert.equal(firstUserText(childRequests[0].body), "共同背景：只读调研\n\n调研甲：查画布状态");
        for (const request of childRequests) {
            const names = toolNamesOf(request.body);
            assert.equal(names.length, 36); // 48 全集裁掉分发/提问/生成域；含剧本三工具 canvas_create_script/script_action/episode_check
            assert.ok(!names.includes("run_subagents"));
            assert.ok(!names.includes("ask_user"));
            assert.ok(!names.includes("canvas_generate_image"));
            assert.ok(!names.includes("workbench_image_generate"));
            assert.ok(!names.includes("generation_get_status"));
            assert.ok(names.includes("canvas_get_state"));
        }
        // 子回合的画布工具照常走 callTool；开始/结束日志齐全；父回合正常收尾。
        assert.deepEqual(toolCalls.map((call) => call.name), ["canvas_get_state"]);
        const logs = events.filter((event) => event.type === "agent_log").map((event) => String(event.payload.text || ""));
        assert.ok(logs.some((text) => text.includes("子任务「甲」开始执行")));
        assert.ok(logs.some((text) => text.includes("子任务「甲」结束：done")));
        assert.ok(logs.some((text) => text.includes("子任务「乙」结束：done")));
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 0 } });
        // 记账：子回合的 call 行记到父会话与父 txnId 名下，turn 汇总行只有父回合一条。
        const ledger = fs.readFileSync(path.join(subCostDir, "cost-ledger.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { type: string; conversationId: string | null; txnId?: string });
        const own = ledger.filter((entry) => entry.conversationId === "conv-subagents");
        assert.equal(own.filter((entry) => entry.type === "call").length, 5);
        assert.equal(own.filter((entry) => entry.type === "turn").length, 1);
        assert.equal(new Set(own.map((entry) => entry.txnId)).size, 1);
    } finally {
        server.close();
    }
});

test("run_subagents child turns cannot nest dispatch, ask the user, or call generation tools", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startRoutedModelServer(seen, (body) => {
        const firstUser = firstUserText(body);
        if (firstUser.startsWith("请分发")) {
            if (!toolResultsOf(body).length) return { tool: "run_subagents", args: { tasks: [{ name: "乙", task: "越界乙：逐个试探边界" }] } };
            return { text: "父回合收尾" };
        }
        if (firstUser.includes("越界乙")) {
            const results = toolResultsOf(body).length;
            if (results === 0) return { tool: "run_subagents", args: { tasks: [{ task: "嵌套任务" }] } };
            if (results === 1) return { tool: "ask_user", args: { prompt: "选哪个？", options: [{ label: "甲" }, { label: "乙" }] } };
            if (results === 2) return { tool: "canvas_generate_image", args: { prompt: "一只猫" } };
            return { text: "乙结论：边界都拦住了" };
        }
        return { text: "兜底回复" };
    });
    try {
        const toolCalls: string[] = [];
        await runNativeTurn("请分发越界测试", () => undefined, {
            callTool: async (name) => { toolCalls.push(String(name)); return { ok: true }; },
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
        });
        // 三次越界调用都在执行层被拦下，没有一次真正到达工具桥。
        assert.deepEqual(toolCalls, []);
        const childContinuations = seen.filter((request) => firstUserText(request.body).includes("越界乙") && toolResultsOf(request.body).length);
        const notes = childContinuations.flatMap((request) => toolResultsOf(request.body).map((message) => String(message.content)));
        assert.ok(notes.some((note) => note.includes("不能再分发子任务")));
        assert.ok(notes.some((note) => note.includes("不能向用户提问")));
        assert.ok(notes.some((note) => note.includes("不能调用生成类工具")));
        const parentSecond = seen.find((request) => firstUserText(request.body).startsWith("请分发") && toolResultsOf(request.body).length);
        const summary = JSON.parse(String(toolResultsOf(parentSecond!.body)[0].content)) as { results: Array<{ status: string; reply: string; toolCalls: number }> };
        assert.deepEqual(summary.results, [{ name: "乙", status: "done", reply: "乙结论：边界都拦住了", toolCalls: 3 }]);
    } finally {
        server.close();
    }
});

test("run_subagents truncates each child reply to 800 characters", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startRoutedModelServer(seen, (body) => {
        const firstUser = firstUserText(body);
        if (firstUser.startsWith("请分发")) {
            if (!toolResultsOf(body).length) return { tool: "run_subagents", args: { tasks: [{ name: "长", task: "长任务：写长文" }] } };
            return { text: "收尾" };
        }
        if (firstUser.includes("长任务")) return { text: "长".repeat(1000) };
        return { text: "兜底回复" };
    });
    try {
        await runNativeTurn("请分发长回复", () => undefined, {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
        });
        const parentSecond = seen.find((request) => firstUserText(request.body).startsWith("请分发") && toolResultsOf(request.body).length);
        const summary = JSON.parse(String(toolResultsOf(parentSecond!.body)[0].content)) as { results: Array<{ status: string; reply: string }> };
        assert.equal(summary.results[0].status, "done");
        assert.equal(summary.results[0].reply.length, 800);
    } finally {
        server.close();
    }
});

test("run_subagents isolates a failing child: the rest still complete and the parent turn succeeds", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startRoutedModelServer(seen, (body) => {
        const firstUser = firstUserText(body);
        if (firstUser.startsWith("请分发")) {
            if (!toolResultsOf(body).length) return { tool: "run_subagents", args: { tasks: [{ name: "好", task: "好任务：顺利完成" }, { name: "坏", task: "坏任务：必然失败" }] } };
            return { text: "收尾" };
        }
        if (firstUser.includes("好任务")) return { text: "好结论" };
        if (firstUser.includes("坏任务")) return { status: 500 };
        return { text: "兜底回复" };
    });
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("请分发容错测试", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
        });
        const parentSecond = seen.find((request) => firstUserText(request.body).startsWith("请分发") && toolResultsOf(request.body).length);
        const summary = JSON.parse(String(toolResultsOf(parentSecond!.body)[0].content)) as { results: Array<{ name: string; status: string; reply: string }> };
        assert.deepEqual(summary.results[0], { name: "好", status: "done", reply: "好结论", toolCalls: 0 });
        assert.equal(summary.results[1].name, "坏");
        assert.equal(summary.results[1].status, "error");
        assert.match(summary.results[1].reply, /HTTP 500/);
        assert.equal(events.some((event) => event.type === "agent_error"), false);
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 0 } });
    } finally {
        server.close();
    }
});

test("interrupting the parent turn cascades into running child turns (aborted)", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startRoutedModelServer(seen, (body) => {
        const firstUser = firstUserText(body);
        if (firstUser.startsWith("请分发")) {
            if (!toolResultsOf(body).length) return { tool: "run_subagents", args: { tasks: [{ name: "挂甲", task: "慢任务甲：等很久" }, { name: "挂乙", task: "慢任务乙：等很久" }] } };
            return { text: "收尾" };
        }
        if (firstUser.includes("慢任务")) return "hang";
        return { text: "兜底回复" };
    });
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        const turn = runNativeTurn("请分发慢任务", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" }, costLedgerDir: testCostDir,
            historyStore: new NativeHistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), "native-history-"))),
        }, { conversationId: "conv-subagent-stop" });
        // 等父请求 + 两条子请求都发出去，再中断父回合。
        for (let i = 0; i < 200 && seen.length < 3; i++) await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(seen.length, 3);
        assert.equal(interruptNativeTurn("conv-subagent-stop"), true);
        await turn;
        const logs = events.filter((event) => event.type === "agent_log").map((event) => String(event.payload.text || ""));
        assert.ok(logs.some((text) => text.includes("子任务「挂甲」结束：aborted")));
        assert.ok(logs.some((text) => text.includes("子任务「挂乙」结束：aborted")));
        const error = events.find((event) => event.type === "agent_error");
        assert.equal(error?.payload.message, "已被用户停止");
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 1 } });
    } finally {
        server.close();
    }
});

test("listUpstreamModels returns sorted model ids and reports upstream errors readably", async () => {
    const server: Server = createServer((req, res) => {
        if (req.headers.authorization === "Bearer good-key") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ data: [{ id: "b-model" }, { id: "a-model" }, {}] }));
            return;
        }
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Invalid token" } }));
    });
    const baseUrl = await new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
    try {
        assert.deepEqual(await listUpstreamModels(baseUrl, "good-key"), ["a-model", "b-model"]);
        await assert.rejects(() => listUpstreamModels(baseUrl, "bad-key"), /HTTP 401（Invalid token）/);
    } finally {
        server.close();
    }
});
