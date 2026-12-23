import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type ConnectionHandle, type ViewportTransform } from "@/types/canvas";

export function nodeBounds(nodes: CanvasNodeData[]) {
    return nodes.reduce(
        (acc, node) => ({
            left: Math.min(acc.left, node.position.x),
            top: Math.min(acc.top, node.position.y),
            right: Math.max(acc.right, node.position.x + node.width),
            bottom: Math.max(acc.bottom, node.position.y + node.height),
        }),
        { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
    );
}

function containsCenter(group: CanvasNodeData, node: CanvasNodeData) {
    const centerX = node.position.x + node.width / 2;
    const centerY = node.position.y + node.height / 2;
    return centerX >= group.position.x && centerX <= group.position.x + group.width && centerY >= group.position.y && centerY <= group.position.y + group.height;
}

export function findGroupDropTarget(movedIds: Set<string>, nodes: CanvasNodeData[]) {
    if (nodes.some((node) => movedIds.has(node.id) && node.type === CanvasNodeType.Group)) return null;
    const movingNodes = nodes.filter((node) => movedIds.has(node.id) && node.type !== CanvasNodeType.Group);
    if (!movingNodes.length) return null;
    // Walk backwards instead of copying and reversing; this runs on every drag frame.
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
        const group = nodes[index];
        if (group.type !== CanvasNodeType.Group || movedIds.has(group.id)) continue;
        if (movingNodes.some((node) => containsCenter(group, node))) return group;
    }
    return null;
}

export function snapNodesIntoGroup(movedIds: Set<string>, nodes: CanvasNodeData[], group: CanvasNodeData) {
    const movingNodes = nodes.filter((node) => movedIds.has(node.id) && node.type !== CanvasNodeType.Group);
    if (!movingNodes.length) return nodes;
    const pad = 24;
    const bounds = nodeBounds(movingNodes);
    const left = group.position.x + pad;
    const top = group.position.y + pad;
    const right = group.position.x + group.width - pad;
    const bottom = group.position.y + group.height - pad;
    const dx = bounds.right - bounds.left > right - left ? left - bounds.left : bounds.left < left ? left - bounds.left : bounds.right > right ? right - bounds.right : 0;
    const dy = bounds.bottom - bounds.top > bottom - top ? top - bounds.top : bounds.top < top ? top - bounds.top : bounds.bottom > bottom ? bottom - bounds.bottom : 0;
    return nodes.map((node) => {
        if (!movedIds.has(node.id) || node.type === CanvasNodeType.Group) return node;
        return { ...node, position: { x: node.position.x + dx, y: node.position.y + dy }, metadata: { ...node.metadata, groupId: group.id } };
    });
}

export const GROUP_WRAP_PADDING = 24;
export const GROUP_WRAP_TOP_PADDING = 52;

function selectedGroupIds(selectedIds: Set<string>, nodes: CanvasNodeData[]) {
    return new Set(nodes.filter((node) => selectedIds.has(node.id) && node.type === CanvasNodeType.Group).map((node) => node.id));
}

export function collectGroupMemberNodes(selectedIds: Set<string>, nodes: CanvasNodeData[]) {
    const groups = selectedGroupIds(selectedIds, nodes);
    return nodes.filter((node) => node.type !== CanvasNodeType.Group && (selectedIds.has(node.id) || (node.metadata?.groupId != null && groups.has(node.metadata.groupId))));
}

export function getGroupWrapRect(members: CanvasNodeData[]) {
    const bounds = nodeBounds(members);
    return {
        x: bounds.left - GROUP_WRAP_PADDING,
        y: bounds.top - GROUP_WRAP_TOP_PADDING,
        width: bounds.right - bounds.left + GROUP_WRAP_PADDING * 2,
        height: bounds.bottom - bounds.top + GROUP_WRAP_TOP_PADDING + GROUP_WRAP_PADDING,
    };
}

export function canGroupSelectedNodes(selectedIds: Set<string>, nodes: CanvasNodeData[]) {
    const members = collectGroupMemberNodes(selectedIds, nodes);
    if (members.length < 2) return false;
    const groupId = members[0].metadata?.groupId;
    return !groupId || members.some((node) => node.metadata?.groupId !== groupId);
}

export function canUngroupSelectedNodes(selectedIds: Set<string>, nodes: CanvasNodeData[]) {
    return nodes.some((node) => selectedIds.has(node.id) && (node.type === CanvasNodeType.Group || Boolean(node.metadata?.groupId)));
}

function emptyGroupIds(nodes: CanvasNodeData[], keepId?: string) {
    const used = new Set(nodes.flatMap((node) => (node.type !== CanvasNodeType.Group && node.metadata?.groupId ? [node.metadata.groupId] : [])));
    return new Set(nodes.filter((node) => node.type === CanvasNodeType.Group && node.id !== keepId && !used.has(node.id)).map((node) => node.id));
}

function withoutRemoved(nodes: CanvasNodeData[], connections: CanvasConnection[], removedIds: Set<string>) {
    return {
        nodes: nodes.filter((node) => !removedIds.has(node.id)),
        connections: connections.filter((connection) => !removedIds.has(connection.fromNodeId) && !removedIds.has(connection.toNodeId)),
    };
}

export function applyGroupSelection(selectedIds: Set<string>, nodes: CanvasNodeData[], connections: CanvasConnection[], group: CanvasNodeData) {
    const members = collectGroupMemberNodes(selectedIds, nodes);
    if (members.length < 2) return null;
    const memberIds = new Set(members.map((node) => node.id));
    const flattenedGroupIds = selectedGroupIds(selectedIds, nodes);
    const updated = nodes.filter((node) => !flattenedGroupIds.has(node.id)).map((node) => (memberIds.has(node.id) ? { ...node, metadata: { ...node.metadata, groupId: group.id } } : node));
    const insertAt = updated.findIndex((node) => memberIds.has(node.id));
    const withGroup = insertAt < 0 ? [...updated, group] : [...updated.slice(0, insertAt), group, ...updated.slice(insertAt)];
    const next = withoutRemoved(withGroup, connections, new Set([...flattenedGroupIds, ...emptyGroupIds(withGroup, group.id)]));
    return { ...next, selectedIds: [group.id] };
}

export function applyUngroupSelection(selectedIds: Set<string>, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const flattenedGroupIds = selectedGroupIds(selectedIds, nodes);
    if (!flattenedGroupIds.size && !nodes.some((node) => selectedIds.has(node.id) && node.metadata?.groupId)) return null;
    const releasedIds = new Set<string>();
    const updated = nodes
        .filter((node) => !flattenedGroupIds.has(node.id))
        .map((node) => {
            const groupId = node.metadata?.groupId;
            if (!groupId) return node;
            if (!flattenedGroupIds.has(groupId) && !selectedIds.has(node.id)) return node;
            releasedIds.add(node.id);
            return { ...node, metadata: { ...node.metadata, groupId: undefined } };
        });
    const next = withoutRemoved(updated, connections, new Set([...flattenedGroupIds, ...emptyGroupIds(updated)]));
    return { ...next, selectedIds: next.nodes.filter((node) => selectedIds.has(node.id) || releasedIds.has(node.id)).map((node) => node.id) };
}

export function findContainingGroupId(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    // Called once per moved node when a drag ends, so avoid copying the node list each time.
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
        const group = nodes[index];
        if (group.type === CanvasNodeType.Group && group.id !== node.id && containsCenter(group, node)) return group.id;
    }
    return undefined;
}

export function getConnectionTargetAnchor(node: CanvasNodeData, current: ConnectionHandle) {
    return {
        x: current.handleType === "source" ? node.position.x : node.position.x + node.width,
        y: node.position.y + node.height / 2,
    };
}

export type ConnectionRejectReason = "node_not_found" | "self_loop" | "target_group" | "config_to_config" | "duplicate" | "kind_not_accepted" | "cycle";

/** 专属拒绝情形（界面 toast 按此选专属文案，不被 reason 的通用文案吞掉）：风格目标不消费/风格不接受输入/视频连入写作。 */
export type ConnectionRejectDetail = "style_target" | "style_input" | "video_writing" | "sequence_source" | "sequence_input";

export type ConnectionValidation = { ok: true; fromNodeId: string; toNodeId: string } | { ok: false; reason: ConnectionRejectReason; message: string; detail?: ConnectionRejectDetail };

export type ConnectionValidationOptions = {
    /** 重连校验时排除原连线本身，避免它被算作重复边或环路的一段。 */
    excludeConnectionId?: string;
    /** structural 只查结构规则（节点存在/自环/目标分组/配置互连），供「建节点顺带连线」等以创建为主的场景；缺省 full 再查重复边、kind 准入与成环。 */
    level?: "structural" | "full";
};

type ConnectionResourceKind = "image" | "video" | "audio" | "text";

// 源节点提供的资源 kind：按节点类型静态判定，不看当前内容——空图片节点填入内容后连线即生效，
// 不能按一时为空拦下。返回 null 表示不参与 kind 校验：分组（成员 kind 混合）、配置（编排与来源
// 标记）、插件类型按其定义声明的当前资源 kind 取值（取不到不拦）。
function connectionSourceKind(node: CanvasNodeData): ConnectionResourceKind | null {
    switch (node.type) {
        case CanvasNodeType.Image:
            return "image";
        case CanvasNodeType.Video:
            return "video";
        case CanvasNodeType.Audio:
            return "audio";
        case CanvasNodeType.Text:
            return "text";
        case CanvasNodeType.Character:
            return "image"; // builtin-nodes 的 builtinResource：角色节点以锁定图作为 image 资源提供
        case CanvasNodeType.Group:
        case CanvasNodeType.Config:
        case CanvasNodeType.Sequence:
        case CanvasNodeType.Style:
            // 风格节点不产出资源 kind：它以导演勾选/配色/调色在生成定稿时拼后缀（canvas-node-generation），
            // 目标限定走 validateConnection 的风格专属规则，不借 kind 通道。
            return null;
        default:
            return getNodeDefinition(node.type)?.resource?.(node)?.kind ?? null;
    }
}

// 目标节点实际会消费的输入 kind 集，依据生成派发与上下文组装的消费证据
// （use-generation-dispatch.ts、canvas-node-generation.ts、canvas-resource-references.ts）：
// - Image（生图模式）：派发只发 referenceImages 与文本提示词，视频/音频参考在上下文里收集后从不下发；
// - Video（生视频模式）：completeVideoNodeTask 同时收图片/视频/音频参考，文本进提示词，四类全消费；
// - Audio（生音频模式）：requestAudioGeneration 只收提示词，图片/视频/音频参考一概不下发；
// - Text（文本模式）：buildNodeResponseMessages 只把图片内联进消息，视频/音频不进消息；
// - Character（生图面板批）：「重新编辑」宽面板与图片节点同构派发，连线图片作参考图、文本进提示词，口径同 Image；
// - Config：生成模式由配置决定、四类都可能消费，全收（null）；插件类型消费口径未知，同样不拦（undefined）。
const TARGET_ACCEPTED_KINDS: Partial<Record<CanvasNodeType, ReadonlySet<ConnectionResourceKind> | null>> = {
    [CanvasNodeType.Config]: null,
    [CanvasNodeType.Image]: new Set<ConnectionResourceKind>(["image", "text"]),
    [CanvasNodeType.Video]: new Set<ConnectionResourceKind>(["image", "video", "audio", "text"]),
    [CanvasNodeType.Audio]: new Set<ConnectionResourceKind>(["text"]),
    [CanvasNodeType.Text]: new Set<ConnectionResourceKind>(["text", "image"]),
    [CanvasNodeType.Character]: new Set<ConnectionResourceKind>(["image", "text"]),
    // 风格节点只输出、不接受任何连线输入（validateConnection 另有明示拒绝，这里登记空集保持口径完整）。
    [CanvasNodeType.Style]: new Set<ConnectionResourceKind>(),
    // 智能剪辑节点接受素材连入（图片/视频/音频/文本按素材同步口径登记），但不作生成输入：
    // 它不产出资源 kind，sequence 作源在 validateConnection 明示拒绝。
    [CanvasNodeType.Sequence]: new Set<ConnectionResourceKind>(["image", "video", "audio", "text"]),
};

/** 风格节点可连的目标：任意生成节点（配置/图片/视频/音频/文本/角色生图面板）；分组/风格本身不消费风格。插件类型消费口径未知，不拦。 */
const STYLE_TARGET_TYPES: ReadonlySet<string> = new Set([CanvasNodeType.Config, CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio, CanvasNodeType.Text, CanvasNodeType.Character]);

const CONNECTION_KIND_LABEL: Record<ConnectionResourceKind, string> = { image: "图片", video: "视频", audio: "音频", text: "文本" };
const CONNECTION_TARGET_LABEL: Partial<Record<CanvasNodeType, string>> = {
    [CanvasNodeType.Image]: "图片节点",
    [CanvasNodeType.Video]: "视频节点",
    [CanvasNodeType.Audio]: "音频节点",
    [CanvasNodeType.Text]: "文本节点",
    [CanvasNodeType.Character]: "角色节点",
    [CanvasNodeType.Style]: "风格节点",
    [CanvasNodeType.Sequence]: "智能剪辑节点",
};

// 沿连线方向从 start 出发能否到达 target（成环判定与重连排除都走这里）。
function connectionReaches(startId: string, targetId: string, connections: CanvasConnection[], excludeConnectionId?: string) {
    const outgoing = new Map<string, string[]>();
    connections.forEach((conn) => {
        if (conn.id === excludeConnectionId) return;
        const list = outgoing.get(conn.fromNodeId);
        if (list) list.push(conn.toNodeId);
        else outgoing.set(conn.fromNodeId, [conn.toNodeId]);
    });
    const visited = new Set<string>([startId]);
    const queue = [startId];
    while (queue.length) {
        const current = queue.shift()!;
        for (const next of outgoing.get(current) || []) {
            if (next === targetId) return true;
            if (!visited.has(next)) {
                visited.add(next);
                queue.push(next);
            }
        }
    }
    return false;
}

/**
 * 连线准入的单一真源：手动建线、拖线落点过滤、端点重连与 Agent ops 的 connect_nodes 全部走这里，
 * 不许再在各入口另写一份校验（历史上 ops 侧自写三项校验、漏掉目标分组与配置互连两条禁令，已分叉）。
 * 入参是有向的 from→to；无向的拖拽端点先经 resolveConnectionPair 定向再进来。
 */
export function validateConnection(fromNodeId: string, toNodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], options: ConnectionValidationOptions = {}): ConnectionValidation {
    const from = nodes.find((node) => node.id === fromNodeId);
    const to = nodes.find((node) => node.id === toNodeId);
    if (!from || !to) {
        const missing = [!from ? fromNodeId : "", !to ? toNodeId : ""].filter(Boolean);
        return { ok: false, reason: "node_not_found", message: `节点不存在：${missing.join("、")}` };
    }
    if (from.id === to.id) return { ok: false, reason: "self_loop", message: "节点不能与自身相连" };
    if (to.type === CanvasNodeType.Group) return { ok: false, reason: "target_group", message: "分组节点不能作为连线目标" };
    if (from.type === CanvasNodeType.Config && to.type === CanvasNodeType.Config) return { ok: false, reason: "config_to_config", message: "配置节点之间不能直接相连" };
    if (to.type === CanvasNodeType.Style) return { ok: false, reason: "kind_not_accepted", detail: "style_input", message: "风格节点只输出风格，不接受连线输入；请把风格节点连到生成节点上" };
    if (from.type === CanvasNodeType.Sequence) {
        return { ok: false, reason: "kind_not_accepted", detail: "sequence_source", message: "智能剪辑节点不作生成输入：成片序列不能连到生成节点当参考；导出落点请在全屏编辑器里指定" };
    }
    if (to.type === CanvasNodeType.Sequence && (from.type === CanvasNodeType.Config || from.type === CanvasNodeType.Group || from.type === CanvasNodeType.Director3d)) {
        return { ok: false, reason: "kind_not_accepted", detail: "sequence_input", message: "智能剪辑节点只接受素材节点连入（图片/视频/音频/文本），配置/分组/3D 导演台不是素材" };
    }
    if (from.type === CanvasNodeType.Style && (Object.values(CanvasNodeType) as string[]).includes(to.type) && !STYLE_TARGET_TYPES.has(to.type)) {
        return { ok: false, reason: "kind_not_accepted", detail: "style_target", message: "风格只能连到生成节点（配置/图片/视频/音频/文本），目标节点不消费风格" };
    }
    if (options.level !== "structural") {
        if (connections.some((conn) => conn.id !== options.excludeConnectionId && conn.fromNodeId === from.id && conn.toNodeId === to.id)) {
            return { ok: false, reason: "duplicate", message: "连线已存在，未重复创建" };
        }
        const sourceKind = connectionSourceKind(from);
        const accepted = TARGET_ACCEPTED_KINDS[to.type as CanvasNodeType];
        if (sourceKind && accepted && !accepted.has(sourceKind)) {
            // 视频连入文本/剧本节点单独明示：写作模型附件能力未声明（消息只有文本/图片两种内容），
            // 不是连错了，而是当前发不出去；给可走的替代路径（拉片拆解/截帧连图），不冒充已支持。
            if (sourceKind === "video" && to.type === CanvasNodeType.Text) {
                return {
                    ok: false,
                    reason: "kind_not_accepted",
                    detail: "video_writing",
                    message: "视频暂不能连入文本/剧本节点供写作模型看：当前写作模型没有已声明的视频附件能力，连上也不会发送。想让模型看这段视频，请用分镜进度面板的「拉片拆解」，或截取关键帧后把图片连入（写作输入建议图≤9、视频≤1）",
                };
            }
            return { ok: false, reason: "kind_not_accepted", message: `${CONNECTION_TARGET_LABEL[to.type as CanvasNodeType] || "目标节点"}不消费${CONNECTION_KIND_LABEL[sourceKind]}输入，这条连线不会生效` };
        }
        // 新增 from→to 会成环当且仅当现有连线里 to 已经能到达 from；生成上下文按依赖顺序消费输入，环上必有一条边被静默忽略，不如明拦。
        if (connectionReaches(to.id, from.id, connections, options.excludeConnectionId)) {
            return { ok: false, reason: "cycle", message: "这条连线会形成环路，环形依赖无法被生成上下文消费" };
        }
    }
    return { ok: true, fromNodeId: from.id, toNodeId: to.id };
}

// 把一次无向拖拽（从某节点的 source/target 端口出发、落到另一个节点）定向成 from→to。
// 规则沿用历史口径：落点是配置节点时一律指向配置；从配置节点的 target 端口出发则反向指回配置；其余按拖拽先后。
export function resolveConnectionPair(firstNodeId: string, secondNodeId: string, nodes: CanvasNodeData[], firstHandleType: "source" | "target") {
    const first = nodes.find((node) => node.id === firstNodeId);
    const second = nodes.find((node) => node.id === secondNodeId);
    if (!first || !second) return null;
    if (second.type === CanvasNodeType.Config) return { fromNodeId: first.id, toNodeId: second.id };
    if (first.type === CanvasNodeType.Config && firstHandleType === "target") return { fromNodeId: second.id, toNodeId: first.id };
    // 风格只输出：拖线落到风格节点时一律定向为风格→对方（与配置节点落点规则同理），合法性再由 validateConnection 判。
    if (second.type === CanvasNodeType.Style && first.type !== CanvasNodeType.Style) return { fromNodeId: second.id, toNodeId: first.id };
    // 从智能剪辑节点的 target 端口拖出落到素材节点：定向为素材→智能剪辑（连入同步素材），合法性再由 validateConnection 判。
    if (first.type === CanvasNodeType.Sequence && firstHandleType === "target" && second.type !== CanvasNodeType.Sequence) return { fromNodeId: second.id, toNodeId: first.id };
    return { fromNodeId: first.id, toNodeId: second.id };
}

// 兼容包装：只做定向 + 结构级校验（不查重复/kind/成环），供 createConnectedNode 等以创建为主、
// 落点连线尚未进入连线集的场景；需要完整准入的入口请直接用 validateConnection。
export function normalizeConnection(firstNodeId: string, secondNodeId: string, nodes: CanvasNodeData[], firstHandleType: "source" | "target") {
    const pair = resolveConnectionPair(firstNodeId, secondNodeId, nodes, firstHandleType);
    if (!pair) return null;
    const validation = validateConnection(pair.fromNodeId, pair.toNodeId, nodes, [], { level: "structural" });
    return validation.ok ? { fromNodeId: validation.fromNodeId, toNodeId: validation.toNodeId } : null;
}

export type FocusFrame = {
    // Screen-space room taken above/below the node by open overlays (hover toolbar, prompt panel), gaps included.
    above?: number;
    below?: number;
    // Fixed chrome covering the bottom edge of the canvas (dock), excluded from the usable area.
    bottomInset?: number;
};

// Viewport that centers the node (plus any open overlay above/below) in the usable canvas area, zoomed so the
// whole thing fits (the node itself is kept within 60% of the viewport). When an overlay is open below the node,
// the remaining space is split 3:1 so the panel sits closer to the bottom dock (half the usual bottom gap).
export function focusViewportForNode(node: Pick<CanvasNodeData, "position" | "width" | "height">, size: { width: number; height: number }, frame: FocusFrame = {}): ViewportTransform {
    const above = frame.above ?? 0;
    const below = frame.below ?? 0;
    const usableBottom = Math.max(0, size.height - (frame.bottomInset ?? 0));
    const nodeCenterX = node.position.x + node.width / 2;
    const nodeCenterY = node.position.y + node.height / 2;
    const verticalRoom = usableBottom * 0.92 - above - below;
    const k = Math.min(Math.max(Math.min((size.width * 0.6) / node.width, (size.height * 0.6) / node.height, verticalRoom / node.height), 0.05), 1);
    const groupHeight = above + node.height * k + below;
    const slack = usableBottom - groupHeight;
    const groupTop = slack * (below > 0 && slack > 0 ? 0.75 : 0.5);
    return { x: size.width / 2 - nodeCenterX * k, y: groupTop + groupHeight / 2 - nodeCenterY * k - (below - above) / 2, k };
}

// Viewport that fits every node on screen (NB-5: reset-view is fit-to-screen, not
// back-to-origin). Empty canvas keeps the historical reset (origin centered, k=1).
// Scale is clamped to the canvas zoom range [0.05, 5] and never magnifies past 1,
// so a single small node is centered at natural size instead of blown up.
export function fitViewportToNodes(nodes: Array<Pick<CanvasNodeData, "position" | "width" | "height">>, size: { width: number; height: number }, padding = 48): ViewportTransform {
    if (!nodes.length || size.width <= 0 || size.height <= 0) return { x: size.width / 2, y: size.height / 2, k: 1 };
    const minX = Math.min(...nodes.map((node) => node.position.x));
    const minY = Math.min(...nodes.map((node) => node.position.y));
    const maxX = Math.max(...nodes.map((node) => node.position.x + node.width));
    const maxY = Math.max(...nodes.map((node) => node.position.y + node.height));
    const boundsWidth = Math.max(1, maxX - minX);
    const boundsHeight = Math.max(1, maxY - minY);
    const k = Math.min(Math.max(Math.min((size.width - padding * 2) / boundsWidth, (size.height - padding * 2) / boundsHeight), 0.05), 1);
    return { x: size.width / 2 - ((minX + maxX) / 2) * k, y: size.height / 2 - ((minY + maxY) / 2) * k, k };
}

export type ConnectionDragTargetState = "source" | "connectable" | "blocked";
export type ConnectionDragTarget = { state: ConnectionDragTargetState; reason?: ConnectionRejectReason; detail?: ConnectionRejectDetail };

/**
 * 拖线期全局分类（#13）：拖线一开始就把每个节点标成可连/被阻，而不是等悬停到某个节点才给反馈。
 * 判定与落点过滤共用同一份准入（resolveConnectionPair 定向 + validateConnection），不另写规则；
 * 重连拖拽传 excludeConnectionId，原连线两端不因自身被误标 duplicate/cycle。
 */
export function classifyConnectionTargets(handle: ConnectionHandle, nodes: CanvasNodeData[], connections: CanvasConnection[], excludeConnectionId?: string): Map<string, ConnectionDragTarget> {
    const result = new Map<string, ConnectionDragTarget>();
    for (const node of nodes) {
        if (node.id === handle.nodeId) {
            result.set(node.id, { state: "source" });
            continue;
        }
        const pair = resolveConnectionPair(handle.nodeId, node.id, nodes, handle.handleType);
        if (!pair) {
            result.set(node.id, { state: "blocked", reason: "node_not_found" });
            continue;
        }
        const validation = validateConnection(pair.fromNodeId, pair.toNodeId, nodes, connections, { excludeConnectionId });
        result.set(node.id, validation.ok ? { state: "connectable" } : { state: "blocked", reason: validation.reason, detail: validation.detail });
    }
    return result;
}

/**
 * 视图稳定性（#18）：画布容器原点（左上角）在屏幕上移动时——典型是左侧资产/元素抽屉开合把
 * 画布挤向右侧——按原点位移反向补偿 viewport，使每个世界点在屏幕上的位置不变。
 * 容器只是变宽/变高（窗口从右侧缩放、右侧面板覆盖）时原点不动，viewport 原样返回（同一引用）。
 */
export function viewportForContainerOriginChange(viewport: ViewportTransform, prevOrigin: { left: number; top: number }, nextOrigin: { left: number; top: number }): ViewportTransform {
    const dx = nextOrigin.left - prevOrigin.left;
    const dy = nextOrigin.top - prevOrigin.top;
    if (!dx && !dy) return viewport;
    return { ...viewport, x: viewport.x - dx, y: viewport.y - dy };
}

export const FOCUS_VISIBLE_MARGIN = 24;

/**
 * 统一焦点规则（#18）：所有「定位到节点」入口（侧栏、任务面板、参考图双击、选中自动居中）共用——
 * 1) 节点（含上下浮层）已完整可见（留边）→ 画布完全不动，返回当前 viewport 同一引用；
 * 2) 当前缩放下放得下 → 只做最小平移把节点带进留边区，不改缩放、不居中跳变；
 * 3) 放不下 → 才走 focusViewportForNode 的适配缩放。
 */
export function stableFocusViewportForNode(node: Pick<CanvasNodeData, "position" | "width" | "height">, size: { width: number; height: number }, current: ViewportTransform, frame: FocusFrame = {}): ViewportTransform {
    const above = frame.above ?? 0;
    const below = frame.below ?? 0;
    const usableBottom = Math.max(0, size.height - (frame.bottomInset ?? 0));
    const left = current.x + node.position.x * current.k;
    const top = current.y + node.position.y * current.k - above;
    const right = left + node.width * current.k;
    const bottom = current.y + (node.position.y + node.height) * current.k + below;
    if (left >= FOCUS_VISIBLE_MARGIN && top >= FOCUS_VISIBLE_MARGIN && right <= size.width - FOCUS_VISIBLE_MARGIN && bottom <= usableBottom - FOCUS_VISIBLE_MARGIN) return current;
    const fitsAtCurrentZoom = node.width * current.k <= size.width - FOCUS_VISIBLE_MARGIN * 2 && node.height * current.k + above + below <= usableBottom - FOCUS_VISIBLE_MARGIN * 2;
    if (!fitsAtCurrentZoom) return focusViewportForNode(node, size, frame);
    const dx = left < FOCUS_VISIBLE_MARGIN ? FOCUS_VISIBLE_MARGIN - left : right > size.width - FOCUS_VISIBLE_MARGIN ? size.width - FOCUS_VISIBLE_MARGIN - right : 0;
    const dy = top < FOCUS_VISIBLE_MARGIN ? FOCUS_VISIBLE_MARGIN - top : bottom > usableBottom - FOCUS_VISIBLE_MARGIN ? usableBottom - FOCUS_VISIBLE_MARGIN - bottom : 0;
    return { x: current.x + dx, y: current.y + dy, k: current.k };
}
