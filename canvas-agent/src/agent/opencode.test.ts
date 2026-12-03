import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { createTurnHandle, getProvider, listProviders, type TurnResult } from "./host.js";
import { interruptOpencodeTurn, opencodeGeneration, opencodeLaunchConfig, opencodeModelOptionsFrom, opencodeProvider, opencodeStreamErrorIn, resolveOpencodeCommand } from "./opencode.js";
import "./providers.js";
import type { AgentEmit } from "./types.js";

/**
 * 假 ACP 服务器（冒充 opencode CLI）：--version 输出版本号；其余参数启动 newline JSON-RPC 服务。
 * basic 模式：应答 initialize/session/new|resume/set_config_option/close；prompt 时先向客户端发
 * session/request_permission（把客户端回复记盘），再推 session/update（思考/正文/无 rawInput 的
 * tool_call → 带 rawInput 的 update → completed），最后回 stopReason=end_turn + usage。
 * hang 模式：prompt 永不回应；收到 session/cancel 后按 FAKE_ACP_CANCEL_MODE 决定退出还是装死。
 * 所有收到的请求/通知与客户端回复都逐行记进 FAKE_ACP_RECORD_FILE 供断言。
 */
const FAKE_ACP = `#!/usr/bin/env node
const fs = require("fs");
const argv = process.argv.slice(2);
if (argv.indexOf("--version") !== -1) { process.stdout.write((process.env.FAKE_ACP_VERSION || "1.2.3") + "\\n"); process.exit(0); }
const recordFile = process.env.FAKE_ACP_RECORD_FILE;
function record(entry) { if (recordFile) fs.appendFileSync(recordFile, JSON.stringify(entry) + "\\n"); }
record({ method: "__argv", params: argv });
if (process.env.FAKE_ACP_PID_FILE) fs.writeFileSync(process.env.FAKE_ACP_PID_FILE, String(process.pid));
const mode = process.env.FAKE_ACP_MODE || "basic";
const CONFIG_OPTIONS = [{ id: "model", currentValue: "prov/main", options: [{ value: "prov/main", name: "prov/Main" }, { value: "prov/fast", name: "prov/Fast" }] }];
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
function update(u) { send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-acp-1", update: u } }); }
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
        if (msg.method === undefined) continue;
        record({ method: msg.method, params: msg.params || {} });
        if (msg.id === undefined) {
            if (msg.method === "session/cancel" && mode === "hang" && process.env.FAKE_ACP_CANCEL_MODE === "exit") setTimeout(() => process.exit(0), 100);
            continue;
        }
        const reply = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
        if (msg.method === "initialize") reply({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { close: {} } } });
        else if (msg.method === "session/new") reply({ sessionId: "sess-acp-1", configOptions: CONFIG_OPTIONS });
        else if (msg.method === "session/resume") reply({ configOptions: CONFIG_OPTIONS });
        else if (msg.method === "session/set_config_option") reply({});
        else if (msg.method === "session/close") reply({});
        else if (msg.method === "session/prompt") {
            if (mode === "hang") continue;
            send({ jsonrpc: "2.0", id: 9001, method: "session/request_permission", params: { sessionId: "sess-acp-1", toolCall: { toolCallId: "call-1", title: "xhcy-canvas_canvas_get_state" }, options: [{ optionId: "allow-1", kind: "allow_once", name: "Allow" }, { optionId: "reject-1", kind: "reject_once", name: "Reject" }] } });
            setTimeout(() => {
                update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "想一下" } });
                update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好" } });
                update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "世界" } });
                update({ sessionUpdate: "tool_call", toolCallId: "call-1", title: "xhcy-canvas_canvas_get_state", status: "pending" });
                update({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "in_progress", rawInput: { verbose: true } });
                update({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed", content: [{ type: "content", content: { type: "text", text: "节点共 3 个" } }] });
                update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "完成" } });
                reply({ stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 50, cachedReadTokens: 40 } });
            }, 50);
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

function agentEvents(events: CapturedEvent[]) {
    return events.filter((event) => event.type === "agent_event").map((event) => event.payload);
}

type RecordEntry = { method: string; params: Record<string, unknown> };

let fakeDir = "";
let recordFile = "";
let pidFile = "";
let originalPath: string | undefined;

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
    if (fs.existsSync(pidFile)) fs.rmSync(pidFile);
}

async function waitFor(check: () => boolean, timeoutMs = 8000) {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > timeoutMs) throw new Error("等待假 ACP 进程超时");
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
    fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-fake-opencode-"));
    recordFile = path.join(fakeDir, "record.jsonl");
    pidFile = path.join(fakeDir, "pid.txt");
    fs.writeFileSync(path.join(fakeDir, "opencode"), FAKE_ACP, { mode: 0o755 });
    fs.writeFileSync(path.join(fakeDir, "opencode.cmd"), "@node \"%~dp0opencode\" %*\r\n");
    originalPath = process.env.PATH;
    process.env.PATH = `${fakeDir}${path.delimiter}${originalPath || ""}`;
    process.env.FAKE_ACP_RECORD_FILE = recordFile;
    process.env.FAKE_ACP_PID_FILE = pidFile;
    opencodeProvider.resetProbeCache();
});

after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    delete process.env.FAKE_ACP_MODE;
    delete process.env.FAKE_ACP_VERSION;
    delete process.env.FAKE_ACP_CANCEL_MODE;
    delete process.env.FAKE_ACP_RECORD_FILE;
    delete process.env.FAKE_ACP_PID_FILE;
    fs.rmSync(fakeDir, { recursive: true, force: true });
});

test("opencode 注册进宿主注册表且排在 qwen 之后；纯函数口径与上游一致", () => {
    assert.equal(getProvider("opencode"), opencodeProvider);
    const ids = listProviders().map((provider) => provider.id);
    assert.ok(ids.indexOf("opencode") > ids.indexOf("qwen"));
    assert.deepEqual(opencodeProvider.capabilities(), { stateful: true, tools: "mcp", attachments: true, contextWindow: null, context: { projectMemory: false, screenshot: true, attachmentPreland: false } });
    assert.equal(opencodeGeneration("1.2.3"), 1);
    assert.equal(opencodeGeneration("2.0.0"), 2);
    assert.equal(opencodeGeneration(null), 1);
    const gen1 = opencodeLaunchConfig(1, "");
    assert.deepEqual(gen1.permission, { "*": "deny", "xhcy-canvas_*": "allow" });
    assert.equal(gen1.share, "disabled");
    const gen2 = opencodeLaunchConfig(2, "/tmp/guide.md");
    assert.deepEqual(gen2.permissions, [
        { action: "*", resource: "*", effect: "deny" },
        { action: "xhcy-canvas_*", resource: "*", effect: "allow" },
    ]);
    assert.deepEqual(gen2.instructions, ["/tmp/guide.md"]);
    assert.deepEqual(opencodeModelOptionsFrom([{ id: "model", options: [{ value: "prov/main", name: "prov/Main" }] }]), [{ value: "prov/main", label: "Main", group: "prov" }]);
    assert.equal(opencodeStreamErrorIn('level=ERROR message="stream error" service=default'), "stream error");
    assert.equal(opencodeStreamErrorIn('message="stream error" error.message="AI_APICallError: quota exceeded"'), "quota exceeded");
    assert.equal(opencodeStreamErrorIn('message="stream error" small=true error.message="AI_APICallError: quota"'), "");
    assert.equal(opencodeStreamErrorIn("普通日志行"), "");
    assert.ok(resolveOpencodeCommand().argv?.[0].endsWith("opencode"));
});

test("probe 实探假 CLI 版本；listModels 在首回合前为空，会话建立后才有目录", async () => {
    process.env.FAKE_ACP_MODE = "basic";
    const status = await opencodeProvider.probe();
    assert.equal(status.available, true);
    assert.equal(status.version, "1.2.3");
    assert.equal(status.loggedIn, null);
    assert.deepEqual(await opencodeProvider.listModels(), []);
});

test("opencode send 完成握手与会话建立：initialize/session/new 带 stdio MCP，update 归一，权限默认 reject_once", async () => {
    process.env.FAKE_ACP_MODE = "basic";
    resetRecord();
    const { events, emit } = captureEvents();
    const result: TurnResult = await opencodeProvider.send({ conversationId: "conv-acp-1", userText: "读一下画布" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    assert.equal(result.aborted, false);
    assert.equal(result.resumeToken, "sess-acp-1");
    assert.deepEqual(result.usage, { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 40 });

    const record = readRecord();
    const argv = (record.find((entry) => entry.method === "__argv")?.params || []) as unknown as string[];
    assert.ok(argv.includes("acp"));
    assert.ok(argv.includes("--print-logs"));
    assert.ok(argv.includes("--cwd"));
    const init = record.find((entry) => entry.method === "initialize");
    assert.equal((init?.params as { protocolVersion?: number })?.protocolVersion, 1);
    const sessionNew = record.find((entry) => entry.method === "session/new");
    const mcpServers = (sessionNew?.params as { mcpServers?: Array<{ name: string; command: string; args: string[] }> })?.mcpServers || [];
    assert.equal(mcpServers.length, 1);
    assert.equal(mcpServers[0].name, "xhcy-canvas");
    assert.ok(mcpServers[0].args.includes("mcp"));
    const permissionReply = record.find((entry) => entry.method === "__permission_reply");
    assert.deepEqual(permissionReply?.params, { outcome: { outcome: "selected", optionId: "reject-1" } });
    assert.ok(record.some((entry) => entry.method === "session/close"));

    const items = agentEvents(events);
    assert.ok(items.every((item) => item.agent === "opencode"));
    const updated = items.filter((item) => item.type === "item.updated").map((item) => item.item as Record<string, unknown>);
    assert.ok(updated.some((item) => item.type === "reasoning" && item.delta === "想一下"));
    assert.ok(updated.some((item) => item.type === "agent_message" && item.delta === "你好"));
    assert.ok(updated.some((item) => item.type === "agent_message" && item.delta === "世界"));
    const started = items.filter((item) => item.type === "item.started").map((item) => item.item as Record<string, unknown>);
    assert.equal(started.length, 1);
    assert.equal(started[0].type, "mcp_tool_call");
    assert.equal(started[0].id, "call-1");
    assert.equal(started[0].tool, "canvas_get_state");
    assert.deepEqual(started[0].arguments, { verbose: true });
    const completed = items.filter((item) => item.type === "item.completed").map((item) => item.item as Record<string, unknown>);
    assert.equal(completed.find((item) => item.type === "mcp_tool_call")?.result, "节点共 3 个");
    const usageEvent = items.find((item) => item.type === "usage.updated");
    assert.deepEqual(usageEvent?.usage, { input_tokens: 100, output_tokens: 50, cached_input_tokens: 40 });
    const done = events.find((event) => event.type === "agent_done");
    assert.equal(done?.payload.code, 0);
    assert.deepEqual(await opencodeProvider.listModels(), ["prov/main", "prov/fast"]);
    assert.deepEqual(opencodeProvider.modelOptions().map((row) => row.label), ["Main", "Fast"]);
});

test("opencode 指定模型走 session/set_config_option；带 resumeToken 时走 session/resume 而非 session/new", async () => {
    process.env.FAKE_ACP_MODE = "basic";
    resetRecord();
    const { emit } = captureEvents();
    const result = await opencodeProvider.send({ conversationId: "conv-acp-2", userText: "继续", resumeToken: "sess-acp-1", model: "prov/fast" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    assert.equal(result.resumeToken, "sess-acp-1");
    const record = readRecord();
    assert.ok(record.some((entry) => entry.method === "session/resume"));
    assert.ok(!record.some((entry) => entry.method === "session/new"));
    const setOption = record.find((entry) => entry.method === "session/set_config_option");
    assert.deepEqual(setOption?.params, { sessionId: "sess-acp-1", configId: "model", value: "prov/fast" });
});

test("opencode stop：agent 响应 cancel 时优雅结束且结果 aborted=true", async () => {
    process.env.FAKE_ACP_MODE = "hang";
    process.env.FAKE_ACP_CANCEL_MODE = "exit";
    resetRecord();
    const { emit } = captureEvents();
    const handle = createTurnHandle();
    const pending: Promise<TurnResult> = opencodeProvider.send({ conversationId: "conv-acp-hang", userText: "长任务" }, emit, handle);
    await waitFor(() => readRecord().some((entry) => entry.method === "session/prompt"));
    await opencodeProvider.stop(handle);
    const result = await pending;
    assert.equal(result.aborted, true);
    assert.equal(result.error, "");
    assert.equal(result.resumeToken, "sess-acp-1");
    delete process.env.FAKE_ACP_CANCEL_MODE;
});

test("opencode stop：agent 不响应 cancel 时宽限期后杀进程树；interruptOpencodeTurn 同口径", async () => {
    process.env.FAKE_ACP_MODE = "hang";
    resetRecord();
    const { emit } = captureEvents();
    const handle = createTurnHandle();
    const pending: Promise<TurnResult> = opencodeProvider.send({ conversationId: "conv-acp-hang-2", userText: "长任务二" }, emit, handle);
    await waitFor(() => fs.existsSync(pidFile) && readRecord().some((entry) => entry.method === "session/prompt"));
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    assert.ok(processAlive(pid));
    const started = Date.now();
    await opencodeProvider.stop(handle);
    assert.ok(Date.now() - started >= 7_000, "应先等满 cancel 宽限期再杀");
    const result = await pending;
    assert.equal(result.aborted, true);
    await waitFor(() => !processAlive(pid));

    resetRecord();
    const second: Promise<TurnResult> = opencodeProvider.send({ conversationId: "conv-acp-hang-3", userText: "长任务三" }, emit, createTurnHandle());
    await waitFor(() => readRecord().some((entry) => entry.method === "session/prompt"));
    assert.equal(interruptOpencodeTurn("conv-acp-hang-3"), true);
    const secondResult = await second;
    assert.equal(secondResult.aborted, true);
    assert.equal(interruptOpencodeTurn("conv-acp-hang-3"), false);
    process.env.FAKE_ACP_MODE = "basic";
});
