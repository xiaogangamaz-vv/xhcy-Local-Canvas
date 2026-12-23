// 节点状态四色（批2 定版，差距表 S12–S15）：待生成灰/生成中蓝/已生成绿/失败红，
// 深浅主题同色相；派生口径唯一在 lib/canvas/node-status，组件只取 theme.status[kind]。
export type CanvasColorTheme = "light" | "dark";
export type CanvasBackgroundMode = "dots" | "lines" | "blank";

export const canvasThemes = {
    light: {
        canvas: {
            background: "#f5f5f5",
            dot: "rgba(23,23,23,.26)",
            line: "rgba(23,23,23,.10)",
            selectionStroke: "#171717",
            selectionFill: "rgba(23,23,23,.06)",
        },
        node: {
            label: "#525252",
            fill: "#e5e5e5",
            panel: "#ffffff",
            stroke: "#e0e0e0",
            activeStroke: "#171717",
            placeholder: "#a3a3a3",
            text: "#262626",
            muted: "#737373",
            faint: "#a3a3a3",
        },
        toolbar: {
            panel: "rgba(255,255,255,.96)",
            border: "#e0e0e0",
            item: "#525252",
            itemHover: "#e5e5e5",
            activeBg: "#e5e5e5",
            activeText: "#262626",
            surface: "#ffffff",
            surfaceText: "#242529",
            surfaceBorder: "rgba(0,0,0,.10)",
            surfaceHover: "#f0f0f1",
            surfaceActive: "#eeeeef",
            surfaceShadow: "0 8px 28px rgba(15,23,42,.12)",
            tooltipShadow: "0 8px 24px rgba(15,23,42,.16)",
        },
        selection: {
            stroke: "#171717",
        },
        primary: {
            bg: "#171717",
            text: "#ffffff",
        },
        status: {
            pending: "#a3a3a3",
            generating: "#3b82f6",
            generated: "#22c55e",
            failed: "#ef4444",
        },
        error: {
            text: "#f87171",
            strong: "#ef4444",
            softText: "#fca5a5",
            border: "#f87171",
        },
    },
    dark: {
        canvas: {
            background: "#0a0a0a",
            dot: "rgba(250,250,250,.22)",
            line: "rgba(250,250,250,.09)",
            selectionStroke: "#fafafa",
            selectionFill: "rgba(250,250,250,.08)",
        },
        node: {
            label: "#d4d4d4",
            fill: "#262626",
            panel: "#171717",
            stroke: "#2e2e2e",
            activeStroke: "#fafafa",
            placeholder: "#a3a3a3",
            text: "#fafafa",
            muted: "#a3a3a3",
            faint: "#737373",
        },
        toolbar: {
            panel: "rgba(23,23,23,.96)",
            border: "#2e2e2e",
            item: "#a3a3a3",
            itemHover: "#262626",
            activeBg: "#333333",
            activeText: "#ffffff",
            surface: "rgba(26,26,26,.96)",
            surfaceText: "#fafafa",
            surfaceBorder: "#2e2e2e",
            surfaceHover: "#262626",
            surfaceActive: "#333333",
            surfaceShadow: "0 8px 28px rgba(0,0,0,.5)",
            tooltipShadow: "0 8px 24px rgba(0,0,0,.55)",
        },
        selection: {
            stroke: "#fafafa",
        },
        primary: {
            bg: "#fafafa",
            text: "#171717",
        },
        status: {
            pending: "#a3a3a3",
            generating: "#3b82f6",
            generated: "#22c55e",
            failed: "#ef4444",
        },
        error: {
            text: "#f87171",
            strong: "#ef4444",
            softText: "#fca5a5",
            border: "#f87171",
        },
    },
} as const;

export type CanvasTheme = (typeof canvasThemes)[CanvasColorTheme];
