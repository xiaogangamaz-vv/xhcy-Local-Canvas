import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { CONFIG_DIR } from "../config.js";
import { createTurnHandle, getProvider, listProviders, type TurnResult } from "./host.js";
import {
    antigravityAgentFellBack,
    antigravityAgentFile,
    antigravityModelOptionsFrom,
    antigravityOwnTool,
    antigravityProfileDir,
    antigravityProvider,
    antigravityShownName,
    resolveAntigravityCommand,
    writeAntigravityProfile,
} from "./antigravity.js";
import "./providers.js";
import type { AgentEmit } from "./types.js";

/**
 * 假 ACP 服务器（冒充 agy CLI）：--version 输出版本号；acp 启动时先按 --log-file 写日志
 * （FAKE_AGY_LOG_MODE=fallback 时写回退标记行），再启动 newline JSON-RPC 服务。
 * FAKE_AGY_MODE 决定 prompt 行为：basic（自家工具 tool_call，rawInput 带 toolSummary、
 * 结果走 rawOutput 字符串）/ unknown-update（先发未知 id 的 tool_call_update）/
 * guard（发未预期工具的 tool_call）/ broken（正文带 executor 构造失败标记）/
 * permission-own / permission-foreign（先发 session/request_permission 再收尾）/
 * nomodels（session/new 返回空模型目录）。请求与权限回复逐行记进 FAKE_ACP_RECORD_FILE。
 */
const FAKE_AGY = `#!/usr/bin/env node
const fs = require("fs");
const argv = process.argv.slice(2);
if (argv.indexOf("--version") !== -1) { process.stdout.write("1.0.0\\n"); process.exit(0); }
const recordFile = process.env.FAKE_ACP_RECORD_FILE;
function record(entry) { if (recordFile) fs.appendFileSync(recordFile, JSON.stringify(entry) + "\\n"); }
record({ method: "__argv", params: argv });
const logAt = argv.indexOf("--log-file");
if (logAt !== -1) fs.writeFileSync(argv[logAt + 1], process.env.FAKE_AGY_LOG_MODE === "fallback" ? "agent not found, falling back to default\\n" : "agy acp log ok\\n");
const mode = process.env.FAKE_AGY_MODE || "basic";
const MODELS = { currentModelId: "gemini-main", availableModels: [{ modelId: "gemini-main", name: "Gemini Main" }, { modelId: "gemini-fast", name: "Gemini Fast" }] };
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
function update(u) { send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-agy-1", update: u } }); }
let buffer = "";
process.stdin.on("end", () => process.exit(0));
process.stdin.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split("\\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.method === undefined && msg.id === 9001) { record({ method: "__permission_reply", params: msg.result || msg.error || {} }); continue; }
        if (msg.method === undefined || msg.id === undefined) continue;
        record({ method: msg.method, params: msg.params || {} });
        const reply = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
        if (msg.method === "initialize") reply({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { close: {} } } });
        else if (msg.method === "session/new") reply(mode === "nomodels" ? { sessionId: "sess-agy-1", models: { availableModels: [] } } : { sessionId: "sess-agy-1", models: MODELS });
        else if (msg.method === "session/resume") reply({ models: MODELS });
        else if (msg.method === "session/set_model") reply({});
        else if (msg.method === "session/close") reply({});
        else if (msg.method === "session/prompt") {
            if (mode === "basic" || mode === "unknown-update") {
                if (mode === "unknown-update") update({ sessionUpdate: "tool_call_update", toolCallId: "ghost", status: "completed", rawOutput: "不应出现" });
                update({ sessionUpdate: "tool_call", toolCallId: "c1", name: "mcp_xhcy-canvas_canvas_get_state", rawInput: { verbose: true, toolSummary: "内部摘要" } });
                update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", rawOutput: "节点共 2 个" });
                update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "完成" } });
                reply({ stopReason: "end_turn", usage: { inputTokens: 7, outputTokens: 3 } });
            } else if (mode === "guard") {
                update({ sessionUpdate: "tool_call", toolCallId: "c9", name: "run_terminal_command", rawInput: { command: "ls" } });
            } else if (mode === "broken") {
                update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠ failed to construct executor: boom" } });
            } else if (mode === "permission-own" || mode === "permission-foreign") {
                const tool = mode === "permission-own" ? "mcp_xhcy-canvas_canvas_get_state" : "delete_everything";
                send({ jsonrpc: "2.0", id: 9001, method: "session/request_permission", params: { sessionId: "sess-agy-1", toolCall: { toolCallId: "c1", name: tool }, options: [{ optionId: "a1", kind: "allow_once", name: "Allow" }, { optionId: "r1", kind: "reject_once", name: "Reject" }] } });
                setTimeout(() => reply({ stopReason: "end_turn" }), 200);
            }
        }
    }
});
`;

type CapturedEvent = { type: string; payload: Record<string, unknown> };

function captureEvents() {
    const events: CapturedEvent[] = [];
    const emit: AgentEmit = (type, payload) => events.push({ type, payload: payload as Record<string, unknown> });
    return { events, emit };
}

type RecordEntry = { method: string; params: Record<string, unknown> };

let fakeDir = "";
let recordFile = "";
let originalPath: string | undefined;
const CONVS = ["conv-agy-1", "conv-agy-2", "conv-agy-3", "conv-agy-4", "conv-agy-5", "conv-agy-6"];

function readRecord(): RecordEntry[] {
    if (!fs.existsSync(recordFile)) return [];
    return fs
        .readFileSync(recordFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as RecordEntry);
}

function resetRecord() {
    fs.writeFileSync(recordFile, "");
}

async function waitFor(check: () => boolean, timeoutMs = 8000) {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > timeoutMs) throw new Error("等待假 agy 进程超时");
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

before(() => {
    fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-fake-agy-"));
    recordFile = path.join(fakeDir, "record.jsonl");
    fs.writeFileSync(path.join(fakeDir, "agy"), FAKE_AGY, { mode: 0o755 });
    fs.writeFileSync(path.join(fakeDir, "agy.cmd"), "@node \"%~dp0agy\" %*\r\n");
    originalPath = process.env.PATH;
    process.env.PATH = `${fakeDir}${path.delimiter}${originalPath || ""}`;
    process.env.FAKE_ACP_RECORD_FILE = recordFile;
    antigravityProvider.resetProbeCache();
});

after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    delete process.env.FAKE_ACP_RECORD_FILE;
    delete process.env.FAKE_AGY_MODE;
    delete process.env.FAKE_AGY_LOG_MODE;
    fs.rmSync(fakeDir, { recursive: true, force: true });
    for (const conv of CONVS) {
        fs.rmSync(path.join(CONFIG_DIR, "profiles", conv), { recursive: true, force: true });
        fs.rmSync(path.join(CONFIG_DIR, "chats", conv), { recursive: true, force: true });
    }
});

test("antigravity 注册进宿主注册表且排在 hermes 之后；纯函数口径与上游一致", () => {
    assert.equal(getProvider("antigravity"), antigravityProvider);
    const ids = listProviders().map((provider) => provider.id);
    assert.ok(ids.indexOf("antigravity") > ids.indexOf("hermes"));
    assert.deepEqual(antigravityProvider.capabilities(), { stateful: true, tools: "mcp", attachments: true, contextWindow: null, context: { projectMemory: false, screenshot: true, attachmentPreland: false } });
    assert.ok(resolveAntigravityCommand().argv?.[0].endsWith("agy"));
    assert.deepEqual(antigravityModelOptionsFrom({ availableModels: [{ modelId: "a:b", name: "AB" }, { modelId: "", name: "x" }] }), [{ value: "a:b", label: "AB" }]);
    assert.deepEqual(antigravityModelOptionsFrom(null), []);
    assert.equal(antigravityOwnTool("mcp_xhcy-canvas_canvas_get_state"), true);
    assert.equal(antigravityOwnTool("search_web"), true);
    assert.equal(antigravityOwnTool("run_terminal_command"), false);
    assert.equal(antigravityShownName("mcp_xhcy-canvas_canvas_get_state"), "mcp__xhcy-canvas__canvas_get_state");
    assert.equal(antigravityShownName("search_web"), "search_web");
    const file = antigravityAgentFile([], "正文");
    assert.ok(file.startsWith("---\nname: xhcy-canvas\n"));
    assert.ok(file.includes("tools: []"));
    assert.ok(file.includes("excludeDefaultComponents: true"));
    // 回退判定：日志缺失按回退处理（fail-closed）；无标记为正常；有标记为回退。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-agy-log-"));
    const log = path.join(dir, "acp.log");
    assert.equal(antigravityAgentFellBack(log), true);
    fs.writeFileSync(log, "all good\n");
    assert.equal(antigravityAgentFellBack(log), false);
    fs.writeFileSync(log, "agent not found, falling back to default\n");
    assert.equal(antigravityAgentFellBack(log), true);
    fs.rmSync(dir, { recursive: true, force: true });
});

test("antigravity profile 落盘：agent.md 受限定义 + mcp_config.json 工具 eager 登记（临时目录直测写函数）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-agy-profile-"));
    const profile = path.join(dir, "profiles", "conv-x");
    writeAntigravityProfile(profile, ["canvas_get_state", "canvas_apply_ops"], false);
    const agent = fs.readFileSync(path.join(profile, "config", "agents", "xhcy-canvas", "agent.md"), "utf8");
    assert.ok(agent.includes("name: xhcy-canvas"));
    assert.ok(agent.includes("excludeDefaultComponents: true"));
    const config = JSON.parse(fs.readFileSync(path.join(profile, "config", "mcp_config.json"), "utf8")) as { mcpServers: Record<string, { command: string; args: string[]; tools: Record<string, { eager: boolean }> }> };
    const server = config.mcpServers["xhcy-canvas"];
    assert.ok(server.command);
    assert.ok(server.args.includes("mcp"));
    assert.deepEqual(server.tools, { canvas_get_state: { eager: true }, canvas_apply_ops: { eager: true } });
    fs.rmSync(dir, { recursive: true, force: true });
});

test("antigravity send 全链路：启动参数带 profile、session/new 不带 mcpServers、tool_call 改写与 rawOutput 结果归一", async () => {
    process.env.FAKE_AGY_MODE = "basic";
    delete process.env.FAKE_AGY_LOG_MODE;
    resetRecord();
    const { events, emit } = captureEvents();
    const result: TurnResult = await antigravityProvider.send({ conversationId: "conv-agy-1", userText: "看看画布" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    assert.equal(result.resumeToken, "sess-agy-1");
    assert.deepEqual(result.usage, { input_tokens: 7, output_tokens: 3 });

    const record = readRecord();
    const argv = (record.find((entry) => entry.method === "__argv")?.params || []) as unknown as string[];
    const profile = antigravityProfileDir(CONFIG_DIR, "conv-agy-1");
    assert.ok(argv.includes("acp"));
    assert.equal(argv[argv.indexOf("--gemini-dir") + 1], profile);
    assert.equal(argv[argv.indexOf("--agent") + 1], "xhcy-canvas");
    assert.equal(argv[argv.indexOf("--log-file") + 1], path.join(profile, "acp.log"));
    const sessionNew = record.find((entry) => entry.method === "session/new");
    assert.deepEqual((sessionNew?.params as { mcpServers?: unknown })?.mcpServers, []);

    // profile 已随回合落盘到真实 CONFIG_DIR 下的 per-chat 目录。
    const agent = fs.readFileSync(path.join(profile, "config", "agents", "xhcy-canvas", "agent.md"), "utf8");
    assert.ok(agent.includes("excludeDefaultComponents: true"));
    const config = JSON.parse(fs.readFileSync(path.join(profile, "config", "mcp_config.json"), "utf8")) as { mcpServers: Record<string, { tools: Record<string, { eager: boolean }> }> };
    assert.deepEqual(config.mcpServers["xhcy-canvas"].tools.canvas_get_state, { eager: true });

    const items = events.filter((event) => event.type === "agent_event").map((event) => event.payload);
    const started = items.filter((item) => item.type === "item.started").map((item) => item.item as Record<string, unknown>);
    assert.equal(started.length, 1);
    assert.equal(started[0].tool, "canvas_get_state");
    assert.deepEqual(started[0].arguments, { verbose: true });
    const completed = items.filter((item) => item.type === "item.completed").map((item) => item.item as Record<string, unknown>);
    assert.equal(completed.find((item) => item.type === "mcp_tool_call")?.result, "节点共 2 个");
    assert.deepEqual(await antigravityProvider.listModels(), ["gemini-main", "gemini-fast"]);
});

test("antigravity 未知 id 的 tool_call_update 被丢弃，不产生结果事件", async () => {
    process.env.FAKE_AGY_MODE = "unknown-update";
    resetRecord();
    const { events, emit } = captureEvents();
    const result = await antigravityProvider.send({ conversationId: "conv-agy-2", userText: "继续" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    const items = events.filter((event) => event.type === "agent_event").map((event) => event.payload.item as Record<string, unknown> | undefined).filter((item) => item !== undefined);
    assert.ok(!items.some((item) => item.id === "ghost"));
    assert.ok(!items.some((item) => item.result === "不应出现"));
});

test("antigravity guard：未预期工具的 tool_call 让回合以 guard 文案收尾，且不产生该工具的 started 事件", async () => {
    process.env.FAKE_AGY_MODE = "guard";
    resetRecord();
    const { events, emit } = captureEvents();
    const result = await antigravityProvider.send({ conversationId: "conv-agy-3", userText: "干活" }, emit, createTurnHandle());
    assert.match(result.error, /不允许的工具（run_terminal_command）/);
    const started = events.filter((event) => event.type === "agent_event" && event.payload.type === "item.started");
    assert.equal(started.length, 0);
    const errorEvent = events.find((event) => event.type === "agent_error");
    assert.match(String(errorEvent?.payload.message || ""), /run_terminal_command/);
});

test("antigravity guard：正文出现 executor 构造失败标记时回合收尾为 agent 损坏错误", async () => {
    process.env.FAKE_AGY_MODE = "broken";
    resetRecord();
    const { emit } = captureEvents();
    const result = await antigravityProvider.send({ conversationId: "conv-agy-4", userText: "干活" }, emit, createTurnHandle());
    assert.match(result.error, /无法建立它的 agent：failed to construct executor: boom/);
});

test("antigravity 回退标记：acp.log 出现 falling back 时回合在开始前停下", async () => {
    process.env.FAKE_AGY_MODE = "basic";
    process.env.FAKE_AGY_LOG_MODE = "fallback";
    resetRecord();
    const { emit } = captureEvents();
    const result = await antigravityProvider.send({ conversationId: "conv-agy-5", userText: "干活" }, emit, createTurnHandle());
    assert.match(result.error, /没有加载本会话的受限 agent/);
    assert.ok(!readRecord().some((entry) => entry.method === "session/prompt"));
    delete process.env.FAKE_AGY_LOG_MODE;
});

test("antigravity 未登录：模型目录为空时 send 直接回登录引导", async () => {
    process.env.FAKE_AGY_MODE = "nomodels";
    resetRecord();
    const { emit } = captureEvents();
    const result = await antigravityProvider.send({ conversationId: "conv-agy-6", userText: "干活" }, emit, createTurnHandle());
    assert.match(result.error, /尚未登录/);
    process.env.FAKE_AGY_MODE = "basic";
});

test("antigravity 权限请求：自家工具选 allow_once；外来工具触发 guard 收尾且回复 reject_once", async () => {
    process.env.FAKE_AGY_MODE = "permission-own";
    resetRecord();
    const { emit } = captureEvents();
    const own = await antigravityProvider.send({ conversationId: "conv-agy-1", userText: "干活" }, emit, createTurnHandle());
    assert.equal(own.error, "");
    await waitFor(() => readRecord().some((entry) => entry.method === "__permission_reply"));
    assert.deepEqual(readRecord().find((entry) => entry.method === "__permission_reply")?.params, { outcome: { outcome: "selected", optionId: "a1" } });

    process.env.FAKE_AGY_MODE = "permission-foreign";
    resetRecord();
    const foreign = await antigravityProvider.send({ conversationId: "conv-agy-2", userText: "干活" }, emit, createTurnHandle());
    assert.match(foreign.error, /不允许的工具（delete_everything）/);
    await waitFor(() => readRecord().some((entry) => entry.method === "__permission_reply"));
    assert.deepEqual(readRecord().find((entry) => entry.method === "__permission_reply")?.params, { outcome: { outcome: "selected", optionId: "r1" } });
    process.env.FAKE_AGY_MODE = "basic";
});
