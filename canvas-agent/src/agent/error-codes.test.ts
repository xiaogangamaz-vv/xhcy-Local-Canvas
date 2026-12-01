import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AcpProviderBase, type AcpCommandResolution, type AcpLaunch } from "./acp.js";
import { claudeProvider } from "./claude.js";
import { AGENT_ERROR_CODES, agentErrorPayload, createTurnHandle, isAgentErrorCode, isMissingExecutableError, type BotEvent, type TurnRequest } from "./host.js";
import { NativeHistoryStore } from "./native-history.js";
import type { NativeDeps } from "./native.js";
import { createNativeProvider } from "./providers.js";
import { qwenProvider } from "./qwen.js";
import type { AgentEmit } from "./types.js";

type CapturedEvent = { type: string; payload: Record<string, unknown> };

function captureEvents() {
    const events: CapturedEvent[] = [];
    const emit: AgentEmit = (type, payload) => events.push({ type, payload: payload as Record<string, unknown> });
    return { events, emit };
}

function errorEvents(events: CapturedEvent[]) {
    return events.filter((event) => event.type === "agent_error").map((event) => event.payload);
}

/** 在 PATH 只剩空目录的环境里跑 fn（CLI 必然找不到 → spawn ENOENT）；结束后还原 PATH 并清目录。 */
async function withEmptyPath<T>(fn: () => Promise<T>): Promise<T> {
    const original = process.env.PATH;
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-empty-path-"));
    process.env.PATH = emptyDir;
    try {
        return await fn();
    } finally {
        if (original === undefined) delete process.env.PATH;
        else process.env.PATH = original;
        fs.rmSync(emptyDir, { recursive: true, force: true });
    }
}

test("错误码枚举定稿：七个码、字面量判定与载荷形状（无码时与历史逐字一致）", () => {
    assert.deepEqual([...AGENT_ERROR_CODES], ["PROVIDER_UNAVAILABLE", "AUTH_REQUIRED", "UPSTREAM_ERROR", "UPSTREAM_TIMEOUT", "ABORTED", "VALIDATION", "INTERNAL"]);
    assert.equal(isAgentErrorCode("PROVIDER_UNAVAILABLE"), true);
    assert.equal(isAgentErrorCode("ABORTED"), true);
    assert.equal(isAgentErrorCode("provider_unavailable"), false);
    assert.equal(isAgentErrorCode("NOPE"), false);
    assert.equal(isAgentErrorCode(undefined), false);
    assert.deepEqual(agentErrorPayload("出错了"), { message: "出错了" });
    assert.deepEqual(agentErrorPayload("出错了", "AUTH_REQUIRED"), { message: "出错了", code: "AUTH_REQUIRED" });
    // BotEvent 的 error 变体（F2 协议化时线上 agent_error 与此同形）。
    const event: BotEvent = { t: "error", message: "出错了", code: "ABORTED" };
    assert.equal(event.t, "error");
});

test("isMissingExecutableError 只认 ENOENT", () => {
    const enoent = new Error("spawn qwen ENOENT") as NodeJS.ErrnoException;
    enoent.code = "ENOENT";
    assert.equal(isMissingExecutableError(enoent), true);
    assert.equal(isMissingExecutableError(new Error("spawn qwen ENOENT")), true);
    assert.equal(isMissingExecutableError(new Error("permission denied")), false);
    assert.equal(isMissingExecutableError("ENOENT"), false);
    assert.equal(isMissingExecutableError(null), false);
});

test("qwen CLI 不存在：PROVIDER_UNAVAILABLE + 探测口径友好文案，事件与结果同码", async () => {
    const originalQwenHome = process.env.XHCY_QWEN_HOME;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-errcodes-qwen-"));
    process.env.XHCY_QWEN_HOME = home;
    try {
        const result = await withEmptyPath(async () => {
            const { events, emit } = captureEvents();
            const turn = await qwenProvider.send({ conversationId: "errcodes-qwen-missing", userText: "你好" }, emit, createTurnHandle());
            return { turn, events };
        });
        assert.equal(result.turn.code, "PROVIDER_UNAVAILABLE");
        assert.equal(result.turn.error, "未找到 qwen CLI（请先安装 Qwen Code，并确保 qwen 在 PATH 中）");
        assert.doesNotMatch(result.turn.error, /ENOENT/);
        assert.deepEqual(errorEvents(result.events), [{ message: result.turn.error, code: "PROVIDER_UNAVAILABLE" }]);
    } finally {
        if (originalQwenHome === undefined) delete process.env.XHCY_QWEN_HOME;
        else process.env.XHCY_QWEN_HOME = originalQwenHome;
        fs.rmSync(home, { recursive: true, force: true });
    }
});

test("claude CLI 不存在：PROVIDER_UNAVAILABLE + 探测口径友好文案，事件与结果同码", async () => {
    const result = await withEmptyPath(async () => {
        const { events, emit } = captureEvents();
        const turn = await claudeProvider.send({ conversationId: "errcodes-claude-missing", userText: "你好" }, emit, createTurnHandle());
        return { turn, events };
    });
    assert.equal(result.turn.code, "PROVIDER_UNAVAILABLE");
    assert.equal(result.turn.error, "未找到 claude CLI（请先安装 Claude Code，并确保 claude 在 PATH 中）");
    assert.doesNotMatch(result.turn.error, /ENOENT/);
    assert.deepEqual(errorEvents(result.events), [{ message: result.turn.error, code: "PROVIDER_UNAVAILABLE" }]);
});

const HANG_QWEN = `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "qwen-hang-1" }) + "\\n");
setInterval(() => {}, 1000);
`;

test("qwen 回合被停止：aborted 且 code=ABORTED", async () => {
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-errcodes-qwen-bin-"));
    const originalQwenHome = process.env.XHCY_QWEN_HOME;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-errcodes-qwen-"));
    process.env.XHCY_QWEN_HOME = home;
    fs.writeFileSync(path.join(binDir, "qwen"), HANG_QWEN, { mode: 0o755 });
    const originalPath = process.env.PATH;
    process.env.PATH = `${binDir}${path.delimiter}${originalPath || ""}`;
    try {
        const { emit } = captureEvents();
        const handle = createTurnHandle();
        const sendPromise = qwenProvider.send({ conversationId: "errcodes-qwen-abort", userText: "你好" }, emit, handle);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await qwenProvider.stop(handle);
        const result = await Promise.race([sendPromise, new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("send did not settle after stop")), 5000))]);
        assert.equal(result.aborted, true);
        assert.equal(result.code, "ABORTED");
        assert.equal(result.error, "");
    } finally {
        if (originalPath === undefined) delete process.env.PATH;
        else process.env.PATH = originalPath;
        if (originalQwenHome === undefined) delete process.env.XHCY_QWEN_HOME;
        else process.env.XHCY_QWEN_HOME = originalQwenHome;
        fs.rmSync(binDir, { recursive: true, force: true });
        fs.rmSync(home, { recursive: true, force: true });
    }
});

/** 测试用 ACP 子类：命令解析不到（argv=null）。 */
class MissingCommandProvider extends AcpProviderBase {
    readonly id = "test-missing-command";
    readonly label = "TestMissing";
    protected override resolveCommand(): AcpCommandResolution {
        return { argv: null, reason: "未找到 TestMissing CLI（测试用）" };
    }
    protected override async launch(): Promise<{ launch: AcpLaunch } | { launch: null; error: string }> {
        throw new Error("命令解析失败时不应走到 launch");
    }
}

/** 测试用 ACP 子类：命令路径指向不存在的可执行文件（spawn ENOENT 经传输层收尾）。 */
class SpawnMissingProvider extends AcpProviderBase {
    readonly id = "test-spawn-missing";
    readonly label = "TestSpawn";
    protected override resolveCommand(): AcpCommandResolution {
        return { argv: ["/nonexistent/xhcy-test-cli"], reason: "" };
    }
    protected override async launch(_turn: TurnRequest, argv: string[]): Promise<{ launch: AcpLaunch } | { launch: null; error: string }> {
        return { launch: { argv, cwd: os.tmpdir(), sessionCwd: os.tmpdir(), env: { ...process.env }, mcpServers: [] } };
    }
}

test("ACP 基类：命令解析不到 → PROVIDER_UNAVAILABLE，reason 原文保留", async () => {
    const provider = new MissingCommandProvider();
    const { events, emit } = captureEvents();
    const result = await provider.send({ conversationId: "errcodes-acp-missing", userText: "你好" }, emit, createTurnHandle());
    assert.equal(result.code, "PROVIDER_UNAVAILABLE");
    assert.equal(result.error, "未找到 TestMissing CLI（测试用）");
    assert.deepEqual(errorEvents(events), [{ message: "未找到 TestMissing CLI（测试用）", code: "PROVIDER_UNAVAILABLE" }]);
});

test("ACP 基类：spawn ENOENT → PROVIDER_UNAVAILABLE + 友好文案，不直抛原始英文", async () => {
    const provider = new SpawnMissingProvider();
    const { events, emit } = captureEvents();
    const result = await provider.send({ conversationId: "errcodes-acp-enoent", userText: "你好" }, emit, createTurnHandle());
    assert.equal(result.code, "PROVIDER_UNAVAILABLE");
    assert.equal(result.error, "未找到 TestSpawn CLI（请先安装，并确保它在 PATH 中）");
    assert.doesNotMatch(result.error, /ENOENT/);
    assert.deepEqual(errorEvents(events), [{ message: result.error, code: "PROVIDER_UNAVAILABLE" }]);
});

const FAKE_ACP_AGENT = `#!/usr/bin/env node
const readline = require("readline");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id === undefined || msg.id === null) return;
    if (msg.method === "initialize") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } }) + "\\n");
    else if (msg.method === "session/new") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess-1" } }) + "\\n");
    // session/prompt 不回复：回合只能靠 stop 收尾。
});
setInterval(() => {}, 1000);
`;

/** 测试用 ACP 子类：指向假 ACP agent 脚本。 */
class FakeAcpProvider extends AcpProviderBase {
    readonly id = "test-fake-acp";
    readonly label = "TestFake";
    constructor(private bin: string) {
        super();
    }
    protected override resolveCommand(): AcpCommandResolution {
        return { argv: [this.bin], reason: "" };
    }
    protected override async launch(_turn: TurnRequest, argv: string[]): Promise<{ launch: AcpLaunch } | { launch: null; error: string }> {
        return { launch: { argv, cwd: os.tmpdir(), sessionCwd: os.tmpdir(), env: { ...process.env }, mcpServers: [] } };
    }
}

test("ACP 基类：回合被停止 → aborted 且 code=ABORTED", async () => {
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-errcodes-acp-bin-"));
    const bin = path.join(binDir, "fake-acp");
    fs.writeFileSync(bin, FAKE_ACP_AGENT, { mode: 0o755 });
    try {
        const provider = new FakeAcpProvider(bin);
        const { emit } = captureEvents();
        const handle = createTurnHandle();
        const sendPromise = provider.send({ conversationId: "errcodes-acp-abort", userText: "你好" }, emit, handle);
        await new Promise((resolve) => setTimeout(resolve, 500));
        await provider.stop(handle);
        const result = await Promise.race([sendPromise, new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("send did not settle after stop")), 20_000))]);
        assert.equal(result.aborted, true);
        assert.equal(result.code, "ABORTED");
    } finally {
        fs.rmSync(binDir, { recursive: true, force: true });
    }
});

/* ---------- native ---------- */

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

function startHangingServer() {
    const server: Server = createServer((req) => {
        req.resume();
    });
    return listen(server);
}

function nativeDeps(baseUrl: string, overrides: Partial<NativeDeps> = {}): NativeDeps {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-errcodes-native-"));
    return {
        callTool: async () => ({}),
        modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
        historyStore: new NativeHistoryStore(dir),
        costLedgerDir: dir,
        retryDelaysMs: [],
        idleTimeoutMs: 30_000,
        ...overrides,
    };
}

test("native 上游 403：AUTH_REQUIRED，事件与结果同码，message 原文保留", async () => {
    const { server, baseUrl } = await startForbiddenServer();
    try {
        const provider = createNativeProvider(nativeDeps(baseUrl));
        const { events, emit } = captureEvents();
        const result = await provider.send({ conversationId: "errcodes-native-403", userText: "你好" }, emit, createTurnHandle());
        assert.equal(result.code, "AUTH_REQUIRED");
        assert.match(result.error, /403/);
        assert.deepEqual(errorEvents(events), [{ message: result.error, code: "AUTH_REQUIRED" }]);
    } finally {
        await closeServer(server);
    }
});

test("native 空闲超时：UPSTREAM_TIMEOUT", async () => {
    const { server, baseUrl } = await startHangingServer();
    try {
        const provider = createNativeProvider(nativeDeps(baseUrl, { idleTimeoutMs: 100 }));
        const { events, emit } = captureEvents();
        const result = await provider.send({ conversationId: "errcodes-native-timeout", userText: "你好" }, emit, createTurnHandle());
        assert.equal(result.code, "UPSTREAM_TIMEOUT");
        assert.match(result.error, /没有任何响应/);
        assert.deepEqual(errorEvents(events), [{ message: result.error, code: "UPSTREAM_TIMEOUT" }]);
    } finally {
        await closeServer(server);
    }
});

test("native 回合被停止：aborted 且 code=ABORTED，agent_error 带 ABORTED 码", async () => {
    const { server, baseUrl } = await startHangingServer();
    try {
        const provider = createNativeProvider(nativeDeps(baseUrl));
        const { events, emit } = captureEvents();
        const handle = createTurnHandle();
        const sendPromise = provider.send({ conversationId: "errcodes-native-abort", userText: "你好" }, emit, handle);
        await new Promise((resolve) => setTimeout(resolve, 200));
        await provider.stop(handle);
        const result = await Promise.race([sendPromise, new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("send did not settle after stop")), 5000))]);
        assert.equal(result.aborted, true);
        assert.equal(result.code, "ABORTED");
        assert.deepEqual(errorEvents(events), [{ message: "已被用户停止", code: "ABORTED" }]);
    } finally {
        await closeServer(server);
    }
});
