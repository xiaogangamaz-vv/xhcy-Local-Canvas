import { type CanvasNodeData } from "@/types/canvas";

// 拖动预览：把拖动起始位置 + 当前偏移应用到被拖节点，得到仅供渲染的节点数组。
// 未被拖的节点保持原对象引用不变，让 React.memo 的节点组件跳过重渲染；
// 正式坐标只在松手时一次性提交进 nodes 状态，拖动全程不写 nodes。
export function applyDragOffset(nodes: CanvasNodeData[], initialPositions: Map<string, { x: number; y: number }>, dx: number, dy: number): CanvasNodeData[] {
    if (initialPositions.size === 0 || (dx === 0 && dy === 0)) return nodes;
    let changed = false;
    const next = nodes.map((node) => {
        const initial = initialPositions.get(node.id);
        if (!initial) return node;
        changed = true;
        return { ...node, position: { x: initial.x + dx, y: initial.y + dy } };
    });
    return changed ? next : nodes;
}

// 小地图自动显示阈值：节点数达到下限且缩放不高于上限时自动出现。
// 口径借 ComfyReel 的 LOD 分档（远景档在节点 ≥30 且 zoom ≤0.35 时触发），小地图先用这一档。
export const MINIMAP_AUTO_SHOW_MIN_NODES = 30;
export const MINIMAP_AUTO_SHOW_MAX_ZOOM = 0.35;

export function shouldAutoShowMinimap(nodeCount: number, zoom: number): boolean {
    return nodeCount >= MINIMAP_AUTO_SHOW_MIN_NODES && zoom <= MINIMAP_AUTO_SHOW_MAX_ZOOM;
}
