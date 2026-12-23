import type { CSSProperties, ReactNode } from "react";
import { memo, useEffect, useRef, useState } from "react";
import { Tooltip } from "antd";
import { Box, Clapperboard, FileText, Globe, Group, History as HistoryIcon, Image as ImageIcon, LayoutGrid, ListVideo, Music2, Palette, Pin, Plus, Scissors, Search, SearchX, Settings2, Type, Upload, User, Video, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { filterCreateMenuItems } from "@/lib/canvas/create-menu-search";
import { EMPTY_CANVAS_TEMPLATE_IDS, type EmptyCanvasTemplateId } from "@/lib/canvas/empty-canvas-templates";
import type { UnifiedGenerationHistoryEntry } from "@/lib/canvas/generation-history";
import { MEMO_NODE_TYPE, PANORAMA_NODE_TYPE } from "@/lib/canvas/preinstalled-nodes";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasChromePanelId } from "@/stores/use-canvas-chrome-store";
import { CanvasNodeType, type CanvasNodeTypeId } from "@/types/canvas";

import { HistoryAddList } from "./canvas-create-menus";

const PANEL_BUTTONS: Array<{ id: CanvasChromePanelId; labelKey: string; icon: ReactNode }> = [
    { id: "stage", labelKey: "canvas.storyboardPanel.title", icon: <Clapperboard className="size-[18px]" /> },
    { id: "board", labelKey: "storyboard.board.title", icon: <LayoutGrid className="size-[18px]" /> },
    { id: "subjects", labelKey: "subjects.title", icon: <User className="size-[18px]" /> },
    { id: "docs", labelKey: "documents.title", icon: <FileText className="size-[18px]" /> },
    { id: "history", labelKey: "history.title", icon: <HistoryIcon className="size-[18px]" /> },
];

export const CanvasLeftRail = memo(function CanvasLeftRail({
    activePanel,
    onTogglePanel,
    timelineOpen,
    onToggleTimeline,
    onAddNode,
    onUpload,
    onAddFromHistory,
    onAddTemplate,
}: {
    activePanel: CanvasChromePanelId | null;
    onTogglePanel: (id: CanvasChromePanelId) => void;
    timelineOpen: boolean;
    onToggleTimeline: () => void;
    onAddNode: (type: CanvasNodeTypeId) => void;
    onUpload: () => void;
    /** 从生成历史添加（宿主落节点）；未接线时添加面板不渲染历史入口。 */
    onAddFromHistory?: (entry: UnifiedGenerationHistoryEntry) => void;
    /** 空画布连线模板插入（宿主按 buildEmptyCanvasTemplate 建节点连线）；未接线时不渲染模板区。 */
    onAddTemplate?: (templateId: EmptyCanvasTemplateId) => void;
}) {
    const { t } = useTranslation();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const [addOpen, setAddOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [historyOpen, setHistoryOpen] = useState(false);
    const addRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!addOpen) return;
        const onPointerDown = (event: PointerEvent) => {
            if (addRef.current && !addRef.current.contains(event.target as Node)) setAddOpen(false);
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setAddOpen(false);
        };
        document.addEventListener("pointerdown", onPointerDown, true);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown, true);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [addOpen]);

    const nodeItems = [
        { type: CanvasNodeType.Image as CanvasNodeTypeId, icon: <ImageIcon className="size-4" />, title: t("canvas.toolbar.image"), keywords: "image tupian" },
        { type: CanvasNodeType.Video as CanvasNodeTypeId, icon: <Video className="size-4" />, title: t("canvas.toolbar.video"), keywords: "video shipin" },
        { type: CanvasNodeType.Audio as CanvasNodeTypeId, icon: <Music2 className="size-4" />, title: t("canvas.toolbar.audio"), keywords: "audio yinpin" },
        { type: CanvasNodeType.Text as CanvasNodeTypeId, icon: <Type className="size-4" />, title: t("canvas.toolbar.text"), keywords: "text wenben" },
        { type: CanvasNodeType.Config as CanvasNodeTypeId, icon: <Settings2 className="size-4" />, title: t("canvas.toolbar.config"), keywords: "config peizhi" },
        { type: CanvasNodeType.Group as CanvasNodeTypeId, icon: <Group className="size-4" />, title: t("canvas.toolbar.group"), keywords: "group fenzu" },
        { type: CanvasNodeType.Character as CanvasNodeTypeId, icon: <User className="size-4" />, title: t("canvas.nodeTypes.character"), keywords: "character juese" },
        { type: CanvasNodeType.Director3d as CanvasNodeTypeId, icon: <Box className="size-4" />, title: t("canvas.nodeTypes.director3d"), keywords: "director 3d daoyan" },
        { type: CanvasNodeType.Style as CanvasNodeTypeId, icon: <Palette className="size-4" />, title: t("canvas.nodeTypes.style"), keywords: "style fengge daoyan peise" },
        { type: CanvasNodeType.Sequence as CanvasNodeTypeId, icon: <Scissors className="size-4" />, title: t("timeline4e.nodeTitle"), keywords: "sequence smart edit timeline jianji chengpian" },
        { type: MEMO_NODE_TYPE, icon: <Pin className="size-4" />, title: t("canvas.memo.title"), keywords: "memo sticky note beizhu bianlitie" },
        { type: PANORAMA_NODE_TYPE, icon: <Globe className="size-4" />, title: t("canvas.panorama.title"), keywords: "panorama 360 quanjing" },
    ];
    const visibleNodes = filterCreateMenuItems(nodeItems, query);
    const visibleTemplates = onAddTemplate
        ? filterCreateMenuItems(
              EMPTY_CANVAS_TEMPLATE_IDS.map((id) => ({ type: id, title: t(`canvas.emptyTemplates.${id}.title`), description: t(`canvas.emptyTemplates.${id}.description`), keywords: "template moban" })),
              query,
          )
        : [];

    const rowClass = "flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-xl px-2 text-left text-sm transition hover:bg-[var(--canvas-left-hover)]";
    const close = () => {
        setAddOpen(false);
        setHistoryOpen(false);
        setQuery("");
    };

    return (
        <div
            className="absolute bottom-3 left-1.5 top-[52px] z-[60] flex w-12 flex-col items-center gap-1 rounded-2xl border py-2 shadow-lg backdrop-blur"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, boxShadow: theme.toolbar.surfaceShadow, "--canvas-left-hover": theme.toolbar.itemHover } as CSSProperties}
            data-canvas-left-column="rail"
            role="navigation"
            aria-label={t("canvas.sidePanel.add")}
        >
            <div ref={addRef} className="relative">
                <Tooltip title={addOpen ? "" : t("canvas.sidePanel.addNode")} placement="right">
                    <button
                        type="button"
                        aria-label={t("canvas.sidePanel.addNode")}
                        aria-expanded={addOpen}
                        className="grid size-[38px] place-items-center rounded-[10px] transition hover:opacity-85"
                        style={{ background: theme.primary.bg, color: theme.primary.text }}
                        onClick={() => setAddOpen((value) => !value)}
                    >
                        <Plus className="size-5" />
                    </button>
                </Tooltip>
                {addOpen ? (
                    <div
                        className="thin-scrollbar absolute left-[46px] top-0 z-[120] max-h-[80vh] w-[264px] overflow-y-auto rounded-2xl border p-2 shadow-2xl backdrop-blur"
                        data-canvas-no-zoom
                        style={{ background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text }}
                        onPointerDown={(event) => event.stopPropagation()}
                    >
                        {historyOpen && onAddFromHistory ? (
                            <>
                                <div className="mb-1.5 flex items-center gap-2 px-1">
                                    <button type="button" className="text-sm" style={{ color: theme.node.muted }} onClick={() => setHistoryOpen(false)}>
                                        ← {t("canvas.createMenu.back")}
                                    </button>
                                    <span className="text-sm font-medium" style={{ color: theme.node.muted }}>
                                        {t("canvas.createMenu.fromHistory")}
                                    </span>
                                </div>
                                <HistoryAddList
                                    theme={theme}
                                    onAddFromHistory={(entry) => {
                                        onAddFromHistory(entry);
                                        close();
                                    }}
                                />
                            </>
                        ) : (
                            <>
                                <div className="px-2 pb-1.5 pt-0.5 text-xs font-semibold" style={{ color: theme.node.muted }}>
                                    {t("canvas.sidePanel.addNode")}
                                </div>
                                <label className="mb-1.5 flex h-9 items-center gap-2 rounded-xl border px-2.5" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                    <Search className="size-4 shrink-0" />
                                    <input
                                        autoFocus
                                        value={query}
                                        placeholder={t("canvas.createMenu.searchPlaceholder")}
                                        aria-label={t("canvas.createMenu.searchPlaceholder")}
                                        className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                                        style={{ color: theme.node.text }}
                                        onChange={(event) => setQuery(event.target.value)}
                                        onKeyDown={(event) => {
                                            if (event.key === "Escape" && query) {
                                                event.stopPropagation();
                                                setQuery("");
                                            }
                                        }}
                                    />
                                    {query ? (
                                        <button type="button" onClick={() => setQuery("")} title={t("canvas.sidePanel.clearSearch")} aria-label={t("canvas.sidePanel.clearSearch")} className="grid size-5 shrink-0 place-items-center rounded transition hover:bg-[var(--canvas-left-hover)]">
                                            <X className="size-3.5" />
                                        </button>
                                    ) : null}
                                </label>
                                <div className="grid gap-0.5">
                                    {visibleNodes.map((item) => (
                                        <button
                                            key={item.type}
                                            type="button"
                                            data-create-node-type={item.type}
                                            className={rowClass}
                                            onClick={() => {
                                                onAddNode(item.type);
                                                close();
                                            }}
                                        >
                                            <span style={{ color: theme.node.muted }}>{item.icon}</span>
                                            {item.title}
                                        </button>
                                    ))}
                                    {!visibleNodes.length && !visibleTemplates.length ? (
                                        <div className="flex flex-col items-center px-2 py-4 text-center">
                                            <SearchX className="size-5" style={{ color: theme.node.muted }} />
                                            <div className="mt-1.5 text-sm" style={{ color: theme.node.muted }}>
                                                {t("canvas.createMenu.noMatch")}
                                            </div>
                                            <button type="button" onClick={() => setQuery("")} className="mt-2 rounded-lg px-3 py-1 text-xs font-semibold transition hover:bg-[var(--canvas-left-hover)]" style={{ color: theme.toolbar.activeText }}>
                                                {t("canvas.sidePanel.clearSearch")}
                                            </button>
                                        </div>
                                    ) : null}
                                </div>
                                {visibleTemplates.length ? (
                                    <>
                                        <div className="mb-0.5 mt-2 px-2 text-xs font-medium" style={{ color: theme.node.muted }}>
                                            {t("canvas.emptyTemplates.sectionTitle")}
                                        </div>
                                        <div className="grid gap-0.5">
                                            {visibleTemplates.map((item) => (
                                                <button
                                                    key={item.type}
                                                    type="button"
                                                    className={`${rowClass} h-auto py-1.5`}
                                                    title={item.description}
                                                    onClick={() => {
                                                        onAddTemplate?.(item.type as EmptyCanvasTemplateId);
                                                        close();
                                                    }}
                                                >
                                                    <span style={{ color: theme.node.muted }}>
                                                        <LayoutGrid className="size-4" />
                                                    </span>
                                                    <span className="min-w-0">
                                                        <span className="block leading-5">{item.title}</span>
                                                        <span className="block truncate text-xs" style={{ color: theme.node.muted }}>
                                                            {item.description}
                                                        </span>
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                    </>
                                ) : null}
                                <div className="my-1.5 border-t" style={{ borderColor: theme.node.stroke }} />
                                <button
                                    type="button"
                                    className={rowClass}
                                    onClick={() => {
                                        onUpload();
                                        close();
                                    }}
                                >
                                    <span style={{ color: theme.node.muted }}>
                                        <Upload className="size-4" />
                                    </span>
                                    {t("canvas.toolbar.upload")}
                                </button>
                                {onAddFromHistory ? (
                                    <button type="button" className={rowClass} onClick={() => setHistoryOpen(true)}>
                                        <span style={{ color: theme.node.muted }}>
                                            <HistoryIcon className="size-4" />
                                        </span>
                                        {t("canvas.createMenu.fromHistory")}
                                    </button>
                                ) : null}
                            </>
                        )}
                    </div>
                ) : null}
            </div>

            <div className="my-1 h-px w-6 shrink-0" style={{ background: theme.toolbar.border }} />
            {PANEL_BUTTONS.map((panel) => (
                <RailButton key={panel.id} label={t(panel.labelKey)} active={activePanel === panel.id} onClick={() => onTogglePanel(panel.id)}>
                    {panel.icon}
                </RailButton>
            ))}

            <div className="mt-auto flex flex-col items-center gap-1">
                <div className="my-1 h-px w-6 shrink-0" style={{ background: theme.toolbar.border }} />
                <RailButton label={t("storyboard.timeline.title")} active={timelineOpen} onClick={onToggleTimeline}>
                    <ListVideo className="size-[18px]" />
                </RailButton>
            </div>
        </div>
    );
});

function RailButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const [hovered, setHovered] = useState(false);

    return (
        <Tooltip title={label} placement="right">
            <button
                type="button"
                aria-label={label}
                aria-pressed={Boolean(active)}
                className="grid size-[38px] place-items-center rounded-[10px] transition"
                style={{
                    background: active ? theme.toolbar.activeBg : hovered ? theme.toolbar.itemHover : "transparent",
                    color: active ? theme.toolbar.activeText : theme.toolbar.item,
                    boxShadow: active ? `inset 0 0 0 1px ${theme.node.activeStroke}` : undefined,
                }}
                onMouseEnter={() => setHovered(true)}
                onMouseLeave={() => setHovered(false)}
                onClick={onClick}
            >
                {children}
            </button>
        </Tooltip>
    );
}
