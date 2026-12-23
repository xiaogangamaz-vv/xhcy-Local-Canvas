import { Modal } from "antd";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useCanvasChromeStore } from "@/stores/use-canvas-chrome-store";
import { useThemeStore } from "@/stores/use-theme-store";

/**
 * 快捷键说明（唯一一份，差距表 T24/Z7/M20）：此前顶栏版 29 行与缩放版 8 行
 * 两份 Modal 内容/形态不一致，kbd 键帽硬编码浅色渐变在深色主题下刺眼。
 * 现在全画布共用本组件，开关走互斥总线 shortcutsOpen——缩放胶囊 ? 钮、
 * 空画布引导、命令面板都开同一份；键帽底色/边框/文字全走 canvasThemes token。
 * 声明与真实绑定的对账见 canvas-shortcuts-consistency.test.ts。
 */
export function CanvasShortcutsDialog() {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const open = useCanvasChromeStore((state) => state.shortcutsOpen);
    const closeShortcuts = useCanvasChromeStore((state) => state.closeShortcuts);

    const rows: Array<{ keys: string[]; value: string }> = [
        { keys: ["Ctrl / Cmd", "K"], value: t("canvas.shortcut.commandPalette") },
        { keys: ["Ctrl / Space", t("canvas.shortcut.drag")], value: t("canvas.shortcut.toggleTool") },
        { keys: [t("canvas.shortcut.wheel")], value: t("canvas.shortcut.zoom") },
        { keys: [t("canvas.shortcut.zoomSlider")], value: t("canvas.shortcut.preciseZoom") },
        { keys: [t("canvas.shortcut.drag")], value: t("canvas.shortcut.boxSelect") },
        { keys: ["Shift / Cmd", t("canvas.shortcut.click")], value: t("canvas.shortcut.addSelection") },
        { keys: ["Ctrl / Cmd", "A"], value: t("canvas.shortcut.selectAll") },
        { keys: ["Ctrl / Cmd", "C / V"], value: t("canvas.shortcut.copyPaste") },
        { keys: ["Ctrl / Cmd", "G"], value: t("canvas.shortcut.group") },
        { keys: ["Ctrl / Cmd", "Shift", "G"], value: t("canvas.shortcut.ungroup") },
        { keys: ["Ctrl / Cmd", "Z"], value: t("canvas.undo") },
        { keys: ["Ctrl / Cmd", "Shift", "Z"], value: t("canvas.redo") },
        { keys: ["Ctrl / Cmd", "Y"], value: t("canvas.redo") },
        { keys: ["Ctrl", "J"], value: t("canvas.openAgent") },
        { keys: ["Delete / Backspace"], value: t("canvas.shortcut.delete") },
        { keys: ["Esc"], value: t("canvas.shortcut.escape") },
        { keys: ["↑ ↓ ← →"], value: t("canvas.shortcut.moveSelected") },
        { keys: ["Enter"], value: t("canvas.shortcut.openNodePanel") },
        { keys: ["Tab"], value: t("canvas.shortcut.createNode") },
        { keys: ["Ctrl / Cmd", "D"], value: t("canvas.shortcut.duplicate") },
        { keys: ["Alt", t("canvas.shortcut.drag")], value: t("canvas.shortcut.altDuplicate") },
        { keys: ["Ctrl / Cmd", "Alt", "G"], value: t("canvas.shortcut.mergeGroups") },
        { keys: ["Ctrl / Cmd", "L"], value: t("canvas.shortcut.connectMode") },
        { keys: ["Ctrl / Cmd", "F"], value: t("canvas.shortcut.searchNodes") },
        { keys: ["V"], value: t("canvas.shortcut.toolSelect") },
        { keys: ["H"], value: t("canvas.shortcut.toolPan") },
        { keys: ["Space", t("canvas.shortcut.drag")], value: t("canvas.shortcut.spacePan") },
        { keys: ["Ctrl / Cmd", "0"], value: t("canvas.shortcut.fitCanvas") },
        { keys: ["."], value: t("canvas.shortcut.fitSelection") },
        { keys: ["Shift", "Alt / Option", "F"], value: t("canvas.shortcut.tidyCanvas") },
        { keys: [t("canvas.shortcut.dropMedia")], value: t("canvas.shortcut.upload") },
    ];

    return (
        <Modal title={t("canvas.shortcuts")} open={open} onCancel={closeShortcuts} footer={null} centered width={560}>
            <div className="thin-scrollbar max-h-[70vh] space-y-0.5 overflow-y-auto border-t pt-3" style={{ borderColor: theme.node.stroke }}>
                {rows.map((row, rowIndex) => (
                    <div key={rowIndex} className="grid grid-cols-[minmax(0,1fr)_150px] items-center gap-6 rounded-lg px-1 py-1.5">
                        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                            {row.keys.map((key, index) => (
                                <span key={`${key}-${index}`} className="flex items-center gap-1.5">
                                    {index ? (
                                        <span className="text-xs" style={{ color: theme.node.muted }}>
                                            +
                                        </span>
                                    ) : null}
                                    <kbd
                                        className="min-w-9 rounded-md border px-2.5 py-1.5 text-center text-xs font-medium leading-none"
                                        style={{ borderColor: theme.toolbar.border, background: theme.node.fill, color: theme.node.text, boxShadow: "inset 0 -1px 0 rgba(0,0,0,.12)" }}
                                    >
                                        {key}
                                    </kbd>
                                </span>
                            ))}
                        </span>
                        <span className="text-right text-sm" style={{ color: theme.node.muted }}>
                            {row.value}
                        </span>
                    </div>
                ))}
            </div>
        </Modal>
    );
}
