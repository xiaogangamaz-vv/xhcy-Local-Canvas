import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { NativeHistoryStore, type NativeMessage } from "./native-history.js";
import { interruptNativeTurn, runNativeTurn } from "./native.js";

/** 测试专用的成本账本目录，避免测试数据写进真实配置目录。 */
const testCostDir = fs.mkdtempSync(path.join(os.tmpdir(), "native-durability-cost-"));

function tmpDir(prefix: string) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listen(server: Server) {
    return new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
}

/** 启动一个收到请求后永不响应的假模型服务（模拟上游挂起），并记录收到的请求数。 */
function startHangingModelServer(seen: { count: number }) {
    const server: Server = createServer((req, res) => {
        req.resume();
        req.on("end", () => {
            seen.count += 1;
            // 故意不写响应：回合会一直挂在首个上游请求上，直到被中断或空闲超时。
            res.on("error", () => undefined);
        });
    });
    return listen(server).then((baseUrl) => ({ server, baseUrl }));
}

/** 启动一个只回固定文本的假模型服务（SSE 流式）。 */
function startTextModelServer() {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "好的" } }] })}\n\n`);
            res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
        });
    });
    return listen(server).then((baseUrl) => ({ server, baseUrl }));
}

async function waitFor(condition: () => boolean, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
        if (Date.now() > deadline) throw new Error("等待条件超时");
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

test("write-ahead: the user message is persisted before the first upstream request settles", async () => {
    const dir = tmpDir("native-write-ahead-");
    const seen = { count: 0 };
    const { server, baseUrl } = await startHangingModelServer(seen);
    try {
        const store = new NativeHistoryStore(dir);
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        const emit = (type: string, payload: unknown) => events.push({ type, payload: payload as Record<string, unknown> });
        const turn = runNativeTurn("先落盘再请求", emit, {
            historyStore: store,
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
            costLedgerDir: testCostDir,
            retryDelaysMs: [],
            idleTimeoutMs: 60_000,
        }, { conversationId: "conv-write-ahead" });

        // 上游已收到请求但还没任何响应时，本轮 user 消息必须已经在历史里（意图先行）。
        await waitFor(() => seen.count === 1);
        assert.deepEqual(store.get("conv-write-ahead"), [{ role: "user", content: "先落盘再请求" }]);

        // 中断收尾：失败占位接在已落盘的 user 消息之后，user 消息不重复。
        assert.equal(interruptNativeTurn("conv-write-ahead"), true);
        await turn;
        const entry = store.getEntry("conv-write-ahead");
        assert.equal(entry?.messages.length, 2);
        assert.deepEqual(entry?.messages[0], { role: "user", content: "先落盘再请求" });
        assert.equal(entry?.messages[1].role === "assistant" && entry.messages[1].failed, true);
        assert.match(entry?.messages[1].role === "assistant" && typeof entry.messages[1].content === "string" ? entry.messages[1].content : "", /已被用户停止/);
    } finally {
        (server as { closeAllConnections?: () => void }).closeAllConnections?.();
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("write-ahead: a successful turn still stores the user message exactly once", async () => {
    const dir = tmpDir("native-write-ahead-");
    const { server, baseUrl } = await startTextModelServer();
    try {
        const store = new NativeHistoryStore(dir);
        const deps = {
            historyStore: store,
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
            costLedgerDir: testCostDir,
            retryDelaysMs: [] as number[],
        };
        await runNativeTurn("第一问", () => undefined, deps, { conversationId: "conv-once" });
        await runNativeTurn("第二问", () => undefined, deps, { conversationId: "conv-once" });
        const messages = store.get("conv-once");
        assert.deepEqual(messages, [
            { role: "user", content: "第一问" },
            { role: "assistant", content: "好的" },
            { role: "user", content: "第二问" },
            { role: "assistant", content: "好的" },
        ]);
        assert.equal(messages.filter((message) => message.role === "user" && message.content === "第一问").length, 1);
    } finally {
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("load sweep completes a bare-user tail with an interrupted placeholder, idempotently", () => {
    const dir = tmpDir("native-sweep-");
    try {
        const filePath = path.join(dir, "native-conversations.json");
        const bare: NativeMessage[] = [{ role: "user", content: "第一问" }, { role: "assistant", content: "第一答" }, { role: "user", content: "未收尾的问题" }];
        const done: NativeMessage[] = [{ role: "user", content: "你好" }, { role: "assistant", content: "您好" }];
        fs.writeFileSync(filePath, JSON.stringify({ version: 2, conversations: { "conv-bare": { updatedAt: 2, messages: bare }, "conv-done": { updatedAt: 1, messages: done } } }), "utf8");

        const store = new NativeHistoryStore(dir);
        const swept = store.get("conv-bare");
        assert.equal(swept.length, 4);
        assert.equal(swept[3].role === "assistant" && swept[3].failed, true);
        assert.match(swept[3].role === "assistant" && typeof swept[3].content === "string" ? swept[3].content : "", /被中断/);
        assert.deepEqual(store.get("conv-done"), done);

        // sweep 的结果要落盘：直接读文件确认尾部已是占位。
        const saved = JSON.parse(fs.readFileSync(filePath, "utf8")) as { conversations: Record<string, { messages: NativeMessage[] }> };
        assert.equal(saved.conversations["conv-bare"].messages.length, 4);
        assert.equal(saved.conversations["conv-bare"].messages[3].role, "assistant");

        // 幂等：再次构造不重复补占位。
        const again = new NativeHistoryStore(dir);
        assert.equal(again.get("conv-bare").length, 4);
        assert.equal(again.get("conv-bare").filter((message) => message.role === "assistant" && message.failed).length, 1);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("load restores from .bak when the main file is corrupt and flags it; both corrupt degrades with a flag", () => {
    // 主文件损坏、.bak 完好：从备份恢复，标记 restoredFromBackup，且首次落盘不拿损坏主文件覆盖好备份。
    const dirA = tmpDir("native-bak-");
    try {
        const filePath = path.join(dirA, "native-conversations.json");
        const backup = JSON.stringify({ version: 2, conversations: { "conv-x": { updatedAt: 1, messages: [{ role: "user", content: "备份里的问题" }, { role: "assistant", content: "备份里的回答" }] } } });
        fs.writeFileSync(filePath, "not-json{{{", "utf8");
        fs.writeFileSync(`${filePath}.bak`, backup, "utf8");

        const store = new NativeHistoryStore(dirA);
        assert.equal(store.persistent, true);
        assert.equal(store.restoredFromBackup, true);
        assert.equal(store.degraded, false);
        assert.deepEqual(store.get("conv-x"), [{ role: "user", content: "备份里的问题" }, { role: "assistant", content: "备份里的回答" }]);

        store.set("conv-y", [{ role: "user", content: "新问题" }, { role: "assistant", content: "新回答" }]);
        assert.equal(fs.readFileSync(`${filePath}.bak`, "utf8"), backup);
        const saved = JSON.parse(fs.readFileSync(filePath, "utf8")) as { conversations: Record<string, unknown> };
        assert.ok(saved.conversations["conv-x"]);
        assert.ok(saved.conversations["conv-y"]);
    } finally {
        fs.rmSync(dirA, { recursive: true, force: true });
    }

    // 主备皆坏：降级纯内存并置 degraded 标记，原文件不被覆盖。
    const dirB = tmpDir("native-bak-");
    try {
        const filePath = path.join(dirB, "native-conversations.json");
        fs.writeFileSync(filePath, "not-json{{{", "utf8");
        fs.writeFileSync(`${filePath}.bak`, "also-broken{{{", "utf8");
        const store = new NativeHistoryStore(dirB);
        assert.equal(store.persistent, false);
        assert.equal(store.degraded, true);
        assert.equal(store.restoredFromBackup, false);
        store.set("conv-1", [{ role: "user", content: "只在内存里" }]);
        assert.equal(fs.readFileSync(filePath, "utf8"), "not-json{{{");
    } finally {
        fs.rmSync(dirB, { recursive: true, force: true });
    }

    // 主文件完好：两个标记都为 false。
    const dirC = tmpDir("native-bak-");
    try {
        const store = new NativeHistoryStore(dirC);
        assert.equal(store.persistent, true);
        assert.equal(store.degraded, false);
        assert.equal(store.restoredFromBackup, false);
    } finally {
        fs.rmSync(dirC, { recursive: true, force: true });
    }
});
