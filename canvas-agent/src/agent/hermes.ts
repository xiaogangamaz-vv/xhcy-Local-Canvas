import fs from "node:fs";
import path from "node:path";

import { AGENT_PROMPT, CONFIG_DIR, loadConfig, type CanvasAgentConfig } from "../config.js";
import type { JsonRecord } from "../utils/value.js";
import { ACP_SESSION_TIMEOUT_MS, AcpProviderBase, AcpTransport, type AcpCommandResolution, type AcpLaunch } from "./acp.js";
import { canvasAgentMcpCommand } from "./codex-client.js";
import type { TurnRequest } from "./host.js";

/**
 * Hermes provider：经通用 ACP 基类接 Hermes Agent 的 `hermes acp` 模式，实现形状对齐 ComfyReel
 * v1.2.0 的 bot/hermes.py（远端与本地克隆 v1.0.2 的 hermes.py 逐字一致）。与基类默认的差异：
 * - 命令解析先校验 profile 名（^[a-z0-9][a-z0-9_-]*$），再按配置分流：配了 SSH 主机走远程
 *   （argv=[ssh, host]），否则在本机 PATH 找 hermes；
 * - 可选 profile 经 `-p <name>` 前置到 --version / acp 两条命令（上游 _hermes_args）；
 * - 选模型与上游同序：session/set_model 之后必须再发一次 session/resume 才会生效；
 * - 新会话首个文本块前插入会话前导（上游 _prompt_blocks 插入 host.session_preamble；我们的
 *   前导 = 按 xhcy-canvas 工具面改写的操作前导 HERMES_PREAMBLE + AGENT_PROMPT 通用指令全文，
 *   见 HERMES_SESSION_PREAMBLE）；
 * - 模型目录/当前模型就是 ACP 标准 models 字段，基类默认实现即上游 model_options_from，不覆盖。
 *
 * SSH 远程模式（上游 _launch 的远程分支）：ssh 同一条命令带 -T、BatchMode/ConnectTimeout 与
 * -R 反向隧道（ExitOnForwardFailure），远程以 `sh -lc 'exec hermes … acp'` 启动；隧道与远程
 * 进程就是 ACP 传输进程本身，回合结束/停止时基类拆传输即拆隧道杀进程，生命周期天然绑定。
 * 与上游的架构差异：上游的 MCP 是 HTTP 端点，隧道转发该端点端口、session/new 传 http 型
 * mcpServers；我们的本地模式按 OpenCode 先例传 stdio 型 mcpServers，远程模式照上游传 http 型。
 * F5 起本机 HTTP 服务带标准 MCP-over-HTTP 桥（server/mcp-http.ts，路由 /mcp，在 token 中间件
 * 之后）：远程端点 = config.url + /mcp（隧道改写 host/端口、保留路径），请求头带既有的
 * x-canvas-agent-token——远程回合经 ssh -R 反向隧道回连本机桥，工具面与本地 stdio 同集同口径。
 */

const MCP_SERVER_NAME = "xhcy-canvas";
const PROFILE_RE = /^[a-z0-9][a-z0-9_-]*$/;
const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
export const HERMES_TUNNEL_PORTS = [20000, 59999] as const;

/** 新会话前导（上游 session_preamble 的 xhcy-canvas 版）：先读画布现状、只经 MCP 工具够到画布。 */
export const HERMES_PREAMBLE =
    "[XHCY Canvas] 你正在通过 XHCY Canvas 的聊天为用户工作。用户的画布只能通过本会话挂载的 xhcy-canvas MCP 工具访问；它可能运行在另一台机器上，因此你本机上的 127.0.0.1、本地文件与本地服务都不代表用户的画布。不要用终端、curl 等方式去访问、启动或停止画布服务。开始时先调用 canvas_get_state 读取画布现状，再按用户的任务行动。";

/**
 * 实际插入的新会话前导全文：先 HERMES_PREAMBLE（本会话的操作前导：工具面与首步动作），
 * 后附 AGENT_PROMPT 通用指令全文——Hermes 没有别的系统指令通道，通用指令只能随前导进会话；
 * 顺序取「先具体操作、后通用规则」，与前导在用户正文之前的 framing 位置一致。
 */
export const HERMES_SESSION_PREAMBLE = `${HERMES_PREAMBLE}\n\n${AGENT_PROMPT}`;

/** Hermes 生效配置（由 canvas-agent.json 的 hermes 段解析而来；sshHost 已拼好 user@）。 */
export type HermesSettings = { sshHost: string; profile: string };

/** 解析 canvas-agent.json 的 hermes 段：未配置/字段非法类型一律归为空（本地模式、无 profile）。sshUser 仅在 sshHost 未含 @ 时拼到前面。 */
export function hermesSettingsFrom(config: Pick<CanvasAgentConfig, "hermes"> | null | undefined): HermesSettings {
    const raw = config?.hermes && typeof config.hermes === "object" ? config.hermes : {};
    const host = typeof raw.sshHost === "string" ? raw.sshHost.trim() : "";
    const user = typeof raw.sshUser === "string" ? raw.sshUser.trim() : "";
    const profile = typeof raw.profile === "string" ? raw.profile.trim() : "";
    return { sshHost: host && user && !host.includes("@") ? `${user}@${host}` : host, profile };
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

/** profile 前置参数（上游 _hermes_args）：配了 profile 时命令形如 hermes -p <name> <args…>。 */
export function hermesArgs(profile: string, ...args: string[]): string[] {
    const name = (profile || "").trim();
    return name ? ["-p", name, ...args] : [...args];
}

/**
 * 解析 Hermes 命令（上游 _command 同序）：profile 名非法先报；SSH 主机以 - 开头报非法；
 * 远程模式要求本机有 ssh，argv=[ssh, host]；本地模式在 PATH 找 hermes。
 */
export function resolveHermesCommand(settings: HermesSettings): AcpCommandResolution {
    const name = (settings.profile || "").trim();
    if (name && !PROFILE_RE.test(name)) return { argv: null, reason: `Hermes profile 名「${name}」不合法；只能用小写字母、数字、- 和 _（且以字母或数字开头）`, errorCode: "VALIDATION" };
    const host = (settings.sshHost || "").trim();
    if (host.startsWith("-")) return { argv: null, reason: `Hermes SSH 主机「${host}」不合法；不能以 - 开头`, errorCode: "VALIDATION" };
    if (host) {
        const ssh = findOnPath("ssh");
        if (!ssh) return { argv: null, reason: `未找到 ssh 可执行文件；经 SSH 连接远程 Hermes（${host}）需要本机先装好 ssh` };
        return { argv: [ssh, host], reason: "" };
    }
    const found = findOnPath("hermes");
    if (found) return { argv: [found], reason: "" };
    return { argv: null, reason: "未找到 hermes CLI（请先在本机安装 Hermes Agent 并确保 hermes 在 PATH 中，或在 canvas-agent.json 的 hermes.sshHost 里配置远程主机改走 SSH 模式）" };
}

/** 每会话工作目录（上游 chat_cwd）：<home>/chats/<会话 id 消毒后>，调用方负责建目录。 */
export function hermesChatCwdPath(homeDir: string, conversationId: string): string {
    const safe = String(conversationId || "default").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "default";
    return path.join(homeDir, "chats", safe);
}

/** 反向隧道参数与远程可见的端点地址（上游 tunnel）：把端点的端口转发到远程的 remotePort。 */
export function hermesTunnel(mcpEndpoint: string, remotePort: number): { forward: string[]; url: string } {
    if (!mcpEndpoint) return { forward: [], url: "" };
    let parts: URL;
    try {
        parts = new URL(mcpEndpoint);
    } catch {
        return { forward: [], url: "" };
    }
    const port = parts.port ? Number(parts.port) : parts.protocol === "https:" ? 443 : 80;
    parts.hostname = "127.0.0.1";
    parts.port = String(remotePort);
    return { forward: ["-o", "ExitOnForwardFailure=yes", "-R", `${remotePort}:127.0.0.1:${port}`], url: parts.toString().replace(/\/$/, "") };
}

/** 隧道远程端口在上游区间 [20000, 59999] 内随机取（上游 random.randint 同口径）。 */
export function randomHermesTunnelPort(): number {
    const [low, high] = HERMES_TUNNEL_PORTS;
    return Math.floor(low + Math.random() * (high - low + 1));
}

type HermesDeps = { settings?: () => HermesSettings; mcpEndpoint?: () => string; tunnelPort?: () => number; token?: () => string };

/** Hermes 运行时：ACP 子进程（本地 hermes 或 ssh 远程）+ 上述变体钩子；回合执行与事件归一全在 AcpProviderBase。 */
export class HermesProvider extends AcpProviderBase {
    readonly id = "hermes";
    readonly label = "Hermes";
    private lastMcpServers: unknown[] = [];
    private lastSessionCwd = "";

    constructor(private deps: HermesDeps = {}) {
        super();
    }

    private settings(): HermesSettings {
        return this.deps.settings ? this.deps.settings() : hermesSettingsFrom(loadConfig());
    }

    /** 远程模式的 MCP 端点：默认取本机 Canvas Agent 的 /mcp 桥地址（F5）；隧道改写时保留 /mcp 路径。 */
    private mcpEndpoint(): string {
        if (this.deps.mcpEndpoint) return this.deps.mcpEndpoint();
        const base = (loadConfig().url || "").replace(/\/$/, "");
        return base ? `${base}/mcp` : "";
    }

    /** 远程 MCP 请求头里的连接 token（与 /api/tools 同一套 x-canvas-agent-token 鉴权）。 */
    private mcpToken(): string {
        return this.deps.token ? this.deps.token() : loadConfig().token || "";
    }

    protected override resolveCommand(): AcpCommandResolution {
        return resolveHermesCommand(this.settings());
    }

    /** 版本命令：本地直接 hermes [-p profile] --version；远程经 ssh 在远程机上跑同一条（上游 _version_argv）。 */
    protected override versionArgv(argv: string[]): string[] {
        const { sshHost, profile } = this.settings();
        if (sshHost) return [...argv.slice(0, -1), ...SSH_OPTIONS, argv[argv.length - 1], `sh -lc 'hermes ${hermesArgs(profile, "--version").join(" ")}'`];
        return [...argv, ...hermesArgs(profile, "--version")];
    }

    protected override async launch(turn: TurnRequest, argv: string[]): Promise<{ launch: AcpLaunch } | { launch: null; error: string }> {
        const { sshHost, profile } = this.settings();
        const cwd = hermesChatCwdPath(CONFIG_DIR, turn.conversationId);
        try {
            fs.mkdirSync(cwd, { recursive: true });
        } catch {
            // 建目录失败不阻断回合：进程会在 spawn 阶段如实报错。
        }
        if (!sshHost) {
            const mcp = canvasAgentMcpCommand();
            const mcpServers: unknown[] = [{ name: MCP_SERVER_NAME, command: mcp.command, args: mcp.args, env: [] }];
            this.lastMcpServers = mcpServers;
            this.lastSessionCwd = cwd;
            return { launch: { argv: [...argv, ...hermesArgs(profile, "acp")], cwd, sessionCwd: cwd, env: { ...process.env }, mcpServers } };
        }
        const port = this.deps.tunnelPort ? this.deps.tunnelPort() : randomHermesTunnelPort();
        const { forward, url } = hermesTunnel(this.mcpEndpoint(), port);
        const token = this.mcpToken();
        const mcpServers: unknown[] = url ? [{ type: "http", name: MCP_SERVER_NAME, url, headers: token ? [{ name: "x-canvas-agent-token", value: token }] : [] }] : [];
        this.lastMcpServers = mcpServers;
        this.lastSessionCwd = ".";
        return {
            launch: {
                argv: [...argv.slice(0, -1), "-T", ...SSH_OPTIONS, ...forward, argv[argv.length - 1], `sh -lc 'exec hermes ${hermesArgs(profile, "acp").join(" ")}'`],
                cwd,
                sessionCwd: ".",
                env: { ...process.env },
                mcpServers,
            },
        };
    }

    /** 会话前导只在新会话插入（基类按 turn.resumeToken 是否为空决定），文案见 HERMES_SESSION_PREAMBLE（操作前导 + 通用指令）。本地与 SSH 远程共用此组装点。 */
    protected override promptPreamble(_turn: TurnRequest): string {
        return HERMES_SESSION_PREAMBLE;
    }

    /**
     * Hermes 选模型（上游 _select_model）：set_model 后必须再 session/resume 一次才生效；
     * 两步的传输错误都不吞，如实冒泡成回合错误。launch 时的 mcpServers/sessionCwd 经成员暂存带入。
     */
    protected override async selectModel(transport: AcpTransport, sessionId: string, turn: TurnRequest, opened: JsonRecord): Promise<string> {
        const current = this.currentModel(opened);
        if (turn.model && turn.model !== current) {
            await transport.request("session/set_model", { sessionId, modelId: turn.model }, { timeoutMs: ACP_SESSION_TIMEOUT_MS });
            await transport.request("session/resume", { sessionId, cwd: this.lastSessionCwd, mcpServers: this.lastMcpServers }, { timeoutMs: ACP_SESSION_TIMEOUT_MS });
        }
        return "";
    }
}

/** 注册表里的 Hermes 单例。 */
export const hermesProvider = new HermesProvider();

/** 中断正在运行的 Hermes 回合（HTTP 中断入口用，与 interruptClaudeTurn 同口径）。 */
export function interruptHermesTurn(conversationId?: string) {
    return hermesProvider.interruptTurn(conversationId);
}
