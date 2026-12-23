import { create } from "zustand";

// 左侧三列分工（批1协调）：侧栏=停靠内容列（画布/素材/提示词三页签），
// 左竖栏=面板入口列，左悬浮工具条=画布工具列。侧栏开合/页签/宽度统一经本 store
// 暴露，壳层（顶栏开关、chrome 面板）据此协调，避免双左栏各自为政。
export const CANVAS_SIDE_PANEL_MOTION_MS = 240;
export const CANVAS_SIDE_PANEL_MIN_WIDTH = 220;
export const CANVAS_SIDE_PANEL_MAX_WIDTH = 480;
export const CANVAS_SIDE_PANEL_DEFAULT_WIDTH = 280;

const WIDTH_KEY = "canvas-side-panel-width";
const OPEN_KEY = "canvas-side-panel-open";
const NODE_VIEW_KEY = "canvas-side-panel-node-view";
const TAB_KEY = "canvas-side-panel-tab";

export type CanvasNodeViewMode = "list" | "grid";
export type CanvasSidePanelTab = "canvas" | "assets" | "prompts";

export function clampCanvasSidePanelWidth(width: number) {
    if (!Number.isFinite(width)) return CANVAS_SIDE_PANEL_DEFAULT_WIDTH;
    return Math.min(CANVAS_SIDE_PANEL_MAX_WIDTH, Math.max(CANVAS_SIDE_PANEL_MIN_WIDTH, Math.round(width)));
}

function persist(key: string, value: string) {
    if (typeof window !== "undefined") localStorage.setItem(key, value);
}

function initialWidth() {
    if (typeof window === "undefined") return CANVAS_SIDE_PANEL_DEFAULT_WIDTH;
    const stored = Number(localStorage.getItem(WIDTH_KEY));
    if (!stored) return CANVAS_SIDE_PANEL_DEFAULT_WIDTH;
    return clampCanvasSidePanelWidth(stored);
}

function initialOpen() {
    if (typeof window === "undefined") return true;
    return localStorage.getItem(OPEN_KEY) !== "0";
}

function initialNodeView(): CanvasNodeViewMode {
    if (typeof window === "undefined") return "list";
    return localStorage.getItem(NODE_VIEW_KEY) === "grid" ? "grid" : "list";
}

function initialTab(): CanvasSidePanelTab {
    if (typeof window === "undefined") return "canvas";
    const stored = localStorage.getItem(TAB_KEY);
    return stored === "assets" || stored === "prompts" ? stored : "canvas";
}

type CanvasSidePanelStore = {
    width: number;
    panelOpen: boolean;
    panelMounted: boolean;
    panelClosing: boolean;
    nodeViewMode: CanvasNodeViewMode;
    tab: CanvasSidePanelTab;
    setWidth: (width: number) => void;
    setNodeViewMode: (mode: CanvasNodeViewMode) => void;
    setTab: (tab: CanvasSidePanelTab) => void;
    /** 打开侧栏，可同时切到指定页签（壳层/入口协调时用，不必先开再切）。 */
    openPanel: (tab?: CanvasSidePanelTab) => void;
    closePanel: () => void;
    togglePanel: () => void;
};

export const useCanvasSidePanelStore = create<CanvasSidePanelStore>((set, get) => ({
    width: initialWidth(),
    panelOpen: initialOpen(),
    panelMounted: initialOpen(),
    panelClosing: false,
    nodeViewMode: initialNodeView(),
    tab: initialTab(),
    setWidth: (width) => set({ width: clampCanvasSidePanelWidth(width) }),
    setNodeViewMode: (mode) => {
        persist(NODE_VIEW_KEY, mode);
        set({ nodeViewMode: mode });
    },
    setTab: (tab) => {
        persist(TAB_KEY, tab);
        set({ tab });
    },
    openPanel: (tab) => {
        persist(OPEN_KEY, "1");
        if (tab) persist(TAB_KEY, tab);
        set({ panelOpen: true, panelMounted: true, panelClosing: false, ...(tab ? { tab } : null) });
    },
    closePanel: () => {
        if (!get().panelMounted || get().panelClosing) return;
        persist(OPEN_KEY, "0");
        set({ panelOpen: false, panelClosing: true });
        setTimeout(() => {
            if (get().panelClosing) set({ panelMounted: false, panelClosing: false });
        }, CANVAS_SIDE_PANEL_MOTION_MS);
    },
    togglePanel: () => (get().panelOpen ? get().closePanel() : get().openPanel()),
}));
