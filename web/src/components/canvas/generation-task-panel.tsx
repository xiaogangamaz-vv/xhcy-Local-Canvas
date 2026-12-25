import { useEffect, useMemo, useState } from "react";
import { App } from "antd";
import { AudioLines, ChevronDown, ChevronUp, Crosshair, FileText, Image as ImageIcon, ListTodo, LoaderCircle, RotateCcw, Trash2, TriangleAlert, Video as VideoIcon, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { cancelDubbingTask } from "@/lib/canvas/dubbing";
import { getGenerationControls } from "@/lib/canvas/generation-controls";
import { generationStopCopyKeys } from "@/lib/canvas/generation-stop-copy";
import { mergeGenerationHistory, readWorkbenchHistoryEntries, type UnifiedGenerationHistoryEntry, type WorkbenchHistoryEntry } from "@/lib/canvas/generation-history";
import { cancelQueuedGeneration, getGenerationQueuePosition } from "@/lib/canvas/generation-scheduler";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { generationTaskRetentionRisk, isGenerationTaskTerminal, useGenerationTaskStore, type GenerationTaskRecord } from "@/stores/use-generation-task-store";
import { planVideoRecovery, summarizeRecovery } from "@/lib/canvas/video-recovery";
import { useThemeStore } from "@/stores/use-theme-store";
import { formatDurationMs } from "@/lib/asset-folders";
import { resolveMediaUrl } from "@/services/file-storage";
import { resolveImageUrl } from "@/services/image-storage";
import { useCanvasPreferencesStore } from "@/stores/use-canvas-preferences-store";

const RECENT_WINDOW_MS = 60 * 60 * 1000;
// The history section renders at most this many finished tasks; the panel says so in plain text.
const HISTORY_LIMIT = 100;

type HistoryFilter = "all" | "succeeded" | "failed";
type SourceFilter = "all" | "canvas" | "agent" | "workbench";
const WARNING_COLOR = "#d97706";

const KIND_ICONS = { image: ImageIcon, video: VideoIcon, audio: AudioLines, text: FileText } as const;

type GenerationControls = ReturnType<typeof getGenerationControls>;

type GenerationTaskPanelProps = {
    onFocusNode?: (nodeId: string) => void;
    /** 是否打开（受控）：由挂载方（顶栏任务入口）控制，关闭时面板不渲染。 */
    open: boolean;
    /** 关闭回调：头部收起按钮触发，由挂载方置 open=false。 */
    onClose: () => void;
};

export function GenerationTaskPanel({ onFocusNode, open, onClose }: GenerationTaskPanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const tasks = useGenerationTaskStore((state) => state.tasks);
    const clearFinished = useGenerationTaskStore((state) => state.clearFinished);
    const projects = useCanvasStore((state) => state.projects);
    const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("all");
    const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
    const [now, setNow] = useState(() => Date.now());
    const [workbenchEntries, setWorkbenchEntries] = useState<WorkbenchHistoryEntry[]>([]);
    const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);

    // 统一历史（读模型）：生图/视频工作台的本地日志经 generation-history 归一后并入下方历史区；
    // 进行中与近期问题区仍只认任务记录。任务列表一变就重读，让刚结束的工作台批次及时出现。
    useEffect(() => {
        let cancelled = false;
        void readWorkbenchHistoryEntries().then((entries) => {
            if (!cancelled) setWorkbenchEntries(entries);
        });
        return () => {
            cancelled = true;
        };
    }, [tasks]);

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
    // The merged list is unified entries: task entries render through TaskRow (looked up by id),
    // workbench entries are read-only rows. Dedupe runs against the full task list inside
    // mergeGenerationHistory, so a workbench log stamped with a task id never doubles its task row.
    const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
    const history = useMemo(() => {
        const problemIds = new Set(recentProblems.map((task) => task.id));
        const eligibleTaskIds = new Set(
            tasks
                .filter((task) => isGenerationTaskTerminal(task.status) && !problemIds.has(task.id))
                .filter((task) => historyFilter === "all" || task.status === historyFilter)
                .filter((task) => sourceFilter === "all" || (sourceFilter !== "workbench" && task.source === sourceFilter))
                .map((task) => task.id),
        );
        return mergeGenerationHistory(tasks, workbenchEntries).filter((entry) => {
            if (entry.source === "task") return eligibleTaskIds.has(entry.id);
            if (sourceFilter === "canvas" || sourceFilter === "agent") return false;
            return historyFilter === "all" || entry.status === historyFilter;
        });
    }, [tasks, recentProblems, historyFilter, sourceFilter, workbenchEntries]);
    const visibleHistory = useMemo(() => history.slice(0, HISTORY_LIMIT), [history]);
    const hasFinished = useMemo(() => tasks.some((task) => isGenerationTaskTerminal(task.status)) || workbenchEntries.length > 0, [tasks, workbenchEntries]);
    const visible = active.length > 0 || recentProblems.length > 0 || hasFinished;
    const retentionRisk = useMemo(() => generationTaskRetentionRisk(tasks), [tasks]);
    const recoveryCounts = useMemo(() => {
        const nodes = projects.flatMap((project) => project.nodes || []);
        return summarizeRecovery(planVideoRecovery(nodes, tasks));
    }, [projects, tasks]);
    const showRecoveryCounts = recoveryCounts.poll + recoveryCounts.verify + recoveryCounts["not-sent"] > 0;

    useEffect(() => {
        if (!active.length && !recentProblems.length) return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [active.length, recentProblems.length]);

    if (!open || !visible) return null;

    const controls = getGenerationControls();
    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };

    return (
        <div className="absolute right-3 top-[52px] z-40 w-[320px] overflow-hidden rounded-xl border shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} {...stop}>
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
                <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={onClose} aria-label={t("canvas.generationTask.collapse")}>
                    <ChevronUp className="size-4" />
                </button>
            </div>
            {retentionRisk.atLimit && (retentionRisk.activeCount > 0 || retentionRisk.unknownCount > 0) ? (
                <div className="flex items-start gap-1.5 px-3 py-2 text-[11px] font-medium leading-4" style={{ color: WARNING_COLOR, borderTop: `1px solid ${theme.toolbar.border}` }}>
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                    <span>{t("canvas.generationTask.retentionRisk", { limit: retentionRisk.limit, active: retentionRisk.activeCount, unknown: retentionRisk.unknownCount })}</span>
                </div>
            ) : null}
            {showRecoveryCounts ? (
                <div className="px-3 py-1.5 text-[11px] leading-4" style={{ color: theme.node.muted, borderTop: `1px solid ${theme.toolbar.border}` }}>
                    {t("canvas.generationTask.recoveryCounts", { reconcile: recoveryCounts.reconcile, poll: recoveryCounts.poll, verify: recoveryCounts.verify, notSent: recoveryCounts["not-sent"] })}
                </div>
            ) : null}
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
                            {(["all", "canvas", "agent", "workbench"] as SourceFilter[]).map((filter) => (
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
                        {visibleHistory.map((entry) => {
                            const expanded = expandedHistoryId === `${entry.source}:${entry.id}`;
                            const onToggleDetail = () => setExpandedHistoryId(expanded ? null : `${entry.source}:${entry.id}`);
                            if (entry.source !== "task") return <WorkbenchHistoryRow key={`${entry.source}:${entry.id}`} entry={entry} theme={theme} expanded={expanded} onToggleDetail={onToggleDetail} />;
                            const task = taskById.get(entry.id);
                            if (!task) return null;
                            return <TaskRow key={task.id} task={task} now={now} controls={controls} onFocusNode={onFocusNode} theme={theme} first={false} projectName={task.projectId ? projectNames.get(task.projectId) || task.projectId.slice(0, 8) : undefined} entry={entry} expanded={expanded} onToggleDetail={onToggleDetail} />;
                        })}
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

function TaskRow({ task, now, controls, onFocusNode, theme, first, projectName, entry, expanded, onToggleDetail }: { task: GenerationTaskRecord; now: number; controls: GenerationControls | null; onFocusNode?: (nodeId: string) => void; theme: CanvasTheme; first: boolean; projectName?: string; entry?: UnifiedGenerationHistoryEntry; expanded?: boolean; onToggleDetail?: () => void }) {
    const { t } = useTranslation();
    const { modal, message } = App.useApp();
    const [upstreamDraft, setUpstreamDraft] = useState("");
    const [showUpstreamInput, setShowUpstreamInput] = useState(false);
    const KindIcon = KIND_ICONS[task.kind];
    const title = task.promptSummary || task.model || t(`canvas.nodeTypes.${task.kind}`);
    const isActive = task.status === "queued" || task.status === "running";
    // 配音任务不提供重试：运行本体在配音对话框里，重跑要在对话框内重新选句开跑。
    const canRetry = (task.status === "failed" || task.status === "cancelled") && Boolean(controls) && task.source !== "dubbing";
    // Tasks waiting on the generation scheduler show their 1-based queue position; records that
    // are only labelled "queued" (e.g. an unconsumed workbench command) have no position.
    const queuePosition = task.status === "queued" ? getGenerationQueuePosition(task.id) : 0;
    const elapsedSeconds = Math.max(0, Math.floor((now - new Date(task.createdAt).getTime()) / 1000));
    const elapsed = elapsedSeconds >= 60 ? t("canvas.generationTask.elapsedMinutes", { minutes: Math.floor(elapsedSeconds / 60), seconds: elapsedSeconds % 60 }) : t("canvas.generationTask.elapsed", { seconds: elapsedSeconds });
    const actionButtonClass = "flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10";

    return (
        <div className="flex flex-wrap items-start gap-2 px-3 py-2.5" style={{ borderTop: first ? undefined : `1px solid ${theme.toolbar.border}` }}>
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
                        {task.source === "dubbing" ? ` · ${t("canvas.generationTask.sourceDubbing")}` : null}
                        {task.successCount !== undefined || task.failCount !== undefined ? ` · ${t("canvas.generationTask.statusSucceeded")} ${task.successCount ?? 0} / ${t("canvas.generationTask.statusFailed")} ${task.failCount ?? 0}` : null}
                        {projectName ? ` · ${projectName}` : null}
                    </div>
                )}
                {task.status === "submission_unknown" ? (
                    <div className="mt-1.5 space-y-1.5">
                        <div className="flex flex-wrap gap-1">
                            <button type="button" className={actionButtonClass} style={{ color: theme.toolbar.item }} onClick={() => { void navigator.clipboard?.writeText(task.clientOperationId).then(() => message.success(task.clientOperationId)); }}>
                                {t("canvas.generationTask.copyOperationId")}
                            </button>
                            {controls?.resumeUnknown ? (
                                <button type="button" className={actionButtonClass} style={{ color: theme.toolbar.item }} onClick={() => setShowUpstreamInput((v) => !v)}>
                                    {t("canvas.generationTask.fillUpstream")}
                                </button>
                            ) : null}
                            {controls ? (
                                <button type="button" className={actionButtonClass} style={{ color: theme.toolbar.item }} onClick={() => modal.confirm({ title: t("canvas.generationTask.newAttemptTitle"), content: t("canvas.generationTask.newAttemptContent"), okText: t("canvas.generationTask.newAttempt"), cancelText: t("common.cancel"), okButtonProps: { danger: true }, onOk: () => controls.retry(task) })}>
                                    {t("canvas.generationTask.newAttempt")}
                                </button>
                            ) : null}
                        </div>
                        {showUpstreamInput && controls?.resumeUnknown ? (
                            <div className="flex items-center gap-1">
                                <input value={upstreamDraft} onChange={(event) => setUpstreamDraft(event.target.value)} placeholder={t("canvas.generationTask.upstreamPlaceholder")} className="min-w-0 flex-1 rounded-md border bg-transparent px-1.5 py-1 text-[11px] outline-none" style={{ borderColor: theme.toolbar.border, color: theme.node.text }} />
                                <button type="button" disabled={!upstreamDraft.trim()} className={actionButtonClass} style={{ color: theme.toolbar.item }} onClick={() => controls.resumeUnknown?.(task, upstreamDraft)}>
                                    {t("canvas.generationTask.resumePoll")}
                                </button>
                            </div>
                        ) : null}
                        {task.error ? <div className="truncate text-[11px] leading-4" style={{ color: theme.node.muted }} title={task.error}>{task.error}</div> : null}
                    </div>
                ) : null}
                {(task.status === "failed" || task.status === "cancelled") && task.error ? (
                    <div className="mt-0.5 truncate text-[11px] leading-4" style={{ color: task.status === "failed" ? theme.error.strong : theme.node.muted }} title={task.error}>
                        {task.error}
                    </div>
                ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                {entry && onToggleDetail ? (
                    <button type="button" className={actionButtonClass} style={{ color: theme.toolbar.item }} onClick={onToggleDetail} aria-expanded={Boolean(expanded)} aria-label={t("canvas.generationTask.detail")}>
                        {expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                        {t("canvas.generationTask.detail")}
                    </button>
                ) : null}
                {task.nodeId && onFocusNode ? (
                    <button type="button" className={actionButtonClass} style={{ color: theme.toolbar.item }} onClick={() => onFocusNode(task.nodeId!)} aria-label={t("canvas.generationTask.locate")}>
                        <Crosshair className="size-3.5" />
                        {t("canvas.generationTask.locate")}
                    </button>
                ) : null}
                {isActive && (controls || task.source === "dubbing") ? (
                    <button
                        type="button"
                        className={actionButtonClass}
                        style={{ color: theme.toolbar.item }}
                        onClick={() => {
                            const cancelTask = () => {
                                if (task.source === "dubbing") {
                                    // 配音取消：排队中先由调度器结清排队记录，运行中再转发到对话框的 AbortController。
                                    cancelQueuedGeneration(task.id);
                                    cancelDubbingTask(task.id);
                                } else {
                                    controls?.cancel(task.id);
                                }
                            };
                            // Queued tasks never submitted anything: cancel immediately in one
                            // click. Running tasks get the same stop confirmation (and the same
                            // consequence copy) as the node panel stop button.
                            if (task.status !== "running") {
                                cancelTask();
                                return;
                            }
                            const keys = generationStopCopyKeys({ phase: "running", kind: task.kind });
                            modal.confirm({
                                title: t(keys.title),
                                content: t(keys.description),
                                okText: t(keys.ok),
                                cancelText: t(keys.cancel),
                                okButtonProps: { danger: true },
                                onOk: cancelTask,
                            });
                        }}
                        aria-label={t("canvas.generationTask.cancel")}
                    >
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
            {entry && expanded ? <HistoryDetail entry={entry} theme={theme} /> : null}
        </div>
    );
}

/**
 * 工作台日志在统一历史里的只读行：这些记录归工作台页面自己的日志存储所有，任务中心只展示
 * 不操作（无取消/重试/定位）；成败口径来自日志本身，视频 pending 显示为「状态未知」。
 */
function WorkbenchHistoryRow({ entry, theme, expanded, onToggleDetail }: { entry: UnifiedGenerationHistoryEntry; theme: CanvasTheme; expanded?: boolean; onToggleDetail?: () => void }) {
    const { t } = useTranslation();
    const KindIcon = KIND_ICONS[entry.kind];
    const title = entry.title || entry.model || t(`canvas.nodeTypes.${entry.kind}`);
    const sourceLabel = entry.source === "image-workbench" ? t("canvas.generationTask.sourceWorkbenchImage") : t("canvas.generationTask.sourceWorkbenchVideo");
    const statusLabel = entry.status === "succeeded" ? t("canvas.generationTask.statusSucceeded") : entry.status === "failed" ? t("canvas.generationTask.statusFailed") : t("canvas.generationTask.statusUnknown");
    const counts =
        entry.successCount !== undefined || entry.failCount !== undefined
            ? ` · ${t("canvas.generationTask.statusSucceeded")} ${entry.successCount ?? 0} / ${t("canvas.generationTask.statusFailed")} ${entry.failCount ?? 0}`
            : "";

    const durationLabel = formatDurationMs(entry.durationMs);
    return (
        <div className="flex flex-wrap items-start gap-2 px-3 py-2.5" style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
            <KindIcon className="mt-0.5 size-4 shrink-0" style={{ color: theme.node.muted }} />
            <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium leading-5" style={{ color: theme.node.text }} title={title}>
                    {title}
                </div>
                <div className="mt-0.5 text-[11px] leading-4" style={{ color: theme.node.muted }}>
                    {statusLabel} · {sourceLabel}
                    {entry.model ? ` · ${entry.model}` : null}
                    {counts}
                    {durationLabel ? ` · ${t("canvas.generationTask.detailDuration")} ${durationLabel}` : null}
                </div>
                {entry.status === "failed" && entry.error ? (
                    <div className="mt-0.5 truncate text-[11px] leading-4" style={{ color: theme.error.strong }} title={entry.error}>
                        {entry.error}
                    </div>
                ) : null}
            </div>
            {onToggleDetail ? (
                <button type="button" className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={onToggleDetail} aria-expanded={Boolean(expanded)} aria-label={t("canvas.generationTask.detail")}>
                    {expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                    {t("canvas.generationTask.detail")}
                </button>
            ) : null}
            {expanded ? <HistoryDetail entry={entry} theme={theme} /> : null}
        </div>
    );
}

/**
 * 历史详情查看器（#16）：展开行内详情——完整提示词、模型、时间、生成耗时、错误原文，
 * 以及预览媒体：图片直显，视频悬停播放（跟随全局悬停播放偏好，关时用原生 controls）
 * 并带媒体时长角标。预览 URL 经 storageKey 重新解析（日志里的 blob URL 重载后已死）；
 * 解析不到就显形「无预览」，不挂破图。任务记录不存媒体，详情明说靠定位看节点。
 */
function HistoryDetail({ entry, theme }: { entry: UnifiedGenerationHistoryEntry; theme: CanvasTheme }) {
    const { t } = useTranslation();
    const hoverPlayEnabled = useCanvasPreferencesStore((state) => state.videoHoverPlay);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const [previewFailed, setPreviewFailed] = useState(false);
    const [mediaDurationMs, setMediaDurationMs] = useState<number | undefined>(undefined);
    const preview = entry.preview;

    useEffect(() => {
        let cancelled = false;
        setPreviewUrl(null);
        setPreviewFailed(false);
        if (!preview) return;
        const resolve = preview.kind === "video" ? resolveMediaUrl(preview.storageKey, preview.url || "") : resolveImageUrl(preview.storageKey, preview.url || "");
        void resolve
            .then((url) => {
                if (cancelled) return;
                if (url) setPreviewUrl(url);
                else setPreviewFailed(true);
            })
            .catch(() => {
                if (!cancelled) setPreviewFailed(true);
            });
        return () => {
            cancelled = true;
        };
    }, [preview]);

    const durationLabel = formatDurationMs(entry.durationMs);
    const mediaDurationLabel = formatDurationMs(mediaDurationMs);
    const row = (label: string, value: string) => (
        <div className="flex gap-2 text-[11px] leading-4">
            <span className="w-14 shrink-0" style={{ color: theme.node.faint }}>
                {label}
            </span>
            <span className="min-w-0 whitespace-pre-wrap break-words" style={{ color: theme.node.text }}>
                {value}
            </span>
        </div>
    );
    return (
        <div className="w-full space-y-1.5 rounded-lg border p-2.5" style={{ borderColor: theme.toolbar.border }} data-history-detail={entry.id}>
            {preview && previewUrl ? (
                preview.kind === "video" ? (
                    <div className="relative overflow-hidden rounded-md bg-black">
                        <video
                            src={previewUrl}
                            muted
                            playsInline
                            loop
                            controls={!hoverPlayEnabled}
                            preload="metadata"
                            className="aspect-video w-full object-contain"
                            data-history-video={entry.id}
                            onLoadedMetadata={(event) => setMediaDurationMs(Math.round(event.currentTarget.duration * 1000))}
                            onMouseEnter={(event) => {
                                if (hoverPlayEnabled && !event.buttons) void event.currentTarget.play().catch(() => undefined);
                            }}
                            onMouseLeave={(event) => event.currentTarget.pause()}
                            onError={() => setPreviewFailed(true)}
                        />
                        {mediaDurationLabel ? <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white">{mediaDurationLabel}</span> : null}
                    </div>
                ) : (
                    <img src={previewUrl} alt={entry.title} className="max-h-48 w-full rounded-md object-contain" onError={() => setPreviewFailed(true)} />
                )
            ) : (
                <p className="text-[11px] leading-4" style={{ color: theme.node.muted }}>
                    {t("canvas.generationTask.detailNoPreview")}
                </p>
            )}
            {previewFailed && preview ? (
                <p className="text-[11px] leading-4" style={{ color: theme.error.strong }}>
                    {t("canvas.generationTask.detailNoPreview")}
                </p>
            ) : null}
            {entry.promptSummary ? row(t("canvas.generationTask.detailPrompt"), entry.promptSummary) : null}
            {entry.model ? row(t("canvas.generationTask.detailModel"), entry.model) : null}
            {row(t("canvas.generationTask.detailTime"), new Date(entry.createdAt).toLocaleString())}
            {durationLabel ? row(t("canvas.generationTask.detailDuration"), t("canvas.generationTask.detailDurationValue", { duration: durationLabel })) : null}
            {entry.error ? row(t("canvas.generationTask.detailError"), entry.error) : null}
        </div>
    );
}
