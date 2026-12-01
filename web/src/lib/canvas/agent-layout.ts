import dagre from "@dagrejs/dagre";

export type AgentLayoutNode = { id: string; width: number; height: number; x: number; y: number };
export type AgentLayoutEdge = { fromNodeId: string; toNodeId: string };

/**
 * Agent 批量新建节点的自动布局：只对本批新建节点组成的子图跑 dagre 分层布局（从左到右），
 * 返回 id → 新 position。布局包围盒的左上角锚定在本批节点布局前的最小 x/y 处，
 * 已有节点不参与、不移动。间距为已确认的边界值：ranksep 80（层间）、nodesep 60（同层）。
 */
export function layoutAgentCreatedNodes(nodes: AgentLayoutNode[], edges: AgentLayoutEdge[]): Map<string, { x: number; y: number }> {
    const result = new Map<string, { x: number; y: number }>();
    if (!nodes.length) return result;
    const graph = new dagre.graphlib.Graph();
    graph.setGraph({ rankdir: "LR", ranksep: 80, nodesep: 60 });
    graph.setDefaultEdgeLabel(() => ({}));
    const ids = new Set(nodes.map((node) => node.id));
    nodes.forEach((node) => graph.setNode(node.id, { width: node.width, height: node.height }));
    edges.forEach((edge) => {
        if (edge.fromNodeId !== edge.toNodeId && ids.has(edge.fromNodeId) && ids.has(edge.toNodeId)) graph.setEdge(edge.fromNodeId, edge.toNodeId);
    });
    dagre.layout(graph);
    // dagre 给的是节点中心坐标，先换算成左上角，再整体平移到锚点（本批布局前的最小 x/y）。
    const anchorX = Math.min(...nodes.map((node) => node.x));
    const anchorY = Math.min(...nodes.map((node) => node.y));
    let minX = Infinity;
    let minY = Infinity;
    const placed = nodes.map((node) => {
        const laid = graph.node(node.id);
        const x = laid.x - node.width / 2;
        const y = laid.y - node.height / 2;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        return { id: node.id, x, y };
    });
    placed.forEach((item) => result.set(item.id, { x: item.x - minX + anchorX, y: item.y - minY + anchorY }));
    return result;
}
