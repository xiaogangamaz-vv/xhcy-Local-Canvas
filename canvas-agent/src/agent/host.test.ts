import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createTurnHandle, getProvider, listProviders, registerProvider, type AgentProvider } from "./host.js";
import { NativeHistoryStore } from "./native-history.js";
import type { NativeDeps } from "./native.js";
import { bindNativeProviderDeps, createCodexProvider, createNativeProvider, listProviderDescriptors, nativeProvider } from "./providers.js";

type CapturedEvent = { type: string; payload: Record<string, unknown> };

function captureEvents() {
    const events: CapturedEvent[] = [];
    return { events, emit: (type: string, payload: unknown) => events.push({ type, payload: payload as Record<string, unknown> }) };
}

function listen(server: Server) {
    return new Promise<{ server: Server; baseUrl: string }>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}` });
        });
    });
}

function closeServer(server: Server) {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
}

/** 假模型服务：流式返回两段思考增量、一段正文，最后一块带完整 usage（含 cache/reasoning 明细）。 */
function startReasoningUsageServer() {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            res.writeHead(200, { "content-type": "text/event-stream" });
            // AG-1：原生 provider 默认开启意图分类通道，分类请求先到——回一份不带 usage 的分类结果，
            // 本服务的 usage 断言只归主请求（分类是系统开销，不混进回合用量口径验证）。
            const firstMessage = (() => { try { return String((JSON.parse(raw) as { messages?: Array<{ content?: unknown }> }).messages?.[0]?.content ?? ""); } catch { return ""; } })();
            if (firstMessage.includes("意图分类器")) {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"intent":"ask","targets":[],"confidence":0.9}' } }] })}\n\n`);
                res.end("data: [DONE]\n\n");
                return;
            }
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "先想" } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "再想" } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "答案" } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 80 }, completion_tokens_details: { reasoning_tokens: 12 } } })}\n\n`);
            res.end("data: [DONE]\n\n");
        });
    });
    return listen(server);
}

/** 假模型服务：恒定 403（不可重试的鉴权类失败）。 */
function startForbiddenServer() {
    const server: Server = createServer((req, res) => {
        req.resume();
        req.on("end", () => {
            res.writeHead(403, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "forbidden by test" } }));
        });
    });
    return listen(server);
}

/** 假模型服务：收下请求后永不响应，只能靠中断收场。 */
function startHangingServer() {
    const server: Server = createServer((req) => {
        req.resume();
    });
    return listen(server);
}

function testNativeDeps(baseUrl: string): NativeDeps {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-test-"));
    return {
        callTool: async () => ({}),
        modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
        historyStore: new NativeHistoryStore(dir),
        costLedgerDir: dir,
        retryDelaysMs: [],
        idleTimeoutMs: 30_000,
    };
}

test("registry holds native, codex, claude and qwen in order, and descriptors keep the diagnostics shape", async () => {
    assert.deepEqual(listProviders().map((provider) => provider.id), ["native", "codex", "claude", "qwen", "opencode", "hermes", "antigravity", "codebuddy", "deepseek", "pi"]);
    assert.equal(getProvider("native")?.label, "内置 Agent");
    assert.equal(getProvider("missing"), undefined);

    const descriptors = listProviderDescriptors();
    assert.deepEqual(descriptors.map((descriptor) => descriptor.id), ["native", "codex", "claude", "qwen", "opencode", "hermes", "antigravity", "codebuddy", "deepseek", "pi"]);
    // 与 /agent/diagnostics 相同的投影方式：{id,label,status,capabilities}，形状不许变。
    const projected = await Promise.all(descriptors.map(async (descriptor) => ({ id: descriptor.id, label: descriptor.label, status: await descriptor.probe(), capabilities: descriptor.capabilities() })));
    assert.equal(projected[0].status.available, true);
    assert.deepEqual(projected[0].capabilities, { stateful: true, tools: "mcp", attachments: true, contextWindow: null, context: { projectMemory: true, screenshot: true, attachmentPreland: true } });
    assert.equal(typeof projected[1].status.available, "boolean");
    assert.equal(typeof descriptors[0].send, "function");
    assert.equal(typeof descriptors[0].stop, "function");
});

test("registerProvider adds a provider retrievable by id", () => {
    const stub: AgentProvider = {
        id: "stub",
        label: "Stub",
        probe: async () => ({ available: true, version: null, loggedIn: null }),
        capabilities: () => ({ stateful: false, tools: "none", attachments: false, contextWindow: null }),
        listModels: async () => [],
        send: async () => ({ error: "", aborted: false }),
        stop: async () => {},
    };
    registerProvider(stub);
    assert.equal(getProvider("stub"), stub);
});

test("native provider singleton rejects a turn without modelConfig", async () => {
    const { events, emit } = captureEvents();
    const result = await nativeProvider.send({ conversationId: "host-noconfig", userText: "你好" }, emit, createTurnHandle());
    assert.match(result.error, /模型配置/);
    assert.equal(result.aborted, false);
    // 错误码契约：缺 modelConfig 是入参问题 → TurnResult 与 agent_error 事件同带 VALIDATION 码。
    assert.equal(result.code, "VALIDATION");
    assert.ok(events.some((event) => event.type === "agent_error" && event.payload.code === "VALIDATION" && event.payload.message === result.error));
    assert.ok(events.some((event) => event.type === "agent_done" && event.payload.code === 1));
});

test("native provider send succeeds and returns a normalized TurnResult with usage", async () => {
    const { server, baseUrl } = await startReasoningUsageServer();
    try {
        const provider = createNativeProvider(testNativeDeps(baseUrl));
        const { events, emit } = captureEvents();
        const result = await provider.send({ conversationId: "host-success", userText: "想一想" }, emit, createTurnHandle());
        assert.equal(result.error, "");
        assert.equal(result.aborted, false);
        // 错误码契约：成功回合不带 code 字段。
        assert.equal(result.code, undefined);
        assert.equal(result.resumeToken, "host-success");
        assert.deepEqual(result.usage, { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 80, reasoning_output_tokens: 12 });
        assert.ok(events.some((event) => event.type === "agent_done" && event.payload.code === 0));
    } finally {
        await closeServer(server);
    }
});

test("native reasoning deltas are forwarded as reasoning item events and completed with a summary", async () => {
    const { server, baseUrl } = await startReasoningUsageServer();
    try {
        const provider = createNativeProvider(testNativeDeps(baseUrl));
        const { events, emit } = captureEvents();
        await provider.send({ conversationId: "host-reasoning", userText: "想一想" }, emit, createTurnHandle());
        const agentEvents = events.filter((event) => event.type === "agent_event").map((event) => event.payload);
        const reasoningUpdates = agentEvents.filter((payload) => payload.type === "item.updated" && (payload.item as Record<string, unknown>)?.type === "reasoning");
        assert.equal(reasoningUpdates.map((payload) => String((payload.item as Record<string, unknown>).delta || "")).join(""), "先想再想");
        const reasoningCompleted = agentEvents.find((payload) => payload.type === "item.completed" && (payload.item as Record<string, unknown>)?.type === "reasoning");
        assert.equal((reasoningCompleted?.item as Record<string, unknown>)?.summary, "先想再想");
    } finally {
        await closeServer(server);
    }
});

test("native usage.updated is emitted once at turn end with cost totals in codex field names", async () => {
    const { server, baseUrl } = await startReasoningUsageServer();
    try {
        const provider = createNativeProvider(testNativeDeps(baseUrl));
        const { events, emit } = captureEvents();
        await provider.send({ conversationId: "host-usage", userText: "想一想" }, emit, createTurnHandle());
        const usageEvents = events.filter((event) => event.type === "agent_event" && event.payload.type === "usage.updated");
        assert.equal(usageEvents.length, 1);
        assert.equal(usageEvents[0].payload.agent, "native");
        assert.deepEqual(usageEvents[0].payload.usage, { input_tokens: 120, output_tokens: 30, cached_input_tokens: 80, reasoning_output_tokens: 12 });
    } finally {
        await closeServer(server);
    }
});

test("native provider send surfaces an upstream failure as TurnResult.error", async () => {
    const { server, baseUrl } = await startForbiddenServer();
    try {
        const provider = createNativeProvider(testNativeDeps(baseUrl));
        const { events, emit } = captureEvents();
        const result = await provider.send({ conversationId: "host-failure", userText: "你好" }, emit, createTurnHandle());
        assert.notEqual(result.error, "");
        assert.match(result.error, /403/);
        assert.equal(result.aborted, false);
        assert.ok(events.some((event) => event.type === "agent_done" && event.payload.code === 1));
    } finally {
        await closeServer(server);
    }
});

test("native provider stop aborts an in-flight turn", async () => {
    const { server, baseUrl } = await startHangingServer();
    try {
        const provider = createNativeProvider(testNativeDeps(baseUrl));
        const { emit } = captureEvents();
        const handle = createTurnHandle();
        const sendPromise = provider.send({ conversationId: "host-abort", userText: "你好" }, emit, handle);
        await new Promise((resolve) => setTimeout(resolve, 200));
        await provider.stop(handle);
        assert.equal(handle.stopRequested, true);
        const result = await Promise.race([sendPromise, new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("send did not settle after stop")), 5000))]);
        assert.equal(result.aborted, true);
    } finally {
        await closeServer(server);
    }
});

test("native provider singleton works through bindNativeProviderDeps plus per-turn modelConfig (the HTTP path)", async () => {
    const { server, baseUrl } = await startReasoningUsageServer();
    try {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-test-"));
        bindNativeProviderDeps({
            callTool: async () => ({}),
            setTurnContext: () => {},
            getCanvasSnapshot: () => null,
            workspacePath: dir,
            historyStore: new NativeHistoryStore(dir),
            costLedgerDir: dir,
            retryDelaysMs: [],
            idleTimeoutMs: 30_000,
        });
        const { emit } = captureEvents();
        const provider = getProvider("native");
        assert.ok(provider);
        const result = await provider.send({ conversationId: "host-http-path", userText: "想一想", modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" } }, emit, createTurnHandle());
        assert.equal(result.error, "");
        assert.equal(result.resumeToken, "host-http-path");
    } finally {
        await closeServer(server);
    }
});

test("codex provider send with empty text is a no-op success, and stop on an idle handle is safe", async () => {
    const provider = createCodexProvider();
    const { emit } = captureEvents();
    const result = await provider.send({ conversationId: "", userText: "   " }, emit, createTurnHandle());
    assert.equal(result.error, "");
    assert.equal(result.aborted, false);
    assert.equal(result.resumeToken, undefined);
    const handle = createTurnHandle();
    await provider.stop(handle);
    assert.equal(handle.stopRequested, true);
});
