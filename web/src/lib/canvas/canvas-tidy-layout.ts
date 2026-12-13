import { layoutAgentCreatedNodes } from "./agent-layout";

/**
 * 一键整理画布（ComfyReel #7）：分层布局复用既有 dagre（MIT，已在依赖中，Agent
 * 批量新建节点同款），不引入 ELK.js——ELK 为 EPL-2.0 弱 copyleft，分发须附其
 * 许可证并开放其源码，与《星火画布许可证》v1.0 的商业限制并存时口径存疑，
 * 且 dagre 已能完成从左到右的分层布局。
 *
 * 口径：
 * - 按连线把顶层节点分成工作流块（无向连通分量），每块内部 dagre 分层（左→右），
 *   块与块纵向堆叠、块间留白；没有连线的散节点收成网格块排在最后。
 * - 块的先后按整理前块内最小 y、再最小 x 排，尽量不打乱用户已有的上下顺序。
 * - 整体锚定在整理前全部顶层节点的最小 x/y，不把画布内容搬到别处。
 * - 组内子节点不参与布局，跟着组节点同量平移，组内相对位置不变；
 *   子节点与外部的连线按其所属组计入分块。
 * - 锁定（locked）只约束 Agent 写改，用户本人点整理照常移动（与锁定语义一致）。
 */
export type TidyNode = {
    id: string;
    width: number;
    height: number;
    position: { x: number; y: number };
    metadata?: { groupId?: string };
};
export type TidyConnection = { fromNodeId: string; toNodeId: string };

const BLOCK_GAP = 140;
const LOOSE_GAP_X = 60;
const LOOSE_GAP_Y = 60;
const LOOSE_MAX_COLUMNS = 6;

type Block = { nodes: TidyNode[]; edges: TidyConnection[]; minX: number; minY: number };

function topLevelRepresentative(node: TidyNode, byId: Map<string, TidyNode>): TidyNode {
    const groupId = node.metadata?.groupId;
    return (groupId && byId.get(groupId)) || node;
}

function buildBlocks(nodes: TidyNode[], connections: TidyConnection[]): { blocks: Block[]; loose: TidyNode[]; childrenByGroup: Map<string, TidyNode[]> } {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const childrenByGroup = new Map<string, TidyNode[]>();
    const topLevel: TidyNode[] = [];
    for (const node of nodes) {
        const groupId = node.metadata?.groupId;
        if (groupId && byId.has(groupId) && groupId !== node.id) {
            const list = childrenByGroup.get(groupId) || [];
            list.push(node);
            childrenByGroup.set(groupId, list);
        } else {
            topLevel.push(node);
        }
    }
    const topIds = new Set(topLevel.map((node) => node.id));
    const adjacency = new Map<string, Set<string>>(topLevel.map((node) => [node.id, new Set()]));
    const edges: TidyConnection[] = [];
    for (const connection of connections) {
        const fromNode = byId.get(connection.fromNodeId);
        const toNode = byId.get(connection.toNodeId);
        if (!fromNode || !toNode) continue;
        const from = topLevelRepresentative(fromNode, byId).id;
        const to = topLevelRepresentative(toNode, byId).id;
        if (from === to || !topIds.has(from) || !topIds.has(to)) continue;
        edges.push({ fromNodeId: from, toNodeId: to });
        adjacency.get(from)!.add(to);
        adjacency.get(to)!.add(from);
    }
    const visited = new Set<string>();
    const blocks: Block[] = [];
    const loose: TidyNode[] = [];
    for (const node of topLevel) {
        if (visited.has(node.id)) continue;
        const component: TidyNode[] = [];
        const queue = [node.id];
        visited.add(node.id);
        while (queue.length) {
            const id = queue.pop()!;
            component.push(byId.get(id)!);
            for (const next of adjacency.get(id)!) {
                if (!visited.has(next)) {
                    visited.add(next);
                    queue.push(next);
                }
            }
        }
        if (component.length === 1 && !adjacency.get(node.id)!.size) {
            loose.push(component[0]);
            continue;
        }
        const ids = new Set(component.map((item) => item.id));
        blocks.push({
            nodes: component,
            edges: edges.filter((edge) => ids.has(edge.fromNodeId) && ids.has(edge.toNodeId)),
            minX: Math.min(...component.map((item) => item.position.x)),
            minY: Math.min(...component.map((item) => item.position.y)),
        });
    }
    blocks.sort((a, b) => a.minY - b.minY || a.minX - b.minX);
    loose.sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
    return { blocks, loose, childrenByGroup };
}

function applyChildrenDeltas(result: Map<string, { x: number; y: number }>, nodes: TidyNode[], childrenByGroup: Map<string, TidyNode[]>) {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    for (const [groupId, children] of childrenByGroup) {
        const placed = result.get(groupId);
        const group = byId.get(groupId);
        if (!placed || !group) continue;
        const dx = placed.x - group.position.x;
        const dy = placed.y - group.position.y;
        if (!dx && !dy) continue;
        for (const child of children) result.set(child.id, { x: child.position.x + dx, y: child.position.y + dy });
    }
}

function layoutBlock(block: Block, anchorX: number, anchorY: number): { placed: Map<string, { x: number; y: number }>; height: number } {
    // dagre 布局锚定在块内最小 x/y；先把入参坐标平移到目标锚点，复用其锚定口径。
    const dx = anchorX - block.minX;
    const dy = anchorY - block.minY;
    const shifted = block.nodes.map((node) => ({ id: node.id, width: node.width, height: node.height, x: node.position.x + dx, y: node.position.y + dy }));
    const placed = layoutAgentCreatedNodes(shifted, block.edges);
    let bottom = anchorY;
    for (const node of block.nodes) {
        const position = placed.get(node.id);
        if (position) bottom = Math.max(bottom, position.y + node.height);
    }
    return { placed, height: bottom - anchorY };
}

/** 整理整个画布：返回 id → 新 position（只含位置真正变化的节点由调用方比对）。 */
export function layoutCanvasTidy(nodes: TidyNode[], connections: TidyConnection[]): Map<string, { x: number; y: number }> {
    const result = new Map<string, { x: number; y: number }>();
    if (nodes.length < 2) return result;
    const { blocks, loose, childrenByGroup } = buildBlocks(nodes, connections);
    const topLevel = [...blocks.flatMap((block) => block.nodes), ...loose];
    if (!topLevel.length) return result;
    const anchorX = Math.min(...topLevel.map((node) => node.position.x));
    let cursorY = Math.min(...topLevel.map((node) => node.position.y));
    for (const block of blocks) {
        const { placed, height } = layoutBlock(block, anchorX, cursorY);
        placed.forEach((position, id) => result.set(id, position));
        cursorY += height + BLOCK_GAP;
    }
    if (loose.length) {
        const columns = Math.min(LOOSE_MAX_COLUMNS, Math.max(1, Math.ceil(Math.sqrt(loose.length))));
        let rowY = cursorY;
        for (let index = 0; index < loose.length; index += columns) {
            const row = loose.slice(index, index + columns);
            let rowX = anchorX;
            let rowHeight = 0;
            for (const node of row) {
                result.set(node.id, { x: rowX, y: rowY });
                rowX += node.width + LOOSE_GAP_X;
                rowHeight = Math.max(rowHeight, node.height);
            }
            rowY += rowHeight + LOOSE_GAP_Y;
        }
    }
    applyChildrenDeltas(result, nodes, childrenByGroup);
    return result;
}

/**
 * 整理单个工作流（节点右键菜单）：只动该节点所在连通块，锚定块内原最小 x/y；
 * 节点没有连线（自成一块）时返回空 Map，调用方据此明示无可整理。
 */
export function layoutWorkflowTidy(nodes: TidyNode[], connections: TidyConnection[], nodeId: string): Map<string, { x: number; y: number }> {
    const result = new Map<string, { x: number; y: number }>();
    const target = nodes.find((node) => node.id === nodeId);
    if (!target) return result;
    const { blocks, childrenByGroup } = buildBlocks(nodes, connections);
    const representativeId = target.metadata?.groupId && nodes.some((node) => node.id === target.metadata?.groupId) ? target.metadata.groupId : target.id;
    const block = blocks.find((item) => item.nodes.some((node) => node.id === representativeId));
    if (!block) return result;
    const { placed } = layoutBlock(block, block.minX, block.minY);
    placed.forEach((position, id) => result.set(id, position));
    applyChildrenDeltas(result, nodes, childrenByGroup);
    return result;
}
