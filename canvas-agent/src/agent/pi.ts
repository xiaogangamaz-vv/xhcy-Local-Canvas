import fs from "node:fs";
import path from "node:path";
import { zodToJsonSchema } from "zod-to-json-schema";

import { toolDescriptions, toolInputSchemas, type ToolName } from "../canvas/schemas.js";
import { toolsForProfile } from "../canvas/tool-catalog.js";
import { AGENT_PROMPT, CONFIG_DIR, loadConfig } from "../config.js";
import { postCanvasAgentTool } from "../server/mcp.js";
import { errorMessage } from "../utils/value.js";
import { agentErrorPayload, type AgentErrorCode, type AgentProvider, type AgentProviderStatus, type TurnHandle, type TurnRequest, type TurnResult, type TurnUsage } from "./host.js";
import { buildProjectMemoryInjection, getDefaultProjectMemoryStore, type ProjectMemoryStore } from "./project-memory.js";
import type { AgentAttachment, AgentEmit } from "./types.js";

/**
 * Pi provider：把 Pi 编程运行时（@earendil-works/pi-coding-agent）以「进程内 SDK」形态接入宿主注册表，
 * 集成形态与 2026-12-01 spike 的验证结论一致——createAgentSession + ModelRuntime + SessionManager
 * 全部进程内调用，不起子进程、不走 RPC。因此停止回合 = session.abort()，没有进程树可杀；
 * 也因此 Pi 与宿主共用同一个 Node：Pi 包要求 Node ≥22.19.0，低于此版本时 probe 直接报不可用
 * 并给出中文原因（宿主 engines 仍是 ≥18，其余 provider 不受影响）。同理「为 Pi 单独指定 Node
 * 路径」在进程内形态下不成立——那是子进程形态才有的选项，spike 未验证过子进程形态，故不做。
 *
 * 画布工具：Pi 没有 MCP 客户端通道，改用 spike 验证过的 customTools 进程内工具——每个画布工具的
 * execute 直接调 MCP 服务端同款的 postCanvasAgentTool（同一条 HTTP 转发 → 面板执行路径，与
 * Claude/Codex 经 MCP 子进程最终落到的执行口径完全一致，第一方 internal 档位全量工具）。
 * 通用指令：走 Pi 的正式通道 DefaultResourceLoader.appendSystemPrompt 追加 AGENT_PROMPT，
 * 不替换 Pi 自带系统提示词。项目记忆（F4 对齐 B4-a）同样走这条通道：本轮带 projectId 且该项目
 * 有有效条目时，把共享 helper buildProjectMemoryInjection 编译出的同一份注入段作为第二段追加
 * （与 native/codex/claude 同源同口径，含注入上限）；无 projectId 或无条目时只追加 AGENT_PROMPT。
 *
 * 许可证如实标注：该包 package.json 声明 MIT，但包内未附 LICENSE 文件（spike 已核实）；
 * 这一状态写进 probe 的 detail 供诊断界面展示，不阻断使用。
 *
 * 本模块对 Pi 包只有动态 import：Node <22.19 的机器上静态 import 一旦失败会拖垮整个 Agent，
 * 动态加载失败则只让 Pi 一个 provider 报不可用。
 */

/** Pi 包要求的最低 Node 版本（其 package.json engines 原文：>=22.19.0）。 */
export const PI_MIN_NODE_VERSION = "22.19.0";

/** 宿主 Node 是否满足 Pi 的版本要求：按 major.minor.patch 数值比较，解析不出按不满足处理。 */
export function nodeVersionSatisfies(version: string, minimum: string = PI_MIN_NODE_VERSION): boolean {
    const parse = (raw: string) => {
        const found = /(\d+)\.(\d+)\.(\d+)/.exec(raw || "");
        return found ? [Number(found[1]), Number(found[2]), Number(found[3])] : null;
    };
    const current = parse(version);
    const floor = parse(minimum);
    if (!current || !floor) return false;
    for (let i = 0; i < 3; i++) {
        if (current[i] !== floor[i]) return current[i] > floor[i];
    }
    return true;
}

/* ============ Pi SDK 的结构化最小类型（只声明本模块实际调用的面，动态 import 后按此形状使用） ============ */

type PiModel = { provider: string; id: string };

type PiModelRuntime = {
    getAvailable: () => Promise<readonly PiModel[]>;
    getModel: (provider: string, id: string) => PiModel | undefined;
};

type PiSessionManager = { getSessionFile: () => string | null | undefined };

type PiSession = {
    sessionId?: string;
    subscribe: (listener: (event: PiSessionEvent) => void) => () => void;
    prompt: (text: string, options?: { images?: Array<{ type: "image"; data: string; mimeType: string }> }) => Promise<void>;
    abort: () => Promise<void>;
    dispose: () => void;
};

type PiSessionEvent = {
    type: string;
    message?: { role?: string; content?: unknown; usage?: { input?: number; output?: number; cacheRead?: number }; stopReason?: string; errorMessage?: string };
    assistantMessageEvent?: { type: string; delta?: string };
    toolCallId?: string;
    toolName?: string;
    args?: unknown;
    result?: unknown;
    isError?: boolean;
};

type PiToolDefinition = {
    name: string;
    label: string;
    description: string;
    parameters: unknown;
    executionMode: "sequential";
    execute: (toolCallId: string, params: unknown) => Promise<{ content: Array<{ type: "text"; text: string }>; details: unknown }>;
};

type PiModule = {
    VERSION?: string;
    getAgentDir: () => string;
    ModelRuntime: { create: (options: { authPath: string; modelsPath: string }) => Promise<PiModelRuntime> };
    SessionManager: {
        create: (cwd: string, sessionDir?: string) => PiSessionManager;
        open: (sessionFile: string) => PiSessionManager;
    };
    DefaultResourceLoader: new (options: { cwd: string; agentDir: string; appendSystemPrompt?: string[] }) => { reload: () => Promise<void> };
    createAgentSession: (options: Record<string, unknown>) => Promise<{ session: PiSession }>;
};

/** Pi provider 的可注入依赖（测试用假模块/假工具桥替换；生产走真实实现）。 */
export type PiDeps = {
    loadModule: () => Promise<PiModule>;
    nodeVersion: () => string;
    callTool: (name: ToolName, input: unknown) => Promise<unknown>;
    sessionsDir: () => string;
    /** 项目记忆存储（测试注入临时目录的 store；不给时走默认配置目录 store，与 native 的 deps 口径一致）。 */
    projectMemoryStore?: ProjectMemoryStore;
};

let cachedModule: Promise<PiModule> | null = null;

/** 动态加载 Pi 包（进程内缓存）；加载失败抛错，由调用方按 PROVIDER_UNAVAILABLE 收口。 */
function loadPiModule(): Promise<PiModule> {
    if (!cachedModule) {
        cachedModule = import("@earendil-works/pi-coding-agent") as unknown as Promise<PiModule>;
        // 失败不缓存：修好环境（如升级 Node）后重启 Agent 即可重试，同一进程内也不把失败钉死。
        cachedModule.catch(() => {
            cachedModule = null;
        });
    }
    return cachedModule;
}

const defaultDeps: PiDeps = {
    loadModule: loadPiModule,
    nodeVersion: () => process.version,
    callTool: (name, input) => postCanvasAgentTool(loadConfig(), name, input),
    sessionsDir: () => path.join(CONFIG_DIR, "pi-sessions"),
};

/** 把回合附件里的数据 URL 图片转成 Pi prompt 的 images 入参；非图片/无 dataUrl 的附件忽略（Pi 只收图片）。 */
export function piPromptImages(attachments?: AgentAttachment[]): Array<{ type: "image"; data: string; mimeType: string }> {
    const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
    for (const attachment of attachments || []) {
        const dataUrl = String(attachment.dataUrl || "");
        const found = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl);
        if (!found) continue;
        if (!found[1].startsWith("image/") && !(attachment.type || "").startsWith("image")) continue;
        images.push({ type: "image", data: found[2], mimeType: found[1] });
    }
    return images;
}

/** Pi 回合错误分类：只认明确字样（与宿主错误码纪律一致，归不进任何一类就不给码）。 */
export function classifyPiError(message: string): AgentErrorCode | undefined {
    if (/401|403|unauthori[sz]ed|invalid api key|authentication|鉴权|未登录|登录/i.test(message)) return "AUTH_REQUIRED";
    if (/timeout|timed out|超时/i.test(message)) return "UPSTREAM_TIMEOUT";
    if (/fetch failed|network|ECONN|ENOTFOUND|socket/i.test(message)) return "UPSTREAM_ERROR";
    return undefined;
}

/** 从 Pi 工具结果（{content:[{type:"text",text}]}) 抽展示文本；不是这个形状就 JSON 序列化兜底。 */
export function piToolResultText(result: unknown): string {
    const content = result && typeof result === "object" ? (result as { content?: unknown }).content : undefined;
    if (Array.isArray(content)) {
        const texts = content.filter((part): part is { type: string; text: string } => Boolean(part) && typeof part === "object" && (part as { type?: unknown }).type === "text").map((part) => String(part.text || ""));
        if (texts.length) return texts.join("\n");
    }
    if (typeof result === "string") return result;
    try {
        return JSON.stringify(result) ?? "";
    } catch {
        return String(result ?? "");
    }
}

/** 创建一个 Pi provider（deps 可注入，测试用）。 */
export function createPiProvider(deps: PiDeps = defaultDeps): AgentProvider {
    const stoppers = new WeakMap<TurnHandle, () => void>();

    /** 组装运行时：过 Node 闸门 → 加载 Pi 包 → 建 ModelRuntime（用 Pi 自己的 agentDir 配置，与 spike 同形）。 */
    async function prepare(): Promise<{ pi: PiModule; runtime: PiModelRuntime; agentDir: string } | { error: string; code: AgentErrorCode }> {
        if (!nodeVersionSatisfies(deps.nodeVersion())) {
            return { error: `Pi 运行时需要 Node ≥${PI_MIN_NODE_VERSION}，当前 Canvas Agent 运行在 Node ${deps.nodeVersion()}；请升级 Node 后再使用 Pi（其他运行时不受影响）`, code: "PROVIDER_UNAVAILABLE" };
        }
        let pi: PiModule;
        try {
            pi = await deps.loadModule();
        } catch (error) {
            return { error: `Pi 运行时包（@earendil-works/pi-coding-agent）未能加载：${errorMessage(error)}`, code: "PROVIDER_UNAVAILABLE" };
        }
        try {
            const agentDir = pi.getAgentDir();
            const runtime = await pi.ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json") });
            return { pi, runtime, agentDir };
        } catch (error) {
            return { error: `Pi 运行时初始化失败：${errorMessage(error)}`, code: "PROVIDER_UNAVAILABLE" };
        }
    }

    /** 解析本轮模型：turn.model 可为「provider/id」或裸 id；不指定取第一个可用模型；无可用模型返回 null。 */
    async function resolveModel(runtime: PiModelRuntime, requested?: string): Promise<PiModel | null> {
        const available = await runtime.getAvailable();
        if (!available.length) return null;
        const wanted = String(requested || "").trim();
        if (!wanted) return available[0];
        const slash = wanted.indexOf("/");
        if (slash > 0) {
            const model = runtime.getModel(wanted.slice(0, slash), wanted.slice(slash + 1));
            if (model) return model;
        }
        return available.find((model) => model.id === wanted || `${model.provider}/${model.id}` === wanted) || null;
    }

    /** 把画布工具目录组装成 Pi customTools：execute 直落 MCP 同款转发（postCanvasAgentTool），失败按 Pi 工具契约抛错。 */
    function buildCanvasTools(): PiToolDefinition[] {
        return toolsForProfile("internal").map((name) => ({
            name,
            label: name,
            description: toolDescriptions[name],
            parameters: zodToJsonSchema(toolInputSchemas[name], { target: "openApi3", $refStrategy: "none" }),
            // 画布操作彼此有序（建节点→连线→生成的顺序有意义），且服务端按面板串行执行，工具层声明 sequential 与之对齐。
            executionMode: "sequential" as const,
            execute: async (_toolCallId: string, params: unknown) => {
                const result = await deps.callTool(name, params);
                return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }], details: result };
            },
        }));
    }

    async function probe(): Promise<AgentProviderStatus> {
        const prepared = await prepare();
        if ("error" in prepared) return { available: false, version: null, loggedIn: null, detail: prepared.error };
        const version = prepared.pi.VERSION || null;
        try {
            const available = await prepared.runtime.getAvailable();
            const licenseNote = "该包在 package.json 声明 MIT，但包内未附 LICENSE 文件";
            if (!available.length) {
                return { available: true, version, loggedIn: false, detail: `Pi 运行时已就绪，但未检测到可用模型：请先在 Pi 自己的配置目录（${prepared.agentDir}）里配置模型提供商或登录（画布侧无法代为配置）；${licenseNote}` };
            }
            return { available: true, version, loggedIn: true, detail: `Pi 运行时已就绪，可用模型 ${available.length} 个；${licenseNote}` };
        } catch (error) {
            return { available: false, version, loggedIn: null, detail: `Pi 模型目录读取失败：${errorMessage(error)}` };
        }
    }

    async function send(turn: TurnRequest, emit: AgentEmit, handle: TurnHandle): Promise<TurnResult> {
        const fail = (message: string, code: AgentErrorCode): TurnResult => {
            emit("agent_error", agentErrorPayload(message, code));
            emit("agent_done", { agent: "pi", code: 1 });
            return { error: message, aborted: false, code };
        };
        const prepared = await prepare();
        if ("error" in prepared) return fail(prepared.error, prepared.code);
        const { pi, runtime, agentDir } = prepared;
        let model: PiModel | null;
        try {
            model = await resolveModel(runtime, turn.model);
        } catch (error) {
            const message = `Pi 模型目录读取失败：${errorMessage(error)}`;
            return fail(message, classifyPiError(message) || "UPSTREAM_ERROR");
        }
        if (!model) {
            const wanted = String(turn.model || "").trim();
            return fail(
                wanted ? `Pi 当前配置不提供模型「${wanted}」，请重新选择模型` : `Pi 未检测到可用模型：请先在 Pi 自己的配置目录（${agentDir}）里配置模型提供商或登录后再使用`,
                "AUTH_REQUIRED",
            );
        }

        const cwd = String(turn.cwd || "").trim() || process.cwd();
        let session: PiSession | null = null;
        let usage: TurnUsage | undefined;
        let turnError = "";
        let errorCode: AgentErrorCode | undefined;
        let aborted = false;
        try {
            fs.mkdirSync(deps.sessionsDir(), { recursive: true });
            const sessionManager = turn.resumeToken ? pi.SessionManager.open(turn.resumeToken) : pi.SessionManager.create(cwd, deps.sessionsDir());
            // F4 项目记忆注入（B4-a）：复用共享 helper，与 native/codex/claude 注入的是同一份内容；
            // 记忆段作为 appendSystemPrompt 的第二段追加在 AGENT_PROMPT 之后，无记忆时数组与此前逐字一致。
            const memorySection = turn.projectId ? buildProjectMemoryInjection(deps.projectMemoryStore ?? getDefaultProjectMemoryStore(), turn.projectId) : null;
            const loader = new pi.DefaultResourceLoader({ cwd, agentDir, appendSystemPrompt: memorySection ? [AGENT_PROMPT, memorySection] : [AGENT_PROMPT] });
            await loader.reload();
            const created = await pi.createAgentSession({
                cwd,
                agentDir,
                modelRuntime: runtime,
                model,
                sessionManager,
                resourceLoader: loader,
                customTools: buildCanvasTools(),
                noTools: "builtin",
            });
            session = created.session;
            stoppers.set(handle, () => {
                void session?.abort().catch(() => {});
            });
            if (handle.stopRequested) void session.abort().catch(() => {});

            // 事件归一到面板既有 agent_event 方言（与 Claude/ACP 同形）：文本/思考走 item.updated 增量，
            // 工具走 item.started/item.completed，最终文本与 usage 在 message_end 收口。
            let itemSeq = 0;
            let textItemId = "";
            let reasoningItemId = "";
            const unsubscribe = session.subscribe((event) => {
                if (event.type === "message_start" && event.message?.role === "assistant") {
                    itemSeq += 1;
                    textItemId = `pi-text-${itemSeq}`;
                    reasoningItemId = `pi-reasoning-${itemSeq}`;
                } else if (event.type === "message_update" && event.assistantMessageEvent) {
                    const delta = event.assistantMessageEvent;
                    if (delta.type === "text_delta" && delta.delta) emit("agent_event", { agent: "pi", type: "item.updated", item: { type: "agent_message", id: textItemId, delta: String(delta.delta) } });
                    else if (delta.type === "thinking_delta" && delta.delta) emit("agent_event", { agent: "pi", type: "item.updated", item: { type: "reasoning", id: reasoningItemId, delta: String(delta.delta) } });
                } else if (event.type === "tool_execution_start") {
                    emit("agent_event", { agent: "pi", type: "item.started", item: { type: "mcp_tool_call", id: String(event.toolCallId || ""), tool: String(event.toolName || ""), arguments: event.args ?? {} } });
                } else if (event.type === "tool_execution_end") {
                    const base = { type: "mcp_tool_call", id: String(event.toolCallId || ""), tool: String(event.toolName || "") };
                    const text = piToolResultText(event.result);
                    if (event.isError) emit("agent_event", { agent: "pi", type: "item.completed", item: { ...base, error: { message: text || "工具调用失败" } } });
                    else emit("agent_event", { agent: "pi", type: "item.completed", item: { ...base, result: text } });
                } else if (event.type === "message_end" && event.message?.role === "assistant") {
                    const message = event.message;
                    const parts = Array.isArray(message.content) ? message.content : [];
                    const text = parts.filter((part): part is { type: string; text: string } => Boolean(part) && typeof part === "object" && (part as { type?: unknown }).type === "text").map((part) => String(part.text || "")).join("");
                    if (text) emit("agent_event", { agent: "pi", type: "item.completed", item: { type: "agent_message", id: textItemId, text } });
                    if (message.usage) {
                        usage = {
                            input_tokens: typeof message.usage.input === "number" ? message.usage.input : 0,
                            output_tokens: typeof message.usage.output === "number" ? message.usage.output : 0,
                            ...(typeof message.usage.cacheRead === "number" && message.usage.cacheRead > 0 ? { cache_read_input_tokens: message.usage.cacheRead } : {}),
                        };
                    }
                    if (message.stopReason === "error" && !turnError) {
                        turnError = String(message.errorMessage || "Pi 回合失败");
                        errorCode = classifyPiError(turnError);
                    }
                    if (message.stopReason === "aborted") aborted = true;
                }
            });
            try {
                const images = piPromptImages(turn.attachments);
                await session.prompt(turn.userText, images.length ? { images } : undefined);
            } finally {
                unsubscribe();
            }
            const sessionFile = sessionManager.getSessionFile();
            if (handle.stopRequested) aborted = true;
            if (usage) emit("agent_event", { agent: "pi", type: "usage.updated", usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens, ...(usage.cache_read_input_tokens !== undefined ? { cached_input_tokens: usage.cache_read_input_tokens } : {}) } });
            if (turnError && !aborted) emit("agent_error", agentErrorPayload(turnError, errorCode));
            emit("agent_done", { agent: "pi", code: turnError || aborted ? 1 : 0 });
            return {
                ...(sessionFile ? { resumeToken: sessionFile } : turn.resumeToken ? { resumeToken: turn.resumeToken } : {}),
                error: aborted ? "" : turnError,
                aborted,
                ...(aborted ? { code: "ABORTED" as AgentErrorCode } : errorCode ? { code: errorCode } : {}),
                ...(usage ? { usage } : {}),
            };
        } catch (error) {
            const message = errorMessage(error);
            if (handle.stopRequested) {
                emit("agent_done", { agent: "pi", code: 1 });
                return { error: "", aborted: true, code: "ABORTED" };
            }
            return fail(message, classifyPiError(message) || "UPSTREAM_ERROR");
        } finally {
            try {
                session?.dispose();
            } catch {
                // 释放失败不影响回合结论。
            }
        }
    }

    return {
        id: "pi",
        label: "Pi",
        probe,
        // 会话由 Pi 的 SessionManager 落盘续接（stateful）；工具走画布工具桥（与 MCP 同一条执行路径）；
        // 附件只收图片（prompt 的 images 入参）；上下文上限随所选模型变化，运行时不固定。
        // F4 上下文能力：截图回读是面板侧随附件下发（attachments=true 即可）；项目记忆已接入（B4-a，appendSystemPrompt 追加共享注入段）；附件预落未接入，如实报不支持。
        capabilities: () => ({ stateful: true, tools: "mcp", attachments: true, contextWindow: null, context: { projectMemory: true, screenshot: true, attachmentPreland: false } }),
        listModels: async () => {
            const prepared = await prepare();
            if ("error" in prepared) return [];
            try {
                const available = await prepared.runtime.getAvailable();
                return available.map((model) => `${model.provider}/${model.id}`);
            } catch {
                return [];
            }
        },
        // 清单来自 Pi 自身配置目录（~/.pi/agent）里已配置凭据的模型目录。
        modelsSource: "config",
        send,
        stop: async (handle) => {
            handle.stopRequested = true;
            stoppers.get(handle)?.();
        },
    };
}

/** 注册表里的 Pi 单例。 */
export const piProvider: AgentProvider = createPiProvider();
