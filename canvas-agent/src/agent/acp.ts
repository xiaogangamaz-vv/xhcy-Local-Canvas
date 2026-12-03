import { spawn, type ChildProcess } from "node:child_process";

import { errorMessage, type JsonRecord } from "../utils/value.js";
import { agentErrorPayload, isMissingExecutableError, type AgentErrorCode, type AgentModelsSource, type AgentProvider, type AgentProviderCapabilities, type AgentProviderStatus, type TurnHandle, TurnRequest, type TurnResult, type TurnUsage } from "./host.js";
import type { AgentEmit } from "./types.js";

/**
 * 通用 ACP（Agent Client Protocol）客户端基类：协议形状对齐 ComfyReel agentkit 的 bot/_acp.py 与
 * bot/_acp_provider.py。传输是子进程 stdio 上的 newline-delimited JSON-RPC；会话生命周期为
 * initialize → session/new（或带 resumeToken 时 session/resume）→ session/prompt；回合内事件由
 * session/update 通知驱动，归一成与内置 Agent / Claude 同形的 agent_event item 方言发给面板。
 *
 * provider 只提供：descriptor（id/label）、命令解析、版本探针、启动方式（launch 钩子：最终 argv /
 * cwd / env / mcpServers）与个性钩子（模型目录来源、选模型方式、工具名映射、stopReason 文案等）；
 * 进程管理、pending 请求配对、事件归一、停止语义都在本基类。
 *
 * 边界值（与 ComfyReel 同口径，此前已随批次计划向用户披露）：普通请求超时 60 秒、会话类请求
 * 120 秒、prompt 回合空闲超时 600 秒且硬上限 4 小时、stop 的 cancel 宽限期 8 秒、工具结果文本
 * 截断 4000 字符、stderr 留存上限 64KB。
 */
export const ACP_PROTOCOL_VERSION = 1;
export const ACP_REQUEST_TIMEOUT_MS = 60_000;
export const ACP_SESSION_TIMEOUT_MS = 120_000;
export const ACP_PROMPT_IDLE_TIMEOUT_MS = 600_000;
export const ACP_PROMPT_MAX_MS = 4 * 3_600_000;
export const ACP_CANCEL_GRACE_MS = 8_000;
export const ACP_CLOSE_TIMEOUT_MS = 30_000;
export const ACP_TOOL_RESULT_CAP = 4_000;
const ACP_STDERR_CAP = 64 * 1024;

export const ACP_CODE_LOCAL_TIMEOUT = -32001;
export const ACP_CODE_AGENT_REPORTED = -32002;
export const ACP_CODE_PROTOCOL = -32603;
export const ACP_CODE_METHOD_NOT_FOUND = -32601;
/** ACP/JSON-RPC 认证类错误码（opencode/antigravity 各自文件里同值的 CODE_AUTH_REQUIRED 与此同义）。 */
export const ACP_CODE_AUTH_REQUIRED = -32000;

/** ACP 远端返回的 JSON-RPC 错误（带 code 与可选 data）。 */
export class AcpError extends Error {
    code: number;
    data?: unknown;
    constructor(code: number, message: string, data?: unknown) {
        super(message);
        this.name = "AcpError";
        this.code = code;
        this.data = data;
    }
}

/** ACP 子进程层面的失败（进程退出、写失败、连接关闭）。 */
export class AcpProcessError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AcpProcessError";
    }
}

/** 杀掉子进程树：posix 靠进程组 SIGKILL（spawn 时 detached 建组），win32 用 taskkill /T /F（与 claude.ts 同款）。 */
export function killProcessTree(child: ChildProcess) {
    const pid = child.pid;
    if (pid === undefined) {
        child.kill("SIGKILL");
        return;
    }
    if (process.platform === "win32") {
        const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        killer.on("error", () => child.kill("SIGKILL"));
        return;
    }
    try {
        process.kill(-pid, "SIGKILL");
    } catch {
        child.kill("SIGKILL");
    }
}

/* ================= 传输层 ================= */

type AcpPending = {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    startedAt: number;
    timeoutMs: number | null;
    idleTimeoutMs: number | null;
    timer: NodeJS.Timeout;
};

export type AcpTransportOptions = {
    cwd: string;
    env: NodeJS.ProcessEnv;
    onNotification: (method: string, params: JsonRecord) => void;
    onRequest: (method: string, params: JsonRecord) => Promise<unknown>;
    /** stderr 原始文本回调（个别 provider 靠 stderr 行识别上游流错误，见 opencode）；默认只留存。 */
    onStderr?: (text: string) => void;
};

/** ACP 传输：一个子进程 + newline JSON-RPC；请求/响应按 id 配对，进程退出时全部 pending 以错误收尾。 */
export class AcpTransport {
    private child: ChildProcess | null = null;
    private pending = new Map<number, AcpPending>();
    private nextId = 0;
    private buffer = "";
    private stderrText = "";
    private writeChain: Promise<void> = Promise.resolve();
    private exitedFlag = false;
    lastActivityAt = 0;
    closedReason = "";

    constructor(
        private argv: string[],
        private options: AcpTransportOptions,
    ) {}

    get process(): ChildProcess | null {
        return this.child;
    }

    get returncode(): number | null {
        return this.child ? this.child.exitCode : null;
    }

    /** 进程是否已退出：不能只看 exitCode——被信号杀掉的进程 exitCode 恒为 null，必须看 exit/close 事件。 */
    get hasExited(): boolean {
        return this.exitedFlag || (this.child !== null && this.child.exitCode !== null);
    }

    /** 拉起子进程；spawn 本身的失败经 'error' 事件转成 closedReason 并收尾全部 pending。 */
    start() {
        const [command, ...args] = this.argv;
        const child = spawn(command, args, {
            cwd: this.options.cwd,
            env: this.options.env,
            stdio: ["pipe", "pipe", "pipe"],
            shell: process.platform === "win32",
            windowsHide: true,
            detached: process.platform !== "win32",
        });
        this.child = child;
        this.lastActivityAt = Date.now();
        child.stdout?.on("data", (chunk) => this.onStdout(chunk.toString()));
        child.stderr?.on("data", (chunk) => {
            const text = chunk.toString();
            const room = ACP_STDERR_CAP - this.stderrText.length;
            if (room > 0) this.stderrText += text.slice(0, room);
            this.options.onStderr?.(text);
        });
        child.on("error", (error) => {
            if (!this.closedReason) this.closedReason = `ACP 进程启动/运行失败：${error.message}`;
        });
        child.on("exit", () => {
            this.exitedFlag = true;
        });
        child.on("close", (code) => {
            this.exitedFlag = true;
            if (!this.closedReason) this.closedReason = code && code !== 0 ? `ACP 进程已退出（code ${code}）` : "ACP 连接已关闭";
            this.failPending(new AcpProcessError(this.closedReason));
        });
    }

    private onStdout(text: string) {
        this.buffer += text;
        const lines = this.buffer.split(/\r?\n/);
        this.buffer = lines.pop() || "";
        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            this.lastActivityAt = Date.now();
            let msg: JsonRecord;
            try {
                msg = JSON.parse(trimmed) as JsonRecord;
            } catch {
                const room = ACP_STDERR_CAP - this.stderrText.length;
                if (room > 0) this.stderrText += `[non-protocol stdout] ${trimmed.slice(0, 400)}\n`.slice(0, room);
                continue;
            }
            this.dispatch(msg);
        }
    }

    private dispatch(msg: JsonRecord) {
        const hasId = msg.id !== undefined && msg.id !== null;
        if (hasId && ("result" in msg || "error" in msg)) {
            const entry = this.pending.get(Number(msg.id));
            if (!entry) return;
            this.settle(Number(msg.id), entry);
            if (msg.error && typeof msg.error === "object") {
                const error = msg.error as JsonRecord;
                entry.reject(new AcpError(typeof error.code === "number" ? error.code : ACP_CODE_PROTOCOL, String(error.message || "ACP error"), error.data));
            } else if (msg.error != null) {
                entry.reject(new AcpError(ACP_CODE_PROTOCOL, String(msg.error)));
            } else {
                entry.resolve(msg.result);
            }
            return;
        }
        const method = typeof msg.method === "string" ? msg.method : "";
        if (!method) return;
        const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as JsonRecord;
        if (hasId) {
            void this.answer(msg.id, method, params);
            return;
        }
        try {
            this.options.onNotification(method, params);
        } catch {
            // 通知处理失败不拖垮传输（与上游同口径）。
        }
    }

    private async answer(id: unknown, method: string, params: JsonRecord) {
        let reply: JsonRecord;
        try {
            reply = { jsonrpc: "2.0", id, result: await this.options.onRequest(method, params) };
        } catch (error) {
            reply = { jsonrpc: "2.0", id, error: { code: error instanceof AcpError ? error.code : ACP_CODE_PROTOCOL, message: errorMessage(error) } };
        }
        try {
            await this.sendRaw(reply);
        } catch {
            // 对端已不在时回复写不出去就算了（上游同口径）。
        }
    }

    private sendRaw(obj: JsonRecord): Promise<void> {
        const child = this.child;
        if (!child || this.hasExited || !child.stdin?.writable) return Promise.reject(new AcpProcessError(this.closedReason || "ACP 进程未运行"));
        const data = `${JSON.stringify(obj)}\n`;
        this.writeChain = this.writeChain.then(
            () =>
                new Promise<void>((resolve, reject) => {
                    child.stdin?.write(data, (error) => (error ? reject(new AcpProcessError(`ACP 写入失败：${error.message}`)) : resolve()));
                }),
        );
        return this.writeChain;
    }

    /** 发起一个请求；timeoutMs 为硬超时，idleTimeoutMs 为「无任何 stdout 活动」的空闲超时（prompt 回合用）。 */
    request(method: string, params: JsonRecord, options: { timeoutMs?: number | null; idleTimeoutMs?: number | null } = {}): Promise<unknown> {
        const timeoutMs = options.timeoutMs === undefined ? ACP_REQUEST_TIMEOUT_MS : options.timeoutMs;
        const idleTimeoutMs = options.idleTimeoutMs ?? null;
        const id = ++this.nextId;
        return new Promise((resolve, reject) => {
            const entry: AcpPending = {
                resolve,
                reject,
                startedAt: Date.now(),
                timeoutMs,
                idleTimeoutMs,
                timer: setInterval(() => {
                    const now = Date.now();
                    if (timeoutMs !== null && now - entry.startedAt > timeoutMs) {
                        this.settle(id, entry);
                        reject(new AcpError(ACP_CODE_LOCAL_TIMEOUT, `${method} 超时（${Math.round(timeoutMs / 1000)} 秒）`));
                    } else if (idleTimeoutMs !== null && now - this.lastActivityAt > idleTimeoutMs) {
                        this.settle(id, entry);
                        reject(new AcpError(ACP_CODE_LOCAL_TIMEOUT, `${method} 超时：agent 已 ${Math.round(idleTimeoutMs / 1000)} 秒无任何活动`));
                    }
                }, 250),
            };
            this.pending.set(id, entry);
            this.sendRaw({ jsonrpc: "2.0", id, method, params }).catch((error: Error) => {
                this.settle(id, entry);
                reject(error);
            });
        });
    }

    /** 发送一个通知（不等待响应）。 */
    async notify(method: string, params: JsonRecord): Promise<void> {
        await this.sendRaw({ jsonrpc: "2.0", method, params });
    }

    private settle(id: number, entry: AcpPending) {
        clearInterval(entry.timer);
        this.pending.delete(id);
    }

    /** 让全部在途请求以给定错误收尾（进程退出、provider 从 stderr 识别出上游终局错误时用）。 */
    failPending(error: Error) {
        for (const [id, entry] of [...this.pending]) {
            this.settle(id, entry);
            entry.reject(error);
        }
    }

    /** 等待进程退出；timeoutMs 内退出返回 true。 */
    waitExit(timeoutMs: number): Promise<boolean> {
        const child = this.child;
        if (!child || this.hasExited) return Promise.resolve(true);
        return new Promise((resolve) => {
            const timer = setTimeout(() => resolve(false), timeoutMs);
            child.once("close", () => {
                clearTimeout(timer);
                resolve(true);
            });
        });
    }

    /** 关停传输：先关 stdin 给 agent 自行退出的机会，超时未退则由调用方杀进程树。 */
    async close(timeoutMs: number): Promise<void> {
        const child = this.child;
        if (!child || this.hasExited) return;
        try {
            child.stdin?.end();
        } catch {
            // 已关闭则忽略。
        }
        await this.waitExit(timeoutMs);
    }

    /** 释放传输：未决请求全部以关闭原因收尾。 */
    dispose() {
        this.failPending(new AcpProcessError(this.closedReason || "ACP 传输已释放"));
    }

    /** 错误详情：关闭原因 + stderr 尾部，供回合错误文案拼接。 */
    errorDetail(): string {
        const stderr = this.stderrText.trim();
        return [this.closedReason, stderr ? stderr.slice(-800) : ""].filter(Boolean).join(" | ");
    }
}

/* ================= provider 基类 ================= */

/** 目录中的一个模型选项（listModels 只取 value；label/group 供面板与诊断用）。 */
export type AcpModelOption = { value: string; label: string; group?: string };

/** 一次回合的启动结果：最终 argv、进程 cwd、会话 cwd、spawn 环境与注入 session/new 的 MCP 服务器清单。 */
export type AcpLaunch = { argv: string[]; cwd: string; sessionCwd: string; env: NodeJS.ProcessEnv; mcpServers: unknown[] };

/** 命令解析结果：argv 为 null 时 reason 是给用户的可读原因；errorCode 是该失败的回合级错误码（缺省按 PROVIDER_UNAVAILABLE，参数不合法等非「找不到命令」的失败由解析方显式给码）。 */
export type AcpCommandResolution = { argv: string[] | null; reason: string; errorCode?: AgentErrorCode };

type AcpLiveTurn = { transport: AcpTransport; sessionId: string; closeSupported: boolean };

/** 每回合的 update 归一状态（工具名表、待补发的工具调用、正文分段序号）。 */
type AcpUpdateState = { names: Map<string, string>; pendingCalls: Map<string, string>; seq: number; needNewItem: boolean };

/** 把 ACP session/prompt 响应里的 usage（camelCase）归一成宿主层 TurnUsage。 */
function acpUsage(raw: unknown): TurnUsage | undefined {
    const usage = raw as JsonRecord | null;
    if (!usage || typeof usage !== "object") return undefined;
    const input = Number(usage.inputTokens);
    const output = Number(usage.outputTokens);
    if (!Number.isFinite(input) && !Number.isFinite(output)) return undefined;
    const cacheRead = Number(usage.cachedReadTokens);
    return {
        input_tokens: Number.isFinite(input) ? input : 0,
        output_tokens: Number.isFinite(output) ? output : 0,
        ...(Number.isFinite(cacheRead) ? { cache_read_input_tokens: cacheRead } : {}),
    };
}

/** 把 tool_call_update 的 content 压成纯文本（与上游 _tool_result_text 同口径）。 */
export function acpToolResultText(content: unknown): string {
    const parts: string[] = [];
    for (const raw of Array.isArray(content) ? content : []) {
        const item = raw as JsonRecord | null;
        if (!item || typeof item !== "object") continue;
        const inner = (item.type === "content" ? item.content : item) as JsonRecord | null;
        if (inner && inner.type === "text") parts.push(String(inner.text || ""));
        else if (inner && typeof inner.type === "string" && inner.type) parts.push(`[${inner.type}]`);
    }
    return parts.filter(Boolean).join("\n").trim();
}

/** 从附件里提取图片（dataUrl 形式），供 ACP prompt 的 image 内容块使用；非图片附件忽略。 */
export function acpImages(turn: TurnRequest): Array<{ mediaType: string; data: string }> {
    const images: Array<{ mediaType: string; data: string }> = [];
    for (const attachment of turn.attachments ?? []) {
        const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(String(attachment?.dataUrl || ""));
        if (match) images.push({ mediaType: match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1], data: match[2] });
    }
    return images;
}

/** prompt 发出前要过滤掉的回合类 update（与上游 _TURN_UPDATES 同集）。 */
const ACP_TURN_UPDATE_KINDS = new Set(["agent_message_chunk", "agent_thought_chunk", "user_message_chunk", "tool_call", "tool_call_update"]);

/**
 * ACP provider 基类：实现 AgentProvider 的 probe/capabilities/listModels/send/stop 全套流程，
 * 子类只覆盖钩子。模型清单来自会话响应（session/new|resume 的返回）——首回合之前没有任何
 * 会话，listModels 如实返回空数组；回合打开会话后目录被缓存，后续 listModels 才有值。
 */
export abstract class AcpProviderBase implements AgentProvider {
    abstract readonly id: string;
    abstract readonly label: string;

    /** 模型清单来源：ACP 目录只能从会话响应里拿（见类头注释），全家统一 "session"。 */
    readonly modelsSource: AgentModelsSource = "session";

    /** stopReason → 给用户的错误文案（end_turn/cancelled 之外）；子类按上游口径覆盖。 */
    protected stopReasonErrors: Record<string, string> = {};
    /** 个别 ACP 实现的 tool_call 首帧不带 rawInput（如 OpenCode）：置 true 时先缓存，等带 rawInput 的 update 到达再发 item.started。 */
    protected deferToolCallUntilInput = false;
    /** teardown 时等进程自行退出的宽限（毫秒）：默认 ACP_CLOSE_TIMEOUT_MS；CodeBuddy 置 0（与上游 close_timeout_s=0 同口径：其进程在关会话后不随 stdin 关闭退出，等满宽限只会白等，直接杀进程树）。 */
    protected closeWaitMs = ACP_CLOSE_TIMEOUT_MS;

    private catalog: AcpModelOption[] = [];
    private probeCache: { at: number; status: AgentProviderStatus } | null = null;
    private liveTurns = new WeakMap<TurnHandle, AcpLiveTurn>();
    private activeHandles = new Map<string, TurnHandle>();
    private turnCounter = 0;
    private sessionByConversation = new Map<string, string>();

    /* ---------- 子类钩子 ---------- */

    /** 解析本机 CLI 命令；找不到时 argv=null 且 reason 说明原因。 */
    protected abstract resolveCommand(): AcpCommandResolution;
    /** 版本命令 argv（默认在命令后加 --version）。 */
    protected versionArgv(argv: string[]): string[] {
        return [...argv, "--version"];
    }
    /** 从版本命令输出提取版本号（默认取首行中的 x.y.z）。 */
    protected parseVersion(text: string): string | null {
        const line = text.trim().split(/\r?\n/)[0] || "";
        return /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(line)?.[0] ?? (line || null);
    }
    /** 登录态轻量探针：无轻量手段时返回 null（未探测），不猜测。 */
    protected loggedIn(): boolean | null {
        return null;
    }
    /** 组装本回合的启动参数（最终 argv/cwd/env/mcpServers）；失败返回 error 文案，可选带回合级错误码（如探测确认 CLI 不可用时给 PROVIDER_UNAVAILABLE）。 */
    protected abstract launch(turn: TurnRequest, argv: string[]): Promise<{ launch: AcpLaunch } | { launch: null; error: string; code?: AgentErrorCode }>;
    /** 从 session/new|resume 的响应提取模型目录；默认读 ACP 标准的 models.availableModels 字段。 */
    protected catalogFrom(opened: JsonRecord): AcpModelOption[] {
        const models = (opened.models ?? {}) as JsonRecord;
        const rows: AcpModelOption[] = [];
        for (const raw of Array.isArray(models.availableModels) ? models.availableModels : []) {
            const item = raw as JsonRecord;
            const value = String(item.modelId || "");
            if (value) rows.push({ value, label: String(item.name || value), ...(value.includes(":") ? { group: value.split(":", 1)[0] } : {}) });
        }
        return rows;
    }
    /** 会话当前模型 id（默认读 ACP 标准的 models.currentModelId）。 */
    protected currentModel(opened: JsonRecord): string {
        return String(((opened.models ?? {}) as JsonRecord).currentModelId || "");
    }
    /** 选模型：默认走 ACP 标准的 session/set_model；turn.model 为空或与当前一致时不动。返回错误文案（空串=成功）。 */
    protected async selectModel(transport: AcpTransport, sessionId: string, turn: TurnRequest, opened: JsonRecord): Promise<string> {
        if (!turn.model || turn.model === this.currentModel(opened)) return "";
        try {
            await transport.request("session/set_model", { sessionId, modelId: turn.model }, { timeoutMs: ACP_SESSION_TIMEOUT_MS });
            return "";
        } catch (error) {
            return `${this.label} 切换模型失败：${errorMessage(error)}`;
        }
    }
    /** 工具名映射：默认原样；子类可去掉本机 MCP 前缀与画布工具名对齐（与 claude.ts 的口径一致）。 */
    protected mapToolName(title: string): string {
        return title;
    }
    /**
     * update 归一前的预处理钩子：默认原样。CodeBuddy 覆盖它做三件事（与上游 _on_update 的前置改写同口径）：
     * 用 _meta 里的真实工具名替换 title、解开双层包装的 tool_call_update content、丢弃重复的 tool_call 帧
     * （改写 sessionUpdate 为未知种类即可让基类忽略）。
     */
    protected transformUpdate(update: JsonRecord): JsonRecord {
        return update;
    }
    /** 未识别的 sessionUpdate 种类（plan、usage_update 等）走这里；默认忽略。 */
    protected onExtraUpdate(_update: JsonRecord, _emit: AgentEmit): void {}
    /**
     * 回合期 update 的致命错误检查（prompt 发出后才查）：返回非空文案时，本回合以
     * ACP_CODE_AGENT_REPORTED 收尾且这条 update 不再进事件流（与上游 _update_error 同口径，
     * 见 Antigravity 的 unexpected-tool guard）；默认无检查。
     */
    protected updateError(_update: JsonRecord): string {
        return "";
    }
    /** 新会话（无 resumeToken）时插在用户正文之前的会话前导文本块；默认无（见 Hermes 的 session preamble）。 */
    protected promptPreamble(_turn: TurnRequest): string {
        return "";
    }
    /** stderr 文本回调：可借 fail 把上游流错误变成回合错误（见 opencode 的 stream error 识别）；默认忽略。 */
    protected onTransportStderr(_text: string, _fail: (error: Error) => void): void {}
    /** 回合错误归一钩子：把特定的传输/协议错误改写成更可读的文案（如未登录）；返回 null 表示不改写。 */
    protected mapTurnError(_error: Error): string | null {
        return null;
    }

    /**
     * 回合失败 → 错误码分类（只分明确的几类，其余返回 undefined 保持不给码）：
     * 本地超时 → UPSTREAM_TIMEOUT；认证类（-32000 或 error.data.category=auth，与各子类 mapTurnError 的
     * 登录改写口径一致）→ AUTH_REQUIRED；agent 明确上报的错误（AGENT_REPORTED）→ UPSTREAM_ERROR；
     * spawn ENOENT（错误本身或传输层关闭原因里带 ENOENT）→ PROVIDER_UNAVAILABLE。
     */
    private classifyTurnError(error: Error, transport: AcpTransport): AgentErrorCode | undefined {
        if (error instanceof AcpError) {
            if (error.code === ACP_CODE_LOCAL_TIMEOUT) return "UPSTREAM_TIMEOUT";
            if (error.code === ACP_CODE_AUTH_REQUIRED) return "AUTH_REQUIRED";
            if (error.data && typeof error.data === "object" && (error.data as JsonRecord).category === "auth") return "AUTH_REQUIRED";
            if (error.code === ACP_CODE_AGENT_REPORTED) return "UPSTREAM_ERROR";
            return undefined;
        }
        if (isMissingExecutableError(error) || /ENOENT/.test(transport.errorDetail())) return "PROVIDER_UNAVAILABLE";
        return undefined;
    }

    /* ---------- descriptor ---------- */

    /** 探测：解析命令 → 跑版本命令实探；结果缓存 60 秒（与 claude / ComfyReel 同口径）。 */
    async probe(): Promise<AgentProviderStatus> {
        if (this.probeCache && Date.now() - this.probeCache.at < 60_000) return this.probeCache.status;
        const status = await this.probeNow();
        this.probeCache = { at: Date.now(), status };
        return status;
    }

    /** 清空探测缓存（测试切换假 CLI 后需重新实探时用）。 */
    resetProbeCache() {
        this.probeCache = null;
    }

    private probeNow(): Promise<AgentProviderStatus> {
        const loggedIn = this.loggedIn();
        const { argv, reason } = this.resolveCommand();
        if (!argv) return Promise.resolve({ available: false, version: null, loggedIn, detail: reason });
        const versionArgv = this.versionArgv(argv);
        return new Promise((resolve) => {
            let child: ChildProcess;
            try {
                child = spawn(versionArgv[0], versionArgv.slice(1), { shell: process.platform === "win32", windowsHide: true });
            } catch (error) {
                resolve({ available: false, version: null, loggedIn, detail: `${this.label} CLI 探测失败：${errorMessage(error)}` });
                return;
            }
            let out = "";
            let settled = false;
            const finish = (status: AgentProviderStatus) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(status);
            };
            const timer = setTimeout(() => {
                killProcessTree(child);
                finish({ available: false, version: null, loggedIn, detail: `${this.label} CLI 探测超时（15 秒）` });
            }, 15_000);
            child.stdout?.on("data", (chunk) => (out += chunk.toString()));
            child.on("error", (error) => {
                const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
                finish({ available: false, version: null, loggedIn, detail: missing ? `未找到 ${this.label} CLI（请先安装，并确保它在 PATH 中）` : `${this.label} CLI 探测失败：${error.message}` });
            });
            child.on("close", (code) => {
                if (code === 0) finish({ available: true, version: this.parseVersion(out), loggedIn });
                else finish({ available: false, version: null, loggedIn, detail: `${this.label} CLI 版本命令异常退出（code ${code ?? "unknown"}）` });
            });
        });
    }

    /** ACP 运行时能力：会话在 agent 侧持久化（stateful）；上下文上限随模型而定，不在此固定。 */
    capabilities(): AgentProviderCapabilities {
        // F4 上下文能力：截图回读是面板侧随附件下发（attachments=true 即可）；项目记忆注入与附件预落只在 native/codex/claude 的组装路径里有，ACP 家如实报不支持。
        return { stateful: true, tools: "mcp", attachments: true, contextWindow: null, context: { projectMemory: false, screenshot: true, attachmentPreland: false } };
    }

    /** 模型清单来自最近一次会话响应的目录缓存；首回合前为空（如实呈现，不编造）。 */
    async listModels(): Promise<string[]> {
        return this.catalog.map((row) => row.value);
    }

    /** 带 label/group 的完整模型目录（诊断/面板需要细节时用）。 */
    modelOptions(): AcpModelOption[] {
        return [...this.catalog];
    }

    /* ---------- 回合 ---------- */

    async send(turn: TurnRequest, emit: AgentEmit, handle: TurnHandle): Promise<TurnResult> {
        const done = (result: TurnResult) => {
            if (result.error && !result.aborted) emit("agent_error", agentErrorPayload(result.error, result.code));
            emit("agent_done", { agent: this.id, code: result.error || result.aborted ? 1 : 0 });
            return result;
        };
        const resolution = this.resolveCommand();
        if (!resolution.argv) return done({ error: resolution.reason, aborted: false, code: resolution.errorCode ?? "PROVIDER_UNAVAILABLE" });
        const { argv } = resolution;
        const launched = await this.launch(turn, argv);
        if (!launched.launch) return done({ error: launched.error, aborted: false, ...(launched.code ? { code: launched.code } : {}) });
        if (handle.stopRequested) return done({ error: "", aborted: true, code: "ABORTED" });
        const launch = launched.launch;

        const live: AcpLiveTurn = { transport: null as unknown as AcpTransport, sessionId: "", closeSupported: false };
        const flow = { prompting: false };
        const updates: AcpUpdateState = { names: new Map(), pendingCalls: new Map(), seq: 0, needNewItem: true };
        const transport = new AcpTransport(launch.argv, {
            cwd: launch.cwd,
            env: launch.env,
            onNotification: (method, params) => {
                if (method !== "session/update") return;
                const update = (params.update ?? {}) as JsonRecord;
                // 与上游同口径：prompt 发出前的回合类 update（会话建立期噪声）不进事件流。
                if (!flow.prompting && ACP_TURN_UPDATE_KINDS.has(String(update.sessionUpdate || ""))) return;
                // 回合期致命错误（provider 的 updateError 钩子）：以 AGENT_REPORTED 收尾在途请求，这条 update 不进事件流。
                if (flow.prompting) {
                    const failure = this.updateError(update);
                    if (failure) {
                        transport.failPending(new AcpError(ACP_CODE_AGENT_REPORTED, failure));
                        return;
                    }
                }
                this.handleUpdate(update, emit, updates);
            },
            onRequest: (method, params) => this.onClientRequest(method, params),
            onStderr: (text) => this.onTransportStderr(text, (error) => transport.failPending(error)),
        });
        live.transport = transport;
        this.liveTurns.set(handle, live);
        const turnKey = String(turn.conversationId || "").trim() || `${this.id}-turn-${++this.turnCounter}`;
        this.activeHandles.set(turnKey, handle);
        try {
            const result = await this.runTurn(turn, emit, handle, transport, live, launch, flow);
            return done(result);
        } catch (error) {
            if (handle.stopRequested) return done({ ...(live.sessionId ? { resumeToken: live.sessionId } : {}), error: "", aborted: true, code: "ABORTED" });
            const code = this.classifyTurnError(error as Error, transport);
            const mapped = this.mapTurnError(error as Error);
            const detail = transport.errorDetail();
            // CLI 不存在（spawn ENOENT 经传输层收尾成进程错误）：换成探测口径的友好中文，不把原始 spawn 英文抛给面板。
            const message = mapped ?? (code === "PROVIDER_UNAVAILABLE" ? `未找到 ${this.label} CLI（请先安装，并确保它在 PATH 中）` : `${errorMessage(error)}${detail ? ` — ${detail}` : ""}`);
            return done({ ...(live.sessionId ? { resumeToken: live.sessionId } : {}), error: message, aborted: false, ...(code ? { code } : {}) });
        } finally {
            if (this.activeHandles.get(turnKey) === handle) this.activeHandles.delete(turnKey);
            await this.teardown(transport, live);
        }
    }

    /**
     * 按会话中断在途回合（供 HTTP 中断入口用，与 interruptClaudeTurn 同口径）：给出 conversationId
     * 时只停该会话，否则停全部；返回是否确有回合被中断。
     */
    interruptTurn(conversationId?: string): boolean {
        if (conversationId) {
            const handle = this.activeHandles.get(conversationId);
            if (!handle) return false;
            void this.stop(handle);
            return true;
        }
        if (!this.activeHandles.size) return false;
        for (const handle of [...this.activeHandles.values()]) void this.stop(handle);
        return true;
    }

    private async runTurn(turn: TurnRequest, emit: AgentEmit, handle: TurnHandle, transport: AcpTransport, live: AcpLiveTurn, launch: AcpLaunch, flow: { prompting: boolean }): Promise<TurnResult> {
        transport.start();
        const init = ((await transport.request(
            "initialize",
            {
                protocolVersion: ACP_PROTOCOL_VERSION,
                clientInfo: { name: "xhcy-canvas", version: "1.0" },
                clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
            },
            { timeoutMs: ACP_SESSION_TIMEOUT_MS },
        )) ?? {}) as JsonRecord;
        const caps = (init.agentCapabilities ?? {}) as JsonRecord;
        const imageSupported = Boolean(((caps.promptCapabilities ?? {}) as JsonRecord).image);
        live.closeSupported = "close" in ((caps.sessionCapabilities ?? {}) as JsonRecord);

        const conversationId = String(turn.conversationId || "").trim();
        const resumeToken = String(turn.resumeToken || "").trim() || (conversationId ? this.sessionByConversation.get(conversationId) : undefined);
        let opened: JsonRecord;
        let sessionId: string;
        if (resumeToken) {
            opened = ((await transport.request("session/resume", { sessionId: resumeToken, cwd: launch.sessionCwd, mcpServers: launch.mcpServers }, { timeoutMs: ACP_SESSION_TIMEOUT_MS })) ?? {}) as JsonRecord;
            sessionId = resumeToken;
        } else {
            opened = ((await transport.request("session/new", { cwd: launch.sessionCwd, mcpServers: launch.mcpServers }, { timeoutMs: ACP_SESSION_TIMEOUT_MS })) ?? {}) as JsonRecord;
            sessionId = String(opened.sessionId || "");
            if (!sessionId) return { error: `${this.label} 未能建立 ACP 会话（session/new 未返回 sessionId）`, aborted: false };
        }
        live.sessionId = sessionId;
        if (conversationId) this.sessionByConversation.set(conversationId, sessionId);
        const catalog = this.catalogFrom(opened);
        if (catalog.length) this.catalog = catalog;

        const modelError = await this.selectModel(transport, sessionId, turn, opened);
        if (modelError) return { resumeToken: sessionId, error: modelError, aborted: false };

        const blocks: unknown[] = [];
        const images = acpImages(turn);
        if (images.length && !imageSupported) return { resumeToken: sessionId, error: `${this.label} 当前会话不支持图片输入，本轮图片附件无法发送`, aborted: false, code: "VALIDATION" };
        for (const image of images) blocks.push({ type: "image", mimeType: image.mediaType, data: image.data });
        // 与上游 Hermes 同口径：新会话（请求未带 resumeToken）的首个文本块前插入会话前导（provider 的 promptPreamble 钩子）。
        const preamble = String(turn.resumeToken || "").trim() ? "" : this.promptPreamble(turn);
        if (preamble) blocks.unshift({ type: "text", text: preamble });
        blocks.push({ type: "text", text: turn.userText });

        if (handle.stopRequested) return { resumeToken: sessionId, error: "", aborted: true, code: "ABORTED" };
        flow.prompting = true;
        const response = ((await transport.request("session/prompt", { sessionId, prompt: blocks }, { timeoutMs: ACP_PROMPT_MAX_MS, idleTimeoutMs: ACP_PROMPT_IDLE_TIMEOUT_MS })) ?? {}) as JsonRecord;
        const stopReason = String(response.stopReason || "");
        const usage = acpUsage(response.usage);
        if (usage) {
            emit("agent_event", {
                agent: this.id,
                type: "usage.updated",
                usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens, ...(usage.cache_read_input_tokens !== undefined ? { cached_input_tokens: usage.cache_read_input_tokens } : {}) },
            });
        }
        if (handle.stopRequested || stopReason === "cancelled") return { resumeToken: sessionId, error: "", aborted: true, code: "ABORTED", ...(usage ? { usage } : {}) };
        return { resumeToken: sessionId, error: this.stopReasonError(stopReason), aborted: false, ...(usage ? { usage } : {}) };
    }

    private stopReasonError(stopReason: string): string {
        const text = this.stopReasonErrors[stopReason] || "";
        if (text) return text;
        if (stopReason === "max_tokens") return `${this.label} 在本轮输出上限处停止`;
        if (stopReason === "refusal") return `${this.label} 拒绝继续本轮`;
        if (stopReason === "max_turn_requests") return `${this.label} 已达到本轮最大模型请求数`;
        return "";
    }

    /** 把一条 session/update 归一成面板 item 事件（正文/思考增量、工具 started/completed）。 */
    private handleUpdate(update: JsonRecord, emit: AgentEmit, state: AcpUpdateState) {
        update = this.transformUpdate(update);
        const kind = String(update.sessionUpdate || "");
        const callId = String(update.toolCallId || "");
        if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
            const content = (update.content ?? {}) as JsonRecord;
            if (content.type !== "text" || !content.text) return;
            if (state.needNewItem) {
                state.seq += 1;
                state.needNewItem = false;
            }
            const isMessage = kind === "agent_message_chunk";
            emit("agent_event", {
                agent: this.id,
                type: "item.updated",
                item: { type: isMessage ? "agent_message" : "reasoning", id: `${this.id}-${isMessage ? "msg" : "reasoning"}-${state.seq}`, delta: String(content.text) },
            });
            return;
        }
        if (kind === "tool_call") {
            const name = this.mapToolName(String(update.title || ""));
            state.names.set(callId, name);
            if (this.deferToolCallUntilInput && (update.rawInput === undefined || update.rawInput === null)) {
                state.pendingCalls.set(callId, name);
                return;
            }
            this.emitToolStarted(update, emit, state, name);
            return;
        }
        if (kind === "tool_call_update") {
            if (state.pendingCalls.has(callId)) {
                this.emitToolStarted(update, emit, state, state.pendingCalls.get(callId) || "");
                state.pendingCalls.delete(callId);
            }
            const status = String(update.status || "");
            if (status !== "completed" && status !== "failed") return;
            const text = acpToolResultText(update.content).slice(0, ACP_TOOL_RESULT_CAP);
            const name = state.names.get(callId) || "";
            const base = { type: "mcp_tool_call", id: callId, ...(name ? { tool: name } : {}) };
            state.needNewItem = true;
            if (status === "failed") emit("agent_event", { agent: this.id, type: "item.completed", item: { ...base, error: { message: text || "工具调用失败" } } });
            else emit("agent_event", { agent: this.id, type: "item.completed", item: { ...base, result: text } });
            return;
        }
        this.onExtraUpdate(update, emit);
    }

    private emitToolStarted(update: JsonRecord, emit: AgentEmit, state: AcpUpdateState, name: string) {
        state.needNewItem = true;
        emit("agent_event", { agent: this.id, type: "item.started", item: { type: "mcp_tool_call", id: String(update.toolCallId || ""), tool: name, arguments: update.rawInput ?? {} } });
    }

    private async teardown(transport: AcpTransport, live: AcpLiveTurn) {
        if (live.sessionId && live.closeSupported && !transport.hasExited) {
            try {
                await transport.request("session/close", { sessionId: live.sessionId }, { timeoutMs: ACP_CLOSE_TIMEOUT_MS });
            } catch {
                // 关会话失败不影响回合结果（上游同口径：只记日志）。
            }
        }
        await transport.close(this.closeWaitMs);
        if (!transport.hasExited && transport.process) killProcessTree(transport.process);
        transport.dispose();
    }

    /**
     * 停止一个回合：先发 session/cancel 给 agent 优雅收尾的机会，宽限期（8 秒，与上游同口径）
     * 内未退出就杀进程树。回合的 session/prompt 请求会随取消/进程退出而收尾，send 侧据
     * handle.stopRequested 归一成 aborted 结果。
     */
    async stop(handle: TurnHandle): Promise<void> {
        handle.stopRequested = true;
        const live = this.liveTurns.get(handle);
        if (!live) return;
        if (live.sessionId) {
            try {
                await live.transport.notify("session/cancel", { sessionId: live.sessionId });
            } catch {
                // 通知发不出去就直接走杀进程树。
            }
            if (await live.transport.waitExit(ACP_CANCEL_GRACE_MS)) return;
        }
        if (live.transport.process) killProcessTree(live.transport.process);
    }

    /**
     * ACP 客户端请求处理：目前 agent 只会发 session/request_permission。
     * 口径（与 ComfyReel 基类一致）：一律选 reject_once——画布工具的审批走 MCP 侧既有闸门
     * （session.callTool 的生成/定稿确认），不走 ACP 权限通道；agent 自带工具（终端/文件）
     * 在各 provider 的启动配置里已默认拒绝，这里只是兜底，不给第二次放行机会。
     */
    protected async onClientRequest(method: string, params: JsonRecord): Promise<unknown> {
        if (method !== "session/request_permission") throw new AcpError(ACP_CODE_METHOD_NOT_FOUND, `unsupported client method: ${method}`);
        for (const raw of Array.isArray(params.options) ? params.options : []) {
            const option = raw as JsonRecord;
            if (option.kind === "reject_once") return { outcome: { outcome: "selected", optionId: option.optionId } };
        }
        return { outcome: { outcome: "cancelled" } };
    }
}
