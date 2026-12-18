import { LoaderCircle, LocateFixed, Square, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import type { GroupRunProgress } from "@/lib/canvas/group-actions";
import { useThemeStore } from "@/stores/use-theme-store";

export type GroupRunProgressState = GroupRunProgress & {
    groupTitle: string;
    running: boolean;
    stoppedByUser?: boolean;
};

/**
 * 整组执行进度浮层（收尾批泳道 A）：进度汇总（已结算/总数、成功/失败、当前层）、
 * 停止整批（不再派发新项，在途单项自然跑完并明示）、失败逐条点名+点击定位节点。
 */
export function CanvasGroupRunProgress({ state, onStop, onLocate, onClose }: { state: GroupRunProgressState; onStop: () => void; onLocate: (nodeId: string) => void; onClose: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const percent = state.total ? Math.round((state.settled / state.total) * 100) : 100;
    return (
        <div
            className="absolute bottom-5 left-1/2 z-[85] w-[min(440px,calc(100%-32px))] -translate-x-1/2 rounded-2xl border p-3 shadow-2xl backdrop-blur"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            data-canvas-no-zoom
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            role="status"
        >
            <div className="flex items-center gap-2">
                {state.running ? <LoaderCircle className="size-4 shrink-0 animate-spin" style={{ color: theme.selection.stroke }} /> : null}
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {t("canvas.groupRun.title", { name: state.groupTitle, defaultValue: "整组执行 · {{name}}" })}
                </span>
                <span className="shrink-0 text-xs tabular-nums" style={{ color: theme.node.muted }}>
                    {state.settled}/{state.total}
                    {state.layerCount > 1 ? ` · ${t("canvas.groupRun.layer", { layer: Math.min(state.currentLayer + 1, state.layerCount), total: state.layerCount, defaultValue: "第 {{layer}}/{{total}} 层" })}` : ""}
                </span>
                {state.running ? (
                    <button type="button" className="flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition hover:opacity-80" style={{ borderColor: theme.error.border, color: theme.error.strong }} onClick={onStop} title={t("canvas.groupRun.stopHint", { defaultValue: "停止派发新项；已在途的单项会自然跑完" })}>
                        <Square className="size-3 fill-current" />
                        {t("canvas.groupRun.stop", { defaultValue: "停止整批" })}
                    </button>
                ) : (
                    <button type="button" className="grid size-6 shrink-0 place-items-center rounded-full transition hover:opacity-70" aria-label={t("common.close", { defaultValue: "关闭" })} onClick={onClose}>
                        <X className="size-4" />
                    </button>
                )}
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full" style={{ background: theme.node.fill }}>
                <div className="h-full rounded-full transition-all" style={{ width: `${percent}%`, background: state.failed.length ? theme.error.strong : theme.selection.stroke }} />
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-3 text-[11px]" style={{ color: theme.node.muted }}>
                <span>{t("canvas.groupRun.succeeded", { count: state.succeeded, defaultValue: "成功 {{count}}" })}</span>
                {state.failed.length ? <span style={{ color: theme.error.strong }}>{t("canvas.groupRun.failed", { count: state.failed.length, defaultValue: "失败 {{count}}" })}</span> : null}
                {state.stoppedByUser ? <span>{t("canvas.groupRun.stoppedByUser", { defaultValue: "已按你的操作停止派发" })}</span> : null}
                {!state.running && !state.failed.length ? <span>{t("canvas.groupRun.done", { defaultValue: "全部完成" })}</span> : null}
            </div>
            {state.failed.length ? (
                <div className="thin-scrollbar mt-2 max-h-32 space-y-1 overflow-y-auto">
                    {state.failed.map((failure) => (
                        <button
                            key={failure.nodeId}
                            type="button"
                            className="flex w-full items-start gap-1.5 rounded-lg px-2 py-1 text-left text-[11px] leading-4 transition hover:bg-black/5 dark:hover:bg-white/10"
                            title={t("canvas.groupRun.locate", { defaultValue: "定位到该节点" })}
                            onClick={() => onLocate(failure.nodeId)}
                        >
                            <LocateFixed className="mt-0.5 size-3 shrink-0" style={{ color: theme.error.strong }} />
                            <span className="min-w-0">
                                <span className="font-medium">{failure.title}</span>
                                <span className="block break-words" style={{ color: theme.node.muted }}>{failure.message}</span>
                            </span>
                        </button>
                    ))}
                </div>
            ) : null}
        </div>
    );
}
