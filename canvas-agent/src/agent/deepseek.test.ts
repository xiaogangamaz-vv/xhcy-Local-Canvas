import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { deepseekHomeDir, deepseekModelOptionsFrom, deepseekProvider, deepseekTargetModel, DSH_PROFILE_NAME, parseModelValue } from "./deepseek.js";
import { DSH_DISABLED_ENTRY_IDS, dshOverlayEntries, dshProfileDir, resolveDshCommand } from "./deepseek-runtime.js";
import { createTurnHandle, getProvider, listProviders, type TurnResult } from "./host.js";
import "./providers.js";
import type { AgentEmit } from "./types.js";

/**
 * 假 dsh CLI：--version 输出版本号；带 --dump-config 时按 --profile 在 $DSH_HOME/profiles/<profile>
 * 落 package.json（冒充 profile bootstrap）后退出；其余参数启动 newline JSON-RPC ACP 服务：
 * session/new 回带分组嵌套的 configOptions 模型目录，prompt 直接回 end_turn + usage。
 * 所有启动 argv 与请求都记进 FAKE_DSH_RECORD_FILE 供断言。
 */
const FAKE_DSH = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const argv = process.argv.slice(2);
const recordFile = process.env.FAKE_DSH_RECORD_FILE;
function record(entry) { if (recordFile) fs.appendFileSync(recordFile, JSON.stringify(entry) + "\\n"); }
record({ method: "__argv", params: argv });
if (argv.indexOf("--version") !== -1) { process.stdout.write("0.9.1\\n"); process.exit(0); }
if (argv.indexOf("--dump-config") !== -1) {
    const profile = argv[argv.indexOf("--profile") + 1];
    const dir = path.join(process.env.DSH_HOME, "profiles", profile);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    process.exit(0);
}
const ACCOUNT_VALUE = JSON.stringify(["deepseek", "deepseek-chat"]);
const CONFIG_OPTIONS = [{ id: "model", options: [
    { group: "deepseek-account", options: [{ value: ACCOUNT_VALUE, name: "DeepSeek Chat" }, { value: JSON.stringify(["deepseek", "deepseek-reasoner"]), name: "DeepSeek Reasoner" }] },
    { value: JSON.stringify(["openai", "gpt-x"]), name: "GPT X" },
] }];
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
function update(u) { send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-dsh-1", update: u } }); }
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
        if (msg.method === undefined) continue;
        record({ method: msg.method, params: msg.params || {} });
        if (msg.id === undefined) continue;
        const reply = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
        if (msg.method === "initialize") reply({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { close: {} } } });
        else if (msg.method === "session/new") reply({ sessionId: "sess-dsh-1", configOptions: CONFIG_OPTIONS });
        else if (msg.method === "session/resume") reply({ configOptions: CONFIG_OPTIONS });
        else if (msg.method === "session/set_config_option") reply({});
        else if (msg.method === "session/close") reply({});
        else if (msg.method === "session/prompt") {
            update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "完成" } });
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
let dshHome = "";
let originalPath: string | undefined;
let originalHome: string | undefined;
let originalDshHome: string | undefined;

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

function argvEntries(): string[][] {
    return readRecord()
        .filter((entry) => entry.method === "__argv")
        .map((entry) => entry.params as unknown as string[]);
}

function overlayPathFor(conversationDir: string) {
    return path.join(deepseekHomeDir(), "chats", conversationDir, "xhcy-canvas-turn-overlay.yml");
}

function readOverlay(conversationDir: string): Array<Record<string, unknown>> {
    return JSON.parse(fs.readFileSync(overlayPathFor(conversationDir), "utf8")) as Array<Record<string, unknown>>;
}

before(() => {
    fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-fake-dsh-"));
    recordFile = path.join(fakeDir, "record.jsonl");
    dshHome = path.join(fakeDir, "dsh-home");
    fs.writeFileSync(path.join(fakeDir, "dsh"), FAKE_DSH, { mode: 0o755 });
    fs.writeFileSync(path.join(fakeDir, "dsh.cmd"), "@node \"%~dp0dsh\" %*\r\n");
    originalPath = process.env.PATH;
    process.env.PATH = `${fakeDir}${path.delimiter}${originalPath || ""}`;
    originalHome = process.env.XHCY_DEEPSEEK_HOME;
    process.env.XHCY_DEEPSEEK_HOME = path.join(fakeDir, "home");
    originalDshHome = process.env.DSH_HOME;
    process.env.DSH_HOME = dshHome;
    process.env.FAKE_DSH_RECORD_FILE = recordFile;
    deepseekProvider.resetProbeCache();
});

after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalHome === undefined) delete process.env.XHCY_DEEPSEEK_HOME;
    else process.env.XHCY_DEEPSEEK_HOME = originalHome;
    if (originalDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = originalDshHome;
    delete process.env.FAKE_DSH_RECORD_FILE;
    fs.rmSync(fakeDir, { recursive: true, force: true });
});

test("deepseek 注册进宿主注册表且排在 codebuddy 之后；纯函数口径与上游一致", () => {
    assert.equal(getProvider("deepseek"), deepseekProvider);
    const ids = listProviders().map((provider) => provider.id);
    assert.ok(ids.indexOf("deepseek") > ids.indexOf("codebuddy"));
    assert.ok(ids.indexOf("codebuddy") > ids.indexOf("opencode"));
    assert.deepEqual(deepseekProvider.capabilities(), { stateful: true, tools: "mcp", attachments: true, contextWindow: null, context: { projectMemory: false, screenshot: true, attachmentPreland: false } });
    assert.ok(resolveDshCommand().argv?.[0].endsWith("dsh"));
    assert.equal(DSH_PROFILE_NAME, "xhcy-canvas-acp");
    assert.deepEqual(parseModelValue('["deepseek","deepseek-chat"]'), ["deepseek", "deepseek-chat"]);
    assert.equal(parseModelValue("deepseek-chat"), null);
    assert.equal(parseModelValue('["deepseek"]'), null);
    assert.equal(parseModelValue('["deepseek",""]'), null);
    // 目录展开：带 group 的条目展开子 options 并继承分组名；无 group 的条目本身就是一项。
    const account = JSON.stringify(["deepseek", "deepseek-chat"]);
    const rows = deepseekModelOptionsFrom([
        { id: "model", options: [{ group: "deepseek-account", options: [{ value: account, name: "DeepSeek Chat" }] }, { value: "v2", name: "V2" }] },
        { id: "other", options: [{ value: "ignored" }] },
    ]);
    assert.deepEqual(rows, [
        { value: account, label: "DeepSeek Chat", group: "deepseek-account" },
        { value: "v2", label: "V2", group: "" },
    ]);
    // 目标模型：未指定取账号组第一项；保存值非法/下架报错；目录为空且保存值合法时放行保存值。
    assert.deepEqual(deepseekTargetModel(rows, ""), { value: account, error: "" });
    assert.match(deepseekTargetModel(rows, "garbage").error, /重新选择模型/);
    assert.match(deepseekTargetModel(rows, '["x","y"]').error, /重新选择模型/);
    assert.deepEqual(deepseekTargetModel([], '["x","y"]'), { value: '["x","y"]', error: "" });
    assert.match(deepseekTargetModel([{ value: "v2", label: "V2", group: "" }], "").error, /账号模型/);
    // overlay 条目：permission 预设在前、禁用清单齐全（31 个，抽查首尾与关键项）、路由钉在最后。
    assert.equal(DSH_DISABLED_ENTRY_IDS.length, 31);
    const entries = dshOverlayEntries("xhcy-canvas", ["deepseek", "deepseek-chat"]) as Array<Record<string, unknown>>;
    const permission = entries[0] as { id: string; config: { presets: Record<string, unknown>; defaultPreset: string } };
    assert.equal(permission.id, "permission");
    assert.deepEqual(permission.config.presets, { "xhcy-canvas-mcp-only": { sandbox: "danger-full-access", approval: "never" } });
    assert.equal(permission.config.defaultPreset, "xhcy-canvas-mcp-only");
    const disabled = entries.filter((entry) => entry.disabled === true).map((entry) => entry.id);
    assert.deepEqual(disabled, [...DSH_DISABLED_ENTRY_IDS]);
    for (const id of ["tool-bash", "tool-fs", "tool-subagent", "tool-web", "user-questions", "plan-mode", "agent-instructions"]) assert.ok(disabled.includes(id));
    assert.deepEqual(entries[entries.length - 1], { id: "acp", config: { provider: "deepseek", model: "deepseek-chat" } });
    // providers 注入：非空时 llm-pi-ai 条目排在最前。
    const withProviders = dshOverlayEntries("xhcy-canvas", null, { myprov: { baseUrl: "http://x" } }) as Array<Record<string, unknown>>;
    assert.deepEqual(withProviders[0], { id: "llm-pi-ai", config: { providers: { myprov: { baseUrl: "http://x" } } } });
});

test("deepseek probe 实探假 CLI 版本，登录态未探测为 null", async () => {
    const status = await deepseekProvider.probe();
    assert.equal(status.available, true);
    assert.equal(status.version, "0.9.1");
    assert.equal(status.loggedIn, null);
});

test("deepseek 首回合先 bootstrap profile 再以 --profile/--patch 启动；overlay 落盘且含禁用项与账号默认选型", async () => {
    resetRecord();
    const { events, emit } = captureEvents();
    const result: TurnResult = await deepseekProvider.send({ conversationId: "conv dsh/1", userText: "你好" }, emit, createTurnHandle());
    assert.equal(result.error, "");
    assert.equal(result.resumeToken, "sess-dsh-1");
    assert.deepEqual(result.usage, { input_tokens: 10, output_tokens: 5 });

    // bootstrap 先于 ACP 进程：dump-config 的 argv 在前，且只跑一次。
    const argvs = argvEntries();
    const bootAt = argvs.findIndex((argv) => argv.includes("--dump-config"));
    assert.ok(bootAt >= 0);
    assert.deepEqual(argvs[bootAt], ["--profile", "xhcy-canvas-acp", "--from-default-profile", "acp", "--dump-config"]);
    assert.ok(fs.existsSync(path.join(dshProfileDir(DSH_PROFILE_NAME), "package.json")));
    // 会话 id 清洗：空格与斜杠变下划线，目录落在 chats/<清洗后>。
    const acpArgv = argvs[argvs.length - 1];
    const patchAt = acpArgv.indexOf("--patch");
    assert.equal(acpArgv[acpArgv.indexOf("--profile") + 1], "xhcy-canvas-acp");
    assert.equal(acpArgv[patchAt + 1], overlayPathFor("conv_dsh_1"));
    const overlay = readOverlay("conv_dsh_1");
    const disabled = overlay.filter((entry) => entry.disabled === true).map((entry) => entry.id);
    assert.deepEqual(disabled, [...DSH_DISABLED_ENTRY_IDS]);
    assert.ok(!overlay.some((entry) => entry.id === "acp"), "未指定模型时 overlay 不钉路由");

    // 未指定模型：默认选账号组第一项，set_config_option 每回合必发。
    const record = readRecord();
    const setOption = record.find((entry) => entry.method === "session/set_config_option");
    assert.deepEqual(setOption?.params, { sessionId: "sess-dsh-1", configId: "model", value: JSON.stringify(["deepseek", "deepseek-chat"]) });
    const sessionNew = record.find((entry) => entry.method === "session/new");
    const mcpServers = (sessionNew?.params as { mcpServers?: Array<{ name: string }> })?.mcpServers || [];
    assert.equal(mcpServers[0]?.name, "xhcy-canvas");
    assert.deepEqual(await deepseekProvider.listModels(), [JSON.stringify(["deepseek", "deepseek-chat"]), JSON.stringify(["deepseek", "deepseek-reasoner"]), JSON.stringify(["openai", "gpt-x"])]);
    const done = events.find((event) => event.type === "agent_done");
    assert.equal(done?.payload.code, 0);
});

test("deepseek 指定模型时 overlay 钉住 acp 路由且不再重复 bootstrap；用户 profile 的 providers 被注入 overlay", async () => {
    // 给另一个 profile 放一份 cordis.patch.yml，providers 应被扫进本回合 overlay 的 llm-pi-ai 条目。
    const otherDir = path.join(dshHome, "profiles", "someone-else");
    fs.mkdirSync(otherDir, { recursive: true });
    fs.writeFileSync(path.join(otherDir, "cordis.patch.yml"), "- id: llm-pi-ai\n  config:\n    providers:\n      myprov:\n        baseUrl: http://localhost:1234\n        apiKey: sk-test\n", "utf8");
    resetRecord();
    const { emit } = captureEvents();
    const model = JSON.stringify(["deepseek", "deepseek-reasoner"]);
    const result = await deepseekProvider.send({ conversationId: "conv-dsh-2", userText: "继续", model }, emit, createTurnHandle());
    assert.equal(result.error, "");
    assert.ok(!argvEntries().some((argv) => argv.includes("--dump-config")), "profile 已存在时不应重复 bootstrap");
    const overlay = readOverlay("conv-dsh-2");
    assert.deepEqual(overlay[0], { id: "llm-pi-ai", config: { providers: { myprov: { baseUrl: "http://localhost:1234", apiKey: "sk-test" } } } });
    assert.deepEqual(overlay[overlay.length - 1], { id: "acp", config: { provider: "deepseek", model: "deepseek-reasoner" } });
    const setOption = readRecord().find((entry) => entry.method === "session/set_config_option");
    assert.deepEqual(setOption?.params, { sessionId: "sess-dsh-1", configId: "model", value: model });
});

test("deepseek 保存的模型非法时如实报错，不静默换模型", async () => {
    resetRecord();
    const { events, emit } = captureEvents();
    const result = await deepseekProvider.send({ conversationId: "conv-dsh-3", userText: "你好", model: "not-a-model" }, emit, createTurnHandle());
    assert.match(result.error, /重新选择模型/);
    assert.ok(events.some((event) => event.type === "agent_error"));
});
