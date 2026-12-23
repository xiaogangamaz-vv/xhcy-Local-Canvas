// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { beforeEach, describe, expect, test } from "bun:test";

import { CANVAS_SIDE_PANEL_DEFAULT_WIDTH, CANVAS_SIDE_PANEL_MAX_WIDTH, CANVAS_SIDE_PANEL_MIN_WIDTH, CANVAS_SIDE_PANEL_MOTION_MS, clampCanvasSidePanelWidth, useCanvasSidePanelStore } from "./use-canvas-side-panel-store";

describe("左侧栏 store（批1左侧三列协调）", () => {
    beforeEach(() => {
        useCanvasSidePanelStore.setState({ width: CANVAS_SIDE_PANEL_DEFAULT_WIDTH, panelOpen: true, panelMounted: true, panelClosing: false, tab: "canvas", nodeViewMode: "list" });
    });

    test("宽度钳制在 220–480，非法值回默认", () => {
        expect(clampCanvasSidePanelWidth(100)).toBe(CANVAS_SIDE_PANEL_MIN_WIDTH);
        expect(clampCanvasSidePanelWidth(999)).toBe(CANVAS_SIDE_PANEL_MAX_WIDTH);
        expect(clampCanvasSidePanelWidth(320.6)).toBe(321);
        expect(clampCanvasSidePanelWidth(Number.NaN)).toBe(CANVAS_SIDE_PANEL_DEFAULT_WIDTH);
        useCanvasSidePanelStore.getState().setWidth(9999);
        expect(useCanvasSidePanelStore.getState().width).toBe(CANVAS_SIDE_PANEL_MAX_WIDTH);
    });

    test("滑入动效不再是 500ms 慢滑", () => {
        expect(CANVAS_SIDE_PANEL_MOTION_MS).toBeLessThanOrEqual(300);
    });

    test("openPanel 可同时切页签，壳层协调不必先开再切", () => {
        useCanvasSidePanelStore.setState({ panelOpen: false, panelMounted: false });
        useCanvasSidePanelStore.getState().openPanel("assets");
        const state = useCanvasSidePanelStore.getState();
        expect(state.panelOpen).toBe(true);
        expect(state.panelMounted).toBe(true);
        expect(state.tab).toBe("assets");
    });

    test("openPanel 不带页签时保留当前页签；setTab 只切页签不开合", () => {
        useCanvasSidePanelStore.getState().setTab("prompts");
        expect(useCanvasSidePanelStore.getState().panelOpen).toBe(true);
        useCanvasSidePanelStore.setState({ panelOpen: false, panelMounted: false });
        useCanvasSidePanelStore.getState().openPanel();
        expect(useCanvasSidePanelStore.getState().tab).toBe("prompts");
    });

    test("closePanel 进入 closing 且重复关不叠加", () => {
        useCanvasSidePanelStore.getState().closePanel();
        expect(useCanvasSidePanelStore.getState().panelOpen).toBe(false);
        expect(useCanvasSidePanelStore.getState().panelClosing).toBe(true);
        useCanvasSidePanelStore.getState().closePanel();
        expect(useCanvasSidePanelStore.getState().panelClosing).toBe(true);
    });
});
