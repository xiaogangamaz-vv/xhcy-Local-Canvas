import type { CSSProperties, ReactNode } from "react";
import { Group, Plus, Ungroup } from "lucide-react";
import { Tooltip } from "antd";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { nodeBounds } from "@/lib/canvas/canvas-node-geometry";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";
import { useViewportClamp } from "./use-viewport-clamp";

const SELECTION_PAD = 14;

export function CanvasSelectionToolbar({
    nodes,
    viewport,
    showToolbar,
    canGroup,
    canUngroup,
    onGroup,
    onUngroup,
    onFrameDragStart,
    onConnectStart,
}: {
    nodes: CanvasNodeData[];
    viewport: ViewportTransform;
    showToolbar: boolean;
    canGroup: boolean;
    canUngroup: boolean;
    onGroup: () => void;
    onUngroup: () => void;
    /** 整选区按框移动：拖选区框边缘移动全部选中节点（#17）。 */
    onFrameDragStart?: (event: React.MouseEvent) => void;
    /** 拖加号连整个选区：从加号拖到目标节点，选区逐节点连线（#17）。 */
    onConnectStart?: (event: React.MouseEvent) => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [barRef, clampOffset] = useViewportClamp<HTMLDivElement>([nodes.map((node) => node.id).join(","), viewport.x, viewport.y, viewport.k]);
    if (nodes.length < 2) return null;

    const bounds = nodeBounds(nodes);
    const left = viewport.x + bounds.left * viewport.k - SELECTION_PAD;
    const top = viewport.y + bounds.top * viewport.k - SELECTION_PAD;
    const width = (bounds.right - bounds.left) * viewport.k + SELECTION_PAD * 2;
    const height = (bounds.bottom - bounds.top) * viewport.k + SELECTION_PAD * 2;
    const showActions = showToolbar && (canGroup || canUngroup);

    const edgeClass = "absolute cursor-move";
    const edgeProps = onFrameDragStart
        ? {
              title: t("canvas.nodeToolbar.selectionDragTitle"),
              onMouseDown: (event: React.MouseEvent) => {
                  event.stopPropagation();
                  onFrameDragStart(event);
              },
          }
        : {};
    return (
        <>
            <svg className="pointer-events-none absolute z-[65] overflow-visible" style={{ left, top, width, height }}>
                <rect
                    x={1}
                    y={1}
                    width={Math.max(width - 2, 0)}
                    height={Math.max(height - 2, 0)}
                    rx={16}
                    ry={16}
                    fill={theme.canvas.selectionFill}
                    stroke={theme.canvas.selectionStroke}
                    strokeOpacity={0.55}
                    strokeWidth={1.5}
                    strokeDasharray="7 5"
                    strokeLinecap="round"
                />
            </svg>
            {onFrameDragStart ? (
                <div className="absolute z-[66]" style={{ left, top, width, height }} data-selection-frame>
                    <div {...edgeProps} className={edgeClass} style={{ left: 0, top: -5, width: "100%", height: 10 }} />
                    <div {...edgeProps} className={edgeClass} style={{ left: 0, bottom: -5, width: "100%", height: 10 }} />
                    <div {...edgeProps} className={edgeClass} style={{ left: -5, top: 0, width: 10, height: "100%" }} />
                    <div {...edgeProps} className={edgeClass} style={{ right: -5, top: 0, width: 10, height: "100%" }} />
                </div>
            ) : null}
            {onConnectStart ? (
                <button
                    type="button"
                    data-selection-connect
                    title={t("canvas.nodeToolbar.selectionConnectTitle")}
                    aria-label={t("canvas.nodeToolbar.selectionConnectTitle")}
                    className="absolute z-[67] flex size-6 -translate-y-1/2 cursor-crosshair items-center justify-center rounded-full border shadow-sm transition hover:scale-110"
                    style={{ left: left + width + 6, top: top + height / 2, background: theme.toolbar.surface, color: theme.toolbar.surfaceText, borderColor: theme.toolbar.surfaceBorder }}
                    onMouseDown={(event) => {
                        event.stopPropagation();
                        onConnectStart(event);
                    }}
                >
                    <Plus className="size-4" />
                </button>
            ) : null}
            {showActions ? (
                <div
                    ref={barRef}
                    className="absolute z-[70] flex h-12 -translate-x-1/2 -translate-y-full items-center overflow-visible rounded-[18px] border text-[15px]"
                    style={{ left: left + width / 2, top: top - 8, marginLeft: clampOffset.x, marginTop: clampOffset.y, background: theme.toolbar.surface, color: theme.toolbar.surfaceText, borderColor: theme.toolbar.surfaceBorder, boxShadow: theme.toolbar.surfaceShadow, "--xhcy-surface-hover": theme.toolbar.surfaceHover } as CSSProperties}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    {canGroup ? <SelectionAction title={t("canvas.nodeToolbar.groupTitle")} label={t("canvas.nodeToolbar.group")} icon={<Group className="size-4" />} onClick={() => onGroup()} /> : null}
                    {canUngroup ? <SelectionAction title={t("canvas.nodeToolbar.ungroupTitle")} label={t("canvas.nodeToolbar.ungroup")} icon={<Ungroup className="size-4" />} onClick={() => onUngroup()} /> : null}
                </div>
            ) : null}
        </>
    );
}

function SelectionAction({ title, label, icon, onClick }: { title: string; label: string; icon: ReactNode; onClick: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <Tooltip title={title} placement="top" mouseEnterDelay={0.2} color={theme.toolbar.surface} styles={{ root: { color: theme.toolbar.surfaceText, boxShadow: theme.toolbar.tooltipShadow, fontSize: 13, fontWeight: 500 } }}>
            <button type="button" className="group relative flex h-12 items-center whitespace-nowrap px-1.5" onClick={onClick} aria-label={title}>
                <span className="flex h-9 items-center gap-2 rounded-lg px-2.5 transition group-hover:[background-color:var(--xhcy-surface-hover)]">
                    {icon}
                    <span>{label}</span>
                </span>
            </button>
        </Tooltip>
    );
}
