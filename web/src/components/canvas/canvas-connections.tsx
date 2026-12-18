import { memo, type MouseEvent as ReactMouseEvent } from "react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasConnection, CanvasNodeData, ConnectionHandle, Position } from "@/types/canvas";

export const ConnectionPath = memo(function ConnectionPath({
    connection,
    from,
    to,
    active,
    onSelect,
    onContextMenu,
    selected,
    reconnecting,
    endpointRadius,
    onReconnectStart,
}: {
    connection: CanvasConnection;
    from: CanvasNodeData;
    to: CanvasNodeData;
    active: boolean;
    /** 稳定回调（传 connectionId）：内联闭包会打穿 memo、平移每帧重渲染全部连线。 */
    onSelect: (connectionId: string) => void;
    onContextMenu?: (event: ReactMouseEvent<SVGPathElement>, connectionId: string) => void;
    /** 选中态下两端渲染可拖拽手柄，用于端点重连。 */
    selected?: boolean;
    /** 本条连线正被拖拽重连时淡化本体（拖拽线由 ActiveConnectionPath 另绘）。 */
    reconnecting?: boolean;
    /** 端点手柄半径（世界坐标，调用方按缩放换算成近似恒定的屏幕尺寸）。 */
    endpointRadius?: number;
    onReconnectStart?: (event: ReactMouseEvent<SVGCircleElement>, connectionId: string, end: "from" | "to") => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const startX = from.position.x + from.width;
    const startY = from.position.y + from.height / 2;
    const endX = to.position.x;
    const endY = to.position.y + to.height / 2;
    const dx = Math.abs(endX - startX);
    const curvature = Math.max(dx * 0.5, 50);
    const pathD = `M ${startX} ${startY} C ${startX + curvature} ${startY}, ${endX - curvature} ${endY}, ${endX} ${endY}`;
    const handleRadius = endpointRadius || 8;
    const showHandles = Boolean(selected && onReconnectStart && !reconnecting);

    // 手柄命中圈必须带 data-connection-id：xhcy-canvas 在 pointerdown 阶段靠
    // closest("[data-node-id],[data-connection-id]") 判背景点击，缺标记会被先行
    // 启动平移/框选并 setPointerCapture，手柄 onMouseDown 的 stopPropagation 挡不住。
    const renderHandle = (end: "from" | "to", cx: number, cy: number) => (
        <g key={end}>
            <circle
                data-connection-id={connection.id}
                data-connection-end={end}
                cx={cx}
                cy={cy}
                r={handleRadius * 2.4}
                fill="transparent"
                style={{ cursor: "grab", pointerEvents: "all" }}
                onMouseDown={(event) => {
                    event.stopPropagation();
                    onReconnectStart?.(event, connection.id, end);
                }}
            />
            <circle cx={cx} cy={cy} r={handleRadius} fill={theme.node.panel} stroke={theme.node.activeStroke} strokeWidth={1.5} vectorEffect="non-scaling-stroke" style={{ pointerEvents: "none" }} />
        </g>
    );

    return (
        <g>
            <path
                data-connection-id={connection.id}
                d={pathD}
                stroke="transparent"
                strokeWidth="16"
                fill="none"
                style={{ cursor: "pointer", pointerEvents: "stroke" }}
                onClick={(event) => {
                    event.stopPropagation();
                    onSelect(connection.id);
                }}
                onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onContextMenu?.(event, connection.id);
                }}
            />
            <path
                d={pathD}
                stroke={active ? theme.selection.stroke : theme.node.muted}
                strokeWidth={active ? 3 : 2}
                strokeOpacity={reconnecting ? 0.22 : active ? 1 : 0.82}
                fill="none"
                style={{ filter: active ? `drop-shadow(0 0 8px ${theme.selection.stroke}66)` : undefined, pointerEvents: "none" }}
            />
            {showHandles ? renderHandle("from", startX, startY) : null}
            {showHandles ? renderHandle("to", endX, endY) : null}
        </g>
    );
});

export function ActiveConnectionPath({ node, handle, mouseWorld, target, invalid }: { node?: CanvasNodeData; handle: ConnectionHandle; mouseWorld: Position; target?: CanvasNodeData; invalid?: boolean }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    if (!node) return null;

    const startX = handle.handleType === "source" ? node.position.x + node.width : mouseWorld.x;
    const startY = handle.handleType === "source" ? node.position.y + node.height / 2 : mouseWorld.y;
    const endX = handle.handleType === "source" ? mouseWorld.x : node.position.x;
    const endY = handle.handleType === "source" ? mouseWorld.y : node.position.y + node.height / 2;
    const snappedStartX = handle.handleType === "target" && target ? target.position.x + target.width : startX;
    const snappedStartY = handle.handleType === "target" && target ? target.position.y + target.height / 2 : startY;
    const snappedEndX = handle.handleType === "source" && target ? target.position.x : endX;
    const snappedEndY = handle.handleType === "source" && target ? target.position.y + target.height / 2 : endY;
    const distance = Math.abs(snappedEndX - snappedStartX);
    const pathD = `M ${snappedStartX} ${snappedStartY} C ${snappedStartX + distance * 0.5} ${snappedStartY}, ${snappedEndX - distance * 0.5} ${snappedEndY}, ${snappedEndX} ${snappedEndY}`;

    return <path d={pathD} stroke={invalid ? theme.error.strong : theme.selection.stroke} strokeWidth="2" fill="none" strokeDasharray="5,5" />;
}

// 拖线/重连时落在候选节点端口锚点上的准入环：合法=主题激活色，非法=主题错误色。
// 画在 SVG 层而不是改节点端口点本身，是为了不动节点组件的端口渲染。
export function ConnectionPortRing({ x, y, radius, invalid }: { x: number; y: number; radius: number; invalid?: boolean }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const color = invalid ? theme.error.strong : theme.selection.stroke;
    return <circle cx={x} cy={y} r={radius} fill={`${color}22`} stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" style={{ pointerEvents: "none" }} />;
}
