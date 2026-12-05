import fs from "node:fs";
import path from "node:path";

import { CONFIG_DIR } from "../config.js";
import { logger } from "../utils/logger.js";
import type { GuardDecision } from "../canvas/ops-guard.js";

/**
 * 操作审计一行：一次真正转发到画布网页执行的工具调用。
 * 只记工具名、归属（txnId/会话）与受影响的节点 id，不记提示词与节点内容；
 * 归属靠 native 回合入口铸造的 txnId，同一回合的操作与费用记录能按它串起来对账。
 */
export type OpsAuditEntry = {
    ts: string;
    txnId: string | null;
    conversationId: string | null;
    tool: string;
    ok: boolean;
    createdNodeIds: string[];
    updatedNodeIds: string[];
    deletedNodeIds: string[];
    /** 执行当时的画布状态版本（AG-3 WP3.1）：与 L0 摘要带给模型的版本同源同算法，可事后对账「这批 ops 是基于哪一版画布下的」；无画布快照时不写此字段。版本校验拒绝是 AG-2 的事，本批只记录不拦截。 */
    canvasVersion?: string;
    /** AG-2 守卫裁决：allowed（放行执行）/ denied（版本过期或锁定拒绝，未执行）/ skipped（编辑中节点避让，部分执行）/ rolled_back（失败后已回滚）/ rollback_failed（回滚未完成）/ guard_disabled（守卫关闭放行）。无裁决的旧条目不写此字段。 */
    decision?: GuardDecision;
    /** 裁决原因（version_stale / node_locked / editing / receipt_failed / readback_mismatch / forward_failed / guard_disabled）。 */
    reason?: string;
    /** 版本过期拒绝时：计划基于的版本（expectedVersion）与执行时快照版本（currentVersion）。 */
    expectedVersion?: string;
    currentVersion?: string;
    /** 裁决涉及的节点 id（锁定/避让/回滚的节点）。 */
    nodeIds?: string[];
};

const AUDIT_FILE_NAME = "ops-audit.jsonl";

/** 追加一行操作审计（与成本账本同一套 JSONL 落盘纪律）。写入失败只记日志，不影响工具执行。 */
export function appendOpsAuditEntry(entry: OpsAuditEntry, dir: string = CONFIG_DIR) {
    try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.appendFileSync(path.join(dir, AUDIT_FILE_NAME), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch (error) {
        logger.warn("操作审计写入失败", { error });
    }
}

/**
 * 从画布工具结果里提取受影响节点 id：ops 类工具的结果顶层展开着 web 侧 applyCanvasAgentOps 的回执
 * （createdNodes 为 {id,...} 数组、updatedNodeIds/deletedNodeIds 为 id 数组），也兼容回执挂在 receipt 子字段的形态；
 * 非 ops 类结果没有这些字段，返回三个空数组。
 */
export function extractOpsAuditIds(result: unknown): { createdNodeIds: string[]; updatedNodeIds: string[]; deletedNodeIds: string[] } {
    const empty = { createdNodeIds: [] as string[], updatedNodeIds: [] as string[], deletedNodeIds: [] as string[] };
    if (!result || typeof result !== "object") return empty;
    const record = result as Record<string, unknown>;
    const receipt = (record.receipt && typeof record.receipt === "object" ? record.receipt : record) as Record<string, unknown>;
    const createdNodeIds = Array.isArray(receipt.createdNodes)
        ? receipt.createdNodes.flatMap((node) => {
            if (typeof node === "string") return node ? [node] : [];
            const id = node && typeof node === "object" ? (node as { id?: unknown }).id : undefined;
            return typeof id === "string" && id ? [id] : [];
        })
        : [];
    const idList = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && Boolean(id)) : []);
    return { createdNodeIds, updatedNodeIds: idList(receipt.updatedNodeIds), deletedNodeIds: idList(receipt.deletedNodeIds) };
}
