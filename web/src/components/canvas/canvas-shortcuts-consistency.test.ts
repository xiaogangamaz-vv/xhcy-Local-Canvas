// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 快捷键映射一致性（审计缺口：此前只有方向键移动的局部单测，整张快捷键表零对账）。
 *
 * 产品只有一处「声明」：合并后的快捷键说明（canvas-shortcuts-dialog.tsx，全量表，
 * 批1 起顶栏/缩放双 Modal 合并为一份）；「绑定」分散在画布页 keydown 处理
 * （project.tsx）、Chrome 快捷键 effect（Ctrl/Cmd+J）、xhcy-canvas 的
 * Space/Ctrl 状态跟踪与滚轮缩放里。本文件把声明与绑定逐项对账：
 * 任一侧单独改动（弹窗加了新键但没实现、或实现改了键但弹窗没跟）都会在这里变红。
 * 这是源码级对账而非行为测试——画布页是 3000+ 行的页面组件，仓库没有 DOM
 * 测试环境，逐键行为已由审计轮真浏览器实测覆盖（Ctrl+Z/Shift+Z/Delete/Ctrl+C/V）。
 */

const DIR = (import.meta as unknown as { dir: string }).dir;
const read = (relative: string) => readFileSync(join(DIR, relative), "utf8");

const TOPBAR = read("./canvas-shortcuts-dialog.tsx");
const TOPBAR_SHELL = read("./canvas-top-bar.tsx");
const ZOOM = read("./canvas-zoom-controls.tsx");
const PAGE = read("../../pages/canvas/project.tsx");
const XHCY = read("./xhcy-canvas.tsx");
const NODE = read("./canvas-node.tsx");

// 画布页主快捷键处理函数体（从定义到注册监听之间），守卫与分支都在这一段里。
const HANDLER = PAGE.slice(PAGE.indexOf("const handleKeyDown = (event: KeyboardEvent)"), PAGE.indexOf('window.addEventListener("keydown", handleKeyDown)'));
// Chrome 快捷键 effect（Ctrl/Cmd+J 开关 Agent、Esc 关面板）。
const CHROME = PAGE.slice(PAGE.indexOf("Chrome shortcuts"), PAGE.indexOf('window.addEventListener("keydown", onKey)'));

type Row = {
    name: string;
    /** 顶栏弹窗里的声明原文（keys 数组字面量）。 */
    declaration: string;
    /** 绑定证据：[来源名, 必须命中的正则]。 */
    bindings: Array<[string, RegExp]>;
};

const ROWS: Row[] = [
    {
        name: "command palette (Ctrl/Cmd+K)",
        declaration: 'keys: ["Ctrl / Cmd", "K"]',
        bindings: [
            ["chrome effect", /event\.key\.toLowerCase\(\) === "k"/],
            ["chrome effect", /toggleCommandPalette\(\)/],
        ],
    },
    {
        name: "undo (Ctrl/Cmd+Z)",
        declaration: 'keys: ["Ctrl / Cmd", "Z"]',
        bindings: [
            ["page handler", /key === "z"/],
            ["page handler", /undoCanvas\(\)/],
        ],
    },
    {
        name: "redo (Ctrl/Cmd+Shift+Z)",
        declaration: 'keys: ["Ctrl / Cmd", "Shift", "Z"]',
        bindings: [
            ["page handler", /key === "z"/],
            ["page handler", /event\.shiftKey\) redoCanvas\(\)/],
        ],
    },
    {
        name: "redo (Ctrl/Cmd+Y)",
        declaration: 'keys: ["Ctrl / Cmd", "Y"]',
        bindings: [
            ["page handler", /key === "y"/],
            ["page handler", /redoCanvas\(\)/],
        ],
    },
    {
        name: "select all (Ctrl/Cmd+A)",
        declaration: 'keys: ["Ctrl / Cmd", "A"]',
        bindings: [
            ["page handler", /key === "a"/],
            ["page handler", /setSelectedNodeIds\(new Set\(nodesRef\.current\.map/],
        ],
    },
    {
        name: "copy / paste (Ctrl/Cmd+C / V)",
        declaration: 'keys: ["Ctrl / Cmd", "C / V"]',
        bindings: [
            ["page handler", /key === "c"/],
            ["page handler", /copySelectedNodes\(\)/],
            ["page handler", /key === "v"/],
            ["page handler", /pasteCopiedNodes\(\)/],
        ],
    },
    {
        name: "group (Ctrl/Cmd+G)",
        declaration: 'keys: ["Ctrl / Cmd", "G"]',
        bindings: [
            ["page handler", /key === "g"/],
            ["page handler", /groupSelection\(\)/],
        ],
    },
    {
        name: "ungroup (Ctrl/Cmd+Shift+G)",
        declaration: 'keys: ["Ctrl / Cmd", "Shift", "G"]',
        bindings: [
            ["page handler", /key === "g"/],
            ["page handler", /ungroupSelection\(\)/],
        ],
    },
    {
        name: "open agent (Ctrl+J, binding also accepts Cmd+J)",
        declaration: 'keys: ["Ctrl", "J"]',
        bindings: [
            ["chrome effect", /event\.key\.toLowerCase\(\) === "j"/],
            ["chrome effect", /toggleAgentPanel\(\)/],
        ],
    },
    {
        name: "delete (Delete / Backspace)",
        declaration: 'keys: ["Delete / Backspace"]',
        bindings: [
            ["page handler", /event\.key === "Delete"/],
            ["page handler", /event\.key === "Backspace"/],
            ["page handler", /requestDeleteNodes\(/],
        ],
    },
    {
        name: "escape clears selection and transient UI",
        declaration: 'keys: ["Esc"]',
        bindings: [
            ["page handler", /event\.key === "Escape"/],
            ["page handler", /setSelectionBox\(null\)/],
        ],
    },
    {
        name: "space (hold) + drag toggles the pan tool",
        declaration: 'keys: ["Ctrl / Space", t("canvas.shortcut.drag")]',
        bindings: [
            ["xhcy-canvas", /event\.code !== "Space"/],
            ["xhcy-canvas", /setIsSpacePressed\(true\)/],
            ["xhcy-canvas", /event\.key === "Control"/],
            ["xhcy-canvas", /setIsControlPressed\(true\)/],
        ],
    },
    {
        name: "mouse wheel zooms",
        declaration: 'keys: [t("canvas.shortcut.wheel")]',
        bindings: [
            ["xhcy-canvas", /const handleWheel/],
            ["xhcy-canvas", /event\.deltaY/],
            ["xhcy-canvas", /onViewportChange\(/],
        ],
    },
    {
        name: "zoom slider gives precise zoom",
        declaration: 'keys: [t("canvas.shortcut.zoomSlider")]',
        bindings: [["zoom controls", /type="range"/], ["zoom controls", /onScaleChange\(/]],
    },
    {
        name: "drag on empty canvas box-selects",
        declaration: 'keys: [t("canvas.shortcut.drag")], value: t("canvas.shortcut.boxSelect")',
        bindings: [["page", /setSelectionBox\(/]],
    },
    {
        name: "shift/cmd + click adds to the selection",
        declaration: 'keys: ["Shift / Cmd", t("canvas.shortcut.click")]',
        bindings: [["page", /event\.shiftKey \|\| event\.metaKey \|\| event\.ctrlKey/]],
    },
    {
        // TG-SC1 (closed 2026-12-13): arrow-key move was bound in canvas-node.tsx
        // but declared in neither table; now declared in the top-bar table.
        name: "arrow keys move the selected nodes (TG-SC1)",
        declaration: 'keys: ["↑ ↓ ← →"], value: t("canvas.shortcut.moveSelected")',
        bindings: [
            ["canvas node", /ARROW_DELTAS/],
            ["canvas node", /const delta = ARROW_DELTAS\[event\.key\]/],
        ],
    },
    {
        // TG-SC2 (closed 2026-12-13): Enter-to-open-panel, same drift, same fix.
        name: "enter opens the focused node's panel (TG-SC2)",
        declaration: 'keys: ["Enter"], value: t("canvas.shortcut.openNodePanel")',
        bindings: [
            ["canvas node", /event\.key === "Enter"/],
            ["canvas node", /pluginContext\?\.openPanel\(\)/],
        ],
    },
    // 第二批新增（泳道A）：分类在 canvas-shell-actions，绑定证据为 handler 分支 + 分类函数。
    { name: "tab creates a node", declaration: 'keys: ["Tab"], value: t("canvas.shortcut.createNode")', bindings: [["page handler", /classifyShellShortcut\(event\)/], ["page handler", /shellAction === "createNode"/]] },
    { name: "duplicate selection (Ctrl/Cmd+D)", declaration: 'keys: ["Ctrl / Cmd", "D"], value: t("canvas.shortcut.duplicate")', bindings: [["page handler", /shellAction === "duplicateSelection"/], ["page handler", /duplicateSelectedNodes\(\)/]] },
    { name: "alt + drag duplicates node", declaration: 'keys: ["Alt", t("canvas.shortcut.drag")], value: t("canvas.shortcut.altDuplicate")', bindings: [["page", /altDuplicate: event\.altKey/]] },
    { name: "merge groups (Ctrl/Cmd+Alt+G)", declaration: 'keys: ["Ctrl / Cmd", "Alt", "G"], value: t("canvas.shortcut.mergeGroups")', bindings: [["page handler", /shellAction === "mergeGroups"/], ["page handler", /mergeSelectedGroups\(\)/]] },
    { name: "keyboard connect mode (Ctrl/Cmd+L)", declaration: 'keys: ["Ctrl / Cmd", "L"], value: t("canvas.shortcut.connectMode")', bindings: [["page handler", /shellAction === "connectMode"/], ["page handler", /startKeyboardConnect\(\)/]] },
    { name: "search nodes (Ctrl/Cmd+F)", declaration: 'keys: ["Ctrl / Cmd", "F"], value: t("canvas.shortcut.searchNodes")', bindings: [["page handler", /shellAction === "searchNodes"/], ["page handler", /setNodeSearchOpen\(true\)/]] },
    { name: "select tool (V)", declaration: 'keys: ["V"], value: t("canvas.shortcut.toolSelect")', bindings: [["page handler", /shellAction === "toolSelect"/]] },
    { name: "pan tool (H)", declaration: 'keys: ["H"], value: t("canvas.shortcut.toolPan")', bindings: [["page handler", /shellAction === "toolPan"/]] },
    { name: "hold space + drag pans", declaration: 'keys: ["Space", t("canvas.shortcut.drag")], value: t("canvas.shortcut.spacePan")', bindings: [["page", /spacePanRef\.current\.held = true/]] },
    { name: "fit canvas (Ctrl/Cmd+0)", declaration: 'keys: ["Ctrl / Cmd", "0"], value: t("canvas.shortcut.fitCanvas")', bindings: [["page handler", /shellAction === "fitCanvas"/], ["page handler", /resetViewport\(\)/]] },
    { name: "fit selection (.)", declaration: 'keys: ["."], value: t("canvas.shortcut.fitSelection")', bindings: [["page handler", /shellAction === "fitSelection"/], ["page handler", /fitViewportToNodes\(selected, size\)/]] },
    // LibTV 对照补齐：画布整理快捷键，分类在 canvas-shell-actions（tidyCanvas）。
    { name: "tidy canvas (Shift+Alt/Option+F)", declaration: 'keys: ["Shift", "Alt / Option", "F"], value: t("canvas.shortcut.tidyCanvas")', bindings: [["page handler", /shellAction === "tidyCanvas"/], ["page handler", /tidyCanvas\(\)/]] },
    {
        name: "dropping media files uploads them as nodes",
        declaration: 'keys: [t("canvas.shortcut.dropMedia")]',
        bindings: [["page", /event\.dataTransfer\.files/]],
    },
];

const SOURCES: Record<string, string> = { "page handler": HANDLER, "chrome effect": CHROME, page: PAGE, "xhcy-canvas": XHCY, "zoom controls": ZOOM, "canvas node": NODE };

describe("every shortcut declared in the shared dialog table has a real binding", () => {
    for (const row of ROWS) {
        test(row.name, () => {
            expect(TOPBAR).toContain(row.declaration);
            for (const [sourceName, pattern] of row.bindings) {
                expect(SOURCES[sourceName]).toMatch(pattern);
            }
        });
    }

    test("the top-bar menu labels repeat the undo/redo shortcuts next to the actions", () => {
        expect(TOPBAR_SHELL).toContain('shortcut="⌘ Z"');
        expect(TOPBAR_SHELL).toContain('shortcut="⌘ ⇧ Z / ⌘ Y"');
    });
});

describe("shortcut help is a single shared dialog (batch1 merge)", () => {
    test("zoom controls and top bar hold no shortcut table of their own", () => {
        expect(ZOOM).not.toContain("<Modal");
        expect(ZOOM).not.toContain("function Shortcut");
        expect(ZOOM).not.toContain("<Shortcut");
        expect(TOPBAR_SHELL).not.toContain("<Modal");
        expect(TOPBAR_SHELL).not.toContain("onOpenShortcuts");
    });

    test("zoom ? button opens the shared dialog through the mutex bus", () => {
        expect(ZOOM).toContain("openShortcuts");
        expect(ZOOM).toContain("useCanvasChromeStore");
    });

    test("the shared dialog declares the full table with theme-token key caps (no hard-coded light gradient)", () => {
        const rows = [...TOPBAR.matchAll(/\{ keys: \[/g)];
        expect(rows.length).toBeGreaterThanOrEqual(30);
        expect(TOPBAR).not.toContain("#fff");
        expect(TOPBAR).not.toContain("linear-gradient");
        expect(TOPBAR).toContain("theme.node.fill");
    });
});

describe("keyboard shortcuts never fire while the user is typing", () => {
    test("the page handler bails out for inputs, textareas, selects, contenteditable and opted-out regions, before any shortcut branch", () => {
        const guardIndex = HANDLER.indexOf("HTMLInputElement");
        expect(guardIndex).toBeGreaterThanOrEqual(0);
        for (const token of ["HTMLTextAreaElement", "HTMLSelectElement", "contenteditable='true'", "data-canvas-no-zoom", "data-canvas-shortcuts-ignore"]) {
            expect(HANDLER).toContain(token);
        }
        // 守卫必须在第一个快捷键分支之前，否则等于没守。
        expect(guardIndex).toBeLessThan(HANDLER.indexOf('key === "z"'));
    });

    test("a native text selection keeps Ctrl/Cmd+C for the system copy instead of node copy", () => {
        expect(HANDLER).toMatch(/key === "c" && window\.getSelection\(\)\?\.toString\(\)\) return/);
    });

    test("the space-pan tracking in xhcy-canvas has its own typing guard", () => {
        const spaceHandler = XHCY.slice(XHCY.indexOf("const handleKeyDown"), XHCY.indexOf('window.addEventListener("keydown", handleKeyDown)'));
        expect(spaceHandler).toContain("HTMLInputElement");
        expect(spaceHandler).toContain("contenteditable='true'");
    });
});
