import { memo, useEffect, useRef } from "react";
import { BookOpen, Bot, Download, Home, Images, LayoutGrid, ListChecks, Menu, PanelLeftClose, PanelLeftOpen, Plus, Redo2, Scissors, Search, Trash2, Undo2, Upload } from "lucide-react";
import { Dropdown, Tooltip } from "antd";
import { useTranslation } from "react-i18next";

import { UserStatusActions } from "@/components/layout/user-status-actions";
import { canvasThemes } from "@/lib/canvas-theme";
import { useCanvasChromeStore } from "@/stores/use-canvas-chrome-store";
import { useCanvasSidePanelStore } from "@/stores/use-canvas-side-panel-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { useAgentStore } from "@/stores/use-agent-store";
import { DOCS_URL } from "@/constant/env";

export const CanvasTopBar = memo(function CanvasTopBar({
    title,
    titleDraft,
    isTitleEditing,
    onTitleDraftChange,
    onStartTitleEditing,
    onFinishTitleEditing,
    onCancelTitleEditing,
    canUndo,
    canRedo,
    onHome,
    onProjects,
    onCreateProject,
    onDeleteProject,
    onExportProject,
    onImportImage,
    onOpenPlugins,
    onUndo,
    onRedo,
    agentOpen,
    compactAgentStatus,
    onToggleAgent,
    taskBadge,
    tasksActive,
    onOpenTasks,
}: {
    title: string;
    titleDraft: string;
    isTitleEditing: boolean;
    onTitleDraftChange: (value: string) => void;
    onStartTitleEditing: () => void;
    onFinishTitleEditing: () => void;
    onCancelTitleEditing: () => void;
    canUndo: boolean;
    canRedo: boolean;
    onHome: () => void;
    onProjects: () => void;
    onCreateProject: () => void;
    onDeleteProject: () => void;
    onExportProject: () => void;
    onImportImage: () => void;
    onOpenPlugins: () => void;
    onUndo: () => void;
    onRedo: () => void;
    agentOpen: boolean;
    compactAgentStatus: { connected: boolean; enabled: boolean; activity: string };
    onToggleAgent: () => void;
    taskBadge: number;
    tasksActive: boolean;
    onOpenTasks: () => void;
}) {
    const colorTheme = useThemeStore((state) => state.theme);
    const { t } = useTranslation();
    const theme = canvasThemes[colorTheme];
    const titleRef = useRef<HTMLDivElement>(null);
    const timelineOpen = useCanvasChromeStore((state) => state.timelineOpen);
    const setTimelineOpen = useCanvasChromeStore((state) => state.setTimelineOpen);
    const sidePanelOpen = useCanvasSidePanelStore((state) => state.panelOpen);
    const toggleSidePanel = useCanvasSidePanelStore((state) => state.togglePanel);
    const agentPendingCount = useAgentStore((state) => state.pendingAsks.length);
    const commandPaletteOpen = useCanvasChromeStore((state) => state.commandPaletteOpen);
    const toggleCommandPalette = useCanvasChromeStore((state) => state.toggleCommandPalette);

    useEffect(() => {
        if (!isTitleEditing) return;
        const close = (event: PointerEvent) => {
            if (!titleRef.current?.contains(event.target as Node)) onFinishTitleEditing();
        };
        document.addEventListener("pointerdown", close, true);
        return () => document.removeEventListener("pointerdown", close, true);
    }, [isTitleEditing, onFinishTitleEditing]);

    return (
        <>
            <div className="pointer-events-none absolute left-0 right-0 top-0 z-50 flex h-11 items-center gap-2 px-2.5 pt-2">
                <div className="pointer-events-auto flex min-w-0 max-w-[min(360px,34vw)] items-center gap-1 rounded-full border py-1 pl-1 pr-2.5 shadow-lg backdrop-blur max-[760px]:max-w-[150px]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, boxShadow: theme.toolbar.surfaceShadow }}>
                    <Tooltip title={sidePanelOpen ? t("canvas.collapsePanel") : t("canvas.expandPanel")}>
                        <button
                            type="button"
                            onClick={toggleSidePanel}
                            aria-label={sidePanelOpen ? t("canvas.collapsePanel") : t("canvas.expandPanel")}
                            className="grid size-7 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.node.text }}
                        >
                            {sidePanelOpen ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
                        </button>
                    </Tooltip>
                    <Dropdown
                        trigger={["click"]}
                        menu={{
                            items: [
                                { key: "home", icon: <Home className="size-4" />, label: t("canvas.home"), onClick: onHome },
                                ...(DOCS_URL ? [{ key: "docs", icon: <BookOpen className="size-4" />, label: t("canvas.docs"), onClick: () => window.open(DOCS_URL, "_blank", "noopener,noreferrer") }] : []),
                                { key: "projects", icon: <Images className="size-4" />, label: t("canvas.projects"), onClick: onProjects },
                                { type: "divider" },
                                { key: "new", icon: <Plus className="size-4" />, label: t("canvas.create"), onClick: onCreateProject },
                                { key: "delete", danger: true, icon: <Trash2 className="size-4" />, label: t("canvas.deleteCurrent"), onClick: onDeleteProject },
                                { type: "divider" },
                                { key: "import", icon: <Upload className="size-4" />, label: t("canvas.importAsset"), onClick: onImportImage },
                                { key: "export", icon: <Download className="size-4" />, label: t("canvas.exportCurrent"), onClick: onExportProject },
                                { type: "divider" },
                                { key: "undo", disabled: !canUndo, icon: <Undo2 className="size-4" />, label: <MenuLabel text={t("canvas.undo")} shortcut="⌘ Z" />, onClick: onUndo },
                                { key: "redo", disabled: !canRedo, icon: <Redo2 className="size-4" />, label: <MenuLabel text={t("canvas.redo")} shortcut="⌘ ⇧ Z / ⌘ Y" />, onClick: onRedo },
                            ],
                        }}
                    >
                        <button type="button" className="grid size-7 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.text }} aria-label={t("canvas.openMenu")}>
                            <Menu className="size-4" />
                        </button>
                    </Dropdown>

                    <div ref={titleRef} className="flex min-w-0 items-center gap-2">
                        {isTitleEditing ? (
                            <input
                                autoFocus
                                value={titleDraft}
                                onChange={(event) => onTitleDraftChange(event.target.value)}
                                onBlur={onFinishTitleEditing}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") onFinishTitleEditing();
                                    if (event.key === "Escape") onCancelTitleEditing();
                                }}
                                className="max-w-[220px] bg-transparent max-[900px]:max-w-[110px] max-[620px]:hidden p-0 text-left text-sm font-semibold tracking-normal outline-none"
                                style={{ color: theme.node.text }}
                            />
                        ) : (
                            <button
                                type="button"
                                className="max-w-[220px] truncate max-[900px]:max-w-[110px] max-[620px]:hidden border-b border-dashed border-transparent text-left text-sm font-semibold tracking-normal transition hover:border-current"
                                onDoubleClick={onStartTitleEditing}
                                title={t("canvas.renameHint")}
                            >
                                {title}
                            </button>
                        )}
                    </div>
                    <CompactAgentStatus status={compactAgentStatus} />
                </div>

                <div data-canvas-top-center className="pointer-events-none absolute left-1/2 top-2 flex max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-2 max-[1100px]:scale-[.86] max-[820px]:scale-[.74] max-[640px]:scale-[.64]">
                <div className="pointer-events-auto flex shrink-0 items-center gap-0.5 rounded-full border p-0.5 shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, boxShadow: theme.toolbar.surfaceShadow }} role="tablist" aria-label={t("canvas.shell.viewSwitch", { defaultValue: "画布与时间线切换" })}>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={!timelineOpen}
                        onClick={() => setTimelineOpen(false)}
                        className="flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition"
                        style={!timelineOpen ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText, boxShadow: `inset 0 0 0 1px ${theme.node.activeStroke}` } : { color: theme.toolbar.item }}
                    >
                        <LayoutGrid className="size-3.5" />
                        {t("canvas.shell.canvasTab", { defaultValue: "画布" })}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={timelineOpen}
                        onClick={() => setTimelineOpen(true)}
                        className="flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition"
                        style={timelineOpen ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText, boxShadow: `inset 0 0 0 1px ${theme.node.activeStroke}` } : { color: theme.toolbar.item }}
                    >
                        <Scissors className="size-3.5" />
                        {t("canvas.shell.timelineTab", { defaultValue: "时间线" })}
                    </button>
                </div>

                <div className="pointer-events-auto flex shrink-0 items-center gap-1 rounded-full border py-1 pl-1.5 pr-1 shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, boxShadow: theme.toolbar.surfaceShadow }}>
                    <Tooltip title={t("canvas.commandPalette.openHint")}>
                        <button
                            type="button"
                            aria-pressed={commandPaletteOpen}
                            aria-label={t("canvas.commandPalette.title")}
                            onClick={toggleCommandPalette}
                            className="flex h-8 items-center gap-1.5 rounded-full px-2.5 text-sm transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ background: commandPaletteOpen ? theme.toolbar.activeBg : "transparent", color: theme.node.text }}
                        >
                            <Search className="size-4" />
                            <span className="hidden xl:inline">{t("canvas.commandPalette.entry")}</span>
                            <kbd className="rounded-md border px-1.5 py-0.5 text-[10px] leading-none max-lg:hidden" style={{ borderColor: theme.toolbar.border, background: theme.node.fill, color: theme.node.muted }}>
                                Ctrl K
                            </kbd>
                        </button>
                    </Tooltip>
                    <button
                        type="button"
                        onClick={onOpenTasks}
                        className="relative flex h-8 items-center gap-1.5 rounded-full px-2.5 text-sm transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ background: tasksActive ? theme.toolbar.activeBg : "transparent", color: theme.node.text }}
                    >
                        <ListChecks className="size-4" />
                        <span className="max-lg:hidden">{t("canvas.generationTask.title")}</span>
                        {taskBadge > 0 ? (
                            <span className="absolute -right-0.5 -top-0.5 grid h-[16px] min-w-[16px] place-items-center rounded-full px-1 text-[10px] font-bold text-white" style={{ background: theme.error.strong }}>
                                {taskBadge > 99 ? "99+" : taskBadge}
                            </span>
                        ) : null}
                    </button>
                    {/* 快捷键说明入口只保留缩放胶囊 ? 一处（差距表 M20），顶栏不再重复。 */}
                    <UserStatusActions variant="canvas" onOpenPlugins={onOpenPlugins} />
                    <span className="h-6 w-px" style={{ background: theme.toolbar.border }} />
                    <button
                        type="button"
                        aria-pressed={agentOpen}
                        title={t("canvas.openAgent")}
                        className="relative flex h-8 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition hover:opacity-85"
                        style={agentOpen ? { background: theme.primary.bg, color: theme.primary.text } : { background: theme.toolbar.activeBg, color: theme.toolbar.activeText }}
                        onClick={onToggleAgent}
                    >
                        <Bot className="size-4" />
                        Agent
                        <span className="size-1.5 rounded-full" style={{ background: compactAgentStatus.connected ? "#22c55e" : compactAgentStatus.enabled ? "#f59e0b" : theme.node.faint }} />
                        {agentPendingCount > 0 ? (
                            <span className="absolute -right-1 -top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full px-1 text-[10px] font-bold text-white" style={{ background: theme.error.strong }}>
                                {agentPendingCount > 99 ? "99+" : agentPendingCount}
                            </span>
                        ) : null}
                    </button>
                </div>
                </div>
            </div>
        </>
    );
});

function MenuLabel({ text, shortcut }: { text: string; shortcut: string }) {
    return (
        <span className="flex min-w-36 items-center justify-between gap-8">
            <span>{text}</span>
            <span className="text-xs opacity-45">{shortcut}</span>
        </span>
    );
}

function CompactAgentStatus({ status }: { status: { connected: boolean; enabled: boolean; activity: string } }) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const { t } = useTranslation();
    const label = status.connected ? t("canvas.agentConnected") : status.enabled ? t("canvas.agentConnecting", { activity: status.activity || t("canvas.connecting") }) : t("canvas.agentDisconnected");
    const dotColor = status.connected ? "#22c55e" : status.enabled ? "#f59e0b" : theme.node.muted;
    return (
        <span className="flex h-8 items-center gap-1.5 text-xs max-[980px]:hidden" style={{ color: status.connected ? "#16a34a" : status.enabled ? "#d97706" : theme.node.muted }} title={label}>
            <span className="size-2 rounded-full" style={{ background: dotColor }} />
            <span className="max-w-[140px] truncate">{label}</span>
        </span>
    );
}

