import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { codebuddyHomeDir, codebuddyModelOptionsFrom, codebuddyProvider, resolveCodebuddyCommand, unpackToolContent } from "./codebuddy.js";
import { createTurnHandle, getProvider, listProviders, type TurnResult } from "./host.js";
import "./providers.js";
import type { AgentEmit } from "./types.js";

/**
 * 假 ACP 服务器（冒充 codebuddy CLI）：--version 输出版本号；其余参数启动 newline JSON-RPC 服务。
 * prompt 时先发两个 session/request_permission（画布 MCP 工具 c1 带 _meta 真实名、普通工具 c2），
 * 把客户端回复逐个记盘；再推 session/update：tool_call（_meta 命名）→ 同 id 的 in_progress 重复帧
 * → 双层包装的 tool_call_update completed → usage_update（_meta.usage 增量）→ 正文；最后回 end_turn。
 * 收到的请求/通知、启动 argv 与关键环境变量都记进 FAKE_CB_RECORD_FILE 供断言。
 */
const FAKE_CB = `#!/usr/bin/env node
const fs = require("fs");
const argv = process.argv.slice(2);
if (argv.indexOf("--version") !== -1) { process.stdout.write((process.env.FAKE_CB_VERSION || "1.4.2") + "\\n"); process.exit(0); }
const recordFile = process.env.FAKE_CB_RECORD_FILE;
function record(entry) { if (recordFile) fs.appendFileSync(recordFile, JSON.stringify(entry) + "\\n"); }
record({ method: "__argv", params: argv });
record({ method: "__env", params: { defer: process.env.CODEBUDDY_DEFER_TOOL_LOADING || "", reminder: process.env.CODEBUDDY_DISABLE_SYSTEM_REMINDER_MD || "", memory: process.env.CODEBUDDY_DISABLE_AUTO_MEMORY || "", mcpTimeout: process.env.MCP_TOOL_TIMEOUT || "" } });
const MODELS = { currentModelId: "cb/main", availableModels: [{ modelId: "cb/main", name: "Main", description: "主力模型" }, { modelId: "cb/fast", name: "Fast" }] };
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
function update(u) { send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-cb-1", update: u } }); }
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
        if (msg.method === undefined && (msg.id === 9001 || msg.id === 9002)) { record({ method: "__permission_reply", params: { id: msg.id, result: msg.result || {} } }); continue; }
        if (msg.method === undefined) continue;
        record({ method: msg.method, params: msg.params || {} });
        if (msg.id === undefined) continue;
        const reply = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
        if (msg.method === "initialize") reply({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { close: {} } } });
        else if (msg.method === "session/new") reply({ sessionId: "sess-cb-1", models: MODELS });
        else if (msg.method === "session/resume") reply({ models: MODELS });
        else if (msg.method === "session/set_model") reply({});
        else if (msg.method === "session/close") reply({});
        else if (msg.method === "session/prompt") {
            send({ jsonrpc: "2.0", id: 9001, method: "session/request_permission", params: { sessionId: "sess-cb-1", toolCall: { toolCallId: "c1", _meta: { "codebuddy.ai/toolName": "mcp__xhcy-canvas__canvas_get_state" } }, options: [{ optionId: "allow-1", kind: "allow_once", name: "Allow" }, { optionId: "reject-1", kind: "reject_once", name: "Reject" }] } });
            send({ jsonrpc: "2.0", id: 9002, method: "session/request_permission", params: { sessionId: "sess-cb-1", toolCall: { toolCallId: "c2", _meta: { "codebuddy.ai/toolName": "Bash" } }, options: [{ optionId: "allow-2", kind: "allow_once", name: "Allow" }, { optionId: "reject-2", kind: "reject_once", name: "Reject" }] } });
            setTimeout(() => {
                update({ sessionUpdate: "tool_call", toolCallId: "c1", title: "不可靠的标题", status: "pending", rawInput: { verbose: true }, _meta: { "codebuddy.ai/toolName": "mcp__xhcy-canvas__canvas_get_state" } });
                update({ sessionUpdate: "tool_call", toolCallId: "c1", title: "不可靠的标题", status: "in_progress", _meta: { "codebuddy.ai/toolName": "mcp__xhcy-canvas__canvas_get_state" } });
                update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: [{ type: "content", content: { type: "text", text: JSON.stringify([{ type: "text", text: "解开的文本" }]) } }] });
                update({ sessionUpdate: "usage_update", _meta: { usage: { prompt_tokens: 1000, prompt_cache_hit_tokens: 250, completion_tokens: 100 } } });
                update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好" } });
                reply({ stopReason: "end_turn" });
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
let originalPath: string | undefined;
let originalHome: string | undefined;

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

before(() => {
    fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-fake-codebuddy-"));
    recordFile = path.join(fakeDir, "record.jsonl");
    fs.writeFileSync(path.join(fakeDir, "codebuddy"), FAKE_CB, { mode: 0o755 });
    fs.writeFileSync(path.join(fakeDir, "codebuddy.cmd"), "@node \"%~dp0codebuddy\" %*\r\n");
    originalPath = process.env.PATH;
    process.env.PATH = `${fakeDir}${path.delimiter}${originalPath || ""}`;
    originalHome = process.env.XHCY_CODEBUDDY_HOME;
    process.env.XHCY_CODEBUDDY_HOME = path.join(fakeDir, "home");
    process.env.FAKE_CB_RECORD_FILE = recordFile;
    codebuddyProvider.resetProbeCache();
});

after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalHome === undefined) delete process.env.XHCY_CODEBUDDY_HOME;
    else process.env.XHCY_CODEBUDDY_HOME = originalHome;
    delete process.env.FAKE_CB_RECORD_FILE;
    delete process.env.FAKE_CB_VERSION;
    fs.rmSync(fakeDir, { recursive: true, force: true });
});

test("codebuddy 注册进宿主注册表且排在 opencode 之后；纯函数口径与上游一致", () => {
    assert.equal(getProvider("codebuddy"), codebuddyProvider);
    const ids = listProviders().map((provider) => provider.id);
    assert.ok(ids.indexOf("codebuddy") > ids.indexOf("opencode"));
    assert.deepEqual(codebuddyProvider.capabilities(), { stateful: true, tools: "mcp", attachments: true, contextWindow: null, context: { projectMemory: false, screenshot: true, attachmentPreland: false } });
    assert.ok(resolveCodebuddyCommand().argv?.[0].endsWith("codebuddy"));
    assert.deepEqual(
        codebuddyModelOptionsFrom({ availableModels: [{ modelId: "a", name: "A", description: "甲" }, { modelId: "b" }, { name: "无 id" }] }),
        [
            { value: "a", label: "A · 甲", group: "" },
            { value: "b", label: "b", group: "" },
        ],
    );
    assert.deepEqual(codebuddyModelOptionsFrom(null), []);
    // 双层包装：文本块里装着 JSON 内容块串时解开；普通文本与非 JSON 文本原样保留。
    assert.deepEqual(unpackToolContent([{ type: "content", content: { type: "text", text: JSON.stringify([{ type: "text", text: "内层" }]) } }]), [{ type: "text", text: "内层" }]);
    const plain = [{ type: "content", content: { type: "text", text: "普通文本" } }];
    assert.deepEqual(unpackToolContent(plain), plain);
    assert.deepEqual(unpackToolContent("不是数组"), []);
});

test("codebuddy probe 实探假 CLI 版本，登录态未探测为 null；listModels 首回合前为空", async () => {
    const status = await codebuddyProvider.probe();
    assert.equal(status.available, true);
    assert.equal(status.version, "1.4.2");
    assert.equal(status.loggedIn, null);
    assert.deepEqual(await codebuddyProvider.listModels(), []);
});

test("codebuddy send：--acp 启动参数与 quiet 设置落盘、_meta 工具名与去重、双层包装解开、usage_update 累计、权限分流", async () => {
    resetRecord();
    const { events, emit } = captureEvents();
    const result: TurnResult = await codebuddyProvider.send({ conversationId: "conv-cb-1", userText: "读一下画布" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    assert.equal(result.aborted, false);
    assert.equal(result.resumeToken, "sess-cb-1");

    const record = readRecord();
    const argv = (record.find((entry) => entry.method === "__argv")?.params || []) as unknown as string[];
    assert.ok(argv.includes("--acp"));
    const toolsAt = argv.indexOf("--tools");
    assert.equal(argv[toolsAt + 1], "mcp__xhcy-canvas");
    assert.ok(argv.includes("--append-system-prompt"));
    const settingsAt = argv.indexOf("--settings");
    assert.equal(argv[settingsAt + 1], path.join(codebuddyHomeDir(), "codebuddy-quiet-settings.json"));
    assert.deepEqual(JSON.parse(fs.readFileSync(argv[settingsAt + 1], "utf8")), { disableAllHooks: true });
    const env = record.find((entry) => entry.method === "__env")?.params || {};
    assert.equal(env.defer, "false");
    assert.equal(env.reminder, "1");
    assert.equal(env.memory, "1");
    assert.equal(env.mcpTimeout, "600000");

    const sessionNew = record.find((entry) => entry.method === "session/new");
    const mcpServers = (sessionNew?.params as { mcpServers?: Array<{ name: string; args: string[] }> })?.mcpServers || [];
    assert.equal(mcpServers.length, 1);
    assert.equal(mcpServers[0].name, "xhcy-canvas");
    assert.ok(mcpServers[0].args.includes("mcp"));

    // 权限分流：画布 MCP 工具选 allow_once，普通工具（Bash）走基类 reject_once。
    const replies = record.filter((entry) => entry.method === "__permission_reply");
    assert.deepEqual(replies.find((entry) => entry.params.id === 9001)?.params.result, { outcome: { outcome: "selected", optionId: "allow-1" } });
    assert.deepEqual(replies.find((entry) => entry.params.id === 9002)?.params.result, { outcome: { outcome: "selected", optionId: "reject-2" } });

    const items = agentEvents(events);
    assert.ok(items.every((item) => item.agent === "codebuddy"));
    // _meta 真实名替换 title 并去掉 mcp__xhcy-canvas__ 前缀；in_progress 重复帧被丢弃，started 只发一次。
    const started = items.filter((item) => item.type === "item.started").map((item) => item.item as Record<string, unknown>);
    assert.equal(started.length, 1);
    assert.equal(started[0].tool, "canvas_get_state");
    assert.deepEqual(started[0].arguments, { verbose: true });
    const completed = items.filter((item) => item.type === "item.completed").map((item) => item.item as Record<string, unknown>);
    assert.equal(completed.find((item) => item.type === "mcp_tool_call")?.result, "解开的文本");
    // usage_update 增量累计：input = 1000 - 250，cached 单列。
    const usageEvent = items.find((item) => item.type === "usage.updated");
    assert.deepEqual(usageEvent?.usage, { input_tokens: 750, output_tokens: 100, cached_input_tokens: 250 });
    const updated = items.filter((item) => item.type === "item.updated").map((item) => item.item as Record<string, unknown>);
    assert.ok(updated.some((item) => item.type === "agent_message" && item.delta === "你好"));
    const done = events.find((event) => event.type === "agent_done");
    assert.equal(done?.payload.code, 0);
    // 目录来自会话响应：label 拼了 description。
    assert.deepEqual(await codebuddyProvider.listModels(), ["cb/main", "cb/fast"]);
    assert.deepEqual(codebuddyProvider.modelOptions().map((row) => row.label), ["Main · 主力模型", "Fast"]);
});

test("codebuddy 指定模型走 session/set_model；带 resumeToken 时走 session/resume", async () => {
    resetRecord();
    const { emit } = captureEvents();
    const result = await codebuddyProvider.send({ conversationId: "conv-cb-2", userText: "继续", resumeToken: "sess-cb-1", model: "cb/fast" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    const record = readRecord();
    assert.ok(record.some((entry) => entry.method === "session/resume"));
    assert.ok(!record.some((entry) => entry.method === "session/new"));
    const setModel = record.find((entry) => entry.method === "session/set_model");
    assert.deepEqual(setModel?.params, { sessionId: "sess-cb-1", modelId: "cb/fast" });
});
