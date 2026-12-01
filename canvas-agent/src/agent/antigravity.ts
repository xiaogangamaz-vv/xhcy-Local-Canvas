import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { AGENT_PROMPT, CONFIG_DIR } from "../config.js";
import { toolsForProfile } from "../canvas/tool-catalog.js";
import { errorMessage, type JsonRecord } from "../utils/value.js";
import { ACP_CODE_AGENT_REPORTED, ACP_SESSION_TIMEOUT_MS, AcpError, AcpProviderBase, AcpTransport, type AcpCommandResolution, type AcpLaunch, type AcpModelOption } from "./acp.js";
import { canvasAgentMcpCommand } from "./codex-client.js";
import type { TurnRequest } from "./host.js";

/**
 * Antigravity provider：经通用 ACP 基类接 Antigravity CLI 的 `agy acp` 模式，实现形状对齐
 * ComfyReel v1.2.0 的 bot/antigravity.py。与基类默认的差异（都是 Antigravity 的个性）：
 * - 命令解析：PATH 找 agy，再按官方安装落点找（非 Windows 为 ~/.local/bin/agy；Windows 为
 *   LOCALAPPDATA 下 agy/bin、WinGet Packages 的 Google.AntigravityCLI_* 与 WinGet Links）；
 * - MCP 不走 session/new（mcpServers 恒为 []），而是启动前按会话写一份 profile：
 *   <CONFIG_DIR>/profiles/<会话>/config/agents/xhcy-canvas/agent.md（受限 agent 定义）+
 *   config/mcp_config.json（工具逐个 eager 登记），启动参数带 --gemini-dir/--agent/--log-file；
 * - 模型目录来自 ACP 标准 models 字段但 group 恒为空（上游 model_options_from）；
 * - 选模型：目录为空视为未登录；指定模型在 resume 回合也要重选（上游口径），不在目录内如实报错；
 * - unexpected-tool guard（上游 _update_error + _on_request，语义照原样，见下方常量与钩子）；
 * - 会话建立后若 acp.log 出现 "not found, falling back to default"（受限 agent 没加载），
 *   本轮在开始前以 antigravity_agent_fallback 停下（上游 guarded emit 检查点）。
 *
 * 与上游的架构差异（不掩盖）：①上游在启动前向 MCP 的 HTTP 端点现拉 tools/list 拿工具名，
 * 我们的 MCP 只有 stdio 形态、没有 HTTP 端点，工具名改从同一工具目录取（stdio 服务端正是
 * 按 toolsForProfile("internal") 注册的同一份名单，集合等价）；②mcp_config.json 里上游写
 * serverUrl（它的 MCP 是 HTTP），我们写 stdio 的 command/args（canvasAgentMcpCommand），
 * 其余结构（服务名、tools 的 eager 登记）照上游；③我们的 TurnRequest 没有 webSearch 字段，
 * agent.md 的 tools 行恒为空（上游缺省也是 false）；④宿主 TurnUsage 没有上下文字段，
 * 上游 _note_usage 的 usage_update 归并未移植（基类对该 update 走 onExtraUpdate 忽略，
 * 与其他 ACP 家一致）；⑤面板可见的工具名按本仓口径去掉 mcp__xhcy-canvas__ 前缀显示裸名
 * （与 Claude 一致），上游面板显示的是 mcp__<host>__<tool> 形。
 */

const HOST_NAME = "xhcy-canvas";
const HOST_LABEL = "XHCY Canvas";
const COMMAND_NAME = "agy";
const WINGET_PACKAGE_PREFIX = "Google.AntigravityCLI_";
const LOG_FILE = "acp.log";
/** Antigravity 自带工具（不经我们的 MCP）：出现在 tool_call 里不触发 guard（上游 BUILTIN_TOOLS）。 */
export const ANTIGRAVITY_BUILTIN_TOOLS = new Set(["list_resources", "read_resource", "manage_task"]);
/** 网页搜索工具：属预期工具（上游 WEB_TOOLS），但我们的 agent.md 不启用（见文件头说明③）。 */
export const ANTIGRAVITY_WEB_TOOLS = ["search_web"] as const;
const FALLBACK_MARK = "not found, falling back to default";
const BROKEN_MARK = "failed to construct executor";
const CODE_AUTH_REQUIRED = -32000;
const LOGIN_MESSAGE = "Antigravity 尚未登录：请先在终端运行 agy acp --login，或打开 agy 完成登录后重试";
const FALLBACK_MESSAGE = "Antigravity 没有加载本会话的受限 agent，本轮在开始前已被停止";
const MODEL_GONE_MESSAGE = "Antigravity 当前会话已不提供之前选择的模型，请重新选择模型";

/** 未预期工具的 guard 文案（上游 antigravity_unexpected_tool）。 */
export function antigravityUnexpectedToolMessage(name: string): string {
    return `Antigravity 试图使用此处不允许的工具（${name || "(unnamed)"}），本轮已被停止`;
}

/** 在 PATH 中找可执行文件（win32 按 PATHEXT 试扩展名）；找不到返回 null（与 opencode.ts 的 findOnPath 同实现）。 */
function findOnPath(name: string): string | null {
    const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    const exts = process.platform === "win32" ? ["", ...(process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean)] : [""];
    for (const dir of dirs) {
        for (const ext of exts) {
            for (const variant of [ext, ext.toLowerCase()]) {
                const candidate = path.join(dir, name + variant);
                if (fs.existsSync(candidate)) return candidate;
            }
        }
    }
    return null;
}

/** agy 的官方安装落点候选（上游 install_candidates）。 */
export function antigravityInstallCandidates(): string[] {
    if (process.platform !== "win32") return [path.join(os.homedir(), ".local", "bin", "agy")];
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const winget = path.join(local, "Microsoft", "WinGet");
    const packagesDir = path.join(winget, "Packages");
    let packaged: string[] = [];
    try {
        packaged = fs
            .readdirSync(packagesDir)
            .filter((name) => name.startsWith(WINGET_PACKAGE_PREFIX))
            .sort()
            .map((name) => path.join(packagesDir, name, "agy.exe"));
    } catch {
        packaged = [];
    }
    return [path.join(local, "agy", "bin", "agy.exe"), ...packaged, path.join(winget, "Links", "agy.exe")];
}

/** 解析 Antigravity 命令（上游 resolve_command）：PATH 优先，其次官方安装落点。 */
export function resolveAntigravityCommand(): AcpCommandResolution {
    const found = findOnPath(COMMAND_NAME);
    if (found) return { argv: [found], reason: "" };
    for (const candidate of antigravityInstallCandidates()) {
        if (fs.existsSync(candidate)) return { argv: [candidate], reason: "" };
    }
    return { argv: null, reason: "未找到 Antigravity CLI（agy）（请从 antigravity.google 安装，或在 Windows 上运行 winget install Google.AntigravityCLI）" };
}

/** 会话目录名消毒（上游 chat_cwd 同口径）：非法字符替 _、截 64、空则 default。 */
export function antigravityChatDirName(conversationId: string): string {
    return String(conversationId || "default").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "default";
}

/** 每会话工作目录：<CONFIG_DIR>/chats/<会话>（上游 chat_cwd 的落点口径）。 */
export function antigravityChatCwdPath(homeDir: string, conversationId: string): string {
    return path.join(homeDir, "chats", antigravityChatDirName(conversationId));
}

/** 每会话 profile 目录：<CONFIG_DIR>/profiles/<会话目录名>（上游 profile_dir）。 */
export function antigravityProfileDir(homeDir: string, conversationId: string): string {
    return path.join(path.resolve(homeDir), "profiles", antigravityChatDirName(conversationId));
}

/** agent.md 的内容（上游 _AGENT_FILE 模板逐字结构）：受限 agent 定义，excludeDefaultComponents 恒 true。 */
export function antigravityAgentFile(tools: readonly string[], body: string): string {
    return `---\nname: ${HOST_NAME}\ndescription: Works for the user through the ${HOST_LABEL} tools.\ntools: [${tools.join(", ")}]\nexcludeDefaultComponents: true\n---\n${body.trim()}\n`;
}

/**
 * 写本会话的 profile（上游 write_profile）：agent.md + mcp_config.json。
 * mcp_config 的工具逐个登记 eager（上游同结构）；传输坐标按文件头说明②写 stdio command/args。
 */
export function writeAntigravityProfile(profileDir: string, tools: string[], webSearch: boolean): void {
    const agentPath = path.join(profileDir, "config", "agents", HOST_NAME, "agent.md");
    fs.mkdirSync(path.dirname(agentPath), { recursive: true });
    const mcp = canvasAgentMcpCommand();
    const servers = { [HOST_NAME]: { command: mcp.command, args: mcp.args, tools: Object.fromEntries(tools.map((tool) => [tool, { eager: true }])) } };
    fs.writeFileSync(path.join(profileDir, "config", "mcp_config.json"), JSON.stringify({ mcpServers: servers }), "utf8");
    const body = AGENT_PROMPT ? AGENT_PROMPT : `You are the ${HOST_LABEL} agent.`;
    fs.writeFileSync(agentPath, antigravityAgentFile(webSearch ? ANTIGRAVITY_WEB_TOOLS : [], body), "utf8");
}

/** 受限 agent 是否回退到了默认 agent（上游 agent_fell_back）：日志读不到也按回退处理（fail-closed）。 */
export function antigravityAgentFellBack(logPath: string): boolean {
    try {
        return fs.readFileSync(logPath, "utf8").includes(FALLBACK_MARK);
    } catch {
        return true;
    }
}

/** 模型目录（上游 model_options_from）：读 ACP 标准 models.availableModels，group 恒为空。 */
export function antigravityModelOptionsFrom(models: unknown): AcpModelOption[] {
    if (!models || typeof models !== "object") return [];
    const rows: AcpModelOption[] = [];
    for (const raw of Array.isArray((models as JsonRecord).availableModels) ? ((models as JsonRecord).availableModels as unknown[]) : []) {
        const item = raw as JsonRecord;
        const value = String(item.modelId || "");
        if (value) rows.push({ value, label: String(item.name || value) });
    }
    return rows;
}

/** 是否是我们预期的工具（上游 _own_tool）：本机 MCP 工具（mcp_xhcy-canvas_ 前缀）或网页搜索工具。 */
export function antigravityOwnTool(name: string): boolean {
    return name.startsWith(`mcp_${HOST_NAME}_`) || (ANTIGRAVITY_WEB_TOOLS as readonly string[]).includes(name);
}

/** 面板展示名（上游 _shown_name）：mcp_xhcy-canvas_<tool> → mcp__xhcy-canvas__<tool>。 */
export function antigravityShownName(name: string): string {
    const prefix = `mcp_${HOST_NAME}_`;
    return name.startsWith(prefix) ? `mcp__${HOST_NAME}__${name.slice(prefix.length)}` : name;
}

/** Antigravity 运行时：ACP 子进程 + profile/guard 个性钩子；回合执行与事件归一全在 AcpProviderBase。 */
export class AntigravityProvider extends AcpProviderBase {
    readonly id = "antigravity";
    readonly label = "Antigravity";
    private knownCallIds = new Set<string>();
    private liveFails = new Map<string, (error: Error) => void>();
    private currentProfileDir = "";

    protected override resolveCommand(): AcpCommandResolution {
        return resolveAntigravityCommand();
    }

    protected override async launch(turn: TurnRequest, argv: string[]): Promise<{ launch: AcpLaunch } | { launch: null; error: string }> {
        const cwd = antigravityChatCwdPath(CONFIG_DIR, turn.conversationId);
        const profile = antigravityProfileDir(CONFIG_DIR, turn.conversationId);
        this.currentProfileDir = profile;
        try {
            fs.mkdirSync(cwd, { recursive: true });
            // 工具名单与 stdio MCP 服务端注册的同一份目录（见文件头说明①）。
            writeAntigravityProfile(profile, toolsForProfile("internal").map(String), false);
        } catch (error) {
            return { launch: null, error: `Antigravity 无法准备本会话的 profile（${profile}）：${errorMessage(error)}` };
        }
        const log = path.join(profile, LOG_FILE);
        try {
            fs.rmSync(log, { force: true });
        } catch {
            // 删不掉旧日志不阻断回合；回退检查会读到旧内容并如实停下。
        }
        return {
            launch: {
                argv: [...argv, "acp", "--gemini-dir", profile, "--agent", HOST_NAME, "--log-file", log],
                cwd,
                sessionCwd: cwd,
                env: { ...process.env },
                // MCP 走 profile 的 mcp_config.json，session/new 不带 mcpServers（上游 _mcp_servers 恒 []）。
                mcpServers: [],
            },
        };
    }

    protected override catalogFrom(opened: JsonRecord): AcpModelOption[] {
        return antigravityModelOptionsFrom(opened.models);
    }

    /**
     * Antigravity 选模型（上游 _select_model）+ 会话建立后的两件守卫准备：
     * 先查 acp.log 的回退标记（命中以 AGENT_REPORTED 抛出，本轮开始前停下）；再登记本会话的
     * fail 通道供权限 guard 用、清空工具调用 id 表。目录为空视为未登录；resume 回合也重选模型。
     */
    protected override async selectModel(transport: AcpTransport, sessionId: string, turn: TurnRequest, opened: JsonRecord): Promise<string> {
        const log = path.join(this.currentProfileDir, LOG_FILE);
        if (this.currentProfileDir && antigravityAgentFellBack(log)) throw new AcpError(ACP_CODE_AGENT_REPORTED, FALLBACK_MESSAGE);
        this.knownCallIds.clear();
        this.liveFails.set(sessionId, (error) => transport.failPending(error));
        const values = antigravityModelOptionsFrom(opened.models).map((row) => row.value);
        if (!values.length) return LOGIN_MESSAGE;
        const current = this.currentModel(opened);
        if (turn.model && (turn.resumeToken || turn.model !== current)) {
            if (!values.includes(turn.model)) return MODEL_GONE_MESSAGE;
            await transport.request("session/set_model", { sessionId, modelId: turn.model }, { timeoutMs: ACP_SESSION_TIMEOUT_MS });
        }
        return "";
    }

    /**
     * unexpected-tool guard 的 update 侧（上游 _update_error，基类在 prompt 发出后逐条查）：
     * tool_call / 带 name 的 tool_call_update 里，工具名既不是我们的 MCP 工具、也不是网页搜索、
     * 也不在 Antigravity 自带工具清单内 → 致命；正文里出现 executor 构造失败标记 → 致命。
     * 命中的回合以 AGENT_REPORTED 收尾（错误文案即 guard 文案），这条 update 不进事件流——
     * 是「拦截并停回合」，不是静默丢弃后继续。
     */
    protected override updateError(update: JsonRecord): string {
        const kind = String(update.sessionUpdate || "");
        if (kind === "tool_call" || (kind === "tool_call_update" && "name" in update)) {
            const name = String(update.name || "");
            if (!antigravityOwnTool(name) && !ANTIGRAVITY_BUILTIN_TOOLS.has(name)) return antigravityUnexpectedToolMessage(name);
        }
        if (kind === "agent_message_chunk") {
            const text = String(((update.content ?? {}) as JsonRecord).text || "");
            if (text.includes(BROKEN_MARK)) return `Antigravity 无法建立它的 agent：${text.trim().replace(/^⚠\s*/, "")}`;
        }
        return "";
    }

    /**
     * tool_call 改写（上游 _on_update 的前置处理）：title 换成展示名、rawInput 剔除 toolSummary；
     * tool_call_update 若 id 没见过对应的 tool_call 则整条丢弃（改写成未知种类让基类忽略），
     * rawOutput 是字符串时转成 content 文本供基类的结果提取。
     */
    protected override transformUpdate(update: JsonRecord): JsonRecord {
        const kind = String(update.sessionUpdate || "");
        if (kind === "tool_call") {
            const callId = String(update.toolCallId || "");
            if (callId) this.knownCallIds.add(callId);
            const raw = update.rawInput;
            const shown = raw && typeof raw === "object" && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw as JsonRecord).filter(([key]) => key !== "toolSummary")) : {};
            return { ...update, title: antigravityShownName(String(update.name || "")), rawInput: shown };
        }
        if (kind === "tool_call_update") {
            if (!this.knownCallIds.has(String(update.toolCallId || ""))) return { ...update, sessionUpdate: "antigravity_dropped_update" };
            if (typeof update.rawOutput === "string") return { ...update, content: [{ type: "text", text: update.rawOutput }] };
        }
        return update;
    }

    /** 工具名去掉 mcp__xhcy-canvas__ 前缀，与画布工具名对齐（本仓口径，见文件头说明⑤）。 */
    protected override mapToolName(title: string): string {
        const prefix = `mcp__${HOST_NAME}__`;
        return title.startsWith(prefix) ? title.slice(prefix.length) : title;
    }

    /**
     * 权限请求（上游 _on_request）：我们自己的工具直接选 allow_once；其它工具先把本会话回合
     * 以 unexpected-tool guard 收尾，再走基类口径（reject_once）回复——不给第二次放行机会。
     */
    protected override async onClientRequest(method: string, params: JsonRecord): Promise<unknown> {
        if (method !== "session/request_permission") return super.onClientRequest(method, params);
        const tool = String(((params.toolCall ?? {}) as JsonRecord).name || "");
        if (antigravityOwnTool(tool)) {
            for (const raw of Array.isArray(params.options) ? params.options : []) {
                const option = raw as JsonRecord;
                if (option.kind === "allow_once") return { outcome: { outcome: "selected", optionId: option.optionId } };
            }
            return super.onClientRequest(method, params);
        }
        const fail = this.liveFails.get(String(params.sessionId || ""));
        if (fail) fail(new AcpError(ACP_CODE_AGENT_REPORTED, antigravityUnexpectedToolMessage(tool)));
        return super.onClientRequest(method, params);
    }

    /** AGENT_REPORTED 的文案即 guard/回退原文，不拼传输细节；认证错误（-32000）改写成登录引导（上游 _run_turn 同口径）。 */
    protected override mapTurnError(error: Error): string | null {
        if (error instanceof AcpError && error.code === ACP_CODE_AGENT_REPORTED) return error.message;
        if (error instanceof AcpError && error.code === CODE_AUTH_REQUIRED) return LOGIN_MESSAGE;
        return null;
    }
}

/** 注册表里的 Antigravity 单例。 */
export const antigravityProvider = new AntigravityProvider();

/** 中断正在运行的 Antigravity 回合（HTTP 中断入口用，与 interruptClaudeTurn 同口径）。 */
export function interruptAntigravityTurn(conversationId?: string) {
    return antigravityProvider.interruptTurn(conversationId);
}
