import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { Popconfirm } from "antd";
import { Camera, ChevronDown, ChevronUp, History, RotateCcw, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    createProjectSnapshot,
    deleteProjectFromTrash,
    deleteProjectSnapshot,
    listProjectSnapshots,
    listProjectTrash,
    purgeExpiredProjectTrash,
    restoreProjectFromTrash,
    trashEntryExpiresAt,
    type ProjectSnapshotEntry,
    type ProjectTrashEntry,
} from "@/lib/canvas/project-versions";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { useThemeStore } from "@/stores/use-theme-store";

const DAY_MS = 24 * 60 * 60 * 1000;

export type ProjectHistoryPanelProps = {
    /** 当前打开项目的最新完整数据（手动快照直接用它建档）；为空时只显示回收站。 */
    currentProject: CanvasProject | null;
    /** 恢复快照：entry.data 是快照时的完整项目数据，集成负责写回 store 并重载画布。 */
    onRestoreSnapshot: (entry: ProjectSnapshotEntry) => void;
    /** 恢复回收站项目：条目已从回收站移除，entry.data 交集成写回项目列表（并清理主存档里对应的 deletedProjects 墓碑）。 */
    onRestoreTrashProject: (entry: ProjectTrashEntry) => void;
    /** 可选：覆盖浮层定位（默认右上，与任务中心/分镜面板同锚点；同屏出现时由挂载方错开）。 */
    style?: CSSProperties;
};

/**
 * 版本历史 + 回收站面板：消费 project-versions 的存储层，自身不碰画布 store。
 * 打开时先触发一次回收站到期清理（清掉的条数会以 notice 显示，不静默）。
 * 存储信封损坏时对应区块显示警告且不提供写操作之外的假成功——写入会被存储层拒绝并以错误行显形。
 */
export function ProjectHistoryPanel({ currentProject, onRestoreSnapshot, onRestoreTrashProject, style }: ProjectHistoryPanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [collapsed, setCollapsed] = useState(false);
    const [snapshots, setSnapshots] = useState<ProjectSnapshotEntry[]>([]);
    const [trash, setTrash] = useState<ProjectTrashEntry[]>([]);
    const [snapshotCorrupt, setSnapshotCorrupt] = useState(false);
    const [trashCorrupt, setTrashCorrupt] = useState(false);
    const [corruptEntryCount, setCorruptEntryCount] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const projectId = currentProject?.id ?? null;

    const reload = useCallback(async () => {
        try {
            const purged = await purgeExpiredProjectTrash().catch(() => []);
            if (purged.length) setNotice(t("history.trash.expiredCleaned", { count: purged.length }));
            const [snapshotResult, trashResult] = await Promise.all([projectId ? listProjectSnapshots(projectId) : null, listProjectTrash()]);
            setSnapshots(snapshotResult?.entries ?? []);
            setSnapshotCorrupt(snapshotResult?.storageCorrupt ?? false);
            setTrash(trashResult.entries);
            setTrashCorrupt(trashResult.storageCorrupt);
            setCorruptEntryCount((snapshotResult?.corruptEntryCount ?? 0) + trashResult.corruptEntryCount);
        } catch (loadError) {
            setError(t("history.error.loadFailed", { message: loadError instanceof Error ? loadError.message : String(loadError) }));
        }
    }, [projectId, t]);

    useEffect(() => {
        void reload();
    }, [reload]);

    const runMutation = async (action: () => Promise<void>) => {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
            await action();
            await reload();
        } catch (mutationError) {
            setError(t("history.error.operationFailed", { message: mutationError instanceof Error ? mutationError.message : String(mutationError) }));
        } finally {
            setBusy(false);
        }
    };

    const handleCreateSnapshot = () => {
        if (!currentProject) return;
        void runMutation(async () => {
            const result = await createProjectSnapshot(currentProject, { kind: "manual" });
            if (!result.created) setNotice(t("history.snapshot.unchanged"));
            else if (result.pruned.length) setNotice(t("history.snapshot.pruned", { count: result.pruned.length }));
        });
    };

    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };
    const flatButton = "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50";

    if (collapsed) {
        return (
            <div className="absolute right-4 top-[76px] z-40" style={style} {...stop}>
                <button
                    type="button"
                    className="flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs shadow-lg backdrop-blur transition hover:opacity-80"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={() => setCollapsed(false)}
                    aria-label={t("history.expand")}
                >
                    <History className="size-3.5" />
                    {t("history.title")}
                    <ChevronDown className="size-3.5" style={{ color: theme.node.muted }} />
                </button>
            </div>
        );
    }

    return (
        <div className="absolute right-4 top-[76px] z-40 flex max-h-[76vh] w-[320px] flex-col overflow-hidden rounded-xl border shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, ...style }} {...stop}>
            <div className="flex items-center justify-between px-3 py-2">
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.text }}>
                    <History className="size-3.5 shrink-0" />
                    {t("history.title")}
                </span>
                <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => setCollapsed(true)} aria-label={t("history.collapse")}>
                    <ChevronUp className="size-4" />
                </button>
            </div>

            <div className="min-h-0 overflow-y-auto px-3 pb-3">
                {error ? (
                    <p className="pb-2 text-[11px] leading-relaxed" style={{ color: theme.error.strong }}>
                        {error}
                    </p>
                ) : null}
                {notice ? (
                    <p className="pb-2 text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                        {notice}
                    </p>
                ) : null}
                {corruptEntryCount > 0 ? (
                    <p className="pb-2 text-[11px] leading-relaxed" style={{ color: theme.error.strong }}>
                        {t("history.error.corruptEntries", { count: corruptEntryCount })}
                    </p>
                ) : null}

                <div className="flex items-center justify-between pt-1">
                    <span className="text-[11px] font-medium" style={{ color: theme.node.muted }}>
                        {t("history.snapshot.title")}
                    </span>
                    {currentProject ? (
                        <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} disabled={busy || snapshotCorrupt} onClick={handleCreateSnapshot}>
                            <Camera className="size-3.5" />
                            {t("history.snapshot.create")}
                        </button>
                    ) : null}
                </div>
                {!currentProject ? (
                    <p className="py-2 text-[11px]" style={{ color: theme.node.faint }}>
                        {t("history.snapshot.noProject")}
                    </p>
                ) : snapshotCorrupt ? (
                    <p className="py-2 text-[11px] leading-relaxed" style={{ color: theme.error.strong }}>
                        {t("history.error.storageCorrupt")}
                    </p>
                ) : snapshots.length === 0 ? (
                    <p className="py-2 text-[11px]" style={{ color: theme.node.faint }}>
                        {t("history.snapshot.empty")}
                    </p>
                ) : (
                    <ul className="divide-y" style={{ borderColor: theme.toolbar.border }}>
                        {snapshots.map((entry) => (
                            <li key={entry.id} className="flex items-center gap-2 py-2">
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-xs" style={{ color: theme.node.text }}>
                                        {entry.label || (entry.kind === "auto" ? t("history.snapshot.auto") : t("history.snapshot.manual"))}
                                    </p>
                                    <p className="text-[11px]" style={{ color: theme.node.faint }}>
                                        {new Date(entry.createdAt).toLocaleString()} · {t("history.snapshot.meta", { count: entry.data.nodes.length })}
                                    </p>
                                </div>
                                <Popconfirm title={t("history.snapshot.restoreConfirm")} disabled={busy} onConfirm={() => onRestoreSnapshot(entry)}>
                                    <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} disabled={busy}>
                                        <RotateCcw className="size-3.5" />
                                        {t("history.snapshot.restore")}
                                    </button>
                                </Popconfirm>
                                <Popconfirm title={t("history.snapshot.deleteConfirm")} disabled={busy} onConfirm={() => void runMutation(() => deleteProjectSnapshot(entry.projectId, entry.id).then(() => undefined))}>
                                    <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50" style={{ color: theme.node.muted }} disabled={busy} aria-label={t("history.snapshot.delete")}>
                                        <Trash2 className="size-3.5" />
                                    </button>
                                </Popconfirm>
                            </li>
                        ))}
                    </ul>
                )}

                <div className="flex items-center justify-between pt-3">
                    <span className="text-[11px] font-medium" style={{ color: theme.node.muted }}>
                        {t("history.trash.title")}
                    </span>
                </div>
                {trashCorrupt ? (
                    <p className="py-2 text-[11px] leading-relaxed" style={{ color: theme.error.strong }}>
                        {t("history.error.storageCorrupt")}
                    </p>
                ) : trash.length === 0 ? (
                    <p className="py-2 text-[11px]" style={{ color: theme.node.faint }}>
                        {t("history.trash.empty")}
                    </p>
                ) : (
                    <ul className="divide-y" style={{ borderColor: theme.toolbar.border }}>
                        {trash.map((entry) => (
                            <li key={entry.id} className="flex items-center gap-2 py-2">
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-xs" style={{ color: theme.node.text }}>
                                        {entry.title}
                                    </p>
                                    <p className="text-[11px]" style={{ color: theme.node.faint }}>
                                        {new Date(entry.deletedAt).toLocaleString()} · {t("history.trash.expiresIn", { days: Math.max(0, Math.ceil((trashEntryExpiresAt(entry) - Date.now()) / DAY_MS)) })}
                                    </p>
                                </div>
                                <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} disabled={busy} onClick={() => void runMutation(async () => {
                                    const restored = await restoreProjectFromTrash(entry.id);
                                    if (restored) onRestoreTrashProject(restored);
                                })}>
                                    <RotateCcw className="size-3.5" />
                                    {t("history.trash.restore")}
                                </button>
                                <Popconfirm title={t("history.trash.deleteConfirm")} disabled={busy} onConfirm={() => void runMutation(() => deleteProjectFromTrash(entry.id).then(() => undefined))}>
                                    <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50" style={{ color: theme.error.strong }} disabled={busy} aria-label={t("history.trash.deleteForever")}>
                                        <Trash2 className="size-3.5" />
                                    </button>
                                </Popconfirm>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
}
