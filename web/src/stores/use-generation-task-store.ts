import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { nanoid } from "nanoid";
import { localForageStorage } from "@/lib/localforage-storage";
import { collectKnownSecrets, sanitizeSecretsInData, scrubErrorText } from "@/lib/secret-scrub";
import { useConfigStore } from "@/stores/use-config-store";

// Unified generation task records for canvas generations, workbench dispatches, and Agent-triggered runs.
// The task center overlay and the Agent's generation_get_status tool both read from this store.
// Records are newest-first; only the most recent MAX_TASKS entries are kept.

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
const MAX_TASKS = 200;
const TERMINAL_STATUSES: GenerationTaskStatus[] = ["succeeded", "failed", "cancelled", "submission_unknown"];

export function isGenerationTaskTerminal(status: GenerationTaskStatus) {
    return TERMINAL_STATUSES.includes(status);
}

// Same truncation precedent as the compactPrompt helper in agent-site-tools.
function compactPromptSummary(prompt?: string) {
    const value = typeof prompt === "string" ? prompt.trim() : "";
    return value ? `${value.slice(0, 200)}${value.length > 200 ? "..." : ""}` : undefined;
}

function trimTasks(tasks: GenerationTaskRecord[]) {
    return tasks.length > MAX_TASKS ? tasks.slice(0, MAX_TASKS) : tasks;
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
                    return { tasks: state.tasks.map((task) => (task.id === record.id ? { ...task, ...record, updatedAt: now } : task)) };
                }),
            startTask: (input) => {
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
                    tasks: state.tasks.map((task) => {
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
                    }),
                })),
            clearFinished: () => set((state) => ({ tasks: state.tasks.filter((task) => !isGenerationTaskTerminal(task.status)) })),
        }),
        {
            name: GENERATION_TASK_STORE_KEY,
            storage: createJSONStorage(() => localForageStorage),
            partialize: (state) => ({ tasks: state.tasks }),
        },
    ),
);
