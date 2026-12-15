import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { withSequenceExportTarget, type SequenceEdits } from "@/lib/canvas/sequence-model";
import { useThemeStore } from "@/stores/use-theme-store";

export type SequenceFullscreenEditorProps = {
    /** 标题（缺省用「智能剪辑」）；集成者可传节点标题/项目名。 */
    title?: string;
    onClose: () => void;
    /** 已落盘的时间线编辑：导出落点 exportTargetNodeId 从这里读，指定/清除经 withSequenceExportTarget 回写。 */
    edits?: SequenceEdits;
    onEditsChange: (edits: SequenceEdits) => void;
    /** 可选导出落点节点（集成者给候选清单，如文本/图片节点）；为空时只显示当前落点与清除。 */
    exportTargetOptions?: { id: string; title: string }[];
    /**
     * 编辑区插槽：时间线面板/预览/文本/AI 面板由集成者组装传入，
     * 本组件只提供全屏形态（覆盖层/标题栏/导出落点/Esc 关闭），不自组装业务面板。
     */
    children: ReactNode;
};

/**
 * 智能剪辑全屏编辑器形态（第四批泳道 E）：全屏覆盖层 + 标题/关闭/导出落点选择 + children 插槽。
 * Esc 关闭；主题走 canvasThemes（与画布同源，不硬编码黑白）。
 */
export function SequenceFullscreenEditor({ title, onClose, edits, onEditsChange, exportTargetOptions = [], children }: SequenceFullscreenEditorProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const exportTargetNodeId = edits?.exportTargetNodeId;
    const currentTargetTitle = exportTargetOptions.find((option) => option.id === exportTargetNodeId)?.title;

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [onClose]);

    return (
        <div
            className="fixed inset-0 z-[200] flex flex-col"
            data-sequence-fullscreen-editor
            style={{ background: theme.node.panel, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <header className="flex shrink-0 items-center gap-3 border-b px-4 py-2.5" style={{ borderColor: theme.node.stroke }}>
                <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{title || t("timeline4e.editor.title")}</h2>
                <label className="flex items-center gap-2 text-sm" style={{ color: theme.node.muted }} title={t("timeline4e.editor.exportTargetHint")}>
                    <span className="shrink-0">{t("timeline4e.editor.exportTarget")}</span>
                    <select
                        aria-label={t("timeline4e.editor.exportTarget")}
                        className="h-8 max-w-[220px] rounded-lg border bg-transparent px-2 text-sm outline-none"
                        style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        value={exportTargetNodeId || ""}
                        onChange={(event) => onEditsChange(withSequenceExportTarget(edits, event.target.value || undefined))}
                    >
                        <option value="">{t("timeline4e.editor.exportTargetNone")}</option>
                        {exportTargetNodeId && !currentTargetTitle ? <option value={exportTargetNodeId}>{exportTargetNodeId}</option> : null}
                        {exportTargetOptions.map((option) => (
                            <option key={option.id} value={option.id}>
                                {option.title || option.id}
                            </option>
                        ))}
                    </select>
                </label>
                {exportTargetNodeId ? (
                    <button
                        type="button"
                        className="h-8 shrink-0 rounded-lg px-2 text-sm transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.muted }}
                        onClick={() => onEditsChange(withSequenceExportTarget(edits, undefined))}
                    >
                        {t("timeline4e.editor.clearExportTarget")}
                    </button>
                ) : null}
                <button
                    type="button"
                    aria-label={t("timeline4e.editor.close")}
                    title={t("timeline4e.editor.close")}
                    className="grid size-8 shrink-0 place-items-center rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10"
                    onClick={onClose}
                >
                    <X className="size-5" />
                </button>
            </header>
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto">{children}</div>
        </div>
    );
}
