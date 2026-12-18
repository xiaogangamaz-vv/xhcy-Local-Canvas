import { classifyConnectionTargets, getGroupWrapRect } from "@/lib/canvas/canvas-node-geometry";
import { extractNodeTaskId } from "@/lib/canvas/node-context-actions";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type ConnectionHandle } from "@/types/canvas";

/**
 * 画布壳交互的纯逻辑（ComfyReel 第二批泳道A）：新快捷键分类、选区复制（Ctrl+D / Alt 拖动）、
 * 多组合并、删线 mention 改写、删节点内容判定、节点搜索、端口可连候选、标题徽标与运行状态口径。
 * UI 与接线在 project.tsx / canvas-context-menu.tsx / canvas-node.tsx；本模块不碰 DOM 与模型调用，
 * 规则可假数据单测。已有快捷键（撤销/全选/复制粘贴/打组解散/删除/Esc）仍走页面原分支，不在此重复分类。
 */

export type ShellShortcutAction = "createNode" | "duplicateSelection" | "mergeGroups" | "connectMode" | "searchNodes" | "toolSelect" | "toolPan" | "fitCanvas" | "fitSelection" | "tidyCanvas";

export type ShellShortcutInput = {
    key: string;
    /** 物理键位（KeyboardEvent.code）；Shift+Option+F 在 mac 上 key 是 ƒ，靠 code 判定。 */
    code?: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
};

/**
 * 第二批新增快捷键的分类（ComfyReel 口径）。只认新增键位，与页面既有分支互斥：
 * Ctrl/Cmd+G（打组）不带 Alt、Ctrl/Cmd+V（粘贴）带修饰键，都不会被这里截走。
 * 输入框守卫由调用方在分类前完成（沿用页面既有守卫），本函数只看键位组合。
 * Tab 只认无修饰的正向 Tab；Shift+Tab 留给原生反向焦点遍历。
 */
export function classifyShellShortcut(input: ShellShortcutInput): ShellShortcutAction | null {
    const key = input.key.toLowerCase();
    const mod = Boolean(input.ctrlKey || input.metaKey);
    if (mod && input.altKey && !input.shiftKey && key === "g") return "mergeGroups";
    // 一键整理画布 Shift+Alt/Option+F（LibTV 对照补齐）：与 Ctrl/Cmd+F 搜索不冲突；
    // mac Option+F 的 key 是 ƒ，故认 code=KeyF，key=f 作无 code 时的兜底。
    if (!mod && input.altKey && input.shiftKey && (input.code === "KeyF" || key === "f")) return "tidyCanvas";
    if (mod && !input.altKey && !input.shiftKey) {
        if (key === "d") return "duplicateSelection";
        if (key === "l") return "connectMode";
        if (key === "f") return "searchNodes";
        if (key === "0") return "fitCanvas";
        return null;
    }
    if (mod || input.altKey) return null;
    if (input.key === "Tab" && !input.shiftKey) return "createNode";
    if (input.shiftKey) return null;
    if (key === "v") return "toolSelect";
    if (key === "h") return "toolPan";
    if (input.key === ".") return "fitSelection";
    return null;
}

/** 选区展开：选中分组时成员一并纳入（与拖拽移动集、打组口径一致）。 */
export function expandSelectionWithGroupMembers(selectedIds: ReadonlySet<string>, nodes: CanvasNodeData[]): Set<string> {
    const expanded = new Set(selectedIds);
    for (const node of nodes) {
        if (node.type !== CanvasNodeType.Group && node.metadata?.groupId && selectedIds.has(node.metadata.groupId)) expanded.add(node.id);
    }
    return expanded;
}

export type DuplicateSelectionResult = {
    /** 新复制出的节点（原序，位置已叠加 offset）。 */
    nodes: CanvasNodeData[];
    /** 新复制出的连线：选区内部连线两端重映射，外部指向选区的入边保留外部端点；选区指向外部的出边不复制（与粘贴口径一致）。 */
    connections: CanvasConnection[];
    selectedIds: string[];
};

/**
 * 复制选区节点和连线（Ctrl/Cmd+D 与 Alt 拖动复制共用）。
 * 分组被选中时整组复制：新分组 id 生成、成员 groupId 重映射；只选成员不选组时副本仍归原组。
 * 标题沿用粘贴口径（已带 " Copy" 不再叠加）；metadata 浅拷贝，内容引用与原节点共享（与既有复制一致）。
 */
export function duplicateSelection(
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
    selectedIds: ReadonlySet<string>,
    makeNodeId: (node: CanvasNodeData) => string,
    makeConnectionId: () => string,
    offset: { x: number; y: number } = { x: 36, y: 36 },
): DuplicateSelectionResult | null {
    const expanded = expandSelectionWithGroupMembers(selectedIds, nodes);
    const sources = nodes.filter((node) => expanded.has(node.id));
    if (!sources.length) return null;
    const idMap = new Map(sources.map((node) => [node.id, makeNodeId(node)]));
    const copies = sources.map((node) => {
        const groupId = node.metadata?.groupId;
        return {
            ...node,
            id: idMap.get(node.id)!,
            title: node.title.endsWith(" Copy") ? node.title : `${node.title} Copy`,
            position: { x: node.position.x + offset.x, y: node.position.y + offset.y },
            metadata: node.metadata ? { ...node.metadata, ...(groupId ? { groupId: idMap.get(groupId) ?? groupId } : {}) } : undefined,
        } satisfies CanvasNodeData;
    });
    const copiedConnections = connections.flatMap((connection) => {
        const toNodeId = idMap.get(connection.toNodeId);
        if (!toNodeId) return [];
        return [{ ...connection, id: makeConnectionId(), fromNodeId: idMap.get(connection.fromNodeId) ?? connection.fromNodeId, toNodeId }];
    });
    return { nodes: copies, connections: copiedConnections, selectedIds: copies.map((node) => node.id) };
}

export type MergeGroupsResult = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    /** 合并后保留的组 id（选中组里在节点序中最靠前的一个）。 */
    groupId: string;
    /** 并入保留组的成员数（不含保留组原有成员）。 */
    mergedMemberCount: number;
    /** 被并掉的组数。 */
    mergedGroupCount: number;
};

/**
 * 多组合并（Ctrl/Cmd+Alt+G）：选中的多个组并成一个——成员按原节点序全部改归保留组，
 * 其余组节点移除；选中的散节点一并入组。被移除组作源的连线改指保留组并去重，
 * 作目标的连线（本不合法，历史数据可能有）随组移除。选中组少于 2 个返回 null。
 */
export function mergeGroups(nodes: CanvasNodeData[], connections: CanvasConnection[], selectedIds: ReadonlySet<string>): MergeGroupsResult | null {
    const selectedGroups = nodes.filter((node) => node.type === CanvasNodeType.Group && selectedIds.has(node.id));
    if (selectedGroups.length < 2) return null;
    const keeper = selectedGroups[0];
    const removedGroupIds = new Set(selectedGroups.slice(1).map((node) => node.id));
    let mergedMemberCount = 0;
    const nextNodes = nodes.flatMap((node) => {
        if (removedGroupIds.has(node.id)) return [];
        if (node.type === CanvasNodeType.Group) return [node];
        const groupId = node.metadata?.groupId;
        const joins = (groupId != null && removedGroupIds.has(groupId)) || (selectedIds.has(node.id) && groupId !== keeper.id);
        if (!joins) return [node];
        mergedMemberCount += 1;
        return [{ ...node, metadata: { ...node.metadata, groupId: keeper.id } }];
    });
    const members = nextNodes.filter((node) => node.type !== CanvasNodeType.Group && node.metadata?.groupId === keeper.id);
    const framed = members.length
        ? nextNodes.map((node) => {
              if (node.id !== keeper.id) return node;
              const rect = getGroupWrapRect(members);
              return { ...node, position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height };
          })
        : nextNodes;
    const seen = new Set<string>();
    const nextConnections = connections.flatMap((connection) => {
        if (removedGroupIds.has(connection.toNodeId)) return [];
        const fromNodeId = removedGroupIds.has(connection.fromNodeId) ? keeper.id : connection.fromNodeId;
        if (fromNodeId === connection.toNodeId) return [];
        const key = `${fromNodeId}->${connection.toNodeId}`;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ ...connection, fromNodeId }];
    });
    return { nodes: framed, connections: nextConnections, groupId: keeper.id, mergedMemberCount, mergedGroupCount: removedGroupIds.size };
}

/**
 * 删有内容节点二次确认的内容判定：含媒体（图/视频/音频内容、批次图）、文本内容
 * （正文、批次文本、提示词/组装提示词）或剧本镜像（storyboard）的节点算有内容；
 * 空节点、空分组直接删。分组本身不算内容——删组不删成员。
 */
export function nodeHasDeletableContent(node: CanvasNodeData): boolean {
    const metadata = node.metadata;
    if (!metadata) return false;
    if (metadata.storyboard) return true;
    if (metadata.content?.trim()) return true;
    if (metadata.images?.some((image) => image.content)) return true;
    if (metadata.texts?.some((text) => text.content?.trim())) return true;
    if (metadata.composerContent?.trim()) return true;
    if (metadata.prompt?.trim()) return true;
    return false;
}

export type NodeSearchMatch = { node: CanvasNodeData; /** 命中字段：标题优先，其次正文/提示词。 */ field: "title" | "content" };

/** 节点搜索（Ctrl/Cmd+F）：标题子串优先、正文/提示词子串其次，均不分大小写；空查询返回全部节点（原序）。 */
export function searchCanvasNodes(nodes: CanvasNodeData[], query: string, limit = 30): NodeSearchMatch[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return nodes.slice(0, limit).map((node) => ({ node, field: "title" as const }));
    const titleMatches: NodeSearchMatch[] = [];
    const contentMatches: NodeSearchMatch[] = [];
    for (const node of nodes) {
        if ((node.title || "").toLowerCase().includes(needle)) titleMatches.push({ node, field: "title" });
        else if (`${node.metadata?.content || ""}\n${node.metadata?.prompt || ""}\n${node.metadata?.composerContent || ""}`.toLowerCase().includes(needle)) contentMatches.push({ node, field: "content" });
    }
    return [...titleMatches, ...contentMatches].slice(0, limit);
}

/** 点端口弹菜单的可连候选：与拖线同一准入分类（classifyConnectionTargets），只留 connectable，原序。 */
export function portConnectCandidates(handle: ConnectionHandle, nodes: CanvasNodeData[], connections: CanvasConnection[]): CanvasNodeData[] {
    const states = classifyConnectionTargets(handle, nodes, connections);
    return nodes.filter((node) => states.get(node.id)?.state === "connectable");
}

/** 连线右键复制的任务 ID：优先下游（结果节点）任务，其次上游；都没有返回空串（菜单禁用并注明）。 */
export function connectionTaskId(connection: CanvasConnection, nodes: CanvasNodeData[]): string {
    const to = nodes.find((node) => node.id === connection.toNodeId);
    const from = nodes.find((node) => node.id === connection.fromNodeId);
    return (to && extractNodeTaskId(to)) || (from && extractNodeTaskId(from)) || "";
}

/** 标题行媒体尺寸：图片/视频的自然尺寸（批次图取主图/首图）；无自然尺寸不编造，返回 null。 */
export function nodeMediaSize(node: CanvasNodeData): { width: number; height: number } | null {
    if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video) return null;
    const primary = node.metadata?.images?.find((image) => image.id === node.metadata?.primaryImageId) || node.metadata?.images?.[0];
    const width = Math.round(primary?.naturalWidth || node.metadata?.naturalWidth || 0);
    const height = Math.round(primary?.naturalHeight || node.metadata?.naturalHeight || 0);
    return width > 0 && height > 0 ? { width, height } : null;
}

/** 分镜镜头号徽标：metadata.shotNo（配音留痕等写入）存在才显示。 */
export function nodeShotNo(node: CanvasNodeData): number | null {
    const shotNo = node.metadata?.shotNo;
    return typeof shotNo === "number" && Number.isFinite(shotNo) ? shotNo : null;
}

export type NodeRunStatus = { kind: "uploading" } | { kind: "queued"; /** 排在前面的等待任务数；位置未知时 null（只显示排队中，不编造位次）。 */ ahead: number | null } | { kind: "running" };

/**
 * 节点内运行状态条口径：只用真实状态——上传占位（uploading）、任务记录 queued/running
 * 与调度器队列位置。没有数据来源的阶段（准备中/保存中/第 x/y 步）不出现。
 * 节点不在 loading 时一律 null；loading 但无任务记录时按生成中显示（本地生成路径无任务记录）。
 */
export function nodeRunStatus(node: CanvasNodeData, taskStatus: string | undefined, queuePosition: number): NodeRunStatus | null {
    if (node.metadata?.status !== "loading") return null;
    if (node.metadata.uploading) return { kind: "uploading" };
    if (taskStatus === "queued") return { kind: "queued", ahead: queuePosition > 0 ? queuePosition - 1 : null };
    return { kind: "running" };
}

// ---------------------------------------------------------------------------
// @ 删线自动改写 mention
//
// 提示词里有两种 mention 存储形态（查现有实现）：
// 1. 配置组装器：`@[node:<节点id>]` 芯片序列化进 composerContent/prompt，id 精确指向源节点；
// 2. 节点提示词面板：插入的是引用标签文本（如「图片1」「参考视频 1」「文本1」），
//    标签按当前连线推导的引用序编号（buildNodeMentionReferences），删线后剩余标签要重编号，
//    否则提示词里的「图片2」会指到删线后变成图片1的另一张图。
// 改写只动这两类形态：@[node:id] 按 id 精确移除；标签只替换删线前后引用表里
// 消失/改号的标签，且要求标签后不跟数字（「图片1」不误伤「图片10」），
// 普通文本里恰好写了同名标签的情形与芯片解析口径一致（面板本就把同名文本渲染成芯片）。
// ---------------------------------------------------------------------------

export type MentionReferenceLike = { nodeId: string; label: string };
export type MentionRewritePatch = { prompt?: string; composerContent?: string };

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 单段提示词文本的 mention 改写：移除指向 removedNodeIds 的 @[node:id] 芯片、
 * 移除 removedLabels 标签、把 renames 里的旧标签换成新标签。
 * 标签替换经占位符中转，避免「图片2→图片1」与待移除的「图片1」互相串扰；
 * 移除标签时连同其后一个空格一起去掉（芯片插入时带尾随空格），不留双空格。
 */
export function rewriteMentionsInText(text: string, change: { removedNodeIds?: ReadonlySet<string>; removedLabels?: readonly string[]; renames?: ReadonlyMap<string, string> }): string {
    let next = text;
    for (const nodeId of change.removedNodeIds || []) {
        next = next.replace(new RegExp(`@\\[node:${escapeRegExp(nodeId)}\\] ?`, "g"), "");
    }
    const removedLabels = [...new Set(change.removedLabels || [])].filter(Boolean).sort((a, b) => b.length - a.length);
    const renames = [...(change.renames || new Map<string, string>())].filter(([from, to]) => from && to && from !== to).sort((a, b) => b[0].length - a[0].length);
    if (!removedLabels.length && !renames.length) return next;
    // 先把所有待处理标签换成占位符，再一次性落位：移除的删掉（含尾随空格）、改号的换新标签。
    const placeholders = new Map<string, string>();
    const stash = (label: string, replacement: string) => {
        const token = `\u0000${placeholders.size}\u0000`;
        placeholders.set(token, replacement);
        next = next.replace(new RegExp(`${escapeRegExp(label)}(?![0-9]) ?`, "g"), (match) => (replacement ? token + (match.endsWith(" ") ? " " : "") : token));
        return token;
    };
    for (const label of removedLabels) stash(label, "");
    for (const [from, to] of renames) stash(from, to);
    for (const [token, replacement] of placeholders) next = next.split(token).join(replacement);
    return next;
}

/**
 * 删线（或重连换端、删节点带走连线）后的 mention 改写计划：
 * 对每个节点比较删线前后的引用表（buildReferences 注入，生产 = buildNodeMentionReferences），
 * 消失的引用标签移除、改号的标签重编号；同时移除下游提示词里指向被删上游的 @[node:id] 芯片。
 * 只返回真正变化的节点补丁；引用表无变化且无芯片命中的节点不进计划。
 */
export function planMentionRewriteAfterConnectionRemoval(
    nodes: CanvasNodeData[],
    connectionsBefore: CanvasConnection[],
    connectionsAfter: CanvasConnection[],
    removedEdges: ReadonlyArray<{ fromNodeId: string; toNodeId: string }>,
    buildReferences: (node: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[]) => MentionReferenceLike[],
): Map<string, MentionRewritePatch> {
    const patches = new Map<string, MentionRewritePatch>();
    if (!removedEdges.length) return patches;
    const removedFromByTarget = new Map<string, Set<string>>();
    for (const edge of removedEdges) {
        const set = removedFromByTarget.get(edge.toNodeId) || new Set<string>();
        set.add(edge.fromNodeId);
        removedFromByTarget.set(edge.toNodeId, set);
    }
    for (const node of nodes) {
        const prompt = node.metadata?.prompt;
        const composerContent = node.metadata?.composerContent;
        if (!prompt && !composerContent) continue;
        const before = buildReferences(node, nodes, connectionsBefore);
        const after = buildReferences(node, nodes, connectionsAfter);
        const afterByNodeId = new Map(after.map((reference) => [reference.nodeId, reference.label]));
        const removedLabels: string[] = [];
        const renames = new Map<string, string>();
        for (const reference of before) {
            const nextLabel = afterByNodeId.get(reference.nodeId);
            if (nextLabel === undefined) removedLabels.push(reference.label);
            else if (nextLabel !== reference.label) renames.set(reference.label, nextLabel);
        }
        // @[node:id] 芯片：只清「这条被删连线的上游」在下游（或引用表含该上游的节点）提示词里的芯片；
        // 与本次删线无关的存量芯片不动。
        const chipNodeIds = new Set<string>();
        for (const edge of removedEdges) {
            if (edge.toNodeId === node.id || before.some((reference) => reference.nodeId === edge.fromNodeId)) chipNodeIds.add(edge.fromNodeId);
        }
        if (!removedLabels.length && !renames.size && !chipNodeIds.size) continue;
        const change = { removedNodeIds: chipNodeIds, removedLabels, renames };
        const patch: MentionRewritePatch = {};
        if (prompt) {
            const nextPrompt = rewriteMentionsInText(prompt, change);
            if (nextPrompt !== prompt) patch.prompt = nextPrompt;
        }
        if (composerContent) {
            const nextComposer = rewriteMentionsInText(composerContent, change);
            if (nextComposer !== composerContent) patch.composerContent = nextComposer;
        }
        if (patch.prompt !== undefined || patch.composerContent !== undefined) patches.set(node.id, patch);
    }
    return patches;
}
