import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
    Bot,
    Box,
    Clapperboard,
    Command,
    Download,
    FileText,
    Focus,
    Globe,
    Group,
    Hand,
    History,
    Image as ImageIcon,
    Keyboard,
    LayoutGrid,
    Lightbulb,
    ListChecks,
    MousePointer2,
    Music2,
    Palette,
    PanelLeft,
    Pin,
    Puzzle,
    Redo2,
    Scissors,
    Search,
    Settings,
    Settings2,
    Sparkles,
    Type,
    Undo2,
    Upload,
    User,
    Video,
    Wand2,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { filterCommandPaletteItems, firstEnabledCommandIndex, flattenCommandPaletteGroups, moveCommandPaletteIndex, type CommandPaletteIconId, type CommandPaletteItem } from "@/lib/canvas/canvas-command-palette";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export type CanvasCommand = CommandPaletteItem & { run: () => void };

const ICONS: Record<CommandPaletteIconId, ReactNode> = {
    tasks: <ListChecks className="size-4" />,
    stage: <Clapperboard className="size-4" />,
    board: <LayoutGrid className="size-4" />,
    subjects: <User className="size-4" />,
    docs: <FileText className="size-4" />,
    history: <History className="size-4" />,
    inspiration: <Lightbulb className="size-4" />,
    agent: <Bot className="size-4" />,
    timeline: <Scissors className="size-4" />,
    sidebar: <PanelLeft className="size-4" />,
    minimap: <Focus className="size-4" />,
    settings: <Settings className="size-4" />,
    plugins: <Puzzle className="size-4" />,
    customActions: <Wand2 className="size-4" />,
    shortcuts: <Keyboard className="size-4" />,
    search: <Search className="size-4" />,
    image: <ImageIcon className="size-4" />,
    video: <Video className="size-4" />,
    audio: <Music2 className="size-4" />,
    text: <Type className="size-4" />,
    config: <Settings2 className="size-4" />,
    group: <Group className="size-4" />,
    character: <User className="size-4" />,
    director3d: <Box className="size-4" />,
    style: <Palette className="size-4" />,
    sequence: <Scissors className="size-4" />,
    memo: <Pin className="size-4" />,
    panorama: <Globe className="size-4" />,
    undo: <Undo2 className="size-4" />,
    redo: <Redo2 className="size-4" />,
    tidy: <LayoutGrid className="size-4" />,
    fit: <Focus className="size-4" />,
    upload: <Upload className="size-4" />,
    export: <Download className="size-4" />,
    toolSelect: <MousePointer2 className="size-4" />,
    toolPan: <Hand className="size-4" />,
    duplicate: <Sparkles className="size-4" />,
    node: <Command className="size-4" />,
};

/**
 * 命令面板（Ctrl/Cmd+K，差距表 M14）：动作/打开面板/设置/新建节点/定位节点
 * 统一召唤，浮层壳与节点搜索（Ctrl+F）同语言——顶部居中 rounded-2xl 自绘浮层。
 * 条目由宿主组装（真实动作，不摆假入口），本组件只管搜索输入、分组渲染与键盘导航；
 * 查询状态受控，宿主据此用 searchCanvasNodes 预筛定位节点条目。
 */
export function CanvasCommandPalette({ commands, query, onQueryChange, onClose }: { commands: CanvasCommand[]; query: string; onQueryChange: (query: string) => void; onClose: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const groups = useMemo(() => filterCommandPaletteItems(commands, query), [commands, query]);
    const flat = useMemo(() => flattenCommandPaletteGroups(groups), [groups]);
    const [activeIndex, setActiveIndex] = useState(0);

    useEffect(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
    }, []);

    // 查询变化后高亮回到首个可执行条目，避免高亮落在已滤掉的行上。
    useEffect(() => {
        setActiveIndex(Math.max(0, firstEnabledCommandIndex(flat)));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [query]);

    const clampedActive = Math.min(activeIndex, Math.max(0, flat.length - 1));
    const active = flat[clampedActive];

    useEffect(() => {
        listRef.current?.querySelector<HTMLElement>(`[data-command-index="${clampedActive}"]`)?.scrollIntoView({ block: "nearest" });
    }, [clampedActive]);

    const runCommand = (command: CanvasCommand | undefined) => {
        if (!command || command.disabled) return;
        onClose();
        command.run();
    };

    let flatIndex = -1;
    return (
        <div
            role="dialog"
            aria-label={t("canvas.commandPalette.title")}
            data-canvas-shortcuts-ignore
            data-canvas-no-zoom
            className="absolute left-1/2 top-16 z-[96] w-[min(560px,calc(100%-32px))] -translate-x-1/2 overflow-hidden rounded-2xl border shadow-2xl"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, boxShadow: theme.toolbar.surfaceShadow }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
        >
            <div className="flex items-center gap-2 border-b px-3.5 py-3" style={{ borderColor: theme.toolbar.border }}>
                <Search className="size-4 shrink-0" style={{ color: theme.node.muted }} />
                <input
                    ref={inputRef}
                    value={query}
                    placeholder={t("canvas.commandPalette.placeholder")}
                    aria-label={t("canvas.commandPalette.placeholder")}
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                    onChange={(event) => onQueryChange(event.target.value)}
                    onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Escape") {
                            event.preventDefault();
                            onClose();
                        } else if (event.key === "ArrowDown") {
                            event.preventDefault();
                            setActiveIndex((index) => {
                                const next = moveCommandPaletteIndex(flat, index, 1);
                                return next >= 0 ? next : index;
                            });
                        } else if (event.key === "ArrowUp") {
                            event.preventDefault();
                            setActiveIndex((index) => {
                                const next = moveCommandPaletteIndex(flat, index, -1);
                                return next >= 0 ? next : index;
                            });
                        } else if (event.key === "Enter") {
                            event.preventDefault();
                            runCommand(active);
                        }
                    }}
                />
                <kbd className="shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] leading-none" style={{ borderColor: theme.toolbar.border, background: theme.node.fill, color: theme.node.muted }}>
                    Esc
                </kbd>
            </div>
            <div ref={listRef} role="listbox" aria-label={t("canvas.commandPalette.title")} className="thin-scrollbar max-h-[min(440px,62vh)] overflow-y-auto py-1.5">
                {flat.length ? (
                    groups.map((group) => (
                        <div key={group.group}>
                            <div className="px-3.5 pb-1 pt-2 text-[11px] font-medium" style={{ color: theme.node.muted }}>
                                {group.group}
                            </div>
                            {group.items.map((command) => {
                                flatIndex += 1;
                                const index = flatIndex;
                                const isActive = index === clampedActive && !command.disabled;
                                return (
                                    <button
                                        key={command.id}
                                        type="button"
                                        role="option"
                                        aria-selected={isActive}
                                        aria-disabled={command.disabled || undefined}
                                        data-command-index={index}
                                        disabled={command.disabled}
                                        className="mx-1.5 flex h-10 w-[calc(100%-12px)] items-center gap-2.5 rounded-xl px-2.5 text-left text-sm transition disabled:cursor-not-allowed disabled:opacity-45"
                                        style={{ background: isActive ? theme.toolbar.activeBg : "transparent", color: theme.node.text }}
                                        onMouseEnter={() => {
                                            if (!command.disabled) setActiveIndex(index);
                                        }}
                                        onClick={() => runCommand(command)}
                                    >
                                        <span className="shrink-0" style={{ color: theme.node.muted }}>
                                            {ICONS[command.icon || "node"]}
                                        </span>
                                        <span className="min-w-0 flex-1 truncate">{command.title}</span>
                                        {command.disabled && command.disabledReason ? (
                                            <span className="shrink-0 text-xs" style={{ color: theme.node.muted }}>
                                                {command.disabledReason}
                                            </span>
                                        ) : command.hint ? (
                                            <span className="shrink-0 text-xs" style={{ color: theme.node.muted }}>
                                                {command.hint}
                                            </span>
                                        ) : null}
                                    </button>
                                );
                            })}
                        </div>
                    ))
                ) : (
                    <div className="px-4 py-8 text-center">
                        <div className="text-sm font-medium">{t("canvas.commandPalette.emptyTitle", { query: query.trim() })}</div>
                        <div className="mt-1 text-xs" style={{ color: theme.node.muted }}>
                            {t("canvas.commandPalette.emptyHint")}
                        </div>
                    </div>
                )}
            </div>
            <div className="flex items-center gap-4 border-t px-3.5 py-2 text-[11px]" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }}>
                <span>↑↓ {t("canvas.commandPalette.footerMove")}</span>
                <span>Enter {t("canvas.commandPalette.footerRun")}</span>
                <span>Esc {t("canvas.commandPalette.footerClose")}</span>
            </div>
        </div>
    );
}
