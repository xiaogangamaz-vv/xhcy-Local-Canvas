import type { CodexReasoningEffort } from "./codex-protocol.js";
import type { AgentAttachment, AgentEmit, AgentPermissionMode } from "./types.js";

/** 运行时探测结果：探不到的字段填 null，不猜测。 */
export type AgentProviderStatus = { available: boolean; version: string | null; loggedIn: boolean | null; detail?: string };

/** 运行时能力声明：contextWindow 为 null 表示由模型/面板侧决定，运行时本身不固定。 */
export type AgentProviderCapabilities = { stateful: boolean; tools: string; attachments: boolean; contextWindow: number | null };

/** 宿主运行时只读描述符：承载探测、能力与模型列表，供诊断接口与面板自检统一读取。 */
export type AgentProviderDescriptor = {
    id: string;
    label: string;
    probe: () => Promise<AgentProviderStatus>;
    capabilities: () => AgentProviderCapabilities;
    listModels: () => Promise<string[]>;
};

/** 一轮对话的 token 用量（宿主层归一字段；cache/reasoning 只有上游报告时才出现）。 */
export type TurnUsage = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; reasoning_output_tokens?: number };

/**
 * 宿主层发起一轮对话的统一请求（形状对齐 ComfyReel agentkit 的 TurnRequest）。
 * 字段按各运行时的最大公约数取齐：某运行时用不到的字段直接忽略（例如有状态运行时不读 history）。
 */
export type TurnRequest = {
    /** 面板侧会话 id（native 用它索引服务端历史；codex 的会话身份走 resumeToken/threadId）。 */
    conversationId: string;
    userText: string;
    /** 运行时自己的会话续接凭据（native=conversationId，codex=threadId）。 */
    resumeToken?: string;
    /** 调用方自带的历史（有状态运行时忽略，用自己的存储）。 */
    history?: Array<{ role: string; content: unknown }>;
    attachments?: AgentAttachment[];
    model?: string;
    /** native 运行时所需的端点配置（OpenAI 兼容服务地址、密钥与模型名）；其它运行时忽略。 */
    modelConfig?: { baseUrl: string; apiKey: string; model: string };
    /** native 私有接线：本轮已在 Agent 侧登记的附件引用（上传图预落画布、引用图注记）；其它运行时忽略。 */
    attachmentRefs?: Array<{ id: string; name: string; nodeId?: string }>;
    skillName?: string;
    projectId?: string;
    contextLimit?: number;
    permissionMode?: AgentPermissionMode;
    effort?: CodexReasoningEffort;
    cwd?: string;
};

/** 一轮对话的统一结果：error 为空串表示成功；被中断时 aborted 为 true（error 可能同时带有说明文案）。 */
export type TurnResult = {
    resumeToken?: string;
    error: string;
    aborted: boolean;
    usage?: TurnUsage;
};

/**
 * 宿主层归一事件词汇（对齐 ComfyReel agentkit 的 BotEvent）：这是类型层契约，供后续把各运行时方言
 * 收编成统一事件流时使用；本批次线上协议仍是既有 agent_event 方言，provider 内部按各自方言直通面板。
 */
export type BotEvent =
    | { t: "delta"; text: string }
    | { t: "thinking"; text: string }
    | { t: "tool_use"; id: string; name: string; input: unknown }
    | { t: "tool_result"; id: string; is_error: boolean; text?: string }
    | { t: "session"; resumeToken: string }
    | { t: "usage"; usage: TurnUsage };

/** 在途回合的停止句柄：provider 的 stop() 置 stopRequested 并触发该运行时自己的中断路径。 */
export type TurnHandle = { stopRequested: boolean };

/** 创建一个未触发停止的回合句柄。 */
export function createTurnHandle(): TurnHandle {
    return { stopRequested: false };
}

/**
 * 完整运行时抽象：只读描述符（探测/能力/模型）+ 回合执行（send/stop），形状对齐 ComfyReel agentkit 的 AgentProvider。
 * send 的事件仍走既有 AgentEmit 通道与各自的 agent_event 方言，面板协议不变。
 */
export type AgentProvider = AgentProviderDescriptor & {
    send: (turn: TurnRequest, emit: AgentEmit, handle: TurnHandle) => Promise<TurnResult>;
    stop: (handle: TurnHandle) => Promise<void>;
};

const providerRegistry = new Map<string, AgentProvider>();

/** 注册（或替换）一个运行时实现；注册顺序即 listProviders 的返回顺序。 */
export function registerProvider(provider: AgentProvider) {
    providerRegistry.set(provider.id, provider);
    return provider;
}

/** 按 id 取运行时实现；未注册返回 undefined。 */
export function getProvider(id: string) {
    return providerRegistry.get(id);
}

/** 全部已注册运行时（注册顺序）。 */
export function listProviders() {
    return [...providerRegistry.values()];
}
