import { ChevronLeft, ChevronRight, Copy, Download, RefreshCw, Star, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { primarySlotId, stackPageTarget, stackSlots, summarizeStack, type ResultSlot } from "@/lib/canvas/result-stack";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

/**
 * 视频/音频多结果堆叠条（收尾批泳道 A）：与图片批次胶囊同语言——计数/进度/失败数、
 * 上一/下一翻页（切主槽位）、展开/收起。展开卡在节点旁网格排开（与图片展开同布局口径），
 * 每卡可设主/复制为独立节点/下载，失败卡带原文与重试/删除。
 */
export function CanvasResultStackBar({ node, batchExpanded, onToggleBatch, onSetPrimary }: { node: CanvasNodeData; batchExpanded: boolean; onToggleBatch?: () => void; onSetPrimary?: (slotId: string) => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const slots = stackSlots(node);
    if (slots.length <= 1) return null;
    const summary = summarizeStack(slots);
    const primaryId = primarySlotId(node);
    const primaryIndex = Math.max(0, slots.findIndex((slot) => slot.id === primaryId));
    const kindLabel = node.type === CanvasNodeType.Video ? t("canvas.stack.videos", { count: slots.length, defaultValue: "{{count}} 条视频" }) : t("canvas.stack.audios", { count: slots.length, defaultValue: "{{count}} 条音频" });
    const page = (direction: -1 | 1) => {
        const target = stackPageTarget(node, direction);
        if (target) onSetPrimary?.(target);
    };
    const btn = "grid size-6 place-items-center rounded-full transition hover:opacity-70 disabled:opacity-35";
    return (
        <div
            className="absolute right-2.5 top-2.5 z-30 flex h-8 items-center gap-1 rounded-full border px-2 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <button type="button" className={btn} aria-label={t("canvas.stack.previous", { defaultValue: "上一个结果" })} title={t("canvas.stack.previous", { defaultValue: "上一个结果" })} onClick={(event) => (event.stopPropagation(), page(-1))}>
                <ChevronLeft className="size-3.5" />
            </button>
            <button
                type="button"
                className="flex items-center gap-1.5 px-0.5"
                aria-label={batchExpanded ? t("canvas.node.batchExpanded") : t("canvas.node.batchCollapsed")}
                title={batchExpanded ? t("canvas.node.batchExpanded") : t("canvas.node.batchCollapsed")}
                onClick={(event) => (event.stopPropagation(), onToggleBatch?.())}
            >
                <span className="leading-none tabular-nums">
                    {summary.generating > 0 ? t("canvas.node.batchProgress", { done: summary.settled, total: summary.total }) : `${primaryIndex + 1}/${slots.length} · ${kindLabel}`}
                </span>
                {summary.failed > 0 ? (
                    <span className="leading-none" style={{ color: theme.error.strong }}>
                        {t("canvas.node.batchFailed", { count: summary.failed })}
                    </span>
                ) : null}
                <ChevronRight className={`size-3.5 opacity-80 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
            </button>
            <button type="button" className={btn} aria-label={t("canvas.stack.next", { defaultValue: "下一个结果" })} title={t("canvas.stack.next", { defaultValue: "下一个结果" })} onClick={(event) => (event.stopPropagation(), page(1))}>
                <ChevronRight className="size-3.5" />
            </button>
        </div>
    );
}

export function CanvasResultStackCards({
    node,
    onSetPrimary,
    onDuplicate,
    onDownload,
    onRetry,
    onDelete,
}: {
    node: CanvasNodeData;
    onSetPrimary?: (slotId: string) => void;
    onDuplicate?: (slotId: string) => void;
    onDownload?: (slotId: string) => void;
    onRetry?: (slotId: string) => void;
    onDelete?: (slotId: string) => void;
}) {
    const slots = stackSlots(node);
    const primaryId = primarySlotId(node);
    return (
        <>
            {slots
                .filter((slot) => slot.id !== primaryId)
                .map((slot, index) => (
                    <StackCard key={slot.id} node={node} slot={slot} index={index} count={slots.length} onSetPrimary={onSetPrimary} onDuplicate={onDuplicate} onDownload={onDownload} onRetry={onRetry} onDelete={onDelete} />
                ))}
        </>
    );
}

function StackCard({ node, slot, index, count, onSetPrimary, onDuplicate, onDownload, onRetry, onDelete }: { node: CanvasNodeData; slot: ResultSlot; index: number; count: number; onSetPrimary?: (slotId: string) => void; onDuplicate?: (slotId: string) => void; onDownload?: (slotId: string) => void; onRetry?: (slotId: string) => void; onDelete?: (slotId: string) => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const columns = Math.min(count, 4);
    const rows = Math.ceil(count / columns);
    const rootSlot = (rows - 1) * columns;
    const position = index >= rootSlot ? index + 1 : index;
    const x = (position % columns) * (node.width + 18);
    const y = (Math.floor(position / columns) - rows + 1) * (node.height + 18);
    const actionBtn = "flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-sm backdrop-blur-md transition hover:scale-[1.02]";
    const actionStyle = { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText };
    return (
        <div
            className="absolute z-20 overflow-hidden rounded-3xl border shadow-[0_18px_50px_rgba(28,25,23,.18)]"
            style={{ left: x, top: y, width: node.width, height: node.height, background: theme.node.fill, borderColor: theme.node.stroke, animation: `canvas-batch-child-in 320ms ${index * 35}ms cubic-bezier(.2,.85,.18,1) both` }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {slot.content ? (
                node.type === CanvasNodeType.Video ? (
                    <video src={slot.content} className="h-full w-full object-contain" controls preload="metadata" />
                ) : (
                    <div className="grid h-full w-full place-items-center px-4">
                        <audio src={slot.content} className="w-full" controls preload="metadata" />
                    </div>
                )
            ) : slot.status === "error" ? (
                <div className="thin-scrollbar flex h-full w-full overflow-y-auto px-6 py-4" style={{ color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
                    <span className="m-auto select-text whitespace-pre-wrap break-words text-center text-xs leading-5">{slot.errorDetails || t("canvas.node.failed")}</span>
                </div>
            ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.activeStroke }}>
                    <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
                    <span className="text-[10px] tracking-[0.2em]">{t("canvas.node.generating")}</span>
                </div>
            )}
            {slot.content ? (
                <div className="absolute inset-x-2 bottom-2 flex items-center gap-1">
                    <button type="button" className={actionBtn} style={actionStyle} title={t("canvas.node.setPrimary")} onClick={(event) => (event.stopPropagation(), onSetPrimary?.(slot.id))}>
                        <Star className="size-3 shrink-0" style={{ color: theme.selection.stroke }} />
                        <span className="truncate">{t("canvas.node.setPrimary")}</span>
                    </button>
                    <button type="button" className={actionBtn} style={actionStyle} title={t("canvas.node.createCopy")} onClick={(event) => (event.stopPropagation(), onDuplicate?.(slot.id))}>
                        <Copy className="size-3 shrink-0" />
                        <span className="truncate">{t("canvas.node.createCopy")}</span>
                    </button>
                    <button type="button" className={actionBtn} style={actionStyle} title={t("common.download")} onClick={(event) => (event.stopPropagation(), onDownload?.(slot.id))}>
                        <Download className="size-3 shrink-0" />
                        <span className="truncate">{t("common.download")}</span>
                    </button>
                </div>
            ) : slot.status === "error" ? (
                <div className="absolute right-3 top-3 z-30 flex items-center gap-1.5">
                    <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]" style={actionStyle} onClick={(event) => (event.stopPropagation(), onRetry?.(slot.id))}>
                        <RefreshCw className="size-3.5" />
                        {t("canvas.node.retry")}
                    </button>
                    <button type="button" className="grid size-8 place-items-center rounded-lg border shadow-sm transition hover:scale-[1.02]" style={actionStyle} onClick={(event) => (event.stopPropagation(), onDelete?.(slot.id))} aria-label={t("common.delete")} title={t("common.delete")}>
                        <Trash2 className="size-3.5" />
                    </button>
                </div>
            ) : null}
        </div>
    );
}
