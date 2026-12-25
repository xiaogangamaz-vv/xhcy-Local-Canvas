/**
 * B2 按候选持久化受理状态与恢复（纯决策，不发请求）。
 *
 * 事实来源：任务记录（受理前意图、upstreamTaskId、归属）+ 每个视频槽的事实
 * （storageKey/content/videoTaskId/status）。重开时只续查已受理（有上游 ID）
 * 的候选；未提交（排队中、从未发出）不自动重发；已发出但无上游 ID 的置
 * verify（待核实，保留 submission_unknown 语义）；已取消不自动采纳；
 * 已判定终态失败不进自动轮询；文件已落盘只做关联（reconcile）。
 */

import type { GenerationTaskRecord } from "@/stores/use-generation-task-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeVideo } from "@/types/canvas";

export type RecoveryAction = "reconcile" | "poll" | "verify" | "not-sent" | "cancelled" | "failed";

export type RecoveryFacts = {
    /** 文件实际可读（storageKey 已解析出可读地址），不是仅有顶层 content。 */
    stored: boolean;
    cancelled: boolean;
    upstreamTaskId?: string;
    /** 请求已可能发出（running/submission_unknown/槽位 loading 且无排队记录）。 */
    submitted: boolean;
    /** 已判定终态失败：不自动轮询、不自动重发。 */
    failed?: boolean;
};

export function recoveryAction(f: RecoveryFacts): RecoveryAction {
    if (f.cancelled) return "cancelled";
    if (f.stored) return "reconcile";
    if (f.failed) return "failed";
    if (f.upstreamTaskId) return "poll";
    return f.submitted ? "verify" : "not-sent";
}

export type VideoRecoveryEntry = {
    nodeId: string;
    slotId?: string;
    taskId?: string;
    upstreamTaskId?: string;
    boardNodeId?: string;
    shotId?: string;
    channelId?: string;
    model?: string;
    action: RecoveryAction;
};

type SlotFact = Pick<CanvasNodeVideo, "id" | "status" | "content" | "storageKey" | "videoTaskId">;

function matchTask(node: CanvasNodeData, slot: SlotFact | undefined, isPrimary: boolean, tasks: readonly GenerationTaskRecord[]): GenerationTaskRecord | undefined {
    if (slot) {
        const bySlot = tasks.find((task) => task.slotId === slot.id && task.nodeId === node.id);
        if (bySlot) return bySlot;
        if (slot.videoTaskId) {
            const byUpstream = tasks.find((task) => task.upstreamTaskId === slot.videoTaskId && task.nodeId === node.id);
            if (byUpstream) return byUpstream;
        }
    }
    // 无槽位标识的旧记录只认节点绑定任务，且只归主槽，避免一条记录串多个候选。
    if (isPrimary && node.metadata?.taskId) return tasks.find((task) => task.id === node.metadata?.taskId);
    return undefined;
}

/**
 * 为每个视频候选（槽位；无槽位时顶层单视频）算恢复动作。
 * storedStorageKeys 传入时以它为准判定文件可读（调用方实际解析后给出）；
 * 未传入时以槽位 success + storageKey + 非空 content 为准（hydrate 后口径）。
 */
export function planVideoRecovery(
    nodes: readonly CanvasNodeData[],
    tasks: readonly GenerationTaskRecord[],
    options: { projectId?: string; storedStorageKeys?: ReadonlySet<string> } = {},
): VideoRecoveryEntry[] {
    const scopedTasks = options.projectId ? tasks.filter((task) => !task.projectId || task.projectId === options.projectId) : tasks;
    const entries: VideoRecoveryEntry[] = [];
    const polledUpstream = new Set<string>();
    for (const node of nodes || []) {
        if (node.type !== CanvasNodeType.Video) continue;
        const slots = node.metadata?.videos || [];
        const primaryId = node.metadata?.primaryVideoId || slots[0]?.id;
        const facts: (SlotFact | undefined)[] = slots.length
            ? slots
            : [{ id: "", status: node.metadata?.status || "idle", content: node.metadata?.content || "", storageKey: node.metadata?.storageKey, videoTaskId: node.metadata?.videoTaskId }];
        for (const slot of facts) {
            const isPrimary = !slots.length || slot?.id === primaryId;
            const task = matchTask(node, slots.length ? slot : undefined, isPrimary, scopedTasks);
            const upstreamTaskId = slot?.videoTaskId || task?.upstreamTaskId || (isPrimary ? node.metadata?.videoTaskId : undefined);
            const stored = Boolean(
                slot?.storageKey && (options.storedStorageKeys ? options.storedStorageKeys.has(slot.storageKey) : slot.status === "success" && slot.content),
            );
            const cancelled = task?.status === "cancelled";
            const failed = task?.status === "failed" || (!task && slot?.status === "error" && !upstreamTaskId);
            // queued = 还没轮到发出；running/unknown = 已可能发出；无记录但槽位 loading = 发出与否不可知，按已可能发出待核实。
            const submitted = task ? task.status === "running" || task.status === "submission_unknown" : slot?.status === "loading";
            let action = recoveryAction({ stored, cancelled, upstreamTaskId, submitted, failed });
            // 同一上游 ID 只续查一次（重复挂载/重复槽位不重复轮询）。
            if (action === "poll" && upstreamTaskId) {
                if (polledUpstream.has(upstreamTaskId)) action = "verify";
                else polledUpstream.add(upstreamTaskId);
            }
            // 只报需要动作或需要明示的候选：已落盘主槽等 reconcile 也报，供计数对账。
            entries.push({
                nodeId: node.id,
                slotId: slots.length ? slot?.id : undefined,
                taskId: task?.id,
                upstreamTaskId,
                boardNodeId: task?.boardNodeId,
                shotId: task?.shotId || node.metadata?.shotId,
                channelId: task?.channelId,
                model: task?.model || node.metadata?.model,
                action,
            });
        }
    }
    return entries;
}

export function summarizeRecovery(entries: readonly VideoRecoveryEntry[]) {
    const counts: Record<RecoveryAction, number> = { reconcile: 0, poll: 0, verify: 0, "not-sent": 0, cancelled: 0, failed: 0 };
    for (const entry of entries) counts[entry.action] += 1;
    return counts;
}
