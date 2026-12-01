import { describe, expect, test } from "bun:test";

import {
    findProvider,
    isBespokeRuntime,
    isGenericRuntime,
    isThreadlessAgent,
    providerConversationStorageKey,
    providerLabel,
    readProviderConversationId,
    runtimeOptionIds,
    writeProviderConversationId,
} from "../src/components/agent/agent-runtimes";
import { emptyAgentMessageQueue, enqueueQueuedMessage, planQueueDrain } from "../src/components/agent/agent-message-queue";
import type { AgentProviderDiagnostics, AgentQueuedMessage } from "../src/stores/use-agent-store";

function provider(id: string, overrides: Partial<AgentProviderDiagnostics> = {}): AgentProviderDiagnostics {
    return {
        id,
        label: `标签 ${id}`,
        status: { available: true, version: null, loggedIn: null },
        capabilities: { stateful: true, tools: "mcp", attachments: false, contextWindow: null },
        ...overrides,
    };
}

describe("运行时分类", () => {
    test("bespoke 三家是 native/codex/claude，其余 id 都是通用 provider", () => {
        for (const id of ["native", "codex", "claude"]) {
            expect(isBespokeRuntime(id)).toBe(true);
            expect(isGenericRuntime(id)).toBe(false);
        }
        for (const id of ["qwen", "opencode", "hermes"]) {
            expect(isBespokeRuntime(id)).toBe(false);
            expect(isGenericRuntime(id)).toBe(true);
        }
    });

    test("无线程事件判定：非 codex 的具名 agent 一律豁免线程过滤", () => {
        expect(isThreadlessAgent("native")).toBe(true);
        expect(isThreadlessAgent("claude")).toBe(true);
        expect(isThreadlessAgent("qwen")).toBe(true);
        expect(isThreadlessAgent("codex")).toBe(false);
        expect(isThreadlessAgent(undefined)).toBe(false);
        expect(isThreadlessAgent("")).toBe(false);
        expect(isThreadlessAgent(null)).toBe(false);
    });
});

describe("运行时列表数据驱动", () => {
    test("diagnostics 未加载时只给 native 兜底", () => {
        expect(runtimeOptionIds(undefined)).toEqual(["native"]);
        expect(runtimeOptionIds([])).toEqual(["native"]);
    });

    test("顺序以服务端 providers[] 为准，新 provider 自动出现", () => {
        const providers = [provider("qwen"), provider("native"), provider("opencode"), provider("claude")];
        expect(runtimeOptionIds(providers)).toEqual(["qwen", "native", "opencode", "claude"]);
    });

    test("findProvider / providerLabel：label 优先，缺失回退 id", () => {
        const providers = [provider("qwen")];
        expect(findProvider(providers, "qwen")?.label).toBe("标签 qwen");
        expect(findProvider(providers, "opencode")).toBeUndefined();
        expect(providerLabel(providers, "qwen")).toBe("标签 qwen");
        expect(providerLabel(providers, "opencode")).toBe("opencode");
        expect(providerLabel(undefined, "qwen")).toBe("qwen");
    });
});

describe("通用 provider 会话指针", () => {
    test("键名按 provider 隔离，写读销往返一致", () => {
        expect(providerConversationStorageKey("qwen")).toBe("canvas-agent-provider-qwen-conversation-id");
        writeProviderConversationId("qwen", "conv-q1");
        writeProviderConversationId("opencode", "conv-o1");
        expect(readProviderConversationId("qwen")).toBe("conv-q1");
        expect(readProviderConversationId("opencode")).toBe("conv-o1");
        // 清空只影响本 provider
        writeProviderConversationId("qwen", "");
        expect(readProviderConversationId("qwen")).toBe("");
        expect(readProviderConversationId("opencode")).toBe("conv-o1");
        writeProviderConversationId("opencode", "");
    });
});

describe("忙时队列对通用 provider 生效", () => {
    function entry(overrides: Partial<AgentQueuedMessage> = {}): AgentQueuedMessage {
        return {
            id: "q1",
            runtime: "qwen",
            conversationId: "conv-q1",
            requestPrompt: "请求",
            rawPrompt: "原文",
            files: [],
            canvasReferences: [],
            skillName: "",
            ...overrides,
        };
    }

    test("同 provider 同会话可接续；换会话或换运行时拦下", () => {
        const queue = enqueueQueuedMessage(emptyAgentMessageQueue(), entry());
        expect(planQueueDrain(queue, { runtime: "qwen", conversationId: "conv-q1" }, false).action).toBe("send");
        expect(planQueueDrain(queue, { runtime: "qwen", conversationId: "conv-q2" }, false)).toEqual({ action: "blocked", reason: "context" });
        expect(planQueueDrain(queue, { runtime: "opencode", conversationId: "conv-q1" }, false)).toEqual({ action: "blocked", reason: "context" });
    });
});
