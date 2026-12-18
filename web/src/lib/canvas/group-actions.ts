import { getGroupWrapRect, validateConnection, type ConnectionRejectReason } from "@/lib/canvas/canvas-node-geometry";
import { CanvasNodeType, type CanvasConnection, type CanvasGenerationMode, type CanvasNodeData } from "@/types/canvas";

/**
 * 分组与选区动作的纯逻辑（#17）：分组颜色、分组框随成员、分组逐层运行的调度计划、
 * 整选区连线的准入计划。UI（工具栏/选区框/加号）只负责触发与显形，规则都在这里，
 * 便于假数据单测；真生成仍走既有 handleGenerateNode，本模块不碰任何模型调用。
 */

/** 分组颜色调色板：固定色值存 metadata.groupColor，读出时经 sanitizeGroupColor 消毒（只认调色板内的值）。 */
export const GROUP_COLORS = ["#0891b2", "#7c3aed", "#db2777", "#ea580c", "#16a34a", "#2563eb"] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

export function sanitizeGroupColor(value: unknown): GroupColor | undefined {
    return typeof value === "string" && (GROUP_COLORS as readonly string[]).includes(value) ? (value as GroupColor) : undefined;
}

/**
 * 分组框随成员：每个有成员的分组框重算为成员包围盒 + 与打组时同一套 padding
 * （getGroupWrapRect）。成员拖动/缩放/删除后调用，框跟着长缩；空分组保持原尺寸
 * （没有成员可跟随，不塌成零）。无变化时原样返回入参数组引用，调用方据此跳过写状态。
 */
export function fitGroupFrames(nodes: CanvasNodeData[]): CanvasNodeData[] {
    const membersByGroup = new Map<string, CanvasNodeData[]>();
    for (const node of nodes) {
        const groupId = node.type !== CanvasNodeType.Group ? node.metadata?.groupId : undefined;
        if (!groupId) continue;
        const list = membersByGroup.get(groupId);
        if (list) list.push(node);
        else membersByGroup.set(groupId, [node]);
    }
    let changed = false;
    const next = nodes.map((node) => {
        if (node.type !== CanvasNodeType.Group) return node;
        const members = membersByGroup.get(node.id);
        if (!members?.length) return node;
        const rect = getGroupWrapRect(members);
        if (rect.x === node.position.x && rect.y === node.position.y && rect.width === node.width && rect.height === node.height) return node;
        changed = true;
        return { ...node, position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height };
    });
    return changed ? next : nodes;
}

export type GroupRunItem = { nodeId: string; title: string; mode: CanvasGenerationMode; prompt: string };
export type GroupRunSkip = { nodeId: string; title: string; reason: "no_prompt" | "not_runnable" };
export type GroupRunPlan = { layers: GroupRunItem[][]; skipped: GroupRunSkip[]; cyclic: string[] };

const RUNNABLE_MODES: readonly CanvasGenerationMode[] = ["text", "image", "video", "audio"];

/**
 * 节点是否可作为分组逐层运行的生成入口：配置节点（模式取 metadata.generationMode，
 * 缺省 image，与配置面板「开始生成」同口径）或带 generationMode 的生成节点；
 * 提示词取 composerContent ?? prompt。纯素材节点（图/视频/音频/文本结果）不是入口。
 */
function runnableItem(node: CanvasNodeData): GroupRunItem | GroupRunSkip {
    const isConfig = node.type === CanvasNodeType.Config;
    const mode = node.metadata?.generationMode;
    if (!isConfig && !(mode && RUNNABLE_MODES.includes(mode))) return { nodeId: node.id, title: node.title, reason: "not_runnable" };
    const prompt = (node.metadata?.composerContent ?? node.metadata?.prompt ?? "").trim();
    if (!prompt) return { nodeId: node.id, title: node.title, reason: "no_prompt" };
    return { nodeId: node.id, title: node.title, mode: mode && RUNNABLE_MODES.includes(mode) ? mode : "image", prompt };
}

/**
 * 分组逐层运行计划：成员里的生成入口按组内依赖分层（Kahn 拓扑）。
 * 依赖口径：入口 A 的产出被入口 B 消费即 A 在 B 的前层——连线可以经非入口节点
 * 中转（配置 A → 结果图 → 配置 B），故按「沿连线可达且中间不经过其它入口」建边。
 * 组外连线不参与分层（组外输入视为已就绪）。环上入口无法分层，列入 cyclic 显形，
 * 不静默丢弃也不强行运行。
 */
export function planGroupRun(groupId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]): GroupRunPlan {
    const members = nodes.filter((node) => node.type !== CanvasNodeType.Group && node.metadata?.groupId === groupId);
    const items: GroupRunItem[] = [];
    const skipped: GroupRunSkip[] = [];
    for (const member of members) {
        const result = runnableItem(member);
        if ("mode" in result) items.push(result);
        else if (result.reason === "no_prompt") skipped.push(result);
        // not_runnable 是纯素材成员，属正常构成，不进 skipped 噪声清单。
    }
    const itemIds = new Set(items.map((item) => item.nodeId));
    const outgoing = new Map<string, string[]>();
    for (const conn of connections) {
        const list = outgoing.get(conn.fromNodeId);
        if (list) list.push(conn.toNodeId);
        else outgoing.set(conn.fromNodeId, [conn.toNodeId]);
    }
    // dependsOn: itemId -> 它依赖的前置入口集合
    const dependsOn = new Map<string, Set<string>>(items.map((item) => [item.nodeId, new Set<string>()]));
    for (const item of items) {
        const visited = new Set<string>([item.nodeId]);
        const queue = [...(outgoing.get(item.nodeId) || [])];
        while (queue.length) {
            const current = queue.shift()!;
            if (visited.has(current)) continue;
            visited.add(current);
            if (itemIds.has(current)) {
                dependsOn.get(current)!.add(item.nodeId);
                continue; // 不穿过其它入口继续扩散，传递依赖由分层自然表达
            }
            queue.push(...(outgoing.get(current) || []));
        }
    }
    const layers: GroupRunItem[][] = [];
    const placed = new Set<string>();
    let remaining = items.filter((item) => !placed.has(item.nodeId));
    while (remaining.length) {
        const layer = remaining.filter((item) => [...dependsOn.get(item.nodeId)!].every((dep) => placed.has(dep)));
        if (!layer.length) break;
        layers.push(layer);
        layer.forEach((item) => placed.add(item.nodeId));
        remaining = items.filter((item) => !placed.has(item.nodeId));
    }
    return { layers, skipped, cyclic: remaining.map((item) => item.nodeId) };
}

export type GroupRunLayerResult = { layerIndex: number; succeeded: string[]; failed: Array<{ nodeId: string; message: string }> };
export type GroupRunOutcome = { layers: GroupRunLayerResult[]; stoppedAtLayer: number | null; stoppedByUser?: boolean };

/** 整组执行进度（收尾批泳道 A）：逐项结算即回调，UI 据此汇总进度/失败定位/停止整批。 */
export type GroupRunProgress = {
    total: number;
    settled: number;
    succeeded: number;
    failed: Array<{ nodeId: string; title: string; message: string }>;
    currentLayer: number;
    layerCount: number;
};

export type GroupRunOptions = {
    onProgress?: (progress: GroupRunProgress) => void;
    /** 用户停止整批：层间与层内派发前检查；已在途的单项自然跑完（不假装已取消上游）。 */
    shouldStop?: () => boolean;
};

/**
 * 逐层执行：层内并行、层间串行等待；任一层出现失败即停在该层之后——下游入口
 * 依赖上游产出，上游失败还继续跑等于拿坏输入白扣费。失败原文逐条带回显形。
 * runOne 由调用方注入（生产 = handleGenerateNode，测试 = 假端点）。
 * options.onProgress 逐项结算回调；shouldStop 为真时不再派发新项（层内未派发项
 * 记入该层 failed 并注明用户停止，不静默丢弃），outcome.stoppedByUser=true。
 */
export async function runGroupLayers(layers: GroupRunItem[][], runOne: (item: GroupRunItem) => Promise<void>, options: GroupRunOptions = {}): Promise<GroupRunOutcome> {
    const results: GroupRunLayerResult[] = [];
    const total = layers.reduce((sum, layer) => sum + layer.length, 0);
    const progress: GroupRunProgress = { total, settled: 0, succeeded: 0, failed: [], currentLayer: 0, layerCount: layers.length };
    const report = () => options.onProgress?.({ ...progress, failed: [...progress.failed] });
    for (let layerIndex = 0; layerIndex < layers.length; layerIndex++) {
        progress.currentLayer = layerIndex;
        if (options.shouldStop?.()) {
            // 未派发的剩余层全部点名记入失败清单（用户停止），进度 settled 补齐到 total。
            const remaining = layers.slice(layerIndex).flat();
            for (const item of remaining) progress.failed.push({ nodeId: item.nodeId, title: item.title, message: "用户停止整批，未派发" });
            progress.settled = total;
            report();
            return { layers: results, stoppedAtLayer: layerIndex, stoppedByUser: true };
        }
        const settled = await Promise.allSettled(
            layers[layerIndex].map(async (item) => {
                if (options.shouldStop?.()) throw new Error("用户停止整批，未派发");
                try {
                    await runOne(item);
                    progress.succeeded += 1;
                } catch (error) {
                    progress.failed.push({ nodeId: item.nodeId, title: item.title, message: error instanceof Error ? error.message : String(error) });
                    throw error;
                } finally {
                    progress.settled += 1;
                    report();
                }
            }),
        );
        const succeeded: string[] = [];
        const failed: GroupRunLayerResult["failed"] = [];
        settled.forEach((result, index) => {
            const item = layers[layerIndex][index];
            if (result.status === "fulfilled") succeeded.push(item.nodeId);
            else failed.push({ nodeId: item.nodeId, message: result.reason instanceof Error ? result.reason.message : String(result.reason) });
        });
        results.push({ layerIndex, succeeded, failed });
        if (failed.length) return { layers: results, stoppedAtLayer: layerIndex, stoppedByUser: Boolean(options.shouldStop?.()) };
    }
    return { layers: results, stoppedAtLayer: null };
}

export type SelectionConnectionPlan = {
    add: Array<{ fromNodeId: string; toNodeId: string }>;
    skipped: Array<{ nodeId: string; reason: ConnectionRejectReason; message: string }>;
};

/**
 * 整选区连线计划（拖加号连整个选区 / 框选后连线）：选区每个节点逐一过
 * validateConnection（与手动连线同一准入），合法的成边、非法的带原因显形，
 * 不整批静默失败。选区含分组时以其成员展开（分组本身不能作连线目标，
 * 作源则按成员逐条连，与参考图口径一致）；目标在选区内时跳过自连。
 * 计划内新边也参与后续重复/成环判定（把已计划边并入校验集）。
 */
export function planSelectionConnections(selectedIds: ReadonlySet<string>, targetNodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]): SelectionConnectionPlan {
    const sourceIds: string[] = [];
    for (const node of nodes) {
        if (node.type === CanvasNodeType.Group) {
            if (!selectedIds.has(node.id)) continue;
            for (const member of nodes) {
                if (member.type !== CanvasNodeType.Group && member.metadata?.groupId === node.id && !sourceIds.includes(member.id)) sourceIds.push(member.id);
            }
        } else if (selectedIds.has(node.id) && !sourceIds.includes(node.id)) {
            sourceIds.push(node.id);
        }
    }
    const add: SelectionConnectionPlan["add"] = [];
    const skipped: SelectionConnectionPlan["skipped"] = [];
    const planned: CanvasConnection[] = [...connections];
    for (const sourceId of sourceIds) {
        if (sourceId === targetNodeId) continue;
        const validation = validateConnection(sourceId, targetNodeId, nodes, planned);
        if (validation.ok) {
            add.push({ fromNodeId: validation.fromNodeId, toNodeId: validation.toNodeId });
            planned.push({ id: `planned-${sourceId}-${targetNodeId}`, fromNodeId: validation.fromNodeId, toNodeId: validation.toNodeId });
        } else {
            skipped.push({ nodeId: sourceId, reason: validation.reason, message: validation.message });
        }
    }
    return { add, skipped };
}
