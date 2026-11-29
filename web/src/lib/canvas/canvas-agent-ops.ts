import { nanoid } from "nanoid";

import i18n from "@/i18n";
import { getNodeSpec, isRegisteredNodeType } from "@/lib/canvas/node-registry";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata, type CanvasNodeTypeId, type ViewportTransform } from "@/types/canvas";

export type CanvasAgentOp =
    | { type: "add_node"; id?: string; nodeType?: CanvasNodeTypeId; title?: string; position?: { x: number; y: number }; x?: number; y?: number; width?: number; height?: number; metadata?: CanvasNodeMetadata }
    | { type: "update_node"; id: string; patch?: Partial<CanvasNodeData>; metadata?: CanvasNodeMetadata }
    | { type: "delete_node"; id?: string; ids?: string[]; nodeType?: CanvasNodeTypeId }
    | { type: "delete_connections"; id?: string; ids?: string[]; all?: boolean }
    | { type: "connect_nodes"; id?: string; fromNodeId: string; toNodeId: string }
    | { type: "set_viewport"; viewport: ViewportTransform }
    | { type: "select_nodes"; ids: string[] }
    | { type: "run_generation"; nodeId: string; mode?: "text" | "image" | "video" | "audio"; prompt?: string };

export type CanvasAgentSnapshot = {
    projectId: string;
    title: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    selectedNodeIds: string[];
    viewport: ViewportTransform;
    receipt?: CanvasAgentOpReceipt;
};

/** 写操作逐条回执：哪些 op 生效、哪些失败及原因、新建/受影响的节点与连线。 */
export type CanvasAgentOpReceipt = {
    applied: number;
    failed: Array<{ index: number; type: string; error: string }>;
    createdNodes: Array<{ id: string; type: string; title?: string; x: number; y: number; width: number; height: number }>;
    updatedNodeIds: string[];
    deletedNodeIds: string[];
    createdConnections: Array<{ id: string; fromNodeId: string; toNodeId: string }>;
    deletedConnectionIds: string[];
};

export function summarizeCanvasAgentOps(ops?: CanvasAgentOp[]) {
    const counts = (Array.isArray(ops) ? ops : []).reduce<Record<string, number>>((acc, op) => {
        if (!op?.type) return acc;
        acc[op.type] = (acc[op.type] || 0) + 1;
        return acc;
    }, {});
    return Object.entries(counts)
        .map(([type, count]) => `${opLabel(type)} ${count}`)
        .join("，");
}

export function applyCanvasAgentOps(snapshot: CanvasAgentSnapshot, ops?: CanvasAgentOp[]) {
    let nodes = snapshot.nodes;
    let connections = snapshot.connections;
    let selectedNodeIds = snapshot.selectedNodeIds;
    let viewport = snapshot.viewport;
    const receipt: CanvasAgentOpReceipt = { applied: 0, failed: [], createdNodes: [], updatedNodeIds: [], deletedNodeIds: [], createdConnections: [], deletedConnectionIds: [] };
    const fail = (index: number, type: string, error: string) => receipt.failed.push({ index, type, error });

    (Array.isArray(ops) ? ops : []).forEach((op, index) => {
        if (!op?.type) {
            fail(index, "unknown", "缺少操作类型");
            return;
        }
        if (op.type === "add_node") {
            const nodeType = op.nodeType && isRegisteredNodeType(op.nodeType) ? op.nodeType : CanvasNodeType.Text;
            const spec = getNodeSpec(nodeType);
            const node: CanvasNodeData = {
                id: op.id || `${nodeType}-${Date.now()}-${index}`,
                type: nodeType,
                title: op.title || spec.title,
                position: op.position || { x: op.x ?? index * 36, y: op.y ?? index * 36 },
                width: op.width || spec.width,
                height: op.height || spec.height,
                metadata: { ...spec.metadata, ...op.metadata },
            };
            nodes = [...nodes, node];
            selectedNodeIds = [node.id];
            receipt.applied += 1;
            receipt.createdNodes.push({ id: node.id, type: node.type, title: node.title, x: node.position.x, y: node.position.y, width: node.width, height: node.height });
        }
        if (op.type === "update_node") {
            if (!op.id) {
                fail(index, op.type, "缺少节点 id");
                return;
            }
            if (!nodes.some((node) => node.id === op.id)) {
                fail(index, op.type, `节点不存在：${op.id}`);
                return;
            }
            nodes = nodes.map((node) => (node.id === op.id ? { ...node, ...op.patch, metadata: { ...node.metadata, ...op.patch?.metadata, ...op.metadata } } : node));
            receipt.applied += 1;
            receipt.updatedNodeIds.push(op.id);
        }
        if (op.type === "delete_node") {
            const explicitIds = op.ids || (op.id ? [op.id] : []);
            const ids = new Set(explicitIds.length ? explicitIds : op.nodeType ? nodes.filter((node) => node.type === op.nodeType).map((node) => node.id) : []);
            explicitIds.forEach((id) => {
                if (!nodes.some((node) => node.id === id)) fail(index, op.type, `节点不存在：${id}`);
            });
            const removed = nodes.filter((node) => ids.has(node.id)).map((node) => node.id);
            nodes = nodes.filter((node) => !ids.has(node.id));
            connections = connections.filter((conn) => !ids.has(conn.fromNodeId) && !ids.has(conn.toNodeId));
            selectedNodeIds = selectedNodeIds.filter((id) => !ids.has(id));
            receipt.deletedNodeIds.push(...removed);
            if (removed.length) receipt.applied += 1;
            else if (!explicitIds.length) receipt.applied += 1;
        }
        if (op.type === "delete_connections") {
            const explicitIds = op.ids || (op.id ? [op.id] : []);
            if (op.all) {
                receipt.deletedConnectionIds.push(...connections.map((conn) => conn.id));
                connections = [];
                receipt.applied += 1;
            } else {
                explicitIds.forEach((id) => {
                    if (!connections.some((conn) => conn.id === id)) fail(index, op.type, `连线不存在：${id}`);
                });
                const ids = new Set(explicitIds);
                const removed = connections.filter((conn) => ids.has(conn.id)).map((conn) => conn.id);
                connections = connections.filter((conn) => !ids.has(conn.id));
                receipt.deletedConnectionIds.push(...removed);
                if (removed.length) receipt.applied += 1;
            }
        }
        if (op.type === "connect_nodes") {
            if (!op.fromNodeId || !op.toNodeId) {
                fail(index, op.type, "缺少连线端点");
                return;
            }
            const missing = [op.fromNodeId, op.toNodeId].filter((id) => !nodes.some((node) => node.id === id));
            if (missing.length) {
                fail(index, op.type, `节点不存在：${missing.join("、")}`);
                return;
            }
            if (connections.some((conn) => conn.fromNodeId === op.fromNodeId && conn.toNodeId === op.toNodeId)) {
                fail(index, op.type, "连线已存在，未重复创建");
                return;
            }
            const connection = { id: op.id || nanoid(), fromNodeId: op.fromNodeId, toNodeId: op.toNodeId };
            connections = [...connections, connection];
            receipt.applied += 1;
            receipt.createdConnections.push(connection);
        }
        if (op.type === "set_viewport") {
            if (!op.viewport) {
                fail(index, op.type, "缺少视口参数");
                return;
            }
            viewport = op.viewport;
            receipt.applied += 1;
        }
        if (op.type === "select_nodes") {
            const missing = (op.ids || []).filter((id) => !nodes.some((node) => node.id === id));
            if (missing.length) fail(index, op.type, `节点不存在：${missing.join("、")}`);
            selectedNodeIds = (op.ids || []).filter((id) => nodes.some((node) => node.id === id));
            receipt.applied += 1;
        }
    });

    return { ...snapshot, nodes, connections, selectedNodeIds, viewport, receipt };
}

function opLabel(type: string) {
    return i18n.t(`canvas.agentOps.${type}`, { defaultValue: type });
}
