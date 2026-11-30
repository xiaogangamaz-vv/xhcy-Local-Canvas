import { toolInputSchemas, toolNames, type ToolName } from "./schemas.js";
import type { CanvasNode, CanvasSnapshot } from "./types.js";

/** 判断传入名称是否为已注册的画布工具。 */
export function isToolName(name: unknown): name is ToolName {
    return typeof name === "string" && toolNames.includes(name as ToolName);
}

/** 按工具名称校验并解析调用参数。 */
export function parseToolInput(name: ToolName, input: unknown) {
    return toolInputSchemas[name].parse(input ?? {});
}

/**
 * 分层压缩画布快照：选中节点与当前视口内的节点给压缩版（含元数据摘要），
 * 视口外的远处节点只给位置与尺寸（省 token 又不丢布局信息），要细节再用 canvas_get_node 读单个节点。
 * 视口按 1600×1000 屏幕估算世界矩形（viewport 为平移+缩放变换）。
 */
export function compactCanvasState(state: CanvasSnapshot | null) {
    if (!state) throw new Error("当前没有已连接画布");
    const viewport = state.viewport;
    const view = viewport && viewport.k > 0 ? { left: -viewport.x / viewport.k, top: -viewport.y / viewport.k, right: (-viewport.x + 1600) / viewport.k, bottom: (-viewport.y + 1000) / viewport.k } : null;
    const selected = new Set(state.selectedNodeIds || []);
    let distantNodeCount = 0;
    const nodes = (state.nodes || []).map((node) => {
        const inView = !view || selected.has(node.id) || (node.position.x < view.right && node.position.x + node.width > view.left && node.position.y < view.bottom && node.position.y + node.height > view.top);
        if (inView) return compactNode(node);
        distantNodeCount += 1;
        return { id: node.id, type: node.type, title: node.title, position: node.position, width: node.width, height: node.height };
    });
    return { ...state, nodes, ...(distantNodeCount ? { distantNodeCount } : {}) };
}

/** 压缩单个画布节点的元数据内容。 */
export function compactNode(node: CanvasNode) {
    const metadata = { ...(node.metadata || {}) };
    if (typeof metadata.content === "string" && metadata.content.length > 240) metadata.content = `${metadata.content.slice(0, 120)}...`;
    return { id: node.id, type: node.type, title: node.title, position: node.position, width: node.width, height: node.height, metadata };
}

/** 返回单个画布节点的完整内容（不截断），供 canvas_get_node 读回长文本节点。 */
export function fullCanvasNode(node: CanvasNode) {
    return { id: node.id, type: node.type, title: node.title, position: node.position, width: node.width, height: node.height, metadata: { ...(node.metadata || {}) } };
}

/** 计算新节点在当前画布右侧的默认横坐标。 */
export function nextCanvasX(state: CanvasSnapshot | null) {
    const nodes = state?.nodes || [];
    return nodes.length ? Math.max(...nodes.map((node) => node.position.x + node.width)) + 80 : 0;
}
