import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowDownToLine, Clapperboard, ArrowUpFromLine, BetweenHorizontalStart, Braces, ClipboardPaste, Copy, Download, FileText, Hash, LayoutDashboard, GalleryHorizontalEnd, GalleryHorizontal, Globe, Group, LayoutGrid, Link2, Lock, LockOpen, Plus, Redo2, Search, SquareDashedMousePointer, Star, Trash2, Undo2, Ungroup, Upload, UserPlus, Waypoints, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { nodeContextActionAvailability } from "@/lib/canvas/node-context-actions";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData, ContextMenuState } from "@/types/canvas";
import type { VideoFramePosition } from "@/lib/canvas/canvas-video-frame";
import { useViewportClamp } from "./use-viewport-clamp";

export function CanvasNodeContextMenu({ menu, node, canCaptureVideoFrame, canCopyImage, canGroup, canUngroup, canStoryboardGroup, onStoryboardGroup, nodeLocked, nodeFinalized, customActions, onRunCustomAction, onClose, onCaptureVideoFrame, onDuplicate, onTidyWorkflow, onCopyImage, onGroup, onUngroup, onToggleLock, onToggleFinalized, onCreateSubject, onExpandAll, onCopyText, onDownloadNode, onCopyJson, onCopyTaskId, onRateNode, onDeleteOtherResults, onPanoramaView, onVideoEditChain, onDelete }: { menu: ContextMenuState; /** 右键命中的节点（电商子集按其类型/内容显隐）；未传则子集不渲染。 */ node?: CanvasNodeData | null; canCaptureVideoFrame: boolean; canCopyImage?: boolean; canGroup?: boolean; canUngroup?: boolean; canStoryboardGroup?: boolean; onStoryboardGroup?: () => void; nodeLocked?: boolean; nodeFinalized?: boolean; customActions?: Array<{ id: string; name: string }>; onRunCustomAction?: (id: string) => void; onClose: () => void; onCaptureVideoFrame: (position: VideoFramePosition) => void; onDuplicate: () => void; onTidyWorkflow?: () => void; onCopyImage?: () => void; onGroup?: () => void; onUngroup?: () => void; onToggleLock?: () => void; onToggleFinalized?: () => void; onCreateSubject?: (node: CanvasNodeData) => void; onExpandAll?: (node: CanvasNodeData) => void; onCopyText?: (node: CanvasNodeData) => void; onDownloadNode?: (node: CanvasNodeData) => void; onCopyJson?: (node: CanvasNodeData) => void; onCopyTaskId?: (node: CanvasNodeData) => void; onRateNode?: (node: CanvasNodeData, rating: number | undefined) => void; onDeleteOtherResults?: (node: CanvasNodeData) => void; onPanoramaView?: (node: CanvasNodeData) => void; onVideoEditChain?: (node: CanvasNodeData) => void; onDelete: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    // 电商高频子集：可用性（node-context-actions 纯逻辑）与回调双条件才渲染，杜绝点了没反应。
    const availability = menu.type === "node" && node ? nodeContextActionAvailability(node) : null;
    const showCreateSubject = Boolean(availability?.createSubject && node && onCreateSubject);
    const showExpandAll = Boolean(availability?.expandAll && node && onExpandAll);
    const showCopyText = Boolean(availability?.copyText && node && onCopyText);
    const showDownloadNode = Boolean(availability?.download && node && onDownloadNode);
    const showCopyJson = Boolean(availability?.copyJson && node && onCopyJson);
    const showCopyTaskId = Boolean(availability?.copyTaskId && node && onCopyTaskId);
    const showRate = Boolean(availability?.rate && node && onRateNode);
    const showDeleteOthers = Boolean(availability?.deleteOthers && node && onDeleteOtherResults);
    const showPanorama = Boolean(availability?.panorama && node && onPanoramaView);
    const showVideoEditChain = Boolean(availability?.videoEditChain && node && onVideoEditChain);
    const showEcommerceSubset = showCreateSubject || showExpandAll || showCopyText || showDownloadNode || showCopyJson || showCopyTaskId || showRate || showDeleteOthers || showPanorama || showVideoEditChain;

    useEffect(() => {
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && target.closest(".ant-popover")) return;
            onClose();
        };
        window.addEventListener("pointerdown", close);
        return () => window.removeEventListener("pointerdown", close);
    }, [onClose]);
    const [menuRef, clampOffset] = useViewportClamp<HTMLDivElement>([menu.x, menu.y]);

    return (
        <div
            ref={menuRef}
            className="fixed z-[80] max-h-[calc(100vh-24px)] min-w-44 overflow-y-auto rounded-xl border py-1 shadow-2xl thin-scrollbar"
            style={{ left: menu.x + clampOffset.x, top: menu.y + clampOffset.y, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {canCaptureVideoFrame ? (
                <>
                    <MenuButton icon={<BetweenHorizontalStart className="size-4" />} label={t("canvas.videoFrames.first")} onClick={() => onCaptureVideoFrame("first")} />
                    <MenuButton icon={<GalleryHorizontalEnd className="size-4" />} label={t("canvas.videoFrames.last")} onClick={() => onCaptureVideoFrame("last")} />
                    <MenuButton icon={<GalleryHorizontal className="size-4" />} label={t("canvas.videoFrames.current")} onClick={() => onCaptureVideoFrame("current")} />
                    <div className="my-1 border-t" style={{ borderColor: theme.toolbar.border }} />
                </>
            ) : null}
            {menu.type === "node" && canGroup ? <MenuButton icon={<Group className="size-4" />} label={t("canvas.nodeToolbar.group")} onClick={() => onGroup?.()} /> : null}
            {menu.type === "node" && canUngroup ? <MenuButton icon={<Ungroup className="size-4" />} label={t("canvas.nodeToolbar.ungroup")} onClick={() => onUngroup?.()} /> : null}
            {menu.type === "node" && canStoryboardGroup && onStoryboardGroup ? <MenuButton icon={<Clapperboard className="size-4" />} label={t("canvas.storyboardGroup.toStoryboardGroup", { defaultValue: "转为分镜组" })} onClick={onStoryboardGroup} /> : null}
            {menu.type === "node" ? <MenuButton icon={<Plus className="size-4" />} label={t("canvas.controls.duplicate")} onClick={onDuplicate} /> : null}
            {menu.type === "node" && onTidyWorkflow ? <MenuButton icon={<LayoutDashboard className="size-4" />} label={t("canvas.controls.tidyWorkflow")} onClick={onTidyWorkflow} /> : null}
            {menu.type === "node" && canCopyImage && onCopyImage ? <MenuButton icon={<Copy className="size-4" />} label={t("canvas.controls.copyImage")} onClick={onCopyImage} /> : null}
            {menu.type === "node" && onToggleLock ? <MenuButton icon={nodeLocked ? <LockOpen className="size-4" /> : <Lock className="size-4" />} label={t(nodeLocked ? "canvas.nodeToolbar.unlock" : "canvas.nodeToolbar.lock")} onClick={onToggleLock} /> : null}
            {menu.type === "node" && onToggleFinalized ? <MenuButton icon={<Star className="size-4" />} label={t(nodeFinalized ? "canvas.nodeToolbar.unfinalize" : "canvas.nodeToolbar.finalize")} onClick={onToggleFinalized} /> : null}
            {showEcommerceSubset && node ? (
                <>
                    <div className="my-1 border-t" style={{ borderColor: theme.toolbar.border }} />
                    {showCreateSubject ? <MenuButton icon={<UserPlus className="size-4" />} label={t("canvas.contextMenu.createSubject")} onClick={() => onCreateSubject?.(node)} /> : null}
                    {showExpandAll ? <MenuButton icon={<LayoutGrid className="size-4" />} label={t("canvas.contextMenu.expandAll")} onClick={() => onExpandAll?.(node)} /> : null}
                    {showCopyText ? <MenuButton icon={<FileText className="size-4" />} label={t("canvas.contextMenu.copyText")} onClick={() => onCopyText?.(node)} /> : null}
                    {showDownloadNode ? <MenuButton icon={<Download className="size-4" />} label={t("common.download")} onClick={() => onDownloadNode?.(node)} /> : null}
                    {showCopyJson ? <MenuButton icon={<Braces className="size-4" />} label={t("canvas.contextMenu.copyJson")} onClick={() => onCopyJson?.(node)} /> : null}
                    {showCopyTaskId ? <MenuButton icon={<Hash className="size-4" />} label={t("canvas.contextMenu.copyTaskId")} onClick={() => onCopyTaskId?.(node)} /> : null}
                    {showPanorama ? <MenuButton icon={<Globe className="size-4" />} label={t("canvas.contextMenu.panoramaView", { defaultValue: "全景查看" })} onClick={() => onPanoramaView?.(node)} /> : null}
                    {showVideoEditChain ? <MenuButton icon={<Clapperboard className="size-4" />} label={t("canvas.contextMenu.videoEditChain", { defaultValue: "两步视频编辑链…" })} onClick={() => onVideoEditChain?.(node)} /> : null}
                    {showDeleteOthers ? <MenuButton icon={<Trash2 className="size-4" />} label={t("canvas.contextMenu.deleteOtherResults", { defaultValue: "删除其他结果（只留主结果）" })} onClick={() => onDeleteOtherResults?.(node)} danger /> : null}
                    {showRate ? (
                        <div className="flex items-center gap-1 px-3 py-2" role="group" aria-label={t("canvas.contextMenu.rating", { defaultValue: "评分" })}>
                            <span className="mr-1 text-xs" style={{ color: theme.node.muted }}>
                                {t("canvas.contextMenu.rating", { defaultValue: "评分" })}
                            </span>
                            {[1, 2, 3, 4, 5].map((value) => (
                                <button
                                    key={value}
                                    type="button"
                                    className="grid size-6 place-items-center rounded-full transition hover:opacity-70"
                                    aria-label={t("canvas.contextMenu.ratingValue", { value, defaultValue: "{{value}} 星" })}
                                    title={t("canvas.contextMenu.ratingValue", { value, defaultValue: "{{value}} 星" })}
                                    onClick={() => onRateNode?.(node, availability?.rating === value ? undefined : value)}
                                >
                                    <Star className="size-4" fill={availability?.rating && value <= availability.rating ? "currentColor" : "none"} style={{ color: availability?.rating && value <= availability.rating ? theme.selection.stroke : theme.node.muted }} />
                                </button>
                            ))}
                        </div>
                    ) : null}
                </>
            ) : null}
            {menu.type === "node" && customActions?.length && onRunCustomAction ? (
                <>
                    <div className="my-1 border-t" style={{ borderColor: theme.toolbar.border }} />
                    <div className="px-3 pb-0.5 pt-1 text-[10px] font-medium uppercase tracking-wide" style={{ color: theme.node.muted }}>
                        {t("canvas.toolbar.customActions")}
                    </div>
                    {customActions.map((action) => (
                        <MenuButton key={action.id} icon={<Zap className="size-4" />} label={action.name} onClick={() => onRunCustomAction(action.id)} />
                    ))}
                    <div className="my-1 border-t" style={{ borderColor: theme.toolbar.border }} />
                </>
            ) : null}
            <MenuButton icon={<Trash2 className="size-4" />} label={t("canvas.controls.delete")} onClick={onDelete} danger />
        </div>
    );
}

function MenuButton({ icon, label, onClick, danger = false, disabled = false, hint }: { icon: ReactNode; label: string; onClick?: () => void; danger?: boolean; disabled?: boolean; hint?: string }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <button
            type="button"
            disabled={disabled}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors enabled:hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-45"
            style={{ color: danger ? theme.error.text : theme.node.text }}
            onClick={onClick}
        >
            {icon}
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {hint ? (
                <span className="shrink-0 text-[10px]" style={{ color: theme.node.muted }}>
                    {hint}
                </span>
            ) : null}
        </button>
    );
}

function MenuDivider() {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return <div className="my-1 border-t" style={{ borderColor: theme.toolbar.border }} />;
}

/** 浮层菜单外壳：点任意处关闭（与节点右键菜单同一口径，ant 弹层内点击不关）。 */
function ShellMenuShell({ x, y, onClose, children }: { x: number; y: number; onClose: () => void; children: ReactNode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useEffect(() => {
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && target.closest(".ant-popover")) return;
            onClose();
        };
        window.addEventListener("pointerdown", close);
        return () => window.removeEventListener("pointerdown", close);
    }, [onClose]);
    // 菜单不溢出视口右/下缘：按估算宽高钳制（与节点菜单的固定定位同口径）。
    const left = Math.max(8, Math.min(x, window.innerWidth - 232));
    const top = Math.max(8, Math.min(y, window.innerHeight - 320));
    return (
        <div
            className="fixed z-[80] max-h-[70vh] min-w-44 overflow-y-auto rounded-xl border py-1 shadow-2xl thin-scrollbar"
            style={{ left, top, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
        >
            {children}
        </div>
    );
}

/** 画布空白右键菜单（ComfyReel 第二批）：上传/添加节点/撤销/重做/粘贴/全选/整理布局，全部复用页面既有动作。 */
export function CanvasBlankContextMenu({
    x,
    y,
    canUndo,
    canRedo,
    onClose,
    onUpload,
    onAddNode,
    onUndo,
    onRedo,
    onPaste,
    onSelectAll,
    onTidy,
}: {
    x: number;
    y: number;
    canUndo: boolean;
    canRedo: boolean;
    onClose: () => void;
    onUpload: () => void;
    onAddNode: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onPaste: () => void;
    onSelectAll: () => void;
    onTidy: () => void;
}) {
    const { t } = useTranslation();
    return (
        <ShellMenuShell x={x} y={y} onClose={onClose}>
            <MenuButton icon={<Upload className="size-4" />} label={t("canvas.toolbar.upload")} onClick={onUpload} />
            <MenuButton icon={<Plus className="size-4" />} label={t("canvas.shell.addNode")} hint="Tab" onClick={onAddNode} />
            <MenuDivider />
            <MenuButton icon={<Undo2 className="size-4" />} label={t("canvas.undo")} hint="Ctrl+Z" disabled={!canUndo} onClick={onUndo} />
            <MenuButton icon={<Redo2 className="size-4" />} label={t("canvas.redo")} hint="Ctrl+Shift+Z" disabled={!canRedo} onClick={onRedo} />
            <MenuButton icon={<ClipboardPaste className="size-4" />} label={t("canvas.shell.paste")} hint="Ctrl+V" onClick={onPaste} />
            <MenuDivider />
            <MenuButton icon={<SquareDashedMousePointer className="size-4" />} label={t("canvas.shortcut.selectAll")} hint="Ctrl+A" onClick={onSelectAll} />
            <MenuButton icon={<LayoutDashboard className="size-4" />} label={t("canvas.toolbar.tidy")} onClick={onTidy} />
        </ShellMenuShell>
    );
}

/** 连线右键菜单（ComfyReel 第二批）：删线/选上游/选下游/选两端/复制任务 ID（无任务 ID 禁用并注明原因）。 */
export function CanvasConnectionContextMenu({
    x,
    y,
    taskId,
    onClose,
    onDelete,
    onSelectUpstream,
    onSelectDownstream,
    onSelectBoth,
    onCopyTaskId,
}: {
    x: number;
    y: number;
    taskId: string;
    onClose: () => void;
    onDelete: () => void;
    onSelectUpstream: () => void;
    onSelectDownstream: () => void;
    onSelectBoth: () => void;
    onCopyTaskId: () => void;
}) {
    const { t } = useTranslation();
    return (
        <ShellMenuShell x={x} y={y} onClose={onClose}>
            <MenuButton icon={<ArrowUpFromLine className="size-4" />} label={t("canvas.shell.selectUpstream")} onClick={onSelectUpstream} />
            <MenuButton icon={<ArrowDownToLine className="size-4" />} label={t("canvas.shell.selectDownstream")} onClick={onSelectDownstream} />
            <MenuButton icon={<Waypoints className="size-4" />} label={t("canvas.shell.selectBothEnds")} onClick={onSelectBoth} />
            <MenuDivider />
            <MenuButton
                icon={<Hash className="size-4" />}
                label={t("canvas.contextMenu.copyTaskId")}
                hint={taskId ? undefined : t("canvas.shell.noTaskId")}
                disabled={!taskId}
                onClick={onCopyTaskId}
            />
            <MenuDivider />
            <MenuButton icon={<Trash2 className="size-4" />} label={t("canvas.shell.deleteConnection")} onClick={onDelete} danger />
        </ShellMenuShell>
    );
}

/**
 * 点端口弹菜单选连节点（ComfyReel 第二批）：候选已按连线准入过滤（页面侧 portConnectCandidates），
 * 点选即连线；底部「新建节点并连线」触发现有连线创建菜单。无候选时明示原因，不给空菜单。
 */
export function CanvasPortConnectMenu({
    x,
    y,
    candidates,
    onClose,
    onPick,
    onCreateNew,
}: {
    x: number;
    y: number;
    candidates: Array<{ id: string; title: string; typeLabel: string }>;
    onClose: () => void;
    onPick: (nodeId: string) => void;
    onCreateNew: () => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <ShellMenuShell x={x} y={y} onClose={onClose}>
            <div className="px-3 pb-0.5 pt-1 text-[10px] font-medium uppercase tracking-wide" style={{ color: theme.node.muted }}>
                {t("canvas.shell.connectTo")}
            </div>
            {candidates.length ? (
                candidates.map((candidate) => (
                    <MenuButton key={candidate.id} icon={<Link2 className="size-4" />} label={candidate.title} hint={candidate.typeLabel} onClick={() => onPick(candidate.id)} />
                ))
            ) : (
                <div className="px-3 py-2 text-xs" style={{ color: theme.node.muted }}>
                    {t("canvas.shell.noConnectableNodes")}
                </div>
            )}
            <MenuDivider />
            <MenuButton icon={<Plus className="size-4" />} label={t("canvas.shell.createAndConnect")} onClick={onCreateNew} />
        </ShellMenuShell>
    );
}

/**
 * 节点搜索浮层（Ctrl/Cmd+F）：输入过滤、上下键移动、回车定位并选中、Esc 关闭。
 * 结果由页面侧 searchCanvasNodes 给出；本组件只管输入与高亮行。
 */
export function CanvasNodeSearchBox({
    results,
    query,
    onQueryChange,
    onPick,
    onClose,
}: {
    results: Array<{ id: string; title: string; typeLabel: string }>;
    query: string;
    onQueryChange: (query: string) => void;
    onPick: (nodeId: string) => void;
    onClose: () => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const inputRef = useRef<HTMLInputElement>(null);
    const [activeIndex, setActiveIndex] = useState(0);
    useEffect(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
    }, []);
    useEffect(() => setActiveIndex(0), [query]);
    const active = results[Math.min(activeIndex, Math.max(0, results.length - 1))];
    return (
        <div
            data-canvas-shortcuts-ignore
            data-canvas-no-zoom
            className="absolute left-1/2 top-16 z-[95] w-[min(420px,calc(100%-32px))] -translate-x-1/2 overflow-hidden rounded-2xl border shadow-2xl"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
        >
            <div className="flex items-center gap-2 border-b px-3 py-2.5" style={{ borderColor: theme.toolbar.border }}>
                <Search className="size-4 shrink-0" style={{ color: theme.node.muted }} />
                <input
                    ref={inputRef}
                    value={query}
                    placeholder={t("canvas.shell.searchNodesPlaceholder")}
                    aria-label={t("canvas.shell.searchNodesPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                    onChange={(event) => onQueryChange(event.target.value)}
                    onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Escape") {
                            event.preventDefault();
                            onClose();
                        } else if (event.key === "ArrowDown") {
                            event.preventDefault();
                            setActiveIndex((index) => (results.length ? (index + 1) % results.length : 0));
                        } else if (event.key === "ArrowUp") {
                            event.preventDefault();
                            setActiveIndex((index) => (results.length ? (index - 1 + results.length) % results.length : 0));
                        } else if (event.key === "Enter" && active) {
                            event.preventDefault();
                            onPick(active.id);
                        }
                    }}
                />
                <span className="shrink-0 text-[10px]" style={{ color: theme.node.muted }}>
                    Esc
                </span>
            </div>
            <div className="max-h-[320px] overflow-y-auto py-1 thin-scrollbar">
                {results.length ? (
                    results.map((result, index) => (
                        <button
                            key={result.id}
                            type="button"
                            className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:opacity-80"
                            style={{ background: index === activeIndex ? theme.toolbar.activeBg : "transparent", color: theme.node.text }}
                            onMouseEnter={() => setActiveIndex(index)}
                            onClick={() => onPick(result.id)}
                        >
                            <span className="min-w-0 flex-1 truncate">{result.title}</span>
                            <span className="shrink-0 text-[10px]" style={{ color: theme.node.muted }}>
                                {result.typeLabel}
                            </span>
                        </button>
                    ))
                ) : (
                    <div className="px-3 py-3 text-xs" style={{ color: theme.node.muted }}>
                        {t("canvas.shell.searchNoResults")}
                    </div>
                )}
            </div>
        </div>
    );
}
