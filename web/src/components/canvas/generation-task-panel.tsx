import { useEffect, useMemo, useState } from "react";
import { AudioLines, ChevronDown, ChevronUp, Crosshair, FileText, Image as ImageIcon, ListTodo, LoaderCircle, RotateCcw, Trash2, TriangleAlert, Video as VideoIcon, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { getGenerationControls } from "@/lib/canvas/generation-controls";
import { getGenerationQueuePosition } from "@/lib/canvas/generation-scheduler";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { isGenerationTaskTerminal, useGenerationTaskStore, type GenerationTaskRecord } from "@/stores/use-generation-task-store";
import { useThemeStore } from "@/stores/use-theme-store";

const RECENT_WINDOW_MS = 60 * 60 * 1000;
// The history section renders at most this many finished tasks; the panel says so in plain text.
const HISTORY_LIMIT = 100;

type HistoryFilter = "all" | "succeeded" | "failed";
type SourceFilter = "all" | "canvas" | "agent";
const ERROR_COLOR = "#ef4444";
const WARNING_COLOR = "#d97706";

const KIND_ICONS = { image: ImageIcon, video: VideoIcon, audio: AudioLines, text: FileText } as const;

type GenerationControls = ReturnType<typeof getGenerationControls>;

type GenerationTaskPanelProps = {
    onFocusNode?: (nodeId: string) => void;
};

export function GenerationTaskPanel({ onFocusNode }: GenerationTaskPanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const tasks = useGenerationTaskStore((state) => state.tasks);
    const clearFinished = useGenerationTaskStore((state) => state.clearFinished);
    const projects = useCanvasStore((state) => state.projects);
    const [collapsed, setCollapsed] = useState(false);
    const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("all");
    const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
    const [now, setNow] = useState(() => Date.now());

    const projectNames = useMemo(() => new Map(projects.map((project) => [project.id, project.title])), [projects]);
    const active = useMemo(() => tasks.filter((task) => task.status === "queued" || task.status === "running").sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [tasks]);
    const recentProblems = useMemo(
        () =>
            tasks
                .filter((task) => (task.status === "failed" || task.status === "submission_unknown" || task.status === "cancelled") && now - new Date(task.updatedAt).getTime() < RECENT_WINDOW_MS)
                .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        [tasks, now],
    );
    // Finished tasks already surfaced as recent problems are not repeated in history.
    const history = useMemo(() => {
        const problemIds = new Set(recentProblems.map((task) => task.id));
        return tasks
            .filter((task) => isGenerationTaskTerminal(task.status) && !problemIds.has(task.id))
            .filter((task) => historyFilter === "all" || task.status === historyFilter)
            .filter((task) => sourceFilter === "all" || task.source === sourceFilter)
            .sort((a, b) => (b.finishedAt || b.updatedAt).localeCompare(a.finishedAt || a.updatedAt));
    }, [tasks, recentProblems, historyFilter, sourceFilter]);
    const visibleHistory = useMemo(() => history.slice(0, HISTORY_LIMIT), [history]);
    const hasFinished = useMemo(() => tasks.some((task) => isGenerationTaskTerminal(task.status)), [tasks]);
    const visible = active.length > 0 || recentProblems.length > 0 || hasFinished;

    useEffect(() => {
        if (!active.length && !recentProblems.length) return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [active.length, recentProblems.length]);

    if (!visible) return null;

    const controls = getGenerationControls();
    const problemCount = recentProblems.filter((task) => task.status === "failed" || task.status === "submission_unknown").length;
    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };

    if (collapsed) {
        return (
            <div className="absolute right-4 top-[76px] z-40" {...stop}>
                <button
                    type="button"
                    className="flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs shadow-lg backdrop-blur transition hover:opacity-80"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={() => setCollapsed(false)}
                    aria-label={t("canvas.generationTask.expand")}
                >
                    {active.length ? <LoaderCircle className="size-3.5 animate-spin" /> : <ListTodo className="size-3.5" />}
                    <span className="tabular-nums">{active.length}</span>
                    {problemCount ? (
                        <span className="flex items-center gap-0.5 tabular-nums" style={{ color: ERROR_COLOR }}>
                            <TriangleAlert className="size-3.5" />
                            {problemCount}
                        </span>
                    ) : null}
                    <ChevronDown className="size-3.5" style={{ color: theme.node.muted }} />
                </button>
            </div>
        );
    }

    return (
        <div className="absolute right-4 top-[76px] z-40 w-[320px] overflow-hidden rounded-xl border shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} {...stop}>
            <div className="flex items-center justify-between px-3 py-2">
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.text }}>
                    {active.length ? <LoaderCircle className="size-3.5 shrink-0 animate-spin" /> : <ListTodo className="size-3.5 shrink-0" />}
                    {t("canvas.generationTask.title")}
                    {active.length ? (
                        <span className="font-normal" style={{ color: theme.node.muted }}>
                            {t("canvas.generationTask.activeCount", { count: active.length })}
                        </span>
                    ) : null}
                </span>
                <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => setCollapsed(true)} aria-label={t("canvas.generationTask.collapse")}>
                    <ChevronUp className="size-4" />
                </button>
            </div>
            <div className="max-h-[min(420px,55vh)] overflow-y-auto">
                {[...active, ...recentProblems].map((task, index) => (
                    <TaskRow key={task.id} task={task} now={now} controls={controls} onFocusNode={onFocusNode} theme={theme} first={index === 0} projectName={task.projectId ? projectNames.get(task.projectId) || task.projectId.slice(0, 8) : undefined} />
                ))}
                {hasFinished ? (
                    <div style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
                        <div className="flex items-center justify-between px-3 pb-1 pt-2.5">
                            <span className="text-xs font-medium" style={{ color: theme.node.text }}>
                                {t("canvas.generationTask.history")}
                            </span>
                            <button type="button" className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={clearFinished}>
                                <Trash2 className="size-3.5" />
                                {t("canvas.generationTask.clearFinished")}
                            </button>
                        </div>
                        <div className="flex items-center gap-1 px-3 pb-1">
                            {(["all", "succeeded", "failed"] as HistoryFilter[]).map((filter) => (
                                <button
                                    key={filter}
                                    type="button"
                                    className="rounded-md px-2 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                                    style={historyFilter === filter ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.muted }}
                                    onClick={() => setHistoryFilter(filter)}
                                >
                                    {t(`canvas.generationTask.filter.${filter}`)}
                                </button>
                            ))}
                            {history.length > HISTORY_LIMIT ? (
                                <span className="ml-auto text-[11px]" style={{ color: theme.node.muted }}>
                                    {t("canvas.generationTask.historyLimit", { count: HISTORY_LIMIT })}
                                </span>
                            ) : null}
                        </div>
                        <div className="flex items-center gap-1 px-3 pb-1">
                            {(["all", "canvas", "agent"] as SourceFilter[]).map((filter) => (
                                <button
                                    key={filter}
                                    type="button"
                                    className="rounded-md px-2 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                                    style={sourceFilter === filter ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.muted }}
                                    onClick={() => setSourceFilter(filter)}
                                >
                                    {t(`canvas.generationTask.sourceFilter.${filter}`)}
                                </button>
                            ))}
                        </div>
                        {visibleHistory.map((task) => (
                            <TaskRow key={task.id} task={task} now={now} controls={controls} onFocusNode={onFocusNode} theme={theme} first={false} projectName={task.projectId ? projectNames.get(task.projectId) || task.projectId.slice(0, 8) : undefined} />
                        ))}
                        {!visibleHistory.length ? (
                            <div className="px-3 py-2 text-[11px]" style={{ color: theme.node.muted }}>
                                {t("canvas.generationTask.historyEmpty")}
                            </div>
                        ) : null}
                    </div>
                ) : null}
            </div>
        </div>
    );
}

function TaskRow({ task, now, controls, onFocusNode, theme, first, projectName }: { task: GenerationTaskRecord; now: number; controls: GenerationControls | null; onFocusNode?: (nodeId: string) => void; theme: CanvasTheme; first: boolean; projectName?: string }) {
    const { t } = useTranslation();
    const KindIcon = KIND_ICONS[task.kind];
    const title = task.promptSummary || task.model || t(`canvas.nodeTypes.${task.kind}`);
    const isActive = task.status === "queued" || task.status === "running";
    const canRetry = (task.status === "failed" || task.status === "cancelled") && Boolean(controls);
    // Tasks waiting on the generation scheduler show their 1-based queue position; records that
    // are only labelled "queued" (e.g. an unconsumed workbench command) have no position.
    const queuePosition = task.status === "queued" ? getGenerationQueuePosition(task.id) : 0;
    const elapsedSeconds = Math.max(0, Math.floor((now - new Date(task.createdAt).getTime()) / 1000));
    const elapsed = elapsedSeconds >= 60 ? t("canvas.generationTask.elapsedMinutes", { minutes: Math.floor(elapsedSeconds / 60), seconds: elapsedSeconds % 60 }) : t("canvas.generationTask.elapsed", { seconds: elapsedSeconds });
    const actionButtonClass = "flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10";

    return (
        <div className="flex items-start gap-2 px-3 py-2.5" style={{ borderTop: first ? undefined : `1px solid ${theme.toolbar.border}` }}>
            <KindIcon className="mt-0.5 size-4 shrink-0" style={{ color: theme.node.muted }} />
            <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium leading-5" style={{ color: theme.node.text }} title={title}>
                    {title}
                </div>
                {task.status === "submission_unknown" ? (
                    <div className="mt-0.5 flex items-center gap-1 text-[11px] font-medium leading-4" style={{ color: WARNING_COLOR }}>
                        <TriangleAlert className="size-3.5 shrink-0" />
                        {t("canvas.generationTask.unknownWarning")}
                        {task.source === "agent" ? (
                            <span className="font-normal" style={{ color: theme.node.muted }}>
                                · {t("canvas.generationTask.sourceAgent")}
                            </span>
                        ) : null}
                    </div>
                ) : (
                    <div className="mt-0.5 text-[11px] leading-4" style={{ color: theme.node.muted }}>
                        {task.status === "queued" ? `${t("canvas.generationTask.statusQueued")}${queuePosition ? ` · ${t("canvas.generationTask.queuePosition", { position: queuePosition })}` : ""}` : null}
                        {task.status === "running" ? `${t("canvas.generationTask.statusRunning")} · ${elapsed}` : null}
                        {task.status === "succeeded" ? t("canvas.generationTask.statusSucceeded") : null}
                        {task.status === "failed" ? t("canvas.generationTask.statusFailed") : null}
                        {task.status === "cancelled" ? t("canvas.generationTask.statusCancelled") : null}
                        {task.source === "agent" ? ` · ${t("canvas.generationTask.sourceAgent")}` : null}
                        {projectName ? ` · ${projectName}` : null}
                    </div>
                )}
                {task.status === "failed" && task.error ? (
                    <div className="mt-0.5 truncate text-[11px] leading-4" style={{ color: ERROR_COLOR }} title={task.error}>
                        {task.error}
                    </div>
                ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                {task.nodeId && onFocusNode ? (
                    <button type="button" className={actionButtonClass} style={{ color: theme.toolbar.item }} onClick={() => onFocusNode(task.nodeId!)} aria-label={t("canvas.generationTask.locate")}>
                        <Crosshair className="size-3.5" />
                        {t("canvas.generationTask.locate")}
                    </button>
                ) : null}
                {isActive && controls ? (
                    <button type="button" className={actionButtonClass} style={{ color: theme.toolbar.item }} onClick={() => controls.cancel(task.id)} aria-label={t("canvas.generationTask.cancel")}>
                        <X className="size-3.5" />
                        {t("canvas.generationTask.cancel")}
                    </button>
                ) : null}
                {canRetry ? (
                    <button type="button" className={actionButtonClass} style={{ color: theme.toolbar.item }} onClick={() => controls!.retry(task)} aria-label={t("canvas.generationTask.retry")}>
                        <RotateCcw className="size-3.5" />
                        {t("canvas.generationTask.retry")}
                    </button>
                ) : null}
            </div>
        </div>
    );
}
