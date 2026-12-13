import { useEffect } from "react";
import type { ReactNode } from "react";
import { BetweenHorizontalStart, Copy, LayoutDashboard, GalleryHorizontalEnd, GalleryHorizontal, Group, Lock, LockOpen, Plus, Star, Trash2, Ungroup, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { ContextMenuState } from "@/types/canvas";
import type { VideoFramePosition } from "@/lib/canvas/canvas-video-frame";

export function CanvasNodeContextMenu({ menu, canCaptureVideoFrame, canCopyImage, canGroup, canUngroup, nodeLocked, nodeFinalized, customActions, onRunCustomAction, onClose, onCaptureVideoFrame, onDuplicate, onTidyWorkflow, onCopyImage, onGroup, onUngroup, onToggleLock, onToggleFinalized, onDelete }: { menu: ContextMenuState; canCaptureVideoFrame: boolean; canCopyImage?: boolean; canGroup?: boolean; canUngroup?: boolean; nodeLocked?: boolean; nodeFinalized?: boolean; customActions?: Array<{ id: string; name: string }>; onRunCustomAction?: (id: string) => void; onClose: () => void; onCaptureVideoFrame: (position: VideoFramePosition) => void; onDuplicate: () => void; onTidyWorkflow?: () => void; onCopyImage?: () => void; onGroup?: () => void; onUngroup?: () => void; onToggleLock?: () => void; onToggleFinalized?: () => void; onDelete: () => void }) {
    const { t } = useTranslation();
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
