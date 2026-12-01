import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { AGENT_PROMPT, CONFIG_DIR } from "../config.js";
import { errorMessage, type JsonRecord } from "../utils/value.js";
import { ACP_CODE_AGENT_REPORTED, AcpError, AcpProviderBase, AcpTransport, type AcpCommandResolution, type AcpLaunch, type AcpModelOption } from "./acp.js";
import { canvasAgentMcpCommand } from "./codex-client.js";
import type { AgentErrorCode, TurnRequest } from "./host.js";

/**
 * OpenCode provider：经通用 ACP 基类接 OpenCode CLI 的 `opencode acp` 模式，实现形状对齐
 * ComfyReel v1.2.0 的 bot/opencode.py。与基类默认行为的差异（都是 OpenCode 的 ACP 变体）：
 * - 模型目录不在 ACP 标准的 models 字段里，而在 session/new 响应的 configOptions（id="model" 条目）；
 * - 选模型走 session/set_config_option（configId="model"），不是 session/set_model；
 * - tool_call 首帧常不带 rawInput，基类 deferToolCallUntilInput 打开，等 update 带上再发 started；
 * - 工具名形如 xhcy-canvas_<工具名>，映射时去掉前缀与画布工具名对齐；
 * - 上游流错误不走协议通道，而是打在 stderr 日志行里（message="stream error"），靠 stderr 识别后
 *   以 ACP_CODE_AGENT_REPORTED 收尾回合（与上游 transport.fail 同口径）。
 * 权限请求仍走基类口径（一律 reject_once）——上游 OpenCode 会对自家 MCP 工具选 allow_once，
 * 但我们的启动配置已把 xhcy-canvas_* 工具设为 allow，正常不会走到权限询问，故不放行。
 */

const COMMAND_NAMES = ["opencode", "opencode2"] as const;
const MCP_SERVER_NAME = "xhcy-canvas";
const GUIDE_FILE = "opencode-guide.md";
const SPAWN_ENV = { OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_AUTOUPDATE: "1" };
const CODE_AUTH_REQUIRED = -32000;
const NO_MODELS_TEXT = "No models are available";
const LOGIN_MESSAGE = "OpenCode 没有可用模型：可能尚未登录或未配置模型提供商，请先在终端运行 opencode auth login 完成配置后重试";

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

/** OpenCode 官方安装脚本的落点（~/.opencode/bin）。 */
function nativeInstallPath(): string {
    return path.join(os.homedir(), ".opencode", "bin", process.platform === "win32" ? "opencode.exe" : "opencode");
}

/** 解析 OpenCode 命令（与上游 resolve_command 同序：PATH 的 opencode → 官方安装落点 → PATH 的 opencode2）。 */
export function resolveOpencodeCommand(): AcpCommandResolution {
    const [primary, fallback] = COMMAND_NAMES;
    const found = findOnPath(primary);
    if (found) return { argv: [found], reason: "" };
    const native = nativeInstallPath();
    if (fs.existsSync(native)) return { argv: [native], reason: "" };
    const fallbackFound = findOnPath(fallback);
    if (fallbackFound) return { argv: [fallbackFound], reason: "" };
    return { argv: null, reason: "未找到 opencode CLI（请先安装 OpenCode，并确保 opencode 在 PATH 中）" };
}

/** OpenCode 大版本代际：主版本号 ≥2 为第二代（配置形状与 acp 参数都不同）。 */
export function opencodeGeneration(version: string | null): number {
    const found = /(\d+)\.\d+/.exec(version || "");
    return found && Number(found[1]) >= 2 ? 2 : 1;
}

/**
 * OpenCode 启动配置（经 OPENCODE_CONFIG_CONTENT 注入）：默认拒绝全部工具，只放行本机画布 MCP
 * （xhcy-canvas_*）。我们没有上游的 web_search 开关，webfetch/websearch 不放行。
 */
export function opencodeLaunchConfig(gen: number, guidePath: string): JsonRecord {
    const tool = `${MCP_SERVER_NAME}_*`;
    const config: JsonRecord =
        gen === 1
            ? { permission: { "*": "deny", [tool]: "allow" }, share: "disabled" }
            : {
                  permissions: [
                      { action: "*", resource: "*", effect: "deny" },
                      { action: tool, resource: "*", effect: "allow" },
                  ],
              };
    if (guidePath) config.instructions = [guidePath];
    return config;
}

/** configOptions 里 id="model" 的条目（OpenCode 的模型目录所在）。 */
function modelEntry(configOptions: unknown): JsonRecord {
    for (const raw of Array.isArray(configOptions) ? configOptions : []) {
        const option = raw as JsonRecord;
        if (option && option.id === "model") return option;
    }
    return {};
}

/** 从 session/new 响应的 configOptions 提取模型目录（label 去掉提供商前缀，group 为提供商段）。 */
export function opencodeModelOptionsFrom(configOptions: unknown): AcpModelOption[] {
    const rows: AcpModelOption[] = [];
    for (const raw of Array.isArray(modelEntry(configOptions).options) ? (modelEntry(configOptions).options as unknown[]) : []) {
        const option = raw as JsonRecord;
        const value = String(option.value || "");
        if (!value) continue;
        const name = String(option.name || value);
        const label = name.includes("/") ? name.slice(name.indexOf("/") + 1).trim() || name : name;
        rows.push({ value, label, ...(value.includes("/") ? { group: value.split("/", 1)[0] } : {}) });
    }
    return rows;
}

const STREAM_ERROR_RE = /\berror(?:\.\w+)*=("(?:[^"\\]|\\.)*")/;
const ERROR_CLASS_RE = /^AI_\w+: /;

/** 从 OpenCode 的 stderr 日志行里识别上游流错误（与上游 stream_error_in 同口径）；不是流错误返回空串。 */
export function opencodeStreamErrorIn(line: string): string {
    if (!line.includes('message="stream error"') || line.includes("small=true")) return "";
    const found = STREAM_ERROR_RE.exec(line);
    if (!found) return "stream error";
    let text: string;
    try {
        text = String(JSON.parse(found[1]));
    } catch {
        text = found[1].replace(/^"|"$/g, "");
    }
    return text.replace(ERROR_CLASS_RE, "");
}

/** OpenCode 运行时：ACP 子进程 + 上述变体钩子；回合执行与事件归一全在 AcpProviderBase。 */
export class OpenCodeProvider extends AcpProviderBase {
    readonly id = "opencode";
    readonly label = "OpenCode";
    protected override deferToolCallUntilInput = true;
    private stderrTails = new WeakMap<object, string>();

    protected override resolveCommand(): AcpCommandResolution {
        return resolveOpencodeCommand();
    }

    protected override async launch(turn: TurnRequest, argv: string[]): Promise<{ launch: AcpLaunch } | { launch: null; error: string; code?: AgentErrorCode }> {
        const status = await this.probe();
        if (!status.available) return { launch: null, error: status.detail || "OpenCode CLI 不可用", code: "PROVIDER_UNAVAILABLE" };
        const gen = opencodeGeneration(status.version);
        const cwd = String(turn.cwd || "").trim() || process.cwd();
        // 与上游同口径：把共用 Agent 提示词写成 guide 文件，经 config 的 instructions 注入（写失败则不带）。
        let guide = "";
        try {
            fs.mkdirSync(CONFIG_DIR, { recursive: true });
            const guidePath = path.join(CONFIG_DIR, GUIDE_FILE);
            fs.writeFileSync(guidePath, AGENT_PROMPT, "utf8");
            guide = guidePath;
        } catch {
            guide = "";
        }
        const config = opencodeLaunchConfig(gen, guide);
        const env: NodeJS.ProcessEnv = { ...process.env, ...SPAWN_ENV, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) };
        // 第一代 acp 需要显式 --cwd 与日志参数；第二代只留 acp 子命令（与上游 _launch 同口径）。
        const args = gen === 1 ? ["acp", "--print-logs", "--log-level", "ERROR", "--cwd", cwd] : ["acp"];
        const mcp = canvasAgentMcpCommand();
        return {
            launch: {
                argv: [...argv, ...args],
                cwd,
                sessionCwd: cwd,
                env,
                // MCP 注入走 ACP 的 session/new mcpServers 参数：stdio 形状指向本机 Canvas Agent 的 MCP 入口（与 Codex/Claude 同一条命令）。
                mcpServers: [{ name: MCP_SERVER_NAME, command: mcp.command, args: mcp.args, env: [] }],
            },
        };
    }

    protected override catalogFrom(opened: JsonRecord): AcpModelOption[] {
        return opencodeModelOptionsFrom(opened.configOptions);
    }

    protected override currentModel(opened: JsonRecord): string {
        return String(modelEntry(opened.configOptions).currentValue || "");
    }

    /** OpenCode 选模型：无任何可用模型视为未登录；指定模型不在目录内如实报错；在目录内走 set_config_option。 */
    protected override async selectModel(transport: AcpTransport, sessionId: string, turn: TurnRequest, opened: JsonRecord): Promise<string> {
        const values = opencodeModelOptionsFrom(opened.configOptions).map((row) => row.value);
        if (!values.length) return LOGIN_MESSAGE;
        const current = this.currentModel(opened);
        if (turn.model && turn.model !== current) {
            if (!values.includes(turn.model)) return `OpenCode 当前会话不提供模型「${turn.model}」，请重新选择模型`;
            try {
                await transport.request("session/set_config_option", { sessionId, configId: "model", value: turn.model }, { timeoutMs: 120_000 });
            } catch (error) {
                return `OpenCode 切换模型失败：${errorMessage(error)}`;
            }
        }
        return "";
    }

    /** 工具名去掉 xhcy-canvas_ 前缀，与画布工具名（session 工具名）对齐。 */
    protected override mapToolName(title: string): string {
        const prefix = `${MCP_SERVER_NAME}_`;
        return title.startsWith(prefix) ? title.slice(prefix.length) : title;
    }

    /** stderr 流错误识别：攒行后逐行匹配，命中即以 AGENT_REPORTED 收尾在途请求（上游 transport.fail 口径）。 */
    protected override onTransportStderr(text: string, fail: (error: Error) => void): void {
        const tail = (this.stderrTails.get(fail) || "") + text;
        const lines = tail.split("\n");
        this.stderrTails.set(fail, lines.pop() || "");
        for (const line of lines) {
            const failure = opencodeStreamErrorIn(line);
            if (failure) fail(new AcpError(ACP_CODE_AGENT_REPORTED, failure));
        }
    }

    /** 认证类错误（-32000 / 无可用模型文案）统一改写成登录引导。 */
    protected override mapTurnError(error: Error): string | null {
        if (error instanceof AcpError && error.code === CODE_AUTH_REQUIRED) return LOGIN_MESSAGE;
        if (error.message.includes(NO_MODELS_TEXT)) return LOGIN_MESSAGE;
        return null;
    }
}

/** 注册表里的 OpenCode 单例。 */
export const opencodeProvider = new OpenCodeProvider();

/** 中断正在运行的 OpenCode 回合（HTTP 中断入口用，与 interruptClaudeTurn 同口径）。 */
export function interruptOpencodeTurn(conversationId?: string) {
    return opencodeProvider.interruptTurn(conversationId);
}
