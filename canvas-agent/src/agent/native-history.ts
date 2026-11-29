import fs from "node:fs";
import path from "node:path";

import { CONFIG_DIR } from "../config.js";
import { logger } from "../utils/logger.js";

/** 原生模式发给模型的一次工具调用。 */
export type NativeToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

/** 原生模式用户消息的多模态内容部分。 */
export type NativeContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

/** 原生模式的对话消息（OpenAI 兼容形状）。 */
export type NativeMessage =
    | { role: "system"; content: string }
    | { role: "user"; content: string | NativeContentPart[] }
    | { role: "assistant"; content: string | null; tool_calls?: NativeToolCall[] }
    | { role: "tool"; tool_call_id: string; content: string };

/** 历史文件格式版本；与 Agent 通信协议版本独立管理，升级时先备份再迁移。 */
export const NATIVE_HISTORY_VERSION = 1;

/** 每个会话最多保留的历史消息条数，超出后从旧到新裁剪。 */
export const MAX_HISTORY_MESSAGES = 20;

/** 最多保留的会话个数，超出后按更新时间删最旧的。 */
const MAX_CONVERSATIONS = 50;

const HISTORY_FILE_NAME = "native-conversations.json";

type NativeHistoryFile = { version: number; conversations: Record<string, { updatedAt: number; messages: NativeMessage[] }> };

/** 裁剪历史到上限内，并保证不把 tool 结果与它的 tool_call 拆开（孤儿 tool 消息整段跳过）。 */
export function trimNativeHistory(messages: NativeMessage[]) {
    let start = Math.max(0, messages.length - MAX_HISTORY_MESSAGES);
    while (start < messages.length && messages[start].role === "tool") start += 1;
    return messages.slice(start);
}

/**
 * 原生会话历史存储：内存 Map + 落盘到配置目录的 native-conversations.json。
 * 落盘用临时文件 + rename 原子替换；首次覆盖进程启动时已存在的文件前先备份为 .bak；
 * 文件损坏或版本未知时拒绝覆盖原文件，降级为纯内存模式。
 */
export class NativeHistoryStore {
    /** 是否可落盘；文件损坏/版本未知时为 false（纯内存模式）。 */
    readonly persistent: boolean;
    private readonly filePath: string;
    private readonly conversations = new Map<string, { updatedAt: number; messages: NativeMessage[] }>();
    private hadFileAtLoad = false;
    private backedUp = false;

    constructor(dir: string) {
        this.filePath = path.join(dir, HISTORY_FILE_NAME);
        this.persistent = this.load();
    }

    /** 当前保存的会话个数。 */
    get size() {
        return this.conversations.size;
    }

    /** 读取某会话的历史（不含 system 消息）；没有时返回空数组。 */
    get(conversationId: string): NativeMessage[] {
        return this.conversations.get(conversationId)?.messages || [];
    }

    /** 列出全部会话（按最近更新倒序），供面板的会话列表展示；标题由首条用户消息派生，不另存字段。 */
    list(): NativeConversationSummary[] {
        return [...this.conversations.entries()]
            .map(([id, entry]) => ({ id, title: conversationTitle(entry.messages), updatedAt: entry.updatedAt, turns: entry.messages.filter((message) => message.role === "user").length }))
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    /** 删除一个会话并落盘；不存在时返回 false。 */
    delete(conversationId: string): boolean {
        if (!this.conversations.delete(conversationId)) return false;
        this.save();
        return true;
    }

    /** 回存某会话的历史：裁剪到上限、淘汰最旧会话，并落盘。 */
    set(conversationId: string, messages: NativeMessage[]) {
        this.conversations.set(conversationId, { updatedAt: Date.now(), messages: trimNativeHistory(messages) });
        while (this.conversations.size > MAX_CONVERSATIONS) {
            let oldestId = "";
            let oldestAt = Infinity;
            for (const [id, entry] of this.conversations) {
                if (entry.updatedAt < oldestAt) {
                    oldestAt = entry.updatedAt;
                    oldestId = id;
                }
            }
            if (!oldestId) break;
            this.conversations.delete(oldestId);
        }
        this.save();
    }

    /** 启动时加载已有历史文件；文件不存在视为空历史，损坏/版本未知则降级并拒绝覆盖。 */
    private load() {
        let raw: string;
        try {
            raw = fs.readFileSync(this.filePath, "utf8");
        } catch {
            return true;
        }
        this.hadFileAtLoad = true;
        try {
            const data = JSON.parse(raw) as NativeHistoryFile;
            if (!data || typeof data !== "object" || data.version !== NATIVE_HISTORY_VERSION || !data.conversations || typeof data.conversations !== "object") {
                throw new Error("历史文件结构或版本不受支持");
            }
            for (const [id, entry] of Object.entries(data.conversations)) {
                if (entry && Array.isArray(entry.messages)) {
                    this.conversations.set(id, { updatedAt: Number(entry.updatedAt) || 0, messages: entry.messages });
                }
            }
            return true;
        } catch (error) {
            logger.warn("原生会话历史文件损坏或版本未知，已降级为纯内存模式，原文件不会被覆盖", { file: this.filePath, error });
            this.conversations.clear();
            return false;
        }
    }

    /** 原子落盘：先写临时文件再 rename 替换；覆盖旧文件前先备份一份 .bak。 */
    private save() {
        if (!this.persistent) return;
        try {
            fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
            if (!this.backedUp && this.hadFileAtLoad && fs.existsSync(this.filePath)) {
                fs.copyFileSync(this.filePath, `${this.filePath}.bak`);
                this.backedUp = true;
            }
            const data: NativeHistoryFile = { version: NATIVE_HISTORY_VERSION, conversations: Object.fromEntries(this.conversations) };
            const tmpPath = `${this.filePath}.tmp-${process.pid}`;
            fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
            fs.renameSync(tmpPath, this.filePath);
        } catch (error) {
            logger.warn("原生会话历史落盘失败，历史只保留在内存中", { file: this.filePath, error });
        }
    }
}

let defaultStore: NativeHistoryStore | null = null;

/** 默认历史存储（配置目录）；首次调用时加载已有文件恢复历史。 */
export function getDefaultNativeHistoryStore() {
    defaultStore ??= new NativeHistoryStore(CONFIG_DIR);
    return defaultStore;
}

/** 面板会话列表里的一条会话摘要。 */
export type NativeConversationSummary = { id: string; title: string; updatedAt: number; turns: number };

/** 取一段文本作为会话标题：压平空白并截断，过长时加省略号。 */
function titleFromText(text: string) {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat;
}

/** 由首条用户消息派生会话标题；没有用户消息时用占位文案。 */
export function conversationTitle(messages: NativeMessage[]): string {
    for (const message of messages) {
        if (message.role !== "user") continue;
        const text = typeof message.content === "string" ? message.content : message.content.find((part) => part.type === "text")?.text || "";
        const title = titleFromText(text);
        if (title) return title;
    }
    return "未命名会话";
}

/** 面板恢复展示用的一条消息：只保留用户/助手文本与工具调用摘要，原始工具结果不展示。 */
export type NativeDisplayMessage = { role: "user" | "assistant" | "tool"; text: string };

/** 把落盘的历史消息转成面板可直接渲染的展示消息。 */
export function toDisplayMessages(messages: NativeMessage[]): NativeDisplayMessage[] {
    const display: NativeDisplayMessage[] = [];
    for (const message of messages) {
        if (message.role === "user") {
            const text = typeof message.content === "string" ? message.content : message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
            if (text.trim()) display.push({ role: "user", text });
        } else if (message.role === "assistant") {
            if (typeof message.content === "string" && message.content.trim()) display.push({ role: "assistant", text: message.content });
            if (message.tool_calls?.length) display.push({ role: "tool", text: message.tool_calls.map((call) => call.function.name).join(", ") });
        }
    }
    return display;
}
