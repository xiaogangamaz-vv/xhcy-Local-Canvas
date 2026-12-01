import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { AGENT_PROMPT, CONFIG_DIR } from "../config.js";
import { errorMessage, type JsonRecord } from "../utils/value.js";
import { ACP_SESSION_TIMEOUT_MS, AcpError, AcpProviderBase, AcpTransport, type AcpCommandResolution, type AcpLaunch, type AcpModelOption } from "./acp.js";
import { canvasAgentMcpCommand } from "./codex-client.js";
import type { TurnRequest, TurnUsage } from "./host.js";
import type { AgentEmit } from "./types.js";

/**
 * CodeBuddy provider：经通用 ACP 基类接腾讯 CodeBuddy Code CLI 的 `--acp` 模式，实现形状对齐
 * ComfyReel v1.2.0 的 bot/codebuddy.py（本地克隆与远端 v1.2.0 该文件逐字一致，已核对）。
 * 与基类默认行为的差异（均为 CodeBuddy 的 ACP 变体，逐项对应上游）：
 * - 命令解析：PATH 的 codebuddy（win32 先试 codebuddy.exe）→ 官方安装落点；win32 上找到的是
 *   .cmd/.bat 垫片时，优先改走 node + 包内 bin/codebuddy 脚本，都不行才走 cmd 垫片；
 * - 启动参数固定带 `--acp --tools mcp__xhcy-canvas`（只留本机画布 MCP；上游还会按回合的
 *   web_search 开关追加 WebSearch/WebFetch，我们的 TurnRequest 没有该开关，不追加）、
 *   `--append-system-prompt` 注入共用 Agent 提示词（上游 host.claude_prompt 的对应物）；
 * - quiet 设置：专属 home 里落一份 codebuddy-quiet-settings.json（{"disableAllHooks":true}）并以
 *   --settings 传入，另加两个 CODEBUDDY_DISABLE_* 环境变量（上游在 host.quiet_home 时启用，
 *   正式宿主 guide.py 里 quiet_home=True，故这里恒开）；
 * - 模型目录在 session 响应的 models.availableModels（形状同 ACP 标准），但 label 要拼上
 *   description（name · description），group 恒空；
 * - tool_call 的真实工具名在 _meta["codebuddy.ai/toolName"] 里（title 不可靠）：归一前用它替换
 *   title；status=in_progress 的 tool_call 帧与重复帧丢弃；tool_call_update 的 content 里有
 *   「文本块装着一串 JSON 内容块」的双层包装，完成时先解开再取文本；
 * - 用量不走 prompt 响应，走 usage_update 通知的 _meta.usage（OpenAI 风格字段，增量语义）：
 *   在 provider 内累计后按宿主 usage.updated 形状发出；
 * - 权限请求：工具是本机画布 MCP 或 WebSearch/WebFetch 时选 allow_once，其余仍走基类 reject_once；
 * - 回合错误 data.category === "auth" 时改写成登录引导；
 * - teardown 不等进程自行退出（closeWaitMs=0，上游 close_timeout_s=0.0）。
 * 专属 home 落在 ~/.xhcy-canvas/codebuddy-home（上游对应 app_path("bot-home-codebuddy")），
 * 回合 cwd 与 session cwd 都用它；可用 XHCY_CODEBUDDY_HOME 覆盖（测试用）。
 */

const MCP_SERVER_NAME = "xhcy-canvas";
const PACKAGE_SCRIPT = ["node_modules", "@tencent-ai", "codebuddy-code", "bin", "codebuddy"] as const;
const QUIET_SETTINGS_FILE = "codebuddy-quiet-settings.json";
const SPAWN_ENV = { CODEBUDDY_DEFER_TOOL_LOADING: "false" };
const QUIET_ENV = { CODEBUDDY_DISABLE_SYSTEM_REMINDER_MD: "1", CODEBUDDY_DISABLE_AUTO_MEMORY: "1" };
const TOOL_NAME_META = "codebuddy.ai/toolName";
const WEB_TOOLS = ["WebSearch", "WebFetch"] as const;
const NOT_FOUND_MESSAGE = "未找到 CodeBuddy Code：请用 CodeBuddy Code 文档里的安装器安装，或运行 npm install -g @tencent-ai/codebuddy-code";
const LOGIN_MESSAGE = "CodeBuddy 尚未登录：请先在终端运行 codebuddy，并用 /login 登录后重试";

/** 在 PATH 中找可执行文件（win32 按 PATHEXT 试扩展名）；找不到返回 null。 */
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

/** CodeBuddy 官方安装脚本的落点（win32 在 LOCALAPPDATA/codebuddy/bin，其余 ~/.local/bin）。 */
function nativeInstallPath(): string {
    if (process.platform === "win32") {
        const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
        return path.join(local, "codebuddy", "bin", "codebuddy.exe");
    }
    return path.join(os.homedir(), ".local", "bin", "codebuddy");
}

/** 解析 CodeBuddy 命令（与上游 resolve_command 同序、同分支）。 */
export function resolveCodebuddyCommand(): AcpCommandResolution {
    const found = (process.platform === "win32" ? findOnPath("codebuddy.exe") : null) || findOnPath("codebuddy");
    if (!found) {
        const native = nativeInstallPath();
        if (fs.existsSync(native)) return { argv: [native], reason: "" };
        return { argv: null, reason: NOT_FOUND_MESSAGE };
    }
    if (process.platform !== "win32" || path.extname(found).toLowerCase() === ".exe") return { argv: [found], reason: "" };
    // win32 垫片（.cmd/.bat）：优先 node 直跑包内脚本（上游同口径），脚本或 node 缺失才退回 cmd 垫片。
    const script = path.join(path.dirname(found), ...PACKAGE_SCRIPT);
    const node = findOnPath("node");
    if (fs.existsSync(script) && node) return { argv: [node, script], reason: "" };
    return { argv: ["cmd.exe", "/d", "/c", "call", found.replace(/\.[^.]*$/, ".cmd")], reason: "" };
}

/** CodeBuddy 专属 home 目录（回合 cwd；quiet 设置文件落在这里）。 */
export function codebuddyHomeDir(): string {
    return process.env.XHCY_CODEBUDDY_HOME || path.join(CONFIG_DIR, "codebuddy-home");
}

/** 从 session 响应的 models 字段提取模型目录（label 拼 description，group 恒空；与上游 model_options_from 一致）。 */
export function codebuddyModelOptionsFrom(models: unknown): AcpModelOption[] {
    if (!models || typeof models !== "object") return [];
    const rows: AcpModelOption[] = [];
    for (const raw of Array.isArray((models as JsonRecord).availableModels) ? ((models as JsonRecord).availableModels as unknown[]) : []) {
        const item = raw as JsonRecord;
        const value = String(item.modelId || "");
        if (!value) continue;
        const name = String(item.name || value);
        const note = String(item.description || "");
        rows.push({ value, label: note ? `${name} · ${note}` : name, group: "" });
    }
    return rows;
}

/**
 * 解开 CodeBuddy 工具结果的双层包装：content 里的文本块若其文本本身是一串 JSON 内容块
 * （每块都是带 type 的对象），就用解出的块替换该项；解不开或形状不符的原样保留
 * （与上游 unpack_tool_content 一致）。
 */
export function unpackToolContent(content: unknown): unknown[] {
    const out: unknown[] = [];
    for (const raw of Array.isArray(content) ? content : []) {
        const item = raw as JsonRecord | null;
        const inner = item && typeof item === "object" ? ((item.type === "content" ? item.content : item) as JsonRecord | null) : null;
        let blocks: unknown = null;
        if (inner && inner.type === "text") {
            try {
                blocks = JSON.parse(String(inner.text || ""));
            } catch {
                blocks = null;
            }
        }
        if (Array.isArray(blocks) && blocks.length && blocks.every((block) => block !== null && typeof block === "object" && Boolean((block as JsonRecord).type))) out.push(...blocks);
        else out.push(raw);
    }
    return out;
}

/** CodeBuddy 运行时：ACP 子进程 + 上述变体钩子；回合执行与事件归一全在 AcpProviderBase。 */
export class CodeBuddyProvider extends AcpProviderBase {
    readonly id = "codebuddy";
    readonly label = "CodeBuddy";
    protected override closeWaitMs = 0;
    protected override stopReasonErrors: Record<string, string> = {
        max_tokens: "CodeBuddy 在本轮输出上限处停止",
        refusal: "CodeBuddy 拒绝继续本轮",
        max_turn_requests: "CodeBuddy 已达到本轮最大模型请求数",
    };
    /** 本回合已发过 started 的 tool_call id（transformUpdate 去重用；每回合在 launch 时清空）。 */
    private seenToolCalls = new Set<string>();
    /** usage_update 是增量：在 provider 内累计（上游 merge_usage 同语义），launch 时清零。 */
    private usageTotals: TurnUsage | null = null;

    protected override resolveCommand(): AcpCommandResolution {
        return resolveCodebuddyCommand();
    }

    protected override async launch(_turn: TurnRequest, argv: string[]): Promise<{ launch: AcpLaunch } | { launch: null; error: string }> {
        this.seenToolCalls.clear();
        this.usageTotals = null;
        const home = codebuddyHomeDir();
        const settingsPath = path.join(home, QUIET_SETTINGS_FILE);
        try {
            fs.mkdirSync(home, { recursive: true });
            fs.writeFileSync(settingsPath, JSON.stringify({ disableAllHooks: true }), "utf8");
        } catch (error) {
            return { launch: null, error: `CodeBuddy 专属目录准备失败：${errorMessage(error)}` };
        }
        const args = ["--acp", "--tools", `mcp__${MCP_SERVER_NAME}`, "--append-system-prompt", AGENT_PROMPT, "--settings", settingsPath];
        // MCP_TOOL_TIMEOUT=600000ms：ask_user 最长要等用户应答 540 秒（与 _cli_common.base_spawn_env 的
        // MCP_TOOL_TIMEOUT 同口径；用户已显式设置时尊重其值）。
        const env: NodeJS.ProcessEnv = { ...process.env, MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT || "600000", ...SPAWN_ENV, ...QUIET_ENV };
        const mcp = canvasAgentMcpCommand();
        return {
            launch: {
                argv: [...argv, ...args],
                cwd: home,
                sessionCwd: home,
                env,
                // MCP 注入走 ACP 的 session/new mcpServers 参数：stdio 形状指向本机 Canvas Agent 的 MCP 入口（与 Codex/Claude 同一条命令）。
                mcpServers: [{ name: MCP_SERVER_NAME, command: mcp.command, args: mcp.args, env: [] }],
            },
        };
    }

    protected override catalogFrom(opened: JsonRecord): AcpModelOption[] {
        return codebuddyModelOptionsFrom(opened.models);
    }

    /** CodeBuddy 选模型：与当前一致时不动，否则走 ACP 标准的 session/set_model（与上游 _select_model 一致）。 */
    protected override async selectModel(transport: AcpTransport, sessionId: string, turn: TurnRequest, opened: JsonRecord): Promise<string> {
        const current = String(((opened.models ?? {}) as JsonRecord).currentModelId || "");
        if (!turn.model || turn.model === current) return "";
        try {
            await transport.request("session/set_model", { sessionId, modelId: turn.model }, { timeoutMs: ACP_SESSION_TIMEOUT_MS });
            return "";
        } catch (error) {
            return `CodeBuddy 切换模型失败：${errorMessage(error)}`;
        }
    }

    /** 工具名去掉 mcp__xhcy-canvas__ 前缀，与画布工具名对齐（_meta 给的真实名仍带前缀时）。 */
    protected override mapToolName(title: string): string {
        const prefix = `mcp__${MCP_SERVER_NAME}__`;
        return title.startsWith(prefix) ? title.slice(prefix.length) : title;
    }

    /**
     * 归一前改写（上游 _on_update 的前置处理）：tool_call 用 _meta 的真实工具名替换 title，
     * in_progress 帧与已见过的 tool_call 帧改写成未知种类丢弃；完成的 tool_call_update 先解开 content 双层包装。
     */
    protected override transformUpdate(update: JsonRecord): JsonRecord {
        const kind = String(update.sessionUpdate || "");
        if (kind === "tool_call") {
            const callId = String(update.toolCallId || "");
            if (update.status === "in_progress" || this.seenToolCalls.has(callId)) return { ...update, sessionUpdate: "codebuddy_duplicate_tool_call" };
            this.seenToolCalls.add(callId);
            const tool = ((update._meta ?? {}) as JsonRecord)[TOOL_NAME_META];
            return tool ? { ...update, title: String(tool) } : update;
        }
        if (kind === "tool_call_update" && (update.status === "completed" || update.status === "failed")) {
            return { ...update, content: unpackToolContent(update.content) };
        }
        return update;
    }

    /** usage_update 通知：把 _meta.usage 的增量累计后按宿主 usage.updated 形状发出（上游 _note_usage + merge_usage）。 */
    protected override onExtraUpdate(update: JsonRecord, emit: AgentEmit): void {
        if (String(update.sessionUpdate || "") !== "usage_update") return;
        const raw = ((update._meta ?? {}) as JsonRecord).usage as JsonRecord | undefined;
        if (!raw || typeof raw !== "object") return;
        const prompt = Number(raw.prompt_tokens) || 0;
        const cached = Number(raw.prompt_cache_hit_tokens) || 0;
        const completion = Number(raw.completion_tokens) || 0;
        const totals: TurnUsage = {
            input_tokens: (this.usageTotals?.input_tokens ?? 0) + (prompt - cached),
            output_tokens: (this.usageTotals?.output_tokens ?? 0) + completion,
            cache_read_input_tokens: (this.usageTotals?.cache_read_input_tokens ?? 0) + cached,
        };
        this.usageTotals = totals;
        emit("agent_event", {
            agent: this.id,
            type: "usage.updated",
            usage: { input_tokens: totals.input_tokens, output_tokens: totals.output_tokens, cached_input_tokens: totals.cache_read_input_tokens ?? 0 },
        });
    }

    /** 权限请求：本机画布 MCP 与 WebSearch/WebFetch 选 allow_once（上游 _on_request 同口径），其余走基类 reject_once。 */
    protected override async onClientRequest(method: string, params: JsonRecord): Promise<unknown> {
        if (method === "session/request_permission") {
            const toolCall = (params.toolCall ?? {}) as JsonRecord;
            const tool = String(((toolCall._meta ?? {}) as JsonRecord)[TOOL_NAME_META] || "");
            if (tool.startsWith(`mcp__${MCP_SERVER_NAME}__`) || (WEB_TOOLS as readonly string[]).includes(tool)) {
                for (const raw of Array.isArray(params.options) ? params.options : []) {
                    const option = raw as JsonRecord;
                    if (option.kind === "allow_once") return { outcome: { outcome: "selected", optionId: option.optionId } };
                }
            }
        }
        return super.onClientRequest(method, params);
    }

    /** 认证类错误（error.data.category === "auth"）改写成登录引导（上游 codebuddy_login）。 */
    protected override mapTurnError(error: Error): string | null {
        if (error instanceof AcpError && error.data && typeof error.data === "object" && (error.data as JsonRecord).category === "auth") return LOGIN_MESSAGE;
        return null;
    }
}

/** 注册表里的 CodeBuddy 单例。 */
export const codebuddyProvider = new CodeBuddyProvider();

/** 中断正在运行的 CodeBuddy 回合（HTTP 中断入口用，与 interruptOpencodeTurn 同口径）。 */
export function interruptCodebuddyTurn(conversationId?: string) {
    return codebuddyProvider.interruptTurn(conversationId);
}
