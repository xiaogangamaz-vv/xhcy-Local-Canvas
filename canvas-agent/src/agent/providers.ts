import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { listCodexModels } from "./codex.js";
import { isCodexAvailable } from "./native.js";

/** 运行时探测结果：探不到的字段填 null，不猜测。 */
export type AgentProviderStatus = { available: boolean; version: string | null; loggedIn: boolean | null; detail?: string };

/** 运行时能力声明：contextWindow 为 null 表示由模型/面板侧决定，运行时本身不固定。 */
export type AgentProviderCapabilities = { stateful: boolean; tools: string; attachments: boolean; contextWindow: number | null };

/**
 * 宿主运行时只读描述符：只承载探测、能力与模型列表，供诊断接口与面板自检统一读取。
 * 回合执行（send/stop）暂不收进这层抽象——两种运行时的审批、历史与事件方言差异都在回合内部，
 * 等真正接入第三家运行时再按同一形状补齐。
 */
export type AgentProviderDescriptor = {
    id: string;
    label: string;
    probe: () => Promise<AgentProviderStatus>;
    capabilities: () => AgentProviderCapabilities;
    listModels: () => Promise<string[]>;
};

/** 内置运行时描述符：随 Canvas Agent 本地提供，无外部 CLI 可探测。 */
export const nativeDescriptor: AgentProviderDescriptor = {
    id: "native",
    label: "内置 Agent",
    // 本地运行时没有「安装/登录」概念：恒可用，version 与 loggedIn 不适用故填 null。
    probe: async () => ({ available: true, version: null, loggedIn: null, detail: "内置运行时随 Canvas Agent 提供，无需外部 CLI" }),
    // 历史在 Agent 服务端落盘（stateful）；上下文上限由面板按所选模型从注册表传入，运行时不固定。
    capabilities: () => ({ stateful: true, tools: "mcp", attachments: true, contextWindow: null }),
    // 模型来自站点渠道配置（面板维护），运行时本身没有模型清单。
    listModels: async () => [],
};

/** 读取随包 Codex CLI 的真实版本（其 package.json），读不到返回 null。 */
function codexPackageVersion(): string | null {
    try {
        const require = createRequire(import.meta.url);
        const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(require.resolve("@openai/codex/package.json")), "package.json"), "utf8")) as { version?: string };
        return pkg.version || null;
    } catch {
        return null;
    }
}

/** Codex 运行时描述符：可用性与版本实探，登录态暂无轻量探针（见 probe 说明）。 */
export const codexDescriptor: AgentProviderDescriptor = {
    id: "codex",
    label: "Codex",
    probe: async () => ({
        available: isCodexAvailable(),
        version: codexPackageVersion(),
        // 登录态要起 app-server 查账号才知道，诊断探针不为此拉起进程；填 null 表示未探测，实际登录问题会在回合开始时由 Codex 通道如实报错。
        loggedIn: null,
        detail: "登录态未在此探测（需启动 Codex app-server 查询），回合开始时会如实暴露",
    }),
    // 线程在 Codex 侧持久化（stateful）；上下文上限随所选模型变化，不在此固定。
    capabilities: () => ({ stateful: true, tools: "mcp", attachments: true, contextWindow: null }),
    listModels: async () => {
        try {
            const result = (await listCodexModels(() => {})) as { data?: Array<{ model?: string; id?: string }> };
            return Array.isArray(result?.data) ? result.data.map((item) => item.model || item.id || "").filter(Boolean) : [];
        } catch {
            return [];
        }
    },
};

/** 全部运行时描述符（顺序即面板展示顺序）。 */
export function listProviderDescriptors(): AgentProviderDescriptor[] {
    return [nativeDescriptor, codexDescriptor];
}
