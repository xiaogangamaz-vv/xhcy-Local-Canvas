import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { claudeProvider, interruptClaudeTurn, probeClaude, resetClaudeProbeCache } from "./claude.js";
import { createTurnHandle, getProvider, listProviders, type TurnResult } from "./host.js";
import "./providers.js";
import type { AgentEmit } from "./types.js";

/** 假 claude CLI：支持 --version；basic 模式按预录脚本输出 stream-json；hang 模式只发 init 后挂起；带 --input-format 时先把 stdin 存盘再输出脚本。 */
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("fs");
const argv = process.argv.slice(2);
if (argv.indexOf("--version") !== -1) { process.stdout.write("9.9.9 (Claude Code)\\n"); process.exit(0); }
if (process.env.FAKE_CLAUDE_ARGV_FILE) fs.appendFileSync(process.env.FAKE_CLAUDE_ARGV_FILE, JSON.stringify(argv) + "\\n");
if (process.env.FAKE_CLAUDE_PID_FILE) fs.writeFileSync(process.env.FAKE_CLAUDE_PID_FILE, String(process.pid));
const mode = process.env.FAKE_CLAUDE_MODE || "basic";
function line(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
function emitScript() {
    line({ type: "system", subtype: "init", session_id: "sess-123" });
    line({ type: "stream_event", event: { type: "message_start" } });
    line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "想一下" } } });
    line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "你好" } } });
    line({ type: "assistant", message: { content: [{ type: "thinking", thinking: "想一下" }, { type: "text", text: "你好世界" }, { type: "tool_use", id: "toolu_1", name: "mcp__xhcy-canvas__canvas_get_state", input: { verbose: true } }] } });
    line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "节点共 3 个" }] } });
    line({ type: "stream_event", event: { type: "message_start" } });
    line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "完成" } } });
    line({ type: "assistant", message: { content: [{ type: "text", text: "完成" }] } });
    line({ type: "result", subtype: "success", is_error: false, session_id: "sess-123", total_cost_usd: 0.01, usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 40, cache_creation_input_tokens: 10 } });
}
if (argv.indexOf("--input-format") !== -1) {
    let raw = "";
    process.stdin.on("data", (chunk) => { raw += chunk; });
    process.stdin.on("end", () => { if (process.env.FAKE_CLAUDE_STDIN_FILE) fs.writeFileSync(process.env.FAKE_CLAUDE_STDIN_FILE, raw); emitScript(); });
} else if (mode === "hang") {
    line({ type: "system", subtype: "init", session_id: "sess-hang" });
    setInterval(() => {}, 1000);
} else {
    emitScript();
}
`;

type CapturedEvent = { type: string; payload: Record<string, unknown> };

function captureEvents() {
    const events: CapturedEvent[] = [];
    const emit: AgentEmit = (type, payload) => events.push({ type, payload: payload as Record<string, unknown> });
    return { events, emit };
}

function agentEvents(events: CapturedEvent[]) {
    return events.filter((event) => event.type === "agent_event").map((event) => event.payload);
}

let fakeDir = "";
let argvFile = "";
let stdinFile = "";
let pidFile = "";
let originalPath: string | undefined;
let originalHome: string | undefined;

function resetFakeLogs() {
    fs.writeFileSync(argvFile, "");
    if (fs.existsSync(stdinFile)) fs.rmSync(stdinFile);
    if (fs.existsSync(pidFile)) fs.rmSync(pidFile);
}

function readArgv(): string[][] {
    return fs
        .readFileSync(argvFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]);
}

async function waitFor(check: () => boolean, timeoutMs = 8000) {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > timeoutMs) throw new Error("等待假 Claude 进程超时");
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

function processAlive(pid: number) {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

before(() => {
    fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-fake-claude-"));
    argvFile = path.join(fakeDir, "argv.jsonl");
    stdinFile = path.join(fakeDir, "stdin.txt");
    pidFile = path.join(fakeDir, "pid.txt");
    fs.writeFileSync(path.join(fakeDir, "claude"), FAKE_CLAUDE, { mode: 0o755 });
    fs.writeFileSync(path.join(fakeDir, "claude.cmd"), "@node \"%~dp0claude\" %*\r\n");
    originalPath = process.env.PATH;
    process.env.PATH = `${fakeDir}${path.delimiter}${originalPath || ""}`;
    process.env.FAKE_CLAUDE_ARGV_FILE = argvFile;
    process.env.FAKE_CLAUDE_STDIN_FILE = stdinFile;
    process.env.FAKE_CLAUDE_PID_FILE = pidFile;
    // HOME 指到假目录：登录态断言不依赖真实 ~/.claude。
    originalHome = process.env.HOME;
    process.env.HOME = fakeDir;
    resetClaudeProbeCache();
});

after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    delete process.env.FAKE_CLAUDE_MODE;
    delete process.env.FAKE_CLAUDE_ARGV_FILE;
    delete process.env.FAKE_CLAUDE_STDIN_FILE;
    delete process.env.FAKE_CLAUDE_PID_FILE;
    fs.rmSync(fakeDir, { recursive: true, force: true });
});

test("claude 注册进宿主注册表且排在 codex 之后", () => {
    assert.equal(getProvider("claude"), claudeProvider);
    assert.deepEqual(
        listProviders().map((provider) => provider.id),
        ["native", "codex", "claude", "qwen", "opencode", "hermes", "antigravity", "codebuddy", "deepseek", "pi"],
    );
    assert.deepEqual(claudeProvider.capabilities(), { stateful: true, tools: "mcp", attachments: true, contextWindow: 200_000, context: { projectMemory: true, screenshot: true, attachmentPreland: true } });
});

test("probeClaude 实探假 CLI 版本，登录态随凭据文件存在与否如实变化", async () => {
    const before = await probeClaude();
    assert.equal(before.available, true);
    assert.equal(before.version, "9.9.9");
    assert.equal(before.loggedIn, false);
    fs.mkdirSync(path.join(fakeDir, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(fakeDir, ".claude", ".credentials.json"), "{}");
    resetClaudeProbeCache();
    const afterLogin = await probeClaude();
    assert.equal(afterLogin.available, true);
    assert.equal(afterLogin.loggedIn, true);
    assert.deepEqual(await claudeProvider.listModels(), ["sonnet", "opus", "haiku"]);
});

test("claude send 把 stream-json 归一成同形 item 事件，并回传 resumeToken 与 usage", async () => {
    process.env.FAKE_CLAUDE_MODE = "basic";
    resetFakeLogs();
    const { events, emit } = captureEvents();
    const result = await claudeProvider.send({ conversationId: "conv-basic", userText: "读一下画布" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    assert.equal(result.aborted, false);
    assert.equal(result.resumeToken, "sess-123");
    assert.deepEqual(result.usage, { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 40 });

    const items = agentEvents(events);
    assert.ok(items.every((item) => item.agent === "claude"));
    const updated = items.filter((item) => item.type === "item.updated").map((item) => item.item as Record<string, unknown>);
    assert.ok(updated.some((item) => item.type === "agent_message" && item.delta === "你好"));
    assert.ok(updated.some((item) => item.type === "reasoning" && item.delta === "想一下"));
    const completed = items.filter((item) => item.type === "item.completed").map((item) => item.item as Record<string, unknown>);
    assert.ok(completed.some((item) => item.type === "agent_message" && item.text === "你好世界"));
    assert.ok(completed.some((item) => item.type === "reasoning" && item.summary === "想一下"));
    const started = items.filter((item) => item.type === "item.started").map((item) => item.item as Record<string, unknown>);
    assert.equal(started.length, 1);
    assert.equal(started[0].type, "mcp_tool_call");
    assert.equal(started[0].id, "toolu_1");
    assert.equal(started[0].tool, "canvas_get_state");
    assert.deepEqual(started[0].arguments, { verbose: true });
    const toolDone = completed.find((item) => item.type === "mcp_tool_call");
    assert.equal(toolDone?.result, "节点共 3 个");
    const usageEvent = items.find((item) => item.type === "usage.updated");
    assert.deepEqual(usageEvent?.usage, { input_tokens: 100, output_tokens: 50, cached_input_tokens: 40 });
    const done = events.find((event) => event.type === "agent_done");
    assert.equal(done?.payload.code, 0);

    const argv = readArgv().at(-1) ?? [];
    assert.ok(argv.includes("--mcp-config"));
    assert.ok(argv.includes("--append-system-prompt"));
    const mcpConfig = JSON.parse(argv[argv.indexOf("--mcp-config") + 1]) as { mcpServers: Record<string, { command: string; args: string[] }> };
    assert.ok(mcpConfig.mcpServers["xhcy-canvas"].args.includes("mcp"));
    assert.ok(!argv.includes("--resume"));
});

test("claude 第二回合带 --resume：显式 resumeToken 与按 conversationId 自动续接都生效", async () => {
    process.env.FAKE_CLAUDE_MODE = "basic";
    resetFakeLogs();
    const { emit } = captureEvents();
    const first = await claudeProvider.send({ conversationId: "conv-resume", userText: "第一轮" }, emit, createTurnHandle());
    assert.equal(first.resumeToken, "sess-123");
    assert.ok(!(readArgv().at(-1) ?? []).includes("--resume"));

    await claudeProvider.send({ conversationId: "conv-other", userText: "第二轮", resumeToken: "sess-123" }, emit, createTurnHandle());
    let argv = readArgv().at(-1) ?? [];
    assert.equal(argv[argv.indexOf("--resume") + 1], "sess-123");

    await claudeProvider.send({ conversationId: "conv-resume", userText: "第三轮" }, emit, createTurnHandle());
    argv = readArgv().at(-1) ?? [];
    assert.equal(argv[argv.indexOf("--resume") + 1], "sess-123");
});

test("claude stop 与 interruptClaudeTurn 能杀掉长回合且结果 aborted=true", async () => {
    process.env.FAKE_CLAUDE_MODE = "hang";
    resetFakeLogs();
    const { emit } = captureEvents();
    const handle = createTurnHandle();
    const pending: Promise<TurnResult> = claudeProvider.send({ conversationId: "conv-hang", userText: "长任务" }, emit, handle);
    await waitFor(() => fs.existsSync(pidFile));
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    assert.ok(processAlive(pid));
    await claudeProvider.stop(handle);
    const result = await pending;
    assert.equal(result.aborted, true);
    assert.equal(result.error, "");
    await waitFor(() => !processAlive(pid));

    resetFakeLogs();
    const second: Promise<TurnResult> = claudeProvider.send({ conversationId: "conv-hang-2", userText: "长任务二" }, emit, createTurnHandle());
    await waitFor(() => fs.existsSync(pidFile));
    assert.equal(interruptClaudeTurn("conv-hang-2"), true);
    const secondResult = await second;
    assert.equal(secondResult.aborted, true);
    assert.equal(interruptClaudeTurn("conv-hang-2"), false);
    process.env.FAKE_CLAUDE_MODE = "basic";
});

test("claude 带图片附件时走 stream-json 输入信封", async () => {
    process.env.FAKE_CLAUDE_MODE = "basic";
    resetFakeLogs();
    const { emit } = captureEvents();
    const result = await claudeProvider.send(
        { conversationId: "conv-image", userText: "看看这张图", attachments: [{ name: "a.png", type: "image/png", dataUrl: "data:image/png;base64,QUJD" }] },
        emit,
        createTurnHandle(),
    );
    assert.equal(result.error, "");
    const argv = readArgv().at(-1) ?? [];
    assert.ok(argv.includes("--input-format"));
    assert.ok(argv.includes("stream-json"));
    assert.ok(!argv.includes("看看这张图"));
    const envelope = JSON.parse(fs.readFileSync(stdinFile, "utf8").split("\n")[0]) as { type: string; message: { content: Array<Record<string, unknown>> } };
    assert.equal(envelope.type, "user");
    assert.deepEqual(envelope.message.content[0], { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } });
    assert.deepEqual(envelope.message.content[1], { type: "text", text: "看看这张图" });
});
