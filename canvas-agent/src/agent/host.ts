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
 * 回合级错误码（跨端共用的字符串字面量，web 侧按同一份字面量识别）：只给「回合为什么失败」
 * 分类，不替代 message——message 仍是给用户看的原文，code 是给界面选前缀/图标与后续统计用的
 * 机器字段。映射纪律：只在失败原因明确时给码，归不进任何一类的长尾不给码（消费者按无码处理），
 * 不为了覆盖率猜测分类；INTERNAL 只用于本地运行时自身的明确故障（如运行时未注册）。
 */
export const AGENT_ERROR_CODES = [
    /** 运行时不可用：CLI 未安装/不在 PATH（spawn ENOENT）、命令解析不到可执行文件。 */
    "PROVIDER_UNAVAILABLE",
    /** 鉴权失败：运行时未登录、上游返回 401/403、ACP 认证类错误（-32000 / data.category=auth）。 */
    "AUTH_REQUIRED",
    /** 上游返回了错误：上游 HTTP 非鉴权类失败、agent 侧明确上报的回合错误（ACP AGENT_REPORTED）。 */
    "UPSTREAM_ERROR",
    /** 上游超时：请求/回合超时（ACP 本地超时、native 空闲超时）。 */
    "UPSTREAM_TIMEOUT",
    /** 被用户停止（回合的 aborted 语义；message 可能是「已被用户停止」或空串）。 */
    "ABORTED",
    /** 入参/校验失败：回合开始前的本地校验没过（缺配置、附件不被该运行时接受、参数不合法）。 */
    "VALIDATION",
    /** 本地运行时内部故障兜底（明确的本地故障才用；归不了类的外部失败不要塞这里，保持不给码）。 */
    "INTERNAL",
] as const;

/** 回合级错误码字面量类型（与 AGENT_ERROR_CODES 同一份清单）。 */
export type AgentErrorCode = (typeof AGENT_ERROR_CODES)[number];

/** 判断任意值是否是已知的回合级错误码（web/事件消费者收到未知码时按无码处理）。 */
export function isAgentErrorCode(value: unknown): value is AgentErrorCode {
    return typeof value === "string" && (AGENT_ERROR_CODES as readonly string[]).includes(value);
}

/** 判断一个错误是否是「可执行文件不存在」（spawn/execFile 的 ENOENT）；消息文本兜底匹配，兼容 shell 包装后的文案。 */
export function isMissingExecutableError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    return /ENOENT/.test(error instanceof Error ? error.message : String(error));
}

/** 拼 agent_error 事件载荷：无码时只带 message（与历史形状逐字一致），有码时多带一个 code 字段；只读 message 的老消费者不受影响。 */
export function agentErrorPayload(message: string, code?: AgentErrorCode): { message: string; code?: AgentErrorCode } {
    return code ? { message, code } : { message };
}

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
    attachmentRefs?: Array<{ id: string; name: string; nodeId?: string; kind?: string }>;
    skillName?: string;
    projectId?: string;
    contextLimit?: number;
    permissionMode?: AgentPermissionMode;
    effort?: CodexReasoningEffort;
    cwd?: string;
};

/**
 * 一轮对话的统一结果：error 为空串表示成功；被中断时 aborted 为 true（error 可能同时带有说明文案）。
 * code 是可选的回合级错误码（见 AGENT_ERROR_CODES）：只在失败原因明确时出现，成功回合不带；
 * aborted 回合带 ABORTED。老消费者只读 error/aborted 时行为与从前完全一致。
 */
export type TurnResult = {
    resumeToken?: string;
    error: string;
    aborted: boolean;
    usage?: TurnUsage;
    code?: AgentErrorCode;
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
    | { t: "usage"; usage: TurnUsage }
    /** 回合级错误：message 是给用户看的原文，code 是可选错误码（见 AGENT_ERROR_CODES）；线上 agent_error 事件的载荷与此同形（{message, code?}）。 */
    | { t: "error"; message: string; code?: AgentErrorCode };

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
