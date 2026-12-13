// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { imageLogToHistoryEntry, mergeGenerationHistory, taskToHistoryEntry, videoLogToHistoryEntry } from "./generation-history";
import type { GenerationTaskRecord } from "@/stores/use-generation-task-store";

const task = (patch: Partial<GenerationTaskRecord>): GenerationTaskRecord => ({
    id: "task-1",
    clientOperationId: "op-1",
    attemptGroupId: "group-1",
    source: "canvas",
    kind: "image",
    status: "succeeded",
    createdAt: "2026-12-03T10:00:00.000Z",
    updatedAt: "2026-12-03T10:01:00.000Z",
    ...patch,
});

describe("workbench log mapping", () => {
    test("image logs map success/failed and carry counts + taskRecordId", () => {
        const entry = imageLogToHistoryEntry({ id: "log-1", createdAt: 1764756000000, prompt: "一只猫", model: "m1", status: "success", successCount: 2, failCount: 0, taskRecordId: "task-9" });
        expect(entry?.status).toBe("succeeded");
        expect(entry?.source).toBe("image-workbench");
        expect(entry?.successCount).toBe(2);
        expect(entry?.taskRecordId).toBe("task-9");
        expect(imageLogToHistoryEntry({ id: "log-2", createdAt: 1764756000000, status: "failed" })?.status).toBe("failed");
    });

    test("video pending maps to unknown (submitted, result not fetched), never to success/failure", () => {
        const entry = videoLogToHistoryEntry({ id: "vlog-1", createdAt: 1764756000000, prompt: "镜头", status: "pending", error: undefined });
        expect(entry?.status).toBe("unknown");
        expect(entry?.kind).toBe("video");
        expect(videoLogToHistoryEntry({ id: "vlog-2", createdAt: 1764756000000, status: "failed", error: "上游超时" })?.error).toBe("上游超时");
    });

    test("malformed entries are skipped, not thrown", () => {
        expect(imageLogToHistoryEntry(null)).toBeNull();
        expect(imageLogToHistoryEntry({ createdAt: 1764756000000, status: "success" })).toBeNull();
        expect(imageLogToHistoryEntry({ id: "x", createdAt: "昨天", status: "success" })).toBeNull();
        expect(videoLogToHistoryEntry({ id: "x", createdAt: 1764756000000, status: "weird" })).toBeNull();
    });
});

describe("mergeGenerationHistory", () => {
    test("dedupes a stamped workbench log against its task record and sorts newest first", () => {
        const tasks = [task({ id: "task-9", createdAt: "2026-12-03T10:00:00.000Z" }), task({ id: "task-2", createdAt: "2026-12-03T09:00:00.000Z", status: "failed" })];
        const stamped = imageLogToHistoryEntry({ id: "log-1", createdAt: Date.parse("2026-12-03T10:00:00.000Z"), status: "success", taskRecordId: "task-9" })!;
        const unstamped = imageLogToHistoryEntry({ id: "log-2", createdAt: Date.parse("2026-12-03T11:00:00.000Z"), status: "success" })!;
        const merged = mergeGenerationHistory(tasks, [stamped, unstamped]);
        expect(merged.map((entry) => entry.id)).toEqual(["log-2", "task-9", "task-2"]);
        expect(merged.filter((entry) => entry.id === "task-9")).toHaveLength(1);
    });

    test("task status mapping keeps submission_unknown as unknown", () => {
        expect(taskToHistoryEntry(task({ status: "submission_unknown" })).status).toBe("unknown");
        expect(taskToHistoryEntry(task({ status: "cancelled" })).status).toBe("failed");
    });
});

describe("history detail fields (#16)", () => {
    test("image log carries generation duration and first-image preview", () => {
        const entry = imageLogToHistoryEntry({
            id: "log-3",
            createdAt: 1764756000000,
            status: "success",
            durationMs: 42000,
            images: [{ id: "i1", dataUrl: "blob:img", storageKey: "image:k1" }],
        });
        expect(entry?.durationMs).toBe(42000);
        expect(entry?.preview).toEqual({ kind: "image", url: "blob:img", storageKey: "image:k1" });
    });

    test("video log carries duration and video preview; missing media stays undefined, never invented", () => {
        const entry = videoLogToHistoryEntry({ id: "vlog-3", createdAt: 1764756000000, status: "success", durationMs: 90000, video: { url: "blob:v", storageKey: "video:k1" } });
        expect(entry?.durationMs).toBe(90000);
        expect(entry?.preview).toEqual({ kind: "video", url: "blob:v", storageKey: "video:k1" });
        const bare = videoLogToHistoryEntry({ id: "vlog-4", createdAt: 1764756000000, status: "failed", error: "x" });
        expect(bare?.preview).toBeUndefined();
        expect(bare?.durationMs).toBeUndefined();
    });

    test("task entry derives duration from createdAt to finishedAt only when both are sane", () => {
        expect(taskToHistoryEntry(task({ finishedAt: "2026-12-03T10:01:30.000Z" })).durationMs).toBe(90000);
        expect(taskToHistoryEntry(task({})).durationMs).toBeUndefined();
        expect(taskToHistoryEntry(task({ finishedAt: "2026-12-03T09:00:00.000Z" })).durationMs).toBeUndefined();
    });
});
