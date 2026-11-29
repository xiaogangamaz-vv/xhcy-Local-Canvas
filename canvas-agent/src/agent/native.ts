import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { zodToJsonSchema } from "zod-to-json-schema";

import { toolDescriptions, toolInputSchemas, toolNames } from "../canvas/schemas.js";
import { AGENT_PROMPT } from "../config.js";
import { errorMessage } from "../utils/value.js";
import type { AgentEmit } from "./types.js";

/** 原生模式使用的 OpenAI 兼容模型配置；apiKey 只进请求头，不写日志、不落盘。 */
export type NativeModelConfig = { baseUrl: string; apiKey: string; model: string };

/** 原生模式的外部依赖：画布工具执行入口、模型配置与站点工作区路径。 */
export type NativeDeps = {
    callTool: (name: unknown, input: unknown) => Promise<unknown>;
    modelConfig: NativeModelConfig;
    workspacePath?: string;
};

/** 用户随本轮消息附带的文件；原生模式只把图片转成多模态内容发给模型。 */
export type NativeAttachment = { name?: string; type?: string; dataUrl?: string };

/** 单轮任务的可选参数：跨轮会话、启用技能与附件。 */
export type NativeTurnOptions = {
    conversationId?: string;
    skillName?: string;
    attachments?: NativeAttachment[];
};

type NativeToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

type NativeContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

type NativeMessage =
    | { role: "system"; content: string }
    | { role: "user"; content: string | NativeContentPart[] }
    | { role: "assistant"; content: string | null; tool_calls?: NativeToolCall[] }
    | { role: "tool"; tool_call_id: string; content: string };

/** 单轮任务内模型与工具的最大往返轮数，防止模型无限调用工具。 */
const MAX_ROUNDS = 24;

/** 每个会话最多保留的历史消息条数，超出后从旧到新裁剪。 */
const MAX_HISTORY_MESSAGES = 20;

const NATIVE_MODE_NOTE = "你现在运行在画布的原生模式下：没有外部编程工具，所有画布操作都通过本轮提供的工具完成，工具结果会直接返回给你。完成任务后，用简洁中文向用户汇报做了什么；涉及费用的生成动作，仍按上文纪律先经用户确认再执行。";

/** 按 conversationId 保存的会话历史（不含 system 消息）；进程重启即丢弃。 */
const conversationHistories = new Map<string, NativeMessage[]>();

/** 正在运行的原生任务的中断控制器，按 conversationId（无会话时用随机键）索引。 */
const activeNativeTurns = new Map<string, AbortController>();

/**
 * 中断正在运行的原生任务：给出 conversationId 时只停该会话，否则停全部。
 * 返回是否确有任务被中断。
 */
export function interruptNativeTurn(conversationId?: string) {
    if (conversationId) {
        const controller = activeNativeTurns.get(conversationId);
        if (!controller) return false;
        controller.abort();
        return true;
    }
    if (!activeNativeTurns.size) return false;
    for (const controller of activeNativeTurns.values()) controller.abort();
    return true;
}

/** 沿用 Codex 客户端的定位逻辑，判断随包的 Codex CLI 执行文件是否存在。 */
export function isCodexAvailable() {
    try {
        const require = createRequire(import.meta.url);
        const bin = path.join(path.dirname(require.resolve("@openai/codex/package.json")), "bin", "codex.js");
        return fs.existsSync(bin);
    } catch {
        return false;
    }
}

/** 裁剪历史到上限内，并保证不把 tool 结果与它的 tool_call 拆开（孤儿 tool 消息整段跳过）。 */
function trimHistory(messages: NativeMessage[]) {
    let start = Math.max(0, messages.length - MAX_HISTORY_MESSAGES);
    while (start < messages.length && messages[start].role === "tool") start += 1;
    return messages.slice(start);
}

let cachedTools: unknown[] | null = null;

/** 将现有画布工具定义转换为 OpenAI tools 格式（全量构建一次后缓存）。 */
function nativeTools() {
    cachedTools ??= toolNames.map((name) => {
        const parameters = zodToJsonSchema(toolInputSchemas[name], { target: "openApi3", $refStrategy: "none" }) as Record<string, unknown>;
        delete parameters.$schema;
        return { type: "function", function: { name, description: toolDescriptions[name], parameters } };
    });
    return cachedTools;
}

/** 读取工作区技能的 SKILL.md 正文；找不到时记一条日志并返回 null，不中断任务。 */
async function loadSkillBody(workspacePath: string | undefined, skillName: string, emit: AgentEmit) {
    if (!workspacePath || /[/\\]/.test(skillName) || skillName === "." || skillName === "..") {
        emit("agent_log", { text: `技能「${skillName}」名称无效或工作区未知，本轮不注入技能正文` });
        return null;
    }
    try {
        return await fs.promises.readFile(path.join(workspacePath, ".agents", "skills", skillName, "SKILL.md"), "utf8");
    } catch {
        emit("agent_log", { text: `未找到技能「${skillName}」的 SKILL.md，本轮不注入技能正文` });
        return null;
    }
}

/** 把本轮附件转成用户消息内容：图片转 image_url 部分，非图片忽略并记日志。 */
function buildUserContent(prompt: string, attachments: NativeAttachment[] | undefined, emit: AgentEmit): string | NativeContentPart[] {
    const images: NativeContentPart[] = [];
    for (const attachment of attachments || []) {
        const type = String(attachment?.type || "");
        const dataUrl = String(attachment?.dataUrl || "");
        if (type.startsWith("image/") && dataUrl.startsWith("data:") && dataUrl.includes(";base64,")) {
            images.push({ type: "image_url", image_url: { url: dataUrl } });
        } else {
            emit("agent_log", { text: `已忽略附件「${String(attachment?.name || "未命名")}」：原生模式只接收图片附件` });
        }
    }
    return images.length ? [{ type: "text", text: prompt }, ...images] : prompt;
}

/** 使用用户自己的 OpenAI 兼容模型执行一轮带画布工具的 Agent 任务。 */
export async function runNativeTurn(prompt: string, emit: AgentEmit, deps: NativeDeps, options: NativeTurnOptions = {}) {
    if (!prompt.trim()) return;
    const conversationId = String(options.conversationId || "").trim();
    const controller = new AbortController();
    const registryKey = conversationId || crypto.randomUUID();
    activeNativeTurns.set(registryKey, controller);
    const history = conversationId ? conversationHistories.get(conversationId) || [] : [];
    try {
        const messages: NativeMessage[] = [{ role: "system", content: `${AGENT_PROMPT}\n\n${NATIVE_MODE_NOTE}` }];
        if (options.skillName) {
            const skillBody = await loadSkillBody(deps.workspacePath, String(options.skillName).trim(), emit);
            if (skillBody) {
                messages.push({
                    role: "system",
                    content: `以下是本轮启用的技能「${String(options.skillName).trim()}」的 SKILL.md 正文，请按它执行。注意：该技能的 references/ 参考文件未随附、当前也无法读取，需要细节时以正文为准。\n\n${skillBody}`,
                });
            }
        }
        messages.push(...history);
        const turnStart = messages.length;
        messages.push({ role: "user", content: buildUserContent(prompt, options.attachments, emit) });
        const turnKey = crypto.randomUUID();
        for (let round = 0; round < MAX_ROUNDS; round++) {
            if (controller.signal.aborted) throw new Error("已被用户停止");
            const itemId = `${turnKey}-message-${round}`;
            const reply = await requestChatCompletion(deps.modelConfig, messages, (delta) => {
                emit("agent_event", { agent: "native", type: "item.updated", item: { type: "agent_message", id: itemId, delta } });
            }, controller.signal);
            messages.push({ role: "assistant", content: reply.content || null, ...(reply.toolCalls.length ? { tool_calls: reply.toolCalls } : {}) });
            if (reply.content) emit("agent_event", { agent: "native", type: "item.completed", item: { type: "agent_message", id: itemId, text: reply.content } });
            if (!reply.toolCalls.length) {
                if (conversationId) conversationHistories.set(conversationId, trimHistory([...history, ...messages.slice(turnStart)]));
                emit("agent_done", { agent: "native", code: 0 });
                return;
            }
            for (const call of reply.toolCalls) {
                messages.push({ role: "tool", tool_call_id: call.id, content: await runNativeToolCall(call, emit, deps) });
                if (controller.signal.aborted) throw new Error("已被用户停止");
            }
        }
        emit("agent_error", { message: `已达到单轮最大工具调用轮数（${MAX_ROUNDS} 轮），本次任务已停止` });
        emit("agent_done", { agent: "native", code: 1 });
    } catch (error) {
        if (controller.signal.aborted) {
            emit("agent_error", { message: "已被用户停止" });
        } else {
            emit("agent_error", { message: errorMessage(error) });
        }
        emit("agent_done", { agent: "native", code: 1 });
    } finally {
        if (activeNativeTurns.get(registryKey) === controller) activeNativeTurns.delete(registryKey);
    }
}

/** 执行一次工具调用，广播工具活动事件，并返回回填给模型的结果文本。 */
async function runNativeToolCall(call: NativeToolCall, emit: AgentEmit, deps: NativeDeps) {
    const name = call.function.name;
    let input: unknown = {};
    try {
        input = JSON.parse(call.function.arguments || "{}");
    } catch {
        input = {};
    }
    emit("agent_event", { agent: "native", type: "item.started", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input } });
    try {
        const result = await deps.callTool(name, input);
        emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, result } });
        return typeof result === "string" ? result : JSON.stringify(result ?? null);
    } catch (error) {
        const message = errorMessage(error);
        emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, error: { message } } });
        return `工具调用失败：${message}`;
    }
}

/** 流式请求失败且疑似不支持流式时，回退为非流式请求。 */
class StreamFallbackError extends Error {}

/** 请求一次聊天补全，优先流式输出文本增量，不支持流式时自动回退。 */
async function requestChatCompletion(config: NativeModelConfig, messages: NativeMessage[], onDelta: (text: string) => void, signal: AbortSignal) {
    try {
        return await postChatCompletion(config, messages, true, onDelta, signal);
    } catch (error) {
        if (error instanceof StreamFallbackError && !signal.aborted) return postChatCompletion(config, messages, false, onDelta, signal);
        throw error;
    }
}

/** 向 {baseUrl}/chat/completions 发送一次请求并解析回复。 */
async function postChatCompletion(config: NativeModelConfig, messages: NativeMessage[], stream: boolean, onDelta: (text: string) => void, signal: AbortSignal) {
    const response = await fetch(`${config.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({ model: config.model, messages, tools: nativeTools(), stream }),
        signal,
    });
    if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 300);
        if (stream && [400, 404, 405, 415, 422].includes(response.status)) throw new StreamFallbackError();
        throw new Error(`模型服务请求失败（HTTP ${response.status}）${detail ? `：${detail}` : ""}`);
    }
    if (stream && response.headers.get("content-type")?.includes("text/event-stream") && response.body) {
        return readStreamingCompletion(response.body, onDelta);
    }
    const data = (await response.json()) as { choices?: Array<{ message?: { content?: string | null; tool_calls?: NativeToolCall[] } }> };
    const message = data.choices?.[0]?.message;
    const content = message?.content || "";
    if (content) onDelta(content);
    return { content, toolCalls: message?.tool_calls || [] };
}

/** 解析 SSE 流式补全，累积文本增量与分片到达的工具调用。 */
async function readStreamingCompletion(body: ReadableStream<Uint8Array>, onDelta: (text: string) => void) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    const toolCalls = new Map<number, NativeToolCall>();
    const consume = (line: string) => {
        if (!line.startsWith("data:")) return;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") return;
        let chunk: { choices?: Array<{ delta?: { content?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }> };
        try {
            chunk = JSON.parse(data);
        } catch {
            return;
        }
        const delta = chunk.choices?.[0]?.delta;
        if (!delta) return;
        if (delta.content) {
            content += delta.content;
            onDelta(delta.content);
        }
        for (const part of delta.tool_calls || []) {
            const index = part.index ?? 0;
            const current = toolCalls.get(index) || { id: "", type: "function" as const, function: { name: "", arguments: "" } };
            if (part.id) current.id = part.id;
            if (part.function?.name) current.function.name += part.function.name;
            if (part.function?.arguments) current.function.arguments += part.function.arguments;
            toolCalls.set(index, current);
        }
    };
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        lines.forEach(consume);
    }
    if (buffer) consume(buffer);
    const calls = [...toolCalls.values()].filter((call) => call.function.name);
    calls.forEach((call, index) => {
        if (!call.id) call.id = `native-tool-${index}`;
    });
    return { content, toolCalls: calls };
}
