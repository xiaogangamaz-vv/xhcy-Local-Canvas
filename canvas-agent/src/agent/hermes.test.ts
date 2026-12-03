import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { AGENT_PROMPT, CONFIG_DIR } from "../config.js";
import { createTurnHandle, getProvider, listProviders, type TurnResult } from "./host.js";
import { HERMES_PREAMBLE, HERMES_SESSION_PREAMBLE, HermesProvider, hermesArgs, hermesChatCwdPath, hermesProvider, hermesSettingsFrom, hermesTunnel, resolveHermesCommand } from "./hermes.js";
import "./providers.js";
import type { AgentEmit } from "./types.js";

/**
 * 假 ACP 服务器（同时冒充 hermes 与 ssh 两个可执行文件，同一脚本按 argv 区分）：
 * argv 里含 --version（本地直跑或远程 sh -lc 串里）时输出版本号退出；其余情况启动
 * newline JSON-RPC 服务：应答 initialize/session/new|resume/set_model/close，
 * prompt 时推一条正文 update 后回 end_turn + usage。所有 argv 与请求逐行记进
 * FAKE_ACP_RECORD_FILE 供断言。远程模式下进程就是 ssh 本身（argv 带 -T/-R 与 sh -lc 串）。
 */
const FAKE_ACP = `#!/usr/bin/env node
const fs = require("fs");
const argv = process.argv.slice(2);
const recordFile = process.env.FAKE_ACP_RECORD_FILE;
function record(entry) { if (recordFile) fs.appendFileSync(recordFile, JSON.stringify(entry) + "\\n"); }
record({ method: "__argv", params: argv });
if (argv.join(" ").indexOf("--version") !== -1) { process.stdout.write((process.env.FAKE_ACP_VERSION || "0.9.0") + "\\n"); process.exit(0); }
const MODELS = { currentModelId: "openai:gpt-main", availableModels: [{ modelId: "openai:gpt-main", name: "GPT Main" }, { modelId: "openai:gpt-fast", name: "GPT Fast" }] };
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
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
        if (msg.method === undefined || msg.id === undefined) continue;
        record({ method: msg.method, params: msg.params || {} });
        const reply = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
        if (msg.method === "initialize") reply({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { close: {} } } });
        else if (msg.method === "session/new") reply({ sessionId: "sess-hermes-1", models: MODELS });
        else if (msg.method === "session/resume") reply({ models: MODELS });
        else if (msg.method === "session/set_model") reply({});
        else if (msg.method === "session/close") reply({});
        else if (msg.method === "session/prompt") {
            send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-hermes-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "远程你好" } } } });
            reply({ stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } });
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

function localProvider(profile = "") {
    return new HermesProvider({ settings: () => ({ sshHost: "", profile }) });
}

before(() => {
    fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-fake-hermes-"));
    recordFile = path.join(fakeDir, "record.jsonl");
    for (const name of ["hermes", "ssh"]) {
        fs.writeFileSync(path.join(fakeDir, name), FAKE_ACP, { mode: 0o755 });
        fs.writeFileSync(path.join(fakeDir, `${name}.cmd`), "@node \"%~dp0fake\" %*\r\n");
    }
    originalPath = process.env.PATH;
    process.env.PATH = `${fakeDir}${path.delimiter}${originalPath || ""}`;
    process.env.FAKE_ACP_RECORD_FILE = recordFile;
});

after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    delete process.env.FAKE_ACP_RECORD_FILE;
    delete process.env.FAKE_ACP_VERSION;
    fs.rmSync(fakeDir, { recursive: true, force: true });
    for (const conv of ["conv-hermes-1", "conv-hermes-2", "conv-hermes-remote"]) fs.rmSync(path.join(CONFIG_DIR, "chats", conv), { recursive: true, force: true });
});

test("hermes 注册进宿主注册表，排在 opencode 之后、antigravity 之前；纯函数口径与上游一致", () => {
    assert.equal(getProvider("hermes"), hermesProvider);
    const ids = listProviders().map((provider) => provider.id);
    assert.ok(ids.indexOf("hermes") > ids.indexOf("opencode"));
    assert.ok(ids.indexOf("hermes") < ids.indexOf("antigravity"));
    assert.deepEqual(hermesProvider.capabilities(), { stateful: true, tools: "mcp", attachments: true, contextWindow: null, context: { projectMemory: false, screenshot: true, attachmentPreland: false } });

    // 配置解析：未配置即本地模式；sshUser 拼到未含 @ 的 host 前面；已含 @ 时不拼。
    assert.deepEqual(hermesSettingsFrom({}), { sshHost: "", profile: "" });
    assert.deepEqual(hermesSettingsFrom({ hermes: { sshHost: "example.com", sshUser: "ubuntu", profile: "work" } }), { sshHost: "ubuntu@example.com", profile: "work" });
    assert.deepEqual(hermesSettingsFrom({ hermes: { sshHost: "ubuntu@example.com", sshUser: "other" } }), { sshHost: "ubuntu@example.com", profile: "" });
    assert.deepEqual(hermesSettingsFrom(null), { sshHost: "", profile: "" });

    assert.deepEqual(hermesArgs("", "acp"), ["acp"]);
    assert.deepEqual(hermesArgs("work", "acp"), ["-p", "work", "acp"]);

    // 命令解析：非法 profile / 非法 SSH 主机先报；远程走 ssh；本地走 hermes。
    const badProfile = resolveHermesCommand({ sshHost: "", profile: "Bad Name" });
    assert.equal(badProfile.argv, null);
    assert.match(badProfile.reason, /不合法/);
    const badHost = resolveHermesCommand({ sshHost: "-oProxyCommand=x", profile: "" });
    assert.equal(badHost.argv, null);
    assert.match(badHost.reason, /不能以 - 开头/);
    const remote = resolveHermesCommand({ sshHost: "ubuntu@example.com", profile: "" });
    assert.ok(remote.argv?.[0].endsWith("ssh"));
    assert.equal(remote.argv?.[1], "ubuntu@example.com");
    const local = resolveHermesCommand({ sshHost: "", profile: "" });
    assert.ok(local.argv?.[0].endsWith("hermes"));

    // 隧道：转发端点端口到远程端口，远程可见地址改写为 127.0.0.1:<远程端口>。
    const tunnel = hermesTunnel("http://127.0.0.1:17371", 23456);
    assert.deepEqual(tunnel.forward, ["-o", "ExitOnForwardFailure=yes", "-R", "23456:127.0.0.1:17371"]);
    assert.equal(tunnel.url, "http://127.0.0.1:23456");
    assert.deepEqual(hermesTunnel("", 23456), { forward: [], url: "" });

    // 会话工作目录：非法字符消毒 + chats 子目录。
    assert.equal(hermesChatCwdPath("/home-x", "a/b c"), path.join("/home-x", "chats", "a_b_c"));
    assert.equal(hermesChatCwdPath("/home-x", ""), path.join("/home-x", "chats", "default"));
});

test("hermes 本地模式：probe 实探版本；send 全链路（stdio MCP、新会话前导、usage、目录）", async () => {
    process.env.FAKE_ACP_MODE = "basic";
    const provider = localProvider();
    const status = await provider.probe();
    assert.equal(status.available, true);
    assert.equal(status.version, "0.9.0");
    assert.deepEqual(await provider.listModels(), []);

    resetRecord();
    const { events, emit } = captureEvents();
    const result: TurnResult = await provider.send({ conversationId: "conv-hermes-1", userText: "看看画布" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    assert.equal(result.aborted, false);
    assert.equal(result.resumeToken, "sess-hermes-1");
    assert.deepEqual(result.usage, { input_tokens: 10, output_tokens: 5 });

    const record = readRecord();
    const argv = (record.find((entry) => entry.method === "__argv")?.params || []) as unknown as string[];
    assert.deepEqual(argv.slice(-1), ["acp"]);
    const sessionNew = record.find((entry) => entry.method === "session/new");
    const mcpServers = (sessionNew?.params as { mcpServers?: Array<{ name: string; command: string; args: string[] }> })?.mcpServers || [];
    assert.equal(mcpServers.length, 1);
    assert.equal(mcpServers[0].name, "xhcy-canvas");
    assert.ok(mcpServers[0].args.includes("mcp"));
    assert.equal((sessionNew?.params as { cwd?: string })?.cwd, hermesChatCwdPath(CONFIG_DIR, "conv-hermes-1"));
    const prompt = record.find((entry) => entry.method === "session/prompt");
    const blocks = (prompt?.params as { prompt?: Array<{ type: string; text?: string }> })?.prompt || [];
    assert.equal(blocks.length, 2);
    // 新会话前导 = 操作前导在前 + AGENT_PROMPT 通用指令全文在后，通用指令确定性进会话。
    assert.equal(blocks[0].text, HERMES_SESSION_PREAMBLE);
    assert.ok(blocks[0].text?.startsWith(HERMES_PREAMBLE));
    assert.ok(blocks[0].text?.endsWith(AGENT_PROMPT));
    assert.equal(blocks[1].text, "看看画布");
    const deltas = events.filter((event) => event.type === "agent_event").map((event) => (event.payload.item as Record<string, unknown>)?.delta);
    assert.ok(deltas.includes("远程你好"));
    assert.deepEqual(await provider.listModels(), ["openai:gpt-main", "openai:gpt-fast"]);
    assert.deepEqual(provider.modelOptions().map((row) => row.group), ["openai", "openai"]);
});

test("hermes 选模型：set_model 之后必须再 session/resume；带 resumeToken 的回合不再插入前导", async () => {
    resetRecord();
    const provider = localProvider();
    const { emit } = captureEvents();
    const result = await provider.send({ conversationId: "conv-hermes-2", userText: "继续", resumeToken: "sess-hermes-1", model: "openai:gpt-fast" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    const record = readRecord();
    const methods = record.map((entry) => entry.method);
    const setModelAt = methods.indexOf("session/set_model");
    assert.ok(setModelAt > -1);
    assert.ok(methods.indexOf("session/resume", setModelAt) > setModelAt, "set_model 后应再 resume 一次");
    const prompt = record.find((entry) => entry.method === "session/prompt");
    const blocks = (prompt?.params as { prompt?: Array<{ text?: string }> })?.prompt || [];
    assert.deepEqual(blocks, [{ type: "text", text: "继续" }]);
});

test("hermes profile：-p 前置到 acp 与 --version 两条命令", async () => {
    const provider = localProvider("work");
    resetRecord();
    const status = await provider.probe();
    assert.equal(status.available, true);
    const versionArgv = (readRecord().find((entry) => entry.method === "__argv")?.params || []) as unknown as string[];
    assert.deepEqual(versionArgv.slice(-3), ["-p", "work", "--version"]);
    resetRecord();
    const { emit } = captureEvents();
    const result = await provider.send({ conversationId: "conv-hermes-1", userText: "hi" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    const argv = (readRecord().find((entry) => entry.method === "__argv")?.params || []) as unknown as string[];
    assert.deepEqual(argv.slice(-3), ["-p", "work", "acp"]);
});

test("hermes 远程模式：配置解析走 ssh 分支；未配置 sshHost 时回退本地（同上本地用例）；远程 send 的 ssh argv 带 -T 与 -R 隧道，mcpServers 为隧道 http 地址", async () => {
    // 未配置远程 → 回退本地：settings 为空时命令解析落到本机 hermes（已由纯函数用例覆盖），
    // 这里再验证远程 provider 的 argv 结构与会话参数。
    const provider = new HermesProvider({
        settings: () => ({ sshHost: "ubuntu@remote.example", profile: "" }),
        mcpEndpoint: () => "http://127.0.0.1:17371/mcp",
        tunnelPort: () => 23456,
        token: () => "test-token",
    });
    resetRecord();
    const { emit } = captureEvents();
    const result: TurnResult = await provider.send({ conversationId: "conv-hermes-remote", userText: "远程干活" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    assert.equal(result.resumeToken, "sess-hermes-1");
    const record = readRecord();
    const argv = (record.find((entry) => entry.method === "__argv")?.params || []) as unknown as string[];
    assert.ok(argv.includes("-T"));
    assert.ok(argv.includes("BatchMode=yes"));
    assert.ok(argv.includes("-R"));
    assert.ok(argv.includes("23456:127.0.0.1:17371"));
    assert.ok(argv.some((arg) => arg.includes("exec hermes") && arg.includes("acp")));
    const sessionNew = record.find((entry) => entry.method === "session/new");
    assert.equal((sessionNew?.params as { cwd?: string })?.cwd, ".");
    assert.deepEqual((sessionNew?.params as { mcpServers?: unknown })?.mcpServers, [{ type: "http", name: "xhcy-canvas", url: "http://127.0.0.1:23456/mcp", headers: [{ name: "x-canvas-agent-token", value: "test-token" }] }]);
});
