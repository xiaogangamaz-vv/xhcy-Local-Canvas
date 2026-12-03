import { useGenerationTaskStore } from "@/stores/use-generation-task-store";

// Global FIFO concurrency gate for generation submissions.
//
// Generation tasks register in use-generation-task-store with status "queued"; the dispatch site
// then awaits acquireGenerationSlot(taskId) before issuing any upstream request. The scheduler
// promotes queued tasks to "running" in FIFO order while fewer than GENERATION_MAX_CONCURRENCY
// tasks hold a slot, and the dispatch site calls releaseGenerationSlot(taskId) when its run
// settles. A queued task can be cancelled without ever issuing a request via
// cancelQueuedGeneration(taskId): its pending acquire rejects with an AbortError, which the
// dispatch sites already treat as a user cancellation.
//
// Only submissions that carry a task record can be gated. Video adoption polling (resuming an
// already-submitted upstream task) deliberately never acquires a slot.

export const GENERATION_MAX_CONCURRENCY = 3;

type QueuedGeneration = {
    taskId: string;
    resolve: () => void;
    reject: (error: Error) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
};

const waitQueue: QueuedGeneration[] = [];
const activeTaskIds = new Set<string>();

function queueCanceledError() {
    const error = new Error("Generation queue wait cancelled");
    error.name = "AbortError";
    return error;
}

function pumpQueue() {
    while (activeTaskIds.size < GENERATION_MAX_CONCURRENCY && waitQueue.length) {
        const next = waitQueue.shift()!;
        if (next.signal && next.onAbort) next.signal.removeEventListener("abort", next.onAbort);
        const task = useGenerationTaskStore.getState().tasks.find((item) => item.id === next.taskId);
        if (!task || task.status !== "queued") {
            // The task was finished or cancelled while waiting: never run it.
            next.reject(queueCanceledError());
            continue;
        }
        activeTaskIds.add(next.taskId);
        useGenerationTaskStore.getState().upsertTask({ id: next.taskId, status: "running" });
        next.resolve();
    }
}

/**
 * Wait until the task may start generating. Resolves after the task record has been promoted
 * from "queued" to "running"; rejects with an AbortError when the wait is cancelled (via
 * cancelQueuedGeneration or the optional AbortSignal) or the task left the queued state.
 */
export function acquireGenerationSlot(taskId: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(queueCanceledError());
    return new Promise<void>((resolve, reject) => {
        const entry: QueuedGeneration = { taskId, resolve, reject, signal };
        entry.onAbort = () => {
            const index = waitQueue.indexOf(entry);
            if (index < 0) return; // Already granted; the caller's own abort handling applies.
            waitQueue.splice(index, 1);
            reject(queueCanceledError());
        };
        signal?.addEventListener("abort", entry.onAbort, { once: true });
        waitQueue.push(entry);
        pumpQueue();
    });
}

/** Release a granted slot and promote the next queued task. No-op when the task holds no slot. */
export function releaseGenerationSlot(taskId: string) {
    if (!activeTaskIds.delete(taskId)) return;
    pumpQueue();
}

/**
 * Cancel a task that has not started generating yet: removes its pending acquire (the waiter
 * unwinds as a cancellation) and marks the task record cancelled. Also settles queued records
 * that have no live waiter (e.g. an Agent-dispatched video-workbench task whose page has not
 * consumed the command yet). Returns false when the task is already running or finished.
 */
export function cancelQueuedGeneration(taskId: string): boolean {
    const index = waitQueue.findIndex((entry) => entry.taskId === taskId);
    if (index >= 0) {
        const [entry] = waitQueue.splice(index, 1);
        if (entry.signal && entry.onAbort) entry.signal.removeEventListener("abort", entry.onAbort);
        useGenerationTaskStore.getState().finishTask(taskId, { status: "cancelled" });
        entry.reject(queueCanceledError());
        return true;
    }
    if (activeTaskIds.has(taskId)) return false;
    const taskStore = useGenerationTaskStore.getState();
    const task = taskStore.tasks.find((item) => item.id === taskId);
    // Image-workbench tasks used to be excluded here because that page flipped its task to
    // "running" unconditionally when consuming a command; the page now acquires a slot like
    // every other dispatch site, so a queued workbench record settles as cancelled the same
    // way (its pending acquire, if any, rejects through the waiter branch above; if the page
    // has not consumed the command yet, its later acquire rejects on the cancelled status).
    if (!task || task.status !== "queued") return false;
    taskStore.finishTask(taskId, { status: "cancelled" });
    return true;
}

/** 1-based position among waiting tasks, or 0 when the task is not waiting for a slot. */
export function getGenerationQueuePosition(taskId: string) {
    const index = waitQueue.findIndex((entry) => entry.taskId === taskId);
    return index >= 0 ? index + 1 : 0;
}

export function getGenerationSchedulerSnapshot() {
    return { activeTaskIds: [...activeTaskIds], queuedTaskIds: waitQueue.map((entry) => entry.taskId) };
}
