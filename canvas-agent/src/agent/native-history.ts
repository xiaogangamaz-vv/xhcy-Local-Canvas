import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { CONFIG_DIR } from "../config.js";
import { logger } from "../utils/logger.js";

/** 原生模式发给模型的一次工具调用。 */
export type NativeToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

/** 原生模式用户消息的多模态内容部分。 */
export type NativeContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

/**
 * 结构化状态类别（AG-3 WP3.3）：计划、保真清单、未决确认这类「状态而非聊天」的消息，
 * 在历史摘要压缩时豁免——原文保留不进摘要。类别登记与豁免切分在 compaction-exemptions.ts；
 * 计划卡等数据结构本身归 AG-1，本批只立标记与机制，不造结构。
 */
export type StructuredStateKind = "plan" | "fidelity-checklist" | "pending-confirmation";

/** 原生模式的对话消息（OpenAI 兼容形状）。assistant 的 failed 标记只用于落盘：表示这条是失败回合的占位条目（正文是写给模型与用户看的失败说明），组装模型上下文时必须经 toModelContextMessages 剔除标记，不把存储层字段发给上游。structuredState 同理是存储层标记（见 StructuredStateKind），发给上游前同样经 toModelContextMessages 剔除。 */
export type NativeMessage =
    | { role: "system"; content: string }
    | { role: "user"; content: string | NativeContentPart[]; structuredState?: StructuredStateKind }
    | { role: "assistant"; content: string | null; tool_calls?: NativeToolCall[]; failed?: boolean; structuredState?: StructuredStateKind }
    | { role: "tool"; tool_call_id: string; content: string };

/** 历史文件格式版本；与 Agent 通信协议版本独立管理，升级时先备份再迁移。v2 起会话记录带 model 与 summary 字段。 */
export const NATIVE_HISTORY_VERSION = 2;

/** 每个会话最多保留的历史消息条数，超出后从旧到新裁剪。 */
export const MAX_HISTORY_MESSAGES = 20;

/** 最多保留的会话个数，超出后按更新时间删最旧的。 */
const MAX_CONVERSATIONS = 50;

const HISTORY_FILE_NAME = "native-conversations.json";

/** 结构化压缩摘要：覆盖前 coversMessages 条早期消息的检查点，后续上下文以它代替原文。 */
export type NativeHistorySummary = { text: string; coversMessages: number; updatedAt: number };

/** 一条会话记录：最近消息原文 + 可选的早期摘要 + 本会话使用的模型；分叉出的会话带 forkedFrom 记下源会话 id。 */
export type NativeConversationEntry = { updatedAt: number; model?: string; summary?: NativeHistorySummary; messages: NativeMessage[]; forkedFrom?: string };

type NativeHistoryFile = { version: number; conversations: Record<string, NativeConversationEntry> };

/** 裁剪历史到上限内，并保证不把 tool 结果与它的 tool_call 拆开（孤儿 tool 消息整段跳过）。 */
export function trimNativeHistory(messages: NativeMessage[]) {
    let start = Math.max(0, messages.length - MAX_HISTORY_MESSAGES);
    while (start < messages.length && messages[start].role === "tool") start += 1;
    return messages.slice(start);
}

/**
 * 清理历史尾部未完成的工具往返（逐步落盘会在回合中断时留下这种残尾）：
 * 末尾 assistant 的 tool_calls 若未被后续 tool 结果全部回应，连同其部分结果整段截掉，
 * 避免下轮把缺结果的历史发给上游被拒。完整往返不受影响。
 */
export function sanitizeHistoryTail(messages: NativeMessage[]) {
    let end = messages.length;
    for (;;) {
        let i = end;
        const answered = new Set<string>();
        while (i > 0 && messages[i - 1].role === "tool") {
            answered.add((messages[i - 1] as { tool_call_id: string }).tool_call_id);
            i -= 1;
        }
        const prev = i > 0 ? messages[i - 1] : undefined;
        if (prev?.role === "assistant" && prev.tool_calls?.length) {
            if (prev.tool_calls.every((call) => answered.has(call.id))) return messages.slice(0, end);
            end = i - 1;
            continue;
        }
        if (answered.size) {
            end = i;
            continue;
        }
        return messages.slice(0, end);
    }
}

/** 计算每轮的起始下标：一轮从一条 user 消息开始，到下一条 user 消息之前结束；轮次按 user 消息出现顺序从 0 计。 */
export function turnStartIndices(messages: NativeMessage[]): number[] {
    const starts: number[] = [];
    messages.forEach((message, index) => {
        if (message.role === "user") starts.push(index);
    });
    return starts;
}

/** 取一条 user 消息的纯文本：字符串内容直接用，多模态内容拼接其中的 text 部分。 */
function userMessageText(message: NativeMessage): string {
    if (message.role !== "user") return "";
    return typeof message.content === "string" ? message.content : message.content.filter((part) => part.type === "text").map((part) => part.text).join("");
}

/**
 * 原生会话历史存储：内存 Map + 落盘到配置目录的 native-conversations.json。
 * 落盘用临时文件 + rename 原子替换；首次覆盖进程启动时已存在的文件前先备份为 .bak；
 * 主文件损坏或版本未知时先尝试从 .bak 恢复，主备皆坏才拒绝覆盖原文件、降级为纯内存模式（两种结局都有标记对外可见）。
 * 加载后做一次恢复扫描：尾部是裸 user 消息的会话（回合被受理后从未收尾）补一条中断占位再落盘。
 */
export class NativeHistoryStore {
    /** 是否可落盘；主文件与 .bak 皆损坏/版本未知时为 false（纯内存模式）。 */
    readonly persistent: boolean;
    private readonly filePath: string;
    private readonly conversations = new Map<string, NativeConversationEntry>();
    private hadFileAtLoad = false;
    private backedUp = false;
    private degradedFlag = false;
    private restoredFromBackupFlag = false;

    constructor(dir: string) {
        this.filePath = path.join(dir, HISTORY_FILE_NAME);
        this.persistent = this.load();
        if (this.persistent) this.sweepInterruptedTurns();
    }

    /** 是否已降级为纯内存模式（主文件与 .bak 皆不可用）；供 diagnostics 如实上报，不再静默降级。 */
    get degraded() {
        return this.degradedFlag;
    }

    /** 本次加载是否因主文件损坏而从 .bak 备份恢复；供 diagnostics 如实上报。 */
    get restoredFromBackup() {
        return this.restoredFromBackupFlag;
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
            .map(([id, entry]) => ({ id, title: conversationTitle(entry.messages) + (entry.forkedFrom ? "（分叉）" : ""), updatedAt: entry.updatedAt, turns: entry.messages.filter((message) => message.role === "user").length, ...(entry.model ? { model: entry.model } : {}) }))
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    /** 读取某会话的完整记录（消息 + 摘要 + 模型）；没有时返回 undefined。 */
    getEntry(conversationId: string): NativeConversationEntry | undefined {
        return this.conversations.get(conversationId);
    }

    /** 压缩回存：以尾巴消息 + 结构化摘要替换会话记录（模型字段保留），并落盘。 */
    compact(conversationId: string, tailMessages: NativeMessage[], summary: NativeHistorySummary) {
        const existing = this.conversations.get(conversationId);
        if (!existing) return;
        this.conversations.set(conversationId, { updatedAt: Date.now(), messages: trimNativeHistory(tailMessages), summary, ...(existing.model ? { model: existing.model } : {}), ...(existing.forkedFrom ? { forkedFrom: existing.forkedFrom } : {}) });
        this.save();
    }

    /**
     * 回退会话：删掉第 toTurn 轮及其后的全部消息，保留部分过一遍尾部清理（不留未完成的工具往返），
     * 摘要与模型不动，并落盘。返回被删那轮的用户文本；保留后消息为空且没有摘要时整个会话删除（deleted: true）。
     * 会话不存在或 toTurn 越界返回 undefined。
     */
    rewind(conversationId: string, toTurn: number): { userText: string; deleted: boolean } | undefined {
        const entry = this.conversations.get(conversationId);
        if (!entry) return undefined;
        const starts = turnStartIndices(entry.messages);
        if (!Number.isInteger(toTurn) || toTurn < 0 || toTurn >= starts.length) return undefined;
        const userText = userMessageText(entry.messages[starts[toTurn]]);
        const kept = sanitizeHistoryTail(entry.messages.slice(0, starts[toTurn]));
        if (!kept.length && !entry.summary) {
            this.conversations.delete(conversationId);
            this.save();
            return { userText, deleted: true };
        }
        this.conversations.set(conversationId, { ...entry, updatedAt: Date.now(), messages: kept });
        this.save();
        return { userText, deleted: false };
    }

    /**
     * 分叉会话：把第 0..toTurn 轮（含该轮全部消息）连同摘要、模型复制到一个新会话，
     * 新会话带 forkedFrom 记下源会话 id，并落盘。返回新会话 id；会话不存在或 toTurn 越界返回 undefined。
     */
    fork(conversationId: string, toTurn: number): string | undefined {
        const entry = this.conversations.get(conversationId);
        if (!entry) return undefined;
        const starts = turnStartIndices(entry.messages);
        if (!Number.isInteger(toTurn) || toTurn < 0 || toTurn >= starts.length) return undefined;
        const end = toTurn + 1 < starts.length ? starts[toTurn + 1] : entry.messages.length;
        const newId = randomUUID();
        this.conversations.set(newId, { updatedAt: Date.now(), messages: sanitizeHistoryTail(entry.messages.slice(0, end)), forkedFrom: conversationId, ...(entry.model ? { model: entry.model } : {}), ...(entry.summary ? { summary: entry.summary } : {}) });
        this.save();
        return newId;
    }

    /** 删除一个会话并落盘；不存在时返回 false。 */
    delete(conversationId: string): boolean {
        if (!this.conversations.delete(conversationId)) return false;
        this.save();
        return true;
    }

    /** 回存某会话的历史：裁剪到上限、淘汰最旧会话，并落盘。meta.model 记下本会话最近使用的模型（不传时保留原值），已有摘要不被消息回存冲掉。 */
    set(conversationId: string, messages: NativeMessage[], meta?: { model?: string }) {
        const existing = this.conversations.get(conversationId);
        this.conversations.set(conversationId, { updatedAt: Date.now(), messages: trimNativeHistory(messages), ...(meta?.model || existing?.model ? { model: meta?.model || existing?.model } : {}), ...(existing?.summary ? { summary: existing.summary } : {}), ...(existing?.forkedFrom ? { forkedFrom: existing.forkedFrom } : {}) });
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

    /**
     * 启动时加载已有历史文件；文件不存在视为空历史。
     * 主文件损坏/版本未知时先尝试解析 .bak 备份恢复（备份是最近一次覆盖前留下的好副本）；
     * 主备皆坏才降级为纯内存模式并拒绝覆盖原文件。两种结局都通过 degraded / restoredFromBackup 标记对外可见。
     */
    private load() {
        let raw: string;
        try {
            raw = fs.readFileSync(this.filePath, "utf8");
        } catch {
            return true;
        }
        this.hadFileAtLoad = true;
        try {
            this.parseFile(raw);
            return true;
        } catch (error) {
            try {
                const backupRaw = fs.readFileSync(`${this.filePath}.bak`, "utf8");
                this.conversations.clear();
                this.parseFile(backupRaw);
                this.restoredFromBackupFlag = true;
                // .bak 已是最后的好副本：首次落盘时不要再拿损坏的主文件去覆盖它，直接跳过备份步。
                this.backedUp = true;
                logger.warn("原生会话历史文件损坏或版本未知，已从 .bak 备份恢复", { file: this.filePath, error });
                return true;
            } catch {
                logger.warn("原生会话历史文件损坏或版本未知，已降级为纯内存模式，原文件不会被覆盖", { file: this.filePath, error });
                this.conversations.clear();
                this.degradedFlag = true;
                return false;
            }
        }
    }

    /** 解析一份历史文件内容并填入内存；结构或版本不受支持时抛错（由 load 决定恢复或降级）。 */
    private parseFile(raw: string) {
        const data = JSON.parse(raw) as NativeHistoryFile;
        if (!data || typeof data !== "object" || (data.version !== 1 && data.version !== NATIVE_HISTORY_VERSION) || !data.conversations || typeof data.conversations !== "object") {
            throw new Error("历史文件结构或版本不受支持");
        }
        for (const [id, entry] of Object.entries(data.conversations)) {
            if (entry && Array.isArray(entry.messages)) {
                const summary = entry.summary && typeof entry.summary.text === "string" && Number.isFinite(entry.summary.coversMessages) ? { text: entry.summary.text, coversMessages: entry.summary.coversMessages, updatedAt: Number(entry.summary.updatedAt) || 0 } : undefined;
                this.conversations.set(id, { updatedAt: Number(entry.updatedAt) || 0, messages: entry.messages, ...(typeof entry.model === "string" && entry.model ? { model: entry.model } : {}), ...(summary ? { summary } : {}), ...(typeof entry.forkedFrom === "string" && entry.forkedFrom ? { forkedFrom: entry.forkedFrom } : {}) });
            }
        }
    }

    /**
     * 启动恢复扫描：最后一条是裸 user 消息的会话，说明回合已被受理（意图先行已落盘）但从未收尾——
     * 典型是进程在回合中途被杀/崩溃，连失败 catch 都没来得及跑。给它补一条「被中断」失败占位并落盘，
     * 避免半截会话以无结尾形态进入后续上下文，也让面板能如实展示这轮的结果。
     * 前提：正常运行中不会出现裸 user 结尾——回合进行中不经过 load（load 只在进程启动构造存储时发生），
     * 回合的每步落盘都带后续条目、成功有收尾、失败有 catch 占位。
     * 幂等：补过占位的会话尾部是 assistant，重复 load 不会重复补。
     */
    private sweepInterruptedTurns() {
        let patched = false;
        for (const [id, entry] of this.conversations) {
            if (entry.messages.at(-1)?.role !== "user") continue;
            const messages = trimNativeHistory([...entry.messages, { role: "assistant", content: "（上一轮被中断，未完成）", failed: true }]);
            this.conversations.set(id, { ...entry, messages });
            patched = true;
        }
        if (patched) this.save();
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
export type NativeConversationSummary = { id: string; title: string; updatedAt: number; turns: number; model?: string };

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

/** 历史里图片被剥离后的占位行：图片本体是 MB 级 dataUrl，若随历史落盘并在每轮组装上下文时原样重发，请求体会随轮次无限膨胀（且 token 估算对图片部分几乎无感，压缩机制拦不住）；画布上的对应节点还在，模型需要看图时可经工具重新读取。 */
export const HISTORY_IMAGE_PLACEHOLDER = "[此处曾附带图片，已不在上下文中；画布上的对应节点仍可通过工具查看]";

/**
 * 剥离消息中的图片部分（只动 user 消息的多部分 content）：image_url 部分全部去掉；若该消息因此少了图片，
 * 在最后一个文本部分末尾补一行占位（没有文本部分时新建一个文本部分），多张图也只补一行。
 * 纯文本消息、无图的多部分消息、assistant/tool 消息原样返回（同一引用）；不修改传入数组与原消息对象，改动过的消息返回新对象。
 */
export function stripHistoryImages(messages: NativeMessage[]): NativeMessage[] {
    return messages.map((message) => {
        if (message.role !== "user" || typeof message.content === "string") return message;
        if (!message.content.some((part) => part.type === "image_url")) return message;
        const texts = message.content.filter((part): part is Extract<NativeContentPart, { type: "text" }> => part.type === "text");
        const lastText = texts.at(-1);
        const content: NativeContentPart[] = lastText
            ? [...texts.slice(0, -1), { type: "text", text: `${lastText.text}\n${HISTORY_IMAGE_PLACEHOLDER}` }]
            : [{ type: "text", text: HISTORY_IMAGE_PLACEHOLDER }];
        return { role: "user", content };
    });
}

/**
 * 把落盘历史转成可直接发给模型的消息：失败回合的占位 assistant 条目（带 failed 标记）替换为去掉标记的普通条目，
 * 占位正文（失败说明）保留——既不把存储层字段发给上游，也维持 user/assistant 交替、不出现连续两条 user 消息；
 * 占位正文为空时整条跳过。其余消息透传前再经 stripHistoryImages 防御性剥图：
 * 旧版本落盘的历史里可能已存有 dataUrl，必须保证升级后组装上下文时不再重发。
 */
export function toModelContextMessages(messages: NativeMessage[]): NativeMessage[] {
    const context: NativeMessage[] = [];
    for (const message of messages) {
        if (message.role === "assistant" && message.failed) {
            if (typeof message.content === "string" && message.content) context.push({ role: "assistant", content: message.content });
            continue;
        }
        if ((message.role === "user" || message.role === "assistant") && message.structuredState) {
            // 存储层标记不发给上游：复制一份去掉标记的消息（assistant 的 tool_calls 等其余字段原样保留）。
            const { structuredState: _marker, ...rest } = message;
            context.push(rest as NativeMessage);
            continue;
        }
        context.push(message);
    }
    return stripHistoryImages(context);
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
