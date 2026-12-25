// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, test } from "bun:test";

import { useGenerationTaskStore } from "@/stores/use-generation-task-store";
import { GENERATION_MAX_CONCURRENCY, acquireGenerationSlot, cancelQueuedGeneration, getGenerationQueuePosition, getGenerationSchedulerSnapshot, releaseGenerationSlot } from "./generation-scheduler";

const store = () => useGenerationTaskStore.getState();

function startQueuedTask() {
    return store().startTask({ source: "canvas", kind: "image", status: "queued" });
}

function taskStatus(id: string) {
    return store().tasks.find((task) => task.id === id)?.status;
}

// Observe a promise's settlement without leaving unhandled rejections behind.
function track(promise: Promise<void>) {
    const state = { settled: false, rejected: false, errorName: "" };
    const done = promise.then(
        () => {
            state.settled = true;
        },
        (error: Error) => {
            state.settled = true;
            state.rejected = true;
            state.errorName = error?.name || "";
        },
    );
    return { state, done };
}

afterEach(() => {
    // Drain any slot or waiter a failing assertion may have left behind so tests stay isolated.
    const snapshot = getGenerationSchedulerSnapshot();
    snapshot.queuedTaskIds.forEach((taskId) => cancelQueuedGeneration(taskId));
    snapshot.activeTaskIds.forEach((taskId) => releaseGenerationSlot(taskId));
    useGenerationTaskStore.setState({ tasks: [] });
});

describe("generation-scheduler", () => {
    test("promotes queued tasks FIFO up to the concurrency cap and flips them to running", async () => {
        const tasks = Array.from({ length: 5 }, () => startQueuedTask());
        const waits = tasks.map((task) => track(acquireGenerationSlot(task.id)));
        await Promise.all(waits.slice(0, GENERATION_MAX_CONCURRENCY).map((wait) => wait.done));

        const snapshot = getGenerationSchedulerSnapshot();
        expect(snapshot.activeTaskIds).toEqual(tasks.slice(0, GENERATION_MAX_CONCURRENCY).map((task) => task.id));
        expect(snapshot.queuedTaskIds).toEqual(tasks.slice(GENERATION_MAX_CONCURRENCY).map((task) => task.id));
        tasks.slice(0, GENERATION_MAX_CONCURRENCY).forEach((task) => expect(taskStatus(task.id)).toBe("running"));
        tasks.slice(GENERATION_MAX_CONCURRENCY).forEach((task) => expect(taskStatus(task.id)).toBe("queued"));
        expect(getGenerationQueuePosition(tasks[3].id)).toBe(1);
        expect(getGenerationQueuePosition(tasks[4].id)).toBe(2);
        expect(getGenerationQueuePosition(tasks[0].id)).toBe(0);

        tasks.forEach((task) => releaseGenerationSlot(task.id));
        await Promise.all(waits.map((wait) => wait.done));
    });

    test("releasing a slot promotes the oldest waiting task", async () => {
        const tasks = Array.from({ length: 4 }, () => startQueuedTask());
        const waits = tasks.map((task) => track(acquireGenerationSlot(task.id)));
        await waits[0].done;

        releaseGenerationSlot(tasks[0].id);
        await waits[3].done;
        expect(waits[3].state.rejected).toBe(false);
        expect(taskStatus(tasks[3].id)).toBe("running");
        expect(getGenerationSchedulerSnapshot().queuedTaskIds).toEqual([]);

        tasks.forEach((task) => releaseGenerationSlot(task.id));
    });

    test("cancelling a queued task rejects its wait as AbortError and never promotes it", async () => {
        const tasks = Array.from({ length: 4 }, () => startQueuedTask());
        const waits = tasks.map((task) => track(acquireGenerationSlot(task.id)));
        await waits[0].done;

        expect(cancelQueuedGeneration(tasks[3].id)).toBe(true);
        await waits[3].done;
        expect(waits[3].state.rejected).toBe(true);
        expect(waits[3].state.errorName).toBe("AbortError");
        expect(taskStatus(tasks[3].id)).toBe("cancelled");
        expect(getGenerationSchedulerSnapshot().queuedTaskIds).toEqual([]);

        // Freeing a slot afterwards must not resurrect the cancelled task.
        releaseGenerationSlot(tasks[0].id);
        expect(taskStatus(tasks[3].id)).toBe("cancelled");
        expect(getGenerationSchedulerSnapshot().activeTaskIds).not.toContain(tasks[3].id);

        tasks.forEach((task) => releaseGenerationSlot(task.id));
    });

    test("cancelling a running or finished task is refused", async () => {
        const task = startQueuedTask();
        const wait = track(acquireGenerationSlot(task.id));
        await wait.done;
        expect(cancelQueuedGeneration(task.id)).toBe(false);
        expect(taskStatus(task.id)).toBe("running");
        releaseGenerationSlot(task.id);
        store().finishTask(task.id, { status: "succeeded" });
        expect(cancelQueuedGeneration(task.id)).toBe(false);
    });

    test("cancelling a queued record without a live waiter settles it (image-workbench included)", () => {
        const canvasTask = startQueuedTask();
        expect(cancelQueuedGeneration(canvasTask.id)).toBe(true);
        expect(taskStatus(canvasTask.id)).toBe("cancelled");

        // The image workbench acquires slots like the canvas since it joined the scheduler:
        // its queued records are cancellable the same way.
        const workbenchTask = store().startTask({ source: "image-workbench", kind: "image", status: "queued" });
        expect(cancelQueuedGeneration(workbenchTask.id)).toBe(true);
        expect(taskStatus(workbenchTask.id)).toBe("cancelled");
    });

    test("aborting the wait signal removes the task from the queue", async () => {
        const blockers = Array.from({ length: GENERATION_MAX_CONCURRENCY }, () => startQueuedTask());
        const blockerWaits = blockers.map((task) => track(acquireGenerationSlot(task.id)));
        await blockerWaits[0].done;

        const task = startQueuedTask();
        const controller = new AbortController();
        const wait = track(acquireGenerationSlot(task.id, controller.signal));
        expect(getGenerationQueuePosition(task.id)).toBe(1);
        controller.abort();
        await wait.done;
        expect(wait.state.rejected).toBe(true);
        expect(wait.state.errorName).toBe("AbortError");
        expect(getGenerationQueuePosition(task.id)).toBe(0);
        // Signal-abort leaves finishing the record to the dispatch site's cancellation path.
        expect(taskStatus(task.id)).toBe("queued");

        blockers.forEach((blocker) => releaseGenerationSlot(blocker.id));
    });

    // B1 复现（现行限制，待用户确认保留范围后改期望为 0 拒绝）：全部记录共留 200，
    // B1：205 条同轮排队全部受保护不被裁剪，逐个取得执行位完成，0 拒绝。
    // 并发 3 不变；已结算记录仍只留最近 200 条。
    test("205 queued under B1 protected retention: none trimmed or cancelled, slots all released", async () => {
        const jobs = Array.from({ length: 205 }, () => {
            const { id } = startQueuedTask();
            return track(
                acquireGenerationSlot(id).then(() => {
                    try { store().finishTask(id, { status: "succeeded" }); }
                    finally { releaseGenerationSlot(id); }
                }),
            );
        });
        await Promise.all(jobs.map((job) => job.done));
        const rejected = jobs.filter((job) => job.state.rejected);
        expect(rejected.length).toBe(0);
        expect(store().tasks).toHaveLength(200); // 全部已结算，只留最近 200 条
        expect(getGenerationSchedulerSnapshot()).toEqual({ activeTaskIds: [], queuedTaskIds: [] });
    });

    test("a task finished while waiting is skipped instead of promoted", async () => {
        const blockers = Array.from({ length: GENERATION_MAX_CONCURRENCY }, () => startQueuedTask());
        const blockerWaits = blockers.map((task) => track(acquireGenerationSlot(task.id)));
        await blockerWaits[0].done;

        const stale = startQueuedTask();
        const next = startQueuedTask();
        const staleWait = track(acquireGenerationSlot(stale.id));
        const nextWait = track(acquireGenerationSlot(next.id));
        store().finishTask(stale.id, { status: "cancelled" });

        releaseGenerationSlot(blockers[0].id);
        await Promise.all([staleWait.done, nextWait.done]);
        expect(staleWait.state.rejected).toBe(true);
        expect(nextWait.state.rejected).toBe(false);
        expect(taskStatus(next.id)).toBe("running");

        [...blockers.slice(1), next].forEach((task) => releaseGenerationSlot(task.id));
    });
});
