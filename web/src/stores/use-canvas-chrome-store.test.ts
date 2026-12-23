// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { beforeEach, describe, expect, test } from "bun:test";

import { useAgentStore } from "./use-agent-store";
import { useCanvasChromeStore } from "./use-canvas-chrome-store";

/**
 * 面板互斥总线（批1壳层补漏，差距表 P2/P3/P6、G15）：浮层层只留一个，
 * 时间线与浮层互斥，Agent 钉住豁免，Esc 只关一层，空白按下不关 Agent。
 */
const chrome = () => useCanvasChromeStore.getState();
const agent = () => useAgentStore.getState();

beforeEach(() => {
    useCanvasChromeStore.setState({ activePanel: null, timelineOpen: false, inspirationOpen: false, commandPaletteOpen: false, shortcutsOpen: false });
    useAgentStore.setState({ panelOpen: false, panelClosing: false, panelPinned: false });
});

describe("浮层层互斥", () => {
    test("打开任务面板关灵感、Agent 浮层与时间线", () => {
        chrome().openInspiration();
        agent().openPanel();
        useCanvasChromeStore.setState({ timelineOpen: true });
        chrome().setActivePanel("tasks");
        expect(chrome().activePanel).toBe("tasks");
        expect(chrome().inspirationOpen).toBe(false);
        expect(agent().panelOpen).toBe(false);
        expect(chrome().timelineOpen).toBe(false);
    });

    test("打开灵感关 chrome 面板与命令面板", () => {
        chrome().setActivePanel("stage");
        chrome().openCommandPalette();
        expect(chrome().activePanel).toBeNull();
        chrome().openInspiration();
        expect(chrome().inspirationOpen).toBe(true);
        expect(chrome().commandPaletteOpen).toBe(false);
    });

    test("chrome 六面板之间单值互斥，toggle 同 id 关闭", () => {
        chrome().togglePanel("stage");
        chrome().togglePanel("board");
        expect(chrome().activePanel).toBe("board");
        chrome().togglePanel("board");
        expect(chrome().activePanel).toBeNull();
    });

    test("打开 Agent 关灵感与任务；toggle 再关 Agent", () => {
        chrome().openInspiration();
        chrome().toggleAgentPanel();
        expect(agent().panelOpen).toBe(true);
        expect(chrome().inspirationOpen).toBe(false);
        chrome().toggleAgentPanel();
        expect(agent().panelOpen).toBe(false);
    });
});

describe("时间线与浮层互斥（P2）", () => {
    test("打开时间线关全部浮层（含 Agent 浮层）", () => {
        chrome().setActivePanel("docs");
        agent().openPanel();
        chrome().setTimelineOpen(true);
        expect(chrome().timelineOpen).toBe(true);
        expect(chrome().activePanel).toBeNull();
        expect(agent().panelOpen).toBe(false);
    });

    test("关时间线不影响其他状态", () => {
        chrome().setTimelineOpen(true);
        chrome().setTimelineOpen(false);
        expect(chrome().timelineOpen).toBe(false);
    });
});

describe("Agent 钉住豁免", () => {
    test("钉住时打开灵感/任务/时间线都不关 Agent", () => {
        useAgentStore.setState({ panelPinned: true });
        agent().openPanel();
        chrome().openInspiration();
        expect(agent().panelOpen).toBe(true);
        chrome().setActivePanel("tasks");
        expect(agent().panelOpen).toBe(true);
        chrome().setTimelineOpen(true);
        expect(agent().panelOpen).toBe(true);
    });

    test("布局层展开收浮层但不动 Agent", () => {
        useAgentStore.setState({ panelPinned: true });
        agent().openPanel();
        useCanvasChromeStore.setState({ activePanel: "history", inspirationOpen: true, commandPaletteOpen: true });
        chrome().dismissFloatingForLayoutOpen();
        expect(chrome().activePanel).toBeNull();
        expect(chrome().inspirationOpen).toBe(false);
        expect(chrome().commandPaletteOpen).toBe(false);
        expect(agent().panelOpen).toBe(true);
    });
});

describe("Esc 与空白按下口径", () => {
    test("Esc 只关最上层一个：命令面板 > 灵感 > chrome 面板 > Agent 浮层", () => {
        useCanvasChromeStore.setState({ commandPaletteOpen: true, inspirationOpen: true, activePanel: "tasks" });
        agent().openPanel();
        expect(chrome().closeTopFloatingPanel()).toBe("command");
        expect(chrome().inspirationOpen).toBe(true);
        expect(chrome().closeTopFloatingPanel()).toBe("inspiration");
        expect(chrome().closeTopFloatingPanel()).toBe("panel");
        expect(chrome().closeTopFloatingPanel()).toBe("agent");
        expect(agent().panelOpen).toBe(false);
        expect(chrome().closeTopFloatingPanel()).toBeNull();
    });

    test("Esc 不关钉住 Agent", () => {
        useAgentStore.setState({ panelPinned: true });
        agent().openPanel();
        expect(chrome().closeTopFloatingPanel()).toBeNull();
        expect(agent().panelOpen).toBe(true);
    });

    test("空白按下关浮层但豁免 Agent 与时间线", () => {
        useCanvasChromeStore.setState({ activePanel: "subjects", inspirationOpen: true, commandPaletteOpen: true, timelineOpen: true });
        agent().openPanel();
        chrome().closeFloatingPanels();
        expect(chrome().activePanel).toBeNull();
        expect(chrome().inspirationOpen).toBe(false);
        expect(chrome().commandPaletteOpen).toBe(false);
        expect(agent().panelOpen).toBe(true);
        expect(chrome().timelineOpen).toBe(true);
    });
});

describe("快捷键说明模态层", () => {
    test("打开只收命令面板，其余浮层保留", () => {
        chrome().setActivePanel("tasks");
        useCanvasChromeStore.setState({ commandPaletteOpen: true });
        chrome().openShortcuts();
        expect(chrome().shortcutsOpen).toBe(true);
        expect(chrome().commandPaletteOpen).toBe(false);
        expect(chrome().activePanel).toBe("tasks");
        chrome().closeShortcuts();
        expect(chrome().shortcutsOpen).toBe(false);
    });
});
