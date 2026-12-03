import { create } from "zustand";

export type CanvasChromePanelId = "tasks" | "stage" | "board" | "subjects" | "history" | "docs";

type CanvasChromeStore = {
    activePanel: CanvasChromePanelId | null;
    timelineOpen: boolean;
    setActivePanel: (id: CanvasChromePanelId | null) => void;
    togglePanel: (id: CanvasChromePanelId) => void;
    closePanel: () => void;
    setTimelineOpen: (open: boolean) => void;
    toggleTimeline: () => void;
};

export const useCanvasChromeStore = create<CanvasChromeStore>((set, get) => ({
    activePanel: null,
    timelineOpen: false,
    setActivePanel: (activePanel) => set({ activePanel }),
    togglePanel: (id) => set({ activePanel: get().activePanel === id ? null : id }),
    closePanel: () => set({ activePanel: null }),
    setTimelineOpen: (timelineOpen) => set({ timelineOpen }),
    toggleTimeline: () => set({ timelineOpen: !get().timelineOpen }),
}));
