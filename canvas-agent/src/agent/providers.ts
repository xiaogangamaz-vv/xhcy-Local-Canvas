import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { antigravityProvider } from "./antigravity.js";
import { claudeProvider } from "./claude.js";
import { codebuddyProvider } from "./codebuddy.js";
import { classifyCodexErrorCode, interruptCodexTurn, listCodexModels, runCodexTurn } from "./codex.js";
import { hermesProvider } from "./hermes.js";
import { deepseekProvider } from "./deepseek.js";
import { agentErrorPayload, isAgentErrorCode, listProviders, registerProvider, type AgentErrorCode, type AgentProvider, type AgentProviderDescriptor, type TurnHandle, type TurnRequest, type TurnResult, type TurnUsage } from "./host.js";
import { interruptNativeTurn, isCodexAvailable, runNativeTurn, type NativeDeps } from "./native.js";
import { opencodeProvider } from "./opencode.js";
import { piProvider } from "./pi.js";
import { qwenProvider } from "./qwen.js";
import type { AgentEmit } from "./types.js";

export type { AgentProviderCapabilities, AgentProviderDescriptor, AgentProviderStatus } from "./host.js";

/** 内置运行时描述符：随 Canvas Agent 本地提供，无外部 CLI 可探测。 */
export const nativeDescriptor: AgentProviderDescriptor = {
    id: "native",
    label: "内置 Agent",
    // 本地运行时没有「安装/登录」概念：恒可用，version 与 loggedIn 不适用故填 null。
    probe: async () => ({ available: true, version: null, loggedIn: null, detail: "内置运行时随 Canvas Agent 提供，无需外部 CLI" }),
    // 历史在 Agent 服务端落盘（stateful）；上下文上限由面板按所选模型从注册表传入，运行时不固定。
    capabilities: () => ({ stateful: true, tools: "mcp", attachments: true, contextWindow: null, context: { projectMemory: true, screenshot: true, attachmentPreland: true } }),
    // 模型来自站点渠道配置（面板维护），运行时本身没有模型清单。
    listModels: async () => [],
    modelsSource: "none",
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
    // F4：项目记忆经提示词前缀注入、截图由面板随附件下发、附件预落在路由层完成，三件上下文能力齐备。
    capabilities: () => ({ stateful: true, tools: "mcp", attachments: true, contextWindow: null, context: { projectMemory: true, screenshot: true, attachmentPreland: true } }),
    listModels: async () => {
        try {
            const result = (await listCodexModels(() => {})) as { data?: Array<{ model?: string; id?: string }> };
            return Array.isArray(result?.data) ? result.data.map((item) => item.model || item.id || "").filter(Boolean) : [];
        } catch {
            return [];
        }
    },
    // 清单来自 app-server 的 model/list 实探。
    modelsSource: "probe",
};

/** 全部运行时描述符（顺序即面板展示顺序）；实现上就是注册表里各 provider 的描述符视图，诊断输出形状不变。 */
export function listProviderDescriptors(): AgentProviderDescriptor[] {
    return listProviders();
}

/* ================= native provider ================= */

/** HTTP 层在服务启动时绑定的会话级依赖（工具执行、回合上下文、画布快照、工作区）；逐轮变化的只有 modelConfig，随 TurnRequest 传入。 */
let sharedNativeDeps: Omit<NativeDeps, "modelConfig"> | null = null;

/** 绑定 native provider 的会话级依赖（HTTP 层启动时调用一次）。 */
export function bindNativeProviderDeps(deps: Omit<NativeDeps, "modelConfig">) {
    sharedNativeDeps = deps;
}

/** 每个在途 native 回合的停止动作，按句柄索引；stop(handle) 据此只停对应会话。 */
const nativeStoppers = new WeakMap<TurnHandle, () => void>();

/** 用完整 deps 创建一个 native provider（测试与自带 deps 的调用方用；HTTP 路径用注册表单例 + bindNativeProviderDeps）。 */
export function createNativeProvider(deps: NativeDeps): AgentProvider {
    return { ...nativeDescriptor, send: (turn, emit, handle) => sendNativeTurn(deps, turn, emit, handle), stop: stopNativeTurn };
}

/** 注册表里的 native 单例：send 时从共享绑定 + TurnRequest.modelConfig 组装 deps。 */
export const nativeProvider: AgentProvider = {
    ...nativeDescriptor,
    send: (turn, emit, handle) => {
        if (!sharedNativeDeps || !turn.modelConfig) {
            const message = !turn.modelConfig ? "内置 Agent 缺少模型配置（modelConfig），无法开始本轮" : "内置 Agent 运行时尚未绑定会话依赖，无法开始本轮";
            // 缺 modelConfig 是调用方入参问题（VALIDATION）；依赖未绑定是本地运行时故障（INTERNAL）。
            const code: AgentErrorCode = !turn.modelConfig ? "VALIDATION" : "INTERNAL";
            emit("agent_error", agentErrorPayload(message, code));
            emit("agent_done", { agent: "native", code: 1 });
            return Promise.resolve({ error: message, aborted: false, code });
        }
        return sendNativeTurn({ ...sharedNativeDeps, modelConfig: turn.modelConfig }, turn, emit, handle);
    },
    stop: stopNativeTurn,
};

/** 把一轮宿主请求映射到原生运行时并执行（恢复凭据就是会话 id，由 runNativeTurn 的 TurnResult 带回）。 */
async function sendNativeTurn(deps: NativeDeps, turn: TurnRequest, emit: AgentEmit, handle: TurnHandle): Promise<TurnResult> {
    const conversationId = String(turn.conversationId || turn.resumeToken || "").trim();
    nativeStoppers.set(handle, () => {
        interruptNativeTurn(conversationId || undefined);
    });
    if (handle.stopRequested) interruptNativeTurn(conversationId || undefined);
    // 意图分类的模型通道（AG-1）：真实用户会话默认开启（规则 + 模型分类 + 低置信度确认 + 计划层）；
    // 宿主显式关掉时尊重宿主。无面板/测试场景直调 runNativeTurn 不带此开关，只走规则通道定工具子集。
    return runNativeTurn(turn.userText, emit, { ...deps, intentClassification: deps.intentClassification ?? true }, {
        ...(turn.rawUserText ? { rawUserText: turn.rawUserText } : {}),
        ...(conversationId ? { conversationId } : {}),
        ...(turn.projectId ? { projectId: turn.projectId } : {}),
        ...(turn.skillName ? { skillName: turn.skillName } : {}),
        ...(turn.attachments?.length ? { attachments: turn.attachments } : {}),
        ...(turn.contextLimit ? { contextLimit: turn.contextLimit } : {}),
        ...(turn.attachmentRefs?.length ? { attachmentRefs: turn.attachmentRefs } : {}),
    });
}

/** 停止一个 native 回合：有句柄登记就只停该会话；没有登记时退化为停全部（与 /agent/native/interrupt 不带会话 id 的口径一致）。 */
async function stopNativeTurn(handle: TurnHandle) {
    handle.stopRequested = true;
    const stopper = nativeStoppers.get(handle);
    if (stopper) stopper();
    else interruptNativeTurn();
}

/* ================= codex provider ================= */

/** 每个在途 codex 回合的停止动作，按句柄索引；线程 id 在回合开始后才知道，故停止动作读可变引用。 */
const codexStoppers = new WeakMap<TurnHandle, () => void>();

/** 创建一个 codex provider（与注册表单例共用同一实现）。 */
export function createCodexProvider(): AgentProvider {
    return { ...codexDescriptor, send: sendCodexTurn, stop: stopCodexTurn };
}

/** 注册表里的 codex 单例。 */
export const codexProvider: AgentProvider = { ...codexDescriptor, send: sendCodexTurn, stop: stopCodexTurn };

/** 把 Codex 前端字段的 usage 归一成宿主层 TurnUsage（cached_input_tokens → cache_read_input_tokens）。 */
function mapCodexUsage(usage: Record<string, unknown>): TurnUsage {
    return {
        input_tokens: typeof usage.input_tokens === "number" ? usage.input_tokens : 0,
        output_tokens: typeof usage.output_tokens === "number" ? usage.output_tokens : 0,
        ...(typeof usage.cached_input_tokens === "number" ? { cache_read_input_tokens: usage.cached_input_tokens } : {}),
        ...(typeof usage.reasoning_output_tokens === "number" ? { reasoning_output_tokens: usage.reasoning_output_tokens } : {}),
    };
}

/**
 * 把一轮宿主请求映射到 Codex 运行时：事件流保持 Codex 方言原样直通，只在旁边观察终态归一成 TurnResult
 * （threadId 经 onThread 捕获为 resumeToken；error 取首个 agent_error / turn.completed 的 error；
 * aborted 取 turn.completed 的 interrupted 状态或句柄的 stopRequested；usage 取最后一次 usage.updated / agent_done）。
 * 注意：skill 选择器需要 path，TurnRequest 只有 skillName，无法在此映射——HTTP 路径的技能解析仍在 http 层完成。
 */
async function sendCodexTurn(turn: TurnRequest, emit: AgentEmit, handle: TurnHandle): Promise<TurnResult> {
    let threadId = String(turn.resumeToken || "");
    let error = "";
    let errorCode: AgentErrorCode | undefined;
    let aborted = false;
    let usage: TurnUsage | undefined;
    codexStoppers.set(handle, () => {
        void interruptCodexTurn(threadId || undefined);
    });
    const captureEmit: AgentEmit = (type, payload) => {
        const value = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
        if (type === "agent_error" && !error) {
            error = String(value.message || "");
            // agent_error 自带合法 code 时透传（未知码忽略）；没带码时按 Codex 专属分类补判
            // （只认明确的鉴权字样，见 codex.ts 的 classifyCodexErrorCode）。
            if (isAgentErrorCode(value.code)) errorCode = value.code;
            else errorCode = classifyCodexErrorCode(error);
        }
        if (type === "agent_event") {
            if (value.type === "usage.updated" && value.usage) usage = mapCodexUsage(value.usage as Record<string, unknown>);
            if (value.type === "turn.completed") {
                if (value.status === "interrupted") aborted = true;
                const turnError = value.error && typeof value.error === "object" ? String((value.error as Record<string, unknown>).message || "") : "";
                if (turnError && !error) error = turnError;
                // 事件源头（codex-client）已给 error 补过码时直接采信；没带码再按失败原文过 Codex 专属分类。
                const eventCode = value.error && typeof value.error === "object" ? (value.error as Record<string, unknown>).code : undefined;
                if (isAgentErrorCode(eventCode) && !errorCode) errorCode = eventCode;
                // turn.completed 的失败原文（如上游未授权回的 {"detail":"Unauthorized"}）同样过 Codex 专属分类。
                if (turnError && !errorCode) errorCode = classifyCodexErrorCode(turnError);
            }
        }
        if (type === "agent_done" && value.usage) usage = mapCodexUsage(value.usage as Record<string, unknown>);
        emit(type, payload);
    };
    await runCodexTurn(turn.userText, captureEmit, turn.attachments ?? [], {
        ...(threadId ? { threadId } : {}),
        ...(turn.projectId ? { projectId: turn.projectId } : {}),
        ...(turn.cwd ? { cwd: turn.cwd } : {}),
        ...(turn.permissionMode ? { permissionMode: turn.permissionMode } : {}),
        ...(turn.model ? { model: turn.model } : {}),
        ...(turn.effort ? { effort: turn.effort } : {}),
        onThread: (actualThreadId) => {
            threadId = actualThreadId;
        },
    });
    if (handle.stopRequested) aborted = true;
    return { ...(threadId ? { resumeToken: threadId } : {}), error, aborted, ...(aborted ? { code: "ABORTED" as AgentErrorCode } : errorCode ? { code: errorCode } : {}), ...(usage ? { usage } : {}) };
}

/** 停止一个 codex 回合：有句柄登记就停该线程的当前回合；没有登记时退化为停当前回合（与 /agent/codex/interrupt 口径一致）。 */
async function stopCodexTurn(handle: TurnHandle) {
    handle.stopRequested = true;
    const stopper = codexStoppers.get(handle);
    if (stopper) stopper();
    else await interruptCodexTurn();
}

registerProvider(nativeProvider);
registerProvider(codexProvider);
registerProvider(claudeProvider);
registerProvider(qwenProvider);
registerProvider(opencodeProvider);
registerProvider(hermesProvider);
registerProvider(antigravityProvider);
registerProvider(codebuddyProvider);
registerProvider(deepseekProvider);
registerProvider(piProvider);
