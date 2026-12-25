import { create } from "zustand";

import { useAgentStore } from "./use-agent-store";

export type CanvasChromePanelId = "tasks" | "stage" | "board" | "subjects" | "history" | "docs";

/**
 * 画布壳面板互斥总线（批1壳层补漏，差距表 P2/P3/P6、G15）。
 *
 * 此前灵感/Agent/任务/时间线/侧栏/chrome 六面板各持独立 state，可四层同屏遮挡。
 * 现在统一分三层，规则只有一条主线：同级浮层只留一个。
 *
 * - 浮层层（互斥）：chrome 六面板（任务/阶段/看板/主体/历史/文档）、灵感、
 *   Agent 浮层形态、命令面板。打开任一个，关其他浮层。
 * - 时间线（底部视图条，z 高于浮层）：与浮层互斥——打开时间线关浮层，
 *   打开浮层关时间线，避免左面板底部被时间线盖住。
 * - 布局层（豁免被关）：左侧栏、Agent 钉住形态。它们占布局宽、不遮挡画布，
 *   浮层打开时不关它们；但它们展开时由宿主调用 dismissFloatingForLayoutOpen
 *   收起浮层（侧栏展开后左浮层与侧栏并排双列、钉住 Agent 与灵感右上撞位）。
 * - 快捷键说明是模态层：打开时只收命令面板（它的召唤者之一），其余浮层留在
 *   模态下，关模态后原样恢复；Esc/遮罩由模态自身处理。
 *
 * 关闭口径：Esc 关最上层浮层一个（closeTopFloatingPanel，宿主捕获阶段调用，
 * 输入框内不抢）；画布空白按下关浮层（closeFloatingPanels），但 Agent 浮层
 * 豁免——对话时点选画布节点是正常工作流，Agent 靠 Esc/顶栏胶囊关闭。
 */
type CanvasChromeStore = {
    activePanel: CanvasChromePanelId | null;
    timelineOpen: boolean;
    inspirationOpen: boolean;
    commandPaletteOpen: boolean;
    shortcutsOpen: boolean;
    /** B4 当前分镜表（故事板/时间线/导出弹窗共用，避免各默选第一张）。 */
    currentBoardNodeId: string | null;
    setCurrentBoardNodeId: (id: string | null) => void;
    setActivePanel: (id: CanvasChromePanelId | null) => void;
    togglePanel: (id: CanvasChromePanelId) => void;
    closePanel: () => void;
    setTimelineOpen: (open: boolean) => void;
    toggleTimeline: () => void;
    openInspiration: () => void;
    closeInspiration: () => void;
    toggleInspiration: () => void;
    openCommandPalette: () => void;
    closeCommandPalette: () => void;
    toggleCommandPalette: () => void;
    openShortcuts: () => void;
    closeShortcuts: () => void;
    openAgentPanel: () => void;
    toggleAgentPanel: () => void;
    /** 画布空白按下：关浮层层（Agent 浮层豁免，见文件头）。 */
    closeFloatingPanels: () => void;
    /** Esc：只关最上层浮层一个，返回被关的是谁；无浮层打开返回 null。 */
    closeTopFloatingPanel: () => "command" | "inspiration" | "panel" | "agent" | null;
    /** 布局层（侧栏/Agent 钉住）展开时收起浮层，不动 Agent 本身。 */
    dismissFloatingForLayoutOpen: () => void;
};

/** 关 Agent 浮层形态；钉住形态是布局层，永不被互斥规则关闭。 */
function closeAgentFloating() {
    const agent = useAgentStore.getState();
    if (agent.panelOpen && !agent.panelPinned) agent.closePanel();
}

export const useCanvasChromeStore = create<CanvasChromeStore>((set, get) => {
    /** 打开某个浮层前清场：关其他浮层 + 时间线。keep 指明即将打开的那个。 */
    const clearForFloating = (keep: "panel" | "inspiration" | "command" | "agent") => {
        if (keep !== "agent") closeAgentFloating();
        set({
            activePanel: keep === "panel" ? get().activePanel : null,
            inspirationOpen: keep === "inspiration" ? get().inspirationOpen : false,
            commandPaletteOpen: keep === "command" ? get().commandPaletteOpen : false,
            timelineOpen: false,
        });
    };

    return {
        activePanel: null,
        timelineOpen: false,
        inspirationOpen: false,
        commandPaletteOpen: false,
        shortcutsOpen: false,
        currentBoardNodeId: null,
        setCurrentBoardNodeId: (id) => set({ currentBoardNodeId: id }),
        setActivePanel: (id) => {
            if (!id) {
                set({ activePanel: null });
                return;
            }
            clearForFloating("panel");
            set({ activePanel: id });
        },
        togglePanel: (id) => {
            if (get().activePanel === id) set({ activePanel: null });
            else get().setActivePanel(id);
        },
        closePanel: () => set({ activePanel: null }),
        setTimelineOpen: (open) => {
            if (!open) {
                set({ timelineOpen: false });
                return;
            }
            closeAgentFloating();
            set({ timelineOpen: true, activePanel: null, inspirationOpen: false, commandPaletteOpen: false });
        },
        toggleTimeline: () => get().setTimelineOpen(!get().timelineOpen),
        openInspiration: () => {
            clearForFloating("inspiration");
            set({ inspirationOpen: true });
        },
        closeInspiration: () => set({ inspirationOpen: false }),
        toggleInspiration: () => (get().inspirationOpen ? set({ inspirationOpen: false }) : get().openInspiration()),
        openCommandPalette: () => {
            clearForFloating("command");
            set({ commandPaletteOpen: true });
        },
        closeCommandPalette: () => set({ commandPaletteOpen: false }),
        toggleCommandPalette: () => (get().commandPaletteOpen ? set({ commandPaletteOpen: false }) : get().openCommandPalette()),
        openShortcuts: () => set({ shortcutsOpen: true, commandPaletteOpen: false }),
        closeShortcuts: () => set({ shortcutsOpen: false }),
        openAgentPanel: () => {
            clearForFloating("agent");
            useAgentStore.getState().openPanel();
        },
        toggleAgentPanel: () => {
            if (useAgentStore.getState().panelOpen) useAgentStore.getState().closePanel();
            else get().openAgentPanel();
        },
        closeFloatingPanels: () => {
            // Agent 浮层豁免空白按下（对话中点选节点）；其余浮层全关。
            set({ activePanel: null, inspirationOpen: false, commandPaletteOpen: false });
        },
        closeTopFloatingPanel: () => {
            const state = get();
            if (state.commandPaletteOpen) {
                set({ commandPaletteOpen: false });
                return "command";
            }
            if (state.inspirationOpen) {
                set({ inspirationOpen: false });
                return "inspiration";
            }
            if (state.activePanel) {
                set({ activePanel: null });
                return "panel";
            }
            const agent = useAgentStore.getState();
            if (agent.panelOpen && !agent.panelPinned) {
                agent.closePanel();
                return "agent";
            }
            return null;
        },
        dismissFloatingForLayoutOpen: () => set({ activePanel: null, inspirationOpen: false, commandPaletteOpen: false }),
    };
});
