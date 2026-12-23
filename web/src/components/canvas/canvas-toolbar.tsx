import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactNode, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { CircleDot, Eraser, LayoutDashboard, Grid2x2, Group, Hand, Image as ImageIcon, Info, LocateFixed, Moon, MousePointer2, Music2, Palette, Puzzle, Redo2, Settings2, Square, Sun, Trash2, Type, Undo2, Upload, Video, Zap } from "lucide-react";

import { canvasThemes, type CanvasBackgroundMode, type CanvasColorTheme, type CanvasTheme } from "@/lib/canvas-theme";
import { getNodePluginId, listNodeDefinitions, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { getNodeSpec } from "@/constant/canvas";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasPreferencesStore } from "@/stores/use-canvas-preferences-store";
import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { useTranslation } from "react-i18next";

export function CanvasToolbar({
    selectedCount,
    canvasTool,
    canUndo,
    canRedo,
    backgroundMode,
    showImageInfo,
    showNodeTitles,
    onAddImage,
    onAddVideo,
    onAddAudio,
    onAddText,
    onAddConfig,
    onAddGroup,
    onAddExtensionNode,
    onUndo,
    onRedo,
    onUpload,
    onDelete,
    onClear,
    onTidyCanvas,
    onCanvasToolChange,
    onBackgroundModeChange,
    onShowImageInfoChange,
    onShowNodeTitlesChange,
    onFocusSelected,
    customActions,
    onRunCustomAction,
    onOpenCustomActions,
    style,
}: {
    selectedCount: number;
    canvasTool: "select" | "pan";
    canUndo: boolean;
    canRedo: boolean;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    showNodeTitles: boolean;
    onAddImage: () => void;
    onAddVideo: () => void;
    onAddAudio: () => void;
    onAddText: () => void;
    onAddConfig: () => void;
    onAddGroup: () => void;
    onAddExtensionNode: (type: string) => void;
    onUndo: () => void;
    onRedo: () => void;
    onUpload: () => void;
    onDelete: () => void;
    onClear: () => void;
    onTidyCanvas?: () => void;
    onCanvasToolChange: (tool: "select" | "pan") => void;
    onBackgroundModeChange: (mode: CanvasBackgroundMode) => void;
    onShowImageInfoChange: (show: boolean) => void;
    onShowNodeTitlesChange: (show: boolean) => void;
    onFocusSelected: () => void;
    customActions?: Array<{ id: string; name: string }>;
    onRunCustomAction?: (id: string) => void;
    onOpenCustomActions?: () => void;
    /** 可选：覆盖根节点定位（默认悬浮左侧竖排，挂载方微调时用）。 */
    style?: CSSProperties;
}) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const colorTheme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    // 悬停播放是用户级观看偏好（跨项目），直接读偏好 store，不经项目状态透传。
    const videoHoverPlay = useCanvasPreferencesStore((state) => state.videoHoverPlay);
    const setVideoHoverPlay = useCanvasPreferencesStore((state) => state.setVideoHoverPlay);
    const theme = canvasThemes[colorTheme];
    const [hovered, setHovered] = useState<string | null>(null);
    const [tipY, setTipY] = useState(0);
    const [appearanceOpen, setAppearanceOpen] = useState(false);
    const [panelY, setPanelY] = useState(0);
    const [extensionsOpen, setExtensionsOpen] = useState(false);
    const [extPanelY, setExtPanelY] = useState(0);
    const [actionsOpen, setActionsOpen] = useState(false);
    const [actionsPanelY, setActionsPanelY] = useState(0);
    // Keep extension plugin nodes synchronized with registry changes.
    useNodeRegistryVersion();
    const extensionDefs = listNodeDefinitions().filter((def) => def.showInCreateMenu !== false && getNodePluginId(def.type) !== "builtin");
    const dockStyle = { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item, boxShadow: theme.toolbar.surfaceShadow, "--canvas-left-hover": theme.toolbar.itemHover } as CSSProperties;
    const hoverStyle = { background: theme.toolbar.itemHover, color: theme.toolbar.activeText };
    const activeStyle = { background: theme.toolbar.activeBg, color: theme.toolbar.activeText };
    const tip = hovered && !extensionsOpen && !actionsOpen && !appearanceOpen ? toolLabel(hovered, t) : "";

    // Close extension-node, custom-action and canvas-appearance popovers when clicking outside the toolbar and its panels.
    useEffect(() => {
        if (!extensionsOpen && !appearanceOpen && !actionsOpen) return;
        const handlePointerDown = (event: PointerEvent) => {
            if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
                setExtensionsOpen(false);
                setAppearanceOpen(false);
                setActionsOpen(false);
            }
        };
        document.addEventListener("pointerdown", handlePointerDown, true);
        return () => document.removeEventListener("pointerdown", handlePointerDown, true);
    }, [extensionsOpen, appearanceOpen, actionsOpen]);

    return (
        <div ref={rootRef} className="pointer-events-none absolute bottom-[76px] left-[62px] top-16 z-50 flex items-center" style={style} data-canvas-left-toolbar data-canvas-left-column="toolbar" role="toolbar" aria-label={t("canvas.sidePanel.leftToolbar")}>
            {tip ? <DockTip label={tip} y={tipY} theme={theme} /> : null}
            <div ref={wrapRef} className="thin-scrollbar pointer-events-auto flex max-h-full w-12 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden rounded-2xl border px-2 py-2 shadow-lg backdrop-blur [&>*]:shrink-0" style={dockStyle}>
                <ToolbarButton id={`tool-${canvasTool}`} label={t(`canvas.toolbar.${canvasTool}`)} active hovered={hovered} activeStyle={activeStyle} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={() => onCanvasToolChange(canvasTool === "select" ? "pan" : "select")}>
                    {canvasTool === "select" ? <MousePointer2 className="size-4.5" /> : <Hand className="size-4.5" />}
                </ToolbarButton>
                <ToolbarButton id="tool-undo" label={t("canvas.undo")} disabled={!canUndo} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onUndo}>
                    <Undo2 className="size-4.5" />
                </ToolbarButton>
                <ToolbarButton id="tool-redo" label={t("canvas.redo")} disabled={!canRedo} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onRedo}>
                    <Redo2 className="size-4.5" />
                </ToolbarButton>
                <ToolbarButton id="tool-focus" label={t("canvas.toolbar.focus")} disabled={!selectedCount} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onFocusSelected}>
                    <LocateFixed className="size-4.5" />
                </ToolbarButton>
                <Divider theme={theme} />
                <ToolbarButton id="tool-text" createType="text" label={t("canvas.toolbar.text")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onAddText}>
                    <Type className="size-4.5" />
                </ToolbarButton>
                <ToolbarButton id="tool-image" createType="image" label={t("canvas.toolbar.image")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onAddImage}>
                    <ImageIcon className="size-4.5" />
                </ToolbarButton>
                <ToolbarButton id="tool-video" createType="video" label={t("canvas.toolbar.video")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onAddVideo}>
                    <Video className="size-4.5" />
                </ToolbarButton>
                <ToolbarButton id="tool-audio" createType="audio" label={t("canvas.toolbar.audio")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onAddAudio}>
                    <Music2 className="size-4.5" />
                </ToolbarButton>
                <ToolbarButton id="tool-config" createType="config" label={t("canvas.toolbar.config")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onAddConfig}>
                    <Settings2 className="size-4.5" />
                </ToolbarButton>
                <ToolbarButton id="tool-group" createType="group" label={t("canvas.toolbar.group")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onAddGroup}>
                    <Group className="size-4.5" />
                </ToolbarButton>
                {extensionDefs.length ? (
                    <ToolbarButton
                        id="tool-extensions"
                        label={t("canvas.toolbar.extensions")}
                        active={extensionsOpen}
                        hovered={hovered}
                        activeStyle={activeStyle}
                        hoverStyle={hoverStyle}
                        wrapRef={wrapRef}
                        onTipY={setTipY}
                        onHover={setHovered}
                        onClick={(event) => {
                            setExtPanelY(getTipY(wrapRef.current, event.currentTarget));
                            setAppearanceOpen(false);
                            setActionsOpen(false);
                            setExtensionsOpen((value) => !value);
                        }}
                    >
                        <Puzzle className="size-4.5" />
                    </ToolbarButton>
                ) : null}
                {onOpenCustomActions ? (
                    <ToolbarButton
                        id="tool-actions"
                        label={t("canvas.toolbar.customActions")}
                        active={actionsOpen}
                        hovered={hovered}
                        activeStyle={activeStyle}
                        hoverStyle={hoverStyle}
                        wrapRef={wrapRef}
                        onTipY={setTipY}
                        onHover={setHovered}
                        onClick={(event) => {
                            setActionsPanelY(getTipY(wrapRef.current, event.currentTarget));
                            setExtensionsOpen(false);
                            setAppearanceOpen(false);
                            setActionsOpen((value) => !value);
                        }}
                    >
                        <Zap className="size-4.5" />
                    </ToolbarButton>
                ) : null}
                <ToolbarButton id="tool-upload" label={t("canvas.toolbar.upload")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onUpload}>
                    <Upload className="size-4.5" />
                </ToolbarButton>
                <Divider theme={theme} />
                <ToolbarButton
                    id="tool-style"
                    label={t("canvas.toolbar.appearance")}
                    active={appearanceOpen}
                    hovered={hovered}
                    activeStyle={activeStyle}
                    hoverStyle={hoverStyle}
                    wrapRef={wrapRef}
                    onTipY={setTipY}
                    onHover={setHovered}
                    onClick={(event) => {
                        setPanelY(getTipY(wrapRef.current, event.currentTarget));
                        setExtensionsOpen(false);
                        setActionsOpen(false);
                        setAppearanceOpen((value) => !value);
                    }}
                >
                    <Palette className="size-4.5" />
                </ToolbarButton>
                <Divider theme={theme} />
                <ToolbarButton id="tool-delete" label={t("canvas.deleteSelected")} disabled={!selectedCount} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onDelete} danger>
                    <Trash2 className="size-4.5" />
                </ToolbarButton>
                <Divider theme={theme} />
                {onTidyCanvas ? (
                    <ToolbarButton id="tool-tidy" label={t("canvas.toolbar.tidy")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onTidyCanvas}>
                        <LayoutDashboard className="size-4.5" />
                    </ToolbarButton>
                ) : null}
                <ToolbarButton id="tool-clear" label={t("canvas.toolbar.clear")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipY={setTipY} onHover={setHovered} onClick={onClear} danger>
                    <Eraser className="size-4.5" />
                </ToolbarButton>
            </div>

            {extensionsOpen && extensionDefs.length ? (
                <div
                    className="thin-scrollbar pointer-events-auto absolute left-[calc(100%+8px)] z-30 max-h-[70vh] w-[240px] overflow-y-auto rounded-2xl border p-2 shadow-xl backdrop-blur"
                    style={{ top: clampPanelTop(rootRef.current, extPanelY, 360), background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item }}
                >
                    <div className="px-1.5 pb-1.5 text-[11px] font-medium opacity-50">{t("canvas.toolbar.extensions")}</div>
                    <div className="grid gap-0.5">
                        {extensionDefs.map((def) => (
                            <button
                                key={def.type}
                                type="button"
                                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition"
                                style={{ color: theme.toolbar.item }}
                                onMouseEnter={(event) => (event.currentTarget.style.background = theme.toolbar.itemHover)}
                                onMouseLeave={(event) => (event.currentTarget.style.background = "transparent")}
                                onClick={() => {
                                    onAddExtensionNode(def.type);
                                    setExtensionsOpen(false);
                                }}
                            >
                                <span className="grid size-7 shrink-0 place-items-center rounded-md text-base" style={{ background: theme.toolbar.itemHover }}>
                                    {def.icon}
                                </span>
                                <span className="min-w-0 flex-1 truncate">{getNodeSpec(def.type).title}</span>
                            </button>
                        ))}
                    </div>
                </div>
            ) : null}

            {actionsOpen && onOpenCustomActions ? (
                <div
                    className="thin-scrollbar pointer-events-auto absolute left-[calc(100%+8px)] z-30 max-h-[70vh] w-[240px] overflow-y-auto rounded-2xl border p-2 shadow-xl backdrop-blur"
                    style={{ top: clampPanelTop(rootRef.current, actionsPanelY, 360), background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item }}
                >
                    <div className="px-1.5 pb-1.5 text-[11px] font-medium opacity-50">{t("canvas.toolbar.customActions")}</div>
                    <div className="grid gap-0.5">
                        {(customActions || []).map((action) => (
                            <button
                                key={action.id}
                                type="button"
                                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition"
                                style={{ color: theme.toolbar.item }}
                                onMouseEnter={(event) => (event.currentTarget.style.background = theme.toolbar.itemHover)}
                                onMouseLeave={(event) => (event.currentTarget.style.background = "transparent")}
                                onClick={() => {
                                    onRunCustomAction?.(action.id);
                                    setActionsOpen(false);
                                }}
                            >
                                <span className="grid size-7 shrink-0 place-items-center rounded-md text-base" style={{ background: theme.toolbar.itemHover }}>
                                    <Zap className="size-4" />
                                </span>
                                <span className="min-w-0 flex-1 truncate">{action.name}</span>
                            </button>
                        ))}
                        {customActions?.length ? null : (
                            <div className="px-2 py-1.5 text-xs opacity-50">{t("canvas.customActions.empty")}</div>
                        )}
                        <button
                            type="button"
                            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition"
                            style={{ color: theme.toolbar.item }}
                            onMouseEnter={(event) => (event.currentTarget.style.background = theme.toolbar.itemHover)}
                            onMouseLeave={(event) => (event.currentTarget.style.background = "transparent")}
                            onClick={() => {
                                setActionsOpen(false);
                                onOpenCustomActions();
                            }}
                        >
                            <span className="grid size-7 shrink-0 place-items-center rounded-md text-base" style={{ background: theme.toolbar.itemHover }}>
                                <Settings2 className="size-4" />
                            </span>
                            <span className="min-w-0 flex-1 truncate">{t("canvas.customActions.manage")}</span>
                        </button>
                    </div>
                </div>
            ) : null}

            {appearanceOpen ? (
                <div
                    className="pointer-events-auto absolute left-[calc(100%+8px)] z-30 w-[248px] rounded-2xl border p-2.5 shadow-xl backdrop-blur"
                    style={{ top: clampPanelTop(rootRef.current, panelY, 380), background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item }}
                >
                    <div className="px-1 pb-2 text-sm font-medium opacity-65">{t("canvas.toolbar.appearance")}</div>
                    <div className="px-1 pb-1.5 text-[11px] font-medium opacity-50">{t("canvas.toolbar.themeMode")}</div>
                    <div className="grid grid-cols-2 gap-1 rounded-lg p-1" style={{ background: theme.toolbar.itemHover }}>
                        <CanvasThemeButton colorTheme={colorTheme} targetTheme="light" onThemeChange={setTheme}>
                            <Sun className="size-4" />
                            {t("canvas.toolbar.light")}
                        </CanvasThemeButton>
                        <CanvasThemeButton colorTheme={colorTheme} targetTheme="dark" onThemeChange={setTheme}>
                            <Moon className="size-4" />
                            {t("canvas.toolbar.dark")}
                        </CanvasThemeButton>
                    </div>
                    <div className="mt-3 px-1 pb-1.5 text-[11px] font-medium opacity-50">{t("canvas.toolbar.gridStyle")}</div>
                    <div className="grid grid-cols-3 gap-1 rounded-lg p-1" style={{ background: theme.toolbar.itemHover }} role="radiogroup" aria-label={t("canvas.toolbar.gridStyle")}>
                        {([
                            { value: "dots", icon: <CircleDot className="size-4" />, label: t("canvas.toolbar.dots") },
                            { value: "lines", icon: <Grid2x2 className="size-4" />, label: t("canvas.toolbar.lines") },
                            { value: "blank", icon: <Square className="size-4" />, label: t("canvas.toolbar.blank") },
                        ] as const).map((option) => {
                            const active = backgroundMode === option.value;
                            return (
                                <button
                                    key={option.value}
                                    type="button"
                                    role="radio"
                                    aria-checked={active}
                                    onClick={() => onBackgroundModeChange(option.value)}
                                    className="inline-flex h-8 min-w-0 items-center justify-center gap-1 rounded-md px-1 text-sm transition"
                                    style={active ? { background: theme.primary.bg, color: theme.primary.text } : { color: theme.toolbar.item }}
                                >
                                    {option.icon}
                                    <span className="truncate">{option.label}</span>
                                </button>
                            );
                        })}
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-3 rounded-lg px-1.5 py-1">
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium opacity-65">
                            <Info className="size-3.5" />
                            {t("canvas.toolbar.imageInfo")}
                        </span>
                        <ToolbarToggle checked={showImageInfo} label={t("canvas.toolbar.imageInfo")} theme={theme} onChange={onShowImageInfoChange} />
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-3 rounded-lg px-1.5 py-1">
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium opacity-65">
                            <Type className="size-3.5" />
                            {t("canvas.toolbar.nodeTitles")}
                        </span>
                        <ToolbarToggle checked={showNodeTitles} label={t("canvas.toolbar.nodeTitles")} theme={theme} onChange={onShowNodeTitlesChange} />
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-3 rounded-lg px-1.5 py-1">
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium opacity-65">
                            <Video className="size-3.5" />
                            {t("canvas.toolbar.videoHoverPlay")}
                        </span>
                        <ToolbarToggle checked={videoHoverPlay} label={t("canvas.toolbar.videoHoverPlay")} theme={theme} onChange={setVideoHoverPlay} />
                    </div>
                </div>
            ) : null}
        </div>
    );
}

function ToolbarButton({
    id,
    label,
    active,
    hovered,
    activeStyle,
    hoverStyle,
    wrapRef,
    onTipY,
    onHover,
    onClick,
    disabled = false,
    danger = false,
    createType,
    children,
}: {
    id: string;
    label: string;
    active?: boolean;
    hovered: string | null;
    activeStyle?: CSSProperties;
    hoverStyle: CSSProperties;
    wrapRef: RefObject<HTMLDivElement | null>;
    onTipY: (y: number) => void;
    onHover: (id: string | null) => void;
    onClick?: (event: ReactMouseEvent<HTMLElement>) => void;
    disabled?: boolean;
    danger?: boolean;
    createType?: string;
    children: ReactNode;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <button
            type="button"
            aria-label={label}
            aria-pressed={active ? true : undefined}
            data-create-node-type={createType}
            className="grid h-8 w-8 min-w-8 place-items-center rounded-lg transition disabled:cursor-not-allowed"
            disabled={disabled}
            style={active ? activeStyle : hovered === id && !disabled ? hoverStyle : { color: danger && !disabled ? theme.error.text : theme.toolbar.item, opacity: disabled ? 0.35 : 1 }}
            onMouseEnter={(event) => {
                onHover(id);
                onTipY(getTipY(wrapRef.current, event.currentTarget));
            }}
            onMouseLeave={() => onHover(null)}
            onFocus={(event) => {
                onHover(id);
                onTipY(getTipY(wrapRef.current, event.currentTarget));
            }}
            onBlur={() => onHover(null)}
            onClick={onClick}
        >
            {children}
        </button>
    );
}

function ToolbarToggle({ checked, label, theme, onChange }: { checked: boolean; label: string; theme: CanvasTheme; onChange: (checked: boolean) => void }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={label}
            onClick={() => onChange(!checked)}
            className="relative h-5 w-9 shrink-0 rounded-full transition"
            style={{ background: checked ? theme.primary.bg : theme.toolbar.itemHover, boxShadow: `inset 0 0 0 1px ${theme.toolbar.border}` }}
        >
            <span className="absolute top-0.5 size-4 rounded-full transition-all" style={{ left: checked ? 18 : 2, background: checked ? theme.primary.text : theme.node.muted }} />
        </button>
    );
}

function Divider({ theme }: { theme: CanvasTheme }) {
    return <div className="my-1 h-px w-6" style={{ background: theme.toolbar.border }} />;
}

function CanvasThemeButton({ colorTheme, targetTheme, onThemeChange, children }: { colorTheme: CanvasColorTheme; targetTheme: CanvasColorTheme; onThemeChange: (theme: CanvasColorTheme) => void; children: ReactNode }) {
    const theme = canvasThemes[colorTheme];
    const active = colorTheme === targetTheme;
    const activeStyle = { background: theme.primary.bg, color: theme.primary.text };
    const { t } = useTranslation();
    const label = targetTheme === "dark" ? t("topNav.darkTheme") : t("topNav.lightTheme");

    return (
        <AnimatedThemeToggler
            theme={colorTheme}
            targetTheme={targetTheme}
            onThemeChange={onThemeChange}
            className="inline-flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm transition"
            style={active ? activeStyle : { color: theme.toolbar.item }}
            aria-label={label}
            title={label}
        >
            {children}
        </AnimatedThemeToggler>
    );
}

function DockTip({ label, y, theme }: { label: string; y: number; theme: CanvasTheme }) {
    return (
        <span className="pointer-events-none absolute left-[calc(100%+8px)] z-50 -translate-y-1/2 whitespace-nowrap rounded-md border px-2 py-1 text-xs" style={{ top: y, background: theme.node.text, color: theme.node.panel, borderColor: theme.toolbar.border, boxShadow: theme.toolbar.tooltipShadow }}>
            {label}
        </span>
    );
}

function toolLabel(id: string, t: (key: string) => string) {
    if (id === "tool-select") return t("canvas.toolbar.select");
    if (id === "tool-pan") return t("canvas.toolbar.pan");
    if (id === "tool-undo") return t("canvas.undo");
    if (id === "tool-redo") return t("canvas.redo");
    if (id === "tool-focus") return t("canvas.toolbar.focus");
    if (id === "tool-text") return t("canvas.toolbar.text");
    if (id === "tool-image") return t("canvas.toolbar.image");
    if (id === "tool-video") return t("canvas.toolbar.video");
    if (id === "tool-audio") return t("canvas.toolbar.audio");
    if (id === "tool-config") return t("canvas.toolbar.config");
    if (id === "tool-group") return t("canvas.toolbar.group");
    if (id === "tool-extensions") return t("canvas.toolbar.extensions");
    if (id === "tool-upload") return t("canvas.toolbar.upload");
    if (id === "tool-style") return t("canvas.toolbar.appearance");
    if (id === "tool-delete") return t("canvas.deleteSelected");
    if (id === "tool-actions") return t("canvas.toolbar.customActions");
    if (id === "tool-tidy") return t("canvas.toolbar.tidy");
    if (id === "tool-clear") return t("canvas.toolbar.clear");
    return "";
}

function getTipY(wrap: HTMLDivElement | null, target: HTMLElement) {
    if (!wrap) return 0;
    const rootBox = wrap.parentElement?.getBoundingClientRect() || wrap.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    return box.top - rootBox.top + box.height / 2;
}

// 弹层贴按钮右侧展开，顶部钳制在工具条根容器高度内，避免小窗口溢出视口。
function clampPanelTop(root: HTMLDivElement | null, centerY: number, panelHeight: number) {
    const rootHeight = root?.getBoundingClientRect().height || 0;
    return Math.max(0, Math.min(centerY - 24, Math.max(0, rootHeight - panelHeight)));
}
