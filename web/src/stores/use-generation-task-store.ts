import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { localForageStorage } from "@/lib/localforage-storage";
import { collectKnownSecrets, sanitizeSecretsInData, scrubErrorText } from "@/lib/secret-scrub";
import { useConfigStore } from "@/stores/use-config-store";

// Unified generation task records for canvas generations, workbench dispatches, and Agent-triggered runs.
// The task center overlay and the Agent's generation_get_status tool both read from this store.
// Records are newest-first. B1 retention: settled records keep only the most
// recent MAX_SETTLED_TASKS; unresolved records (queued/running/submission_unknown)
// are protected and never trimmed away. When unresolved records reach
// MAX_UNRESOLVED_TASKS, registering a new paid submission is blocked with an
// explicit error instead of silently dropping an unfinished record.

export type GenerationTaskSource = "canvas" | "image-workbench" | "video-workbench" | "agent" | "dubbing";
export type GenerationTaskKind = "text" | "image" | "video" | "audio";
export type GenerationTaskStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "submission_unknown";

export type GenerationTaskRecord = {
    id: string;
    clientOperationId: string;
    retryOf?: string;
    attemptGroupId: string;
    source: GenerationTaskSource;
    kind: GenerationTaskKind;
    status: GenerationTaskStatus;
    // Bridge-minted per-turn id for Agent-dispatched runs (absent on manual runs). It correlates a
    // task with the web-side Agent turn that caused it; the Agent-side audit uses its own txnId.
    agentTurnId?: string;
    // Set once generation_get_status has handed this task's result image back to the Agent (pull
    // look-back delivers each result at most once).
    deliveredResult?: boolean;
    nodeId?: string;
    projectId?: string;
    // B2 受理归属（受理前意图即登记，刷新后按候选对账）：分镜表/镜头/结果槽位/原渠道。
    // 只记标识，禁止保存 API Key；渠道标识仅用于核对原渠道，不作跨渠道重投依据。
    boardNodeId?: string;
    shotId?: string;
    slotId?: string;
    channelId?: string;
    storageKey?: string;
    upstreamTaskId?: string;
    model?: string;
    promptSummary?: string;
    error?: string;
    errorCode?: string;
    // Workbench runs report per-batch outcome counts; canvas runs leave these unset.
    successCount?: number;
    failCount?: number;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
};

// Origin stamp the agent bridge passes down the dispatch chain for Agent-triggered generations.
export type GenerationTaskOrigin = {
    source: "agent";
    agentTurnId?: string;
};

export type StartTaskInput = {
    source: GenerationTaskSource;
    kind: GenerationTaskKind;
    retryOf?: string;
    agentTurnId?: string;
    nodeId?: string;
    projectId?: string;
    // B2 受理归属（受理前意图即登记，刷新后按候选对账）：分镜表/镜头/结果槽位/原渠道。
    // 只记标识，禁止保存 API Key；渠道标识仅用于核对原渠道，不作跨渠道重投依据。
    boardNodeId?: string;
    shotId?: string;
    slotId?: string;
    channelId?: string;
    storageKey?: string;
    upstreamTaskId?: string;
    model?: string;
    promptSummary?: string;
    status?: GenerationTaskStatus;
};

type GenerationTaskStore = {
    tasks: GenerationTaskRecord[];
    upsertTask: (record: Partial<GenerationTaskRecord> & { id: string }) => void;
    startTask: (input: StartTaskInput) => GenerationTaskRecord;
    finishTask: (id: string, patch: Partial<GenerationTaskRecord>) => void;
    clearFinished: () => void;
};

const GENERATION_TASK_STORE_KEY = "xhcy-canvas:generation_task_store";
const MAX_SETTLED_TASKS = 200;
// 未完成记录保护上限：正常批量（上百镜头多版本）远低于此；达到上限说明有大量
// 排队/待核实长期未处理，此时阻止登记新付费任务并明示，不静默挤掉未完成记录。
const MAX_UNRESOLVED_TASKS = 1000;
const TERMINAL_STATUSES: GenerationTaskStatus[] = ["succeeded", "failed", "cancelled", "submission_unknown"];

export function isGenerationTaskTerminal(status: GenerationTaskStatus) {
    return TERMINAL_STATUSES.includes(status);
}

/** 未完成 = 排队/运行/待核实：可能已扣费或尚未发出，保留规则下单独保护不被裁剪。 */
export function isGenerationTaskUnresolved(status: GenerationTaskStatus) {
    return status === "queued" || status === "running" || status === "submission_unknown";
}

// Same truncation precedent as the compactPrompt helper in agent-site-tools.
function compactPromptSummary(prompt?: string) {
    const value = typeof prompt === "string" ? prompt.trim() : "";
    return value ? `${value.slice(0, 200)}${value.length > 200 ? "..." : ""}` : undefined;
}

function trimTasks(tasks: GenerationTaskRecord[]) {
    let settledKept = 0;
    return tasks.filter((task) => {
        if (isGenerationTaskUnresolved(task.status)) return true;
        settledKept += 1;
        return settledKept <= MAX_SETTLED_TASKS;
    });
}

export const GENERATION_TASK_MAX_RECORDS = MAX_SETTLED_TASKS;
export const GENERATION_TASK_MAX_UNRESOLVED = MAX_UNRESOLVED_TASKS;

/**
 * B1 保留状态（界面明示用）：已结算只留最近 200 条，活动/待核实单独保护不被
 * 挤掉；未完成达到保护上限时 capacityBlocked=true，新付费任务登记会被阻止。
 */
export function generationTaskRetentionRisk(tasks: readonly GenerationTaskRecord[]) {
    const activeCount = tasks.filter((task) => task.status === "queued" || task.status === "running").length;
    const unknownCount = tasks.filter((task) => task.status === "submission_unknown").length;
    const settledCount = tasks.length - activeCount - unknownCount;
    const unresolvedCount = activeCount + unknownCount;
    return {
        total: tasks.length,
        limit: MAX_SETTLED_TASKS,
        activeCount,
        unknownCount,
        settledCount,
        unresolvedCount,
        unresolvedLimit: MAX_UNRESOLVED_TASKS,
        atLimit: settledCount >= MAX_SETTLED_TASKS,
        capacityBlocked: unresolvedCount >= MAX_UNRESOLVED_TASKS,
    };
}

function assertUnresolvedCapacity(tasks: readonly GenerationTaskRecord[], nextStatus: GenerationTaskStatus) {
    if (!isGenerationTaskUnresolved(nextStatus)) return;
    const risk = generationTaskRetentionRisk(tasks);
    if (!risk.capacityBlocked) return;
    const error = new Error(
        i18n.t("canvas.generationTask.capacityExceeded", {
            limit: risk.unresolvedLimit,
            active: risk.activeCount,
            unknown: risk.unknownCount,
            defaultValue: `未完成任务记录已达 ${risk.unresolvedLimit} 条上限（活动 ${risk.activeCount}、待核实 ${risk.unknownCount}），为避免挤掉未完成记录，已阻止提交新的生成任务（未发出、未计费）。请先在任务中心处理待核实/排队任务，或清除已结束记录后再生成。`,
        }),
    );
    error.name = "GenerationTaskCapacityExceeded";
    throw error;
}

// 入内存态前净化（密钥净化层接入点 1/3，PT-008）：任务记录在任务中心实时展示并经 zustand persist 持久化，
// 上游错误文本常裹挟回显的请求头/URL，其中的渠道 key 必须先脱敏。错误原文显形纪律不变——
// 显形的是脱敏后的文本，命中时 error 末尾带注记（见 scrubErrorText）。
function scrubTaskRecord<T extends Partial<GenerationTaskRecord>>(record: T): T {
    const secrets = collectKnownSecrets(useConfigStore.getState().config);
    const withScrubbedError = typeof record.error === "string" ? { ...record, error: scrubErrorText(record.error, secrets) } : record;
    return sanitizeSecretsInData(withScrubbedError, secrets).value;
}

export const useGenerationTaskStore = create<GenerationTaskStore>()(
    persist(
        (set, get) => ({
            tasks: [],
            upsertTask: (rawRecord) =>
                set((state) => {
                    const record = scrubTaskRecord(rawRecord);
                    const now = new Date().toISOString();
                    const existing = state.tasks.find((task) => task.id === record.id);
                    if (!existing) {
                        assertUnresolvedCapacity(state.tasks, record.status ?? "running");
                        const created: GenerationTaskRecord = {
                            clientOperationId: nanoid(),
                            attemptGroupId: nanoid(),
                            source: "canvas",
                            kind: "image",
                            status: "running",
                            createdAt: now,
                            ...record,
                            updatedAt: now,
                        };
                        return { tasks: trimTasks([created, ...state.tasks]) };
                    }
                    return { tasks: trimTasks(state.tasks.map((task) => (task.id === record.id ? { ...task, ...record, updatedAt: now } : task))) };
                }),
            startTask: (input) => {
                // 登记即提交前置：未完成记录达保护上限时在此阻止，请求尚未发出、未计费。
                assertUnresolvedCapacity(get().tasks, input.status ?? "running");
                const now = new Date().toISOString();
                const previous = input.retryOf ? get().tasks.find((task) => task.id === input.retryOf) : undefined;
                const record: GenerationTaskRecord = {
                    id: nanoid(),
                    clientOperationId: nanoid(),
                    ...(input.retryOf ? { retryOf: input.retryOf } : {}),
                    // Retries stay in the same attempt group as the task they retry.
                    attemptGroupId: previous?.attemptGroupId ?? nanoid(),
                    source: input.source,
                    ...(input.agentTurnId ? { agentTurnId: input.agentTurnId } : {}),
                    kind: input.kind,
                    status: input.status ?? "running",
                    nodeId: input.nodeId,
                    projectId: input.projectId,
                    boardNodeId: input.boardNodeId,
                    shotId: input.shotId,
                    slotId: input.slotId,
                    channelId: input.channelId,
                    storageKey: input.storageKey,
                    upstreamTaskId: input.upstreamTaskId,
                    model: input.model,
                    promptSummary: compactPromptSummary(input.promptSummary),
                    createdAt: now,
                    updatedAt: now,
                };
                const safeRecord = scrubTaskRecord(record);
                set((state) => ({ tasks: trimTasks([safeRecord, ...state.tasks]) }));
                return safeRecord;
            },
            finishTask: (id, rawPatch) =>
                set((state) => ({
                    tasks: trimTasks(state.tasks.map((task) => {
                        if (task.id !== id) return task;
                        const patch = scrubTaskRecord(rawPatch);
                        const now = new Date().toISOString();
                        const status = patch.status ?? task.status;
                        return {
                            ...task,
                            ...patch,
                            status,
                            updatedAt: now,
                            finishedAt: patch.finishedAt ?? (isGenerationTaskTerminal(status) ? task.finishedAt ?? now : task.finishedAt),
                        };
                    })),
                })),
            // submission_unknown 不是已结束：可能已扣费待核实，清除已结束不得删它（B1/B3）。
            clearFinished: () => set((state) => ({ tasks: state.tasks.filter((task) => task.status === "submission_unknown" || !isGenerationTaskTerminal(task.status)) })),
        }),
        {
            name: GENERATION_TASK_STORE_KEY,
            storage: createJSONStorage(() => localForageStorage),
            partialize: (state) => ({ tasks: state.tasks }),
        },
    ),
);
