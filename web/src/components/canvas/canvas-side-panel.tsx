import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { App, Popconfirm } from "antd";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, Check, ChevronDown, ChevronRight, Clapperboard, Download, Eye, FileText, Image as ImageIcon, LayoutGrid, ListChecks, LoaderCircle, Music2, PanelLeftClose, Plus, Rows3, Search, Settings2, Square, Trash2, Type, User, Video, X } from "lucide-react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";

import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { exportCanvasNodes, exportRawVideos, shotRefsByVideoNode } from "@/lib/canvas/canvas-export";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { cn } from "@/lib/utils";
import { sortByCreatedAt, type AssetSortOrder } from "@/lib/asset-sort";
import { reorderGroupChildren } from "@/lib/canvas/storyboard-board-edit";
import { PromptDetailDialog } from "@/pages/prompts/components/prompt-detail-dialog";
import { fetchSourcePrompts, type Prompt } from "@/services/api/prompts";
import { uploadMediaFile } from "@/services/file-storage";
import { previewUrlFor, subscribeImagePreviews, getImagePreviewRevision, uploadImage } from "@/services/image-storage";
import { useAssetStore, type Asset, type AssetKind } from "@/stores/use-asset-store";
import { usePromptSourceStore } from "@/stores/use-prompt-source-store";
import { CANVAS_SIDE_PANEL_MOTION_MS, clampCanvasSidePanelWidth, useCanvasSidePanelStore, type CanvasSidePanelTab } from "@/stores/use-canvas-side-panel-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import type { SequenceEdits } from "@/lib/canvas/sequence-model";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

import { insertPayloadForAsset, type InsertAssetPayload } from "./asset-picker-modal";
import { JianyingExportDialog } from "./jianying-export-dialog";

const EMPTY_CONNECTIONS: CanvasConnection[] = [];

const PANEL_MOTION_SECONDS = CANVAS_SIDE_PANEL_MOTION_MS / 1000;
const PANEL_EASE = [0.22, 1, 0.36, 1] as const;


type Props = {
    nodes: CanvasNodeData[];
    selectedNodeIds: Set<string>;
    onFocusNode: (nodeId: string) => void;
    onPreviewNode: (nodeId: string) => void;
    onHoverNode: (nodeId: string | null) => void;
    onInsertAsset: (payload: InsertAssetPayload) => void;
    /** 组内拖图让位后把新节点列表交回页面写回（可选；不传则组内行不可拖）。 */
    onNodesChange?: (nodes: CanvasNodeData[]) => void;
    /** 时间线编辑（项目 sequence 字段）：导出对话框据此走时间线口径。 */
    sequenceEdits?: SequenceEdits;
    /** C3 交付基线与确认回写（透传导出弹窗）。 */
    projectId?: string;
    deliveryBaselines?: Record<string, import("@/lib/canvas/delivery-manifest").DeliveryManifest>;
    onConfirmDelivery?: (baselines: Record<string, import("@/lib/canvas/delivery-manifest").DeliveryManifest>) => void;
};

const NODE_TYPE_ICON: Record<string, typeof Square> = {
    [CanvasNodeType.Image]: ImageIcon,
    [CanvasNodeType.Video]: Video,
    [CanvasNodeType.Audio]: Music2,
    [CanvasNodeType.Text]: Type,
    [CanvasNodeType.Config]: Settings2,
    [CanvasNodeType.Group]: Square,
    [CanvasNodeType.Character]: User,
};

const STATUS_COLOR: Record<string, string> = {
    success: "#22c55e",
    loading: "#3b82f6",
    error: "#ef4444",
    idle: "transparent",
};

export const CanvasSidePanel = memo(function CanvasSidePanel({ nodes, selectedNodeIds, onFocusNode, onPreviewNode, onHoverNode, onInsertAsset, onNodesChange, sequenceEdits, projectId, deliveryBaselines, onConfirmDelivery }: Props) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const tab = useCanvasSidePanelStore((state) => state.tab);
    const setTab = useCanvasSidePanelStore((state) => state.setTab);
    const closePanel = useCanvasSidePanelStore((state) => state.closePanel);
    const width = useCanvasSidePanelStore((state) => state.width);
    const panelOpen = useCanvasSidePanelStore((state) => state.panelOpen);
    const panelMounted = useCanvasSidePanelStore((state) => state.panelMounted);
    const panelClosing = useCanvasSidePanelStore((state) => state.panelClosing);
    const setWidth = useCanvasSidePanelStore((state) => state.setWidth);
    const [resizing, setResizing] = useState(false);

    const startResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = width;
        let nextWidth = startWidth;
        const onMove = (moveEvent: PointerEvent) => {
            nextWidth = clampCanvasSidePanelWidth(startWidth + moveEvent.clientX - startX);
            setWidth(nextWidth);
        };
        const onUp = () => {
            localStorage.setItem("canvas-side-panel-width", String(nextWidth));
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            setResizing(false);
        };
        setResizing(true);
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
    };

    if (!panelMounted) return null;

    return (
        <motion.div
            className="relative z-[60] flex h-full shrink-0"
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: panelOpen ? width + 1 : 0, opacity: panelOpen ? 1 : 0 }}
            transition={{ duration: resizing ? 0 : PANEL_MOTION_SECONDS, ease: PANEL_EASE }}
            style={{ overflow: "clip", pointerEvents: panelClosing ? "none" : undefined }}
        >
            <motion.aside
                className="relative flex h-full shrink-0 flex-col overflow-hidden border-r"
                initial={{ x: -48 }}
                animate={{ x: panelClosing ? -28 : 0 }}
                transition={{ duration: resizing ? 0 : PANEL_MOTION_SECONDS, ease: PANEL_EASE }}
                style={{ width, background: theme.node.panel, borderColor: theme.toolbar.border, color: theme.node.text, "--canvas-left-hover": theme.toolbar.itemHover } as CSSProperties}
                data-canvas-no-zoom
                data-canvas-left-column="side-panel"
                aria-label={t("canvas.sidePanel.canvas")}
            >
                <div className="flex items-center gap-5 px-4 pt-3.5">
                    <TabButton label={t("canvas.sidePanel.canvas")} active={tab === "canvas"} theme={theme} onClick={() => setTab("canvas")} />
                    <TabButton label={t("canvas.sidePanel.assets")} active={tab === "assets"} theme={theme} onClick={() => setTab("assets")} />
                    <TabButton label={t("canvas.sidePanel.prompts")} active={tab === "prompts"} theme={theme} onClick={() => setTab("prompts")} />
                    <button
                        type="button"
                        onClick={closePanel}
                        title={t("canvas.collapsePanel")}
                        aria-label={t("canvas.collapsePanel")}
                        className="ml-auto grid size-7 shrink-0 place-items-center rounded-md opacity-55 transition hover:bg-[var(--canvas-left-hover)] hover:opacity-100"
                    >
                        <PanelLeftClose className="size-4" />
                    </button>
                </div>
                <div className="mt-2 min-h-0 flex-1 overflow-hidden">
                    {tab === "canvas" ? (
                        <CanvasNodesTab nodes={nodes} selectedNodeIds={selectedNodeIds} onFocusNode={onFocusNode} onPreviewNode={onPreviewNode} onHoverNode={onHoverNode} onNodesChange={onNodesChange} theme={theme} sequenceEdits={sequenceEdits} projectId={projectId} deliveryBaselines={deliveryBaselines} onConfirmDelivery={onConfirmDelivery} />
                    ) : tab === "assets" ? (
                        <CanvasAssetsTab onInsert={onInsertAsset} theme={theme} />
                    ) : (
                        <CanvasPromptsTab onInsert={onInsertAsset} theme={theme} />
                    )}
                </div>
                <button
                    type="button"
                    className="group absolute inset-y-0 right-0 z-40 grid w-4 translate-x-1/2 cursor-col-resize place-items-center"
                    onPointerDown={startResize}
                    onKeyDown={(event) => {
                        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                        event.preventDefault();
                        const next = clampCanvasSidePanelWidth(width + (event.key === "ArrowRight" ? 16 : -16));
                        setWidth(next);
                        localStorage.setItem("canvas-side-panel-width", String(next));
                    }}
                    title={t("canvas.sidePanel.resize")}
                    aria-label={t("canvas.sidePanel.resize")}
                >
                    <span
                        className={cn("h-10 w-1 rounded-full transition-opacity", resizing ? "opacity-100" : "opacity-35 group-hover:opacity-100 group-focus-visible:opacity-100")}
                        style={{ background: resizing ? theme.toolbar.activeText : theme.node.stroke }}
                    />
                </button>
            </motion.aside>
        </motion.div>
    );
});

function TabButton({ label, active, theme, onClick }: { label: string; active: boolean; theme: CanvasTheme; onClick: () => void }) {
    return (
        <button type="button" onClick={onClick} className="relative pb-1.5 text-sm font-semibold transition-opacity" style={{ color: theme.node.text, opacity: active ? 1 : 0.45 }}>
            {label}
            {active ? <motion.span layoutId="sidePanelTabIndicator" className="absolute inset-x-0 -bottom-px h-0.5 rounded-full" style={{ background: theme.toolbar.activeText }} transition={{ type: "spring", stiffness: 500, damping: 34 }} /> : null}
        </button>
    );
}


// 三页签共用：中性 token 搜索框（替 antd Input + stone 图标色），带清除钮、Esc 清除。
function SidePanelSearch({ value, placeholder, theme, onChange }: { value: string; placeholder: string; theme: CanvasTheme; onChange: (value: string) => void }) {
    const { t } = useTranslation();
    return (
        <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border px-2.5" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
            <Search className="size-3.5 shrink-0" />
            <input
                value={value}
                placeholder={placeholder}
                aria-label={placeholder}
                className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                style={{ color: theme.node.text }}
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === "Escape" && value) {
                        event.stopPropagation();
                        onChange("");
                    }
                }}
            />
            {value ? (
                <button type="button" onClick={() => onChange("")} title={t("canvas.sidePanel.clearSearch")} aria-label={t("canvas.sidePanel.clearSearch")} className="grid size-5 shrink-0 place-items-center rounded transition hover:bg-[var(--canvas-left-hover)] hover:opacity-100" style={{ color: theme.node.muted }}>
                    <X className="size-3.5" />
                </button>
            ) : null}
        </label>
    );
}

// 三页签统一空状态：图标 + 标题 + 下一步提示/动作，空与无匹配都显形（S7）。
function SidePanelEmpty({ icon: Icon, title, hint, actionLabel, onAction, theme, compact }: { icon: typeof Square; title: string; hint?: string; actionLabel?: string; onAction?: () => void; theme: CanvasTheme; compact?: boolean }) {
    return (
        <div className={compact ? "flex flex-col items-center px-3 py-5 text-center" : "flex flex-col items-center px-4 pt-16 text-center"} data-side-panel-empty>
            <span className="grid size-10 place-items-center rounded-full" style={{ background: theme.toolbar.itemHover, color: theme.node.muted }}>
                <Icon className="size-5" />
            </span>
            <div className="mt-2.5 text-sm font-medium" style={{ color: theme.node.text }}>
                {title}
            </div>
            {hint ? (
                <div className="mt-1 max-w-[220px] text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                    {hint}
                </div>
            ) : null}
            {actionLabel && onAction ? (
                <button type="button" onClick={onAction} className="mt-3 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:bg-[var(--canvas-left-hover)]" style={{ color: theme.toolbar.activeText }}>
                    {actionLabel}
                </button>
            ) : null}
        </div>
    );
}

// 节点类型筛选：自绘下拉（替 antd Select），中性 token、选中打勾、外部点击/Esc 关。
function NodeTypeFilter({ value, theme, onChange }: { value: string; theme: CanvasTheme; onChange: (value: string) => void }) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        const onPointerDown = (event: PointerEvent) => {
            if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpen(false);
        };
        document.addEventListener("pointerdown", onPointerDown, true);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown, true);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [open ]);
    const label = value === "all" ? t("common.all") : t(`canvas.sidePanel.filter.${value}`);
    return (
        <div ref={rootRef} className="relative shrink-0">
            <button type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium opacity-70 transition hover:bg-[var(--canvas-left-hover)] hover:opacity-100">
                {label}
                <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} />
            </button>
            {open ? (
                <div role="listbox" className="absolute right-0 top-[calc(100%+4px)] z-50 min-w-28 rounded-xl border p-1 shadow-xl" style={{ background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text }}>
                    {NODE_FILTER_VALUES.map((option) => (
                        <button
                            key={option}
                            type="button"
                            role="option"
                            aria-selected={option === value}
                            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition hover:bg-[var(--canvas-left-hover)]"
                            style={option === value ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : undefined}
                            onClick={() => {
                                onChange(option);
                                setOpen(false);
                            }}
                        >
                            <span className="grid size-4 shrink-0 place-items-center">{option === value ? <Check className="size-3.5" /> : null}</span>
                            {option === "all" ? t("common.all") : t(`canvas.sidePanel.filter.${option}`)}
                        </button>
                    ))}
                </div>
            ) : null}
        </div>
    );
}

// ---------------------------------------------------------------------------
// Canvas tab: list nodes and center, zoom, and select the clicked node.
// ---------------------------------------------------------------------------

const NODE_FILTER_VALUES = ["all", CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Text, CanvasNodeType.Audio, CanvasNodeType.Config, CanvasNodeType.Group];

function nodePreviewText(node: CanvasNodeData) {
    if (node.type === CanvasNodeType.Text) return node.metadata?.content || node.metadata?.prompt || "";
    return getNodeDefinition(node.type)?.title || node.type;
}

function CanvasNodesTab({ nodes, selectedNodeIds, onFocusNode, onPreviewNode, onHoverNode, onNodesChange, sequenceEdits, projectId, deliveryBaselines, onConfirmDelivery, theme }: { nodes: CanvasNodeData[]; selectedNodeIds: Set<string>; onFocusNode: (nodeId: string) => void; onPreviewNode: (nodeId: string) => void; onHoverNode: (nodeId: string | null) => void; onNodesChange?: (nodes: CanvasNodeData[]) => void; sequenceEdits?: SequenceEdits; projectId?: string; deliveryBaselines?: Props["deliveryBaselines"]; onConfirmDelivery?: Props["onConfirmDelivery"]; theme: CanvasTheme }) {
    const { message, modal } = App.useApp();
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const [keyword, setKeyword] = useState("");
    const [typeFilter, setTypeFilter] = useState<string>("all");
    const [selectMode, setSelectMode] = useState(false);
    const [checked, setChecked] = useState<Set<string>>(new Set());
    const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
    const [groupDragId, setGroupDragId] = useState<string | null>(null);
    // 故事板组内拖图让位：子行拖到同组另一行上，按阅读序重排位置槽（组名/成员不变），失败显形。
    const handleGroupChildDrop = (target: CanvasNodeData) => {
        const groupId = target.metadata?.groupId;
        if (!groupDragId || !groupId || !onNodesChange || groupDragId === target.id) return;
        const siblings = nodes
            .filter((node) => node.metadata?.groupId === groupId)
            .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
            .map((node) => node.id);
        const from = siblings.indexOf(groupDragId);
        const to = siblings.indexOf(target.id);
        if (from < 0 || to < 0) return;
        const ordered = [...siblings];
        ordered.splice(from, 1);
        ordered.splice(to, 0, groupDragId);
        const result = reorderGroupChildren(nodes, groupId, ordered);
        if (result.error) message.error(result.error);
        else if (result.nodes !== nodes) onNodesChange(result.nodes);
    };
    const [exporting, setExporting] = useState(false);
    const [jianyingOpen, setJianyingOpen] = useState(false);
    const params = useParams<{ id: string }>();
    // 连线保存在项目存储里（画布页会把本地状态实时同步进去），按路由项目 id 取当前画布的连线。
    const connections = useCanvasStore((state) => state.projects.find((project) => project.id === (params.id || ""))?.connections) || EMPTY_CONNECTIONS;
    const nodeViewMode = useCanvasSidePanelStore((state) => state.nodeViewMode);
    const setNodeViewMode = useCanvasSidePanelStore((state) => state.setNodeViewMode);

    const filtered = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return nodes.filter((node) => (typeFilter === "all" || node.type === typeFilter) && (!query || [node.title, node.metadata?.content, node.metadata?.prompt].filter(Boolean).join(" ").toLowerCase().includes(query)));
    }, [nodes, keyword, typeFilter]);
    const treeRows = useMemo(() => {
        const filteredIds = new Set(filtered.map((node) => node.id));
        const groups = new Set(nodes.filter((node) => node.type === CanvasNodeType.Group).map((node) => node.id));
        const children = new Map<string, CanvasNodeData[]>();
        filtered.forEach((node) => {
            const groupId = node.metadata?.groupId;
            if (groupId && groups.has(groupId)) children.set(groupId, [...(children.get(groupId) || []), node]);
        });
        return nodes.flatMap((node) => {
            if (node.metadata?.groupId && groups.has(node.metadata.groupId)) return [];
            if (node.type !== CanvasNodeType.Group) return filteredIds.has(node.id) ? [{ node, depth: 0, hasChildren: false }] : [];
            const groupChildren = children.get(node.id) || [];
            if (!filteredIds.has(node.id) && !groupChildren.length) return [];
            return [{ node, depth: 0, hasChildren: groupChildren.length > 0 }, ...(collapsedGroups.has(node.id) ? [] : groupChildren.map((child) => ({ node: child, depth: 1, hasChildren: false })))];
        });
    }, [collapsedGroups, filtered, nodes]);

    const exitSelect = () => {
        setSelectMode(false);
        setChecked(new Set());
    };
    const toggleChecked = (id: string) =>
        setChecked((prev) => {
            const next = new Set(prev);
            next.has(id) ? next.delete(id) : next.add(id);
            return next;
        });
    const allChecked = filtered.length > 0 && filtered.every((node) => checked.has(node.id));
    const toggleAll = () => setChecked(allChecked ? new Set() : new Set(filtered.map((node) => node.id)));

    // Let the hover preview fade out before the canvas starts moving to the node.
    const PRESS_FOCUS_DELAY = 180;
    const focusTimerRef = useRef<number | null>(null);
    useEffect(() => () => { if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current); }, []);
    const activateNode = (node: CanvasNodeData) => {
        if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
        const hasPreview = (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video) && Boolean(node.metadata?.content);
        if (!hasPreview) {
            onFocusNode(node.id);
            return;
        }
        onHoverNode(null);
        focusTimerRef.current = window.setTimeout(() => {
            focusTimerRef.current = null;
            onFocusNode(node.id);
        }, PRESS_FOCUS_DELAY);
    };

    const checkedNodes = useMemo(() => nodes.filter((node) => checked.has(node.id)), [nodes, checked]);
    const hasVideoTarget = checkedNodes.some((node) => node.type === CanvasNodeType.Video);

    const handleExport = async () => {
        const targets = nodes.filter((node) => checked.has(node.id));
        if (!targets.length) return;
        setExporting(true);
        const hide = message.loading(t("canvas.sidePanel.exporting"), 0);
        try {
            // A4：纯视频选择走原片包（逐镜 manifest 对账）；有缺失先清单确认，部分导出须明确选择。
            if (targets.every((node) => node.type === CanvasNodeType.Video)) {
                const name = t("canvas.sidePanel.exportName", { count: targets.length });
                const shotByNodeId = shotRefsByVideoNode(nodes);
                const result = await exportRawVideos(targets, name, { shotByNodeId });
                if (result.status === "all_failed") {
                    message.error(t("canvas.sidePanel.rawAllFailed", { defaultValue: "所选视频全部取不到有效原片，未下载。缺失：{{names}}", names: result.manifest.skipped.map((item) => item.title).join("、") }));
                    return;
                }
                if (result.status === "needs_confirmation") {
                    const skippedText = result.manifest.skipped.map((item) => `${item.shotNo ? `第 ${item.shotNo} 镜 ` : ""}${item.title}（${item.reason}）`).join("；");
                    modal.confirm({
                        title: t("canvas.sidePanel.rawPartialTitle", { defaultValue: "有 {{count}} 条原片取不到", count: result.manifest.skipped.length }),
                        content: t("canvas.sidePanel.rawPartialBody", { defaultValue: "缺失：{{names}}。取消则不下载；确认后只导出其余 {{ok}} 条，并在包内 manifest.json 记录跳过原因。", names: skippedText, ok: result.manifest.clips.length }),
                        okText: t("canvas.sidePanel.rawPartialOk", { defaultValue: "部分导出" }),
                        cancelText: t("common.cancel"),
                        onOk: async () => {
                            const partial = await exportRawVideos(targets, name, { shotByNodeId, allowPartial: true });
                            if (partial.status === "exported_partial") { message.warning(t("canvas.sidePanel.rawPartialDone", { defaultValue: "已部分导出 {{ok}} 条，缺 {{missing}} 条（见包内 manifest.json）", ok: partial.manifest.clips.length, missing: partial.manifest.skipped.length })); exitSelect(); }
                        },
                    });
                    return;
                }
                message.success(t("canvas.sidePanel.exported", { count: result.manifest.clips.length }));
                exitSelect();
                return;
            }
            const { missingMedia } = await exportCanvasNodes(targets, t("canvas.sidePanel.exportName", { count: targets.length }));
            if (missingMedia.length) message.warning(t("canvas.groupActions.zipMissing", { count: missingMedia.length, names: missingMedia.join("、") }));
            else message.success(t("canvas.sidePanel.exported", { count: targets.length }));
            exitSelect();
        } catch (error) {
            console.error(error);
            message.error(t("canvas.sidePanel.exportFailed"));
        } finally {
            hide();
            setExporting(false);
        }
    };

    return (
        <div className="flex h-full flex-col" onMouseLeave={() => onHoverNode(null)}>
            <div className="flex items-center gap-2 px-3 pb-2.5 pt-1">
                <span className="min-w-0 truncate text-xs font-medium opacity-60">{t("canvas.sidePanel.elements")}</span>
                {nodes.length ? <span className="shrink-0 text-xs opacity-35">{filtered.length === nodes.length ? nodes.length : `${filtered.length}/${nodes.length}`}</span> : null}
                <button
                    type="button"
                    onClick={() => (selectMode ? exitSelect() : setSelectMode(true))}
                    className="ml-auto flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 text-xs font-medium opacity-70 transition hover:bg-[var(--canvas-left-hover)] hover:opacity-100"
                    style={selectMode ? { color: theme.toolbar.activeText, opacity: 1 } : undefined}
                >
                    <ListChecks className="size-3.5" />
                    {selectMode ? t("common.cancel") : t("canvas.sidePanel.select")}
                </button>
                {selectMode ? null : <NodeTypeFilter value={typeFilter} theme={theme} onChange={setTypeFilter} />}
                <button
                    type="button"
                    onClick={() => setNodeViewMode(nodeViewMode === "grid" ? "list" : "grid")}
                    className="flex shrink-0 items-center rounded-md px-1.5 py-1 opacity-70 transition hover:bg-[var(--canvas-left-hover)] hover:opacity-100"
                    title={nodeViewMode === "grid" ? t("canvas.sidePanel.viewList") : t("canvas.sidePanel.viewGrid")}
                    aria-label={nodeViewMode === "grid" ? t("canvas.sidePanel.viewList") : t("canvas.sidePanel.viewGrid")}
                >
                    {nodeViewMode === "grid" ? <Rows3 className="size-3.5" /> : <LayoutGrid className="size-3.5" />}
                </button>
            </div>
            <div className="px-3 pb-2.5">
                <SidePanelSearch value={keyword} placeholder={t("canvas.sidePanel.searchNodes")} theme={theme} onChange={setKeyword} />
            </div>
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-3">
                {nodeViewMode === "grid" ? (
                    filtered.length ? (
                        <div className="grid gap-2 px-1 [grid-template-columns:repeat(auto-fill,minmax(88px,1fr))]">
                            {filtered.map((node) => {
                                const Icon = NODE_TYPE_ICON[node.type] || FileText;
                                const isImage = node.type === CanvasNodeType.Image && node.metadata?.content;
                                const isChecked = checked.has(node.id);
                                const active = selectMode ? isChecked : selectedNodeIds.has(node.id);
                                return (
                                    <button
                                        key={node.id}
                                        type="button"
                                        data-node-item
                                        onClick={() => (selectMode ? toggleChecked(node.id) : activateNode(node))}
                                        onMouseEnter={() => onHoverNode(node.id)}
                                        onMouseLeave={(event) => {
                                            const to = event.relatedTarget as Element | null;
                                            if (!to || !to.closest("[data-node-item]")) onHoverNode(null);
                                        }}
                                        className="group relative flex min-w-0 flex-col rounded-lg p-1 text-left transition hover:bg-[var(--canvas-left-hover)]"
                                        style={active ? { background: theme.toolbar.activeBg } : undefined}
                                        title={selectMode ? undefined : t("canvas.sidePanel.focusNode")}
                                    >
                                        <span className="relative grid aspect-square w-full place-items-center overflow-hidden rounded-md">
                                            {isImage ? <img src={previewUrlFor(node.metadata?.storageKey) || node.metadata?.content} alt={node.title} className="size-full object-cover" /> : <Icon className="size-6 opacity-60" />}
                                            {selectMode ? (
                                                <span className="absolute left-1 top-1">
                                                    <CheckMark checked={isChecked} theme={theme} />
                                                </span>
                                            ) : null}
                                            {node.metadata?.status && node.metadata.status !== "idle" ? <span className="absolute right-1 top-1 size-1.5 rounded-full" style={{ background: STATUS_COLOR[node.metadata.status] || "transparent" }} /> : null}
                                        </span>
                                        <span className="mt-1 block truncate text-xs font-medium leading-snug">{node.title || getNodeDefinition(node.type)?.title || t("canvas.node.untitled")}</span>
                                    </button>
                                );
                            })}
                        </div>
                    ) : (
                        nodes.length ? (
                            <SidePanelEmpty icon={Search} title={t("canvas.sidePanel.noMatchingNodes")} actionLabel={t("canvas.sidePanel.clearFilters")} onAction={() => { setKeyword(""); setTypeFilter("all"); }} theme={theme} />
                        ) : (
                            <SidePanelEmpty icon={Square} title={t("canvas.sidePanel.noNodes")} hint={t("canvas.sidePanel.noNodesHint")} theme={theme} />
                        )
                    )
                ) : treeRows.length ? (
                    <div className="space-y-1.5">
                        {treeRows.map(({ node, depth, hasChildren }) => {
                            const Icon = NODE_TYPE_ICON[node.type] || FileText;
                            const isImage = node.type === CanvasNodeType.Image && node.metadata?.content;
                            const isChecked = checked.has(node.id);
                            const active = selectMode ? isChecked : selectedNodeIds.has(node.id);
                            return (
                                <div
                                    key={node.id}
                                    data-node-item
                                    draggable={Boolean(onNodesChange && depth && !selectMode)}
                                    onDragStart={() => setGroupDragId(node.id)}
                                    onDragEnd={() => setGroupDragId(null)}
                                    onDragOver={(event) => {
                                        if (groupDragId && depth) event.preventDefault();
                                    }}
                                    onDrop={(event) => {
                                        event.preventDefault();
                                        handleGroupChildDrop(node);
                                        setGroupDragId(null);
                                    }}
                                    className={cn("group relative flex items-center rounded-lg transition", depth && "ml-5", active ? "" : "hover:bg-[var(--canvas-left-hover)]")}
                                    style={active ? { background: theme.toolbar.activeBg } : undefined}
                                    onMouseEnter={() => onHoverNode(node.id)}
                                    onMouseLeave={(event) => {
                                        const to = event.relatedTarget as Element | null;
                                        if (!to || !to.closest("[data-node-item]")) onHoverNode(null);
                                    }}
                                >
                                    {depth ? <span className="pointer-events-none absolute -left-3 top-[calc(-50%-0.4rem)] h-[calc(100%+0.4rem)] w-3 rounded-bl-md border-b border-l opacity-45" style={{ borderColor: theme.node.stroke }} /> : null}
                                    {node.type === CanvasNodeType.Group && hasChildren ? (
                                        <button type="button" onClick={() => setCollapsedGroups((prev) => (prev.has(node.id) ? new Set([...prev].filter((id) => id !== node.id)) : new Set(prev).add(node.id)))} className="ml-1 grid size-6 shrink-0 place-items-center opacity-55 transition hover:opacity-100" aria-label={node.title}>
                                            <ChevronRight className={cn("size-3.5 transition-transform", !collapsedGroups.has(node.id) && "rotate-90")} />
                                        </button>
                                    ) : null}
                                    <button type="button" onClick={() => (selectMode ? toggleChecked(node.id) : activateNode(node))} className={cn("flex min-w-0 flex-1 items-center gap-3 py-2 pr-2 text-left", node.type === CanvasNodeType.Group && hasChildren ? "pl-0" : "pl-2")} title={selectMode ? undefined : t("canvas.sidePanel.focusNode")}>
                                        {selectMode ? <CheckMark checked={isChecked} theme={theme} /> : null}
                                        <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md">
                                            {isImage ? <img src={previewUrlFor(node.metadata?.storageKey) || node.metadata?.content} alt={node.title} className="size-full object-cover" /> : <Icon className="size-5 opacity-60" />}
                                        </span>
                                        <span className="min-w-0 flex-1 space-y-0.5">
                                            <span className="block truncate text-sm font-medium leading-snug">{node.title || getNodeDefinition(node.type)?.title || t("canvas.node.untitled")}</span>
                                            <span className="block truncate text-xs leading-snug opacity-50">{nodePreviewText(node)}</span>
                                        </span>
                                        {node.metadata?.status && node.metadata.status !== "idle" ? <span className="size-1.5 shrink-0 rounded-full" style={{ background: STATUS_COLOR[node.metadata.status] || "transparent" }} /> : null}
                                    </button>
                                    {selectMode || !isImage ? null : (
                                        <div className="flex shrink-0 flex-col items-center gap-0.5 pr-1.5">
                                            <button type="button" onClick={() => onPreviewNode(node.id)} className="grid size-7 place-items-center rounded-md opacity-55 transition hover:bg-[var(--canvas-left-hover)] hover:opacity-100" aria-label={t("canvas.sidePanel.preview")} title={t("canvas.sidePanel.preview")}>
                                                <Eye className="size-3.5" />
                                            </button>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    nodes.length ? (
                            <SidePanelEmpty icon={Search} title={t("canvas.sidePanel.noMatchingNodes")} actionLabel={t("canvas.sidePanel.clearFilters")} onAction={() => { setKeyword(""); setTypeFilter("all"); }} theme={theme} />
                        ) : (
                            <SidePanelEmpty icon={Square} title={t("canvas.sidePanel.noNodes")} hint={t("canvas.sidePanel.noNodesHint")} theme={theme} />
                        )
                )}
            </div>
            {selectMode ? (
                <div className="flex items-center gap-2 border-t px-3 py-2.5" style={{ borderColor: theme.toolbar.border }}>
                    <button type="button" onClick={toggleAll} className="rounded-md px-2 py-1 text-xs font-medium opacity-70 transition hover:bg-[var(--canvas-left-hover)] hover:opacity-100">
                        {allChecked ? t("canvas.sidePanel.clearAll") : t("workbench.selectAll")}
                    </button>
                    <span className="text-xs opacity-45">{t("canvas.sidePanel.selected", { count: checked.size })}</span>
                    <button
                        type="button"
                        onClick={() => void handleExport()}
                        disabled={!checked.size || exporting}
                        className="ml-auto flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:bg-[var(--canvas-left-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                        style={{ color: theme.node.text }}
                    >
                        <Download className="size-3.5" />
                        {t("canvas.exportSelected")}
                    </button>
                    <button
                        type="button"
                        onClick={() => setJianyingOpen(true)}
                        disabled={!hasVideoTarget}
                        className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:bg-[var(--canvas-left-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                        style={{ color: theme.node.text }}
                    >
                        <Clapperboard className="size-3.5" />
                        {t("canvas.jianying.entry")}
                    </button>
                </div>
            ) : null}
            <JianyingExportDialog open={jianyingOpen} nodes={checkedNodes} allNodes={nodes} connections={connections} sequenceEdits={sequenceEdits} projectId={projectId} deliveryBaselines={deliveryBaselines} onConfirmDelivery={onConfirmDelivery} onClose={() => setJianyingOpen(false)} />
        </div>
    );
}

function CheckMark({ checked, theme }: { checked: boolean; theme: CanvasTheme }) {
    return (
        <span className="grid size-4 shrink-0 place-items-center rounded border transition" style={{ borderColor: checked ? theme.toolbar.activeText : theme.node.stroke, background: checked ? theme.toolbar.activeText : "transparent" }}>
            {checked ? <Check className="size-3" style={{ color: theme.node.panel }} /> : null}
        </span>
    );
}

// ---------------------------------------------------------------------------
// Assets tab: collapsible type groups, tag filtering, and click-to-insert.
// ---------------------------------------------------------------------------

const ASSET_GROUPS: { kind: AssetKind; icon: typeof Square }[] = [
    { kind: "image", icon: ImageIcon },
    { kind: "video", icon: Video },
    { kind: "audio", icon: Music2 },
    { kind: "text", icon: FileText },
];

function buildInsertPayload(asset: Asset): InsertAssetPayload {
    return insertPayloadForAsset(asset);
}

const CanvasAssetsTab = memo(function CanvasAssetsTab({ onInsert, theme }: { onInsert: (payload: InsertAssetPayload) => void; theme: CanvasTheme }) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const assets = useAssetStore((state) => state.assets);
    const addAsset = useAssetStore((state) => state.addAsset);
    const removeAsset = useAssetStore((state) => state.removeAsset);
    const [keyword, setKeyword] = useState("");
    const [tagFilter, setTagFilter] = useState<string>("all");
    const [sortOrder, setSortOrder] = useState<AssetSortOrder>("newest");
    const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
    const [uploading, setUploading] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const allTags = useMemo(() => Array.from(new Set(assets.flatMap((asset) => asset.tags || []))).slice(0, 20), [assets]);

    const filtered = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return sortByCreatedAt(assets, sortOrder).filter((asset) => (tagFilter === "all" || (asset.tags || []).includes(tagFilter)) && (!query || [asset.title, ...(asset.tags || [])].join(" ").toLowerCase().includes(query)));
    }, [assets, keyword, tagFilter, sortOrder]);

    const groups = useMemo(() => ASSET_GROUPS.map((group) => ({ ...group, items: filtered.filter((asset) => asset.kind === group.kind) })).filter((group) => group.items.length > 0), [filtered]);

    const handleFiles = async (fileList: FileList | null) => {
        const files = Array.from(fileList || []);
        if (!files.length) return;
        setUploading(true);
        const hide = message.loading(t("canvas.sidePanel.addingAssets"), 0);
        let added = 0;
        try {
            for (const file of files) {
                if (file.type.startsWith("image/")) {
                    const image = await uploadImage(file);
                    addAsset({ kind: "image", title: file.name || t("assets.kinds.image"), coverUrl: image.url, tags: [], data: { dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType } });
                    added += 1;
                } else if (file.type.startsWith("video/")) {
                    const media = await uploadMediaFile(file, "video");
                    addAsset({ kind: "video", title: file.name || t("assets.kinds.video"), coverUrl: "", tags: [], data: { url: media.url, storageKey: media.storageKey, width: media.width || 0, height: media.height || 0, bytes: media.bytes, mimeType: media.mimeType, durationMs: media.durationMs } });
                    added += 1;
                } else if (file.type.startsWith("audio/")) {
                    const media = await uploadMediaFile(file, "audio");
                    addAsset({ kind: "audio", title: file.name || t("assets.kinds.audio"), coverUrl: "", tags: [], data: { url: media.url, storageKey: media.storageKey, bytes: media.bytes, mimeType: media.mimeType, durationMs: media.durationMs } });
                    added += 1;
                }
            }
            if (added) message.success(t("canvas.sidePanel.addedAssets", { count: added }));
            else message.warning(t("canvas.sidePanel.mediaOnly"));
        } catch (error) {
            console.error(error);
            message.error(t("canvas.sidePanel.addFailed"));
        } finally {
            hide();
            setUploading(false);
            if (fileInputRef.current) fileInputRef.current.value = "";
        }
    };

    return (
        <div className="flex h-full flex-col">
            <div className="flex items-center gap-2 px-3 pb-2 pt-1">
                <SidePanelSearch value={keyword} placeholder={t("canvas.sidePanel.searchAssets")} theme={theme} onChange={setKeyword} />
                <button
                    type="button"
                    onClick={() => setSortOrder((prev) => (prev === "newest" ? "oldest" : "newest"))}
                    className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs transition hover:bg-[var(--canvas-left-hover)]"
                    style={{ color: theme.node.text }}
                    title={t("assets.sort.label")}
                    aria-label={t("assets.sort.label")}
                >
                    {t(`assets.sort.${sortOrder}`)}
                </button>
                <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold transition hover:bg-[var(--canvas-left-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                    style={{ color: theme.node.text }}
                >
                    <Plus className="size-3.5" />
                    {t("canvas.sidePanel.add")}
                </button>
                <input ref={fileInputRef} type="file" accept="image/*,video/*,audio/*" multiple className="hidden" onChange={(e) => void handleFiles(e.target.files)} />
            </div>
            {allTags.length ? (
                <div className="flex flex-wrap gap-1.5 px-3 pb-2">
                    {["all", ...allTags].map((tag) => {
                        const active = tagFilter === tag;
                        return (
                            <button
                                key={tag}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setTagFilter(tag === "all" ? "all" : tagFilter === tag ? "all" : tag)}
                                className="rounded-full border px-2.5 py-0.5 text-xs transition hover:bg-[var(--canvas-left-hover)]"
                                style={active ? { background: theme.toolbar.activeBg, borderColor: theme.toolbar.activeBg, color: theme.toolbar.activeText } : { borderColor: theme.node.stroke, color: theme.node.muted }}
                            >
                                {tag === "all" ? t("common.all") : tag}
                            </button>
                        );
                    })}
                </div>
            ) : null}
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-3">
                {groups.length ? (
                    <div className="space-y-1">
                        {groups.map((group) => {
                            const isCollapsed = collapsed[group.kind];
                            return (
                                <div key={group.kind}>
                                    <button
                                        type="button"
                                        onClick={() => setCollapsed((prev) => ({ ...prev, [group.kind]: !prev[group.kind] }))}
                                        className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left text-xs font-semibold opacity-75 transition hover:opacity-100"
                                    >
                                        <ChevronRight className={cn("size-3.5 transition-transform", !isCollapsed && "rotate-90")} />
                                        <group.icon className="size-3.5" />
                                        <span>{t(`assets.kinds.${group.kind}`)}</span>
                                        <span className="opacity-50">{group.items.length}</span>
                                    </button>
                                    {isCollapsed ? null : (
                                        <div className="grid grid-cols-2 gap-2 px-1 pb-2 pt-1">
                                            {group.items.map((asset) => (
                                                <AssetCard key={asset.id} asset={asset} theme={theme} onInsert={() => onInsert(buildInsertPayload(asset))} onRemove={() => (removeAsset(asset.id), message.success(t("canvas.sidePanel.assetRemoved")))} />
                                            ))}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    assets.length ? (
                        <SidePanelEmpty icon={Search} title={t("canvas.sidePanel.noMatchingAssets")} actionLabel={t("canvas.sidePanel.clearFilters")} onAction={() => { setKeyword(""); setTagFilter("all"); }} theme={theme} />
                    ) : (
                        <SidePanelEmpty icon={ImageIcon} title={t("canvas.sidePanel.noAssets")} hint={t("canvas.sidePanel.noAssetsHint")} theme={theme} />
                    )
                )}
            </div>
        </div>
    );
});

function AssetCard({ asset, theme, onInsert, onRemove }: { asset: Asset; theme: CanvasTheme; onInsert: () => void; onRemove: () => void }) {
    const { t } = useTranslation();
    return (
        <div className="group relative aspect-square overflow-hidden rounded-xl border transition duration-200 hover:-translate-y-0.5 hover:shadow-lg" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
            <AssetCover asset={asset} />
            <div className="absolute inset-0 flex items-center justify-center gap-2.5 opacity-0 transition duration-200 group-hover:opacity-100 group-focus-within:opacity-100">
                <button
                    type="button"
                    onClick={onInsert}
                    className="grid size-8 place-items-center rounded-full border shadow-sm backdrop-blur transition hover:opacity-85"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    aria-label={t("canvas.sidePanel.inserted")}
                >
                    <Plus className="size-4" />
                </button>
                <Popconfirm title={t("canvas.sidePanel.removeAssetTitle")} okText={t("canvas.sidePanel.remove")} cancelText={t("common.cancel")} okButtonProps={{ danger: true }} onConfirm={onRemove}>
                    <button
                        type="button"
                        className="grid size-8 place-items-center rounded-full border shadow-sm backdrop-blur transition hover:opacity-85"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.error.strong }}
                        aria-label={t("canvas.sidePanel.removeAsset")}
                    >
                        <Trash2 className="size-4" />
                    </button>
                </Popconfirm>
            </div>
        </div>
    );
}

function AssetCover({ asset }: { asset: Asset }) {
    if (asset.kind === "text") return <div className="size-full overflow-hidden whitespace-pre-wrap break-words p-2.5 text-[11px] leading-snug opacity-80">{asset.data.content}</div>;
    if (asset.kind === "audio")
        return (
            <div className="flex size-full flex-col items-center justify-center gap-1.5 p-2.5 opacity-80">
                <Music2 className="size-6" />
                <span className="line-clamp-2 break-all text-center text-[11px] leading-snug">{asset.title}</span>
            </div>
        );
    if (asset.kind === "video") {
        if (asset.coverUrl) return <img src={asset.coverUrl} alt="" className="size-full object-cover transition duration-300 group-hover:scale-[1.04]" />;
        return <video src={`${asset.data.url}#t=0.1`} muted playsInline preload="metadata" className="size-full object-cover transition duration-300 group-hover:scale-[1.04]" />;
    }
    return <img src={asset.coverUrl || asset.data.dataUrl} alt="" className="size-full object-cover transition duration-300 group-hover:scale-[1.04]" />;
}

// ---------------------------------------------------------------------------
// Prompt library tab: collapsible source groups, lazy loading, and copy or text-node insertion actions.
// ---------------------------------------------------------------------------

const CanvasPromptsTab = memo(function CanvasPromptsTab({ onInsert, theme }: { onInsert: (payload: InsertAssetPayload) => void; theme: CanvasTheme }) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const sources = usePromptSourceStore((state) => state.sources);
    const enabledSources = useMemo(() => sources.filter((source) => source.enabled), [sources]);
    const [keyword, setKeyword] = useState("");
    const [expanded, setExpanded] = useState<Record<string, boolean>>({});
    const [detail, setDetail] = useState<Prompt | null>(null);

    const copyPrompt = async (prompt: string) => {
        try {
            await navigator.clipboard.writeText(prompt);
            message.success(t("canvas.sidePanel.promptCopied"));
        } catch {
            message.error(t("canvas.sidePanel.copyFailed"));
        }
    };

    return (
        <div className="flex h-full flex-col">
            <div className="px-3 pb-2.5 pt-1">
                <SidePanelSearch value={keyword} placeholder={t("canvas.sidePanel.searchPrompts")} theme={theme} onChange={setKeyword} />
            </div>
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-3">
                <div className="space-y-1">
                    {enabledSources.length ? enabledSources.map((source) => (
                        <PromptSourceGroup
                            key={source.id}
                            sourceId={source.id}
                            sourceName={source.name}
                            keyword={keyword}
                            open={!!expanded[source.id]}
                            theme={theme}
                            onToggle={() => setExpanded((prev) => ({ ...prev, [source.id]: !prev[source.id] }))}
                            onInsert={onInsert}
                            onView={setDetail}
                        />
                    )) : <SidePanelEmpty icon={BookOpen} title={t("canvas.sidePanel.noPrompts")} theme={theme} />}
                </div>
            </div>
            <PromptDetailDialog prompt={detail} onClose={() => setDetail(null)} onCopy={(prompt) => void copyPrompt(prompt)} />
        </div>
    );
});

function PromptSourceGroup({
    sourceId,
    sourceName,
    keyword,
    open,
    theme,
    onToggle,
    onInsert,
    onView,
}: {
    sourceId: string;
    sourceName: string;
    keyword: string;
    open: boolean;
    theme: CanvasTheme;
    onToggle: () => void;
    onInsert: (payload: InsertAssetPayload) => void;
    onView: (prompt: Prompt) => void;
}) {
    const { t } = useTranslation();
    // Cache a source after its first expansion to avoid repeated requests; search results also need the data for counts.
    const showResults = open || !!keyword.trim();
    const query = useQuery({ queryKey: ["side-panel-prompts", sourceId], queryFn: () => fetchSourcePrompts(sourceId), enabled: showResults, staleTime: 1000 * 60 * 60 });

    const filtered = useMemo(() => {
        const items = query.data || [];
        const q = keyword.trim().toLowerCase();
        if (!q) return items;
        return items.filter((item) => [item.title, item.prompt, ...item.tags].join(" ").toLowerCase().includes(q));
    }, [query.data, keyword]);

    const insertPrompt = (item: Prompt) => onInsert({ kind: "text", content: item.prompt, title: item.title });

    return (
        <div>
            <button type="button" onClick={onToggle} className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left text-xs font-semibold opacity-75 transition hover:opacity-100">
                <ChevronRight className={cn("size-3.5 transition-transform", showResults && "rotate-90")} />
                <BookOpen className="size-3.5" />
                <span className="min-w-0 flex-1 truncate">{sourceName}</span>
                {showResults && query.isSuccess ? <span className="opacity-50">{filtered.length}</span> : null}
            </button>
            {showResults ? (
                <div className="px-1 pb-2 pt-1">
                    {query.isLoading ? (
                        <div className="flex justify-center py-6" style={{ color: theme.node.muted }}>
                            <LoaderCircle className="size-4 animate-spin" />
                        </div>
                    ) : query.isError ? (
                        <button type="button" onClick={() => void query.refetch()} className="block w-full py-4 text-center text-xs opacity-80 transition hover:opacity-100" style={{ color: theme.error.strong }}>
                            {t("canvas.sidePanel.loadFailedRetry")}
                        </button>
                    ) : filtered.length ? (
                        <div className="space-y-1.5">
                            {filtered.map((item) => (
                                <PromptRow key={item.id} item={item} theme={theme} onInsert={() => insertPrompt(item)} onView={() => onView(item)} />
                            ))}
                        </div>
                    ) : (
                        <SidePanelEmpty compact icon={keyword.trim() ? Search : BookOpen} title={keyword.trim() ? t("canvas.sidePanel.noMatchingPrompts") : t("canvas.sidePanel.sourceEmpty")} theme={theme} />
                    )}
                </div>
            ) : null}
        </div>
    );
}

function PromptRow({ item, theme, onInsert, onView }: { item: Prompt; theme: CanvasTheme; onInsert: () => void; onView: () => void }) {
    const { t } = useTranslation();
    return (
        <div className="group relative flex items-center gap-2.5 rounded-lg px-2 py-2 transition hover:bg-[var(--canvas-left-hover)]">
            {item.coverUrl ? (
                <img src={item.coverUrl} alt="" className="size-10 shrink-0 rounded-md object-cover" loading="lazy" />
            ) : (
                <span className="grid size-10 shrink-0 place-items-center rounded-md" style={{ background: theme.node.panel }}>
                    <FileText className="size-4 opacity-50" />
                </span>
            )}
            <button type="button" onClick={onView} className="min-w-0 flex-1 text-left">
                <div className="truncate text-sm font-medium leading-snug">{item.title}</div>
                <div className="mt-0.5 truncate text-xs leading-snug opacity-50">{item.prompt}</div>
            </button>
            <div className="flex shrink-0 flex-col items-center gap-0.5">
                <button type="button" onClick={onView} className="grid size-6 place-items-center rounded-md opacity-60 transition hover:bg-[var(--canvas-left-hover)] hover:opacity-100" aria-label={t("canvas.sidePanel.viewDetails")} title={t("canvas.sidePanel.viewDetails")}>
                    <Eye className="size-3.5" />
                </button>
                <button
                    type="button"
                    onClick={onInsert}
                    className="grid size-6 place-items-center rounded-md opacity-60 transition hover:bg-[var(--canvas-left-hover)] hover:opacity-100"
                    style={{ color: theme.toolbar.activeText }}
                    aria-label={t("canvas.sidePanel.inserted")}
                    title={t("canvas.sidePanel.inserted")}
                >
                    <Plus className="size-3.5" />
                </button>
            </div>
        </div>
    );
}
