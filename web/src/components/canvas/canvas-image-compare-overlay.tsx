import { useState } from "react";
import { Columns2, History, MapPin, Trash2 } from "lucide-react";
import { App } from "antd";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { MARK_POINT_LIMIT, addMarkPoint, compareOriginalUrl, replaceWithHistoryImage, sanitizeMarkPoints } from "@/lib/canvas/compare-marks";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import { CanvasReferenceSourcePicker } from "./canvas-reference-source-picker";

/**
 * 节点级对比原图滑杆 + 标记点选 + 历史替换（收尾批泳道 A 第 5 项）。
 * 对比：原图（生成时首个参考）按滑杆位置裁切叠在当前图上，左右标注原图/当前。
 * 标记：点选落点存 metadata.markPoints（编号与生成时标记清单一致），点标记删除。
 * 历史替换：从历史/主体库/素材选图换为当前图，旧图进批次槽位保留可回退。
 */
export function CanvasImageCompareOverlay({ node, onMetadataChange }: { node: CanvasNodeData; onMetadataChange?: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void }) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [mode, setMode] = useState<"compare" | "mark" | null>(null);
    const [comparePos, setComparePos] = useState(50);
    const [historyOpen, setHistoryOpen] = useState(false);
    const original = compareOriginalUrl(node);
    const marks = sanitizeMarkPoints(node.metadata?.markPoints);
    if (!node.metadata?.content || !onMetadataChange) return null;

    const toolBtn = (active: boolean) =>
        `flex h-8 items-center gap-1 rounded-lg border px-2 text-[10px] font-medium shadow-sm backdrop-blur-md transition hover:scale-[1.02] ${active ? "" : "opacity-0 group-hover/node:opacity-100"}`;
    const toolStyle = (active: boolean) => ({
        background: theme.toolbar.panel,
        borderColor: active ? theme.selection.stroke : theme.toolbar.border,
        color: active ? theme.selection.stroke : theme.toolbar.activeText,
    });
    const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

    return (
        <>
            {mode === "compare" && original ? (
                <div className="absolute inset-0 z-20 overflow-hidden rounded-3xl" onMouseDown={stop} onPointerDown={stop} onDoubleClick={stop}>
                    <img src={original} alt={t("canvas.editors.compareOriginal")} draggable={false} className="pointer-events-none absolute inset-0 size-full object-contain" style={{ clipPath: `inset(0 ${100 - comparePos}% 0 0)` }} />
                    <span className="absolute left-1.5 top-1.5 rounded px-1.5 py-px text-[10px] shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text }}>{t("canvas.editors.compareOriginal")}</span>
                    <span className="absolute right-1.5 top-1.5 rounded px-1.5 py-px text-[10px] shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text }}>{t("canvas.compare.current", { defaultValue: "当前" })}</span>
                    <div className="pointer-events-none absolute inset-y-0 w-0.5" style={{ left: `${comparePos}%`, background: theme.selection.stroke }} />
                    <input
                        type="range"
                        min={0}
                        max={100}
                        value={comparePos}
                        aria-label={t("canvas.editors.compare")}
                        className="absolute inset-x-3 bottom-2 w-[calc(100%-24px)]"
                        onChange={(event) => setComparePos(Number(event.target.value))}
                        onMouseDown={stop}
                        onPointerDown={stop}
                    />
                </div>
            ) : null}
            {mode === "mark" ? (
                <div
                    className="absolute inset-0 z-20 cursor-crosshair rounded-3xl"
                    title={t("canvas.compare.markHint", { defaultValue: "点击图面添加标记，点标记删除；标记位置随提示词发送" })}
                    onMouseDown={stop}
                    onPointerDown={stop}
                    onDoubleClick={stop}
                    onClick={(event) => {
                        event.stopPropagation();
                        if ((event.target as HTMLElement).closest("button")) return;
                        const rect = event.currentTarget.getBoundingClientRect();
                        const next = addMarkPoint(marks, { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height });
                        if (!next) {
                            message.warning(t("canvas.compare.markLimit", { count: MARK_POINT_LIMIT, defaultValue: "标记最多 {{count}} 个" }));
                            return;
                        }
                        onMetadataChange(node.id, { markPoints: next });
                    }}
                />
            ) : null}
            {marks.length ? (
                <div className="pointer-events-none absolute inset-0 z-30">
                    {marks.map((mark, index) => (
                        <button
                            key={index}
                            type="button"
                            className="pointer-events-auto absolute grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border text-[10px] font-semibold shadow-sm transition hover:scale-110"
                            style={{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%`, background: theme.selection.stroke, borderColor: theme.toolbar.panel, color: theme.toolbar.panel }}
                            title={t("canvas.compare.markRemove", { index: index + 1, defaultValue: "标记{{index}}（点击删除）" })}
                            aria-label={t("canvas.compare.markRemove", { index: index + 1, defaultValue: "标记{{index}}（点击删除）" })}
                            onMouseDown={stop}
                            onPointerDown={stop}
                            onClick={(event) => {
                                event.stopPropagation();
                                onMetadataChange(node.id, { markPoints: marks.filter((_, itemIndex) => itemIndex !== index) });
                            }}
                        >
                            {index + 1}
                        </button>
                    ))}
                </div>
            ) : null}
            <div className="absolute bottom-2.5 left-2.5 z-40 flex max-w-[calc(100%-20px)] flex-wrap items-center gap-1" data-image-tool-row onMouseDown={stop} onPointerDown={stop}>
                {original ? (
                    <button type="button" className={toolBtn(mode === "compare")} style={toolStyle(mode === "compare")} aria-pressed={mode === "compare"} title={t("canvas.compare.toggle", { defaultValue: "对比原图（滑杆）" })} onClick={(event) => (event.stopPropagation(), setMode(mode === "compare" ? null : "compare"))}>
                        <Columns2 className="size-3" />
                        {t("canvas.editors.compare")}
                    </button>
                ) : null}
                <button type="button" className={toolBtn(mode === "mark" || marks.length > 0)} style={toolStyle(mode === "mark")} aria-pressed={mode === "mark"} title={t("canvas.compare.markHint", { defaultValue: "点击图面添加标记，点标记删除；标记位置随提示词发送" })} onClick={(event) => (event.stopPropagation(), setMode(mode === "mark" ? null : "mark"))}>
                    <MapPin className="size-3" />
                    {marks.length ? t("canvas.compare.marks", { count: marks.length, defaultValue: "标记 {{count}}" }) : t("canvas.compare.mark", { defaultValue: "标记" })}
                </button>
                {marks.length ? (
                    <button type="button" className={toolBtn(true)} style={toolStyle(false)} title={t("canvas.compare.markClear", { defaultValue: "清除全部标记" })} aria-label={t("canvas.compare.markClear", { defaultValue: "清除全部标记" })} onClick={(event) => (event.stopPropagation(), onMetadataChange(node.id, { markPoints: [] }))}>
                        <Trash2 className="size-3" />
                    </button>
                ) : null}
                <button type="button" className={toolBtn(false)} style={toolStyle(false)} title={t("canvas.compare.historyReplaceHint", { defaultValue: "从历史/主体库/素材选图替换当前图（旧图保留在批次中可回退）" })} onClick={(event) => (event.stopPropagation(), setHistoryOpen(true))}>
                    <History className="size-3" />
                    {t("canvas.compare.historyReplace", { defaultValue: "历史替换" })}
                </button>
            </div>
            <CanvasReferenceSourcePicker
                open={historyOpen}
                onClose={() => setHistoryOpen(false)}
                onPick={(payload) => {
                    if (payload.kind !== "image" || !payload.content) {
                        message.warning(t("canvas.compare.historyReplaceImageOnly", { defaultValue: "历史替换只支持图片" }));
                        return;
                    }
                    const replaced = replaceWithHistoryImage(node, { id: "", content: payload.content, storageKey: payload.storageKey }, () => `history-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
                    onMetadataChange(node.id, replaced.metadata || {});
                    message.success(t("canvas.compare.historyReplaced", { defaultValue: "已替换为所选图片，旧图保留在批次中" }));
                }}
            />
        </>
    );
}
