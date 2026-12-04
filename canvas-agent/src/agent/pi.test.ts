import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AGENT_PROMPT } from "../config.js";
import { createTurnHandle, getProvider, listProviders, type TurnResult } from "./host.js";
import { classifyPiError, createPiProvider, nodeVersionSatisfies, piPromptImages, piProvider, type PiDeps } from "./pi.js";
import { buildProjectMemoryInjection, ProjectMemoryStore } from "./project-memory.js";
import "./providers.js";
import type { AgentEmit } from "./types.js";

/**
 * Pi provider 测试：注入假 Pi 模块（与 spike 验证过的 SDK 形状同构：ModelRuntime / SessionManager /
 * DefaultResourceLoader / createAgentSession），不触真实 Pi 包与真实模型——证据等级 B（协议级），
 * 与其他 provider 的假 CLI/假 ACP 测试同口径。假会话在 prompt 里按脚本发事件，并可按名调用
 * createAgentSession 收到的 customTools，验证画布工具桥确实落到 deps.callTool。
 */

type FakeModel = { provider: string; id: string };

type FakeSessionHooks = {
    /** prompt 执行脚本：拿到发事件函数与本轮 customTools 后自行编排。 */
    onPrompt?: (ctx: { emitEvent: (event: Record<string, unknown>) => void; tools: Array<{ name: string; execute: (id: string, params: unknown) => Promise<unknown> }>; text: string }) => Promise<void>;
};

function fakePiDeps(overrides: Partial<PiDeps> & { models?: FakeModel[]; hooks?: FakeSessionHooks; loadError?: Error } = {}) {
    const record = {
        sessionManagerCalls: [] as Array<{ kind: "create" | "open"; args: unknown[] }>,
        loaderOptions: [] as Array<Record<string, unknown>>,
        sessionOptions: [] as Array<Record<string, unknown>>,
        toolCalls: [] as Array<{ name: string; input: unknown }>,
        prompts: [] as Array<{ text: string; options: unknown }>,
        aborts: 0,
    };
    const models = overrides.models ?? [{ provider: "stub", id: "stub-model" }];
    const loadModule: PiDeps["loadModule"] = async () => {
        if (overrides.loadError) throw overrides.loadError;
        return {
            VERSION: "0.85.1",
            getAgentDir: () => "/tmp/fake-pi-agent",
            ModelRuntime: {
                create: async () => ({
                    getAvailable: async () => models,
                    getModel: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
                }),
            },
            SessionManager: {
                create: (...args: unknown[]) => {
                    record.sessionManagerCalls.push({ kind: "create", args });
                    return { getSessionFile: () => "/tmp/fake-pi-sessions/session-1.jsonl" };
                },
                open: (...args: unknown[]) => {
                    record.sessionManagerCalls.push({ kind: "open", args });
                    return { getSessionFile: () => String(args[0]) };
                },
            },
            DefaultResourceLoader: class {
                constructor(options: Record<string, unknown>) {
                    record.loaderOptions.push(options);
                }
                async reload() {}
            },
            createAgentSession: async (options: Record<string, unknown>) => {
                record.sessionOptions.push(options);
                const tools = options.customTools as Array<{ name: string; execute: (id: string, params: unknown) => Promise<unknown> }>;
                let listener: ((event: never) => void) | null = null;
                const session = {
                    sessionId: "fake-session-1",
                    subscribe(fn: (event: never) => void) {
                        listener = fn;
                        return () => {
                            listener = null;
                        };
                    },
                    async prompt(text: string, options?: unknown) {
                        record.prompts.push({ text, options });
                        const emitEvent = (event: Record<string, unknown>) => listener?.(event as never);
                        if (overrides.hooks?.onPrompt) await overrides.hooks.onPrompt({ emitEvent, tools, text });
                    },
                    async abort() {
                        record.aborts += 1;
                    },
                    dispose() {},
                };
                return { session };
            },
        } as unknown as Awaited<ReturnType<PiDeps["loadModule"]>>;
    };
    const deps: PiDeps = {
        loadModule,
        nodeVersion: () => "v24.0.0",
        callTool: async (name, input) => {
            record.toolCalls.push({ name, input });
            return { echoed: name };
        },
        sessionsDir: () => "/tmp/fake-pi-sessions",
        ...overrides,
    };
    // overrides 里的 PiDeps 同名字段（nodeVersion/loadModule 等）经末尾展开覆盖默认组装值；
    // models/hooks/loadError 是假模块的额外维度，只被上面的 loadModule 闭包读取。
    return { deps, record };
}

function collectEvents() {
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const emit: AgentEmit = (type, payload) => events.push({ type, payload: payload as Record<string, unknown> });
    return { events, emit };
}

test("nodeVersionSatisfies 按数值比较版本，解析不出按不满足", () => {
    assert.equal(nodeVersionSatisfies("v22.19.0"), true);
    assert.equal(nodeVersionSatisfies("v22.19.1"), true);
    assert.equal(nodeVersionSatisfies("v22.18.9"), false);
    assert.equal(nodeVersionSatisfies("v24.22.1"), true);
    assert.equal(nodeVersionSatisfies("v18.19.0"), false);
    assert.equal(nodeVersionSatisfies("garbage"), false);
    assert.equal(nodeVersionSatisfies(""), false);
});

test("classifyPiError 只认明确字样", () => {
    assert.equal(classifyPiError("401 Unauthorized"), "AUTH_REQUIRED");
    assert.equal(classifyPiError("Invalid API key provided"), "AUTH_REQUIRED");
    assert.equal(classifyPiError("request timeout after 30s"), "UPSTREAM_TIMEOUT");
    assert.equal(classifyPiError("fetch failed: ECONNREFUSED"), "UPSTREAM_ERROR");
    assert.equal(classifyPiError("something odd happened"), undefined);
});

test("piPromptImages 只转图片 dataUrl，其余附件忽略", () => {
    const images = piPromptImages([
        { name: "a.png", type: "image/png", dataUrl: "data:image/png;base64,QUJD" },
        { name: "b.txt", type: "text/plain", dataUrl: "data:text/plain;base64,QUJD" },
        { name: "c.png", type: "image/png" },
    ]);
    assert.deepEqual(images, [{ type: "image", data: "QUJD", mimeType: "image/png" }]);
    assert.deepEqual(piPromptImages(undefined), []);
});

test("probe：宿主 Node 低于 22.19 时报不可用且带中文原因，不加载 Pi 包", async () => {
    let loaded = false;
    const { deps } = fakePiDeps({
        nodeVersion: () => "v18.19.0",
        loadModule: async () => {
            loaded = true;
            throw new Error("should not be called");
        },
    });
    const provider = createPiProvider(deps);
    const status = await provider.probe();
    assert.equal(status.available, false);
    assert.equal(loaded, false);
    assert.match(status.detail || "", /22\.19\.0/);
    assert.match(status.detail || "", /其他运行时不受影响/);
});

test("probe：Pi 包加载失败报不可用并带原文", async () => {
    const { deps } = fakePiDeps({ loadError: new Error("Cannot find package") });
    const status = await createPiProvider(deps).probe();
    assert.equal(status.available, false);
    assert.match(status.detail || "", /Cannot find package/);
});

test("probe 与 listModels：无模型时 loggedIn=false，有模型时如实列出", async () => {
    const empty = fakePiDeps({ models: [] });
    const emptyProvider = createPiProvider(empty.deps);
    const emptyStatus = await emptyProvider.probe();
    assert.equal(emptyStatus.available, true);
    assert.equal(emptyStatus.loggedIn, false);
    assert.deepEqual(await emptyProvider.listModels(), []);

    const ready = fakePiDeps({ models: [{ provider: "stub", id: "stub-model" }, { provider: "stub", id: "stub-2" }] });
    const readyProvider = createPiProvider(ready.deps);
    const readyStatus = await readyProvider.probe();
    assert.equal(readyStatus.available, true);
    assert.equal(readyStatus.loggedIn, true);
    assert.equal(readyStatus.version, "0.85.1");
    assert.match(readyStatus.detail || "", /未附 LICENSE 文件/);
    assert.deepEqual(await readyProvider.listModels(), ["stub/stub-model", "stub/stub-2"]);
});

test("send：一轮完整回合——事件归一、工具桥落到 callTool、AGENT_PROMPT 走 appendSystemPrompt、回执带 resumeToken 与 usage", async () => {
    const { deps, record } = fakePiDeps({
        hooks: {
            onPrompt: async ({ emitEvent, tools }) => {
                emitEvent({ type: "message_start", message: { role: "assistant" } });
                emitEvent({ type: "message_update", message: { role: "assistant" }, assistantMessageEvent: { type: "thinking_delta", delta: "想" } });
                emitEvent({ type: "message_update", message: { role: "assistant" }, assistantMessageEvent: { type: "text_delta", delta: "你好" } });
                const tool = tools.find((item) => item.name === "canvas_get_state");
                assert.ok(tool, "customTools 应包含画布工具");
                emitEvent({ type: "tool_execution_start", toolCallId: "call-1", toolName: "canvas_get_state", args: {} });
                const result = (await tool.execute("call-1", {})) as { content: Array<{ text: string }> };
                emitEvent({ type: "tool_execution_end", toolCallId: "call-1", toolName: "canvas_get_state", result, isError: false });
                emitEvent({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "你好，已读取画布" }], usage: { input: 120, output: 30, cacheRead: 40 }, stopReason: "stop" } });
            },
        },
    });
    const provider = createPiProvider(deps);
    const { events, emit } = collectEvents();
    const result: TurnResult = await provider.send({ conversationId: "conv-1", userText: "看看画布" }, emit, createTurnHandle());

    assert.equal(result.error, "");
    assert.equal(result.aborted, false);
    assert.equal(result.resumeToken, "/tmp/fake-pi-sessions/session-1.jsonl");
    assert.deepEqual(result.usage, { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 40 });
    // 工具桥：execute 落到 deps.callTool，且工具结果文本回给模型。
    assert.deepEqual(record.toolCalls, [{ name: "canvas_get_state", input: {} }]);
    // 指令下发：DefaultResourceLoader 的 appendSystemPrompt 恰为 AGENT_PROMPT 全文。
    assert.equal(record.loaderOptions.length, 1);
    assert.deepEqual(record.loaderOptions[0].appendSystemPrompt, [AGENT_PROMPT]);
    // 会话形态：关掉 Pi 内置工具、只留 customTools（spike 同形）。
    assert.equal(record.sessionOptions[0].noTools, "builtin");
    assert.equal(record.sessionManagerCalls[0].kind, "create");
    // 事件方言：与 Claude/ACP 同形的 item.updated/item.started/item.completed + usage.updated + agent_done。
    const agentEvents = events.filter((event) => event.type === "agent_event").map((event) => event.payload);
    assert.deepEqual(
        agentEvents.map((payload) => `${payload.type}:${(payload.item as Record<string, unknown> | undefined)?.type || ""}`),
        ["item.updated:reasoning", "item.updated:agent_message", "item.started:mcp_tool_call", "item.completed:mcp_tool_call", "item.completed:agent_message", "usage.updated:"],
    );
    const started = agentEvents[2].item as Record<string, unknown>;
    assert.equal(started.tool, "canvas_get_state");
    const toolDone = agentEvents[3].item as Record<string, unknown>;
    assert.match(String(toolDone.result), /echoed/);
    const done = events.find((event) => event.type === "agent_done");
    assert.deepEqual(done?.payload, { agent: "pi", code: 0 });
});

test("send：带 projectId 且项目有记忆条目时，共享注入段作为 appendSystemPrompt 第二段追加（B4-a）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-project-memory-"));
    try {
        const store = new ProjectMemoryStore(dir);
        store.upsert("proj-pi", "卖点库", "卖点一：静音 22dB");
        const expected = buildProjectMemoryInjection(store, "proj-pi");
        assert.ok(expected, "造数后共享 helper 应产出注入段");
        const { deps, record } = fakePiDeps({ hooks: { onPrompt: async () => {} }, projectMemoryStore: store });
        const provider = createPiProvider(deps);
        const { emit } = collectEvents();
        const result = await provider.send({ conversationId: "conv-pm-1", userText: "继续", projectId: "proj-pi" }, emit, createTurnHandle());
        assert.equal(result.error, "");
        assert.equal(record.loaderOptions.length, 1);
        // 第一段仍是 AGENT_PROMPT 全文，第二段与共享 helper 的输出逐字一致（双份对账：不另写一份注入文本）。
        assert.deepEqual(record.loaderOptions[0].appendSystemPrompt, [AGENT_PROMPT, expected]);
        assert.match(expected, /卖点一：静音 22dB/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("send：无记忆条目或无 projectId 时 appendSystemPrompt 仍恰为 AGENT_PROMPT（B4-a 不改变旧行为）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-project-memory-empty-"));
    try {
        const store = new ProjectMemoryStore(dir);
        store.upsert("other-project", "卖点库", "别人的条目");
        // 有 projectId 但该项目无条目 → 不注入。
        const noEntries = fakePiDeps({ hooks: { onPrompt: async () => {} }, projectMemoryStore: store });
        await createPiProvider(noEntries.deps).send({ conversationId: "conv-pm-2", userText: "hi", projectId: "proj-pi" }, collectEvents().emit, createTurnHandle());
        assert.deepEqual(noEntries.record.loaderOptions[0].appendSystemPrompt, [AGENT_PROMPT]);
        // 无 projectId（即使 store 里有别的项目的条目）→ 不注入。
        const noProject = fakePiDeps({ hooks: { onPrompt: async () => {} }, projectMemoryStore: store });
        await createPiProvider(noProject.deps).send({ conversationId: "conv-pm-3", userText: "hi" }, collectEvents().emit, createTurnHandle());
        assert.deepEqual(noProject.record.loaderOptions[0].appendSystemPrompt, [AGENT_PROMPT]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("send：带 resumeToken 时用 SessionManager.open 续接同一会话文件", async () => {
    const { deps, record } = fakePiDeps({ hooks: { onPrompt: async () => {} } });
    const provider = createPiProvider(deps);
    const { emit } = collectEvents();
    const result = await provider.send({ conversationId: "conv-2", userText: "继续", resumeToken: "/tmp/fake-pi-sessions/session-9.jsonl" }, emit, createTurnHandle());
    assert.equal(record.sessionManagerCalls[0].kind, "open");
    assert.deepEqual(record.sessionManagerCalls[0].args, ["/tmp/fake-pi-sessions/session-9.jsonl"]);
    assert.equal(result.resumeToken, "/tmp/fake-pi-sessions/session-9.jsonl");
});

test("send：附件图片经 prompt 的 images 入参下发", async () => {
    const { deps, record } = fakePiDeps({ hooks: { onPrompt: async () => {} } });
    const provider = createPiProvider(deps);
    const { emit } = collectEvents();
    const result = await provider.send(
        { conversationId: "conv-3", userText: "看图", attachments: [{ name: "a.png", type: "image/png", dataUrl: "data:image/png;base64,QUJD" }] },
        emit,
        createTurnHandle(),
    );
    assert.equal(result.error, "");
    assert.deepEqual(record.prompts, [{ text: "看图", options: { images: [{ type: "image", data: "QUJD", mimeType: "image/png" }] } }]);
});

test("send：模型报错（stopReason=error）归一为 TurnResult 并带错误码与 agent_error", async () => {
    const { deps } = fakePiDeps({
        hooks: {
            onPrompt: async ({ emitEvent }) => {
                emitEvent({ type: "message_start", message: { role: "assistant" } });
                emitEvent({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "401 Unauthorized: invalid api key" } });
            },
        },
    });
    const provider = createPiProvider(deps);
    const { events, emit } = collectEvents();
    const result = await provider.send({ conversationId: "conv-4", userText: "hi" }, emit, createTurnHandle());
    assert.equal(result.aborted, false);
    assert.match(result.error, /401/);
    assert.equal(result.code, "AUTH_REQUIRED");
    const agentError = events.find((event) => event.type === "agent_error");
    assert.deepEqual(agentError?.payload, { message: "401 Unauthorized: invalid api key", code: "AUTH_REQUIRED" });
});

test("send：无可用模型时以 AUTH_REQUIRED 收口并给出配置引导", async () => {
    const { deps } = fakePiDeps({ models: [] });
    const provider = createPiProvider(deps);
    const { events, emit } = collectEvents();
    const result = await provider.send({ conversationId: "conv-5", userText: "hi" }, emit, createTurnHandle());
    assert.equal(result.code, "AUTH_REQUIRED");
    assert.match(result.error, /未检测到可用模型/);
    assert.ok(events.some((event) => event.type === "agent_error"));
});

test("stop：置 stopRequested 并调在途会话的 abort，回合以 ABORTED 收口", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const { deps, record } = fakePiDeps({
        hooks: {
            onPrompt: async ({ emitEvent }) => {
                await gate;
                emitEvent({ type: "message_end", message: { role: "assistant", content: [], stopReason: "aborted" } });
            },
        },
    });
    const provider = createPiProvider(deps);
    const { emit } = collectEvents();
    const handle = createTurnHandle();
    const pending = provider.send({ conversationId: "conv-6", userText: "长任务" }, emit, handle);
    // 等会话建好（createAgentSession 已调用）再停。
    await new Promise((resolve) => setTimeout(resolve, 10));
    await provider.stop(handle);
    assert.equal(handle.stopRequested, true);
    assert.equal(record.aborts, 1);
    release?.();
    const result = await pending;
    assert.equal(result.aborted, true);
    assert.equal(result.code, "ABORTED");
});

test("pi 注册进宿主注册表末位，能力声明与诊断形状不变", () => {
    assert.equal(getProvider("pi"), piProvider);
    const ids = listProviders().map((provider) => provider.id);
    assert.equal(ids[ids.length - 1], "pi");
    assert.deepEqual(piProvider.capabilities(), { stateful: true, tools: "mcp", attachments: true, contextWindow: null, context: { projectMemory: true, screenshot: true, attachmentPreland: false } });
});
