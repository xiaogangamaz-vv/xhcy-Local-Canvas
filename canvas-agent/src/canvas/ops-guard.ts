import { stableStringify } from "./operations.js";
import { computeCanvasVersion } from "./state-summary.js";
import type { CanvasConnection, CanvasNode, CanvasSnapshot } from "./types.js";

/**
 * AG-2 画布状态一致性守卫（纯函数层）：版本比对、锁定/避让判定、补偿 ops 构造、回读比对。
 * 执行与审计在 session.ts；这里不碰网络、不碰文件，可单测。
 */

export type GuardDecision = "allowed" | "denied" | "skipped" | "rolled_back" | "rollback_failed" | "guard_disabled";
export type GuardCode = "CANVAS_VERSION_STALE" | "NODE_LOCKED" | "READBACK_MISMATCH" | "ROLLBACK_FAILED";

/** 守卫结构化错误：message 给模型/用户看中文，code 与 details 供调用方分支与审计。 */
export class CanvasGuardError extends Error {
    readonly code: GuardCode;
    readonly details: Record<string, unknown>;
    constructor(code: GuardCode, message: string, details: Record<string, unknown> = {}) {
        super(message);
        this.name = "CanvasGuardError";
        this.code = code;
        this.details = details;
    }
}

export function isCanvasGuardError(error: unknown): error is CanvasGuardError {
    return error instanceof CanvasGuardError;
}

/**
 * 写改类 op 类型（编辑避让判定范围）：会改节点内容/位置的 op。
 * duplicate_nodes / group_nodes 不在内——它们不改节点内容（复制/改归属框），
 * 且成组后选区自动变成新组、复制后选区自动变成副本，若按「选区=编辑中」避让，
 * Agent 自己刚建的组永远解不了、副本永远再复制不了（VM 真调实锤）。
 * 锁定防线不在此列：tools.ts LOCKED_WRITE_OP_TYPES 与 web 分发仍硬拦锁定节点。
 */
export const GUARD_WRITE_OP_TYPES = new Set(["update_node", "delete_node", "run_generation", "align_nodes", "distribute_nodes", "script_action", "director_scene_action"]);
/** 内容类 op 类型：会改变画布内容哈希，写后回读时版本必须随之变化。 */
const CONTENT_OP_TYPES = new Set(["add_node", "update_node", "delete_node", "connect_nodes", "delete_connections", "create_script", "script_action", "director_scene_action", "duplicate_nodes", "group_nodes", "director_capture", "director_render_pass"]);
/** 不可回滚的 op 类型：生成一旦提交可能已扣费、主体/文档由面板层摘出直写，补偿 ops 覆盖不到。 */
export const NON_ROLLBACKABLE_OP_TYPES = new Set(["run_generation", "subjects_save", "docs_write", "docs_delete", "director_capture", "director_render_pass"]);

type OpRecord = Record<string, unknown>;

function recordOf(value: unknown): OpRecord {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as OpRecord) : {};
}

/** 取一条 op 触及的既有节点 id（add_node 的新建 id 不在其中）。 */
export function opTargetIds(op: unknown): string[] {
    const record = recordOf(op);
    const ids: string[] = [];
    const push = (value: unknown) => {
        if (typeof value === "string" && value) ids.push(value);
    };
    if (record.type === "update_node") push(record.id);
    else if (record.type === "script_action" || record.type === "director_scene_action") push(record.nodeId);
    else if (record.type === "delete_node") {
        push(record.id);
        if (Array.isArray(record.ids)) record.ids.forEach(push);
    } else if (record.type === "run_generation") push(record.nodeId);
    else if (record.type === "align_nodes" || record.type === "distribute_nodes" || record.type === "duplicate_nodes" || record.type === "group_nodes") {
        if (Array.isArray(record.ids)) record.ids.forEach(push);
    }
    return [...new Set(ids)];
}

/**
 * 找出写改类 op 里命中的「正在编辑」节点（快照可读范围内的定义）：
 * 选区内节点（用户正在操作的最可信可读信号）∪ metadata.status === "editing" 的节点。
 * 真正的编辑态（文本框获得焦点、拖拽中）快照里没有字段，需 web 侧上报，不在本批发明。
 */
export function findEditingTargets(ops: unknown, snapshot: CanvasSnapshot | null): Array<{ nodeId: string; title: string }> {
    if (!Array.isArray(ops) || !snapshot?.nodes?.length) return [];
    const byId = new Map(snapshot.nodes.map((node) => [node.id, node]));
    const editing = new Set<string>(snapshot.selectedNodeIds || []);
    snapshot.nodes.forEach((node) => {
        if (node.metadata?.status === "editing") editing.add(node.id);
    });
    const found: Array<{ nodeId: string; title: string }> = [];
    const seen = new Set<string>();
    for (const raw of ops) {
        const op = recordOf(raw);
        if (!GUARD_WRITE_OP_TYPES.has(String(op.type))) continue;
        for (const id of opTargetIds(op)) {
            if (!editing.has(id) || seen.has(id)) continue;
            seen.add(id);
            const node = byId.get(id);
            if (node) found.push({ nodeId: node.id, title: node.title || "未命名节点" });
        }
    }
    return found;
}

/**
 * 按编辑中节点过滤 ops：任一目标命中的整条 op 跳过（不做 op 内部分拆，免得半条删除/半组对齐），
 * 其余 op 原样保留；跳过逐项注明原因。
 */
export function filterEditingOps(ops: unknown[], editingIds: Set<string>): { ops: unknown[]; skipped: Array<{ nodeId: string; reason: "editing" }> } {
    const skipped: Array<{ nodeId: string; reason: "editing" }> = [];
    const kept: unknown[] = [];
    for (const raw of ops) {
        const targets = opTargetIds(raw).filter((id) => editingIds.has(id));
        if (targets.length) {
            targets.forEach((nodeId) => skipped.push({ nodeId, reason: "editing" }));
            continue;
        }
        kept.push(raw);
    }
    return { ops: kept, skipped };
}

/** 这条 op 是否可能改变画布内容（用于回读的版本变化期望；幂等重建、选区/视口类不算）。 */
function wouldChangeContent(before: CanvasSnapshot | null, op: unknown): boolean {
    const record = recordOf(op);
    const type = String(record.type);
    if (!CONTENT_OP_TYPES.has(type)) return false;
    const nodes = before?.nodes || [];
    if (type === "add_node" || type === "create_script") return !nodes.some((node) => node.id === record.id);
    if (type === "script_action" || type === "director_scene_action") return nodes.some((node) => node.id === record.nodeId);
    if (type === "update_node") return nodes.some((node) => node.id === record.id);
    if (type === "delete_node") {
        const ids = [...(Array.isArray(record.ids) ? (record.ids as unknown[]) : []), record.id].filter((id): id is string => typeof id === "string");
        return ids.some((id) => nodes.some((node) => node.id === id));
    }
    if (type === "duplicate_nodes" || type === "group_nodes") {
        const ids = Array.isArray(record.ids) ? (record.ids as unknown[]) : [];
        return ids.some((id) => typeof id === "string" && nodes.some((node) => node.id === id));
    }
    // director_capture / director_render_pass 可能明示不可用（applied 但无落节点），不作版本变化期望。
    if (type === "connect_nodes") return Boolean(record.fromNodeId && record.toNodeId);
    if (type === "delete_connections") {
        const ids = [...(Array.isArray(record.ids) ? (record.ids as unknown[]) : []), record.id].filter((id): id is string => typeof id === "string");
        return ids.some((id) => (before?.connections || []).some((conn) => conn.id === id));
    }
    return false;
}

export type OpsReceipt = {
    applied: number;
    failed: Array<{ index: number; type: string; error: string }>;
    createdNodes: Array<{ id: string }>;
    updatedNodeIds: string[];
    deletedNodeIds: string[];
    createdConnections: Array<{ id: string }>;
    deletedConnectionIds: string[];
};

/** 从画布工具结果里读回执：顶层或 receipt 子字段两种形态都认，缺字段按空处理（回执沉默时不判谎报）。 */
export function readReceipt(result: unknown): OpsReceipt {
    const empty: OpsReceipt = { applied: 0, failed: [], createdNodes: [], updatedNodeIds: [], deletedNodeIds: [], createdConnections: [], deletedConnectionIds: [] };
    if (!result || typeof result !== "object") return empty;
    const top = result as Record<string, unknown>;
    const receipt = (top.receipt && typeof top.receipt === "object" ? top.receipt : top) as Record<string, unknown>;
    const idList = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && Boolean(id)) : []);
    const nodeList = (value: unknown) => (Array.isArray(value) ? value.flatMap((node) => {
        if (typeof node === "string") return node ? [{ id: node }] : [];
        const id = node && typeof node === "object" ? (node as { id?: unknown }).id : undefined;
        return typeof id === "string" && id ? [{ id }] : [];
    }) : []);
    return {
        applied: typeof receipt.applied === "number" ? receipt.applied : 0,
        failed: Array.isArray(receipt.failed) ? (receipt.failed as OpsReceipt["failed"]) : [],
        createdNodes: nodeList(receipt.createdNodes),
        updatedNodeIds: idList(receipt.updatedNodeIds),
        deletedNodeIds: idList(receipt.deletedNodeIds),
        createdConnections: nodeList(receipt.createdConnections),
        deletedConnectionIds: idList(receipt.deletedConnectionIds),
    };
}

/** 版本哈希的投影字段（与 computeCanvasVersion 同口径）：只比内容，不比选区/视口。 */
function projectNode(node: CanvasNode) {
    return { id: node.id, type: node.type, title: node.title ?? "", position: node.position, width: node.width, height: node.height, metadata: node.metadata ?? {} };
}

/**
 * 写后回读校验：拿执行后的最新快照，比对回执声称的受影响节点与期望 diff。
 * 只核对回执实际声称的 id（回执沉默的字段不判）；版本未变仅当「本批本应改内容、回执称已应用」时才算不符。
 */
export function checkReadback(before: CanvasSnapshot | null, after: CanvasSnapshot | null, receipt: OpsReceipt, ops: unknown[]): { ok: boolean; mismatches: string[] } {
    const mismatches: string[] = [];
    if (!after) return { ok: true, mismatches };
    const afterNodes = new Map((after.nodes || []).map((node) => [node.id, node]));
    const afterConns = new Map((after.connections || []).map((conn) => [conn.id, conn]));
    receipt.createdNodes.forEach(({ id }) => {
        if (!afterNodes.has(id)) mismatches.push(`新建节点缺失：${id}`);
    });
    receipt.updatedNodeIds.forEach((id) => {
        if (!afterNodes.has(id)) mismatches.push(`更新节点缺失：${id}`);
    });
    receipt.deletedNodeIds.forEach((id) => {
        if (afterNodes.has(id)) mismatches.push(`删除节点仍在：${id}`);
    });
    receipt.createdConnections.forEach(({ id }) => {
        if (!afterConns.has(id)) mismatches.push(`新建连线缺失：${id}`);
    });
    receipt.deletedConnectionIds.forEach((id) => {
        if (afterConns.has(id)) mismatches.push(`删除连线仍在：${id}`);
    });
    const opsArray = Array.isArray(ops) ? ops : [];
    if (receipt.applied > 0 && opsArray.some((op) => wouldChangeContent(before, op))) {
        const beforeVersion = computeCanvasVersion(before);
        const afterVersion = computeCanvasVersion(after);
        if (beforeVersion && afterVersion && beforeVersion === afterVersion) mismatches.push("画布版本未变：回执称已应用但快照无内容变化");
    }
    return { ok: mismatches.length === 0, mismatches };
}

export type TouchedIds = {
    createdNodeIds: string[];
    updatedNodeIds: string[];
    deletedNodeIds: string[];
    createdConnectionIds: string[];
    deletedConnectionIds: string[];
};

/** 从回执收集本批触及的 id（回滚只碰这些 id，不碰用户同期手加的内容）。 */
export function touchedFromReceipt(receipt: OpsReceipt): TouchedIds {
    return {
        createdNodeIds: receipt.createdNodes.map((node) => node.id),
        updatedNodeIds: [...receipt.updatedNodeIds],
        deletedNodeIds: [...receipt.deletedNodeIds],
        createdConnectionIds: receipt.createdConnections.map((conn) => conn.id),
        deletedConnectionIds: [...receipt.deletedConnectionIds],
    };
}

/** 无回执时（转发失败/超时）从 ops 本身收集触及的 id：新建/更新/删除的目标 id。 */
export function touchedFromOps(ops: unknown[]): TouchedIds {
    const createdNodeIds: string[] = [];
    const updatedNodeIds: string[] = [];
    const deletedNodeIds: string[] = [];
    for (const raw of ops) {
        const op = recordOf(raw);
        if ((op.type === "add_node" || op.type === "create_script") && typeof op.id === "string") createdNodeIds.push(op.id);
        if ((op.type === "script_action" || op.type === "director_scene_action") && typeof op.nodeId === "string") updatedNodeIds.push(op.nodeId);
        if (op.type === "update_node" && typeof op.id === "string") updatedNodeIds.push(op.id);
        if (op.type === "delete_node") {
            if (typeof op.id === "string") deletedNodeIds.push(op.id);
            if (Array.isArray(op.ids)) (op.ids as unknown[]).forEach((id) => { if (typeof id === "string") deletedNodeIds.push(id); });
        }
    }
    return { createdNodeIds: [...new Set(createdNodeIds)], updatedNodeIds: [...new Set(updatedNodeIds)], deletedNodeIds: [...new Set(deletedNodeIds)], createdConnectionIds: [], deletedConnectionIds: [] };
}

/**
 * 按「执行前快照 vs 当前快照」的实际 diff 构造补偿 ops（只碰本批触及的 id）：
 * 删本批新建的节点、按快照恢复被改节点、重建被删节点与连线、删本批新建的连线。
 * 顺序：先断新建连线、再删新建节点、再恢复改动、再重建删除、最后补连线。
 * 注意：update_node 的 metadata 是合并语义，补偿只能把原有键写回、清不掉失败 op 新加的键（已在变更说明中披露）。
 */
export function buildCompensationOps(before: CanvasSnapshot | null, after: CanvasSnapshot | null, touched: TouchedIds): unknown[] {
    if (!before || !after) return [];
    const beforeNodes = new Map((before.nodes || []).map((node) => [node.id, node]));
    const afterNodes = new Map((after.nodes || []).map((node) => [node.id, node]));
    const beforeConns = new Map((before.connections || []).map((conn) => [conn.id, conn]));
    const afterConns = new Map((after.connections || []).map((conn) => [conn.id, conn]));
    const ops: unknown[] = [];
    touched.createdConnectionIds.forEach((id) => {
        if (afterConns.has(id)) ops.push({ type: "delete_connections", ids: [id] });
    });
    touched.createdNodeIds.forEach((id) => {
        if (afterNodes.has(id)) ops.push({ type: "delete_node", ids: [id] });
    });
    touched.updatedNodeIds.forEach((id) => {
        const beforeNode = beforeNodes.get(id);
        const afterNode = afterNodes.get(id);
        if (!beforeNode || !afterNode) return;
        if (stableStringify(projectNode(beforeNode)) === stableStringify(projectNode(afterNode))) return;
        ops.push({
            type: "update_node",
            id,
            patch: { position: beforeNode.position, width: beforeNode.width, height: beforeNode.height, title: beforeNode.title },
            metadata: beforeNode.metadata ?? {},
        });
    });
    touched.deletedNodeIds.forEach((id) => {
        const beforeNode = beforeNodes.get(id);
        if (!beforeNode || afterNodes.has(id)) return;
        ops.push({
            type: "add_node",
            id: beforeNode.id,
            nodeType: beforeNode.type,
            title: beforeNode.title,
            position: beforeNode.position,
            width: beforeNode.width,
            height: beforeNode.height,
            metadata: beforeNode.metadata ?? {},
        });
    });
    touched.deletedConnectionIds.forEach((id) => {
        const beforeConn = beforeConns.get(id);
        if (!beforeConn || afterConns.has(id)) return;
        ops.push({ type: "connect_nodes", fromNodeId: beforeConn.fromNodeId, toNodeId: beforeConn.toNodeId });
    });
    // 被删节点带走的连线：执行前存在、执行后消失、且两端都已恢复（或未被删）的，按端点补回（新连线 id 由网页分配）。
    (before.connections || []).forEach((conn) => {
        if (afterConns.has(conn.id)) return;
        if (touched.deletedConnectionIds.includes(conn.id)) return;
        const fromGone = touched.deletedNodeIds.includes(conn.fromNodeId);
        const toGone = touched.deletedNodeIds.includes(conn.toNodeId);
        if (!fromGone && !toGone) return;
        const fromBack = afterNodes.has(conn.fromNodeId) || touched.deletedNodeIds.includes(conn.fromNodeId);
        const toBack = afterNodes.has(conn.toNodeId) || touched.deletedNodeIds.includes(conn.toNodeId);
        if (!fromBack || !toBack) return;
        ops.push({ type: "connect_nodes", fromNodeId: conn.fromNodeId, toNodeId: conn.toNodeId });
    });
    return ops;
}

/** 回滚后复核：本批触及的节点/连线是否都回到了执行前状态（连线按端点比，不比网页重分配的 id）。 */
export function checkRollback(before: CanvasSnapshot | null, after: CanvasSnapshot | null, touched: TouchedIds): { ok: boolean; mismatches: string[] } {
    const mismatches: string[] = [];
    if (!before || !after) return { ok: false, mismatches: ["回滚后无快照可复核"] };
    const beforeNodes = new Map((before.nodes || []).map((node) => [node.id, node]));
    const afterNodes = new Map((after.nodes || []).map((node) => [node.id, node]));
    const beforeConnPairs = new Set((before.connections || []).map((conn) => `${conn.fromNodeId}→${conn.toNodeId}`));
    const afterConnPairs = new Set((after.connections || []).map((conn) => `${conn.fromNodeId}→${conn.toNodeId}`));
    touched.createdNodeIds.forEach((id) => {
        if (afterNodes.has(id)) mismatches.push(`回滚后新建节点仍在：${id}`);
    });
    touched.updatedNodeIds.forEach((id) => {
        const beforeNode = beforeNodes.get(id);
        const afterNode = afterNodes.get(id);
        if (!afterNode) mismatches.push(`回滚后被改节点缺失：${id}`);
        else if (beforeNode && stableStringify(projectNode(beforeNode)) !== stableStringify(projectNode(afterNode))) mismatches.push(`回滚后被改节点未恢复：${id}`);
    });
    touched.deletedNodeIds.forEach((id) => {
        const beforeNode = beforeNodes.get(id);
        const afterNode = afterNodes.get(id);
        if (!afterNode) mismatches.push(`回滚后被删节点未恢复：${id}`);
        else if (beforeNode && stableStringify(projectNode(beforeNode)) !== stableStringify(projectNode(afterNode))) mismatches.push(`回滚后被删节点内容不一致：${id}`);
    });
    touched.createdConnectionIds.forEach((id) => {
        if ((after.connections || []).some((conn) => conn.id === id)) mismatches.push(`回滚后新建连线仍在：${id}`);
    });
    (before.connections || []).forEach((conn) => {
        const touchedConn = touched.deletedConnectionIds.includes(conn.id) || touched.deletedNodeIds.includes(conn.fromNodeId) || touched.deletedNodeIds.includes(conn.toNodeId);
        if (touchedConn && !afterConnPairs.has(`${conn.fromNodeId}→${conn.toNodeId}`)) mismatches.push(`回滚后连线未恢复：${conn.fromNodeId}→${conn.toNodeId}`);
        void beforeConnPairs;
    });
    return { ok: mismatches.length === 0, mismatches };
}

/** 深拷贝快照（执行前基线用；快照是纯 JSON 数据）。 */
export function cloneSnapshot(snapshot: CanvasSnapshot | null): CanvasSnapshot | null {
    return snapshot ? (JSON.parse(JSON.stringify(snapshot)) as CanvasSnapshot) : null;
}

/** 列出本批里不可回滚的 op 类型（用于失败文案逐项声明）。 */
export function nonRollbackableTypesIn(ops: unknown[]): string[] {
    const found = new Set<string>();
    (Array.isArray(ops) ? ops : []).forEach((raw) => {
        const type = String(recordOf(raw).type || "");
        if (NON_ROLLBACKABLE_OP_TYPES.has(type)) found.add(type);
    });
    return [...found];
}

export type { CanvasConnection, CanvasNode };
