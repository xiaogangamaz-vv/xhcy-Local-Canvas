import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { createTurnHandle, getProvider, type TurnResult } from "./host.js";
import { ensureQwenHome, interruptQwenTurn, probeQwen, qwenProvider, resetQwenProbeCache } from "./qwen.js";
import "./providers.js";
import type { AgentEmit } from "./types.js";

/** 假 qwen CLI：支持 --version；basic 模式按预录脚本输出 stream-json（正文走 assistant 消息，与上游 text_from_assistant 口径一致）；hang 模式只发 init 后挂起。 */
const FAKE_QWEN = `#!/usr/bin/env node
const fs = require("fs");
const argv = process.argv.slice(2);
if (argv.indexOf("--version") !== -1) { process.stdout.write("9.9.9\\n"); process.exit(0); }
if (process.env.FAKE_QWEN_ARGV_FILE) fs.appendFileSync(process.env.FAKE_QWEN_ARGV_FILE, JSON.stringify(argv) + "\\n");
if (process.env.FAKE_QWEN_PID_FILE) fs.writeFileSync(process.env.FAKE_QWEN_PID_FILE, String(process.pid));
if (process.env.FAKE_QWEN_CWD_FILE) fs.writeFileSync(process.env.FAKE_QWEN_CWD_FILE, process.cwd());
const mode = process.env.FAKE_QWEN_MODE || "basic";
function line(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
function emitScript() {
    line({ type: "system", subtype: "init", session_id: "qwen-sess-1" });
    line({ type: "assistant", message: { content: [{ type: "thinking", thinking: "想一下" }, { type: "text", text: "你好世界" }, { type: "tool_use", id: "call_1", name: "mcp__xhcy-canvas__canvas_get_state", input: { verbose: true } }] } });
    line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call_1", content: "节点共 3 个" }] } });
    line({ type: "assistant", message: { content: [{ type: "text", text: "完成" }] } });
    line({ type: "result", subtype: "success", is_error: false, session_id: "qwen-sess-1", usage: { input_tokens: 200, output_tokens: 80, cache_read_input_tokens: 30 } });
}
if (mode === "hang") {
    line({ type: "system", subtype: "init", session_id: "qwen-sess-hang" });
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
let qwenHome = "";
let argvFile = "";
let pidFile = "";
let cwdFile = "";
let originalPath: string | undefined;
let originalHome: string | undefined;
let originalQwenHome: string | undefined;

function resetFakeLogs() {
    fs.writeFileSync(argvFile, "");
    if (fs.existsSync(pidFile)) fs.rmSync(pidFile);
    if (fs.existsSync(cwdFile)) fs.rmSync(cwdFile);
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
        if (Date.now() - started > timeoutMs) throw new Error("等待假 Qwen 进程超时");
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
    fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-fake-qwen-"));
    qwenHome = path.join(fakeDir, "qwen-home");
    argvFile = path.join(fakeDir, "argv.jsonl");
    pidFile = path.join(fakeDir, "pid.txt");
    cwdFile = path.join(fakeDir, "cwd.txt");
    fs.writeFileSync(path.join(fakeDir, "qwen"), FAKE_QWEN, { mode: 0o755 });
    fs.writeFileSync(path.join(fakeDir, "qwen.cmd"), "@node \"%~dp0qwen\" %*\r\n");
    originalPath = process.env.PATH;
    process.env.PATH = `${fakeDir}${path.delimiter}${originalPath || ""}`;
    process.env.FAKE_QWEN_ARGV_FILE = argvFile;
    process.env.FAKE_QWEN_PID_FILE = pidFile;
    process.env.FAKE_QWEN_CWD_FILE = cwdFile;
    // HOME 指到假目录：登录态与模型清单断言不依赖真实 ~/.qwen；专属 home 走 XHCY_QWEN_HOME 覆盖到假目录下。
    originalHome = process.env.HOME;
    process.env.HOME = fakeDir;
    originalQwenHome = process.env.XHCY_QWEN_HOME;
    process.env.XHCY_QWEN_HOME = qwenHome;
    resetQwenProbeCache();
});

after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalQwenHome === undefined) delete process.env.XHCY_QWEN_HOME;
    else process.env.XHCY_QWEN_HOME = originalQwenHome;
    delete process.env.FAKE_QWEN_MODE;
    delete process.env.FAKE_QWEN_ARGV_FILE;
    delete process.env.FAKE_QWEN_PID_FILE;
    delete process.env.FAKE_QWEN_CWD_FILE;
    fs.rmSync(fakeDir, { recursive: true, force: true });
});

test("qwen 注册进宿主注册表，能力声明 attachments=false", () => {
    assert.equal(getProvider("qwen"), qwenProvider);
    assert.deepEqual(qwenProvider.capabilities(), { stateful: true, tools: "mcp", attachments: false, contextWindow: null, context: { projectMemory: false, screenshot: false, attachmentPreland: false } });
});

test("probeQwen 实探假 CLI 版本，登录态随 ~/.qwen 目录存在与否如实变化（不存在为 null）", async () => {
    const before = await probeQwen();
    assert.equal(before.available, true);
    assert.equal(before.version, "9.9.9");
    assert.equal(before.loggedIn, null);
    fs.mkdirSync(path.join(fakeDir, ".qwen"), { recursive: true });
    resetQwenProbeCache();
    const afterLogin = await probeQwen();
    assert.equal(afterLogin.available, true);
    assert.equal(afterLogin.loggedIn, true);
});

test("ensureQwenHome 写入 settings.json 时合并保留既有键与其它 MCP，只覆盖 xhcy-canvas 一项", () => {
    const home = path.join(fakeDir, "merge-home");
    fs.mkdirSync(path.join(home, ".qwen"), { recursive: true });
    fs.writeFileSync(path.join(home, ".qwen", "settings.json"), JSON.stringify({ theme: "dark", mcpServers: { other: { command: "other-cmd", args: [] }, "xhcy-canvas": { command: "stale", args: [] } } }));
    const settingsPath = ensureQwenHome(home);
    const data = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as { theme?: string; mcpServers: Record<string, { command: string; args: string[]; trust?: boolean; timeout?: number }> };
    assert.equal(data.theme, "dark");
    assert.equal(data.mcpServers.other.command, "other-cmd");
    assert.notEqual(data.mcpServers["xhcy-canvas"].command, "stale");
    assert.ok(data.mcpServers["xhcy-canvas"].args.includes("mcp"));
    assert.equal(data.mcpServers["xhcy-canvas"].trust, true);
    assert.equal(data.mcpServers["xhcy-canvas"].timeout, 600_000);
    assert.ok(fs.readFileSync(path.join(home, "QWEN.md"), "utf8").length > 0);
});

test("qwen send 把 stream-json 归一成同形 item 事件，回传 resumeToken 与 usage，并在专属 home 下启动", async () => {
    process.env.FAKE_QWEN_MODE = "basic";
    resetFakeLogs();
    const { events, emit } = captureEvents();
    const result = await qwenProvider.send({ conversationId: "conv-basic", userText: "读一下画布" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    assert.equal(result.aborted, false);
    assert.equal(result.resumeToken, "qwen-sess-1");
    assert.deepEqual(result.usage, { input_tokens: 200, output_tokens: 80, cache_read_input_tokens: 30 });

    const items = agentEvents(events);
    assert.ok(items.every((item) => item.agent === "qwen"));
    const completed = items.filter((item) => item.type === "item.completed").map((item) => item.item as Record<string, unknown>);
    assert.ok(completed.some((item) => item.type === "agent_message" && item.text === "你好世界"));
    assert.ok(completed.some((item) => item.type === "reasoning" && item.summary === "想一下"));
    const started = items.filter((item) => item.type === "item.started").map((item) => item.item as Record<string, unknown>);
    assert.equal(started.length, 1);
    assert.equal(started[0].type, "mcp_tool_call");
    assert.equal(started[0].tool, "canvas_get_state");
    const toolDone = completed.find((item) => item.type === "mcp_tool_call");
    assert.equal(toolDone?.result, "节点共 3 个");
    const usageEvent = items.find((item) => item.type === "usage.updated");
    assert.deepEqual(usageEvent?.usage, { input_tokens: 200, output_tokens: 80, cached_input_tokens: 30 });
    const done = events.find((event) => event.type === "agent_done");
    assert.equal(done?.payload.code, 0);

    const argv = readArgv().at(-1) ?? [];
    assert.equal(argv[argv.indexOf("-p") + 1], "读一下画布");
    assert.equal(argv[argv.indexOf("--output-format") + 1], "stream-json");
    assert.ok(argv.includes("-y"));
    assert.ok(!argv.includes("--resume"));
    // 以专属 home 为 cwd 启动，且 settings.json 已在回合前写好。
    assert.equal(fs.readFileSync(cwdFile, "utf8"), qwenHome);
    const settings = JSON.parse(fs.readFileSync(path.join(qwenHome, ".qwen", "settings.json"), "utf8")) as { mcpServers: Record<string, unknown> };
    assert.ok(settings.mcpServers["xhcy-canvas"]);
});

test("qwen 第二回合带 --resume：显式 resumeToken 与按 conversationId 自动续接都生效", async () => {
    process.env.FAKE_QWEN_MODE = "basic";
    resetFakeLogs();
    const { emit } = captureEvents();
    const first = await qwenProvider.send({ conversationId: "conv-resume", userText: "第一轮" }, emit, createTurnHandle());
    assert.equal(first.resumeToken, "qwen-sess-1");
    assert.ok(!(readArgv().at(-1) ?? []).includes("--resume"));

    await qwenProvider.send({ conversationId: "conv-other", userText: "第二轮", resumeToken: "qwen-sess-1", model: "qwen3-coder-plus" }, emit, createTurnHandle());
    let argv = readArgv().at(-1) ?? [];
    assert.equal(argv[argv.indexOf("--resume") + 1], "qwen-sess-1");
    assert.equal(argv[argv.indexOf("-m") + 1], "qwen3-coder-plus");

    await qwenProvider.send({ conversationId: "conv-resume", userText: "第三轮" }, emit, createTurnHandle());
    argv = readArgv().at(-1) ?? [];
    assert.equal(argv[argv.indexOf("--resume") + 1], "qwen-sess-1");
});

test("qwen 带附件时回明确错误且不启动 CLI", async () => {
    process.env.FAKE_QWEN_MODE = "basic";
    resetFakeLogs();
    const { events, emit } = captureEvents();
    const result = await qwenProvider.send(
        { conversationId: "conv-image", userText: "看看这张图", attachments: [{ name: "a.png", type: "image/png", dataUrl: "data:image/png;base64,QUJD" }] },
        emit,
        createTurnHandle(),
    );
    assert.match(result.error, /不支持附件/);
    assert.equal(result.aborted, false);
    assert.equal(readArgv().length, 0);
    const errorEvent = events.find((event) => event.type === "agent_error");
    assert.match(String(errorEvent?.payload.message || ""), /不支持附件/);
});

test("qwen stop 与 interruptQwenTurn 能杀掉长回合且结果 aborted=true", async () => {
    process.env.FAKE_QWEN_MODE = "hang";
    resetFakeLogs();
    const { emit } = captureEvents();
    const handle = createTurnHandle();
    const pending: Promise<TurnResult> = qwenProvider.send({ conversationId: "conv-hang", userText: "长任务" }, emit, handle);
    await waitFor(() => fs.existsSync(pidFile));
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    assert.ok(processAlive(pid));
    await qwenProvider.stop(handle);
    const result = await pending;
    assert.equal(result.aborted, true);
    assert.equal(result.error, "");
    await waitFor(() => !processAlive(pid));

    resetFakeLogs();
    const second: Promise<TurnResult> = qwenProvider.send({ conversationId: "conv-hang-2", userText: "长任务二" }, emit, createTurnHandle());
    await waitFor(() => fs.existsSync(pidFile));
    assert.equal(interruptQwenTurn("conv-hang-2"), true);
    const secondResult = await second;
    assert.equal(secondResult.aborted, true);
    assert.equal(interruptQwenTurn("conv-hang-2"), false);
    process.env.FAKE_QWEN_MODE = "basic";
});

test("qwen listModels 读 ~/.qwen/settings.json 的 modelProviders 条目 id 去重", async () => {
    fs.mkdirSync(path.join(fakeDir, ".qwen"), { recursive: true });
    fs.writeFileSync(
        path.join(fakeDir, ".qwen", "settings.json"),
        JSON.stringify({ modelProviders: { openai: [{ id: "qwen3-coder-plus" }, { id: "qwen3-max" }], other: [{ id: "qwen3-coder-plus" }, { name: "无 id 条目" }] } }),
    );
    assert.deepEqual(await qwenProvider.listModels(), ["qwen3-coder-plus", "qwen3-max"]);
});
