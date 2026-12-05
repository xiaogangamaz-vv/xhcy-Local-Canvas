import crypto from "node:crypto";
import type { ServerResponse } from "node:http";

import { createPendingAsk, listPendingAsks, validateAskSpec } from "../agent/asks.js";
import { appendOpsAuditEntry, extractOpsAuditIds } from "../agent/ops-audit.js";
import { getDefaultProjectMemoryStore, type ProjectMemoryStore } from "../agent/project-memory.js";
import { CANVAS_VIEW_ATTACHMENT_KIND, type AgentAttachment } from "../agent/types.js";
import { logger } from "../utils/logger.js";
import { buildCanvasToolRequest, findProjectStatusNode, fitAttachmentNodeSize } from "./operations.js";
import type { ToolName } from "./schemas.js";
import { computeCanvasVersion } from "./state-summary.js";
import { compactCanvasState, compactNode, findLockedTargets, fullCanvasNode, isToolName, nextCanvasX, parseToolInput, protectedCanvasNode, readCanvasState, validateToolCall } from "./tools.js";
import type { CanvasSnapshot } from "./types.js";

type PendingRequest = { clientId: string; resolve: (value: unknown) => void; reject: (error: Error) => void };
type TurnAttachment = { clientId: string; id: string; name: string; type: string; size: number; width: number; height: number; dataUrl: string };
type ReplayEvent = { type: string; payload: Record<string, unknown> };
export type CodexState = { busy: boolean; threadId: string; turnId: string };
export type McpStartupState = "starting" | "ready" | "failed" | "cancelled";
export type ConversationState = {
    revision: number;
    conversationId: string;
    threadId: string;
    status: "idle" | "preparing" | "ready" | "warning" | "running" | "failed";
    mcpStatuses: Record<string, { status: McpStartupState; error?: string | null; failureReason?: string | null }>;
    sourceClientId?: string;
    error?: string;
};
type McpInventoryItem = { name: string; authStatus?: string };
export const AGENT_PROTOCOL_VERSION = 7;

/** Codex 对话初始化看门狗时限：开始初始化后超过此时限仍未就绪，按失败收尾，避免面板无限等待（数值已在变更说明中告知用户）。 */
export const CONVERSATION_PREPARE_TIMEOUT_MS = 60_000;

const SITE_TOOLS = new Set<ToolName>([
    "site_navigate",
    "canvas_list_projects",
    "workbench_image_get_config",
    "workbench_image_generate",
    "workbench_video_get_config",
    "workbench_video_generate",
    "prompts_search",
    "assets_list",
    "assets_add",
    "generation_get_status",
    // 主体库在网页本地存储里，列表查询与 generation_get_status 同路：原名转发网页由面板回答。
    "canvas_subjects_list",
    // 文档树同样在网页本地存储里（按当前项目分键）：树读与单篇读原名转发网页由面板回答；
    // 写/删走 buildCanvasToolRequest 翻译成 docs_write / docs_delete op 随 canvas_apply_ops 走，不在此列。
    "canvas_docs_tree",
    "canvas_docs_read",
]);

/** 管理网页画布连接、状态、附件和工具请求。 */
export class CanvasSession {
    private clients = new Map<string, ServerResponse>();
    private clientFocusOrder = new Map<string, number>();
    private pending = new Map<string, PendingRequest>();
    private pendingApprovals = new Map<string, Record<string, unknown>>();
    private canvasStates = new Map<string, CanvasSnapshot>();
    private turnAttachments = new Map<string, TurnAttachment>();
    private codexReplayEvents = new Map<string, ReplayEvent>();
    private codexReplayActiveItems = new Set<string>();
    private codexMutationBusy = false;
    private activeClientId = "";
    private boundClientId = "";
    private focusSequence = 0;
    private codexState: CodexState = { busy: false, threadId: "", turnId: "" };
    private conversationState: ConversationState;
    private conversationInventoryComplete = false;
    private preparedConversationThreadId = "";
    private conversationPrepareTimer: ReturnType<typeof setTimeout> | null = null;
    /** 项目记忆存储覆盖（测试注入临时目录实例）；不传时用配置目录的默认单例。 */
    private readonly projectMemoryStoreOverride?: ProjectMemoryStore;
    /** 操作审计文件所在目录覆盖（测试注入临时目录）；不传时用配置目录。 */
    private readonly opsAuditDir?: string;
    /** 当前回合上下文（native 回合入口登记、结束清除）：审计与归属都从这里取，与 turnAttachments 同为单回合槽位。 */
    private turnContext: { txnId?: string; conversationId?: string } | null = null;

    constructor(activeThreadId = "", projectMemoryStore?: ProjectMemoryStore, opsAuditDir?: string) {
        this.projectMemoryStoreOverride = projectMemoryStore;
        this.opsAuditDir = opsAuditDir;
        this.conversationState = {
            revision: 1,
            conversationId: activeThreadId || crypto.randomUUID(),
            threadId: activeThreadId,
            status: activeThreadId ? "ready" : "idle",
            mcpStatuses: {},
        };
    }

    /** 获取当前目标网页的画布状态。 */
    private get canvasState() {
        return this.clients.has(this.targetClientId) ? this.canvasStates.get(this.targetClientId) || null : null;
    }

    /** 获取当前 turn 绑定或最近激活的网页客户端。 */
    private get targetClientId() {
        return this.boundClientId || this.activeClientId;
    }

    /** 返回 Canvas Agent 当前连接状态。 */
    health() {
        return { ok: true, protocolVersion: AGENT_PROTOCOL_VERSION, hasCanvas: Boolean(this.canvasState), clients: this.clients.size, codexBusy: this.codexState.busy, conversation: this.conversationStateSnapshot };
    }

    /** 返回 Codex 是否正在执行任务。 */
    get codexBusy() {
        return this.codexState.busy;
    }

    get codexThreadId() {
        return this.codexState.threadId;
    }

    /** Return a copy that callers can restore after a temporary Codex operation. */
    get codexStateSnapshot(): CodexState {
        return { ...this.codexState };
    }

    /** 返回站点级对话的权威快照。 */
    get conversationStateSnapshot(): ConversationState {
        return { ...this.conversationState, mcpStatuses: { ...this.conversationState.mcpStatuses } };
    }

    /** 原子开始一次新建或恢复对话流程。 */
    beginConversation(options: { threadId?: string; conversationId?: string; sourceClientId?: string } = {}) {
        this.conversationInventoryComplete = false;
        this.preparedConversationThreadId = "";
        this.clearConversationPrepareTimer();
        const snapshot = this.updateConversation({
            conversationId: options.conversationId || options.threadId || crypto.randomUUID(),
            threadId: options.threadId || "",
            status: "preparing",
            mcpStatuses: {},
            sourceClientId: options.sourceClientId,
            error: undefined,
        });
        // 看门狗：初始化迟迟不就绪（Codex 未登录、MCP 卡住等）时按失败收尾，不让面板无限转圈。
        const conversationId = snapshot.conversationId;
        const timer = setTimeout(() => {
            this.conversationPrepareTimer = null;
            if (this.conversationState.status === "preparing" && this.conversationState.conversationId === conversationId) {
                this.failConversationPreparation("Codex 对话初始化超时（60 秒未就绪），已停止等待；可重试，或改用内置 Agent 对话");
            }
        }, CONVERSATION_PREPARE_TIMEOUT_MS);
        timer.unref?.();
        this.conversationPrepareTimer = timer;
        return snapshot;
    }

    /** 清除对话初始化看门狗定时器（状态离开 preparing 或重新开始初始化时调用）。 */
    private clearConversationPrepareTimer() {
        if (!this.conversationPrepareTimer) return;
        clearTimeout(this.conversationPrepareTimer);
        this.conversationPrepareTimer = null;
    }

    /** 记录预热阶段单个 MCP 服务的启动状态。 */
    updateConversationMcp(name: string, status: McpStartupState, error?: string | null, failureReason?: string | null) {
        if (!name || this.conversationState.status !== "preparing") return this.conversationStateSnapshot;
        const snapshot = this.updateConversation({
            mcpStatuses: { ...this.conversationState.mcpStatuses, [name]: { status, error, failureReason } },
        });
        return this.conversationInventoryComplete && this.preparedConversationThreadId
            ? this.completeConversationPreparation(this.preparedConversationThreadId)
            : snapshot;
    }

    /** 用 app-server 的完整 MCP 清单补齐未发送逐项通知的服务。 */
    completeConversationMcpInventory(services: McpInventoryItem[]) {
        if (this.conversationState.status !== "preparing") return this.conversationStateSnapshot;
        const mcpStatuses = { ...this.conversationState.mcpStatuses };
        services.filter((item) => item.name).forEach((item) => {
            const current = mcpStatuses[item.name];
            if (current?.status === "failed" || current?.status === "cancelled") return;
            mcpStatuses[item.name] = item.authStatus === "notLoggedIn"
                ? { status: "failed", error: "MCP 服务未登录", failureReason: "reauthenticationRequired" }
                : { status: "ready" };
        });
        this.conversationInventoryComplete = true;
        return this.updateConversation({ mcpStatuses });
    }

    /** MCP 清单读取结束后提交线程和最终可发送状态。 */
    completeConversationPreparation(threadId: string) {
        this.preparedConversationThreadId = threadId;
        const statuses = this.conversationState.mcpStatuses;
        const hasPending = !this.conversationInventoryComplete || Object.values(statuses).some((item) => item.status === "starting");
        const requiredFailure = statuses["xhcy-canvas"]?.status !== "ready";
        const hasFailure = Object.values(statuses).some((item) => item.status === "failed" || item.status === "cancelled");
        const requiredFailureDetail = statuses["xhcy-canvas"]?.error;
        return this.updateConversation({
            threadId,
            status: hasPending ? "preparing" : requiredFailure ? "failed" : hasFailure ? "warning" : "ready",
            error: requiredFailure ? `XHCY Canvas MCP 初始化失败${requiredFailureDetail ? `：${requiredFailureDetail}` : ""}` : undefined,
        });
    }

    /** 将创建线程或读取 MCP 清单的失败保存为不可发送状态。 */
    failConversationPreparation(error: string) {
        this.conversationInventoryComplete = false;
        this.preparedConversationThreadId = "";
        return this.updateConversation({ status: "failed", error });
    }

    /** 切换到无需重新预热的既有状态，例如删除当前对话后的空状态。 */
    activateConversation(threadId: string, sourceClientId?: string) {
        this.conversationInventoryComplete = false;
        this.preparedConversationThreadId = "";
        return this.updateConversation({
            conversationId: threadId || crypto.randomUUID(),
            threadId,
            status: threadId ? "ready" : "idle",
            mcpStatuses: {},
            sourceClientId,
            error: undefined,
        });
    }

    markConversationRunning(threadId: string) {
        if (!threadId || threadId !== this.conversationState.threadId || !["ready", "warning"].includes(this.conversationState.status)) return this.conversationStateSnapshot;
        return this.updateConversation({ status: "running" });
    }

    finishConversationRun(threadId: string) {
        if (!threadId || threadId !== this.conversationState.threadId) return this.conversationStateSnapshot;
        const hasFailure = Object.values(this.conversationState.mcpStatuses).some((item) => item.status === "failed" || item.status === "cancelled");
        return this.updateConversation({ status: hasFailure ? "warning" : "ready" });
    }

    /** 判断网页客户端是否仍连接到当前 Agent。 */
    hasClient(clientId: string) {
        return this.clients.has(clientId);
    }

    /** 返回当前已连接的全部网页 clientId（调用方需要「恰好只有一个网页」这类判断时使用）。 */
    connectedClientIds() {
        return [...this.clients.keys()];
    }

    /** 读取指定网页上报的画布，避免提炼时受最近焦点或其他标签页影响。 */
    canvasStateForClient(clientId: string) {
        return this.clients.has(clientId) ? this.canvasStates.get(clientId) || null : null;
    }

    /** 原子取得 Codex 写操作权限，避免多个网页并发切换或修改会话。 */
    beginCodexMutation() {
        if (this.codexState.busy || this.codexMutationBusy) return false;
        this.codexMutationBusy = true;
        return true;
    }

    /** 释放 Codex 写操作权限。 */
    endCodexMutation() {
        this.codexMutationBusy = false;
    }

    /** 返回当前 Codex turn 的线程、turn 和发起网页。 */
    get codexEventScope() {
        return {
            threadId: this.codexState.threadId,
            turnId: this.codexState.busy ? this.codexState.turnId : "",
            sourceClientId: this.codexState.busy ? this.boundClientId : "",
        };
    }

    /** 返回刷新后仍需展示的 Codex 权限请求。 */
    get codexPendingApprovals() {
        return [...this.pendingApprovals.values()];
    }

    /** 跟踪需要跨页面重连恢复的 Codex 权限请求。 */
    trackCodexEvent(type: string, payload: Record<string, unknown>) {
        const requestId = String(payload.requestId || "");
        if (type === "codex_approval" && requestId) this.pendingApprovals.set(requestId, payload);
        if (type === "codex_approval_resolved" && requestId) this.pendingApprovals.delete(requestId);
        if (type === "agent_error") this.pendingApprovals.clear();
    }

    /** 更新并广播 Codex 运行状态；静默后台活动可保留上一 turn 的断线重放。 */
    setCodexState(patch: Partial<CodexState>, options: { preserveReplay?: boolean } = {}) {
        const next = { ...this.codexState, ...patch };
        const threadChanged = next.threadId !== this.codexState.threadId;
        const turnChanged = Boolean(this.codexState.turnId && next.turnId && next.turnId !== this.codexState.turnId);
        const nextTurnStarted = !this.codexState.busy && next.busy;
        if (!options.preserveReplay && (threadChanged || turnChanged || nextTurnStarted)) {
            this.codexReplayEvents.clear();
            this.codexReplayActiveItems.clear();
        }
        if (!next.busy) {
            if (this.boundClientId && !this.clients.has(this.boundClientId)) this.boundClientId = "";
        }
        if (next.busy === this.codexState.busy && next.threadId === this.codexState.threadId && next.turnId === this.codexState.turnId) return;
        this.codexState = next;
        logger.debug("Codex state changed", this.codexState);
        this.emitAll("codex_state", this.codexState);
    }

    /** 权威历史已覆盖指定 turn 后，清理其断线重放事件。 */
    acknowledgeCodexHistory(threadId: string, turnIds: string[]) {
        const acknowledged = new Set(turnIds.filter(Boolean));
        if (!threadId || !acknowledged.size) return;
        this.codexReplayEvents.forEach((event, key) => {
            const eventThreadId = String(event.payload.threadId || event.payload.thread_id || "");
            const eventTurnId = String(event.payload.turnId || event.payload.turn_id || "");
            if (eventThreadId === threadId && acknowledged.has(eventTurnId)) {
                this.codexReplayEvents.delete(key);
                this.codexReplayActiveItems.delete(key);
            }
        });
    }

    /** 建立网页与 Canvas Agent 之间的 SSE 连接。 */
    openEvents(url: URL, res: ServerResponse, activeThreadId = "") {
        const clientId = url.searchParams.get("clientId") || crypto.randomUUID();
        const statusOnly = url.searchParams.get("role") === "status";
        logger.info("SSE client connected", { clientId, statusOnly });
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
        if (!statusOnly) {
            this.clients.set(clientId, res);
            if (!this.clientFocusOrder.has(clientId)) this.clientFocusOrder.set(clientId, 0);
            if (!this.activeClientId) {
                this.activeClientId = clientId;
                this.clientFocusOrder.set(clientId, ++this.focusSequence);
            }
        }
        sendEvent(res, "hello", { ok: true, protocolVersion: AGENT_PROTOCOL_VERSION, clientId, workspace: { activeThreadId }, conversation: this.conversationStateSnapshot, codex: this.codexState, pendingApprovals: this.codexPendingApprovals, pendingAsks: listPendingAsks() });
        if (!statusOnly && activeThreadId && this.codexState.threadId === activeThreadId) this.codexReplayEvents.forEach((event) => sendEvent(res, event.type, event.payload));
        const timer = setInterval(() => sendEvent(res, "ping", { time: Date.now() }), 15000);
        res.on("close", () => {
            clearInterval(timer);
            logger.info("SSE client disconnected", { clientId, statusOnly });
            if (statusOnly || this.clients.get(clientId) !== res) return;
            this.clients.delete(clientId);
            this.clientFocusOrder.delete(clientId);
            this.canvasStates.delete(clientId);
            this.pending.forEach((item, requestId) => {
                if (item.clientId !== clientId) return;
                this.pending.delete(requestId);
                item.reject(new Error("请求页面已断开"));
            });
            if (this.activeClientId === clientId) this.activeClientId = [...this.clients.keys()].sort((a, b) => (this.clientFocusOrder.get(b) || 0) - (this.clientFocusOrder.get(a) || 0))[0] || "";
        });
    }

    private updateConversation(patch: Partial<Omit<ConversationState, "revision">>) {
        this.conversationState = { ...this.conversationState, ...patch, revision: this.conversationState.revision + 1 };
        if (this.conversationState.status !== "preparing") this.clearConversationPrepareTimer();
        const snapshot = this.conversationStateSnapshot;
        this.emitAll("conversation_changed", snapshot);
        return snapshot;
    }

    /** 保存指定网页上报的最新画布快照。 */
    updateState(body: unknown, clientId?: string) {
        const targetClientId = clientId || this.activeClientId;
        if (!targetClientId || !this.clients.has(targetClientId)) return;
        const raw = { ...((body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>) };
        delete raw.receipt;
        const state = { ...raw, clientId: targetClientId } as CanvasSnapshot;
        this.canvasStates.set(targetClientId, state);
        logger.debug("Canvas state updated", { clientId: targetClientId, nodes: state.nodes?.length || 0, connections: state.connections?.length || 0 });
    }

    /** 将指定网页设为最近激活的工具目标。 */
    activateClient(clientId: string) {
        if (!this.clients.has(clientId)) throw new Error("当前网页未连接");
        this.activeClientId = clientId;
        this.clientFocusOrder.set(clientId, ++this.focusSequence);
        logger.debug("Canvas client activated", { clientId });
    }

    /** 将当前 Agent turn 固定绑定到指定网页。 */
    bindClient(clientId: string) {
        if (!this.clients.has(clientId)) throw new Error("当前网页未连接");
        this.boundClientId = clientId;
        logger.debug("Canvas client bound to turn", { clientId });
    }

    /** 解除当前 Agent turn 的网页绑定。 */
    releaseClient(clientId: string) {
        if (this.boundClientId === clientId) this.boundClientId = "";
        logger.debug("Canvas client released from turn", { clientId });
    }

    /** 登记当前回合上下文（native 回合入口铸好 txnId 后调用，回合结束传 null 清除）；操作审计靠它给每条记录打归属。 */
    setTurnContext(context: { txnId?: string; conversationId?: string } | null) {
        this.turnContext = context;
    }

    /** 读取当前目标网页的画布快照（native 定稿强确认门禁等需要在 Agent 侧看快照的场景用）；无画布时为 null。 */
    currentCanvasSnapshot() {
        return this.canvasState;
    }

    /**
     * 保存当前 turn 可用的图片附件并返回安全引用。
     * 带内部标记的截图附件（kind = canvas-view）不存入登记表——它只随回合作为多模态内容给模型看，
     * 落图工具按 id 查不到它、回合预落也跳过它；但引用里保留 kind 标记，让下游判断处能显式识别并跳过。
     */
    setTurnAttachments(clientId: string, attachments: AgentAttachment[]) {
        this.turnAttachments.clear();
        return attachments.flatMap((item, index) => {
            if (!item.dataUrl?.startsWith("data:image/")) return [];
            const id = item.id?.trim() || `attachment-${crypto.randomUUID()}`;
            const attachment: TurnAttachment = {
                clientId,
                id,
                name: item.name?.trim() || `图片 ${index + 1}`,
                type: item.type?.startsWith("image/") ? item.type : item.dataUrl.match(/^data:([^;]+)/)?.[1] || "image/png",
                size: positiveNumber(item.size, 0),
                width: positiveNumber(item.width, 1024),
                height: positiveNumber(item.height, 1024),
                dataUrl: item.dataUrl,
            };
            const internal = item.kind === CANVAS_VIEW_ATTACHMENT_KIND;
            if (!internal) this.turnAttachments.set(id, attachment);
            return [{ id, name: attachment.name, type: attachment.type, size: attachment.size, width: attachment.width, height: attachment.height, ...(internal ? { kind: CANVAS_VIEW_ATTACHMENT_KIND } : {}) }];
        });
    }

    /** 清理指定网页或全部 turn 附件。 */
    clearTurnAttachments(clientId?: string) {
        this.turnAttachments.forEach((item, id) => {
            if (!clientId || item.clientId === clientId) this.turnAttachments.delete(id);
        });
    }

    /** 获取属于指定网页 turn 的图片附件。 */
    getTurnAttachment(clientId: string, attachmentId: string) {
        const attachment = this.turnAttachments.get(attachmentId);
        if (!attachment) throw new Error(`找不到本轮图片附件：${attachmentId}`);
        if (attachment.clientId !== clientId) throw new Error("图片附件不属于当前 turn 的发起标签页");
        return attachment;
    }

    /** 接收网页返回的工具调用结果。 */
    resolveResult(clientId: string, body: { requestId?: string; error?: string; result?: unknown }) {
        const item = body.requestId ? this.pending.get(body.requestId) : null;
        if (!item || !body.requestId || item.clientId !== clientId) return false;
        this.pending.delete(body.requestId);
        logger.debug("Canvas tool result received", { clientId, requestId: body.requestId, error: body.error, result: body.result });
        body.error ? item.reject(new Error(body.error)) : item.resolve(body.result);
        return true;
    }

    /** 向全部已连接网页广播事件。 */
    emitAll(type: string, payload: unknown) {
        this.clients.forEach((client) => sendEvent(client, type, payload));
    }

    /** 向全部网页广播带线程归属的事件。 */
    emitThread(type: string, threadId: string, payload: Record<string, unknown> = {}) {
        const data: Record<string, unknown> = { ...payload, threadId };
        const replayKey = codexReplayKey(type, data);
        const eventTurnId = String(data.turnId || data.turn_id || "");
        const currentScope = threadId === this.codexState.threadId && (!this.codexState.turnId || !eventTurnId || eventTurnId === this.codexState.turnId);
        if (this.codexState.busy && currentScope && replayKey) {
            const event = recordValue(data.event);
            const eventKind = String(event.t || "");
            const itemId = String(event.id || recordValue(event.item).id || "");
            if (type === "bot_event" && itemId && (eventKind === "tool_use" || eventKind === "tool_update" || eventKind === "delta" || (eventKind === "thinking" && event.done !== true))) this.codexReplayActiveItems.add(replayKey);
            if (type === "bot_event" && itemId && (eventKind === "tool_result" || eventKind === "message" || (eventKind === "thinking" && event.done === true))) this.codexReplayActiveItems.delete(replayKey);
            if (type === "bot_event" && (eventKind === "turn_completed" || eventKind === "error")) this.clearReplayActiveTurn(threadId, eventTurnId);
            const replayData = this.replaySnapshot(replayKey, data);
            this.codexReplayEvents.set(replayKey, { type, payload: { ...replayData, replayed: true } });
            while (this.codexReplayEvents.size > 240) {
                const evictable = [...this.codexReplayEvents.keys()].find((key) => !this.codexReplayActiveItems.has(key));
                if (!evictable) break;
                this.codexReplayEvents.delete(evictable);
            }
        }
        this.emitAll(type, data);
    }

    /** 为断线重连保存完整的最新文本快照，实时连接仍只接收增量（bot_event 信封版：正文/思考增量累计成 snapshot 全文，tool_update 的 item.delta 并进 item.text）。 */
    private replaySnapshot(replayKey: string, data: Record<string, unknown>) {
        const event = recordValue(data.event);
        const kind = String(event.t || "");
        const previous = recordValue(recordValue(this.codexReplayEvents.get(replayKey)?.payload).event);
        if (kind === "delta" || kind === "thinking") {
            if (event.snapshot === true) return data;
            const accumulated = `${String(previous.text || "")}${String(event.text || "")}`;
            return { ...data, event: { ...event, text: accumulated, snapshot: true } };
        }
        if (kind === "tool_update") {
            const item = recordValue(event.item);
            const delta = String(item.delta || "");
            if (!delta) return data;
            const previousItem = recordValue(previous.item);
            const { delta: _delta, ...snapshotItem } = item;
            return { ...data, event: { ...event, item: { ...previousItem, ...snapshotItem, text: `${String(previousItem.text || "")}${delta}` } } };
        }
        return data;
    }

    private clearReplayActiveTurn(threadId: string, turnId: string) {
        const prefix = `item:${turnId}:`;
        this.codexReplayActiveItems.forEach((key) => {
            if (key.startsWith(prefix)) this.codexReplayActiveItems.delete(key);
        });
        if (!turnId) return;
        this.codexReplayActiveItems.forEach((key) => {
            const event = this.codexReplayEvents.get(key);
            const eventThreadId = String(event?.payload.threadId || event?.payload.thread_id || "");
            const eventTurnId = String(event?.payload.turnId || event?.payload.turn_id || "");
            if (eventThreadId === threadId && eventTurnId === turnId) this.codexReplayActiveItems.delete(key);
        });
    }

    /** 校验工具参数并将调用分派到当前目标网页。 */
    async callTool(name: unknown, rawInput: unknown) {
        if (!isToolName(name)) throw new Error(`未知工具：${String(name)}`);
        logger.info("MCP tool called", { name, input: rawInput, targetClientId: this.targetClientId });
        const input = parseToolInput(name, rawInput) as Record<string, unknown>;
        // 硬校验层：zod 只验形状，这里再验批量上限、坐标合法性与目标节点存在性；违规以工具级错误回给模型，不执行、不落盘。
        const validationError = validateToolCall(name, input, this.canvasState);
        if (validationError) throw new Error(validationError);
        // 项目记忆由本地 Agent 直接处理（读写配置目录的项目记忆存储），不经过画布网页，也不需要网页已连接。
        if (name === "project_memory_update") return this.updateProjectMemory(input);
        // ask_user 同样由本地 Agent 直接处理：登记 pending ask 后经 SSE 请面板渲染提问卡，不走画布工具桥。
        if (name === "ask_user") return this.askUser(input);
        // run_subagents 只能由内置 Agent（原生模式）在回合内直办：分发需要回合的模型配置，MCP 通道没有原生引擎上下文，直接以工具级错误回绝。
        if (name === "run_subagents") throw new Error("run_subagents 只能由内置 Agent（原生模式）在回合内分发子任务，当前通道没有原生引擎上下文，无法执行；请直接完成任务，不要分发子任务。");
        if (SITE_TOOLS.has(name)) {
            if (!this.clients.size) throw new Error("当前没有已连接网页");
            return await this.forwardWithAudit(name, input);
        }
        const readTool = ["canvas_get_state", "canvas_get_node", "canvas_get_selection", "canvas_export_snapshot"].includes(name);
        if (readTool && (!this.clients.size || !this.canvasState)) throw new Error("当前没有已连接画布");
        // get_state 走读预算通道（M3d）：超 64KiB 时按节点分页，cursor/fields 从入参防御式读取（schema 未声明前可能被上层剥掉，缺失即按无参数走）。
        if (name === "canvas_get_state") return readCanvasState(this.canvasState, input);
        if (name === "canvas_export_snapshot") return compactCanvasState(this.canvasState);
        if (name === "canvas_get_node") {
            const node = (this.canvasState?.nodes || []).find((item) => item.id === String(input.nodeId || ""));
            if (!node) throw new Error(`节点不存在：${String(input.nodeId || "")}（可能已被删除，请先用 canvas_get_state 确认当前节点）`);
            return protectedCanvasNode(node, input.fields);
        }
        if (name === "canvas_get_selection") {
            const ids = new Set(this.canvasState?.selectedNodeIds || []);
            return { nodes: (this.canvasState?.nodes || []).filter((node) => ids.has(node.id)).map(compactNode) };
        }
        if (name === "canvas_create_attachment_nodes") return await this.createAttachmentNodes(input as { attachmentIds: string[]; x?: number; y?: number; gap?: number; direction?: "row" | "column" });
        // 《项目状态》去重：同名（或同《项目状态》前缀）的文本节点已存在时不重复新建，直接把既有节点返回给模型。
        // 拦截放在 session 层而不是 operations 层：ops 层只负责把调用翻译成批量操作、拿不到执行结果，
        // 而这里同时握有当前画布快照（现有节点清单）与直答通道，能把「已存在，未重复创建」连同节点本身一次回给模型。
        if (name === "canvas_create_text_node") {
            const existing = findProjectStatusNode(this.canvasState, typeof input.title === "string" ? input.title : undefined);
            if (existing) return { ...fullCanvasNode(existing), note: "已存在同名状态节点，未重复创建；后续更新请用 canvas_update_node_text 修改这个节点，不要再新建。" };
        }
        if (!this.clients.size) throw new Error("当前没有已连接画布");
        const request = buildCanvasToolRequest(name, input, this.canvasState);
        // 本轮 txnId 随请求带给网页：桥接层据此给 Agent 触发生成的任务记录打同值标识，与本地 ops 审计同键关联（M3c）。
        if (this.turnContext?.txnId) (request.input as Record<string, unknown>).__txnId = this.turnContext.txnId;
        // 画布状态版本随 ops 请求回带（AG-3 WP3.1）：与 L0 摘要带给模型的版本同源（同一快照同一哈希），
        // 网页侧本批不校验、只收下；agent 侧另在操作审计里记同一版本，供事后对账。版本过期拒绝是 AG-2 的守卫职责。
        const canvasVersion = computeCanvasVersion(this.canvasState);
        if (canvasVersion) (request.input as Record<string, unknown>).__canvasVersion = canvasVersion;
        // locked 硬拒绝：ops 翻译完成后、转发页面之前拦截——以 locked 节点为写改目标的整次调用直接拒绝并说明原因，
        // 不让锁定节点被 Agent 改动；快照缺失时 findLockedTargets 返回空、行为与此前一致。与《项目状态》去重同层。
        const lockedTargets = findLockedTargets((request.input as { ops?: unknown }).ops, this.canvasState);
        if (lockedTargets.length) {
            throw new Error(`节点已锁定，Agent 只读、不能修改：${lockedTargets.map((node) => `「${node.title || "未命名节点"}」（${node.id}）`).join("、")}。请让用户先在画布上解锁这些节点，再重新操作。`);
        }
        return await this.forwardWithAudit(request.name, request.input, name);
    }

    /** 转发工具请求到网页，拿到回执（或确认失败）后写一条操作审计——只有真正执行过的调用才落审计。 */
    private async forwardWithAudit(requestName: ToolName, input: Record<string, unknown>, auditTool: string = requestName) {
        try {
            const result = await this.requestCanvasTool(requestName, input);
            this.recordOpsAudit(auditTool, true, result);
            return result;
        } catch (error) {
            this.recordOpsAudit(auditTool, false);
            throw error;
        }
    }

    /** 写一条操作审计：归属取当前回合上下文（无回合时为 null），受影响节点 id 从 ops 回执提取，非 ops 类结果只有 tool 与 ok；有画布快照时另记当时的状态版本（AG-3）。 */
    private recordOpsAudit(tool: string, ok: boolean, result?: unknown) {
        const ids = ok ? extractOpsAuditIds(result) : { createdNodeIds: [], updatedNodeIds: [], deletedNodeIds: [] };
        const canvasVersion = computeCanvasVersion(this.canvasState);
        appendOpsAuditEntry({
            ts: new Date().toISOString(),
            txnId: this.turnContext?.txnId ?? null,
            conversationId: this.turnContext?.conversationId ?? null,
            tool,
            ok,
            ...ids,
            ...(canvasVersion ? { canvasVersion } : {}),
        }, this.opsAuditDir);
    }

    /**
     * 执行 ask_user：先校验归一 spec（非法以工具级错误回给模型修正），再登记 pending ask 并经 SSE 发给面板，
     * 原地等用户应答。应答 / 超时（540 秒，见 asks.ts 的 ASK_TIMEOUT_MS）/ 取消（用户跳过、回合结束批量取消）
     * 三态都经 agent_ask_resolved 广播收尾，面板据此收卡。归属取当前回合上下文的 conversationId：
     * native 回合有登记；经 MCP 进来且无回合上下文时为空，这类 ask 只靠超时与手动取消收尾，不会被回合钩子误杀。
     */
    private async askUser(input: Record<string, unknown>) {
        const spec = validateAskSpec(input);
        if (!this.clients.size) throw new Error("当前没有已连接网页，无法向用户提问；请直接在回复里说明需要用户确认的事项，不要重试本工具。");
        const conversationId = this.turnContext?.conversationId || undefined;
        const { askId, outcome } = createPendingAsk(spec, { conversationId });
        const view = { askId, ...(conversationId ? { conversationId } : {}), spec };
        this.emitAll("agent_ask", view);
        const result = await outcome;
        this.emitAll("agent_ask_resolved", { ...view, status: result.status });
        if (result.status !== "answered") {
            return { status: result.status, note: "用户没有作答（跳过或超时未答）。不要替用户做这个决定，也不要立即重复提问；基于已有信息保守继续，或结束本轮并说明在等用户确认。" };
        }
        return result;
    }

    /**
     * 执行 project_memory_update：invalidate 为 true 时把该 label 的有效条目标记失效（忽略 content），
     * 否则 content 必填、做新增/更新。返回该项目当前的有效条目清单。
     */
    private updateProjectMemory(input: Record<string, unknown>) {
        const store = this.projectMemoryStoreOverride ?? getDefaultProjectMemoryStore();
        const projectId = String(input.projectId || "");
        const label = String(input.label || "");
        if (input.invalidate === true) return { ok: true, projectId, entries: store.invalidate(projectId, label) };
        const content = typeof input.content === "string" ? input.content : "";
        if (!content) throw new Error("更新项目记忆需要提供 content；只把旧条目标记失效时请传 invalidate: true");
        return { ok: true, projectId, entries: store.upsert(projectId, label, content) };
    }

    /** 将当前 turn 的附件转换为画布图片节点。 */
    private async createAttachmentNodes(input: { attachmentIds: string[]; x?: number; y?: number; gap?: number; direction?: "row" | "column" }) {
        const clientId = this.targetClientId;
        if (!this.clients.has(clientId)) throw new Error("当前没有已连接画布");
        // 逐个解析：命中的正常落图，未命中的收集起来随结果回给模型，不再让一个坏 id 拖垮整批。
        const attachments: TurnAttachment[] = [];
        const missingAttachmentIds: string[] = [];
        for (const id of input.attachmentIds) {
            try {
                attachments.push(this.getTurnAttachment(clientId, id));
            } catch (error) {
                // 附件属于别的标签页是硬错误（调用方串了），不按「找不到」吞掉。
                if (error instanceof Error && error.message.includes("不属于当前 turn")) throw error;
                missingAttachmentIds.push(id);
            }
        }
        if (!attachments.length) {
            const availableIds = [...this.turnAttachments.keys()];
            throw new Error(`找不到本轮图片附件：${missingAttachmentIds.join("、")}。本轮可用附件 id：${availableIds.length ? availableIds.join("、") : "（无）"}`);
        }
        const x = Number(input.x ?? nextCanvasX(this.canvasState));
        const y = Number(input.y ?? 0);
        const gap = Number(input.gap ?? 40);
        const direction = input.direction || "row";
        let offset = 0;
        const nodes = attachments.map((attachment) => {
            const size = fitAttachmentNodeSize(attachment.width, attachment.height);
            const node = {
                id: `image-${crypto.randomUUID()}`,
                attachmentId: attachment.id,
                title: attachment.name,
                position: { x: direction === "row" ? x + offset : x, y: direction === "column" ? y + offset : y },
                width: size.width,
                height: size.height,
            };
            offset += (direction === "row" ? size.width : size.height) + gap;
            return node;
        });
        try {
            await this.requestCanvasTool("canvas_create_attachment_nodes", { nodes });
            this.recordOpsAudit("canvas_create_attachment_nodes", true, { createdNodes: nodes });
        } catch (error) {
            this.recordOpsAudit("canvas_create_attachment_nodes", false);
            throw error;
        }
        return { nodes: nodes.map(({ id, attachmentId, title }) => ({ id, attachmentId, title })), missingAttachmentIds };
    }

    /** 向目标网页发送工具请求并等待调用结果。 */
    private async requestCanvasTool(name: ToolName, input: Record<string, unknown>) {
        const requestId = crypto.randomUUID();
        const clientId = this.targetClientId;
        const client = this.clients.get(clientId);
        if (!client) throw new Error("当前没有已连接画布");
        sendEvent(client, "tool_call", { requestId, name, input });
        logger.debug("Canvas tool request sent", { requestId, name, input, clientId });
        return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(requestId);
                logger.warn("Canvas tool request timed out", { requestId, name, clientId });
                reject(new Error("画布操作超时"));
            }, 30000);
            this.pending.set(requestId, { clientId, resolve: (value) => (clearTimeout(timer), resolve(value)), reject: (error) => (clearTimeout(timer), reject(error)) });
        });
    }
}

/** 为运行中 turn 的可重放事件生成稳定键。 */
function codexReplayKey(type: string, payload: Record<string, unknown>) {
    const turnId = String(payload.turnId || payload.turn_id || "");
    if (type === "chat_message") {
        const message = recordValue(payload.message);
        const clientMessageId = String(message.clientMessageId || "");
        if (clientMessageId) return `chat:${clientMessageId}`;
        const messageId = String(message.itemId || message.id || "");
        return messageId ? `chat:${turnId}:${messageId}` : "";
    }
    if (type !== "bot_event") return "";
    const event = recordValue(payload.event);
    const itemId = String(event.id || recordValue(event.item).id || "");
    if (itemId) return `item:${turnId}:${itemId}`;
    const kind = String(event.t || "");
    if (kind === "plan") return `plan:${turnId}`;
    if (kind === "usage") return `usage:${turnId}`;
    if (kind === "turn_completed") return `turn.completed:${turnId}`;
    if (kind === "error") return `error:${turnId}`;
    return "";
}

function recordValue(value: unknown) {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** 向 SSE 连接写入一个事件。 */
function sendEvent(res: ServerResponse, type: string, payload: unknown) {
    res.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);
}
/** 将未知数值转换为正数，否则使用默认值。 */
function positiveNumber(value: unknown, fallback: number) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
}
