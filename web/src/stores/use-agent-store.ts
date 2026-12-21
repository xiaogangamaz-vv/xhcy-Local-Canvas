import { create } from "zustand";
import i18n from "@/i18n";

import type { CanvasAgentOp, CanvasAgentSnapshot } from "@/lib/canvas/canvas-agent-ops";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";

export type AgentChatRole = "user" | "assistant" | "system" | "tool" | "error";
export type AgentAttachment = { id: string; name: string; type: string; size: number; width: number; height: number; url: string; dataUrl: string };
export type AgentMessageAttachment = Pick<AgentAttachment, "id" | "name" | "url"> & Partial<Pick<AgentAttachment, "type" | "size" | "width" | "height" | "dataUrl">>;
export type AgentCanvasReference = Pick<CanvasResourceReference, "nodeId" | "label" | "title" | "kind" | "previewUrl" | "text">;
export type AgentSkillReference = { name: string; path: string; displayName?: string };
export type AgentChatItem = { id: string; itemId?: string; clientMessageId?: string; threadId?: string; turnId?: string; role: AgentChatRole; title?: string; text: string; meta?: string; detail?: unknown; attachments?: AgentMessageAttachment[]; canvasReferences?: AgentCanvasReference[]; skill?: AgentSkillReference; streamId?: string; activityItems?: Record<string, string>; /** 失败说明条专用：所跟随的那条用户消息的 clientMessageId，供「重新发送」定位原回合。 */ resendClientMessageId?: string };
export type AgentEventLog = { id: string; time: string; title: string; text: string; raw?: unknown };
export type AgentPendingToolCall = { requestId: string; name: string; input?: { ops?: CanvasAgentOp[]; path?: string } & Record<string, unknown> };
export type AgentPermissionMode = "request" | "automatic" | "full";
export type AgentReasoningEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
/**
 * 当前运行时 id：bespoke 三家是字面量 "native"（内置）/ "codex" / "claude"，各有专属发送路径；
 * 其余 id 是 diagnostics providers[] 里的通用 provider（如 qwen、opencode），一律走通用 provider-turn 路由。
 * 分类判断见 components/agent/agent-runtimes.ts 的 isGenericRuntime。
 */
export type AgentRuntime = string;
/** diagnostics 的单个运行时条目：面板运行时列表、自检卡与通用发送路径的能力判定都以它为准。 */
export type AgentProviderDiagnostics = {
    id: string;
    label: string;
    status: { available: boolean; version: string | null; loggedIn: boolean | null; detail?: string };
    capabilities: {
        stateful: boolean;
        tools: string;
        attachments: boolean;
        contextWindow: number | null;
        /** F4 上下文能力（项目记忆注入/截图回读/附件预落）；服务端未声明时按全不支持处理。 */
        context?: { projectMemory: boolean; screenshot: boolean; attachmentPreland: boolean };
    };
    /** F3 模型清单（服务端 listModels 的结果；空数组 = 无可选清单，面板只给「默认」）。 */
    models?: string[];
    /** F3 模型清单来源：probe 实探 / static 静态清单 / config 配置文件 / session 会话目录 / none 无清单。 */
    modelsSource?: string;
};
export type AgentCreationMode = "free" | "script-original" | "script-adapt" | "direct" | "prompt-optimize";
export type AgentModel = {
    id: string;
    model: string;
    displayName: string;
    defaultReasoningEffort: AgentReasoningEffort;
    supportedReasoningEfforts: Array<{ reasoningEffort: AgentReasoningEffort; description?: string }>;
    isDefault?: boolean;
};
export type AgentApprovalDecision = "accept" | "acceptForSession" | "decline";
export type AgentPendingApproval = { requestId: string; method: string; threadId?: string; turnId?: string; itemId?: string; reason?: string; detail?: string; /** 强确认类别：finalized = 删除/覆盖已定稿节点的确认，不许被审批模式自动放行，必须每次人工确认；生成审批不带此字段。 */ approvalKind?: "finalized"; command?: unknown; cwd?: string; grantRoot?: string; networkApprovalContext?: unknown; permissions?: unknown; deciding?: AgentApprovalDecision };
/** ask_user 提问卡的选项（服务端已归一：id/label 必填）。 */
export type AgentAskOption = { id: string; label: string; description?: string };
/** ask_user 提问卡的一道题。 */
export type AgentAskQuestion = { id: string; prompt: string; options: AgentAskOption[]; maxSelections: number; allowOther: boolean; required: boolean };
/** ask_user 提问 spec：单问（options 在顶层）或多问（questions）。与服务端 agent/asks.ts 的归一后形状一致。 */
export type AgentAskSpec = { prompt: string; options?: AgentAskOption[]; minSelections?: number; maxSelections?: number; allowOther?: boolean; questions?: AgentAskQuestion[] };
/** 一条等待用户作答的提问（来自 agent_ask 事件或 hello 恢复）。 */
export type AgentPendingAsk = { askId: string; conversationId?: string; spec: AgentAskSpec };
/**
 * 忙时排队的一条待发消息：入队时把发送要素全部快照下来（组装好的 requestPrompt、原文、附件、画布引用、技能名），
 * 回合结束后可直接按快照重放，不依赖入队之后变化的面板状态。runtime/conversationId 是入队时的上下文绑定，
 * 自动接续前必须核对仍是同一上下文；failed 为上次重放发送失败的原文（条目留在队列里让用户删或重试）。
 */
export type AgentQueuedMessage = {
    id: string;
    runtime: string;
    conversationId: string;
    requestPrompt: string;
    rawPrompt: string;
    files: AgentAttachment[];
    canvasReferences: CanvasResourceReference[];
    skillName: string;
    failed?: string;
};
/** 忙时消息队列状态：paused=用户停止或回合失败后暂停接续；contextChanged=队首上下文已变、自动接续被拦下；priorityId=「立即发送」指定的优先条目。 */
export type AgentMessageQueue = { items: AgentQueuedMessage[]; paused: boolean; contextChanged: boolean; priorityId: string };
export type AgentCanvasContext = { snapshot: CanvasAgentSnapshot; applyOps: (ops?: CanvasAgentOp[], options?: { transactional?: boolean; agentTurnId?: string }) => CanvasAgentSnapshot; validateOps: (ops?: CanvasAgentOp[]) => CanvasAgentSnapshot; beginAgentTurn: () => void; undoOps: () => CanvasAgentSnapshot | null; canUndo: boolean };
export type AgentThreadSummary = { id: string; preview: string; name?: string | null; cwd?: string; status?: string; source?: unknown; createdAt?: number; updatedAt?: number };
export type AgentTokenUsage = { input: number; cached: number; output: number };
export type AgentBootstrapStatus = { key: string; text: string; detail: string; status: "running" | "ready" | "error" };
export type AgentConversationState = {
    revision: number;
    conversationId: string;
    threadId: string;
    status: "idle" | "preparing" | "ready" | "warning" | "running" | "failed";
    mcpStatuses: Record<string, { status: "starting" | "ready" | "failed" | "cancelled"; error?: string | null; failureReason?: string | null }>;
    sourceClientId?: string;
    error?: string;
};
export type AgentPanelTab = "chat" | "setup" | "history" | "memory" | "skills" | "log";

const AGENT_PANEL_TABS: AgentPanelTab[] = ["chat", "setup", "history", "memory", "skills", "log"];

/**
 * 面板默认落点：上次停留的页签（持久化），首次打开落对话页。
 * 连接设置只是次级入口（顶栏插头按钮），已连接时打开面板不应每次被连接页拦截。
 */
export function initialAgentPanelTab(storage: Pick<Storage, "getItem"> | null = typeof window === "undefined" ? null : localStorage): AgentPanelTab {
    const saved = storage?.getItem("canvas-agent-active-tab");
    return AGENT_PANEL_TABS.includes(saved as AgentPanelTab) ? (saved as AgentPanelTab) : "chat";
}

const CONNECT_TIMEOUT_MS = 6000;
let agentSource: EventSource | null = null;
let connectTimer: ReturnType<typeof setTimeout> | null = null;

type AgentStore = {
    width: number;
    panelOpen: boolean;
    panelMounted: boolean;
    panelClosing: boolean;
    /**
     * 面板形态（UI 换新泳道 C）：false = 右上角胶囊唤起的浮层（默认，覆盖画布）；
     * true = 钉住停靠右侧（占布局宽、挤压画布，即换新前的侧栏形态）。
     * 钉住偏好持久化到 localStorage canvas-agent-panel-pinned。
     */
    panelPinned: boolean;
    canvasContext: AgentCanvasContext | null;
    url: string;
    token: string;
    /** 当前内置（native）会话 id 的持久镜像：与 localStorage 的 canvas-agent-native-conversation-id 同步，面板刷新/重开后靠它对账接回会话。 */
    nativeConversationId: string;
    /** 当前 Claude 会话 id 的持久镜像：与 localStorage 的 canvas-agent-claude-conversation-id 同步；Claude 服务端按此 id 自动续接会话，面板不做对账恢复，指针在即可续。 */
    claudeConversationId: string;
    /** diagnostics 返回的运行时全集（连接后由连接页/面板写入）：运行时切换列表的数据源，也是通用 provider 能力判定与显示名的来源；未加载时为空数组，列表回退为只显示内置。 */
    providers: AgentProviderDiagnostics[];
    connected: boolean;
    enabled: boolean;
    silentConnect: boolean;
    fragmentBootstrap: boolean;
    prompt: string;
    attachments: AgentAttachment[];
    canvasReferences: CanvasResourceReference[];
    sending: boolean;
    waiting: boolean;
    messages: AgentChatItem[];
    tokenUsage: AgentTokenUsage | null;
    eventLogs: AgentEventLog[];
    threads: AgentThreadSummary[];
    activeThreadId: string;
    activeTurnId: string;
    workspacePath: string;
    loadingThreads: boolean;
    activeTab: AgentPanelTab;
    runtime: AgentRuntime;
    creationMode: AgentCreationMode;
    confirmTools: boolean;
    permissionMode: AgentPermissionMode;
    models: AgentModel[];
    model: string;
    reasoningEffort: AgentReasoningEffort | "";
    activity: string;
    conversation: AgentConversationState;
    bootstrapStatus: AgentBootstrapStatus | null;
    mcpStartupStatuses: Record<string, AgentBootstrapStatus>;
    connectError: string;
    pendingTool: AgentPendingToolCall | null;
    pendingApprovals: AgentPendingApproval[];
    /** 等待用户作答的 ask_user 提问卡（应答/跳过/超时收尾后移除）。 */
    pendingAsks: AgentPendingAsk[];
    /** 忙时排队（非 Codex 运行时）：回合进行中提交的消息先进这里，回合结束自动接续。存 store 不存组件 state，面板卸载不丢。 */
    messageQueue: AgentMessageQueue;
    /** 本回合被 Agent 改过的节点 id（面板按 applyOps 回执写入，画布页渲染短时高亮、6 秒后清空）。 */
    agentTouchedNodeIds: string[];
    setAgentState: (patch: Partial<Omit<AgentStore, "setAgentState" | "connectAgent" | "disconnectAgent" | "addMessage" | "addEventLog" | "clearEventLogs" | "openPanel" | "closePanel" | "togglePanel" | "setPanelPinned" | "togglePanelPinned" | "setCanvasContext">>) => void;
    openPanel: () => void;
    closePanel: () => void;
    togglePanel: () => void;
    /** 钉住/取消钉住：只切形态不开关面板，浮层↔停靠之间内容与连接不重建。 */
    setPanelPinned: (pinned: boolean) => void;
    togglePanelPinned: () => void;
    setCanvasContext: (context: AgentCanvasContext | null) => void;
    connectAgent: (options?: { silent?: boolean }) => void;
    disconnectAgent: (patch?: Partial<Omit<AgentStore, "setAgentState" | "connectAgent" | "disconnectAgent" | "addMessage" | "addEventLog" | "clearEventLogs" | "openPanel" | "closePanel" | "togglePanel" | "setPanelPinned" | "togglePanelPinned" | "setCanvasContext">>) => void;
    addMessage: (item: AgentChatItem) => void;
    addEventLog: (item: AgentEventLog) => void;
    clearEventLogs: () => void;
};

export const CANVAS_AGENT_PANEL_MOTION_MS = 500;

export const useAgentStore = create<AgentStore>((set, get) => ({
    width: typeof window === "undefined" ? 440 : Number(localStorage.getItem("canvas-agent-panel-width")) || 440,
    panelOpen: false,
    panelMounted: true,
    panelClosing: false,
    panelPinned: typeof window === "undefined" ? false : localStorage.getItem("canvas-agent-panel-pinned") === "1",
    canvasContext: null,
    url: typeof window === "undefined" ? "http://127.0.0.1:17371" : localStorage.getItem("canvas-agent-url") || "http://127.0.0.1:17371",
    token: typeof window === "undefined" ? "" : localStorage.getItem("canvas-agent-token") || "",
    nativeConversationId: typeof window === "undefined" ? "" : localStorage.getItem("canvas-agent-native-conversation-id") || "",
    claudeConversationId: typeof window === "undefined" ? "" : localStorage.getItem("canvas-agent-claude-conversation-id") || "",
    providers: [],
    connected: false,
    enabled: false,
    silentConnect: false,
    fragmentBootstrap: false,
    prompt: "",
    attachments: [],
    canvasReferences: [],
    sending: false,
    waiting: false,
    messages: [],
    tokenUsage: null,
    eventLogs: [],
    threads: [],
    activeThreadId: "",
    activeTurnId: "",
    workspacePath: "",
    loadingThreads: false,
    activeTab: initialAgentPanelTab(),
    // 运行时 id 直接沿用持久值：bespoke 三家之外的值就是通用 provider id（diagnostics 加载后由列表校验），空缺时回退内置。
    runtime: typeof window === "undefined" ? "native" : localStorage.getItem("canvas-agent-runtime") || "native",
    creationMode: typeof window === "undefined" ? "free" : (localStorage.getItem("canvas-agent-creation-mode") as AgentCreationMode) || "free",
    confirmTools: false,
    permissionMode: typeof window === "undefined" ? "request" : (localStorage.getItem("canvas-agent-permission-mode") as AgentPermissionMode) || "request",
    models: [],
    model: typeof window === "undefined" ? "" : localStorage.getItem("canvas-agent-model") || "",
    reasoningEffort: typeof window === "undefined" ? "" : (localStorage.getItem("canvas-agent-reasoning-effort") as AgentReasoningEffort) || "",
    activity: i18n.t("agent.state.ready"),
    conversation: { revision: 0, conversationId: "", threadId: "", status: "idle", mcpStatuses: {} },
    bootstrapStatus: null,
    mcpStartupStatuses: {},
    connectError: "",
    pendingTool: null,
    pendingApprovals: [],
    pendingAsks: [],
    messageQueue: { items: [], paused: false, contextChanged: false, priorityId: "" },
    agentTouchedNodeIds: [],
    setAgentState: (patch) => {
        // 页签选择持久化：下次打开面板回到上次停留页，不再每次落连接设置页。
        if (patch.activeTab && typeof window !== "undefined") localStorage.setItem("canvas-agent-active-tab", patch.activeTab);
        if (patch.panelPinned !== undefined && typeof window !== "undefined") localStorage.setItem("canvas-agent-panel-pinned", patch.panelPinned ? "1" : "0");
        set(patch);
    },
    // 打开即对话界面（UI 换新定版）：胶囊/顶栏唤起一律落对话页；连接设置仍是顶栏插头次级入口。
    // 首次打开默认对话页的既有修复（initialAgentPanelTab）不回退，此处是「每次唤起」的落点。
    openPanel: () => {
        if (typeof window !== "undefined") localStorage.setItem("canvas-agent-active-tab", "chat");
        set({ panelOpen: true, panelMounted: true, panelClosing: false, activeTab: "chat" });
    },
    closePanel: () => {
        if (!get().panelMounted || get().panelClosing) return;
        set({ panelOpen: false, panelClosing: true });
        setTimeout(() => {
            if (get().panelClosing) set({ panelClosing: false });
        }, CANVAS_AGENT_PANEL_MOTION_MS);
    },
    togglePanel: () => (get().panelOpen ? get().closePanel() : get().openPanel()),
    setPanelPinned: (pinned) => {
        if (typeof window !== "undefined") localStorage.setItem("canvas-agent-panel-pinned", pinned ? "1" : "0");
        set({ panelPinned: pinned });
    },
    togglePanelPinned: () => get().setPanelPinned(!get().panelPinned),
    setCanvasContext: (canvasContext) => set({ canvasContext }),
    connectAgent: (options) => {
        const silent = options?.silent ?? false;
        const endpoint = get().url.trim().replace(/\/$/, "");
        const token = get().token.trim();
        if (!endpoint || !token) return set({ connectError: silent ? "" : i18n.t("agent.state.connectionRequired") });
        try {
            const parsed = new URL(endpoint);
            if (!["http:", "https:"].includes(parsed.protocol)) throw new Error();
        } catch {
            return set({ connectError: silent ? "" : i18n.t("agent.state.invalidUrl") });
        }
        localStorage.setItem("canvas-agent-url", endpoint);
        localStorage.setItem("canvas-agent-token", token);
        // Only set enabled here; LocalAgentPanel's effect owns SSE initialization.
        set({ url: endpoint, token, enabled: true, silentConnect: silent, fragmentBootstrap: false, activity: i18n.t("agent.status.connecting"), connectError: "" });
    },
    disconnectAgent: (patch = {}) => {
        agentSource?.close();
        agentSource = null;
        if (connectTimer) clearTimeout(connectTimer);
        connectTimer = null;
        set({ enabled: false, connected: false, silentConnect: false, fragmentBootstrap: false, activity: i18n.t("agent.state.offline"), conversation: { revision: 0, conversationId: "", threadId: "", status: "idle", mcpStatuses: {} }, bootstrapStatus: null, mcpStartupStatuses: {}, ...patch });
    },
    addMessage: (item) => set((state) => ({ messages: [...state.messages, item] })),
    addEventLog: (item) => set((state) => ({ eventLogs: [...state.eventLogs.slice(-160), item] })),
    clearEventLogs: () => set({ eventLogs: [] }),
}));
