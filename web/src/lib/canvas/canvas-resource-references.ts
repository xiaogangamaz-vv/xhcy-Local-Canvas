import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import i18n from "@/i18n";
import { compressAttachmentImageDataUrl } from "@/lib/canvas/attachment-image";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { imageToDataUrl } from "@/services/image-storage";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

export type CanvasResourceKind = "image" | "video" | "audio" | "text";

export type CanvasResourceReference = {
    id: string;
    nodeId: string;
    kind: CanvasResourceKind;
    label: string;
    title: string;
    previewUrl?: string;
    text?: string;
    active: boolean;
};

export function buildNodeMentionReferences(node: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return labelResourceNodes(getMentionResourceNodes(node.id, nodes, connections), true);
}

/**
 * 全节点 mention 引用的单遍索引版（与逐节点 buildNodeMentionReferences 语义一致）：
 * 先建 nodeById / 组子节点 / 入边 / 直连配置 四张索引再逐节点组装，O(N+C)，
 * 替代每节点 filter connections + nodes.find 的 O(N·(C+N))。
 * previous 传入上一次结果时，内容（逐字段）不变的节点复用旧数组引用，
 * 编辑帧里未受影响节点不因 mentionReferences 新引用打穿 CanvasNode memo。
 */
export function buildAllNodeMentionReferences(nodes: CanvasNodeData[], connections: CanvasConnection[], previous?: Map<string, CanvasResourceReference[]>) {
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const groupChildren = new Map<string, CanvasNodeData[]>();
    for (const node of nodes) {
        const groupId = node.metadata?.groupId;
        if (groupId && isResourceNode(node)) {
            const children = groupChildren.get(groupId);
            if (children) children.push(node);
            else groupChildren.set(groupId, [node]);
        }
    }
    const isReference = (node: CanvasNodeData) => isResourceNode(node) || (node.type === CanvasNodeType.Group && (groupChildren.get(node.id)?.length ?? 0) > 0);
    // 入边索引：toNodeId -> 可作参考的上游节点（连线顺序，与 getContextInputNodes 一致）。
    const inputsByNodeId = new Map<string, CanvasNodeData[]>();
    // 直连配置索引：nodeId -> 第一条指向配置节点的连线的配置 id（与 getConnectedConfigInputNodes 的 find 一致）。
    const configTargetByNodeId = new Map<string, string>();
    for (const connection of connections) {
        const source = nodeById.get(connection.fromNodeId);
        if (source && isReference(source)) {
            const inputs = inputsByNodeId.get(connection.toNodeId);
            if (inputs) inputs.push(source);
            else inputsByNodeId.set(connection.toNodeId, [source]);
        }
        if (!configTargetByNodeId.has(connection.fromNodeId) && nodeById.get(connection.toNodeId)?.type === CanvasNodeType.Config) {
            configTargetByNodeId.set(connection.fromNodeId, connection.toNodeId);
        }
    }
    const expand = (inputNodes: CanvasNodeData[]) => {
        const seen = new Set<string>();
        const resources: CanvasNodeData[] = [];
        for (const node of inputNodes) {
            const expanded = node.type === CanvasNodeType.Group ? groupChildren.get(node.id) || [] : [node];
            for (const resource of expanded) {
                if (!seen.has(resource.id)) {
                    seen.add(resource.id);
                    resources.push(resource);
                }
            }
        }
        return resources;
    };
    const result = new Map<string, CanvasResourceReference[]>();
    for (const node of nodes) {
        const configTargetId = configTargetByNodeId.get(node.id);
        const configInputs = configTargetId ? expand((inputsByNodeId.get(configTargetId) || []).filter((input) => input.id !== node.id)) : [];
        const ownInputs = configInputs.length ? [] : expand(inputsByNodeId.get(node.id) || []);
        const resourceNodes = configInputs.length ? configInputs : ownInputs.length ? ownInputs : isResourceNode(node) ? [node] : [];
        const references = labelResourceNodes(resourceNodes, true);
        const prev = previous?.get(node.id);
        result.set(node.id, prev && sameReferences(prev, references) ? prev : references);
    }
    return result;
}

function sameReferences(a: CanvasResourceReference[], b: CanvasResourceReference[]) {
    return (
        a.length === b.length &&
        a.every((item, index) => {
            const other = b[index];
            return item.id === other.id && item.nodeId === other.nodeId && item.kind === other.kind && item.label === other.label && item.title === other.title && item.previewUrl === other.previewUrl && item.text === other.text && item.active === other.active;
        })
    );
}

/**
 * 全节点上游连接节点的单遍索引版：toNodeId -> 上游节点数组（连线顺序）。
 * 只依赖正式 nodes（不含拖动预览位置）；previous 内容不变（同节点引用序列）时复用旧数组。
 */
export function buildConnectedNodesByNodeId(nodes: CanvasNodeData[], connections: CanvasConnection[], previous?: Map<string, CanvasNodeData[]>) {
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const result = new Map<string, CanvasNodeData[]>();
    for (const connection of connections) {
        const source = nodeById.get(connection.fromNodeId);
        if (!source) continue;
        const connected = result.get(connection.toNodeId);
        if (connected) connected.push(source);
        else result.set(connection.toNodeId, [source]);
    }
    if (previous) {
        for (const [nodeId, connected] of result) {
            const prev = previous.get(nodeId);
            if (prev && prev.length === connected.length && prev.every((node, index) => node === connected[index])) result.set(nodeId, prev);
        }
    }
    return result;
}

export function buildCanvasResourceReferences(nodes: CanvasNodeData[]) {
    return labelResourceNodes(nodes, true);
}

export async function resolveCanvasReferenceImages(references: CanvasResourceReference[], nodes: CanvasNodeData[]) {
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    return Promise.all(references.filter((reference) => reference.kind === "image").map(async (reference) => {
        const node = nodesById.get(reference.nodeId);
        if (!node) throw new Error(i18n.t("agent.composer.mentions.resourceMissing", { title: reference.title }));
        const dataUrl = await imageToDataUrl({ storageKey: node.metadata?.storageKey, url: reference.previewUrl });
        if (!dataUrl.startsWith("data:image/")) throw new Error(i18n.t("agent.composer.mentions.imageReadFailed", { title: reference.title }));
        // 只压缩发给模型的副本，节点原图与预览 url 不动：巨图原样直发会让上游长时间无响应（口径见 attachment-image）。
        const modelCopy = await compressAttachmentImageDataUrl(dataUrl);
        return {
            id: `canvas:${node.id}`,
            name: reference.title,
            type: modelCopy.type,
            size: modelCopy.size,
            width: modelCopy.width,
            height: modelCopy.height,
            url: reference.previewUrl || dataUrl,
            dataUrl: modelCopy.dataUrl,
        };
    }));
}

export function getMentionResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const configInputs = expandGroupResourceNodes(getConnectedConfigInputNodes(nodeId, nodes, connections), nodes);
    if (configInputs.length) return configInputs;
    const ownInputs = expandGroupResourceNodes(getContextInputNodes(nodeId, nodes, connections), nodes);
    if (ownInputs.length) return ownInputs;
    const node = nodes.find((item) => item.id === nodeId);
    return node && isResourceNode(node) ? [node] : [];
}

export function getGenerationResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const configInputs = getConnectedConfigInputNodes(nodeId, nodes, connections);
    if (configInputs.length) return configInputs;
    const ownInputs = getContextInputNodes(nodeId, nodes, connections);
    if (ownInputs.length) return ownInputs;
    return [];
}

// 配置节点实际消费的资源输入（参考图/文本等），供参考内容展示等场景按生成口径解析，
// 避免把配置节点本身当成一条「参考」展示。
export function getConfigResourceInputNodes(configNodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return getContextInputNodes(configNodeId, nodes, connections);
}

// 参考图角色标注的归属配置节点：面板节点本身是配置节点时归它；否则归它直连的配置节点
// （结果节点面板里展开的是该配置节点的输入，标注写回该配置）；两者都没有时无归属——
// 直连生成不提供标注，角色只属于配置节点编排（与导演选择器同口径）。
export function resolveReferenceRoleOwner(node: CanvasNodeData, connectedNodes: CanvasNodeData[]): CanvasNodeData | undefined {
    if (node.type === CanvasNodeType.Config) return node;
    return connectedNodes.find((item) => item.type === CanvasNodeType.Config);
}

function getContextInputNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return connections
        .filter((connection) => connection.toNodeId === nodeId)
        .map((connection) => nodes.find((node) => node.id === connection.fromNodeId))
        .filter((node): node is CanvasNodeData => Boolean(node && isCanvasReferenceNode(node, nodes)));
}

function getConnectedConfigInputNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const configConnection = connections.find((connection) => connection.fromNodeId === nodeId && nodes.find((node) => node.id === connection.toNodeId)?.type === CanvasNodeType.Config);
    if (!configConnection) return [];
    return getContextInputNodes(configConnection.toNodeId, nodes, connections).filter((node) => node.id !== nodeId);
}

function hasGroupResources(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    return node.type === CanvasNodeType.Group && getGroupResourceNodes(node.id, nodes).length > 0;
}

export function isCanvasReferenceNode(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    return isResourceNode(node) || hasGroupResources(node, nodes);
}

function expandGroupResourceNodes(inputNodes: CanvasNodeData[], nodes: CanvasNodeData[]) {
    const resources = inputNodes.flatMap((node) => (node.type === CanvasNodeType.Group ? getGroupResourceNodes(node.id, nodes) : [node]));
    return [...new Map(resources.map((node) => [node.id, node])).values()];
}

export function getGroupResourceNodes(groupId: string, nodes: CanvasNodeData[]) {
    return nodes.filter((node) => node.metadata?.groupId === groupId && isResourceNode(node));
}

function labelResourceNodes(nodes: CanvasNodeData[], active: boolean) {
    const counts: Record<CanvasResourceKind, number> = { image: 0, video: 0, audio: 0, text: 0 };
    return nodes.flatMap((node): CanvasResourceReference[] => {
        const kind = resourceKind(node);
        if (!kind) return [];
        const resource = getNodeDefinition(node.type)?.resource?.(node);
        const index = counts[kind]++;
        const label = labelForKind(kind, index);
        return [
            {
                id: node.id,
                nodeId: node.id,
                kind,
                label,
                title: node.title || label,
                previewUrl: node.metadata?.content || resource?.url,
                text: resourceText(node),
                active,
            },
        ];
    });
}

function labelForKind(kind: CanvasResourceKind, index: number) {
    if (kind === "image") return imageReferenceLabel(index);
    if (kind === "video") return i18n.t("canvas.configNode.videoReferences") + ` ${index + 1}`;
    if (kind === "audio") return i18n.t("canvas.configNode.audioReferences") + ` ${index + 1}`;
    return i18n.t("canvas.composer.resources.text", { index: index + 1 });
}

function isResourceNode(node: CanvasNodeData) {
    return Boolean(resourceKind(node));
}

function resourceText(node: CanvasNodeData): string | undefined {
    if (node.type === CanvasNodeType.Text) return node.metadata?.content || node.metadata?.prompt;
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    return resource?.kind === "text" ? resource.text : undefined;
}

function resourceKind(node: CanvasNodeData): CanvasResourceKind | null {
    if (node.type === CanvasNodeType.Image && node.metadata?.content) return "image";
    if (node.type === CanvasNodeType.Video && node.metadata?.content) return "video";
    if (node.type === CanvasNodeType.Audio && node.metadata?.content) return "audio";
    if (node.type === CanvasNodeType.Text && (node.metadata?.content || node.metadata?.prompt)) return "text";
    // Plugin nodes declare their input eligibility through definition.resource.
    return getNodeDefinition(node.type)?.resource?.(node)?.kind || null;
}
