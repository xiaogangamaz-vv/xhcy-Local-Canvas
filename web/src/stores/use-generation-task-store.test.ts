// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { beforeEach, describe, expect, test } from "bun:test";

import { useGenerationTaskStore } from "./use-generation-task-store";

const store = () => useGenerationTaskStore.getState();

beforeEach(() => {
    useGenerationTaskStore.setState({ tasks: [] });
});

describe("useGenerationTaskStore", () => {
    test("startTask fills in chain fields and defaults to running", () => {
        const task = store().startTask({ source: "canvas", kind: "image", nodeId: "node-1", promptSummary: "a cat" });
        expect(task.id).toBeTruthy();
        expect(task.clientOperationId).toBeTruthy();
        expect(task.attemptGroupId).toBeTruthy();
        expect(task.status).toBe("running");
        expect(task.retryOf).toBeUndefined();
        expect(task.createdAt).toBeTruthy();
        expect(task.updatedAt).toBe(task.createdAt);
        expect(task.finishedAt).toBeUndefined();
        expect(store().tasks[0]?.id).toBe(task.id);
    });

    test("startTask honors an explicit queued status (scheduler-managed tasks)", () => {
        const task = store().startTask({ source: "canvas", kind: "video", nodeId: "node-2", status: "queued" });
        expect(task.status).toBe("queued");
        expect(task.finishedAt).toBeUndefined();
    });

    test("startTask truncates long prompt summaries like compactPrompt", () => {
        const task = store().startTask({ source: "canvas", kind: "text", promptSummary: "x".repeat(250) });
        expect(task.promptSummary).toBe(`${"x".repeat(200)}...`);
    });

    test("retryOf keeps the original attempt group with fresh ids", () => {
        const first = store().startTask({ source: "canvas", kind: "video", nodeId: "node-1" });
        store().finishTask(first.id, { status: "failed", error: "boom" });
        const retry = store().startTask({ source: "canvas", kind: "video", nodeId: "node-1", retryOf: first.id });
        expect(retry.retryOf).toBe(first.id);
        expect(retry.attemptGroupId).toBe(first.attemptGroupId);
        expect(retry.id).not.toBe(first.id);
        expect(retry.clientOperationId).not.toBe(first.clientOperationId);
    });

    test("startTask records the agent origin stamp only when one is passed", () => {
        const agentTask = store().startTask({ source: "agent", kind: "image", nodeId: "node-1", agentTurnId: "turn-42" });
        expect(agentTask.source).toBe("agent");
        expect(agentTask.agentTurnId).toBe("turn-42");
        expect(agentTask.deliveredResult).toBeUndefined();
        const manualTask = store().startTask({ source: "canvas", kind: "image", nodeId: "node-2" });
        expect(manualTask.agentTurnId).toBeUndefined();
    });

    test("upsertTask can stamp deliveredResult without touching other fields", () => {
        const task = store().startTask({ source: "agent", kind: "image", nodeId: "node-1", agentTurnId: "turn-7" });
        store().finishTask(task.id, { status: "succeeded" });
        store().upsertTask({ id: task.id, deliveredResult: true });
        const saved = store().tasks.find((item) => item.id === task.id);
        expect(saved?.deliveredResult).toBe(true);
        expect(saved?.status).toBe("succeeded");
        expect(saved?.agentTurnId).toBe("turn-7");
    });

    test("finishTask stamps the terminal state and finishedAt", () => {
        const task = store().startTask({ source: "agent", kind: "audio" });
        store().finishTask(task.id, { status: "submission_unknown", error: "lost" });
        const saved = store().tasks.find((item) => item.id === task.id);
        expect(saved?.status).toBe("submission_unknown");
        expect(saved?.error).toBe("lost");
        expect(saved?.finishedAt).toBeTruthy();
    });

    test("upsertTask merges patches into the existing record", () => {
        const task = store().startTask({ source: "canvas", kind: "video", nodeId: "node-9" });
        store().upsertTask({ id: task.id, upstreamTaskId: "upstream-123" });
        const saved = store().tasks.find((item) => item.id === task.id);
        expect(saved?.upstreamTaskId).toBe("upstream-123");
        expect(saved?.status).toBe("running");
        expect(store().tasks).toHaveLength(1);
    });

    test("keeps only the most recent 200 records", () => {
        let lastId = "";
        for (let index = 0; index < 205; index += 1) {
            lastId = store().startTask({ source: "canvas", kind: "image", promptSummary: `prompt ${index}` }).id;
        }
        expect(store().tasks).toHaveLength(200);
        expect(store().tasks[0]?.id).toBe(lastId);
    });

    test("clearFinished drops terminal records and keeps active ones", () => {
        const done = store().startTask({ source: "image-workbench", kind: "image", status: "queued" });
        const active = store().startTask({ source: "video-workbench", kind: "video", status: "queued" });
        store().finishTask(done.id, { status: "succeeded", successCount: 1 });
        store().clearFinished();
        expect(store().tasks.map((task) => task.id)).toEqual([active.id]);
    });
});
