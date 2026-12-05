import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "antd";
import { GitFork, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { motion, useSpring, useTransform } from "motion/react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { summarizeCanvasAgentOps } from "@/lib/canvas/canvas-agent-ops";
import { useAgentStore, type AgentChatItem, type AgentPendingApproval, type AgentPendingAsk, type AgentPendingToolCall, type AgentRuntime, type AgentTokenUsage } from "@/stores/use-agent-store";

import { providerLabel } from "./agent-runtimes";
import { AgentApprovalCard, AgentAskCard, AgentChatMessage, AgentCommandGroup, AgentPendingToolCard, AgentToolCard, AgentWorkingMessage } from "./agent-chat-message";
import { AgentEmptyState } from "./agent-empty-state";
import type { AgentPlanCardActions } from "./plan-card";
import { agentMessageToChatMessage, currentPlanMessage, isPlanMessage, latestPlanMessage, toolCallDetail, toolName, workingActivity } from "./agent-event-formatters";
import { AgentScrollToBottom } from "./agent-scroll-to-bottom";

const SCROLL_BOTTOM_THRESHOLD = 48;
const historyMessageStyle = { contentVisibility: "auto", containIntrinsicSize: "0 80px" } as const;

/** 内置 Agent 的消息级操作回调（toTurn 按 user 消息顺序计数，从 0 起）；仅内置模式且已有会话时由面板传入。 */
export type AgentNativeTurnActions = {
    disabled: boolean;
    onRegenerate: (toTurn: number) => void;
    onEdit: (toTurn: number) => void;
    onDelete: (toTurn: number) => void;
    onFork: (toTurn: number) => void;
    /** 失败说明条旁的「重新发送」：按错误条记录的原回合用户消息重发；仅内置模式传入。 */
    onResendError?: (item: AgentChatItem) => void;
};

export function AgentChatTimeline({
    theme,
    runtime,
    pendingTool,
    pendingApprovals,
    pendingAsks,
    askSubmittingId,
    sending,
    waiting,
    onRejectTool,
    onApproveTool,
    onApprovalDecision,
    onAskSubmit,
    onAskCancel,
    onSuggestion,
    nativeTurnActions,
    planActions,
    onWorkflow,
    onOpenSkills,
}: {
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    runtime: AgentRuntime;
    pendingTool: AgentPendingToolCall | null;
    pendingApprovals: AgentPendingApproval[];
    pendingAsks: AgentPendingAsk[];
    askSubmittingId?: string;
    sending: boolean;
    waiting: boolean;
    onRejectTool: () => void;
    onApproveTool: () => void;
    onApprovalDecision: (approval: AgentPendingApproval, decision: "accept" | "acceptForSession" | "decline") => void;
    onAskSubmit: (ask: AgentPendingAsk, body: Record<string, unknown>) => void;
    onAskCancel: (ask: AgentPendingAsk) => void;
    onSuggestion: (prompt: string) => void;
    nativeTurnActions?: AgentNativeTurnActions;
    /** AG-1 批 2：计划卡的确认/重规划入口（面板传入，卡片修订/重试/历史走服务端直调）。 */
    planActions?: AgentPlanCardActions;
    onWorkflow?: (id: "ecommerce" | "storyboard") => void;
    onOpenSkills?: () => void;
}) {
    const { t } = useTranslation();
    const messages = useAgentStore((state) => state.messages);
    const connected = useAgentStore((state) => state.connected);
    const bootstrapStatus = useAgentStore((state) => state.bootstrapStatus);
    const mcpStartupStatuses = useAgentStore((state) => state.mcpStartupStatuses);
    const timeline = useMemo(() => groupTimelineMessages(messages), [messages]);
    // 每条 user 消息的轮次下标（按 messages 列表顺序数 user 消息，system 摘要不计）与最后一条 user 消息。
    const userTurns = useMemo(() => {
        const index = new Map<string, number>();
        let lastUserId = "";
        let turn = 0;
        messages.forEach((item) => {
            if (item.role !== "user") return;
            index.set(item.id, turn++);
            lastUserId = item.id;
        });
        return { index, lastUserId };
    }, [messages]);
    const listRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const followMessagesRef = useRef(true);
    const [showScrollToBottom, setShowScrollToBottom] = useState(false);
    const streaming = messages.some((message) => message.streamId);
    const providers = useAgentStore((state) => state.providers);
    const runtimeName = runtime === "native" ? t("agent.runtimeSelect.native") : runtime === "claude" ? t("agent.runtimeSelect.claude") : runtime === "codex" ? "Codex" : providerLabel(providers, runtime);
    // 内置 / Claude 模式不依赖 Codex 会话初始化：bootstrap 状态只在 Codex 模式下展示，不能压住其他模式的空状态页。
    const showBootstrap = runtime === "codex" && Boolean(bootstrapStatus && !messages.some((message) => message.role === "user" || message.role === "assistant"));
    const idle = timeline.length === 0 && !pendingTool && !pendingApprovals.length && !pendingAsks.length && !sending && !waiting && !showBootstrap;
    const working = showBootstrap ? bootstrapStatus! : workingActivity(messages.at(-1), runtimeName);
    const updateScrollState = useCallback(() => {
        const list = listRef.current;
        if (!list) return;
        const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight <= SCROLL_BOTTOM_THRESHOLD;
        followMessagesRef.current = atBottom;
        setShowScrollToBottom(!atBottom);
    }, []);
    const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
        const list = listRef.current;
        if (!list) return;
        followMessagesRef.current = true;
        list.scrollTo({ top: list.scrollHeight, behavior });
        setShowScrollToBottom(false);
    }, []);
    useEffect(() => {
        const frame = requestAnimationFrame(() => (followMessagesRef.current ? scrollToBottom("auto") : updateScrollState()));
        return () => cancelAnimationFrame(frame);
    }, [messages, pendingApprovals, pendingAsks, pendingTool, scrollToBottom, updateScrollState, waiting]);
    useEffect(() => {
        const content = contentRef.current;
        if (!content) return;
        let frame = 0;
        const observer = new ResizeObserver(() => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => (followMessagesRef.current ? scrollToBottom("auto") : updateScrollState()));
        });
        observer.observe(content);
        return () => {
            observer.disconnect();
            cancelAnimationFrame(frame);
        };
    }, [scrollToBottom, updateScrollState]);
    return (
        <div className="relative min-h-0 flex-1">
            <div ref={listRef} className="thin-scrollbar h-full select-text overflow-y-auto" onScroll={updateScrollState}>
                <div ref={contentRef} className={idle ? "flex min-h-full flex-col justify-end px-4 pb-5 pt-6" : "space-y-4 px-4 pt-4"}>
                    {idle ? <AgentEmptyState theme={theme} connected={connected} onPick={onSuggestion} onWorkflow={onWorkflow} onOpenSkills={onOpenSkills} /> : null}
                    {timeline.map((entry) => entry.type === "commands"
                        ? <AgentCommandGroupRow key={entry.id} items={entry.items} theme={theme} />
                        : <AgentChatMessageRow key={entry.item.id} item={entry.item} theme={theme} turnActions={nativeTurnActions} planActions={planActions} turnIndex={entry.item.role === "user" ? userTurns.index.get(entry.item.id) : undefined} isLastUser={entry.item.id === userTurns.lastUserId} />)}
                    {pendingTool ? (
                        <AgentPendingToolCard
                            summary={summarizeCanvasAgentOps(pendingTool.input?.ops || []) || toolName(pendingTool.name)}
                            detail={toolCallDetail(pendingTool.name, pendingTool.input, "pending")}
                            theme={theme}
                            onReject={onRejectTool}
                            onApprove={onApproveTool}
                        />
                    ) : null}
                    {pendingApprovals.map((approval) => <AgentApprovalCard key={approval.requestId} approval={approval} theme={theme} onDecision={(decision) => onApprovalDecision(approval, decision)} />)}
                    {pendingAsks.map((ask) => <AgentAskCard key={ask.askId} ask={ask} theme={theme} submitting={askSubmittingId === ask.askId} onSubmit={(body) => onAskSubmit(ask, body)} onCancel={() => onAskCancel(ask)} />)}
                    {(sending || waiting || showBootstrap) && !streaming && !pendingTool && !pendingApprovals.length && !pendingAsks.length ? <AgentWorkingMessage text={working.text} detail={"detail" in working && typeof working.detail === "string" ? working.detail : undefined} status={showBootstrap ? bootstrapStatus?.status : undefined} mcpStatuses={showBootstrap ? Object.entries(mcpStartupStatuses).map(([name, item]) => ({ name, ...item })) : []} activityKey={working.key} theme={theme} /> : null}
                </div>
            </div>
            {showScrollToBottom ? (
                <AgentScrollToBottom theme={theme} title={t("agent.chat.latestMessages")} onClick={() => scrollToBottom()} />
            ) : null}
        </div>
    );
}

export function AgentTaskProgress({ theme, busy }: { theme: (typeof canvasThemes)[keyof typeof canvasThemes]; busy: boolean }) {
    const { t } = useTranslation();
    const plan = useAgentStore((state) => busy ? currentPlanMessage(state.messages) : latestPlanMessage(state.messages));
    if (!plan) return null;
    return (
        <div className="shrink-0 px-4 pt-2">
            <AgentToolCard key={plan.id} title={plan.title || t("agent.events.progress")} text={plan.text} detail={plan.detail} theme={theme} />
        </div>
    );
}

const AgentChatMessageRow = memo(function AgentChatMessageRow({ item, theme, turnActions, planActions, turnIndex, isLastUser }: { item: AgentChatItem; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; turnActions?: AgentNativeTurnActions; planActions?: AgentPlanCardActions; turnIndex?: number; isLastUser?: boolean }) {
    const endpoint = useAgentStore((state) => state.url);
    const token = useAgentStore((state) => state.token);
    return (
        <div className="group" style={item.streamId ? undefined : historyMessageStyle}>
            <AgentChatMessage item={agentMessageToChatMessage(item, endpoint, token)} theme={theme} planActions={planActions} />
            {turnActions && turnIndex !== undefined ? <AgentNativeTurnActionRow actions={turnActions} toTurn={turnIndex} isLastUser={Boolean(isLastUser)} theme={theme} /> : null}
            {item.role === "error" && item.resendClientMessageId && turnActions?.onResendError ? <AgentErrorResendRow actions={turnActions} item={item} theme={theme} /> : null}
        </div>
    );
});

// 失败说明条下方的「重新发送」：常显（不随 hover），扁平无底色小按钮，与回合操作行同款式。
function AgentErrorResendRow({ actions, item, theme }: { actions: AgentNativeTurnActions; item: AgentChatItem; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    const { t } = useTranslation();
    return (
        <div className="flex gap-0.5 pt-1">
            <Button type="text" size="small" className="!h-6 !px-1.5 !text-[11px]" style={{ color: theme.node.muted }} disabled={actions.disabled} icon={<RotateCcw className="size-3" />} onClick={() => actions.onResendError?.(item)}>
                {t("agent.turnActions.resend")}
            </Button>
        </div>
    );
}

// 用户消息下方的轮次操作行：扁平无底色小按钮，hover 该条消息时才显示，不撑大布局。
function AgentNativeTurnActionRow({ actions, toTurn, isLastUser, theme }: { actions: AgentNativeTurnActions; toTurn: number; isLastUser: boolean; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    const { t } = useTranslation();
    const buttonProps = { type: "text", size: "small", className: "!h-6 !px-1.5 !text-[11px]", style: { color: theme.node.muted }, disabled: actions.disabled } as const;
    return (
        <div className="flex justify-end gap-0.5 pt-0.5 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover:opacity-100">
            {isLastUser ? (
                <Button {...buttonProps} icon={<RotateCcw className="size-3" />} onClick={() => actions.onRegenerate(toTurn)}>
                    {t("agent.turnActions.regenerate")}
                </Button>
            ) : null}
            <Button {...buttonProps} icon={<Pencil className="size-3" />} onClick={() => actions.onEdit(toTurn)}>
                {t("agent.turnActions.edit")}
            </Button>
            <Button {...buttonProps} icon={<Trash2 className="size-3" />} onClick={() => actions.onDelete(toTurn)}>
                {t("agent.turnActions.delete")}
            </Button>
            <Button {...buttonProps} icon={<GitFork className="size-3" />} onClick={() => actions.onFork(toTurn)}>
                {t("agent.turnActions.fork")}
            </Button>
        </div>
    );
}

const AgentCommandGroupRow = memo(function AgentCommandGroupRow({ items, theme }: { items: AgentChatItem[]; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    return (
        <div style={items.some((item) => item.streamId) ? undefined : historyMessageStyle}>
            <AgentCommandGroup items={items} theme={theme} />
        </div>
    );
});

type AgentTimelineEntry = { type: "message"; item: AgentChatItem } | { type: "commands"; id: string; items: AgentChatItem[] };

function groupTimelineMessages(messages: AgentChatItem[]) {
    const timeline: AgentTimelineEntry[] = [];
    let commands: AgentChatItem[] = [];
    let commandScope = "";
    const flushCommands = () => {
        if (!commands.length) return;
        timeline.push({ type: "commands", id: `commands:${commands[0].id}`, items: commands });
        commands = [];
        commandScope = "";
    };
    messages.forEach((item) => {
        if (isPlanMessage(item)) return;
        if (isCommandMessage(item)) {
            const scope = item.threadId && item.turnId ? `${item.threadId}\0${item.turnId}` : item.id;
            if (commands.length && scope !== commandScope) flushCommands();
            commands.push(item);
            commandScope = scope;
            return;
        }
        flushCommands();
        timeline.push({ type: "message", item });
    });
    flushCommands();
    return timeline;
}

function isCommandMessage(item: AgentChatItem) {
    return item.role === "tool" && item.detail && typeof item.detail === "object" && (item.detail as { kind?: unknown }).kind === "command";
}

export function AgentUsageBar({ usage, theme }: { usage: AgentTokenUsage; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    const { t } = useTranslation();
    return (
        <div className="flex items-center justify-center gap-4 px-4 pt-1 text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
            <span className="opacity-70">{t("agent.chat.latestCall")}</span>
            <UsageNumber label={t("agent.chat.input")} value={usage.input} color={theme.node.text} />
            <UsageNumber label={t("agent.chat.cached")} value={usage.cached} color={theme.node.text} />
            <UsageNumber label={t("agent.chat.output")} value={usage.output} color={theme.node.text} />
        </div>
    );
}

function UsageNumber({ label, value, color }: { label: string; value: number; color: string }) {
    const spring = useSpring(value, { stiffness: 110, damping: 24, mass: 0.7 });
    const text = useTransform(spring, (current) => Math.round(current).toLocaleString());
    useEffect(() => spring.set(value), [spring, value]);
    return (
        <span className="inline-flex items-baseline gap-1" aria-label={`${label} ${value.toLocaleString()}`}>
            <span>{label}</span>
            <motion.span aria-hidden className="font-medium" style={{ color }}>
                {text}
            </motion.span>
        </span>
    );
}
