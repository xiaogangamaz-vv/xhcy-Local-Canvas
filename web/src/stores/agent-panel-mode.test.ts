// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { beforeEach, describe, expect, test } from "bun:test";

import { useAgentStore } from "./use-agent-store";

describe("Agent 浮层/停靠形态（UI 换新泳道 C）", () => {
    beforeEach(() => {
        useAgentStore.setState({ panelOpen: false, panelClosing: false, panelPinned: false, activeTab: "skills" });
    });

    test("打开即对话界面：openPanel 落 chat 页签", () => {
        useAgentStore.getState().openPanel();
        expect(useAgentStore.getState().panelOpen).toBe(true);
        expect(useAgentStore.getState().activeTab).toBe("chat");
    });

    test("钉住/取消钉住只切形态，不开关面板、不动页签", () => {
        useAgentStore.getState().openPanel();
        useAgentStore.getState().togglePanelPinned();
        expect(useAgentStore.getState().panelPinned).toBe(true);
        expect(useAgentStore.getState().panelOpen).toBe(true);
        expect(useAgentStore.getState().activeTab).toBe("chat");
        useAgentStore.getState().setPanelPinned(false);
        expect(useAgentStore.getState().panelPinned).toBe(false);
        expect(useAgentStore.getState().panelOpen).toBe(true);
    });

    test("胶囊 toggle：开→关→开，第二次打开仍落对话", () => {
        useAgentStore.getState().togglePanel();
        expect(useAgentStore.getState().panelOpen).toBe(true);
        useAgentStore.getState().togglePanel();
        expect(useAgentStore.getState().panelOpen).toBe(false);
        useAgentStore.setState({ activeTab: "history", panelClosing: false });
        useAgentStore.getState().togglePanel();
        expect(useAgentStore.getState().panelOpen).toBe(true);
        expect(useAgentStore.getState().activeTab).toBe("chat");
    });
});
