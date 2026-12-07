import type { CodexReasoningEffort } from "./codex-protocol.js";
import type { AgentAttachment, AgentEmit, AgentPermissionMode } from "./types.js";

/** 运行时探测结果：探不到的字段填 null，不猜测。 */
export type AgentProviderStatus = { available: boolean; version: string | null; loggedIn: boolean | null; detail?: string };

/**
 * 运行时能力声明：contextWindow 为 null 表示由模型/面板侧决定，运行时本身不固定。
 * context 是 F4 上下文对齐的支持度声明（项目记忆注入 / 每轮画布截图回读 / 上传附件预落画布）：
 * 可选字段，老 provider 未声明时消费者按「三项都不支持」处理；声明了就必须与实际组装路径一致，不许虚报。
 */
export type AgentProviderCapabilities = {
    stateful: boolean;
    tools: string;
    attachments: boolean;
    contextWindow: number | null;
    context?: { projectMemory: boolean; screenshot: boolean; attachmentPreland: boolean };
};

/**
 * 模型清单来源契约（F3）：diagnostics 与面板据此如实呈现清单的可信度，不许把编造的清单混进真清单。
 * - probe：向运行时实探得到的真实清单（如 Codex app-server 的 model/list）；
 * - static：运行时官方别名等写死清单（如 Claude 的 sonnet/opus/haiku 别名，与 ComfyReel 同口径）；
 * - config：读运行时自己的配置文件/配置目录得到的清单（如 Qwen 的 ~/.qwen/settings.json、Pi 的模型配置）；
 * - session：只有打开过一次会话后才从会话响应里拿到的目录（如 ACP 家的 models.availableModels），首回合前为空；
 * - none：运行时本身没有清单（如 native，模型由面板的站点渠道配置维护）。
 */
export type AgentModelsSource = "probe" | "static" | "config" | "session" | "none";

/** 宿主运行时只读描述符：承载探测、能力与模型列表，供诊断接口与面板自检统一读取。 */
export type AgentProviderDescriptor = {
    id: string;
    label: string;
    probe: () => Promise<AgentProviderStatus>;
    capabilities: () => AgentProviderCapabilities;
    listModels: () => Promise<string[]>;
    /** 模型清单来源（见 AgentModelsSource）；未声明时消费者按 "none" 处理。 */
    modelsSource?: AgentModelsSource;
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
 * Codex 回合失败文案 → 错误码分类（保守口径，与本模块的映射纪律一致：只认明确的鉴权字样，
 * 普通上游 4xx 与归不进类的失败一律不给码）：未授权原文（如上游回的 {"detail":"Unauthorized"}）、
 * 独立出现的 401、未登录 / 登录过期 / token 过期字样 → AUTH_REQUIRED。message 原文不动，码只供面板选标签。
 * 原定义在 codex.ts；迁到宿主层是因为 codex-client（事件源头）与 codex-history（历史呈现）都要用，
 * 而它们都被 codex.ts 反向依赖，放回 codex.ts 会成环。codex.ts 保留同名 re-export。
 */
export function classifyCodexErrorCode(message: string): AgentErrorCode | undefined {
    if (/unauthorized|\b401\b|not logged in|please log in|login required|token (?:has )?expired|session expired|未登录|请先登录|登录(?:已)?过期|token\s*过期/i.test(message)) return "AUTH_REQUIRED";
    return undefined;
}

/**
 * 宿主层发起一轮对话的统一请求（形状对齐 ComfyReel agentkit 的 TurnRequest）。
 * 字段按各运行时的最大公约数取齐：某运行时用不到的字段直接忽略（例如有状态运行时不读 history）。
 */
export type TurnRequest = {
    /** 面板侧会话 id（native 用它索引服务端历史；codex 的会话身份走 resumeToken/threadId）。 */
    conversationId: string;
    userText: string;
    /** 用户原话（未经面板包装）：userText 是组装后的完整提示词；native 的意图分类/指代消解按原话判读。其它运行时忽略。 */
    rawUserText?: string;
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
 * 宿主层归一事件词汇（BotEvent，F2 定版的线上协议）：所有 provider 的回合事件在宿主边界统一收敛为
 * 这一种事件集，经 SSE 的单一 `bot_event` 通道下发（信封见 BotEventEnvelope），面板只消费这一种协议。
 * provider 内部仍可按各自方言 emit，方言在宿主边界由 bot-events.ts 的翻译层收敛，不许越过边界。
 * 事件集在原类型契约（delta/thinking/tool_use/tool_result/session/usage/error）之上补齐面板既有
 * 消费面所需的回合生命周期与长尾项：message（正文定稿）、tool_update（非正文/思考类 item 的增量）、
 * plan（计划更新）、plan_detail（计划详情，AG-1 批 2）、turn_started/turn_completed/done（回合起止与通道收尾）、server_request（Codex
 * 服务端请求的留痕事件）、raw（未识别方言的无损兜底，消费者默认忽略，只进日志）。
 */
export type BotEvent =
    /** 线程已创建（Codex thread/started）。 */
    | { t: "thread_started" }
    /** 回合已开始（作用域在信封的 threadId/turnId 上）。 */
    | { t: "turn_started" }
    /** 正文增量：id 是正文 item 的 id；text 是本次增量（replay 快照时为累计全文并带 snapshot 标记）。 */
    | { t: "delta"; id: string; text: string; snapshot?: boolean }
    /** 正文定稿：该 item 的最终全文。 */
    | { t: "message"; id: string; text: string }
    /** 思考：done 缺省/假为增量（text 为增量，snapshot 为真时 text 是全文更新），done 为真时 text 是该思考 item 的定稿摘要。 */
    | { t: "thinking"; id: string; text: string; done?: boolean; snapshot?: boolean }
    /** 工具/活动开始：item 是上游 item 的原始形状（面板按 itemType 选渲染），name/input 是归一后的工具名与入参。 */
    | { t: "tool_use"; id: string; name: string; input: unknown; itemType: string; item: Record<string, unknown> }
    /** 非正文/思考类 item 的增量更新（命令输出流等），item 为原始形状。 */
    | { t: "tool_update"; item: Record<string, unknown> }
    /** 工具/活动完成：is_error 表示失败；text 是纯文本结果（上游结果非字符串时不带，结果原文在 item.result 里）。 */
    | { t: "tool_result"; id: string; is_error: boolean; text?: string; itemType: string; item: Record<string, unknown> }
    /** 计划更新（Codex plan）：plan 是步骤数组原文，explanation 是上游说明。 */
    | { t: "plan"; plan: unknown; explanation?: unknown; status?: string }
    /**
     * 计划详情（AG-1 批 2：native plan.detail）：plan 是完整 AgentPlan（id/版本/意图/步骤/付费估计/
     * 画布版本），面板据此渲染可修订的计划卡；缺字段由面板降级渲染，翻译层不补字段。
     */
    | { t: "plan_detail"; plan: unknown }
    /**
     * 自检报告（AG-4：native review.updated）：review 是完整 ReviewReport（逐项 verdict + 证据 +
     * 修复路径裁决），面板下一批渲染；本批只定版形状，面板收到不报错。
     */
    | { t: "review"; review: unknown; status?: string }
    /** 用量更新：usage 是线上既有形状（input_tokens/output_tokens/cached_input_tokens…），消费者按字段读取。 */
    | { t: "usage"; usage: Record<string, unknown> }
    /** 会话续接凭据已确定（provider 内部多已自行持有，面板一般不消费，保留给协议完整性）。 */
    | { t: "session"; resumeToken: string }
    /**
     * 错误：message 是给用户看的原文，code 是可选回合级错误码（见 AGENT_ERROR_CODES）。
     * fatal 为真表示这是回合级的收尾错误（原 agent_error 通道）；缺省是 item 级错误（某个工具/条目失败，回合未必结束）。
     */
    | { t: "error"; id?: string; message: string; code?: AgentErrorCode; fatal?: boolean }
    /** 回合完成（Codex turn/completed 的归一）：status 为 completed/failed/interrupted 等上游状态原文。 */
    | { t: "turn_completed"; status?: string; error?: { message: string; code?: AgentErrorCode }; duration_ms?: number }
    /** 通道收尾（原 agent_done）：非 Codex 运行时以它为回合结束信号；code 为 0 成功、非 0 失败。 */
    | { t: "done"; code: number; usage?: Record<string, unknown> }
    /** Codex 服务端请求留痕（原 agent_event 的 server.request）：只供日志/历史，面板不据此渲染消息。 */
    | { t: "server_request"; method: string; params: unknown; result: unknown }
    /** 未识别方言事件的无损兜底：type/payload 是翻译前的原始形状，消费者默认忽略。 */
    | { t: "raw"; type: string; payload: Record<string, unknown> };

/** BotEvent 线上信封：SSE `bot_event` 通道的唯一载荷形状；作用域字段（threadId/turnId）只放信封层，事件体不重复。 */
export type BotEventEnvelope = {
    v: 1;
    /** 运行时 id（provider id；Codex 通道为 "codex"）。 */
    agent: string;
    threadId?: string;
    turnId?: string;
    sourceClientId?: string;
    /** 断线重连重放的事件为 true（与既有 replayed 语义一致）。 */
    replayed?: boolean;
    event: BotEvent;
};

/** 在途回合的停止句柄：provider 的 stop() 置 stopRequested 并触发该运行时自己的中断路径。 */
export type TurnHandle = { stopRequested: boolean };

/** 创建一个未触发停止的回合句柄。 */
export function createTurnHandle(): TurnHandle {
    return { stopRequested: false };
}

/**
 * 完整运行时抽象：只读描述符（探测/能力/模型）+ 回合执行（send/stop），形状对齐 ComfyReel agentkit 的 AgentProvider。
 * send 的事件走 AgentEmit 通道：provider 内部可按各自方言 emit，宿主边界（http 层 emit 与 Codex 路由的
 * lifecycleEmit）统一翻译为 BotEvent 信封下发，方言不越过边界（见 bot-events.ts）。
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
