import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { App, Button, Tooltip } from "antd";
import dayjs from "dayjs";
import { Bot, Brain, ChevronUp, Clapperboard, Cpu, History, MessageSquare, PanelRightClose, Pin, PinOff, Play, PlugZap, Plus, ShoppingBag, Sparkles, Terminal, TriangleAlert, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import i18n from "@/i18n";
import { readAgentUrlBootstrap } from "@/lib/agent/agent-url-bootstrap";
import { canvasThemes } from "@/lib/canvas-theme";
import { compressAttachmentImageDataUrl } from "@/lib/canvas/attachment-image";
import { upscaleDataUrl } from "@/lib/canvas/canvas-image-data";
import { imageMetadata } from "@/lib/canvas/canvas-node-factory";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { resolveCanvasReferenceImages, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { captureCanvasView, selectionScreenRect } from "@/lib/canvas/canvas-screenshot";
import { randomId } from "@/lib/utils";
import { uploadImage } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { useAgentSkillStore } from "@/stores/use-agent-skill-store";
import { useShallow } from "zustand/react/shallow";
import { useAgentStore, type AgentAttachment, type AgentBootstrapStatus, type AgentCanvasContext, type AgentCanvasReference, type AgentChatItem, type AgentConversationState, type AgentCreationMode, type AgentModel, type AgentPendingApproval, type AgentProviderDiagnostics, type AgentPendingAsk, type AgentPendingToolCall, type AgentPermissionMode, type AgentQueuedMessage, type AgentReasoningEffort, type AgentThreadSummary } from "@/stores/use-agent-store";
import { decodeChannelModel, encodeChannelModel, resolveAgentModelValue, resolveModelRequestConfig, useConfigStore } from "@/stores/use-config-store";
import { agentModelErrorGuidance, isGeminiUpstreamAuthBlockedModel, resolveVisionSupport, toolSupportSync, visionSupportSync, type VisionSupport } from "@/lib/model-capabilities";
import { ModelSyncFooter } from "@/components/model-sync-footer";
import { type CanvasAgentOp, type CanvasAgentOpReceipt, type CanvasAgentSnapshot } from "@/lib/canvas/canvas-agent-ops";
import { executeDocsOps, getDocumentTreeForAgent, notifyDocsChanged, readDocumentForAgent, validateDocsDeleteInput, validateDocsWriteInput, type DocsOpEntry } from "@/lib/canvas/document-agent";
import { executeSubjectSaveOps, listSubjectSummaries, notifySubjectsChanged, validateSubjectSaveInput } from "@/lib/canvas/subject-library-agent";
import { listCustomActionsForAgent, runCustomActionForAgent } from "@/lib/canvas/custom-actions-agent";
import { executeDirectorCapture, hasDirectorCaptureHandler } from "@/lib/canvas/director3d/capture-registry";
import { isSiteTool, runSiteTool } from "@/lib/agent/agent-site-tools";
import { acknowledgeCodexHistory, activateAgentClient, AgentApiError, deleteNativeConversation, discoverAgentConfig, fetchAgentJson, fetchNativeConversation, fetchNativeConversations, forkNativeConversation, interruptClaudeTurn, interruptCodexTurn, interruptNativeTurn, interruptProviderTurn, postAskAnswer, postClaudeTurn, postCodexApproval, postNativeTurn, postProviderTurn, postState, postToolResult, rewindNativeConversation, type AgentClaudeAttachment, type AgentNativeAttachment, type AgentNativeConversationSummary } from "@/services/api/canvas-agent";
import { AgentChatTimeline, AgentTaskProgress, AgentUsageBar } from "./agent-chat";
import { AgentChatComposer } from "./agent-chat-composer";
import { AGENT_CREATION_MODES, withCreationModePrefix } from "./agent-creation-modes";
import { AgentConnectView } from "./agent-connect-view";
import {
    activityDeltaFallback,
    activityDetail,
    activityKind,
    activityPlaceholder,
    agentAttachmentToChatAttachment,
    appendAgentErrorMessage,
    agentErrorCodeLabel,
    agentErrorView,
    agentEventErrorCode,
    attachmentPayloadBytes,
    compactText,
    eventUsage,
    formatAgentActivity,
    formatAgentEvent,
    formatAgentEventLog,
    formatAgentPlan,
    formatBytes,
    bindPendingTurnMessages,
    isCanvasWriteTool,
    isConnectionErrorMessage,
    isCurrentThreadEvent,
    isReasoningSummary,
    mergeAgentMessages,
    mergeStreamText,
    normalizeHistoryMessages,
    normalizeText,
    objectField,
    parseEventData,
    promptWithAttachments,
    promptWithCanvasReferences,
    reasoningActivityText,
    registerLiveAgentTurn,
    scopeChatItem,
    stringText,
    toolName,
    turnPlanStatus,
    upsertAgentMessage,
    type AgentEventItem,
    type AgentEventPayload,
    fromBotEventEnvelope,
    type BotEventEnvelope,
} from "./agent-event-formatters";
import { emptyAgentMessageQueue, enqueueQueuedMessage, markQueuedMessageFailed, planQueueDrain, removeQueuedMessage, takeQueuedMessage, type AgentQueueContext } from "./agent-message-queue";
import { askQuestions } from "./agent-ask";
import type { AgentPlanCardActions } from "./plan-card";
import { isNewerPlan, normalizePlanDetail, planDetailEnvelope, type AgentPlanView } from "./plan-detail";
import { peekPendingAgentMessage, setPendingAgentMessage, takePendingAgentMessage } from "@/lib/canvas/pending-agent-message";
import { findProvider, isGenericRuntime, isThreadlessAgent, providerLabel, readProviderConversationId, readProviderModel, writeProviderConversationId, writeProviderModel } from "./agent-runtimes";
import { AgentHistoryView, AgentNativeHistoryView } from "./agent-history-view";
import { AgentLogView } from "./agent-log-view";
import { AgentProjectMemoryView } from "./agent-project-memory-view";
import { AgentPanelTabs } from "./agent-panel-tabs";
import { AgentSkillsView } from "./agent-skills-view";

const MAX_ATTACHMENTS = 6;
const MAX_ATTACHMENT_PAYLOAD_BYTES = 28 * 1024 * 1024;
const MESSAGE_PREVIEW_LONG_EDGE = 192;
const MESSAGE_PREVIEW_MAX_LENGTH = 500_000;
const DEFAULT_AGENT_URL = "http://127.0.0.1:17371";
const AGENT_PROTOCOL_VERSION = 7;
const HISTORY_RETRY_DELAYS_MS = [0, 150, 350, 700, 1200];
const AGENT_REASONING_EFFORTS = new Set<AgentReasoningEffort>(["minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
const rt = (key: string, options?: Record<string, unknown>) => i18n.t(`agent.runtime.${key}`, options);

// 一句话工作流入口：点击后切到内置运行时与对应创作模式，预填开场白（不自动发送），
// 并通过 workflowSkillNameRef 指定下一轮内置发送使用的技能（覆盖技能面板的当前选择，仅一轮生效）。
const AGENT_WORKFLOWS: Array<{ id: string; labelKey: string; promptKey: string; skillName: string; mode: AgentCreationMode }> = [
    { id: "ecommerce", labelKey: "agent.workflows.ecommerce", promptKey: "agent.workflows.ecommercePrompt", skillName: "ecommerce-visual-copywriting", mode: "free" },
    { id: "storyboard", labelKey: "agent.workflows.storyboard", promptKey: "agent.workflows.storyboardPrompt", skillName: "storyboard-production", mode: "direct" },
];

type AgentWorkspace = { workspacePath: string; activeThreadId?: string };
type AgentDiagnosticsContinuity = { history?: { degraded?: boolean; restoredFromBackup?: boolean }; providers?: AgentProviderDiagnostics[] };
type AgentThreadsResponse = { ok?: boolean; workspace?: AgentWorkspace; conversation?: AgentConversationState; data?: AgentThreadSummary[] };
type AgentThreadResponse = { ok?: boolean; workspace?: AgentWorkspace; conversation?: AgentConversationState; thread?: AgentThreadSummary; messages?: AgentChatItem[]; settledTurnIds?: string[]; historyReady?: boolean };
type AgentWorkspaceResponse = { ok?: boolean; workspace?: AgentWorkspace; conversation?: AgentConversationState };
type AgentTurnResponse = { ok?: boolean; threadId?: string };
type AgentModelsResponse = { ok?: boolean; data?: AgentModel[] };
type AgentCodexState = { busy?: boolean; threadId?: string; turnId?: string };
type AgentHelloEvent = { ok?: boolean; protocolVersion?: number; clientId?: string; workspace?: { activeThreadId?: string }; conversation?: AgentConversationState; codex?: AgentCodexState; pendingApprovals?: AgentPendingApproval[]; pendingAsks?: AgentPendingAsk[] };
type AgentAskEvent = { askId?: string; conversationId?: string; spec?: AgentPendingAsk["spec"] };
type AgentAskResolvedEvent = { askId?: string; status?: string };
type AgentWorkspaceEvent = { activeThreadId?: string; threadId?: string; sourceClientId?: string; emptyThread?: boolean; draftThread?: boolean; conversation?: AgentConversationState };
type AgentChatEvent = { threadId?: string; turnId?: string; sourceClientId?: string; replayed?: boolean; message?: AgentChatItem };
type AgentBootstrapEvent = { type?: "codex.preparing" | "codex.prepare_failed" | "mcp.startup" | "mcp.complete"; phase?: "preheat" | "runtime"; threadId?: string; name?: string; status?: "starting" | "ready" | "failed" | "cancelled"; error?: string | null; failureReason?: string | null };
type AgentClientGlobal = typeof globalThis & { __infiniteCanvasAgentClientIdPromise?: Promise<string> };

/**
 * Agent 模型下拉的能力门标注（选前可见）：看图（支持/明确不支持/未确认）、
 * 工具调用（注册表明确结论才标支持/不支持，无信号标未确认不冒充）、
 * Gemini 上游鉴权 403 避让。选了不支持工具/看图的模型，回合 400 时另有
 * agentModelErrorGuidance 换模型引导。
 */
function agentModelCapabilitySuffix(name: string, channelVision?: boolean): string {
    const vision = visionSupportSync(name, channelVision);
    const tools = toolSupportSync(name);
    const parts = [
        vision.vision ? i18n.t("agent.nativeModel.visionSuffix") : vision.source === "channel" || vision.source === "registry" ? i18n.t("agent.nativeModel.noVisionSuffix", { defaultValue: " · 不能看图" }) : i18n.t("agent.nativeModel.visionUnknownSuffix", { defaultValue: " · 看图未确认" }),
        tools.source === "registry" ? (tools.tools ? i18n.t("agent.nativeModel.toolsSuffix", { defaultValue: " · 支持工具" }) : i18n.t("agent.nativeModel.noToolsSuffix", { defaultValue: " · 不支持工具" })) : i18n.t("agent.nativeModel.toolsUnknownSuffix", { defaultValue: " · 工具未确认" }),
        ...(isGeminiUpstreamAuthBlockedModel(name) ? [i18n.t("agent.nativeModel.geminiAuthBlockedSuffix", { defaultValue: " · 上游鉴权403·避让" })] : []),
    ];
    return parts.join("");
}

function authoritativeHistoryTurnKeys(threadId: string, settledTurnIds: string[]) {
    return new Set(settledTurnIds.map((turnId) => `${threadId}\0${turnId}`));
}

function agentErrorState(error: unknown) {
    return error instanceof AgentApiError ? (error.response as { state?: AgentConversationState }).state : undefined;
}

function conversationBootstrapView(conversation: AgentConversationState) {
    const mcpStartupStatuses: Record<string, AgentBootstrapStatus> = Object.fromEntries(Object.entries(conversation.mcpStatuses).map(([name, item]) => {
        const view: AgentBootstrapStatus = item.status === "starting"
            ? { key: `mcp:${name}:starting`, text: rt("mcpStarting", { name }), detail: rt("mcpConnecting"), status: "running" }
            : item.status === "ready"
                ? { key: `mcp:${name}:ready`, text: rt("mcpReadyNamed", { name }), detail: rt("toolsReady"), status: "ready" }
                : { key: `mcp:${name}:${item.status}`, text: rt(item.status === "failed" ? "mcpFailedNamed" : "mcpCanceledNamed", { name }), detail: item.error || rt("toolInitFailed"), status: "error" };
        return [name, view];
    }));
    const services = Object.values(mcpStartupStatuses);
    const pending = services.filter((item) => item.status === "running").length;
    const bootstrapStatus: AgentBootstrapStatus | null = conversation.status === "idle" || conversation.status === "preparing"
        ? services.length
            ? { key: "mcp:starting", text: rt("mcpServicesStarting"), detail: pending ? rt("toolServicesPending", { count: pending }) : rt("checkingToolServices"), status: "running" }
            : { key: "codex:preparing", text: rt("conversationInitializing"), detail: rt("conversationCreating"), status: "running" }
        : conversation.status === "warning"
            ? { key: "mcp:warning", text: rt("someMcpFailed"), detail: rt("remainingToolsReady"), status: "error" }
            : conversation.status === "failed"
                ? { key: "codex:prepare_failed", text: rt("conversationInitFailed"), detail: conversation.error || rt("conversationCreateFailed"), status: "error" }
                : conversation.status === "ready"
                    ? { key: "mcp:ready", text: rt("mcpServicesReady", { count: services.length }), detail: rt("toolsReady"), status: "ready" }
                    : null;
    return { bootstrapStatus, mcpStartupStatuses };
}

export function LocalAgentPanel({ embedded, headless, autoConnect }: { embedded?: boolean; headless?: boolean; autoConnect?: boolean }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { message, modal } = App.useApp();
    const { hash } = useLocation();
    const [searchParams] = useSearchParams();
    const navigate = useNavigate();
    // Field-level selectors with useShallow rerender only when these fields change.
    // canvasContext is intentionally excluded because project updates it every frame during dragging and resizing.
    // The panel uses it only for ref synchronization and debounced postState calls, never during rendering.
    // Subscribing here would rerender the panel every frame and amplify the #185 crash, so it is observed imperatively below.
    const { width, url, token, connected, enabled, prompt, attachments, canvasReferences, sending, waiting, tokenUsage, eventLogs, threads, activeThreadId, workspacePath, loadingThreads, activeTab, runtime, providers, creationMode, confirmTools, permissionMode, models, model, reasoningEffort, activity, conversation, connectError, pendingTool, pendingApprovals, pendingAsks, messageQueue } = useAgentStore(
        useShallow((state) => ({
            width: state.width,
            url: state.url,
            token: state.token,
            connected: state.connected,
            enabled: state.enabled,
            prompt: state.prompt,
            attachments: state.attachments,
            canvasReferences: state.canvasReferences,
            sending: state.sending,
            waiting: state.waiting,
            tokenUsage: state.tokenUsage,
            eventLogs: state.eventLogs,
            threads: state.threads,
            activeThreadId: state.activeThreadId,
            workspacePath: state.workspacePath,
            loadingThreads: state.loadingThreads,
            activeTab: state.activeTab,
            runtime: state.runtime,
            providers: state.providers,
            creationMode: state.creationMode,
            confirmTools: state.confirmTools,
            permissionMode: state.permissionMode,
            models: state.models,
            model: state.model,
            reasoningEffort: state.reasoningEffort,
            activity: state.activity,
            conversation: state.conversation,
            connectError: state.connectError,
            pendingTool: state.pendingTool,
            pendingApprovals: state.pendingApprovals,
            pendingAsks: state.pendingAsks,
            messageQueue: state.messageQueue,
        })),
    );
    const setAgentState = useAgentStore((state) => state.setAgentState);
    const conversationReady = conversation.status === "ready" || conversation.status === "warning";
    const conversationBusy = conversation.status === "preparing" || conversation.status === "running";
    const closePanel = useAgentStore((state) => state.closePanel);
    const panelPinned = useAgentStore((state) => state.panelPinned);
    const togglePanelPinned = useAgentStore((state) => state.togglePanelPinned);
    const pushMessage = useAgentStore((state) => state.addMessage);
    const pushEventLog = useAgentStore((state) => state.addEventLog);
    const clearEventLogs = useAgentStore((state) => state.clearEventLogs);
    const loadSkills = useAgentSkillStore((state) => state.loadSkills);
    const clearSkillSelection = useAgentSkillStore((state) => state.clearSelection);
    const skillCount = useAgentSkillStore((state) => state.skills.length);
    const messageCount = useAgentStore((state) => state.messages.length);
    const canvasContextRef = useRef<AgentCanvasContext | null>(useAgentStore.getState().canvasContext);
    const confirmToolsRef = useRef(confirmTools);
    const pendingToolRef = useRef<AgentPendingToolCall | null>(null);
    const autoConnectRef = useRef(false);
    const connectedRef = useRef(false);
    const errorLoggedRef = useRef(false);
    const attachmentUrlsRef = useRef(new Set<string>());
    const clientIdRef = useRef("");
    // 内置通道的会话标识：面板内生成，同一对话内保持不变，新对话/清空会话时换新值（与 Codex 的 threadId 相互独立）。
    // 初始值取持久化指针（上次会话），连接成功后由对账逻辑校验并接回，刷新/重开面板不再丢会话。
    const nativeConversationIdRef = useRef(useAgentStore.getState().nativeConversationId || "");
    // 会话指针的唯一写入点：ref（回合发送/操作即时读取）、localStorage 与 store 持久镜像三处同步，
    // 任何地方都不许再直接给 nativeConversationIdRef.current 赋值。
    const setNativeConversationId = useCallback((conversationId: string) => {
        nativeConversationIdRef.current = conversationId;
        try {
            if (conversationId) localStorage.setItem("canvas-agent-native-conversation-id", conversationId);
            else localStorage.removeItem("canvas-agent-native-conversation-id");
        } catch {
            // 持久化失败时 ref 与 store 仍保持一致，只是刷新后接不回这条会话。
        }
        setAgentState({ nativeConversationId: conversationId });
    }, [setAgentState]);
    // Claude 通道的会话标识：与内置同款的唯一写入点（ref / localStorage / store 镜像三处同步）。
    // Claude 服务端按这个 id 自动续接会话，面板不做对账恢复——指针在就能续，新对话时清空换新 id。
    const claudeConversationIdRef = useRef(useAgentStore.getState().claudeConversationId || "");
    const setClaudeConversationId = useCallback((conversationId: string) => {
        claudeConversationIdRef.current = conversationId;
        try {
            if (conversationId) localStorage.setItem("canvas-agent-claude-conversation-id", conversationId);
            else localStorage.removeItem("canvas-agent-claude-conversation-id");
        } catch {
            // 持久化失败时 ref 与 store 仍保持一致，只是刷新后接不回这条会话。
        }
        setAgentState({ claudeConversationId: conversationId });
    }, [setAgentState]);
    // 通用 provider 的会话指针：每个 provider 一份（Map 内存缓存 + localStorage 持久），语义对齐 Claude 指针——
    // 服务端按 conversationId 自动续接，指针在即可续；新对话时清空换新，手动断开保留。不进 store 镜像（无其他消费方）。
    const providerConversationIdsRef = useRef(new Map<string, string>());
    const getProviderConversationId = useCallback((providerId: string) => {
        const cached = providerConversationIdsRef.current.get(providerId);
        if (cached !== undefined) return cached;
        const stored = readProviderConversationId(providerId);
        providerConversationIdsRef.current.set(providerId, stored);
        return stored;
    }, []);
    const setProviderConversationId = useCallback((providerId: string, conversationId: string) => {
        providerConversationIdsRef.current.set(providerId, conversationId);
        writeProviderConversationId(providerId, conversationId);
    }, []);
    // 通用 provider 的模型选择（F3）：每个 provider 一份（state 镜像 + localStorage 持久），空 = 不指定、用该 provider 的默认模型；
    // 选项来自 diagnostics 的 models 清单（来源见 modelsSource），与 Claude 选择器同交互口径。
    const [providerModelSelections, setProviderModelSelections] = useState<Record<string, string>>({});
    const getProviderModel = useCallback((providerId: string) => providerModelSelections[providerId] ?? readProviderModel(providerId), [providerModelSelections]);
    const setProviderModel = useCallback((providerId: string, model: string) => {
        writeProviderModel(providerId, model);
        setProviderModelSelections((previous) => ({ ...previous, [providerId]: model }));
    }, []);
    // 按运行时取当前会话 id（队列上下文核对与入队快照共用）：bespoke 两家读各自指针，通用 provider 读 per-provider 指针。
    const conversationIdForRuntime = useCallback((targetRuntime: string) => {
        if (targetRuntime === "claude") return claudeConversationIdRef.current;
        if (targetRuntime === "native") return nativeConversationIdRef.current;
        return getProviderConversationId(targetRuntime);
    }, [getProviderConversationId]);
    // 一句话工作流指定的技能名：优先于技能面板的当前选择，只对下一轮内置发送生效，发送时消费。
    const workflowSkillNameRef = useRef("");
    // 忙时队列的接续入口：SSE 监听（bot_event 的 done 分发）在组件前部注册、接续逻辑定义在后部，靠这个 ref 转发到最新一次渲染的函数。
    const drainQueueRef = useRef<() => void>(() => {});
    // 接续正在执行（已出队、发送函数还没返回）时防重入，避免 done 分发与「继续」点击叠出双发。
    const queueDrainingRef = useRef(false);
    const [clientReady, setClientReady] = useState(false);
    // 正在提交应答的 ask_user 提问 id（提交期间卡片禁用，防重复提交）。
    const [askSubmittingId, setAskSubmittingId] = useState("");
    // 内置 Agent 的历史会话列表（历史页签在内置模式下展示，数据来自 Agent 端落盘的原生会话）。
    const [nativeConversations, setNativeConversations] = useState<AgentNativeConversationSummary[]>([]);
    // 批 A：服务端会话历史的降级/备份恢复提示（每次连接至多出现一次，可手动关闭）。
    const [historyNotice, setHistoryNotice] = useState<"degraded" | "restored" | null>(null);
    const nativeConversationId = useAgentStore((state) => state.nativeConversationId);
    const [loadingNativeConversations, setLoadingNativeConversations] = useState(false);
    // 内置 Agent 的本会话模型选择（编码后的渠道模型值；空 = 用配置里的默认文本模型），恢复会话时按会话记录的模型回填。
    const [nativeModelValue, setNativeModelValue] = useState("");
    // Claude 的本会话模型选择（sonnet / opus / haiku；空 = 不指定，用 CLI 默认），新对话时随会话一起重置。
    const [claudeModel, setClaudeModel] = useState("");
    const [nativeVision, setNativeVision] = useState<VisionSupport | null>(null);
    const aiConfig = useConfigStore((state) => state.config);
    // 内置模式的文本模型选项（全部渠道的 text 模型）与当前生效值；视觉支持状态随选择异步解析（标注 > 注册表 > 启发式）。
    const nativeTextModelOptions = useMemo(
        () =>
            aiConfig.channels.flatMap((channel) =>
                channel.models
                    .filter((entry) => entry.capability === "text")
                    .map((entry) => ({ value: encodeChannelModel(channel.id, entry.name), name: entry.name, channelName: channel.name, vision: entry.vision, missing: Boolean(entry.missing) })),
            ),
        [aiConfig],
    );
    const effectiveNativeModelValue = resolveAgentModelValue(aiConfig, nativeModelValue);
    const effectiveNativeModelName = decodeChannelModel(effectiveNativeModelValue)?.model || effectiveNativeModelValue || t("settingsPanels.model.select");
    // 通用 provider 的模型选择器取值（F3）：选项 = diagnostics 清单；已存选择不在清单内时仍显示该值一项（清单未就绪时不假装只有默认）。
    const genericProviderModels = isGenericRuntime(runtime) ? findProvider(providers, runtime)?.models || [] : [];
    const genericModelSelectValue = (isGenericRuntime(runtime) ? getProviderModel(runtime) : "") || "default";
    const effectiveNativeChannelVision = nativeTextModelOptions.find((option) => option.value === effectiveNativeModelValue)?.vision;
    useEffect(() => {
        if (runtime !== "native" || !effectiveNativeModelName) {
            setNativeVision(null);
            return;
        }
        let cancelled = false;
        void resolveVisionSupport(effectiveNativeModelName, effectiveNativeChannelVision).then((support) => {
            if (!cancelled) setNativeVision(support);
        });
        return () => {
            cancelled = true;
        };
    }, [runtime, effectiveNativeModelName, effectiveNativeChannelVision]);
    const firstVisionModelOption = nativeTextModelOptions.find((option) => visionSupportSync(option.name, option.vision).vision);
    // 画布侧「可撤销本回合 Agent 操作」状态（布尔订阅，变化才重渲染，不随画布帧更新）。
    const agentCanUndo = useAgentStore((state) => state.canvasContext?.canUndo ?? false);
    const loadThreadsSequenceRef = useRef(0);
    const threadMessagesRef = useRef(new Map<string, AgentChatItem[]>());
    const authoritativeHistoryTurnsRef = useRef(new Set<string>());
    const liveTurnKeysRef = useRef(new Set<string>());
    const threadOperationRef = useRef(0);
    const threadOperationSequenceRef = useRef(0);
    const endpoint = useMemo(() => url.trim().replace(/\/$/, ""), [url]);
    const urlAgentAutoConnect = searchParams.has("agentUrl") && searchParams.has("agentToken");
    useEffect(() => {
        let disposed = false;
        void acquireAgentClientId().then((clientId) => {
            if (!disposed) {
                clientIdRef.current = clientId;
                setClientReady(true);
            }
        });
        return () => { disposed = true; };
    }, []);
    const loadThreadSnapshot = useCallback(async (threadId: string, sequence: number, response?: AgentThreadResponse, expectedTurnId = "") => {
        let thread = response;
        let lastError: unknown;
        for (const delayMs of HISTORY_RETRY_DELAYS_MS) {
            if (delayMs) await delay(delayMs);
            if (sequence !== loadThreadsSequenceRef.current || useAgentStore.getState().activeThreadId !== threadId) return false;
            try {
                thread ||= await fetchAgentJson<AgentThreadResponse>(endpoint, token, `/agent/codex/threads/${encodeURIComponent(threadId)}`);
                lastError = undefined;
            } catch (error) {
                lastError = error;
                thread = undefined;
                continue;
            }
            const history = normalizeHistoryMessages(thread.messages || []);
            const latest = useAgentStore.getState();
            if (sequence !== loadThreadsSequenceRef.current || latest.activeThreadId !== threadId) return false;
            const historyTurns = authoritativeHistoryTurnKeys(threadId, thread.settledTurnIds || []);
            const hasExpectedTurn = !expectedTurnId || historyTurns.has(`${threadId}\0${expectedTurnId}`);
            historyTurns.forEach((key) => liveTurnKeysRef.current.delete(key));
            if (latest.activeTurnId) liveTurnKeysRef.current.add(`${threadId}\0${latest.activeTurnId}`);
            authoritativeHistoryTurnsRef.current = historyTurns;
            const messages = mergeAgentMessages(history, latest.messages, threadId, liveTurnKeysRef.current);
            threadMessagesRef.current.set(threadId, messages);
            setAgentState({ messages, connectError: "" });
            const coveredTurnIds = [...historyTurns].map((key) => key.slice(threadId.length + 1));
            if (coveredTurnIds.length) void acknowledgeCodexHistory(endpoint, token, threadId, coveredTurnIds).catch(() => undefined);
            if (hasExpectedTurn && (thread.historyReady !== false || Boolean(expectedTurnId))) return true;
            thread = undefined;
        }
        if (lastError) throw lastError;
        return false;
    }, [endpoint, setAgentState, token]);
    const applyWorkspaceChange = useCallback((data: AgentWorkspaceEvent) => {
        const nextThreadId = data.activeThreadId ?? data.threadId ?? "";
        const current = useAgentStore.getState();
        const threadChanged = current.activeThreadId !== nextThreadId;
        const emptyThread = Boolean(data.emptyThread || data.draftThread);
        const pendingMessage = [...current.messages].reverse().find((item) => item.role === "user" && !item.turnId);
        const keepPendingMessage = Boolean(
            data.emptyThread
            && pendingMessage
            && (current.sending || current.waiting)
            && (!data.sourceClientId || data.sourceClientId === clientIdRef.current),
        );
        if (threadChanged && current.activeThreadId) {
            const messages = keepPendingMessage ? current.messages.filter((item) => item.id !== pendingMessage!.id) : current.messages;
            threadMessagesRef.current.set(current.activeThreadId, messages);
        }
        if (emptyThread && nextThreadId) threadMessagesRef.current.delete(nextThreadId);
        if (threadChanged || emptyThread) {
            loadThreadsSequenceRef.current += 1;
            authoritativeHistoryTurnsRef.current.clear();
            liveTurnKeysRef.current.clear();
        }
        const messages = keepPendingMessage
            ? [scopeChatItem(pendingMessage!, nextThreadId, "")]
            : emptyThread ? []
                : threadChanged ? threadMessagesRef.current.get(nextThreadId) || []
                    : current.messages;
        pendingToolRef.current = null;
        setAgentState({
            activeThreadId: nextThreadId,
            activeTurnId: threadChanged || emptyThread ? "" : current.activeTurnId,
            messages,
            tokenUsage: threadChanged || emptyThread ? null : current.tokenUsage,
            pendingTool: null,
            pendingApprovals: threadChanged || emptyThread ? [] : current.pendingApprovals,
        });
        return loadThreadsSequenceRef.current;
    }, [setAgentState]);
    const applyConversationState = useCallback((next: AgentConversationState, force = false) => {
        const current = useAgentStore.getState();
        if (!next?.revision || !force && next.revision <= current.conversation.revision) return false;
        const conversationChanged = next.conversationId !== current.conversation.conversationId;
        if (conversationChanged || next.threadId !== current.activeThreadId) {
            applyWorkspaceChange({
                activeThreadId: next.threadId,
                emptyThread: conversationChanged || !current.activeThreadId,
                draftThread: next.status === "preparing",
                sourceClientId: next.sourceClientId,
            });
        }
        setAgentState({ conversation: next, ...conversationBootstrapView(next) });
        return true;
    }, [applyWorkspaceChange, setAgentState]);
    const loadNativeConversations = useCallback(async () => {
        if (useAgentStore.getState().runtime !== "native") return;
        setLoadingNativeConversations(true);
        try {
            const data = await fetchNativeConversations(endpoint, token);
            setNativeConversations(data.conversations || []);
        } catch (error) {
            addEventLog(rt("historyReadFailed"), error instanceof Error ? error.message : String(error));
        } finally {
            setLoadingNativeConversations(false);
        }
    }, [endpoint, token]);
    const resumeNativeConversation = async (conversationId: string, conversationsOverride?: AgentNativeConversationSummary[]) => {
        try {
            const data = await fetchNativeConversation(endpoint, token, conversationId);
            setNativeConversationId(conversationId);
            // 恢复会话时把模型选择切回该会话记录的模型（渠道里能找到同名文本模型时才切）。
            const savedModel = (conversationsOverride || nativeConversations).find((item) => item.id === conversationId)?.model;
            if (savedModel) {
                const config = useConfigStore.getState().config;
                const match = config.channels.flatMap((channel) => channel.models.filter((entry) => entry.capability === "text").map((entry) => encodeChannelModel(channel.id, entry.name))).find((value) => decodeChannelModel(value)?.model === savedModel);
                if (match) setNativeModelValue(match);
            }
            const threadId = useAgentStore.getState().activeThreadId;
            const items: AgentChatItem[] = (data.display || []).map((entry, index) => ({
                id: `native-history:${conversationId}:${index}`,
                itemId: `native-history:${conversationId}:${index}`,
                threadId,
                turnId: "",
                role: entry.role,
                text: entry.role === "tool" ? t("agent.history.toolSummary", { names: entry.text }) : entry.text,
            }));
            setAgentState({ messages: items, activeTab: "chat" });
        } catch (error) {
            addEventLog(rt("historyReadFailed"), error instanceof Error ? error.message : String(error));
        }
    };
    const deleteNativeConversationById = async (conversationId: string) => {
        try {
            await deleteNativeConversation(endpoint, token, conversationId);
            if (nativeConversationIdRef.current === conversationId) clearAgentSession();
            await loadNativeConversations();
        } catch (error) {
            addEventLog(rt("historyReadFailed"), error instanceof Error ? error.message : String(error));
        }
    };
    // 批 A 连接对账：刚连上时把持久指针接回服务端仍在的会话（指针失效则接最近更新的一条）。
    // 只在面板尚无消息、没有回合进行中时执行——用户已经开始新对话就绝不抢切；任何失败静默降级，
    // 用户仍可去历史页签手动恢复。草稿（prompt/附件）不在接回路径的清理范围内，不受影响。
    const reconcileNativeConversationOnConnect = async () => {
        const state = useAgentStore.getState();
        if (state.runtime !== "native" || state.sending || state.waiting || state.messages.length) return;
        // 没有持久指针 = 首次使用或用户刚显式开了新对话，保持空白，不擅自接任何会话。
        const persistedId = nativeConversationIdRef.current;
        if (!persistedId) return;
        try {
            const data = await fetchNativeConversations(endpoint, token);
            const list = [...(data.conversations || [])].sort((a, b) => b.updatedAt - a.updatedAt);
            setNativeConversations(list);
            if (!list.length) return;
            const target = list.find((item) => item.id === persistedId) || list[0];
            await resumeNativeConversation(target.id, list);
        } catch {
            // 对账失败不弹错，保持现状。
        }
    };
    const loadThreads = useCallback(async (skipHistory = false, expectedTurnId = "") => {
        // 非 Codex 模式不走 Codex 线程体系：跳过历史拉取，避免本机 Codex 异常时刷错误日志。
        if (useAgentStore.getState().runtime !== "codex") return;
        if (!connectedRef.current && !useAgentStore.getState().connected) return;
        let sequence = ++loadThreadsSequenceRef.current;
        setAgentState({ loadingThreads: true });
        try {
            const data = await fetchAgentJson<AgentThreadsResponse>(endpoint, token, `/agent/codex/threads`);
            if (sequence !== loadThreadsSequenceRef.current) return;
            if (data.conversation) {
                applyConversationState(data.conversation);
                sequence = loadThreadsSequenceRef.current;
            }
            const current = useAgentStore.getState();
            const currentThreadId = current.activeThreadId || data.workspace?.activeThreadId || "";
            if (!data.conversation && currentThreadId !== current.activeThreadId) sequence = applyWorkspaceChange({ activeThreadId: currentThreadId });
            if (sequence !== loadThreadsSequenceRef.current || useAgentStore.getState().activeThreadId !== currentThreadId) return;
            setAgentState({ threads: data.data || [], workspacePath: data.workspace?.workspacePath || "" });
            if (currentThreadId && !skipHistory) {
                await loadThreadSnapshot(currentThreadId, sequence, undefined, expectedTurnId);
            } else {
                authoritativeHistoryTurnsRef.current.clear();
                liveTurnKeysRef.current.clear();
            }
        } catch (error) {
            addEventLog(rt("historyReadFailed"), error);
        } finally {
            if (sequence === loadThreadsSequenceRef.current && !threadOperationRef.current) setAgentState({ loadingThreads: false });
        }
    }, [applyConversationState, applyWorkspaceChange, endpoint, loadThreadSnapshot, setAgentState, token]);
    // Imperatively subscribe to canvasContext to keep the ref current and debounce snapshot reports without rerendering the panel.
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const unsubscribe = useAgentStore.subscribe((state) => {
            if (state.canvasContext === canvasContextRef.current) return;
            canvasContextRef.current = state.canvasContext;
            if (!useAgentStore.getState().connected) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => void postState(endpoint, token, clientIdRef.current, canvasContextRef.current?.snapshot || null), 300);
        });
        return () => {
            unsubscribe();
            if (timer) clearTimeout(timer);
        };
    }, [endpoint, token]);
    useEffect(() => {
        confirmToolsRef.current = confirmTools;
    }, [confirmTools]);
    useEffect(() => {
        pendingToolRef.current = pendingTool;
    }, [pendingTool]);
    useEffect(() => () => attachmentUrlsRef.current.forEach((url) => URL.revokeObjectURL(url)), []);

    useEffect(() => {
        if (!clientReady || !enabled || !token.trim()) return;
        localStorage.setItem("canvas-agent-url", endpoint);
        localStorage.setItem("canvas-agent-token", token);
        const clientId = clientIdRef.current;
        let disposed = false;
        let protocolRejected = false;
        let eventQueue = Promise.resolve();
        const isCurrentConnection = () => !disposed && clientIdRef.current === clientId;
        const enqueueEvent = (task: () => void | Promise<void>) => {
            eventQueue = eventQueue.then(async () => {
                if (isCurrentConnection()) await task();
            }).catch((error) => {
                if (isCurrentConnection()) addEventLog(rt("conversationSyncFailed"), error);
            });
        };
        const source = new EventSource(`${endpoint}/events?token=${encodeURIComponent(token)}&clientId=${encodeURIComponent(clientId)}`);
        source.addEventListener("hello", (event) => {
            if (!isCurrentConnection()) return;
            const hello = parseEventData<AgentHelloEvent>(event);
            if (hello?.protocolVersion !== AGENT_PROTOCOL_VERSION) {
                const text = rt("agentOutdated");
                protocolRejected = true;
                source.close();
                connectedRef.current = false;
                setAgentState({ enabled: false, connected: false, waiting: false, sending: false, activity: rt("restartRequired"), connectError: text, silentConnect: false, fragmentBootstrap: false, pendingTool: null, pendingApprovals: [], pendingAsks: [] });
                useAgentSkillStore.getState().reset();
                addEventLog(rt("versionMismatch"), text, hello);
                if (!headless) message.error(text);
                return;
            }
            const codex = hello?.codex;
            const busy = Boolean(codex?.busy);
            const nextThreadId = hello?.conversation?.threadId ?? hello?.workspace?.activeThreadId ?? useAgentStore.getState().activeThreadId;
            if (hello?.conversation) applyConversationState(hello.conversation, true);
            else applyWorkspaceChange({ activeThreadId: nextThreadId });
            const current = useAgentStore.getState();
            const nextTurnId = codex?.threadId === nextThreadId ? codex.turnId ?? "" : "";
            if (nextTurnId) liveTurnKeysRef.current.add(`${nextThreadId}\0${nextTurnId}`);
            const activeTurnId = busy ? nextTurnId : "";
            const pendingApprovals = busy ? (hello?.pendingApprovals || []).filter((item) => !item.threadId || item.threadId === nextThreadId) : [];
            // ask_user 提问不按 Codex 线程过滤：服务端 hello 带的是当前全部未答提问，重连据此恢复卡片（已收尾的服务端已不在册）。
            const pendingAsks = (hello?.pendingAsks || []).filter((item) => item.askId && item.spec);
            const messages = activeTurnId
                ? bindPendingTurnMessages(current.messages.filter((item) => !isConnectionErrorMessage(item)), nextThreadId, activeTurnId)
                : current.messages.filter((item) => !isConnectionErrorMessage(item));
            errorLoggedRef.current = false;
            connectedRef.current = true;
            setAgentState({
                connected: true,
                activity: pendingAsks.length ? rt("awaitingAnswer") : pendingApprovals.length ? rt("awaitingApproval") : busy ? rt("codexRunning") : rt("connected"),
                waiting: busy,
                sending: false,
                connectError: "",
                silentConnect: false,
                fragmentBootstrap: false,
                activeThreadId: nextThreadId,
                activeTurnId,
                messages,
                pendingApprovals,
                pendingAsks,
            });
            if (!headless) message.success(rt("localAgentConnected"));
            void postState(endpoint, token, clientId, canvasContextRef.current?.snapshot || null);
            if (document.visibilityState === "visible" && document.hasFocus()) void activateAgentClient(endpoint, token, clientId);
            if (useAgentStore.getState().runtime === "codex" && !busy && !nextThreadId && (!hello?.conversation || hello.conversation.status === "idle")) {
                void fetchAgentJson<AgentWorkspaceResponse>(endpoint, token, "/agent/codex/threads/reset", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId, permissionMode }) })
                    .then((result) => result.conversation && applyConversationState(result.conversation))
                    .catch((error) => {
                        const state = agentErrorState(error);
                        if (state) applyConversationState(state);
                        addEventLog(rt("conversationInitFailed"), error);
                    });
            }
        });
        source.addEventListener("codex_state", (event) => {
            const data = parseEventData<AgentCodexState>(event);
            if (!data) return;
            enqueueEvent(async () => {
                const busy = Boolean(data.busy);
                const current = useAgentStore.getState();
                const appliesToCurrentThread = !data.threadId || data.threadId === current.activeThreadId;
                if (!appliesToCurrentThread) return;
                const turnId = data.turnId || current.activeTurnId;
                if (turnId) liveTurnKeysRef.current.add(`${current.activeThreadId}\0${turnId}`);
                const activeTurnId = busy ? turnId : "";
                const messages = activeTurnId ? bindPendingTurnMessages(current.messages, current.activeThreadId, activeTurnId) : current.messages;
                setAgentState({
                    activity: busy ? rt("codexRunning") : current.activity === rt("processingFailed") ? rt("processingFailed") : rt("completed"),
                    waiting: busy,
                    sending: false,
                    activeTurnId,
                    messages,
                });
                if (!busy && current.waiting) void loadThreads(false, turnId);
            });
        });
        source.addEventListener("tool_call", (event) => {
            if (!isCurrentConnection()) return;
            const data = parseEventData<AgentPendingToolCall>(event);
            if (data) void handleToolCall(endpoint, token, data);
        });
        source.addEventListener("codex_approval", (event) => {
            if (!isCurrentConnection()) return;
            const data = parseEventData<AgentPendingApproval & { agent?: string }>(event);
            // 无线程通道（内置 / Claude / 通用 provider）的审批同样没有 threadId，按 Codex 线程规则过滤会让审批卡永远不出现、回合卡死到超时。
            if (!data || (!isThreadlessAgent(data.agent) && !isCurrentThreadEvent(data))) return;
            setAgentState({ pendingApprovals: [...useAgentStore.getState().pendingApprovals.filter((item) => item.requestId !== data.requestId), data], activity: rt("awaitingApproval") });
            addEventLog(rt("awaitingApproval"), data.reason || data.method, data);
        });
        source.addEventListener("codex_approval_resolved", (event) => {
            if (!isCurrentConnection()) return;
            const data = parseEventData<{ requestId?: string; decision?: "accept" | "acceptForSession" | "decline" | "cancel" }>(event);
            if (!data?.requestId) return;
            const current = useAgentStore.getState();
            const approval = current.pendingApprovals.find((item) => item.requestId === data.requestId);
            const pendingApprovals = current.pendingApprovals.filter((item) => item.requestId !== data.requestId);
            setAgentState({ pendingApprovals, activity: approvalActivity(pendingApprovals, current.waiting, current.activity) });
            const decision = data.decision || approval?.deciding;
            if (approval && decision) addEventLog(rt(decision === "accept" || decision === "acceptForSession" ? "approvalGranted" : "approvalCanceled"), approval.reason || approval.method, approval);
        });
        source.addEventListener("agent_ask", (event) => {
            if (!isCurrentConnection()) return;
            const data = parseEventData<AgentAskEvent>(event);
            if (!data?.askId || !data.spec) return;
            const ask: AgentPendingAsk = { askId: data.askId, conversationId: data.conversationId, spec: data.spec };
            setAgentState({ pendingAsks: [...useAgentStore.getState().pendingAsks.filter((item) => item.askId !== ask.askId), ask], activity: rt("awaitingAnswer") });
            addEventLog(rt("awaitingAnswer"), data.spec.prompt, data);
        });
        source.addEventListener("agent_ask_resolved", (event) => {
            if (!isCurrentConnection()) return;
            const data = parseEventData<AgentAskResolvedEvent>(event);
            if (!data?.askId) return;
            const current = useAgentStore.getState();
            const existed = current.pendingAsks.some((item) => item.askId === data.askId);
            const pendingAsks = current.pendingAsks.filter((item) => item.askId !== data.askId);
            // 本端提交/跳过时已先行收卡并留痕；这里只处理不是本端收尾的情形（超时、回合结束取消、别的客户端代答），避免重复留痕。
            if (!existed) return;
            setAgentState({ pendingAsks, activity: pendingAsks.length ? rt("awaitingAnswer") : approvalActivity(current.pendingApprovals, current.waiting, current.activity) });
            const text = data.status === "answered" ? rt("askAnswered") : data.status === "expired" ? rt("askExpired") : rt("askSkipped");
            addMessage({ role: "system", text });
            addEventLog(text, data.status, data);
        });
        // F2：回合事件只订阅统一协议 bot_event 一个通道；信封经 fromBotEventEnvelope 还原为既有三类分发
        // （event → handleAgentEvent；error → 回合级致命错误收尾；done → 回合进程收尾），分发后的处理与旧三通道逐行同口径。
        source.addEventListener("bot_event", (event) => {
            const envelope = parseEventData<BotEventEnvelope>(event);
            if (!envelope) return;
            // AG-1 批 2：plan.detail 不走 formatters 的还原表（PT-041 错误呈现路径不动），
            // 在此直接拦截为面板既有消费形状，交给 handleAgentEvent 的 plan.detail 分支渲染计划卡；
            // 未知事件类型仍由 fromBotEventEnvelope 的默认分支忽略（回归锁在 agent-event-formatters.test.ts）。
            const planDetail = planDetailEnvelope(envelope as unknown);
            if (planDetail) {
                if (!isCurrentConnection()) return;
                const data: AgentEventPayload = {
                    agent: planDetail.agent,
                    ...(planDetail.threadId ? { threadId: planDetail.threadId, thread_id: planDetail.threadId } : {}),
                    ...(planDetail.turnId ? { turnId: planDetail.turnId, turn_id: planDetail.turnId } : {}),
                    ...(planDetail.replayed ? { replayed: true } : {}),
                    type: "plan.detail",
                    plan: planDetail.plan,
                };
                enqueueEvent(() => {
                    if (!isThreadlessAgent(data.agent) && !isCurrentThreadEvent(data)) return;
                    if (!registerLiveAgentTurn(data, authoritativeHistoryTurnsRef.current, liveTurnKeysRef.current)) return;
                    return handleAgentEvent(data);
                });
                return;
            }
            const dispatch = fromBotEventEnvelope(envelope);
            if (dispatch.kind === "ignore") return;
            if (dispatch.kind === "done") {
                if (!isCurrentConnection()) return;
                // 与 /agent/claude/turn、/agent/provider-turn 同款契约：非 Codex 运行时以 done 作为回合结束信号。
                if (useAgentStore.getState().runtime === "codex") return;
                // 错误事件走异步事件队列、done 却是同步到达：失败回合（code 非 0）必须落失败态，
                // 否则这里的「完成」会盖掉 showAgentError 的失败状态，用户只看到回合无声结束。
                // 事件自带 agent 标识时只认本运行时的（内置与 Claude 并存时不互相收尾）。
                if (dispatch.agent && dispatch.agent !== useAgentStore.getState().runtime) return;
                const failed = dispatch.code !== 0;
                setAgentState({ sending: false, waiting: false, activity: rt(failed ? "processingFailed" : "completed") });
                void loadNativeConversations();
                // 忙时队列接续：回合成功结束 → 按 FIFO/优先条目自动发下一条；失败结束 → 暂停保留，等用户处理。
                if (failed) {
                    const queue = useAgentStore.getState().messageQueue;
                    if (queue.items.length && !queue.paused && !queue.priorityId) setAgentState({ messageQueue: { ...queue, paused: true } });
                } else {
                    drainQueueRef.current();
                }
                return;
            }
            if (dispatch.kind === "error") {
                // 非 Codex 通道没有 codex_state 兜底，错误事件到达即结束本轮等待。
                if (useAgentStore.getState().runtime !== "codex") {
                    // 回合以错误收尾：忙时队列暂停接续（不自动把下一条发进一个刚失败的回合），等用户点「继续发送」；
                    // 有「立即发送」的优先意图时不暂停——那是用户显式要求顶着失败也要发，交给随后的 done 接续。
                    const queue = useAgentStore.getState().messageQueue;
                    const pauseQueue = queue.items.length && !queue.paused && !queue.priorityId ? { messageQueue: { ...queue, paused: true } } : {};
                    setAgentState({ sending: false, waiting: false, ...pauseQueue });
                }
                const data = dispatch.payload;
                enqueueEvent(() => {
                    // 非 Codex 模式下回合错误就是本通道的错误（无 threadId），按线程过滤会把报错吞掉、只剩转圈结束。
                    if (useAgentStore.getState().runtime === "codex" && !isCurrentThreadEvent(data)) return;
                    if (!registerLiveAgentTurn(data, authoritativeHistoryTurnsRef.current, liveTurnKeysRef.current)) return;
                    showAgentError(data.message, data, !data.replayed);
                });
                return;
            }
            const data = dispatch.payload;
            enqueueEvent(() => {
                // 无线程通道（内置 / Claude / 通用 provider）的事件没有 threadId，不能按 Codex 线程规则过滤，否则回复永远显示不出来。
                if (!isThreadlessAgent(data.agent) && !isCurrentThreadEvent(data)) return;
                const shouldProcess = registerLiveAgentTurn(data, authoritativeHistoryTurnsRef.current, liveTurnKeysRef.current);
                if (data.type !== "usage.updated" && !shouldProcess) return;
                return handleAgentEvent(data);
            });
        });
        source.addEventListener("agent_bootstrap", (event) => {
            const data = parseEventData<AgentBootstrapEvent>(event);
            if (!data?.type) return;
            if (data.type === "codex.preparing") {
                addEventLog(rt("conversationInitializing"), rt("conversationCreating"), data);
                return;
            }
            if (data.type === "codex.prepare_failed") {
                addEventLog(rt("conversationInitFailed"), data.error, data);
                return;
            }
            if (data.type === "mcp.complete") {
                addEventLog(rt("mcpStatusComplete"), rt("mcpListRead"), data);
                return;
            }
            if (!data.name || !data.status) return;
            const label = data.name;
            const status = data.status === "starting"
                ? { text: rt("mcpStarting", { name: label }), detail: rt("mcpConnecting"), status: "running" as const }
                : data.status === "ready"
                    ? { text: rt("mcpReadyNamed", { name: label }), detail: rt("toolsReady"), status: "ready" as const }
                    : data.status === "failed"
                        ? { text: rt("mcpFailedNamed", { name: label }), detail: data.error || rt("toolInitFailed"), status: "error" as const }
                        : { text: rt("mcpCanceledNamed", { name: label }), detail: rt("toolInitCanceled"), status: "error" as const };
            addEventLog(status.text, status.detail, data);
        });
        source.addEventListener("conversation_changed", (event) => {
            const data = parseEventData<AgentConversationState>(event);
            if (data) enqueueEvent(() => { applyConversationState(data); });
        });
        source.addEventListener("workspace_changed", (event) => {
            const data = parseEventData<AgentWorkspaceEvent>(event);
            if (!data) return;
            enqueueEvent(() => {
                if (data.conversation) applyConversationState(data.conversation);
                else applyWorkspaceChange(data);
                if (!data.draftThread) void loadThreads(Boolean(data.emptyThread));
            });
        });
        source.addEventListener("chat_message", (event) => {
            const data = parseEventData<AgentChatEvent>(event);
            if (!data?.message) return;
            enqueueEvent(() => {
                if (!isCurrentThreadEvent(data)) return;
                if (!registerLiveAgentTurn(data, authoritativeHistoryTurnsRef.current, liveTurnKeysRef.current)) return;
                const current = useAgentStore.getState();
                const threadId = data.threadId || data.message!.threadId || current.activeThreadId;
                const turnId = data.turnId ?? data.message!.turnId ?? "";
                const clientMessageId = data.message!.clientMessageId || data.message!.itemId || data.message!.id;
                if (current.activeThreadId !== threadId) return;
                const next = scopeChatItem(data.message!, threadId, turnId);
                const currentMessages = data.message!.role === "user" && clientMessageId
                    ? current.messages.filter((item) => item.role !== "user" || item.clientMessageId !== clientMessageId || item.id === next.id)
                    : current.messages;
                const messages = upsertAgentMessage(currentMessages, next);
                setAgentState({ messages });
            });
        });
        source.addEventListener("agent_log", (event) => {
            if (!isCurrentConnection()) return;
            const text = parseEventData<{ text?: unknown }>(event)?.text;
            addEventLog(rt("log"), text, text);
        });
        source.addEventListener("skills_changed", (event) => {
            if (!isCurrentConnection()) return;
            const data = parseEventData<{ forceReload?: boolean }>(event);
            void loadSkills(endpoint, token, Boolean(data?.forceReload));
        });
        source.onerror = () => {
            if (disposed || protocolRejected) return;
            const wasConnected = connectedRef.current;
            const silent = useAgentStore.getState().silentConnect && !wasConnected;
            const text = rt(wasConnected ? "connectionLostDescription" : "connectionFailedDescription");
            if (!errorLoggedRef.current || wasConnected) {
                addEventLog(rt(wasConnected ? "connectionLost" : "connectionFailed"), text);
                if (!headless && !silent) message.error(text);
            }
            errorLoggedRef.current = true;
            connectedRef.current = false;
            pendingToolRef.current = null;
            setAgentState({
                activity: rt(wasConnected ? "connectionLost" : "connectionFailed"),
                connected: false,
                waiting: false,
                sending: false,
                connectError: silent ? "" : text,
                silentConnect: false,
                fragmentBootstrap: false,
                pendingTool: null,
                pendingApprovals: [],
            });
            useAgentSkillStore.getState().reset();
            if (!wasConnected) {
                source.close();
                setAgentState({ enabled: false });
            }
        };
        return () => {
            disposed = true;
            source.close();
            connectedRef.current = false;
            loadThreadsSequenceRef.current += 1;
            useAgentSkillStore.getState().reset();
        };
    }, [applyConversationState, applyWorkspaceChange, clientReady, enabled, endpoint, loadSkills, loadThreads, message, setAgentState, token]);

    useEffect(() => {
        if (connected) void loadThreads();
    }, [connected, loadThreads]);

    // 连接成功即离开连接设置页落到对话：连接页只是未连接时的门，已连接后不拦截。
    // 只在「刚连上」的跳变触发，用户已连接时主动打开连接设置不会被弹走。
    const wasConnectedRef = useRef(false);
    useEffect(() => {
        if (connected && !wasConnectedRef.current && useAgentStore.getState().activeTab === "setup") setAgentState({ activeTab: "chat" });
        wasConnectedRef.current = connected;
    }, [connected, setAgentState]);

    useEffect(() => {
        if (connected) void loadSkills(endpoint, token);
    }, [connected, endpoint, loadSkills, token]);

    // 批 A：每次「刚连接上」只做一次——读 diagnostics 给出历史降级/备份恢复提示，并对账接回 native 会话。
    // 守卫在断开时重置，所以同一连接内不会重复触发；两件事彼此独立，任一失败都不影响另一件与正常使用。
    const continuityCheckedRef = useRef(false);
    useEffect(() => {
        if (!connected) {
            continuityCheckedRef.current = false;
            setHistoryNotice(null);
            return;
        }
        if (continuityCheckedRef.current) return;
        continuityCheckedRef.current = true;
        void (async () => {
            try {
                const data = await fetchAgentJson<AgentDiagnosticsContinuity>(endpoint, token, "/agent/diagnostics");
                if (data.history?.degraded) setHistoryNotice("degraded");
                else if (data.history?.restoredFromBackup) setHistoryNotice("restored");
                // 顺带把运行时全集镜像进 store：不等连接页的自检请求，面板一连上就能按 provider 能力发通用回合。
                if (data.providers) setAgentState({ providers: data.providers });
            } catch {
                // 诊断读不到就不提示。
            }
        })();
        void reconcileNativeConversationOnConnect();
    }, [connected, endpoint, token]);

    useEffect(() => {
        if (!connected) return;
        // Codex 模型列表只在 Codex 运行时有用；非 Codex 模式跳过，避免本机 Codex 异常时刷错误日志。
        if (useAgentStore.getState().runtime !== "codex") return;
        void fetchAgentJson<AgentModelsResponse>(endpoint, token, "/agent/codex/models").then(({ data = [] }) => {
            const names = new Set<string>();
            const models = data.flatMap((item) => {
                const name = item.displayName || item.model;
                const efforts = item.supportedReasoningEfforts.filter(({ reasoningEffort }) => AGENT_REASONING_EFFORTS.has(reasoningEffort));
                if (item.model === "codex-auto-review" || names.has(name) || !efforts.length) return [];
                names.add(name);
                const defaultReasoningEffort = efforts.some((effort) => effort.reasoningEffort === item.defaultReasoningEffort) ? item.defaultReasoningEffort : efforts[0].reasoningEffort;
                return [{ ...item, supportedReasoningEfforts: efforts, defaultReasoningEffort }];
            });
            if (!models.length) return;
            const savedModel = useAgentStore.getState().model;
            const current = models.find((item) => item.model === savedModel) || models.find((item) => item.isDefault) || models[0];
            const savedEffort = useAgentStore.getState().reasoningEffort;
            const efforts = current.supportedReasoningEfforts.map((item) => item.reasoningEffort);
            const nextEffort = efforts.includes(savedEffort as AgentReasoningEffort) ? savedEffort as AgentReasoningEffort : current.defaultReasoningEffort || efforts[0];
            localStorage.setItem("canvas-agent-model", current.model);
            localStorage.setItem("canvas-agent-reasoning-effort", nextEffort);
            setAgentState({ models, model: current.model, reasoningEffort: nextEffort });
        }).catch((error) => addEventLog(rt("modelListFailed"), error));
    }, [connected, endpoint, setAgentState, token]);

    useEffect(() => {
        if (!connected) return;
        const activate = () => void activateAgentClient(endpoint, token, clientIdRef.current);
        const activateVisible = () => {
            if (document.visibilityState === "visible") activate();
        };
        window.addEventListener("focus", activate);
        document.addEventListener("visibilitychange", activateVisible);
        return () => {
            window.removeEventListener("focus", activate);
            document.removeEventListener("visibilitychange", activateVisible);
        };
    }, [connected, endpoint, token]);
    const sendPrompt = async () => {
        const text = prompt.trim();
        const files = attachments;
        const skillState = useAgentSkillStore.getState();
        const selectedSkill = skillState.selectedSkill;
        const selectedSkillRevision = skillState.selectionRevision;
        const currentState = useAgentStore.getState();
        const canvasNodeIds = new Set(currentState.canvasContext?.snapshot.nodes.map((node) => node.id) || []);
        const canvasReferences = currentState.canvasReferences.filter((item) => canvasNodeIds.has(item.nodeId));
        if (canvasReferences.length !== currentState.canvasReferences.length) {
            setAgentState({ canvasReferences });
            message.warning(rt(canvasReferences.length ? "someCanvasReferencesMissing" : "canvasReferencesMissing"));
        }
        const requestPrompt = withCreationModePrefix(promptWithCanvasReferences(promptWithAttachments(text, files), canvasReferences), creationMode);
        // 忙时排队（非 Codex 运行时，Codex 路径保持原样）：回合进行中（含等审批/等提问卡，waiting 同为 true）再提交，
        // 不丢弃也不硬发——把发送要素整份快照进队列（组装好的 requestPrompt、原文、附件、画布引用、技能名，
        // 以及入队时的运行时与会话 id），清掉草稿，回合结束由 done 分发触发接续按快照重放。
        if (currentState.runtime !== "codex" && (currentState.sending || currentState.waiting)) {
            if (!requestPrompt && !files.length) return;
            const entry: AgentQueuedMessage = {
                id: createId(),
                runtime: currentState.runtime,
                conversationId: conversationIdForRuntime(currentState.runtime),
                requestPrompt,
                rawPrompt: prompt,
                files,
                canvasReferences,
                // 技能名按发送同款口径取入队这一刻的有效值（工作流指定优先于面板选择），并消费工作流指定，
                // 与真正发送时 sendNativePrompt 的消费语义一致，避免之后一轮直发重复套用。
                skillName: workflowSkillNameRef.current || selectedSkill?.name || "",
            };
            workflowSkillNameRef.current = "";
            setAgentState({ messageQueue: enqueueQueuedMessage(currentState.messageQueue, entry), prompt: "", attachments: [], canvasReferences: [] });
            return;
        }
        if (currentState.runtime === "native") {
            await sendNativePrompt(requestPrompt, prompt, files, canvasReferences);
            return;
        }
        if (currentState.runtime === "claude") {
            await sendClaudePrompt(requestPrompt, prompt, files, canvasReferences);
            return;
        }
        if (isGenericRuntime(currentState.runtime)) {
            await sendProviderPrompt(currentState.runtime, requestPrompt, prompt, files, canvasReferences);
            return;
        }
        if (!currentState.connected || !requestPrompt || currentState.sending || currentState.waiting || currentState.loadingThreads || !["ready", "warning"].includes(currentState.conversation.status)) return;
        let referenceImages: AgentAttachment[] = [];
        if (canvasReferences.some((item) => item.kind === "image")) {
            setAgentState({ sending: true, activity: rt("readingCanvasImages") });
            try {
                referenceImages = await resolveCanvasReferenceImages(canvasReferences, currentState.canvasContext?.snapshot.nodes || []);
            } catch (error) {
                setAgentState({ sending: false, activity: rt("canvasImageReadFailed") });
                addMessage({ role: "error", title: rt("canvasImageReadFailed"), text: error instanceof Error ? error.message : rt("canvasImageReadFailed") });
                return;
            }
        }
        const requestFiles = [...files, ...referenceImages.filter((reference) => !files.some((file) => file.dataUrl === reference.dataUrl))];
        if (requestFiles.length > MAX_ATTACHMENTS) {
            setAgentState({ sending: false, activity: rt("tooManyImages") });
            addMessage({ role: "error", title: rt("tooManyImages"), text: rt("imageCountLimit", { count: MAX_ATTACHMENTS }) });
            return;
        }
        if (attachmentPayloadBytes(requestFiles) > MAX_ATTACHMENT_PAYLOAD_BYTES) {
            setAgentState({ sending: false, activity: rt("imageTooLarge") });
            addMessage({ role: "error", title: rt("imageTooLarge"), text: rt("imagePayloadTooLarge") });
            return;
        }
        // 回合开始标记：本回合首次画布落地才存撤销快照（撤销粒度 = 整回合）。
        canvasContextRef.current?.beginAgentTurn();
        const messageId = createId();
        const userText = text || rt(files.length ? "imagesSent" : "canvasReferencesSent", { count: files.length || canvasReferences.length });
        const messageReferences: AgentCanvasReference[] = await Promise.all(canvasReferences.map(async ({ nodeId, label, title, kind, previewUrl, text }) => {
            const image = referenceImages.find((item) => item.id === `canvas:${nodeId}`);
            return { nodeId, label, title, kind, previewUrl: image ? (await createMessageAttachmentMetadata(image)).url : previewUrl, text };
        }));
        const messageSkill = selectedSkill ? { name: selectedSkill.name, path: selectedSkill.path, displayName: selectedSkill.interface?.displayName || undefined } : undefined;
        loadThreadsSequenceRef.current += 1;
        const currentBeforeSend = useAgentStore.getState();
        const requestThreadId = currentBeforeSend.activeThreadId;
        setAgentState({ prompt: "", attachments: [], canvasReferences: [], activity: rt("sending"), sending: true, loadingThreads: false, activeTurnId: "", messages: currentBeforeSend.messages });
        addMessage({ id: messageId, itemId: "synthetic:user", clientMessageId: messageId, threadId: requestThreadId, turnId: "", role: "user", text: userText, attachments: files, canvasReferences: messageReferences, skill: messageSkill });
        let threadId = requestThreadId;
        try {
            const messageAttachments = await Promise.all(files.map(createMessageAttachmentMetadata));
            const messageMetadata = {
                ...(messageAttachments.length ? { attachments: messageAttachments } : {}),
                ...(messageReferences.length ? { canvasReferences: messageReferences } : {}),
                ...(messageSkill ? { skill: messageSkill } : {}),
            };
            const modelName = models.find((item) => item.model === model)?.displayName || model || rt("defaultModel");
            const effortName = reasoningEffort ? i18n.t(`agent.composer.effort.${reasoningEffort}`) : rt("defaultEffort");
            addEventLog(rt("sendTask"), `${modelName} · ${effortName}${selectedSkill ? ` · Skill ${selectedSkill.name}` : ""}${files.length ? ` · ${rt("attachmentCount", { count: files.length })}` : ""}${canvasReferences.length ? ` · ${rt("canvasReferenceCount", { count: canvasReferences.length })}` : ""} · ${compactText(text) || rt(canvasReferences.length ? "canvasReferencesOnly" : "attachmentsOnly")}`);
            // F4 截图回读（Codex 此前独缺）：与内置/Claude 同款截法，作为 kind=canvas-view 附件随附——服务端登记时跳过落图、只供模型本轮观看；
            // 附件已达上限或截图失败时把原因写进提示词，不静默。项目记忆：带当前画布项目 id，服务端在回合组装处前缀注入。
            let codexPrompt = requestPrompt;
            const turnAttachments: Array<{ id?: string; name: string; type: string; size?: number; width?: number; height?: number; dataUrl: string; kind?: string }> = requestFiles.map(({ id, name, type, size, width, height, dataUrl }) => ({ id, name, type, size, width, height, dataUrl }));
            const codexSnapshot = canvasContextRef.current?.snapshot;
            const codexContainer = document.querySelector<HTMLElement>("[data-canvas-container]");
            if (codexSnapshot && codexContainer) {
                const shot = await captureCanvasView(codexContainer, selectionScreenRect(codexSnapshot.nodes, codexSnapshot.selectedNodeIds, codexSnapshot.viewport));
                if (shot.ok) {
                    if (turnAttachments.length < MAX_ATTACHMENTS) {
                        turnAttachments.push({ name: "canvas-view.jpg", type: "image/jpeg", dataUrl: shot.dataUrl, kind: "canvas-view" });
                        codexPrompt += "\n附带一张当前画布（选区/视口）截图，与 canvas_get_state 返回的结构为同一区域。";
                    } else {
                        codexPrompt += "\n本轮附件已达上限，未附画布截图，仅提供结构数据。";
                    }
                } else {
                    codexPrompt += `\n本轮画布截图生成失败，仅附结构数据：${shot.reason}`;
                }
            }
            const codexProjectId = currentBeforeSend.canvasContext?.snapshot.projectId || "";
            const accepted = await fetchAgentJson<AgentTurnResponse>(endpoint, token, "/agent/codex/turn", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    prompt: codexPrompt,
                    messageText: userText,
                    messageId,
                    clientId: clientIdRef.current,
                    threadId,
                    conversationId: currentBeforeSend.conversation.conversationId,
                    expectedRevision: currentBeforeSend.conversation.revision,
                    permissionMode,
                    model,
                    effort: reasoningEffort,
                    skill: selectedSkill ? { name: selectedSkill.name, path: selectedSkill.path } : undefined,
                    ...(codexProjectId ? { projectId: codexProjectId } : {}),
                    attachments: turnAttachments,
                    messageMetadata,
                }),
            });
            threadId = accepted.threadId || threadId;
            if (!threadId) throw new Error(rt("startConversationFailed"));
            if (selectedSkill) clearSkillSelection(selectedSkillRevision);
            files.forEach((item) => {
                URL.revokeObjectURL(item.url);
                attachmentUrlsRef.current.delete(item.url);
            });
        } catch (error) {
            const text = error instanceof Error ? error.message : rt("sendFailed");
            const response = error instanceof AgentApiError ? error.response as { code?: string; state?: AgentConversationState } : undefined;
            if (response?.state) applyConversationState(response.state);
            const stale = response?.code === "CONVERSATION_STALE";
            const busy = response?.code === "CONVERSATION_BUSY" || text.includes("Codex 正在运行");
            const state = useAgentStore.getState();
            const removeFailedPending = (messages: AgentChatItem[]) => messages.filter((item) => item.clientMessageId !== messageId || Boolean(item.turnId));
            threadMessagesRef.current.forEach((messages, cachedThreadId) => {
                const next = removeFailedPending(messages);
                if (next.length !== messages.length) threadMessagesRef.current.set(cachedThreadId, next);
            });
            const ownsCurrentThread = state.activeThreadId === (threadId || requestThreadId);
            const restoreDraft = state.prompt || state.attachments.length || state.canvasReferences.length ? {} : { prompt, attachments: files, canvasReferences };
            if (ownsCurrentThread) {
                setAgentState({
                    activity: rt(stale ? "conversationSynced" : busy ? "codexRunning" : "sendFailed"),
                    sending: false,
                    messages: removeFailedPending(state.messages),
                    ...restoreDraft,
                });
                addMessage({ threadId: state.activeThreadId, turnId: "", role: "error", title: rt(stale ? "conversationSynced" : busy ? "taskStillRunning" : "sendFailed"), text });
            } else {
                setAgentState({ sending: false, messages: removeFailedPending(state.messages), ...restoreDraft });
            }
            addEventLog(rt("sendFailed"), error);
        }
    };

    // 内置 Agent 发送路径：不走 Codex 会话状态机，只提交 prompt + 站点模型配置，
    // 回合事件（统一协议 bot_event）仍走现有 /events 通道渲染。
    // 返回值：true=本轮已成功提交给服务端；false=没发出去（忙碌/配置缺失/视觉门控取消/提交失败）。
    // 忙时队列的接续靠这个返回值判定失败回队；其余调用方不关心、照旧忽略。
    const sendNativePrompt = async (requestPrompt: string, rawPrompt: string, files: AgentAttachment[], canvasReferences: CanvasResourceReference[], skillNameOverride?: string): Promise<boolean> => {
        const currentState = useAgentStore.getState();
        if (!currentState.connected || !requestPrompt || currentState.sending || currentState.waiting) return false;
        let resolved = resolveModelRequestConfig(useConfigStore.getState().config, resolveAgentModelValue(useConfigStore.getState().config, nativeModelValue));
        if (!resolved.baseUrl.trim() || !resolved.apiKey.trim() || !resolved.model) {
            addMessage({ role: "error", title: rt("nativeConfigMissing"), text: rt("nativeConfigMissingDescription") });
            useConfigStore.getState().openConfigDialog();
            return false;
        }
        const text = rawPrompt.trim();
        // 附件先组装再清草稿：上传文件本身带 dataUrl、不带 nodeId；@提及的图片节点解析出 dataUrl 随附，
        // 与图片引用同序对应（resolveCanvasReferenceImages 按引用顺序逐个解析），数量对得上才给附件带 nodeId，对不上不猜。
        let referenceImages: AgentAttachment[] = [];
        if (canvasReferences.some((item) => item.kind === "image")) {
            try {
                referenceImages = await resolveCanvasReferenceImages(canvasReferences, currentState.canvasContext?.snapshot.nodes || []);
            } catch {
                referenceImages = [];
            }
        }
        const imageReferences = canvasReferences.filter((item) => item.kind === "image");
        const referenceAttachments = referenceImages.map(({ name, type, dataUrl }, index) => ({
            name,
            type,
            dataUrl,
            ...(referenceImages.length === imageReferences.length && imageReferences[index] ? { nodeId: imageReferences[index].nodeId } : {}),
        }));
        const nativeAttachments: AgentNativeAttachment[] = [...files.map(({ name, type, dataUrl }) => ({ name, type, dataUrl })), ...referenceAttachments.filter((reference) => !files.some((file) => file.dataUrl === reference.dataUrl))].slice(0, MAX_ATTACHMENTS);
        let turnContextLimit = nativeVision?.contextLimit;
        // 「明确不可用视觉」= 判定来源为渠道标注/注册表且结论为不能看图；截图回读与硬门控共用这个口径。
        let visionBlocked = Boolean(nativeVision && !nativeVision.vision && (nativeVision.source === "channel" || nativeVision.source === "registry"));
        // 视觉硬门控：判定来源（渠道人工标注 / models.dev 注册表）明确说当前模型不能看图、且本轮带图时，先弹窗拦下；
        // 判定为「未确认」（启发式疑似或无任何信号）时不拦截。取消时直接返回——草稿与附件都还没清，原样保留。
        if (nativeAttachments.length && nativeVision && !nativeVision.vision && (nativeVision.source === "channel" || nativeVision.source === "registry")) {
            const target = firstVisionModelOption;
            const decision = await new Promise<"switch" | "cancel">((resolveDecision) => {
                modal.confirm({
                    title: t("agent.visionGate.title"),
                    content: t("agent.visionGate.description", { model: resolved.model }),
                    okText: target ? t("agent.visionGate.switchAndSend", { model: target.name }) : t("agent.visionGate.understood"),
                    cancelText: t("common.cancel"),
                    ...(target ? {} : { cancelButtonProps: { style: { display: "none" } } }),
                    onOk: () => resolveDecision(target ? "switch" : "cancel"),
                    onCancel: () => resolveDecision("cancel"),
                });
            });
            if (decision !== "switch" || !target) return false;
            setNativeModelValue(target.value);
            resolved = resolveModelRequestConfig(useConfigStore.getState().config, target.value);
            turnContextLimit = visionSupportSync(target.name, target.vision).contextLimit;
            visionBlocked = false;
            if (!resolved.baseUrl.trim() || !resolved.apiKey.trim() || !resolved.model) {
                addMessage({ role: "error", title: rt("nativeConfigMissing"), text: rt("nativeConfigMissingDescription") });
                useConfigStore.getState().openConfigDialog();
                return false;
            }
        }
        const messageId = createId();
        const userText = text || rt(files.length ? "imagesSent" : "canvasReferencesSent", { count: files.length || canvasReferences.length });
        const messageReferences: AgentCanvasReference[] = canvasReferences.map(({ nodeId, label, title, kind, previewUrl, text }) => ({ nodeId, label, title, kind, previewUrl, text }));
        setAgentState({ prompt: "", attachments: [], canvasReferences: [], activity: rt("sending"), sending: true, waiting: true, activeTurnId: "" });
        addMessage({ id: messageId, itemId: "synthetic:user", clientMessageId: messageId, threadId: currentState.activeThreadId, turnId: "", role: "user", text: userText, attachments: files, canvasReferences: messageReferences });
        addEventLog(rt("sendTask"), `${resolved.model} · ${compactText(text) || rt("attachmentsOnly")}`);
        // 只有引用的图片真的随附时才保留“图片已随附”的提示句；否则去掉，避免 Agent 误以为能直接看到图片。
        let nativePrompt = requestPrompt;
        if (!referenceImages.length) nativePrompt = nativePrompt.replace("\n其中图片素材的实际内容已作为本轮图片附件提供，可直接查看；nodeId 用于后续画布操作。", "");
        if (nativeAttachments.length && !referenceImages.length) nativePrompt += "\n本轮已随附图片附件，可直接查看。";
        // 截图视觉回读（仅内置路径，Codex 不做）：模型明确不可用视觉时不截图、只在提示词里明示降级；
        // 否则把当前画布截图（有选区截选区包围盒、否则整个视口）作为一条附件随附，与结构数据同区域对齐；
        // 截图失败不静默，原因写进提示词。附件满额时跳过截图并说明。
        if (visionBlocked) {
            nativePrompt += "\n当前模型不可用视觉，本轮仅提供结构数据（无画布截图）。";
        } else {
            const snapshot = canvasContextRef.current?.snapshot;
            const container = document.querySelector<HTMLElement>("[data-canvas-container]");
            if (snapshot && container) {
                const shot = await captureCanvasView(container, selectionScreenRect(snapshot.nodes, snapshot.selectedNodeIds, snapshot.viewport));
                if (shot.ok) {
                    if (nativeAttachments.length < MAX_ATTACHMENTS) {
                        nativeAttachments.push({ name: "canvas-view.jpg", type: "image/jpeg", dataUrl: shot.dataUrl, kind: "canvas-view" });
                        nativePrompt += "\n附带一张当前画布（选区/视口）截图，与 canvas_get_state 返回的结构为同一区域。";
                    } else {
                        nativePrompt += "\n本轮附件已达上限，未附画布截图，仅提供结构数据。";
                    }
                } else {
                    nativePrompt += `\n本轮画布截图生成失败，仅附结构数据：${shot.reason}`;
                }
            }
        }
        if (!nativeConversationIdRef.current) setNativeConversationId(createId());
        // 工作流指定的技能优先于技能面板选择，消费一次后清空；没指定时沿用面板选择。
        // 队列重放时传 skillNameOverride：以入队快照的技能名为准，不读当前面板选择、也不消费工作流指定。
        const skillName = skillNameOverride !== undefined ? skillNameOverride || undefined : workflowSkillNameRef.current || useAgentSkillStore.getState().selectedSkill?.name;
        if (skillNameOverride === undefined) workflowSkillNameRef.current = "";
        // 批 C：带上当前画布项目 id，服务端据此把本轮确认的事实写进该项目的项目记忆；不在画布页时取不到就不带。
        const canvasProjectId = currentState.canvasContext?.snapshot.projectId || "";
        // 回合开始标记：本回合首次画布落地才存撤销快照（撤销粒度 = 整回合）。
        canvasContextRef.current?.beginAgentTurn();
        // 发送前把最新画布快照（含选区）立即同步给 Agent：常规同步是 300ms 防抖，选完节点马上发消息时
        // Agent 侧快照可能还停在旧选区，指代消解/意图分类会拿到空选区（AG-4 验收实锤）。postState 自带兜底不抛错。
        await postState(endpoint, token, clientIdRef.current, canvasContextRef.current?.snapshot || null);
        try {
            await postNativeTurn(endpoint, token, {
                prompt: nativePrompt,
                // 用户原话（未包装）：服务端意图分类/指代消解按原话判读，prompt 是组装后的完整提示词。
                ...(rawPrompt ? { userText: rawPrompt } : {}),
                baseUrl: resolved.baseUrl,
                apiKey: resolved.apiKey,
                model: resolved.model,
                conversationId: nativeConversationIdRef.current,
                clientId: clientIdRef.current,
                ...(canvasProjectId ? { projectId: canvasProjectId } : {}),
                ...(nativeAttachments.length ? { attachments: nativeAttachments } : {}),
                ...(skillName ? { skillName } : {}),
                ...(turnContextLimit ? { contextLimit: turnContextLimit } : {}),
            });
        } catch (error) {
            const rawErrorText = error instanceof Error ? error.message : rt("sendFailed");
            const guidance = agentModelErrorGuidance(`${resolved.model} ${rawErrorText}`);
            const errorText = guidance ? `${rawErrorText}\n${guidance}` : rawErrorText;
            const state = useAgentStore.getState();
            const removeFailedPending = (messages: AgentChatItem[]) => messages.filter((item) => item.clientMessageId !== messageId || Boolean(item.turnId));
            threadMessagesRef.current.forEach((messages, cachedThreadId) => {
                const next = removeFailedPending(messages);
                if (next.length !== messages.length) threadMessagesRef.current.set(cachedThreadId, next);
            });
            const restoreDraft = state.prompt || state.attachments.length || state.canvasReferences.length ? {} : { prompt: rawPrompt, attachments: files, canvasReferences };
            setAgentState({ activity: rt("sendFailed"), sending: false, waiting: false, messages: removeFailedPending(state.messages), ...restoreDraft });
            addMessage({ threadId: state.activeThreadId, turnId: "", role: "error", title: rt("sendFailed"), text: errorText });
            addEventLog(rt("sendFailed"), error);
            return false;
        }
        return true;
    };

    // Claude Code 发送路径：与内置同款组装（附件、画布截图、技能），不带站点渠道配置；
    // F4 起带 clientId + projectId：服务端据此登记附件并预落画布、按项目注入项目记忆（走 --append-system-prompt）。
    // 会话由服务端按 conversationId 自动续接，技能没有 skillName 字段、把技能名以文本写进提示词，
    // 截图也不套用站点模型的视觉判定（Claude CLI 自带视觉）。回合事件仍走现有 /events 通道渲染。
    // 返回值语义与 sendNativePrompt 一致：true=已提交，false=没发出去（供忙时队列接续判定失败回队）。
    const sendClaudePrompt = async (requestPrompt: string, rawPrompt: string, files: AgentAttachment[], canvasReferences: CanvasResourceReference[], skillNameOverride?: string): Promise<boolean> => {
        const currentState = useAgentStore.getState();
        if (!currentState.connected || !requestPrompt || currentState.sending || currentState.waiting) return false;
        const text = rawPrompt.trim();
        // 附件组装与内置路径同款：上传文件带 dataUrl；@提及的图片节点解析出 dataUrl 随附。
        // F4 起服务端会登记附件并预落画布：引用图在服务端按登记顺序与提示词里的 nodeId 说明对齐（附件契约仍只带 name/type/dataUrl）。
        let referenceImages: AgentAttachment[] = [];
        if (canvasReferences.some((item) => item.kind === "image")) {
            try {
                referenceImages = await resolveCanvasReferenceImages(canvasReferences, currentState.canvasContext?.snapshot.nodes || []);
            } catch {
                referenceImages = [];
            }
        }
        const claudeAttachments: AgentClaudeAttachment[] = [...files.map(({ name, type, dataUrl }) => ({ name, type, dataUrl })), ...referenceImages.map(({ id, name, type, dataUrl }) => ({ name, type, dataUrl, ...(id.startsWith("canvas:") ? { nodeId: id.slice("canvas:".length) } : {}) })).filter((reference) => !files.some((file) => file.dataUrl === reference.dataUrl))].slice(0, MAX_ATTACHMENTS);
        const messageId = createId();
        const userText = text || rt(files.length ? "imagesSent" : "canvasReferencesSent", { count: files.length || canvasReferences.length });
        const messageReferences: AgentCanvasReference[] = canvasReferences.map(({ nodeId, label, title, kind, previewUrl, text }) => ({ nodeId, label, title, kind, previewUrl, text }));
        setAgentState({ prompt: "", attachments: [], canvasReferences: [], activity: rt("sending"), sending: true, waiting: true, activeTurnId: "" });
        addMessage({ id: messageId, itemId: "synthetic:user", clientMessageId: messageId, threadId: currentState.activeThreadId, turnId: "", role: "user", text: userText, attachments: files, canvasReferences: messageReferences });
        addEventLog(rt("sendTask"), `${claudeModel || rt("defaultModel")} · ${compactText(text) || rt("attachmentsOnly")}`);
        // 只有引用的图片真的随附时才保留“图片已随附”的提示句；否则去掉，避免 Agent 误以为能直接看到图片。
        let claudePrompt = requestPrompt;
        if (!referenceImages.length) claudePrompt = claudePrompt.replace("\n其中图片素材的实际内容已作为本轮图片附件提供，可直接查看；nodeId 用于后续画布操作。", "");
        if (claudeAttachments.length && !referenceImages.length) claudePrompt += "\n本轮已随附图片附件，可直接查看。";
        // 截图视觉回读（与内置同款截法）：有选区截选区包围盒、否则整个视口，作为一条附件随附，
        // 并在提示词里注明与结构数据同区域对齐；失败或附件满额时把原因写进提示词，不静默。
        const snapshot = canvasContextRef.current?.snapshot;
        const container = document.querySelector<HTMLElement>("[data-canvas-container]");
        if (snapshot && container) {
            const shot = await captureCanvasView(container, selectionScreenRect(snapshot.nodes, snapshot.selectedNodeIds, snapshot.viewport));
            if (shot.ok) {
                if (claudeAttachments.length < MAX_ATTACHMENTS) {
                    claudeAttachments.push({ name: "canvas-view.jpg", type: "image/jpeg", dataUrl: shot.dataUrl, kind: "canvas-view" });
                    claudePrompt += "\n附带一张当前画布（选区/视口）截图，与 canvas_get_state 返回的结构为同一区域。";
                } else {
                    claudePrompt += "\n本轮附件已达上限，未附画布截图，仅提供结构数据。";
                }
            } else {
                claudePrompt += `\n本轮画布截图生成失败，仅附结构数据：${shot.reason}`;
            }
        }
        if (!claudeConversationIdRef.current) setClaudeConversationId(createId());
        // 工作流指定的技能优先于技能面板选择，消费一次后清空；没指定时沿用面板选择。
        // Claude 没有 skillName 字段：把技能名以文本带入提示词，让模型按该技能的流程执行。
        // 队列重放时传 skillNameOverride：以入队快照为准，不读当前面板选择、也不消费工作流指定。
        const skillName = skillNameOverride !== undefined ? skillNameOverride : workflowSkillNameRef.current || useAgentSkillStore.getState().selectedSkill?.name;
        if (skillNameOverride === undefined) workflowSkillNameRef.current = "";
        if (skillName) claudePrompt += `\n请按技能「${skillName}」的流程执行本轮任务。`;
        // 回合开始标记：本回合首次画布落地才存撤销快照（撤销粒度 = 整回合）。
        canvasContextRef.current?.beginAgentTurn();
        // F4：带上发起网页与当前画布项目 id（服务端据此登记/预落附件与注入项目记忆；不在画布页时取不到就不带）。
        const claudeProjectId = currentState.canvasContext?.snapshot.projectId || "";
        try {
            await postClaudeTurn(endpoint, token, {
                prompt: claudePrompt,
                conversationId: claudeConversationIdRef.current,
                clientId: clientIdRef.current,
                ...(claudeProjectId ? { projectId: claudeProjectId } : {}),
                ...(claudeModel ? { model: claudeModel } : {}),
                ...(claudeAttachments.length ? { attachments: claudeAttachments } : {}),
            });
        } catch (error) {
            const errorText = error instanceof Error ? error.message : rt("sendFailed");
            const state = useAgentStore.getState();
            const removeFailedPending = (messages: AgentChatItem[]) => messages.filter((item) => item.clientMessageId !== messageId || Boolean(item.turnId));
            threadMessagesRef.current.forEach((messages, cachedThreadId) => {
                const next = removeFailedPending(messages);
                if (next.length !== messages.length) threadMessagesRef.current.set(cachedThreadId, next);
            });
            const restoreDraft = state.prompt || state.attachments.length || state.canvasReferences.length ? {} : { prompt: rawPrompt, attachments: files, canvasReferences };
            setAgentState({ activity: rt("sendFailed"), sending: false, waiting: false, messages: removeFailedPending(state.messages), ...restoreDraft });
            addMessage({ threadId: state.activeThreadId, turnId: "", role: "error", title: rt("sendFailed"), text: errorText });
            addEventLog(rt("sendFailed"), error);
            return false;
        }
        return true;
    };

    // 通用 provider 发送路径（bespoke 三家之外的全部运行时）：组装与 Claude 路径同款（附件、画布截图、技能文本行），
    // 差异有三——① 附件与截图按该 provider 的 capabilities.attachments 决定：不支持时一律不附图、不截图，
    // 并在提示词里如实注明本运行时不支持附件（不套用站点渠道模型的 vision 门控，那是 native 专属口径）；
    // ② 模型选择（F3）：面板按 diagnostics 的 models 清单选定、per-provider 持久，经 provider-turn 的 model 字段下发；
    // 清单非空且已存选择不在清单内时按默认处理（清单会随会话建立刷新，如 ACP 家首回合前为空、回合后才有目录）；
    // ③ 会话指针是 per-provider 的一份（canvas-agent-provider-<id>-conversation-id），服务端按它自动续接。
    // 返回值语义与 sendClaudePrompt 一致：true=已提交，false=没发出去（供忙时队列接续判定失败回队）。
    const sendProviderPrompt = async (providerId: string, requestPrompt: string, rawPrompt: string, files: AgentAttachment[], canvasReferences: CanvasResourceReference[], skillNameOverride?: string): Promise<boolean> => {
        const currentState = useAgentStore.getState();
        if (!currentState.connected || !requestPrompt || currentState.sending || currentState.waiting) return false;
        const provider = findProvider(currentState.providers, providerId);
        const attachmentsSupported = Boolean(provider?.capabilities.attachments);
        const label = providerLabel(currentState.providers, providerId);
        const availableModels = provider?.models || [];
        const storedModel = getProviderModel(providerId);
        const selectedModel = storedModel && (!availableModels.length || availableModels.includes(storedModel)) ? storedModel : "";
        const text = rawPrompt.trim();
        // 附件组装与 Claude 路径同款，但仅在该 provider 声明支持附件时才解析引用图与组装附件；
        // 不支持（或 diagnostics 还没加载、无从确认能力）时按不支持处理，宁可不附也不假装能看图。
        let referenceImages: AgentAttachment[] = [];
        if (attachmentsSupported && canvasReferences.some((item) => item.kind === "image")) {
            try {
                referenceImages = await resolveCanvasReferenceImages(canvasReferences, currentState.canvasContext?.snapshot.nodes || []);
            } catch {
                referenceImages = [];
            }
        }
        const providerAttachments: AgentClaudeAttachment[] = attachmentsSupported
            ? [...files.map(({ name, type, dataUrl }) => ({ name, type, dataUrl })), ...referenceImages.map(({ name, type, dataUrl }) => ({ name, type, dataUrl })).filter((reference) => !files.some((file) => file.dataUrl === reference.dataUrl))].slice(0, MAX_ATTACHMENTS)
            : [];
        const messageId = createId();
        const userText = text || rt(files.length ? "imagesSent" : "canvasReferencesSent", { count: files.length || canvasReferences.length });
        const messageReferences: AgentCanvasReference[] = canvasReferences.map(({ nodeId, label, title, kind, previewUrl, text }) => ({ nodeId, label, title, kind, previewUrl, text }));
        setAgentState({ prompt: "", attachments: [], canvasReferences: [], activity: rt("sending"), sending: true, waiting: true, activeTurnId: "" });
        addMessage({ id: messageId, itemId: "synthetic:user", clientMessageId: messageId, threadId: currentState.activeThreadId, turnId: "", role: "user", text: userText, attachments: files, canvasReferences: messageReferences });
        addEventLog(rt("sendTask"), `${label} · ${selectedModel || rt("defaultModel")} · ${compactText(text) || rt("attachmentsOnly")}`);
        // 只有引用的图片真的随附时才保留“图片已随附”的提示句；否则去掉，避免 Agent 误以为能直接看到图片。
        let providerPrompt = requestPrompt;
        if (!referenceImages.length) providerPrompt = providerPrompt.replace("\n其中图片素材的实际内容已作为本轮图片附件提供，可直接查看；nodeId 用于后续画布操作。", "");
        if (providerAttachments.length && !referenceImages.length) providerPrompt += "\n本轮已随附图片附件，可直接查看。";
        if (attachmentsSupported) {
            // 截图视觉回读（与 Claude 同款截法）：有选区截选区包围盒、否则整个视口，作为一条附件随附；
            // 失败或附件满额时把原因写进提示词，不静默。
            const snapshot = canvasContextRef.current?.snapshot;
            const container = document.querySelector<HTMLElement>("[data-canvas-container]");
            if (snapshot && container) {
                const shot = await captureCanvasView(container, selectionScreenRect(snapshot.nodes, snapshot.selectedNodeIds, snapshot.viewport));
                if (shot.ok) {
                    if (providerAttachments.length < MAX_ATTACHMENTS) {
                        providerAttachments.push({ name: "canvas-view.jpg", type: "image/jpeg", dataUrl: shot.dataUrl, kind: "canvas-view" });
                        providerPrompt += "\n附带一张当前画布（选区/视口）截图，与 canvas_get_state 返回的结构为同一区域。";
                    } else {
                        providerPrompt += "\n本轮附件已达上限，未附画布截图，仅提供结构数据。";
                    }
                } else {
                    providerPrompt += `\n本轮画布截图生成失败，仅附结构数据：${shot.reason}`;
                }
            }
        } else {
            providerPrompt += `\n当前运行时（${label}）不支持图片附件，本轮未附带任何图片与画布截图，仅提供文字内容与画布结构说明。`;
        }
        if (!getProviderConversationId(providerId)) setProviderConversationId(providerId, createId());
        // 技能没有结构化字段（与 Claude 同款）：把技能名以文本带入提示词，让模型按该技能的流程执行。
        // 队列重放时传 skillNameOverride：以入队快照为准，不读当前面板选择、也不消费工作流指定。
        const skillName = skillNameOverride !== undefined ? skillNameOverride : workflowSkillNameRef.current || useAgentSkillStore.getState().selectedSkill?.name;
        if (skillNameOverride === undefined) workflowSkillNameRef.current = "";
        if (skillName) providerPrompt += `\n请按技能「${skillName}」的流程执行本轮任务。`;
        // 回合开始标记：本回合首次画布落地才存撤销快照（撤销粒度 = 整回合）。
        canvasContextRef.current?.beginAgentTurn();
        try {
            await postProviderTurn(endpoint, token, {
                providerId,
                prompt: providerPrompt,
                conversationId: getProviderConversationId(providerId),
                ...(selectedModel ? { model: selectedModel } : {}),
                ...(providerAttachments.length ? { attachments: providerAttachments } : {}),
            });
        } catch (error) {
            const errorText = error instanceof Error ? error.message : rt("sendFailed");
            const state = useAgentStore.getState();
            const removeFailedPending = (messages: AgentChatItem[]) => messages.filter((item) => item.clientMessageId !== messageId || Boolean(item.turnId));
            threadMessagesRef.current.forEach((messages, cachedThreadId) => {
                const next = removeFailedPending(messages);
                if (next.length !== messages.length) threadMessagesRef.current.set(cachedThreadId, next);
            });
            const restoreDraft = state.prompt || state.attachments.length || state.canvasReferences.length ? {} : { prompt: rawPrompt, attachments: files, canvasReferences };
            setAgentState({ activity: rt("sendFailed"), sending: false, waiting: false, messages: removeFailedPending(state.messages), ...restoreDraft });
            addMessage({ threadId: state.activeThreadId, turnId: "", role: "error", title: rt("sendFailed"), text: errorText });
            addEventLog(rt("sendFailed"), error);
            return false;
        }
        return true;
    };

    // 内置会话回退后的本地截断：删掉第 toTurn 轮的 user 消息及其后所有条目（轮次按 user 消息计数，system 摘要不计）。
    const truncateMessagesFromTurn = (toTurn: number) => {
        const current = useAgentStore.getState().messages;
        let seen = -1;
        const cutIndex = current.findIndex((item) => item.role === "user" && ++seen === toTurn);
        if (cutIndex >= 0) setAgentState({ messages: current.slice(0, cutIndex) });
    };

    // 把焦点送回输入框并把光标放到末尾（输入框是 Agent 面板内的 contentEditable 区域）。
    const focusAgentComposer = () => {
        requestAnimationFrame(() => {
            const editor = document.querySelector<HTMLElement>('[data-canvas-shortcuts-ignore] [contenteditable="true"][role="textbox"]');
            if (!editor) return;
            editor.focus();
            const selection = window.getSelection();
            if (!selection) return;
            const range = document.createRange();
            range.selectNodeContents(editor);
            range.collapse(false);
            selection.removeAllRanges();
            selection.addRange(range);
        });
    };

    // 重新生成：先让 Agent 端回退会话，再把该轮原文按无附件、无技能走内置发送流程重发。
    const regenerateNativeTurn = async (toTurn: number) => {
        const conversationId = nativeConversationIdRef.current;
        if (!conversationId) return;
        try {
            const data = await rewindNativeConversation(endpoint, token, conversationId, toTurn);
            if (data.deleted) clearAgentSession();
            else truncateMessagesFromTurn(toTurn);
            const userText = (data.userText || "").trim();
            if (!userText) return;
            workflowSkillNameRef.current = "";
            clearSkillSelection();
            setAgentState({ attachments: [], canvasReferences: [] });
            await sendNativePrompt(withCreationModePrefix(userText, creationMode), userText, [], []);
        } catch (error) {
            addEventLog(t("agent.turnActions.failed"), error instanceof Error ? error.message : String(error));
        }
    };

    // 失败说明旁的「重新发送」：失败回合可能尚未存进服务端历史（回退接口会报会话不存在），
    // 因此不走回退，直接按原用户消息的原文、附件与画布引用重发一轮；附件只带消息里仍留有 dataUrl 的部分。
    const resendFailedNativeTurn = (errorItem: AgentChatItem) => {
        const state = useAgentStore.getState();
        if (state.runtime !== "native" || state.sending || state.waiting) return;
        const userItem = (errorItem.resendClientMessageId ? state.messages.find((item) => item.clientMessageId === errorItem.resendClientMessageId) : undefined)
            || [...state.messages].reverse().find((item) => item.role === "user");
        if (!userItem) return;
        const files: AgentAttachment[] = (userItem.attachments || []).flatMap((attachment) => {
            const dataUrl = (attachment as AgentAttachment).dataUrl;
            if (typeof dataUrl !== "string" || !dataUrl) return [];
            return [{
                id: attachment.id || attachment.name,
                name: attachment.name,
                type: attachment.type || dataUrl.slice("data:".length, dataUrl.indexOf(";")) || "",
                size: attachment.size || 0,
                width: attachment.width || 0,
                height: attachment.height || 0,
                url: attachment.url || dataUrl,
                dataUrl,
            }];
        });
        const references: CanvasResourceReference[] = (userItem.canvasReferences || []).map((reference) => ({ ...reference, id: reference.nodeId, active: true }));
        const requestPrompt = withCreationModePrefix(promptWithCanvasReferences(promptWithAttachments(userItem.text, files), references), creationMode);
        void sendNativePrompt(requestPrompt, userItem.text, files, references);
    };

    // 编辑：确认后回退会话，把该轮原文填回输入框（不自动发送）。
    const editNativeTurn = (toTurn: number) => {
        const conversationId = nativeConversationIdRef.current;
        if (!conversationId) return;
        modal.confirm({
            title: t("agent.turnActions.confirmEditTitle"),
            content: t("agent.turnActions.confirmEditDescription"),
            okText: t("agent.turnActions.edit"),
            cancelText: t("common.cancel"),
            onOk: async () => {
                try {
                    const data = await rewindNativeConversation(endpoint, token, conversationId, toTurn);
                    if (data.deleted) clearAgentSession();
                    else truncateMessagesFromTurn(toTurn);
                    setAgentState({ prompt: data.userText || "" });
                    focusAgentComposer();
                } catch (error) {
                    addEventLog(t("agent.turnActions.failed"), error instanceof Error ? error.message : String(error));
                }
            },
        });
    };

    // 删除：确认后回退会话并截断本地消息，不回填输入框。
    const deleteNativeTurn = (toTurn: number) => {
        const conversationId = nativeConversationIdRef.current;
        if (!conversationId) return;
        modal.confirm({
            title: t("agent.turnActions.confirmDeleteTitle"),
            content: t("agent.turnActions.confirmDeleteDescription"),
            okText: t("common.delete"),
            okType: "danger",
            cancelText: t("common.cancel"),
            onOk: async () => {
                try {
                    const data = await rewindNativeConversation(endpoint, token, conversationId, toTurn);
                    if (data.deleted) clearAgentSession();
                    else truncateMessagesFromTurn(toTurn);
                } catch (error) {
                    addEventLog(t("agent.turnActions.failed"), error instanceof Error ? error.message : String(error));
                }
            },
        });
    };

    // 从此分叉：复制到新会话后刷新历史列表并切过去。
    const forkNativeTurn = async (toTurn: number) => {
        const conversationId = nativeConversationIdRef.current;
        if (!conversationId) return;
        try {
            const data = await forkNativeConversation(endpoint, token, conversationId, toTurn);
            if (!data.id) return;
            await loadNativeConversations();
            await resumeNativeConversation(data.id);
            message.success(t("agent.turnActions.forked"));
        } catch (error) {
            addEventLog(t("agent.turnActions.failed"), error instanceof Error ? error.message : String(error));
        }
    };

    const stopTurn = async () => {
        if (!connected || (!sending && !waiting)) return;
        setAgentState({ activity: rt("stopping") });
        try {
            await interruptCodexTurn(endpoint, token, useAgentStore.getState().activeThreadId || undefined);
            addEventLog(rt("stopTask"), rt("taskStopped"));
        } catch (error) {
            setAgentState({ activity: rt("stopFailed") });
            addEventLog(rt("stopFailed"), error);
        }
    };

    // 忙时队列转暂停：用户主动停止、或回合失败收尾时调用；队列保留不自动接续，等用户点「继续发送」。
    const pauseMessageQueue = () => {
        const queue = useAgentStore.getState().messageQueue;
        if (queue.items.length && !queue.paused) setAgentState({ messageQueue: { ...queue, paused: true } });
    };

    // 内置回合的停止：按 conversationId 中断，等待态由 bot_event 的 error/done 分发统一收尾。
    // pauseQueue=false 供队列「立即发送」内部停回合用——那次停止不暂停队列，随后要接续优先条目。
    const stopNativeTurn = async (pauseQueue = true) => {
        if (!connected || (!sending && !waiting)) return;
        if (pauseQueue) pauseMessageQueue();
        setAgentState({ activity: rt("stopping") });
        try {
            await interruptNativeTurn(endpoint, token, nativeConversationIdRef.current);
            addEventLog(rt("stopTask"), rt("taskStopped"));
        } catch (error) {
            setAgentState({ activity: rt("stopFailed") });
            addEventLog(rt("stopFailed"), error);
        }
    };

    // Claude 回合的停止：按 conversationId 中断（不带 id 时服务端停当前回合），等待态由 bot_event 的 error/done 分发统一收尾。
    // pauseQueue 语义同 stopNativeTurn。
    const stopClaudeTurn = async (pauseQueue = true) => {
        if (!connected || (!sending && !waiting)) return;
        if (pauseQueue) pauseMessageQueue();
        setAgentState({ activity: rt("stopping") });
        try {
            await interruptClaudeTurn(endpoint, token, claudeConversationIdRef.current || undefined);
            addEventLog(rt("stopTask"), rt("taskStopped"));
        } catch (error) {
            setAgentState({ activity: rt("stopFailed") });
            addEventLog(rt("stopFailed"), error);
        }
    };

    // 通用 provider 回合的停止：按 providerId + 该 provider 的会话 id 中断，等待态由 bot_event 的 error/done 分发统一收尾。
    // pauseQueue 语义同 stopNativeTurn。
    const stopProviderTurn = async (providerId: string, pauseQueue = true) => {
        if (!connected || (!sending && !waiting)) return;
        if (pauseQueue) pauseMessageQueue();
        setAgentState({ activity: rt("stopping") });
        try {
            await interruptProviderTurn(endpoint, token, { providerId, conversationId: getProviderConversationId(providerId) || undefined });
            addEventLog(rt("stopTask"), rt("taskStopped"));
        } catch (error) {
            setAgentState({ activity: rt("stopFailed") });
            addEventLog(rt("stopFailed"), error);
        }
    };

    // —— 忙时队列状态机（非 Codex 运行时）：入队在 sendPrompt，自动接续由 done 分发经 drainQueueRef 触发 ——
    // 当前上下文（与入队快照核对用）：运行时 + 该运行时当前会话 id。
    const queueContext = (): AgentQueueContext => {
        const state = useAgentStore.getState();
        return { runtime: state.runtime, conversationId: conversationIdForRuntime(state.runtime) };
    };

    // 接续一条：先按 planQueueDrain 决策（空/忙/暂停/上下文已变都不发），通过才出队并按快照重放发送。
    // 发送没成功（发送函数返回 false）→ 条目回队首标错并暂停，留在队列里让用户删或重试，不静默吞；
    // 但上下文已经不是入队那个（期间新对话/换会话）时不复活条目，发送函数自己的失败提示已经够了。
    const drainQueue = async () => {
        if (queueDrainingRef.current) return;
        const state = useAgentStore.getState();
        const plan = planQueueDrain(state.messageQueue, queueContext(), state.sending || state.waiting);
        if (plan.action === "blocked") {
            if (plan.reason === "context" && !state.messageQueue.contextChanged) setAgentState({ messageQueue: { ...state.messageQueue, contextChanged: true } });
            return;
        }
        const entry = plan.entry;
        const taken = takeQueuedMessage(state.messageQueue, entry.id);
        if (!taken.entry) return;
        queueDrainingRef.current = true;
        setAgentState({ messageQueue: { ...taken.queue, contextChanged: false } });
        try {
            const sent = entry.runtime === "claude"
                ? await sendClaudePrompt(entry.requestPrompt, entry.rawPrompt, entry.files, entry.canvasReferences, entry.skillName)
                : entry.runtime === "native"
                    ? await sendNativePrompt(entry.requestPrompt, entry.rawPrompt, entry.files, entry.canvasReferences, entry.skillName)
                    : await sendProviderPrompt(entry.runtime, entry.requestPrompt, entry.rawPrompt, entry.files, entry.canvasReferences, entry.skillName);
            if (!sent) {
                const current = useAgentStore.getState();
                const context = queueContext();
                if (context.runtime === entry.runtime && context.conversationId === entry.conversationId) {
                    // 发送函数的失败收尾会把草稿原样恢复进输入框；条目既然回了队列，输入框这份就是重复的，清掉。
                    const draftRestored = current.prompt === entry.rawPrompt && current.attachments === entry.files && current.canvasReferences === entry.canvasReferences;
                    setAgentState({ messageQueue: markQueuedMessageFailed(current.messageQueue, entry, rt("sendFailed")), ...(draftRestored ? { prompt: "", attachments: [], canvasReferences: [] } : {}) });
                }
            }
        } finally {
            queueDrainingRef.current = false;
        }
    };

    // SSE 监听在组件前部注册，接续逻辑在后部定义：每轮渲染把最新 drainQueue 同步进 ref 供监听调用。
    useEffect(() => {
        drainQueueRef.current = () => void drainQueue();
    });

    // —— 一句话入口接入点（one-sentence entry）：首页建项目时按 projectId 暂存了一条待发消息，
    // 项目打开后由这里消费。消费语义：先 peek 确认当前可发送（已连接、线程空闲、输入框无草稿）才 take，
    // 忙时不取、留待空闲后重试，避免取走后丢失；take 后文本进输入框并走现有 sendPrompt 通道只发一次，
    // 存储已清除，刷新页面不会重发。若 take 后、发送前状态又变忙或出现草稿，则回存待发消息、下轮再试。
    const pendingEntryHandledRef = useRef("");
    const pendingEntryEmptyRef = useRef("");
    const pendingEntryInFlightRef = useRef(false);
    const pendingEntryAutoSendRef = useRef<string | null>(null);
    useEffect(() => {
        const projectId = canvasContextRef.current?.snapshot.projectId || "";
        if (!projectId || pendingEntryHandledRef.current === projectId || pendingEntryInFlightRef.current) return;
        const state = useAgentStore.getState();
        const idle = state.connected && !state.sending && !state.waiting && !state.loadingThreads && (state.runtime !== "codex" || ["ready", "warning"].includes(state.conversation.status));
        if (!idle || state.prompt.trim() || state.attachments.length || state.canvasReferences.length) return;
        if (pendingEntryEmptyRef.current === projectId) return;
        pendingEntryInFlightRef.current = true;
        void (async () => {
            try {
                const peeked = await peekPendingAgentMessage(projectId);
                if (!peeked) {
                    pendingEntryEmptyRef.current = projectId;
                    return;
                }
                const taken = await takePendingAgentMessage(projectId);
                if (!taken) return;
                const latest = useAgentStore.getState();
                if (latest.sending || latest.waiting || latest.prompt.trim() || latest.attachments.length || latest.canvasReferences.length) {
                    await setPendingAgentMessage(projectId, taken);
                    return;
                }
                pendingEntryHandledRef.current = projectId;
                pendingEntryAutoSendRef.current = taken;
                setAgentState({ prompt: taken });
            } finally {
                pendingEntryInFlightRef.current = false;
            }
        })();
    });
    // 待发消息已进输入框：等这次渲染的 prompt 与它一致时，走现有 sendPrompt 通道发出去（只发一次）。
    useEffect(() => {
        if (pendingEntryAutoSendRef.current && prompt === pendingEntryAutoSendRef.current) {
            pendingEntryAutoSendRef.current = null;
            void sendPrompt();
        }
    }, [prompt]);

    // 「继续发送」：解除暂停后立刻尝试接续（上下文仍不对齐时 drain 会再次拦下并标 contextChanged）。
    const resumeQueue = () => {
        const queue = useAgentStore.getState().messageQueue;
        if (!queue.items.length) return;
        setAgentState({ messageQueue: { ...queue, paused: false } });
        void drainQueue();
    };

    // 「立即发送」：把这条设为优先条目并解除暂停；当前有回合在跑时先停它（不暂停队列），
    // 回合结束的 done 分发会触发接续并优先发这条，其余条目保留原顺序。
    // 运行时与入队时不一致的条目不发（发给别的运行时没有意义），只标上下文已变提示用户处理。
    const sendQueuedNow = (id: string) => {
        const state = useAgentStore.getState();
        const entry = state.messageQueue.items.find((item) => item.id === id);
        if (!entry) return;
        if (entry.runtime !== state.runtime) {
            setAgentState({ messageQueue: { ...state.messageQueue, contextChanged: true } });
            return;
        }
        setAgentState({ messageQueue: { ...state.messageQueue, paused: false, priorityId: id, contextChanged: false } });
        if (state.sending || state.waiting) {
            if (entry.runtime === "native") void stopNativeTurn(false);
            else if (entry.runtime === "claude") void stopClaudeTurn(false);
            else void stopProviderTurn(entry.runtime, false);
        } else {
            void drainQueue();
        }
    };

    const removeQueuedEntry = (id: string) => {
        setAgentState({ messageQueue: removeQueuedMessage(useAgentStore.getState().messageQueue, id) });
    };

    // 一句话工作流入口：切到内置运行时与工作流的创作模式，指定下一轮内置发送的技能，并把开场白预填进输入框（不自动发送，用户可改后再发）。
    const startWorkflow = (workflow: (typeof AGENT_WORKFLOWS)[number]) => {
        localStorage.setItem("canvas-agent-runtime", "native");
        localStorage.setItem("canvas-agent-creation-mode", workflow.mode);
        workflowSkillNameRef.current = workflow.skillName;
        setAgentState({ runtime: "native", creationMode: workflow.mode, prompt: t(workflow.promptKey) });
    };

    const addAttachments = async (files: FileList | File[] | null) => {
        if (!files) return;
        const images = Array.from(files).filter((file) => file.type.startsWith("image/"));
        const prev = useAgentStore.getState().attachments;
        try {
            const next = await Promise.all(
                images.slice(0, Math.max(0, MAX_ATTACHMENTS - prev.length)).map(async (file) => {
                    const dataUrl = await readDataUrl(file);
                    // 发给模型的副本先压缩（原图只留在本地文件与预览 object URL 里）：巨图原样直发会让上游长时间无响应（口径见 attachment-image）。
                    const modelCopy = await compressAttachmentImageDataUrl(dataUrl);
                    const url = URL.createObjectURL(file);
                    attachmentUrlsRef.current.add(url);
                    return { id: createId(), name: file.name, type: modelCopy.type, size: modelCopy.size, width: modelCopy.width, height: modelCopy.height, url, dataUrl: modelCopy.dataUrl };
                }),
            );
            const merged = [...prev, ...next];
            if (attachmentPayloadBytes(merged) > MAX_ATTACHMENT_PAYLOAD_BYTES) {
                next.forEach((item) => {
                    URL.revokeObjectURL(item.url);
                    attachmentUrlsRef.current.delete(item.url);
                });
                addMessage({ role: "error", title: rt("imageTooLarge"), text: rt("imageLimit") });
                return;
            }
            if (next.length) setAgentState({ attachments: merged });
        } catch (error) {
            addMessage({ role: "error", title: rt("imageReadFailed"), text: error instanceof Error ? error.message : rt("imageReadFailed") });
        }
    };

    const removeAttachment = (id: string) => {
        const removed = attachments.find((item) => item.id === id);
        if (removed) {
            URL.revokeObjectURL(removed.url);
            attachmentUrlsRef.current.delete(removed.url);
        }
        setAgentState({ attachments: attachments.filter((item) => item.id !== id) });
    };

    // 把一次 applyOps 回执里新建/更新的节点记进高亮集合（画布页渲染 ring、6 秒后自动清除）。
    const recordAgentTouched = (snapshot: CanvasAgentSnapshot) => {
        const receipt = snapshot.receipt;
        if (!receipt) return;
        const ids = [...receipt.createdNodes.map((node) => node.id), ...receipt.updatedNodeIds];
        if (!ids.length) return;
        const current = useAgentStore.getState().agentTouchedNodeIds;
        setAgentState({ agentTouchedNodeIds: Array.from(new Set([...current, ...ids])) });
    };

    // 「撤销这次 Agent 操作」：恢复本回合首次 apply 前的画布快照，并把恢复后的状态回同步给 Agent 端。
    const undoLastAgentTurn = () => {
        const context = canvasContextRef.current;
        if (!context) return;
        const restored = context.undoOps();
        setAgentState({ agentTouchedNodeIds: [] });
        if (restored) void postState(endpoint, token, clientIdRef.current, restored);
    };

    const handleToolCall = async (endpoint: string, token: string, payload: AgentPendingToolCall) => {
        if (confirmToolsRef.current && isCanvasWriteTool(payload.name)) {
            if (pendingToolRef.current) {
                await postToolResult(endpoint, token, clientIdRef.current, { requestId: payload.requestId, error: rt("pendingCanvasTool") });
                return;
            }
            pendingToolRef.current = payload;
            setAgentState({ pendingTool: payload });
            addEventLog(rt("awaitingConfirmation"), payload, payload);
            return;
        }
        await runToolCall(endpoint, token, payload);
    };

    const runToolCall = async (endpoint: string, token: string, payload: AgentPendingToolCall) => {
        if (payload.name === "canvas_docs_tree" || payload.name === "canvas_docs_read") {
            // 文档树在网页本地存储里且按当前项目分键：与主体列表同路，由面板直接读库回答（树只回元信息、读只回单篇）。
            try {
                addEventLog(toolName(payload.name), payload, payload);
                const projectId = canvasContextRef.current?.snapshot.projectId;
                if (!projectId) throw new Error(rt("openCanvasFirst"));
                const result =
                    payload.name === "canvas_docs_tree"
                        ? await getDocumentTreeForAgent(projectId)
                        : await readDocumentForAgent(projectId, typeof payload.input?.docId === "string" ? payload.input.docId : "");
                await postToolResult(endpoint, token, clientIdRef.current, { requestId: payload.requestId, result });
                addEventLog(rt("toolCompleted", { tool: toolName(payload.name) }), result, result);
            } catch (error) {
                const message = error instanceof Error ? error.message : rt("toolExecutionFailed");
                await postToolResult(endpoint, token, clientIdRef.current, { requestId: payload.requestId, error: message });
            }
            return;
        }
        if (payload.name === "canvas_subjects_list") {
            // 主体库在网页本地存储里：与生成状态查询同路，由面板直接读库回答，只回元信息不含图片字节。
            try {
                addEventLog(toolName(payload.name), payload, payload);
                const result = await listSubjectSummaries();
                await postToolResult(endpoint, token, clientIdRef.current, { requestId: payload.requestId, result });
                addEventLog(rt("toolCompleted", { tool: toolName(payload.name) }), result, result);
            } catch (error) {
                const message = error instanceof Error ? error.message : rt("toolExecutionFailed");
                await postToolResult(endpoint, token, clientIdRef.current, { requestId: payload.requestId, error: message });
            }
            return;
        }
        if (payload.name === "canvas_list_custom_actions" || payload.name === "canvas_run_custom_action") {
            // 自定义动作在网页本地存储里、执行走宿主 applyOps：与主体库列表同路，由面板直调 custom-actions-agent 回答。
            try {
                addEventLog(toolName(payload.name), payload, payload);
                let result: unknown;
                if (payload.name === "canvas_list_custom_actions") {
                    result = await listCustomActionsForAgent();
                } else {
                    const context = canvasContextRef.current;
                    if (!context) throw new Error(rt("openCanvasFirst"));
                    let appliedSnapshot: CanvasAgentSnapshot | null = null;
                    result = await runCustomActionForAgent(
                        {
                            actionId: typeof payload.input?.actionId === "string" ? payload.input.actionId : undefined,
                            name: typeof payload.input?.name === "string" ? payload.input.name : undefined,
                            params: payload.input?.params && typeof payload.input.params === "object" && !Array.isArray(payload.input.params) ? (payload.input.params as Record<string, unknown>) : undefined,
                        },
                        {
                            getNodes: () => context.snapshot.nodes,
                            getSelectedNodeIds: () => context.snapshot.selectedNodeIds,
                            applyOps: (ops) => {
                                appliedSnapshot = context.applyOps(ops, { transactional: true, agentTurnId: typeof payload.input?.__txnId === "string" ? payload.input.__txnId : undefined }) as CanvasAgentSnapshot;
                                return appliedSnapshot;
                            },
                        },
                    );
                    if (appliedSnapshot) void postState(endpoint, token, clientIdRef.current, appliedSnapshot);
                }
                await postToolResult(endpoint, token, clientIdRef.current, { requestId: payload.requestId, result });
                addEventLog(rt("toolCompleted", { tool: toolName(payload.name) }), result, result);
            } catch (error) {
                const message = error instanceof Error ? error.message : rt("toolExecutionFailed");
                await postToolResult(endpoint, token, clientIdRef.current, { requestId: payload.requestId, error: message });
            }
            return;
        }
        if (isSiteTool(payload.name)) {
            try {
                addEventLog(toolName(payload.name), payload, payload);
                const result = await runSiteTool(payload.name, payload.input || {}, navigate, { canvasSnapshot: canvasContextRef.current?.snapshot || null });
                await postToolResult(endpoint, token, clientIdRef.current, { requestId: payload.requestId, result });
                addEventLog(rt("toolCompleted", { tool: toolName(payload.name) }), result, result);
            } catch (error) {
                const message = error instanceof Error ? error.message : rt("toolExecutionFailed");
                await postToolResult(endpoint, token, clientIdRef.current, { requestId: payload.requestId, error: message });
            }
            return;
        }
        try {
            const input: { ops?: CanvasAgentOp[]; path?: string; validateOnly?: boolean } = payload.input || {};
            addEventLog(toolName(payload.name), payload, payload);
            let result: unknown;
            let appliedOps = input.ops || [];
            if (payload.name === "site_navigate") {
                const path = input.path || "/";
                navigate(path);
                result = { ok: true, path };
            } else if (payload.name === "canvas_apply_ops") {
                const context = canvasContextRef.current;
                if (!context) throw new Error(rt("openCanvasFirst"));
                // subjects_save 不走画布节点分发：在这一层从 ops 里摘出（保留原下标），由面板直调主体库执行，
                // 结果再按下标并回这批回执；画布分发对它只是跳过不计账（见 canvas-agent-ops）。
                const subjectEntries = appliedOps.flatMap((op, index) => (op.type === "subjects_save" ? [{ index, input: op }] : []));
                // docs_write / docs_delete 同 subjects_save 的摘出口径：不走节点分发，面板直调文档执行层，结果并回回执。
                const docsEntries: DocsOpEntry[] = appliedOps.flatMap((op, index) =>
                    op.type === "docs_write" || op.type === "docs_delete" ? [{ index, type: op.type, input: op }] : [],
                );
                // director_capture / director_render_pass 同摘出口径：面板经 capture-registry
                // 用节点面预览视口真渲染落图片节点（同批 scene_action 先落、截图后执行）。
                const captureEntries = appliedOps.flatMap((op, index) =>
                    op.type === "director_capture" || op.type === "director_render_pass" ? [{ index, input: op }] : [],
                );
                if (input.validateOnly) {
                    // 干跑：只试算回执，不改画布、不回写状态；主体 op 只做入参校验，不真写主体库。
                    const trial = context.validateOps(appliedOps) as CanvasAgentSnapshot;
                    const receipt: CanvasAgentOpReceipt = trial.receipt ? { ...trial.receipt, failed: [...trial.receipt.failed] } : { applied: 0, failed: [], createdNodes: [], updatedNodeIds: [], deletedNodeIds: [], createdConnections: [], deletedConnectionIds: [] };
                    for (const entry of subjectEntries) {
                        const invalid = validateSubjectSaveInput(entry.input);
                        if (invalid) receipt.failed.push({ index: entry.index, type: "subjects_save", error: invalid });
                        else receipt.applied += 1;
                    }
                    for (const entry of docsEntries) {
                        const invalid = entry.type === "docs_write" ? validateDocsWriteInput(entry.input) : validateDocsDeleteInput(entry.input);
                        if (invalid) receipt.failed.push({ index: entry.index, type: entry.type, error: invalid });
                        else receipt.applied += 1;
                    }
                    for (const entry of captureEntries) {
                        // 干跑不真渲染：只报节点存在性与当前句柄可用性，真跑结果以 directorCapture 为准。
                        const node = context.snapshot.nodes.find((item) => item.id === entry.input.nodeId);
                        if (!node) receipt.failed.push({ index: entry.index, type: entry.input.type, error: `节点不存在：${entry.input.nodeId}` });
                        else {
                            receipt.applied += 1;
                            receipt.directorCapture = {
                                available: hasDirectorCaptureHandler(entry.input.nodeId),
                                nodeId: entry.input.nodeId,
                                cameraName: null,
                                pass: entry.input.type === "director_render_pass" ? entry.input.pass : undefined,
                                reason: hasDirectorCaptureHandler(entry.input.nodeId)
                                    ? "干跑：截图句柄可用，真跑将渲染落图片节点"
                                    : "干跑：当前无截图句柄（节点不在当前画布或预览未挂载），真跑将明示不可用",
                            };
                        }
                    }
                    receipt.failed.sort((a, b) => a.index - b.index);
                    result = { ok: !receipt.failed.length, validateOnly: true, ...receipt };
                } else {
                    // 事务化：bridge 内先干跑、全过才真跑、真跑失败整体回滚；回滚/干跑失败时画布没变，高亮不记。
                    const applied = context.applyOps(appliedOps, { transactional: true, agentTurnId: typeof payload.input?.__txnId === "string" ? payload.input.__txnId : undefined }) as CanvasAgentSnapshot;
                    void postState(endpoint, token, clientIdRef.current, applied);
                    const receipt: CanvasAgentOpReceipt = applied.receipt ? { ...applied.receipt, failed: [...applied.receipt.failed] } : { applied: appliedOps.length, failed: [], createdNodes: [], updatedNodeIds: [], deletedNodeIds: [], createdConnections: [], deletedConnectionIds: [] };
                    if (subjectEntries.length) {
                        if (receipt.failed.length) {
                            // 同批画布操作没全过：主体存档不单独落库，逐条记失败，保持整批成败口径一致。
                            for (const entry of subjectEntries) receipt.failed.push({ index: entry.index, type: "subjects_save", error: "同批画布操作未全部成功，主体存档未执行" });
                            receipt.failed.sort((a, b) => a.index - b.index);
                        } else {
                            const outcome = await executeSubjectSaveOps(subjectEntries);
                            receipt.applied += outcome.applied;
                            receipt.failed.push(...outcome.failed);
                            receipt.failed.sort((a, b) => a.index - b.index);
                            if (outcome.subjects.length) receipt.subjects = outcome.subjects;
                            // 落库成功才广播：主体库面板监听后重新 load，Agent 刚存的条目立刻可见。
                            if (outcome.applied) notifySubjectsChanged();
                        }
                    }
                    if (docsEntries.length) {
                        if (receipt.failed.length) {
                            // 整批口径与 subjects_save 一致：同批画布操作没全过，文档写入不单独执行，逐条记失败。
                            for (const entry of docsEntries) receipt.failed.push({ index: entry.index, type: entry.type, error: "同批画布操作未全部成功，文档写入未执行" });
                            receipt.failed.sort((a, b) => a.index - b.index);
                        } else {
                            const outcome = await executeDocsOps(applied.projectId, docsEntries);
                            receipt.applied += outcome.applied;
                            receipt.failed.push(...outcome.failed);
                            receipt.failed.sort((a, b) => a.index - b.index);
                            if (outcome.docs.length) receipt.docs = outcome.docs;
                            if (outcome.applied) notifyDocsChanged();
                        }
                    }
                    if (captureEntries.length) {
                        if (receipt.failed.length) {
                            for (const entry of captureEntries) receipt.failed.push({ index: entry.index, type: entry.input.type, error: "同批画布操作未全部成功，导演台截图未执行" });
                            receipt.failed.sort((a, b) => a.index - b.index);
                        } else {
                            // 同批 scene_action 刚落场景：等一帧让节点面预览视口吃到新场景再渲染，避免截到旧摆位。
                            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
                            for (const entry of captureEntries) {
                                const node = applied.nodes.find((item) => item.id === entry.input.nodeId);
                                if (!node) {
                                    receipt.failed.push({ index: entry.index, type: entry.input.type, error: `节点不存在：${entry.input.nodeId}` });
                                    continue;
                                }
                                const outcome = await executeDirectorCapture(entry.input.nodeId, {
                                    cameraId: entry.input.type === "director_capture" ? entry.input.cameraId : undefined,
                                    pass: entry.input.type === "director_render_pass" ? entry.input.pass : undefined,
                                });
                                receipt.applied += 1;
                                receipt.directorCapture = outcome;
                            }
                            receipt.failed.sort((a, b) => a.index - b.index);
                        }
                    }
                    if (!receipt.failed.length) recordAgentTouched(applied);
                    result = { ok: !receipt.failed.length, ...receipt, projectId: applied.projectId, title: applied.title };
                }
            } else if (payload.name === "canvas_create_attachment_nodes") {
                const context = canvasContextRef.current;
                if (!context) throw new Error(rt("openCanvasFirst"));
                appliedOps = await attachmentNodeOps(endpoint, token, clientIdRef.current, payload.input?.nodes);
                const applied = context.applyOps(appliedOps) as CanvasAgentSnapshot;
                await postState(endpoint, token, clientIdRef.current, applied);
                recordAgentTouched(applied);
                result = { ok: !(applied.receipt?.failed.length), ...(applied.receipt || { applied: appliedOps.length, failed: [] }) };
            } else {
                const snapshot = canvasContextRef.current?.snapshot;
                if (!snapshot) throw new Error(rt("openCanvasFirst"));
                result = snapshot;
            }
            await postToolResult(endpoint, token, clientIdRef.current, { requestId: payload.requestId, result });
            addEventLog(rt("toolCompleted", { tool: toolName(payload.name) }), result, result);
        } catch (error) {
            const message = error instanceof Error ? error.message : rt("canvasOperationFailed");
            await postToolResult(endpoint, token, clientIdRef.current, { requestId: payload.requestId, error: message });
        }
    };

    const rejectPendingTool = async () => {
        if (!pendingTool) return;
        await postToolResult(endpoint, token, clientIdRef.current, { requestId: pendingTool.requestId, error: rt("canvasToolCanceled") });
        pendingToolRef.current = null;
        setAgentState({ pendingTool: null });
    };

    const approvePendingTool = async () => {
        if (!pendingTool) return;
        const tool = pendingTool;
        pendingToolRef.current = null;
        setAgentState({ pendingTool: null });
        await runToolCall(endpoint, token, tool);
    };

    const decideApproval = async (approval: AgentPendingApproval, decision: "accept" | "acceptForSession" | "decline") => {
        const current = useAgentStore.getState();
        const pending = current.pendingApprovals.find((item) => item.requestId === approval.requestId);
        if (!pending || pending.deciding) return;
        setAgentState({ pendingApprovals: current.pendingApprovals.map((item) => item.requestId === approval.requestId ? { ...item, deciding: decision } : item), activity: rt("submittingApproval") });
        try {
            await postCodexApproval(endpoint, token, approval.requestId, decision);
            const latest = useAgentStore.getState();
            if (latest.pendingApprovals.some((item) => item.requestId === approval.requestId)) setAgentState({ activity: rt("waitingCodexApproval") });
        } catch (error) {
            const latest = useAgentStore.getState();
            const expired = error instanceof Error && error.message.includes("审批请求已失效");
            const resolved = expired || !latest.pendingApprovals.some((item) => item.requestId === approval.requestId);
            const pendingApprovals = resolved
                ? latest.pendingApprovals.filter((item) => item.requestId !== approval.requestId)
                : latest.pendingApprovals.map((item) => item.requestId === approval.requestId ? { ...item, deciding: undefined } : item);
            setAgentState({ pendingApprovals, activity: approvalActivity(pendingApprovals, latest.waiting, latest.activity) });
            if (resolved) return;
            addEventLog(rt("approvalFailed"), error);
            message.error(error instanceof Error ? error.message : rt("approvalFailed"));
        }
    };

    // ask_user 提问卡的提交/跳过：走应答端点。收卡与留痕只由先到的一方做（本端成功回调 vs agent_ask_resolved 事件），避免重复。
    const submitAsk = async (ask: AgentPendingAsk, body: Record<string, unknown>) => {
        if (askSubmittingId) return;
        setAskSubmittingId(ask.askId);
        try {
            await postAskAnswer(endpoint, token, ask.askId, body);
            const current = useAgentStore.getState();
            if (current.pendingAsks.some((item) => item.askId === ask.askId)) {
                setAgentState({ pendingAsks: current.pendingAsks.filter((item) => item.askId !== ask.askId) });
                addMessage({ role: "system", text: rt(body.cancel === true ? "askSkipped" : "askAnswered") });
            }
        } catch (error) {
            if (error instanceof AgentApiError && error.status === 409) {
                // 提问已在服务端收尾（已答/已跳过/已超时）：静默收卡，痕迹由 resolved 事件统一留。
                const current = useAgentStore.getState();
                if (current.pendingAsks.some((item) => item.askId === ask.askId)) setAgentState({ pendingAsks: current.pendingAsks.filter((item) => item.askId !== ask.askId) });
                return;
            }
            // 400 应答不合法：卡片保留可改，服务端原文直接提示。
            message.error(error instanceof Error ? error.message : String(error));
        } finally {
            setAskSubmittingId("");
        }
    };
    const cancelAsk = (ask: AgentPendingAsk) => void submitAsk(ask, { cancel: true });

    const decideApprovalRef = useRef(decideApproval);
    useEffect(() => {
        decideApprovalRef.current = decideApproval;
    });
    // 内置 / Claude 运行时在「本会话自动 / 始终自动」下不再逐个弹卡：待审批项一出现就自动通过（decideApproval 内部用 deciding 防重）。
    // 例外：定稿强确认（approvalKind === "finalized"，删除/覆盖已定稿节点）绕过审批模式，永远等用户人工点卡决定。
    useEffect(() => {
        if (runtime === "codex" || permissionMode === "request") return;
        pendingApprovals.forEach((approval) => {
            if (approval.approvalKind === "finalized") return;
            if (!approval.deciding) void decideApprovalRef.current(approval, "acceptForSession");
        });
    }, [pendingApprovals, runtime, permissionMode]);

    const changePermissionMode = (nextMode: AgentPermissionMode) => {
        // Claude 与内置同款：权限模式只管生图审批（本会话自动不落盘、确认弹窗用生图口径）；Codex 才是它自己的权限体系。
        const native = runtime !== "codex";
        const apply = () => {
            // 内置运行时的「本会话自动」只在当前会话生效，不写入本地存储，重启后回落到每次询问。
            if (!(native && nextMode === "automatic")) localStorage.setItem("canvas-agent-permission-mode", nextMode);
            setAgentState({ permissionMode: nextMode });
        };
        if (nextMode !== "full") return apply();
        modal.confirm({
            title: rt(native ? "enableGenerationAuto" : "enableFullAccess"),
            content: rt(native ? "generationAutoDescription" : "fullAccessDescription"),
            okText: rt(native ? "generationAutoAction" : "enableFullAccessAction"),
            okType: "danger",
            cancelText: t("common.cancel"),
            onOk: apply,
        });
    };

    const toggleAgentConnection = async ({ silent = false }: { silent?: boolean } = {}) => {
        if (enabled) {
            if (useAgentStore.getState().runtime !== "codex") {
                // 批 A：内置 / Claude 模式手动断开只断传输——会话指针与消息列表保留，重连后自动接回同一会话。
                // 清会话只保留给「新对话」与「删除会话」两个显式动作，不再顺手发生在断开里。
                pendingToolRef.current = null;
                setAgentState({ enabled: false, connected: false, activity: rt("offline"), connectError: "", waiting: false, sending: false, pendingTool: null, pendingApprovals: [] });
                return;
            }
            clearAgentSession({ enabled: false, connected: false, activity: rt("offline"), connectError: "" });
            return;
        }
        const urlToken = searchParams.get("agentToken") || "";
        const urlEndpoint = searchParams.get("agentUrl") || "";
        const discovered = urlToken ? null : await discoverAgentConfig(endpoint || DEFAULT_AGENT_URL);
        const nextEndpoint = (urlEndpoint || discovered?.url || endpoint || DEFAULT_AGENT_URL).trim().replace(/\/$/, "");
        const nextToken = (urlToken || token.trim() || discovered?.token || "").trim();
        if (!nextEndpoint) {
            const text = rt("addressRequired");
            if (!silent) {
                setAgentState({ connectError: text });
                if (!headless) message.warning(text);
            }
            return;
        }
        if (!nextToken) {
            const text = rt("agentNotFound");
            if (!silent) {
                setAgentState({ connectError: text });
                if (!headless) message.warning(text);
            }
            return;
        }
        try {
            const parsed = new URL(nextEndpoint);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("invalid protocol");
        } catch {
            const text = rt("invalidAddress");
            if (!silent) {
                setAgentState({ connectError: text });
                if (!headless) message.warning(text);
            }
            return;
        }
        errorLoggedRef.current = false;
        setAgentState({ url: nextEndpoint, token: nextToken, enabled: true, connected: false, silentConnect: silent, fragmentBootstrap: false, activity: rt("connecting"), connectError: "", activeTab: "setup" });
    };

    useLayoutEffect(() => {
        const bootstrap = readAgentUrlBootstrap(hash);
        if (!bootstrap) return;
        navigate(`${window.location.pathname}${window.location.search}${bootstrap.remainingHash}`, { replace: true });
        if (!bootstrap.url || !bootstrap.token) {
            setAgentState({ fragmentBootstrap: false, activeTab: "setup", connectError: rt(!bootstrap.url ? "addressRequired" : "agentNotFound") });
            useAgentStore.getState().openPanel();
            return;
        }
        try {
            const parsed = new URL(bootstrap.url);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("invalid protocol");
        } catch {
            setAgentState({ fragmentBootstrap: false, activeTab: "setup", connectError: rt("invalidAddress") });
            useAgentStore.getState().openPanel();
            return;
        }
        errorLoggedRef.current = false;
        setAgentState({ url: bootstrap.url.replace(/\/$/, ""), token: bootstrap.token, enabled: true, connected: false, silentConnect: true, fragmentBootstrap: true, confirmTools: false, activity: rt("connecting"), connectError: "", activeTab: "setup" });
    }, [hash, navigate, setAgentState]);

    useEffect(() => {
        if (urlAgentAutoConnect && confirmTools) setAgentState({ confirmTools: false });
    }, [confirmTools, setAgentState, urlAgentAutoConnect]);

    // 切换运行时直接清空忙时队列（不弹确认框）：队列条目绑定入队时的运行时与会话，换了运行时无法重放；
    // 一句话工作流切到内置运行时同理。清空是刻意的轻处理——队列区本就可见，用户切走即视为放弃未发条目。
    const prevRuntimeRef = useRef(runtime);
    useEffect(() => {
        if (prevRuntimeRef.current === runtime) return;
        prevRuntimeRef.current = runtime;
        setAgentState({ messageQueue: emptyAgentMessageQueue() });
    }, [runtime, setAgentState]);

    useEffect(() => {
        if ((!autoConnect && !urlAgentAutoConnect) || autoConnectRef.current || enabled || connected) return;
        autoConnectRef.current = true;
        void toggleAgentConnection({ silent: true });
    }, [autoConnect, connected, enabled, urlAgentAutoConnect]);

    function clearAgentSession(patch: Parameters<typeof setAgentState>[0] = {}) {
        setNativeConversationId("");
        setClaudeConversationId("");
        // 通用 provider 只清当前运行时那一份指针（其他 provider 的会话不该被一次新对话连带清掉）。
        const currentRuntime = useAgentStore.getState().runtime;
        if (isGenericRuntime(currentRuntime)) setProviderConversationId(currentRuntime, "");
        setNativeModelValue("");
        setClaudeModel("");
        workflowSkillNameRef.current = "";
        loadThreadsSequenceRef.current += 1;
        threadMessagesRef.current.clear();
        authoritativeHistoryTurnsRef.current.clear();
        liveTurnKeysRef.current.clear();
        threadOperationRef.current = 0;
        setAgentState({
            messages: [],
            tokenUsage: null,
            threads: [],
            activeThreadId: "",
            activeTurnId: "",
            workspacePath: "",
            loadingThreads: false,
            waiting: false,
            sending: false,
            fragmentBootstrap: false,
            pendingTool: null,
            pendingApprovals: [],
            // 新对话/清会话即换上下文：忙时队列绑定旧会话，一并清空（不保留到新会话自动发）。
            messageQueue: emptyAgentMessageQueue(),
            conversation: { revision: 0, conversationId: "", threadId: "", status: "idle", mcpStatuses: {} },
            bootstrapStatus: null,
            mcpStartupStatuses: {},
            ...patch,
        });
        useAgentSkillStore.getState().reset();
        pendingToolRef.current = null;
    }

    const beginThreadOperation = () => {
        const operation = ++threadOperationSequenceRef.current;
        threadOperationRef.current = operation;
        setAgentState({ loadingThreads: true });
        return operation;
    };

    const finishThreadOperation = (operation: number) => {
        if (threadOperationRef.current !== operation) return;
        threadOperationRef.current = 0;
        setAgentState({ loadingThreads: false });
    };

    const startNewThread = async () => {
        const current = useAgentStore.getState();
        if (!current.connected || current.sending || current.waiting || current.loadingThreads || ["preparing", "running"].includes(current.conversation.status)) return;
        if (current.runtime !== "codex") {
            // 非 Codex 模式的新对话只是清空当前会话并换一个会话标识，不走 Codex 线程接口。
            clearAgentSession({ activeTab: "chat" });
            return;
        }
        setNativeConversationId(createId());
        const operation = beginThreadOperation();
        clearSkillSelection();
        setAgentState({ activeTab: "chat", activity: rt("creatingConversation") });
        try {
            const result = await fetchAgentJson<AgentWorkspaceResponse>(endpoint, token, "/agent/codex/threads/reset", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: clientIdRef.current, permissionMode }) });
            if (threadOperationRef.current !== operation) return;
            if (result.conversation) applyConversationState(result.conversation);
            setAgentState({ activeTab: "chat", activity: rt("newConversation") });
        } catch (error) {
            const state = agentErrorState(error);
            if (state) applyConversationState(state);
            addEventLog(rt("newConversationFailed"), error);
            message.error(error instanceof Error ? error.message : rt("newConversationFailed"));
            await loadThreads();
        } finally {
            finishThreadOperation(operation);
        }
    };

    const resumeThread = async (threadId: string) => {
        const current = useAgentStore.getState();
        if (!current.connected || !threadId || current.sending || current.waiting || current.loadingThreads || ["preparing", "running"].includes(current.conversation.status)) return;
        const operation = beginThreadOperation();
        try {
            const result = await fetchAgentJson<AgentThreadResponse>(endpoint, token, `/agent/codex/threads/${encodeURIComponent(threadId)}/resume`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ permissionMode, clientId: clientIdRef.current }) });
            if (result.conversation) applyConversationState(result.conversation);
            await loadThreads();
            if (useAgentStore.getState().activeThreadId === threadId) setAgentState({ activeTab: "chat", activity: rt("conversationResumed") });
        } catch (error) {
            const state = agentErrorState(error);
            if (state) applyConversationState(state);
            addEventLog(rt("resumeConversationFailed"), error);
            message.error(error instanceof Error ? error.message : rt("resumeConversationFailed"));
            await loadThreads();
        } finally {
            finishThreadOperation(operation);
        }
    };

    const deleteThreads = async (threadIds: string[]) => {
        if (!connected || !threadIds.length || sending || waiting || loadingThreads) return;
        const operation = beginThreadOperation();
        let deletedCount = 0;
        try {
            for (const threadId of new Set(threadIds)) {
                await fetchAgentJson(endpoint, token, `/agent/codex/threads/${encodeURIComponent(threadId)}/delete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: clientIdRef.current }) });
                threadMessagesRef.current.delete(threadId);
                deletedCount += 1;
            }
            await loadThreads();
            message.success(rt("recordsDeleted", { count: deletedCount }));
        } catch (error) {
            await loadThreads();
            addEventLog(rt("deleteConversationFailed"), error);
            message.error(error instanceof Error ? error.message : rt("deleteConversationFailed"));
        } finally {
            finishThreadOperation(operation);
        }
    };

    const confirmDeleteThreads = (threadIds: string[]) => {
        modal.confirm({
            title: rt("deleteConversations", { count: threadIds.length }),
            content: rt("deleteConversationsDescription"),
            okText: t("common.delete"),
            okType: "danger",
            cancelText: t("common.cancel"),
            onOk: () => deleteThreads(threadIds),
        });
    };

    const addMessage = (item: Omit<AgentChatItem, "id"> & { id?: string }) => {
        const text = normalizeText(item.text);
        if (!text && !item.attachments?.length) return;
        const current = useAgentStore.getState();
        const itemId = item.itemId || item.id || createId();
        const next = scopeChatItem({ ...item, id: item.id || itemId, itemId, text } as AgentChatItem, item.threadId ?? current.activeThreadId, item.turnId ?? current.activeTurnId);
        setAgentState({ messages: upsertAgentMessage(current.messages, next) });
    };

    const addEventLog = (title: string, text: unknown, raw?: unknown) => {
        const value = normalizeText(text) || title;
        const last = useAgentStore.getState().eventLogs.at(-1);
        if (last?.title === title && last.text === value) return;
        pushEventLog({ id: `${Date.now()}-${Math.random()}`, time: dayjs().format("YYYY-MM-DD HH:mm:ss"), title, text: value, raw });
    };

    const upsertActivityMessage = (item: AgentChatItem) => {
        setAgentState({ messages: upsertAgentMessage(useAgentStore.getState().messages, item) });
    };

    const appendActivityDelta = (event: AgentEventPayload) => {
        const item = event.item;
        if (!item?.id) return;
        const text = stringText(item.text) || stringText(item.delta);
        const isDelta = Boolean(stringText(item.delta));
        if (!text) return;
        if (item.type === "reasoning") {
            const scoped = scopeEventChatItem(event, activityDeltaFallback(item, text), "synthetic:reasoning");
            const current = useAgentStore.getState().messages.find((message) => message.id === scoped.id);
            const activityItems = { ...(current?.activityItems || {}) };
            const previous = activityItems[item.id] || "";
            activityItems[item.id] = isDelta ? `${previous === activityPlaceholder("reasoning") ? "" : previous}${text}` : text;
            upsertActivityMessage({ ...scoped, title: i18n.t("agent.events.reasoning"), text: reasoningActivityText(activityItems), activityItems, detail: activityDetail(current?.detail || scoped.detail, "reasoning", "inProgress") });
            return;
        }
        const scoped = scopeEventChatItem(event, activityDeltaFallback(item, text), item.id);
        const currentMessages = useAgentStore.getState().messages;
        const index = currentMessages.findIndex((message) => message.id === scoped.id);
        if (index < 0) {
            if (!text.trim()) return;
            upsertActivityMessage(scoped);
            return;
        }
        const current = currentMessages[index];
        if (item.type === "command_execution") {
            const detail = activityDetail(current.detail, "command", "inProgress");
            detail.output = isDelta ? `${stringText(detail.output)}${text}` : text;
            setAgentState({ messages: currentMessages.map((message, itemIndex) => itemIndex === index ? { ...message, detail } : message) });
            return;
        }
        const placeholder = activityPlaceholder(item.type);
        if (!text.trim() && current.text === placeholder) return;
        const nextText = isDelta ? `${current.text === placeholder ? "" : current.text}${text}` : mergeStreamText(current.text, text);
        setAgentState({ messages: currentMessages.map((message, itemIndex) => itemIndex === index ? { ...message, text: nextText, detail: { ...activityDetail(message.detail, activityKind(item.type), "inProgress") } } : message) });
    };

    const upsertEventActivity = (event: AgentEventPayload, item: Omit<AgentChatItem, "id">) => {
        const itemId = event.item?.id;
        if (!itemId) return;
        if (event.item?.type === "reasoning") {
            const scoped = scopeEventChatItem(event, { ...item, id: "synthetic:reasoning" }, "synthetic:reasoning");
            const current = useAgentStore.getState().messages.find((message) => message.id === scoped.id);
            const activityItems = { ...(current?.activityItems || {}) };
            const previous = activityItems[itemId] || "";
            const incoming = normalizeText(item.text);
            activityItems[itemId] = incoming === "已完成分析" && previous && previous !== activityPlaceholder("reasoning") ? previous : incoming;
            upsertActivityMessage({ ...scoped, title: i18n.t("agent.events.reasoning"), text: reasoningActivityText(activityItems, incoming), activityItems });
            return;
        }
        upsertActivityMessage(scopeEventChatItem(event, { ...item, id: itemId }, itemId));
    };

    const finishEmptyReasoningActivity = (event: AgentEventPayload) => {
        const itemId = event.item?.id;
        if (!itemId) return;
        const scopedId = scopeEventChatItem(event, { id: "synthetic:reasoning", role: "tool", text: "" }, "synthetic:reasoning").id;
        const currentMessages = useAgentStore.getState().messages;
        const index = currentMessages.findIndex((message) => message.id === scopedId);
        if (index < 0) return;
        const current = currentMessages[index];
        const activityItems = { ...(current.activityItems || {}) };
        delete activityItems[itemId];
        if (!Object.values(activityItems).some(isReasoningSummary)) {
            setAgentState({ messages: currentMessages.filter((_, itemIndex) => itemIndex !== index) });
            return;
        }
        setAgentState({ messages: currentMessages.map((message, itemIndex) => itemIndex === index ? { ...message, text: reasoningActivityText(activityItems), activityItems, detail: activityDetail(message.detail, "reasoning", "completed") } : message) });
    };

    const finishPlanActivity = (event: AgentEventPayload) => {
        const id = scopeEventChatItem(event, { id: "synthetic:plan", role: "tool", text: "" }, "synthetic:plan").id;
        const currentMessages = useAgentStore.getState().messages;
        const index = currentMessages.findIndex((message) => message.id === id);
        if (index < 0) return;
        const current = currentMessages[index];
        const detail = activityDetail(current.detail, "todo", turnPlanStatus(current.detail, event.status));
        setAgentState({ messages: currentMessages.map((message, itemIndex) => itemIndex === index ? { ...message, detail } : message) });
    };

    const showAgentError = (value: unknown, event?: AgentEventPayload, log = true) => {
        // 读码走统一口径：turn.completed 的码在 event.error.code，只读顶层会漏（PT-041 二轮）。
        const code = agentEventErrorCode(event);
        const error = agentErrorView(value, code);
        // 活动行与日志标题：有错误码标签时用标签，无码时维持「处理失败」逐字不变。
        const heading = agentErrorCodeLabel(code) || rt("processingFailed");
        const item = event
            ? scopeEventChatItem(event, { id: "synthetic:error", role: "error", title: error.title, text: error.text }, "synthetic:error")
            : scopeChatItem({ id: createId(), role: "error", title: error.title, text: error.text }, useAgentStore.getState().activeThreadId, useAgentStore.getState().activeTurnId);
        const state = useAgentStore.getState();
        const current = state.messages.find((message) => message.id === item.id);
        if (current && !normalizeText(value)) return;
        // 记录失败回合的用户消息 id，供错误条旁的「重新发送」定位原回合（取流里最后一条带 clientMessageId 的用户消息）。
        const failedUserMessage = [...state.messages].reverse().find((message) => message.role === "user" && message.clientMessageId);
        const nextItem = failedUserMessage ? { ...item, resendClientMessageId: failedUserMessage.clientMessageId } : item;
        // 不用 upsert 原地更新：错误条共用一个 id，原地更新会让它停在旧回合的位置，新回合失败时末尾看不到说明。
        setAgentState({ messages: appendAgentErrorMessage(state.messages, nextItem), activity: heading, pendingApprovals: [] });
        if (log) addEventLog(heading, error.text, value);
    };

    const handleAgentEvent = async (event: AgentEventPayload) => {
        if (event.type === "usage.updated") setAgentState({ tokenUsage: eventUsage(event) });
        const log = event.replayed ? null : formatAgentEventLog(event);
        const activity = formatAgentActivity(event);
        if (log) addEventLog(log.title, log.text);
        if (event.type === "turn.started" && (event.turnId || event.turn_id)) {
            const scope = eventScope(event);
            const current = useAgentStore.getState();
            if (!scope.threadId || !scope.turnId) return;
            liveTurnKeysRef.current.add(`${scope.threadId}\0${scope.turnId}`);
            setAgentState({ activeTurnId: scope.turnId, bootstrapStatus: null, mcpStartupStatuses: {}, messages: bindPendingTurnMessages(current.messages, scope.threadId, scope.turnId) });
        }
        if (event.type === "item.updated" && event.item?.type === "agent_message" && event.item.id) {
            const delta = stringText(event.item.delta);
            appendStreamText(event, delta || stringText(event.item.text), Boolean(delta));
            return;
        }
        if (event.type === "item.updated" && event.item) {
            appendActivityDelta(event);
            return;
        }
        if (event.type === "plan.updated" && event.turn_id) {
            const plan = formatAgentPlan(event);
            if (plan) upsertActivityMessage(scopeEventChatItem(event, { ...plan, id: "synthetic:plan" }, "synthetic:plan"));
            return;
        }
        if (event.type === "plan.detail") {
            const view = normalizePlanDetail(event.plan);
            if (!view) return;
            const scoped = scopeEventChatItem(event, { id: "synthetic:plan-detail", role: "tool", text: "" }, "synthetic:plan-detail");
            const current = useAgentStore.getState().messages.find((message) => message.id === scoped.id);
            const currentPlan = normalizePlanDetail(objectField(current?.detail, "plan"));
            // 多计划并存只渲染最新版本（同族按 version 取大者；不同族直接替换）。
            if (currentPlan && !isNewerPlan(currentPlan, view)) return;
            upsertActivityMessage({ ...scoped, title: view.title, text: view.title, detail: { kind: "plan-detail", plan: view } });
            return;
        }
        if (event.type === "item.completed" && event.item?.type === "error") {
            showAgentError(event.item.message, event, !event.replayed);
            return;
        }
        if (event.type === "item.completed" && event.item?.type === "agent_message" && event.item.id) {
            const scoped = scopeEventChatItem(event, { id: event.item.id, role: "assistant", title: eventAgentTitle(event), text: stringText(event.item.text) }, event.item.id);
            const currentMessages = useAgentStore.getState().messages;
            const index = currentMessages.findIndex((message) => message.id === scoped.id);
            if (index >= 0) {
                const text = stringText(event.item.text);
                setAgentState({ messages: currentMessages.map((message, itemIndex) => itemIndex === index ? { ...message, text: text || message.text, streamId: undefined } : message) });
                return;
            }
            addMessage(scoped);
            return;
        }
        if (event.type === "item.completed" && event.item?.type === "reasoning" && !activity) {
            finishEmptyReasoningActivity(event);
            return;
        }
        if (event.type === "item.completed" && !activity && event.item?.id && event.item.type === "plan") {
            const id = scopeEventChatItem(event, { id: event.item.id, role: "tool", text: "" }, event.item.id).id;
            setAgentState({ messages: useAgentStore.getState().messages.filter((item) => item.id !== id) });
            return;
        }
        if (!event.replayed && event.type === "item.completed" && event.item?.type === "image_generation" && event.item.id && event.sourceClientId === clientIdRef.current) {
            const generated = await importGeneratedImages(endpoint, token, event.item);
            if (generated.length) {
                const context = canvasContextRef.current;
                if (context) {
                    const right = Math.max(0, ...context.snapshot.nodes.map((node) => node.position.x + node.width)) + 80;
                    const ops = generated.map<CanvasAgentOp>((image, index) => {
                        const size = fitNodeSize(image.upload.width, image.upload.height);
                        return {
                            type: "add_node",
                            id: `image-${createId()}`,
                            nodeType: "image",
                            title: image.name,
                            position: { x: right + index * 40, y: index * 40 },
                            ...size,
                            metadata: imageMetadata(image.upload),
                        };
                    });
                    const result = context.applyOps(ops);
                    void postState(endpoint, token, clientIdRef.current, result);
                }
                addEventLog(rt("importGeneratedImages"), rt(context ? "addedToSourceCanvas" : "imageGenerated"));
            }
        }
        if (activity && event.item?.id) {
            upsertEventActivity(event, activity);
            return;
        }
        if (event.type === "turn.completed") {
            const scope = eventScope(event);
            if (scope.turnId) {
                finishPlanActivity(event);
                liveTurnKeysRef.current.add(`${scope.threadId}\0${scope.turnId}`);
            }
            const current = useAgentStore.getState();
            setAgentState({
                activeTurnId: current.activeTurnId === scope.turnId ? "" : current.activeTurnId,
                messages: current.messages.map((message) => message.threadId === scope.threadId && message.turnId === scope.turnId && message.streamId ? { ...message, streamId: undefined } : message),
            });
            if (useAgentStore.getState().runtime === "native") setAgentState({ sending: false, waiting: false });
            if (event.status === "failed") showAgentError(event.error?.message, event, !event.replayed);
        }
        const item = formatAgentEvent(event);
        if (item) addMessage(scopeEventChatItem(event, { ...item, id: event.item?.id || createId() }, event.item?.id || createId()));
    };

    const appendStreamText = (event: AgentEventPayload, text: string, isDelta = false) => {
        if (!text) return;
        const itemId = event.item?.id;
        if (!itemId) return;
        const scoped = scopeEventChatItem(event, { id: itemId, role: "assistant", title: eventAgentTitle(event), text, streamId: itemId }, itemId);
        const currentMessages = useAgentStore.getState().messages;
        const index = currentMessages.findIndex((message) => message.id === scoped.id);
        if (index < 0) {
            pushMessage(scoped);
            return;
        }
        setAgentState({ messages: currentMessages.map((message, itemIndex) => itemIndex === index ? { ...message, text: isDelta ? `${message.text}${text}` : mergeStreamText(message.text, text) } : message) });
    };

    // AG-1 批 2：计划卡的确认/重规划入口（面板侧动作，卡片本身只负责渲染与修订调用）。
    // 确认优先作答待确认的计划 ask 卡（native.ts 的 execute/hold 提问）；没有待确认提问时
    // 发一轮「按计划执行」消息走正常回合入口（服务端据此确认并开始执行）；忙时发不出去则把
    // 文案放回输入框，由用户手动发送，不静默丢弃。
    const planActions: AgentPlanCardActions = {
        onConfirm: (plan: AgentPlanView) => {
            const pending = useAgentStore.getState().pendingAsks.find((ask) => askQuestions(ask.spec).some((question) => question.options.some((option) => option.id === "execute")));
            if (pending) {
                void submitAsk(pending, { selected: ["execute"], otherText: "" });
                return;
            }
            const prompt = `按计划执行「${plan.title}」`;
            void sendNativePrompt(prompt, prompt, [], []).then((sent) => {
                if (!sent) setAgentState({ prompt });
            });
        },
        onReplan: (plan: AgentPlanView) => {
            const prompt = `请重新规划「${plan.title}」（原计划 v${plan.version}，意图 ${plan.intent || "create"}）。请先出一个新计划让我确认，不要直接执行。`;
            void sendNativePrompt(prompt, prompt, [], []).then((sent) => {
                if (!sent) setAgentState({ prompt });
            });
        },
    };

    const connectionStatus = t(connectError ? "agent.status.failed" : connected ? "agent.status.connected" : enabled ? "agent.status.connecting" : "agent.status.disconnected");
    const connectionStatusColor = connectError ? "#dc2626" : connected ? "#16a34a" : enabled ? "#d97706" : theme.node.muted;
    const content = (
        <>
            <AgentPanelTabs
                value={activeTab}
                theme={theme}
                leading={
                    <div className="flex items-center gap-1">
                        <span className="grid size-8 place-items-center">
                            <Bot className="size-4" />
                        </span>
                        <div className="hidden text-base font-semibold leading-5 @min-[560px]:block">Agent</div>
                        <Tooltip title={t("agent.panel.connectionSettings", { status: connectionStatus })} placement="bottom">
                            <Button size="small" type="text" className="!h-8 !w-8 !min-w-8 !px-0 @min-[560px]:!w-auto @min-[560px]:!min-w-0 @min-[560px]:!px-[7px]" aria-label={t("agent.panel.connectionSettingsLabel", { status: connectionStatus })} icon={<PlugZap className="size-3.5" style={{ color: connectionStatusColor }} />} onClick={() => setAgentState({ activeTab: "setup" })}>
                                <span className="hidden @min-[560px]:inline">{connectionStatus}</span>
                            </Button>
                        </Tooltip>
                    </div>
                }
                items={[
                    { value: "chat", label: t("agent.panel.chat"), icon: <MessageSquare className="size-3.5" /> },
                    { value: "history", label: t("agent.panel.history"), icon: <History className="size-3.5" />, count: runtime === "native" ? nativeConversations.length : runtime === "codex" ? threads.length : 0 },
                    { value: "memory", label: t("agent.panel.memory"), icon: <Brain className="size-3.5" /> },
                    { value: "skills", label: t("agent.panel.skills"), icon: <Sparkles className="size-3.5" />, count: skillCount },
                    { value: "log", label: t("agent.panel.logs"), icon: <Terminal className="size-3.5" />, count: eventLogs.length },
                ]}
                onChange={(activeTab) => {
                    setAgentState({ activeTab });
                    if (activeTab === "history") {
                        // Claude 没有服务端历史接口，历史页只给说明，不拉任何列表。
                        if (useAgentStore.getState().runtime === "native") void loadNativeConversations();
                        else if (useAgentStore.getState().runtime === "codex") void loadThreads();
                    }
                }}
                right={
                    <>
                        <Tooltip title={t("agent.history.newThread")} placement="bottom">
                            <Button size="small" type="text" className="!h-8 !w-8 !min-w-8 !px-0 @min-[560px]:!w-auto @min-[560px]:!min-w-0 @min-[560px]:!px-[7px]" aria-label={t("agent.history.newThread")} disabled={!connected || loadingThreads || sending || waiting || conversationBusy} icon={<Plus className="size-3.5" />} onClick={startNewThread}>
                                <span className="hidden @min-[560px]:inline">{t("agent.history.newThread")}</span>
                            </Button>
                        </Tooltip>
                        {/* 钉住停靠/取消钉住回浮层（UI 换新泳道 C） */}
                        <Tooltip title={panelPinned ? t("agent.panel.unpin", { defaultValue: "取消钉住，回到浮层" }) : t("agent.panel.pin", { defaultValue: "钉住停靠右侧" })}>
                            <Button
                                type="text"
                                shape="circle"
                                className="!h-8 !w-8 !min-w-8"
                                aria-label={panelPinned ? t("agent.panel.unpin", { defaultValue: "取消钉住，回到浮层" }) : t("agent.panel.pin", { defaultValue: "钉住停靠右侧" })}
                                aria-pressed={panelPinned}
                                style={{ color: panelPinned ? theme.node.text : theme.node.muted, background: panelPinned ? theme.toolbar.activeBg : undefined }}
                                icon={panelPinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
                                onClick={togglePanelPinned}
                            />
                        </Tooltip>
                        <Tooltip title={t("agent.panel.collapse")}>
                            <Button type="text" shape="circle" className="!h-8 !w-8 !min-w-8" aria-label={t("agent.panel.collapseLabel")} style={{ color: theme.node.muted }} icon={<PanelRightClose className="size-4" />} onClick={closePanel} />
                        </Tooltip>
                    </>
                }
            />

            {historyNotice ? (
                <div className="flex items-start gap-2 border-b px-3 py-2 text-[11px] leading-4" style={{ borderColor: theme.node.stroke, color: historyNotice === "degraded" ? "#dc2626" : theme.node.muted }}>
                    <TriangleAlert className="mt-px size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1">{t(historyNotice === "degraded" ? "agent.continuity.historyDegraded" : "agent.continuity.historyRestored")}</span>
                    <button type="button" aria-label={t("agent.continuity.dismiss")} className="shrink-0 transition hover:opacity-70" style={{ color: theme.node.muted }} onClick={() => setHistoryNotice(null)}>
                        <X className="size-3.5" />
                    </button>
                </div>
            ) : null}

            {activeTab === "setup" ? (
                <AgentConnectView
                    theme={theme}
                    url={url}
                    token={token}
                    enabled={enabled}
                    connected={connected}
                    activity={activity}
                    connectError={connectError}
                    runtime={runtime}
                    onRuntimeChange={(runtime) => {
                        localStorage.setItem("canvas-agent-runtime", runtime);
                        setAgentState({ runtime });
                    }}
                    onUrlChange={(url) => setAgentState({ url, connectError: "" })}
                    onTokenChange={(token) => setAgentState({ token, connectError: "" })}
                    onToggleEnabled={toggleAgentConnection}
                />
            ) : activeTab === "skills" ? (
                <AgentSkillsView clientId={clientIdRef.current} />
            ) : activeTab === "history" ? (
                runtime === "native" ? (
                    <AgentNativeHistoryView
                        theme={theme}
                        conversations={nativeConversations}
                        activeConversationId={nativeConversationId}
                        loading={loadingNativeConversations}
                        busy={sending || waiting}
                        connected={connected}
                        onRefresh={() => void loadNativeConversations()}
                        onNewConversation={() => void startNewThread()}
                        onResume={(conversationId) => void resumeNativeConversation(conversationId)}
                        onDelete={(conversationId) => void deleteNativeConversationById(conversationId)}
                    />
                ) : runtime !== "codex" ? (
                    // Claude 与通用 provider 都没有服务端历史接口：只给说明文案，不拉任何列表、不假装能恢复历史。
                    <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto p-4">
                        <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                            {t(runtime === "claude" ? "agent.history.claudeNote" : "agent.history.providerNote")}
                        </div>
                    </div>
                ) : (
                    <AgentHistoryView
                        theme={theme}
                        threads={threads}
                        activeThreadId={activeThreadId}
                        workspacePath={workspacePath}
                        loading={loadingThreads}
                        busy={sending || waiting || conversationBusy}
                        connected={connected}
                        onRefresh={() => void loadThreads()}
                        onNewThread={() => void startNewThread()}
                        onResumeThread={(threadId) => void resumeThread(threadId)}
                        onDeleteThreads={confirmDeleteThreads}
                    />
                )
            ) : activeTab === "memory" ? (
                <AgentProjectMemoryView theme={theme} endpoint={endpoint} token={token} connected={connected} />
            ) : activeTab === "log" ? (
                <AgentLogView
                    logs={eventLogs}
                    theme={theme}
                    context={{ endpoint, connected, enabled, activity, waiting, sending, messages: messageCount, pendingTool: pendingTool?.name }}
                    onClear={clearEventLogs}
                    onCopied={(text) => message.success(text)}
                    onCopyBlocked={(text) => message.warning(text)}
                />
            ) : (
                <>
                    <div className="flex items-center gap-2 px-4 pt-2 text-[11px]">
                        <span className="size-1.5 shrink-0 rounded-full border" style={{ borderColor: connected ? theme.node.text : theme.node.faint, background: connected ? theme.node.text : "transparent" }} />
                        <span className="min-w-0 truncate" style={{ color: theme.node.muted }}>{activity}</span>
                        <span className="ml-auto shrink-0" style={{ color: theme.node.muted }}>{runtime === "native" ? t("agent.runtimeSelect.native") : runtime === "claude" ? t("agent.runtimeSelect.claude") : runtime === "codex" ? t("agent.runtimeSelect.codex") : providerLabel(providers, runtime)}</span>
                    </div>
                    {agentCanUndo ? (
                        <div className="flex px-4 pt-1">
                            <button type="button" className="text-[11px] underline underline-offset-2 transition-opacity hover:opacity-70" style={{ color: theme.node.muted }} onClick={undoLastAgentTurn}>
                                {t("agent.panel.undoTurnOps")}
                            </button>
                        </div>
                    ) : null}
                    <AgentChatTimeline theme={theme} runtime={runtime} pendingTool={pendingTool} pendingApprovals={pendingApprovals} pendingAsks={pendingAsks} askSubmittingId={askSubmittingId} sending={sending} waiting={waiting} onRejectTool={rejectPendingTool} onApproveTool={approvePendingTool} onApprovalDecision={decideApproval} onAskSubmit={submitAsk} onAskCancel={cancelAsk} onSuggestion={(suggested) => setAgentState({ prompt: suggested })} onWorkflow={(id) => { const workflow = AGENT_WORKFLOWS.find((item) => item.id === id); if (workflow) startWorkflow(workflow); }} onOpenSkills={() => setAgentState({ activeTab: "skills" })} planActions={planActions} nativeTurnActions={runtime === "native" && nativeConversationId ? { disabled: sending || waiting || conversationBusy, onRegenerate: regenerateNativeTurn, onEdit: editNativeTurn, onDelete: deleteNativeTurn, onFork: forkNativeTurn, onResendError: resendFailedNativeTurn } : undefined} />
                    <AgentTaskProgress theme={theme} busy={sending || waiting} />
                    {tokenUsage ? <AgentUsageBar usage={tokenUsage} theme={theme} /> : null}
                    <ComposerChipRow
                        theme={theme}
                        creationMode={creationMode}
                        onCreationModeChange={(mode) => {
                            localStorage.setItem("canvas-agent-creation-mode", mode);
                            setAgentState({ creationMode: mode });
                        }}
                        onStartWorkflow={startWorkflow}
                    />
                    {runtime === "native" && nativeVision && !nativeVision.vision && (attachments.length > 0 || canvasReferences.length > 0) ? (
                        <div className="flex flex-wrap items-center gap-2 px-3 pb-1.5 text-[11px]" style={{ color: theme.node.muted }}>
                            <span>{t("agent.nativeModel.noVisionWarning", { model: effectiveNativeModelName })}</span>
                            {firstVisionModelOption ? (
                                <button type="button" className="underline" style={{ color: theme.node.text }} onClick={() => setNativeModelValue(firstVisionModelOption.value)}>
                                    {t("agent.nativeModel.switchTo", { model: firstVisionModelOption.name })}
                                </button>
                            ) : null}
                        </div>
                    ) : null}
                    {messageQueue.items.length ? (
                        <div className="mx-3 mb-1.5 rounded-xl border px-2.5 py-2" style={{ borderColor: theme.node.stroke }}>
                            <div className="flex items-center gap-2 text-[11px]" style={{ color: theme.node.muted }}>
                                <span className="font-medium" style={{ color: theme.node.text }}>{rt("queueTitle", { count: messageQueue.items.length })}</span>
                                {messageQueue.contextChanged ? (
                                    <span className="min-w-0 flex-1 leading-4">{rt("queueContextChanged")}</span>
                                ) : messageQueue.paused ? (
                                    <>
                                        <span>{rt("queuePaused")}</span>
                                        <button type="button" className="ml-auto flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 transition hover:bg-black/5 dark:hover:bg-white/10" style={{ borderColor: theme.node.stroke, color: theme.node.text }} onClick={resumeQueue}>
                                            <Play className="size-3" />
                                            {rt("queueResume")}
                                        </button>
                                    </>
                                ) : (
                                    <span>{rt("queueWaiting")}</span>
                                )}
                            </div>
                            <div className="mt-1.5 flex flex-col gap-1">
                                {messageQueue.items.map((entry) => (
                                    <div key={entry.id} className="flex items-center gap-1.5 text-xs">
                                        <span className="min-w-0 flex-1 truncate" style={{ color: theme.node.text }} title={entry.rawPrompt}>
                                            {compactText(entry.rawPrompt.trim()) || (entry.files.length ? rt("attachmentCount", { count: entry.files.length }) : entry.canvasReferences.length ? rt("canvasReferenceCount", { count: entry.canvasReferences.length }) : rt("attachmentsOnly"))}
                                        </span>
                                        {entry.failed ? (
                                            <span className="flex shrink-0 items-center gap-0.5 text-[11px]" style={{ color: theme.node.muted }}>
                                                <TriangleAlert className="size-3" />
                                                {rt("sendFailed")}
                                            </span>
                                        ) : null}
                                        <button type="button" className="shrink-0 rounded-full px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.text }} onClick={() => sendQueuedNow(entry.id)}>
                                            {rt("queueSendNow")}
                                        </button>
                                        <button type="button" className="flex size-5 shrink-0 items-center justify-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.muted }} aria-label={rt("queueRemove")} onClick={() => removeQueuedEntry(entry.id)}>
                                            <X className="size-3" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : null}
                    <AgentChatComposer
                        prompt={prompt}
                        attachments={attachments.map((attachment) => agentAttachmentToChatAttachment(attachment, endpoint, token))}
                        disabled={runtime === "codex" ? !connected || !conversationReady || loadingThreads : !connected}
                        sending={sending || waiting}
                        placeholder={!connected
                            ? t("agent.panel.offlinePlaceholder")
                            : runtime === "native"
                                ? t("agent.panel.nativePlaceholder")
                                : runtime === "claude"
                                    ? t("agent.panel.claudePlaceholder")
                                    : isGenericRuntime(runtime)
                                        ? t("agent.panel.providerPlaceholder")
                                        : conversation.status === "idle" || conversation.status === "preparing"
                                        ? t("agent.panel.mcpInitializing")
                                        : conversation.status === "failed"
                                            ? t("agent.panel.initFailed")
                                            : t("agent.panel.placeholder")}
                        theme={theme}
                        onPromptChange={(prompt) => setAgentState({ prompt })}
                        onSubmit={sendPrompt}
                        onStop={runtime === "native" ? stopNativeTurn : runtime === "claude" ? stopClaudeTurn : isGenericRuntime(runtime) ? () => void stopProviderTurn(runtime) : stopTurn}
                        onAddFiles={addAttachments}
                        onRemoveAttachment={removeAttachment}
                        confirmTools={confirmTools}
                        onConfirmToolsChange={(confirmTools) => setAgentState({ confirmTools })}
                        permissionMode={permissionMode}
                        onPermissionModeChange={changePermissionMode}
                        permissionVariant={runtime === "codex" ? "codex" : "generation"}
                        models={runtime === "codex" ? models : []}
                        model={model}
                        reasoningEffort={reasoningEffort}
                        onModelChange={(model) => {
                            const selected = models.find((item) => item.model === model);
                            if (!selected) return;
                            const effort = selected.defaultReasoningEffort || selected.supportedReasoningEfforts[0]?.reasoningEffort;
                            localStorage.setItem("canvas-agent-model", model);
                            if (effort) localStorage.setItem("canvas-agent-reasoning-effort", effort);
                            setAgentState({ model, ...(effort ? { reasoningEffort: effort } : {}) });
                        }}
                        onReasoningEffortChange={(reasoningEffort) => {
                            localStorage.setItem("canvas-agent-reasoning-effort", reasoningEffort);
                            setAgentState({ reasoningEffort });
                        }}
                        left={
                            runtime === "native" ? (
                                <span className="flex min-w-0 items-center gap-1.5">
                                    <Select value={effectiveNativeModelValue} onValueChange={setNativeModelValue}>
                                        <SelectTrigger
                                            hideChevron
                                            className="h-9 w-9 min-w-9 justify-center gap-0 rounded-full border-0 bg-transparent px-0 text-xs font-medium shadow-none hover:bg-black/5 focus:ring-0 @min-[520px]:w-auto @min-[520px]:max-w-44 @min-[520px]:justify-start @min-[520px]:gap-1.5 @min-[520px]:px-2.5 dark:bg-transparent dark:hover:bg-white/10"
                                            style={{ color: theme.node.text }}
                                            aria-label={t("agent.nativeModel.label")}
                                        >
                                            <Cpu className="size-3.5 shrink-0 opacity-70" />
                                            <span className="hidden min-w-0 flex-1 truncate text-left @min-[520px]:inline">{effectiveNativeModelName}</span>
                                            <ChevronUp className="hidden size-3 opacity-50 @min-[520px]:block" />
                                        </SelectTrigger>
                                        <SelectContent data-canvas-no-zoom position="popper" side="top" align="start" sideOffset={6} className="z-[1200] w-64 rounded-xl border border-border/70 bg-popover p-1 shadow-xl">
                                            {!effectiveNativeModelValue || nativeTextModelOptions.some((option) => option.value === effectiveNativeModelValue) ? null : <SelectItem value={effectiveNativeModelValue}>{effectiveNativeModelName}</SelectItem>}
                                            {nativeTextModelOptions.map((option) => (
                                                <SelectItem key={option.value} value={option.value} disabled={option.missing}>
                                                    {option.name}
                                                    {agentModelCapabilitySuffix(option.name, option.vision)}
                                                    {nativeTextModelOptions.some((other) => other.name === option.name && other.value !== option.value) ? ` · ${option.channelName}` : ""}
                                                    {option.missing ? ` · ${t("config.customModels.missingTag")}` : ""}
                                                </SelectItem>
                                            ))}
                                            <ModelSyncFooter />
                                        </SelectContent>
                                    </Select>
                                    {nativeVision ? (
                                        <span className="hidden shrink-0 text-[11px] @min-[520px]:inline" style={{ color: theme.node.muted }}>
                                            {nativeVision.vision ? (nativeVision.source === "heuristic" ? t("agent.nativeModel.visionHeuristic") : t("agent.nativeModel.visionYes")) : t("agent.nativeModel.visionNo")}
                                        </span>
                                    ) : null}
                                    {attachments.length ? (
                                        <span className="hidden text-[11px] @min-[660px]:inline" style={{ color: theme.node.muted }}>
                                            {formatBytes(attachmentPayloadBytes(attachments))} / 30MB
                                        </span>
                                    ) : null}
                                </span>
                            ) : runtime === "claude" ? (
                                <span className="flex min-w-0 items-center gap-1.5">
                                    <Select value={claudeModel || "default"} onValueChange={(value) => setClaudeModel(value === "default" ? "" : value)}>
                                        <SelectTrigger
                                            hideChevron
                                            className="h-9 w-9 min-w-9 justify-center gap-0 rounded-full border-0 bg-transparent px-0 text-xs font-medium shadow-none hover:bg-black/5 focus:ring-0 @min-[520px]:w-auto @min-[520px]:max-w-44 @min-[520px]:justify-start @min-[520px]:gap-1.5 @min-[520px]:px-2.5 dark:bg-transparent dark:hover:bg-white/10"
                                            style={{ color: theme.node.text }}
                                            aria-label={t("agent.claudeModel.label")}
                                        >
                                            <Cpu className="size-3.5 shrink-0 opacity-70" />
                                            <span className="hidden min-w-0 flex-1 truncate text-left @min-[520px]:inline">{claudeModel ? claudeModel[0].toUpperCase() + claudeModel.slice(1) : t("agent.claudeModel.default")}</span>
                                            <ChevronUp className="hidden size-3 opacity-50 @min-[520px]:block" />
                                        </SelectTrigger>
                                        <SelectContent data-canvas-no-zoom position="popper" side="top" align="start" sideOffset={6} className="z-[1200] w-64 rounded-xl border border-border/70 bg-popover p-1 shadow-xl">
                                            <SelectItem value="default">{t("agent.claudeModel.default")}</SelectItem>
                                            <SelectItem value="sonnet">Sonnet</SelectItem>
                                            <SelectItem value="opus">Opus</SelectItem>
                                            <SelectItem value="haiku">Haiku</SelectItem>
                                        </SelectContent>
                                    </Select>
                                    {attachments.length ? (
                                        <span className="hidden text-[11px] @min-[660px]:inline" style={{ color: theme.node.muted }}>
                                            {formatBytes(attachmentPayloadBytes(attachments))} / 30MB
                                        </span>
                                    ) : null}
                                </span>
                            ) : isGenericRuntime(runtime) ? (
                                <span className="flex min-w-0 items-center gap-1.5">
                                    <Select value={genericModelSelectValue} onValueChange={(value) => setProviderModel(runtime, value === "default" ? "" : value)}>
                                        <SelectTrigger
                                            hideChevron
                                            className="h-9 w-9 min-w-9 justify-center gap-0 rounded-full border-0 bg-transparent px-0 text-xs font-medium shadow-none hover:bg-black/5 focus:ring-0 @min-[520px]:w-auto @min-[520px]:max-w-44 @min-[520px]:justify-start @min-[520px]:gap-1.5 @min-[520px]:px-2.5 dark:bg-transparent dark:hover:bg-white/10"
                                            style={{ color: theme.node.text }}
                                            aria-label={t("agent.providerModel.label")}
                                        >
                                            <Cpu className="size-3.5 shrink-0 opacity-70" />
                                            <span className="hidden min-w-0 flex-1 truncate text-left @min-[520px]:inline">{genericModelSelectValue === "default" ? t("agent.providerModel.default") : genericModelSelectValue}</span>
                                            <ChevronUp className="hidden size-3 opacity-50 @min-[520px]:block" />
                                        </SelectTrigger>
                                        <SelectContent data-canvas-no-zoom position="popper" side="top" align="start" sideOffset={6} className="z-[1200] w-64 rounded-xl border border-border/70 bg-popover p-1 shadow-xl">
                                            <SelectItem value="default">{t("agent.providerModel.default")}</SelectItem>
                                            {genericModelSelectValue !== "default" && !genericProviderModels.includes(genericModelSelectValue) ? <SelectItem value={genericModelSelectValue}>{genericModelSelectValue}</SelectItem> : null}
                                            {genericProviderModels.map((modelName) => (
                                                <SelectItem key={modelName} value={modelName}>{modelName}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    {attachments.length ? (
                                        <span className="hidden text-[11px] @min-[660px]:inline" style={{ color: theme.node.muted }}>
                                            {formatBytes(attachmentPayloadBytes(attachments))} / 30MB
                                        </span>
                                    ) : null}
                                </span>
                            ) : attachments.length ? (
                                <span className="hidden text-[11px] @min-[660px]:inline" style={{ color: theme.node.muted }}>
                                    {formatBytes(attachmentPayloadBytes(attachments))} / 30MB
                                </span>
                            ) : null
                        }
                    />
                </>
            )}
        </>
    );

    if (headless) return null;
    return embedded ? content : null;
}

/**
 * 输入框上方只留一行 chip：创作模式在前、一句话工作流在后，中间一条细分隔线。
 * 不换行、横向可滚动——定稿预览就是一行，早期分成两组带标签各占一行（窄面板下
 * 模式组还要折成两行）把输入区上方堆得太挤。分组标签随之去掉，chip 本身自带文字。
 */
function ComposerChipRow({
    theme,
    creationMode,
    onCreationModeChange,
    onStartWorkflow,
}: {
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    creationMode: AgentCreationMode;
    onCreationModeChange: (mode: AgentCreationMode) => void;
    onStartWorkflow: (workflow: (typeof AGENT_WORKFLOWS)[number]) => void;
}) {
    const { t } = useTranslation();
    const workflowIcons: Record<string, typeof ShoppingBag> = { ecommerce: ShoppingBag, storyboard: Clapperboard };
    return (
        <div className="flex items-center gap-1 overflow-x-auto px-3 pb-0.5 pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {AGENT_CREATION_MODES.map((mode) => {
                const selected = mode.value === creationMode;
                return (
                    <button
                        key={mode.value}
                        type="button"
                        aria-pressed={selected}
                        className={`h-7 shrink-0 rounded-full border px-2.5 text-xs leading-none transition hover:bg-black/5 dark:hover:bg-white/10 ${selected ? "font-medium" : ""}`}
                        style={{ borderColor: selected ? theme.node.text : theme.node.stroke, color: selected ? theme.node.text : theme.node.muted }}
                        onClick={() => onCreationModeChange(mode.value)}
                    >
                        {t(mode.labelKey)}
                    </button>
                );
            })}
            <span className="mx-1 h-4 w-px shrink-0" style={{ background: theme.node.stroke }} />
            {AGENT_WORKFLOWS.map((workflow) => {
                const Icon = workflowIcons[workflow.id] || Sparkles;
                return (
                    <button
                        key={workflow.id}
                        type="button"
                        className="flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs leading-none transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ borderColor: theme.node.stroke, color: theme.node.muted }}
                        onClick={() => onStartWorkflow(workflow)}
                    >
                        <Icon className="size-3" />
                        {t(workflow.labelKey)}
                    </button>
                );
            })}
        </div>
    );
}

function acquireAgentClientId() {
    const scope = globalThis as AgentClientGlobal;
    scope.__infiniteCanvasAgentClientIdPromise ||= (async () => {
        const storedClientId = readAgentClientId();
        let clientId = storedClientId || randomId();
        if (!navigator.locks) {
            if (!storedClientId) saveAgentClientId(clientId);
            return clientId;
        }
        while (true) {
            const acquired = await new Promise<boolean>((resolve, reject) => {
                void navigator.locks.request(`xhcy-canvas-agent:${clientId}`, { ifAvailable: true }, async (lock) => {
                    if (!lock) return resolve(false);
                    resolve(true);
                    await new Promise<void>(() => undefined);
                }).catch(reject);
            });
            if (acquired) {
                saveAgentClientId(clientId);
                return clientId;
            }
            clientId = randomId();
        }
    })().catch(() => {
        const clientId = randomId();
        saveAgentClientId(clientId);
        return clientId;
    });
    return scope.__infiniteCanvasAgentClientIdPromise;
}

function readAgentClientId() {
    try {
        return sessionStorage.getItem("canvas-agent-client-id") || "";
    } catch {
        return "";
    }
}

function saveAgentClientId(clientId: string) {
    try {
        sessionStorage.setItem("canvas-agent-client-id", clientId);
    } catch {
        // The in-memory identity still keeps request ownership consistent within the current page session.
    }
}

function eventAgentTitle(event: AgentEventPayload) {
    if (event.agent === "native") return i18n.t("agent.runtimeSelect.native");
    if (event.agent === "claude") return i18n.t("agent.runtimeSelect.claude");
    if (!event.agent || event.agent === "codex") return "Codex";
    // 通用 provider：标题用 diagnostics 里的 label，诊断未加载时回退事件自带的 id。
    return providerLabel(useAgentStore.getState().providers, event.agent);
}

function eventScope(event: AgentEventPayload) {
    return {
        threadId: event.threadId || event.thread_id || "",
        turnId: event.turnId || event.turn_id || "",
    };
}

function scopeEventChatItem(event: AgentEventPayload, item: AgentChatItem, itemId: string) {
    const scope = eventScope(event);
    return scopeChatItem({ ...item, itemId }, scope.threadId, scope.turnId);
}

function approvalActivity(pendingApprovals: AgentPendingApproval[], waiting: boolean, fallback: string) {
    if (pendingApprovals.length) return rt("awaitingApproval");
    return waiting ? rt("codexRunning") : fallback;
}

async function attachmentNodeOps(endpoint: string, token: string, clientId: string, value: unknown): Promise<CanvasAgentOp[]> {
    const nodes = Array.isArray(value) ? value : [];
    if (!nodes.length) throw new Error(rt("noImageAttachments"));
    return await Promise.all(
        nodes.map(async (value) => {
            const item = value as { id?: unknown; attachmentId?: unknown; title?: unknown; position?: unknown };
            const id = String(item.id || "");
            const attachmentId = String(item.attachmentId || "");
            if (!id || !attachmentId) throw new Error(rt("invalidAttachmentNode"));
            const res = await fetch(`${endpoint}/agent/attachments/${encodeURIComponent(attachmentId)}?token=${encodeURIComponent(token)}&clientId=${encodeURIComponent(clientId)}`);
            if (!res.ok) {
                const body = (await res.json().catch(() => null)) as { error?: string } | null;
                throw new Error(body?.error || rt("attachmentReadFailed"));
            }
            const image = await uploadImage(await res.blob());
            const size = fitNodeSize(image.width, image.height);
            const position = item.position && typeof item.position === "object" ? (item.position as { x?: unknown; y?: unknown }) : {};
            return {
                type: "add_node" as const,
                id,
                nodeType: "image" as const,
                title: String(item.title || rt("referenceImage")),
                position: { x: Number(position.x) || 0, y: Number(position.y) || 0 },
                width: size.width,
                height: size.height,
                metadata: imageMetadata(image),
            };
        }),
    );
}

function createId() {
    return randomId();
}

async function createMessageAttachmentMetadata(item: AgentAttachment) {
    const url = Math.max(item.width, item.height) > MESSAGE_PREVIEW_LONG_EDGE || item.dataUrl.length > MESSAGE_PREVIEW_MAX_LENGTH
        ? await upscaleDataUrl(item.dataUrl, { targetLongEdge: MESSAGE_PREVIEW_LONG_EDGE, algorithm: "high" })
        : item.dataUrl;
    return { id: item.id, name: item.name, type: item.type, size: item.size, width: item.width, height: item.height, url };
}

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}

async function importGeneratedImages(endpoint: string, token: string, item: AgentEventItem) {
    const sources = Array.from(generatedImageSources(item));
    return await Promise.all(
        sources.map(async (source, index) => {
            const response = source.startsWith("data:image/")
                ? await fetch(source)
                : await fetch(`${endpoint}/agent/local-image?token=${encodeURIComponent(token)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: source }) });
            if (!response.ok) throw new Error(rt("generatedImageReadFailed"));
            const blob = await response.blob();
            const upload = await uploadImage(blob);
            const dataUrl = await readDataUrl(blob);
            const name = source.startsWith("/") ? source.split("/").at(-1) || rt("generatedImageName", { index: index + 1 }) : rt("generatedImageName", { index: index + 1 });
            return { upload, name, attachment: { id: createId(), name, type: blob.type || upload.mimeType, size: blob.size, width: upload.width, height: upload.height, url: upload.url, dataUrl } };
        }),
    );
}

function generatedImageSources(value: unknown, result = new Set<string>()) {
    if (typeof value === "string") {
        if (value.startsWith("data:image/") || (/^\/.+\.(?:avif|gif|jpe?g|png|webp)$/i.test(value) && !value.includes("\n"))) result.add(value);
        return result;
    }
    if (Array.isArray(value)) value.forEach((item) => generatedImageSources(item, result));
    else if (value && typeof value === "object") Object.values(value).forEach((item) => generatedImageSources(item, result));
    return result;
}

function readDataUrl(file: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(reader.error || new Error(rt("imageReadFailed")));
        reader.readAsDataURL(file);
    });
}

function delay(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
