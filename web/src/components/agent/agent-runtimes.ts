import type { AgentProviderDiagnostics } from "@/stores/use-agent-store";

/**
 * 运行时分类与通用 provider 的会话指针（纯逻辑，可单测）。
 * bespoke 三家（native 内置 / codex / claude）各有专属发送路径与会话机制，保持不动；
 * 其余 id 都是 diagnostics providers[] 里的通用 provider，一律走 /agent/provider-turn 路由，
 * 新 provider 在服务端注册后无需改面板代码即自动出现在运行时列表里。
 */

export const BESPOKE_AGENT_RUNTIMES: readonly string[] = ["native", "codex", "claude"];

export function isBespokeRuntime(runtime: string): boolean {
    return BESPOKE_AGENT_RUNTIMES.includes(runtime);
}

export function isGenericRuntime(runtime: string): boolean {
    return !isBespokeRuntime(runtime);
}

/**
 * 事件是否来自「无线程」通道：native / claude 与全部通用 provider 的事件都没有 Codex threadId，
 * agent 字段即运行时 id，按线程规则过滤会把回复、报错与审批全吞掉；只有 codex 的事件
 * （或没有 agent 字段的历史事件）才需要 isCurrentThreadEvent 把关。
 */
export function isThreadlessAgent(agent: unknown): boolean {
    return typeof agent === "string" && agent !== "" && agent !== "codex";
}

/**
 * 运行时切换列表的 id 顺序：diagnostics 已加载时以服务端 providers[] 的顺序为准（全集）；
 * 未加载（未连接/请求失败）时只给 native 兜底，不显示空白列表。
 */
export function runtimeOptionIds(providers: readonly AgentProviderDiagnostics[] | undefined): string[] {
    if (providers?.length) return providers.map((provider) => provider.id);
    return ["native"];
}

export function findProvider(providers: readonly AgentProviderDiagnostics[] | undefined, id: string): AgentProviderDiagnostics | undefined {
    return providers?.find((provider) => provider.id === id);
}

/** 通用 provider 的显示名：diagnostics 里的 label，找不到时回退 id 本身（不假装有正式名）。 */
export function providerLabel(providers: readonly AgentProviderDiagnostics[] | undefined, id: string): string {
    return findProvider(providers, id)?.label || id;
}

/**
 * 通用 provider 的会话指针键：每个 provider 一份，语义对齐 claude 指针
 * （服务端按 conversationId 自动续接；新对话清空换新、手动断开保留）。
 */
export function providerConversationStorageKey(providerId: string): string {
    return `canvas-agent-provider-${providerId}-conversation-id`;
}

export function readProviderConversationId(providerId: string): string {
    try {
        return localStorage.getItem(providerConversationStorageKey(providerId)) || "";
    } catch {
        return "";
    }
}

export function writeProviderConversationId(providerId: string, conversationId: string): void {
    try {
        if (conversationId) localStorage.setItem(providerConversationStorageKey(providerId), conversationId);
        else localStorage.removeItem(providerConversationStorageKey(providerId));
    } catch {
        // 持久化失败不拦发送：面板内的指针缓存仍保持一致，只是刷新后接不回这条会话。
    }
}

/** 通用 provider 的模型选择键：每个 provider 一份，空串 = 用该 provider 的默认模型（不下发 model 字段）。 */
export function providerModelStorageKey(providerId: string): string {
    return `canvas-agent-provider-${providerId}-model`;
}

export function readProviderModel(providerId: string): string {
    try {
        return localStorage.getItem(providerModelStorageKey(providerId)) || "";
    } catch {
        return "";
    }
}

export function writeProviderModel(providerId: string, model: string): void {
    try {
        if (model) localStorage.setItem(providerModelStorageKey(providerId), model);
        else localStorage.removeItem(providerModelStorageKey(providerId));
    } catch {
        // 持久化失败不拦发送：本次选择仍随回合下发，只是刷新后回到默认。
    }
}
