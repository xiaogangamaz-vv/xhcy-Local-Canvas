import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { AGENT_PROMPT, CONFIG_DIR } from "../config.js";
import { createAgentLogWriter } from "../utils/agent-runtime.js";
import { errorMessage, type JsonRecord } from "../utils/value.js";
import { canvasAgentMcpCommand } from "./codex-client.js";
import { agentErrorPayload, isMissingExecutableError, type AgentErrorCode, type AgentProvider, type AgentProviderDescriptor, type AgentProviderStatus, type TurnHandle, type TurnRequest, type TurnResult, type TurnUsage } from "./host.js";
import type { AgentEmit } from "./types.js";

/** Qwen Code 运行时描述符：CLI 实探（版本/登录态），模型清单读用户 ~/.qwen/settings.json 的 modelProviders（ComfyReel 同口径）。 */
export const qwenDescriptor: AgentProviderDescriptor = {
    id: "qwen",
    label: "Qwen Code",
    probe: () => probeQwen(),
    // 会话在 Qwen 侧以 session_id 持久化（stateful）；上游不支持附件（attachments=false）；上下文上限随所选模型变化，不在此固定。
    // F4：附件通道都没有，截图回读随之不可用；项目记忆注入与附件预落未接入，如实报全不支持。
    capabilities: () => ({ stateful: true, tools: "mcp", attachments: false, contextWindow: null, context: { projectMemory: false, screenshot: false, attachmentPreland: false } }),
    listModels: async () => readQwenModelIds(),
    modelsSource: "config",
};

/** Qwen Code 运行时：回合执行走系统 qwen CLI 子进程，事件归一成与内置 Agent 同形的 item 事件。 */
export const qwenProvider: AgentProvider = {
    ...qwenDescriptor,
    send: (turn, emit, handle) => runQwenProviderTurn(turn, emit, handle),
    stop: stopQwenTurn,
};

/* ================= 探测 ================= */

const QWEN_PROBE_CACHE_MS = 60_000;
let qwenProbeCache: { at: number; status: AgentProviderStatus } | null = null;

/** 清空 Qwen 探测缓存（测试切换假 CLI 后需重新实探时用）。 */
export function resetQwenProbeCache() {
    qwenProbeCache = null;
}

/** 探测 Qwen CLI：`qwen --version` 实探，结果缓存 60 秒（对齐 ComfyReel 口径）；登录态另行轻量判定。 */
export async function probeQwen(): Promise<AgentProviderStatus> {
    if (qwenProbeCache && Date.now() - qwenProbeCache.at < QWEN_PROBE_CACHE_MS) return qwenProbeCache.status;
    const status = await probeQwenNow();
    qwenProbeCache = { at: Date.now(), status };
    return status;
}

function probeQwenNow(): Promise<AgentProviderStatus> {
    const loggedIn = qwenLoggedIn();
    return new Promise((resolve) => {
        execFile("qwen", ["--version"], { shell: process.platform === "win32", timeout: 15_000, windowsHide: true }, (error, stdout) => {
            if (error) {
                const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
                resolve({ available: false, version: null, loggedIn, detail: missing ? "未找到 qwen CLI（请先安装 Qwen Code，并确保 qwen 在 PATH 中）" : `qwen CLI 探测失败：${error.message}` });
                return;
            }
            const line = String(stdout).trim().split(/\r?\n/)[0] || "";
            const version = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(line)?.[0] ?? (line || null);
            resolve({ available: true, version, loggedIn, ...(loggedIn === null ? { detail: "未发现 ~/.qwen 目录，可能尚未登录；回合开始时会如实暴露登录问题" } : {}) });
        });
    });
}

/** 登录态轻量探针：~/.qwen 目录存在即视为已登录（与 ComfyReel 同口径）；不存在时无法区分未登录与未初始化，返回 null 不猜测。 */
function qwenLoggedIn(): boolean | null {
    try {
        const home = os.homedir();
        if (!home) return null;
        return fs.existsSync(path.join(home, ".qwen")) ? true : null;
    } catch {
        return null;
    }
}

/** 模型清单：读用户 ~/.qwen/settings.json 的 modelProviders 各条目 id 去重（ComfyReel 同口径）；读不到返回空数组。 */
function readQwenModelIds(): string[] {
    try {
        const raw = fs.readFileSync(path.join(os.homedir(), ".qwen", "settings.json"), "utf8");
        const data = JSON.parse(raw) as JsonRecord;
        const providers = data.modelProviders as JsonRecord | undefined;
        if (!providers || typeof providers !== "object") return [];
        const models: string[] = [];
        for (const entries of Object.values(providers)) {
            if (!Array.isArray(entries)) continue;
            for (const entry of entries) {
                const id = (entry as JsonRecord | null)?.id;
                if (typeof id === "string" && id && !models.includes(id)) models.push(id);
            }
        }
        return models;
    } catch {
        return [];
    }
}

/* ================= 专属 home 与 MCP 设置 ================= */

/** Qwen 专属 home 目录：回合以此为 cwd 启动 CLI，其下 .qwen/settings.json 即 Qwen 的项目级设置（ComfyReel 同做法）。 */
export function qwenHomeDir() {
    return process.env.XHCY_QWEN_HOME || path.join(CONFIG_DIR, "qwen-home");
}

/**
 * 确保专属 home 就绪并把本机 Canvas Agent MCP 写进 <home>/.qwen/settings.json：
 * 已有文件先读再合并——只覆盖 mcpServers 里的 "xhcy-canvas" 一项，其余键（含用户其它 MCP 与设置）原样保留；
 * 文件损坏或非对象时按空对象起步。另把 AGENT_PROMPT 写成 home 根的 QWEN.md（Qwen 的项目上下文文件，与 ComfyReel 的 guide 机制同位）。
 * MCP timeout=600000ms：ask_user 最长要等用户应答 540 秒，工具超时必须大于它（与 Codex/Claude 侧口径一致）。
 */
export function ensureQwenHome(homeDir: string): string {
    fs.mkdirSync(path.join(homeDir, ".qwen"), { recursive: true });
    const settingsPath = path.join(homeDir, ".qwen", "settings.json");
    let data: JsonRecord = {};
    try {
        const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as JsonRecord;
    } catch {
        data = {};
    }
    const servers = data.mcpServers && typeof data.mcpServers === "object" && !Array.isArray(data.mcpServers) ? (data.mcpServers as JsonRecord) : {};
    const mcp = canvasAgentMcpCommand();
    servers["xhcy-canvas"] = { command: mcp.command, args: mcp.args, trust: true, timeout: 600_000 };
    data.mcpServers = servers;
    fs.writeFileSync(settingsPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    fs.writeFileSync(path.join(homeDir, "QWEN.md"), `${AGENT_PROMPT}\n`, "utf8");
    return settingsPath;
}

/* ================= 中断登记 ================= */

/** 每个在途 Qwen 回合的停止动作，按句柄索引；stop(handle) 据此只停对应回合。 */
const qwenStoppers = new WeakMap<TurnHandle, () => void>();
/** 在途 Qwen 回合的停止动作，按 conversationId（无会话时用随机键）索引，供 HTTP 中断入口按会话停。 */
const activeQwenTurns = new Map<string, () => void>();
/** 各会话最近一次的 Qwen session_id：面板只传 conversationId 时，provider 据此自动 --resume 续接。 */
const qwenSessionByConversation = new Map<string, string>();
let qwenTurnCounter = 0;

/**
 * 中断正在运行的 Qwen 回合：给出 conversationId 时只停该会话，否则停全部。
 * 返回是否确有回合被中断（与 interruptClaudeTurn 同口径）。
 */
export function interruptQwenTurn(conversationId?: string) {
    if (conversationId) {
        const stop = activeQwenTurns.get(conversationId);
        if (!stop) return false;
        stop();
        return true;
    }
    if (!activeQwenTurns.size) return false;
    for (const stop of [...activeQwenTurns.values()]) stop();
    return true;
}

/** 停止一个 Qwen 回合：有句柄登记就只停该回合；没有登记时退化为停全部（与 interruptQwenTurn 不带会话 id 的口径一致）。 */
async function stopQwenTurn(handle: TurnHandle) {
    handle.stopRequested = true;
    const stopper = qwenStoppers.get(handle);
    if (stopper) stopper();
    else interruptQwenTurn();
}

/** 杀掉 CLI 进程树：posix 靠进程组 SIGKILL（spawn 时 detached 建组），win32 用 taskkill /T /F。 */
function killProcessTree(child: ChildProcess) {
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

/* ================= 回合执行 ================= */

/** 工具名去掉本机 MCP 前缀，与 session 工具名（画布工具名）对齐；其它名字原样保留。 */
function qwenToolName(name: string) {
    const prefix = "mcp__xhcy-canvas__";
    return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

/** 把 Qwen 的 tool_result 内容（字符串或内容块数组）压成纯文本。 */
function qwenResultText(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
        .map((block) => {
            const item = block as JsonRecord | null;
            return item && item.type === "text" ? String(item.text || "") : "";
        })
        .filter(Boolean)
        .join("\n");
}

/** 把 Qwen result 行的 usage 归一成宿主层 TurnUsage。 */
function qwenUsage(raw: unknown): TurnUsage | undefined {
    const usage = raw as JsonRecord | null;
    if (!usage || typeof usage !== "object") return undefined;
    const input = Number(usage.input_tokens);
    const output = Number(usage.output_tokens);
    if (!Number.isFinite(input) && !Number.isFinite(output)) return undefined;
    const cacheRead = Number(usage.cache_read_input_tokens);
    return {
        input_tokens: Number.isFinite(input) ? input : 0,
        output_tokens: Number.isFinite(output) ? output : 0,
        ...(Number.isFinite(cacheRead) ? { cache_read_input_tokens: cacheRead } : {}),
    };
}

/**
 * 执行一轮 Qwen Code 对话：回合前确保专属 home 与 MCP 设置就绪，再以该 home 为 cwd spawn 系统 qwen CLI
 * （参数口径对齐 ComfyReel：-p 文本、--output-format stream-json、-y 自动批准、-m 模型、--resume 续接），
 * stdout 的 stream-json 逐行归一成与内置 Agent 同形的 agent_event item 事件（正文/思考、工具调用与结果、用量）。
 * 上游不支持附件：本轮带附件时直接回明确错误，不静默丢弃。
 */
/** CLI 不存在时给用户的文案：与 probeQwenNow 的探测 detail 同一句，不把原始 spawn ENOENT 英文抛给面板。 */
const QWEN_NOT_FOUND_MESSAGE = "未找到 qwen CLI（请先安装 Qwen Code，并确保 qwen 在 PATH 中）";

function runQwenProviderTurn(turn: TurnRequest, emit: AgentEmit, handle: TurnHandle): Promise<TurnResult> {
    if (turn.attachments?.length) {
        const message = "Qwen Code 不支持附件输入，请去掉附件后重试";
        emit("agent_error", agentErrorPayload(message, "VALIDATION"));
        emit("agent_done", { agent: "qwen", code: 1 });
        return Promise.resolve({ error: message, aborted: false, code: "VALIDATION" });
    }
    const conversationId = String(turn.conversationId || "").trim();
    const turnKey = conversationId || `qwen-turn-${++qwenTurnCounter}`;
    const resumeToken = String(turn.resumeToken || "").trim() || (conversationId ? qwenSessionByConversation.get(conversationId) : undefined);
    let home: string;
    try {
        home = qwenHomeDir();
        ensureQwenHome(home);
    } catch (error) {
        const message = `Qwen 专属配置目录准备失败：${errorMessage(error)}`;
        emit("agent_error", agentErrorPayload(message, "INTERNAL"));
        emit("agent_done", { agent: "qwen", code: 1 });
        return Promise.resolve({ error: message, aborted: false, code: "INTERNAL" });
    }
    const args = [
        "-p", turn.userText,
        "--output-format", "stream-json",
        "-y",
        ...(turn.model ? ["-m", turn.model] : []),
        ...(resumeToken ? ["--resume", resumeToken] : []),
    ];
    return new Promise((resolve) => {
        let child: ChildProcess;
        try {
            // MCP_TOOL_TIMEOUT=600000ms：与 settings.json 里的 MCP timeout 同口径，ask_user 的 540 秒等待必须装得下（用户已显式设置时尊重其值）。
            child = spawn("qwen", args, { cwd: home, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32", windowsHide: true, detached: process.platform !== "win32", env: { ...process.env, MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT || "600000" } });
        } catch (error) {
            const missing = isMissingExecutableError(error);
            const message = missing ? QWEN_NOT_FOUND_MESSAGE : errorMessage(error);
            emit("agent_error", agentErrorPayload(message, missing ? "PROVIDER_UNAVAILABLE" : undefined));
            emit("agent_done", { agent: "qwen", code: 1 });
            resolve({ error: message, aborted: false, ...(missing ? { code: "PROVIDER_UNAVAILABLE" as AgentErrorCode } : {}) });
            return;
        }
        const state = {
            sessionId: "",
            usage: undefined as TurnUsage | undefined,
            error: "",
            errorCode: undefined as AgentErrorCode | undefined,
            stopped: false,
            seq: 0,
            completedSeq: 0,
            messageOpen: false,
            tools: new Map<string, { name: string; input: unknown }>(),
            emittedTools: new Set<string>(),
        };
        const stop = () => {
            state.stopped = true;
            killProcessTree(child);
        };
        qwenStoppers.set(handle, stop);
        activeQwenTurns.set(turnKey, stop);
        const textItemId = () => `qwen-msg-${state.seq}`;
        const reasoningItemId = () => `qwen-reasoning-${state.seq}`;
        const handleLine = (line: string) => {
            let msg: JsonRecord;
            try {
                msg = JSON.parse(line) as JsonRecord;
            } catch {
                emit("agent_log", { text: line });
                return;
            }
            if (msg.type === "system" && msg.subtype === "init") {
                if (typeof msg.session_id === "string" && msg.session_id) state.sessionId = msg.session_id;
                return;
            }
            if (msg.type === "stream_event") {
                const event = (msg.event ?? {}) as JsonRecord;
                if (event.type === "content_block_delta") {
                    const delta = (event.delta ?? {}) as JsonRecord;
                    if (delta.type === "text_delta" && delta.text) emit("agent_event", { agent: "qwen", type: "item.updated", item: { type: "agent_message", id: textItemId(), delta: String(delta.text) } });
                    else if (delta.type === "thinking_delta" && delta.thinking) emit("agent_event", { agent: "qwen", type: "item.updated", item: { type: "reasoning", id: reasoningItemId(), delta: String(delta.thinking) } });
                }
                return;
            }
            if (msg.type === "assistant") {
                state.messageOpen = false;
                if (state.seq <= state.completedSeq) state.seq = state.completedSeq + 1;
                const message = (msg.message ?? {}) as JsonRecord;
                const content = Array.isArray(message.content) ? message.content : [];
                for (const rawBlock of content) {
                    const block = rawBlock as JsonRecord;
                    if (block.type === "text" && block.text) emit("agent_event", { agent: "qwen", type: "item.completed", item: { type: "agent_message", id: textItemId(), text: String(block.text) } });
                    else if (block.type === "thinking" && block.thinking) emit("agent_event", { agent: "qwen", type: "item.completed", item: { type: "reasoning", id: reasoningItemId(), summary: String(block.thinking) } });
                    else if (block.type === "tool_use" && block.id) {
                        const id = String(block.id);
                        if (state.emittedTools.has(id)) continue;
                        state.emittedTools.add(id);
                        const name = qwenToolName(String(block.name || ""));
                        state.tools.set(id, { name, input: block.input });
                        emit("agent_event", { agent: "qwen", type: "item.started", item: { type: "mcp_tool_call", id, tool: name, arguments: block.input } });
                    }
                }
                state.completedSeq = state.seq;
                return;
            }
            if (msg.type === "user") {
                const message = (msg.message ?? {}) as JsonRecord;
                const content = Array.isArray(message.content) ? message.content : [];
                for (const rawBlock of content) {
                    const block = rawBlock as JsonRecord;
                    if (block.type !== "tool_result" || !block.tool_use_id) continue;
                    const id = String(block.tool_use_id);
                    const known = state.tools.get(id);
                    const text = qwenResultText(block.content);
                    const base = { type: "mcp_tool_call", id, ...(known ? { tool: known.name, arguments: known.input } : {}) };
                    if (block.is_error) emit("agent_event", { agent: "qwen", type: "item.completed", item: { ...base, error: { message: text || "工具调用失败" } } });
                    else emit("agent_event", { agent: "qwen", type: "item.completed", item: { ...base, result: text } });
                }
                return;
            }
            if (msg.type === "result") {
                if (typeof msg.session_id === "string" && msg.session_id) state.sessionId = msg.session_id;
                state.usage = qwenUsage(msg.usage) ?? state.usage;
                if (state.usage) emit("agent_event", { agent: "qwen", type: "usage.updated", usage: { input_tokens: state.usage.input_tokens, output_tokens: state.usage.output_tokens, ...(state.usage.cache_read_input_tokens !== undefined ? { cached_input_tokens: state.usage.cache_read_input_tokens } : {}) } });
                if (msg.is_error || (typeof msg.subtype === "string" && msg.subtype !== "success")) state.error = String(msg.result || "") || `Qwen 回合失败（${String(msg.subtype || "error")}）`;
            }
        };
        let out = "";
        const stderr = createAgentLogWriter((text) => emit("agent_log", { text }));
        child.stdout?.on("data", (chunk) => {
            out += chunk.toString();
            const lines = out.split(/\r?\n/);
            out = lines.pop() || "";
            lines.filter(Boolean).forEach(handleLine);
        });
        child.stderr?.on("data", (chunk) => stderr.write(chunk.toString()));
        child.on("error", (error) => {
            // spawn 本身失败（如 CLI 不存在）时先记下文案，统一在 close 里收尾发事件（error 后必有 close）。
            // CLI 不存在（ENOENT）换成探测口径的友好中文并给 PROVIDER_UNAVAILABLE 码，不直抛原始英文。
            if (!state.error) {
                if (isMissingExecutableError(error)) {
                    state.error = QWEN_NOT_FOUND_MESSAGE;
                    state.errorCode = "PROVIDER_UNAVAILABLE";
                } else state.error = error.message;
            }
        });
        child.on("close", (code) => {
            stderr.flush();
            if (out.trim()) handleLine(out.trim());
            if (activeQwenTurns.get(turnKey) === stop) activeQwenTurns.delete(turnKey);
            const aborted = state.stopped || handle.stopRequested;
            let error = state.error;
            if (!error && !aborted && code !== 0) error = `Qwen CLI 异常退出（code ${code ?? "unknown"}）`;
            if (conversationId && state.sessionId) qwenSessionByConversation.set(conversationId, state.sessionId);
            if (error && !aborted) emit("agent_error", agentErrorPayload(error, state.errorCode));
            emit("agent_done", { agent: "qwen", code: error || aborted ? 1 : 0 });
            resolve({ ...(state.sessionId ? { resumeToken: state.sessionId } : {}), error: aborted ? "" : error, aborted, ...(aborted ? { code: "ABORTED" as AgentErrorCode } : state.errorCode ? { code: state.errorCode } : {}), ...(state.usage ? { usage: state.usage } : {}) });
        });
        if (handle.stopRequested) stop();
    });
}
