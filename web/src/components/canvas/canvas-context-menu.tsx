import { useEffect } from "react";
import type { ReactNode } from "react";
import { BetweenHorizontalStart, Braces, Copy, Download, FileText, Hash, LayoutDashboard, GalleryHorizontalEnd, GalleryHorizontal, Group, LayoutGrid, Lock, LockOpen, Plus, Star, Trash2, Ungroup, UserPlus, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { nodeContextActionAvailability } from "@/lib/canvas/node-context-actions";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData, ContextMenuState } from "@/types/canvas";
import type { VideoFramePosition } from "@/lib/canvas/canvas-video-frame";

export function CanvasNodeContextMenu({ menu, node, canCaptureVideoFrame, canCopyImage, canGroup, canUngroup, nodeLocked, nodeFinalized, customActions, onRunCustomAction, onClose, onCaptureVideoFrame, onDuplicate, onTidyWorkflow, onCopyImage, onGroup, onUngroup, onToggleLock, onToggleFinalized, onCreateSubject, onExpandAll, onCopyText, onDownloadNode, onCopyJson, onCopyTaskId, onDelete }: { menu: ContextMenuState; /** 右键命中的节点（电商子集按其类型/内容显隐）；未传则子集不渲染。 */ node?: CanvasNodeData | null; canCaptureVideoFrame: boolean; canCopyImage?: boolean; canGroup?: boolean; canUngroup?: boolean; nodeLocked?: boolean; nodeFinalized?: boolean; customActions?: Array<{ id: string; name: string }>; onRunCustomAction?: (id: string) => void; onClose: () => void; onCaptureVideoFrame: (position: VideoFramePosition) => void; onDuplicate: () => void; onTidyWorkflow?: () => void; onCopyImage?: () => void; onGroup?: () => void; onUngroup?: () => void; onToggleLock?: () => void; onToggleFinalized?: () => void; onCreateSubject?: (node: CanvasNodeData) => void; onExpandAll?: (node: CanvasNodeData) => void; onCopyText?: (node: CanvasNodeData) => void; onDownloadNode?: (node: CanvasNodeData) => void; onCopyJson?: (node: CanvasNodeData) => void; onCopyTaskId?: (node: CanvasNodeData) => void; onDelete: () => void }) {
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
    const showEcommerceSubset = showCreateSubject || showExpandAll || showCopyText || showDownloadNode || showCopyJson || showCopyTaskId;

    useEffect(() => {
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && target.closest(".ant-popover")) return;
            onClose();
        };
        window.addEventListener("pointerdown", close);
        return () => window.removeEventListener("pointerdown", close);
    }, [onClose]);

    return (
        <div
            className="fixed z-[80] min-w-44 overflow-hidden rounded-xl border py-1 shadow-2xl"
            style={{ left: menu.x, top: menu.y, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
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

function MenuButton({ icon, label, onClick, danger = false }: { icon: ReactNode; label: string; onClick?: () => void; danger?: boolean }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:opacity-80" style={{ color: danger ? theme.error.text : theme.node.text }} onClick={onClick}>
            {icon}
            <span>{label}</span>
        </button>
    );
}
