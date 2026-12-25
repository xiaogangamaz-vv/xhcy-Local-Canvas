// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import type { GenerationTaskRecord } from "@/stores/use-generation-task-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { planVideoRecovery, recoveryAction, summarizeRecovery } from "./video-recovery";

const task = (patch: Partial<GenerationTaskRecord>): GenerationTaskRecord => ({
    id: "t", clientOperationId: "op", attemptGroupId: "g", source: "canvas", kind: "video",
    status: "running", createdAt: "2026-12-25T00:00:00Z", updatedAt: "2026-12-25T00:00:00Z", ...patch,
});
const node = (patch: Partial<CanvasNodeData>): CanvasNodeData => ({
    id: "v1", type: CanvasNodeType.Video, title: "镜1", position: { x: 0, y: 0 }, width: 340, height: 220, metadata: {}, ...patch,
} as CanvasNodeData);

describe("recoveryAction", () => {
    test("plan table", () => {
        expect(recoveryAction({ stored: false, cancelled: false, submitted: true, upstreamTaskId: "u2" })).toBe("poll");
        expect(recoveryAction({ stored: false, cancelled: false, submitted: true })).toBe("verify");
        expect(recoveryAction({ stored: false, cancelled: false, submitted: false })).toBe("not-sent");
        expect(recoveryAction({ stored: true, cancelled: false, submitted: true, upstreamTaskId: "u" })).toBe("reconcile");
        expect(recoveryAction({ stored: true, cancelled: true, submitted: true })).toBe("cancelled");
        expect(recoveryAction({ stored: false, cancelled: false, submitted: true, upstreamTaskId: "u", failed: true })).toBe("failed");
    });
});

describe("planVideoRecovery", () => {
    test("主版本已成功、第二版有上游 ID、第三版未提交：只查第二版", () => {
        const n = node({ metadata: { status: "success", content: "blob:a", storageKey: "video:a", primaryVideoId: "s1", videos: [
            { id: "s1", status: "success", content: "blob:a", storageKey: "video:a" },
            { id: "s2", status: "loading", content: "", videoTaskId: "u2" },
            { id: "s3", status: "loading", content: "" },
        ] } });
        const tasks = [
            task({ id: "t1", nodeId: "v1", slotId: "s1", status: "succeeded", storageKey: "video:a" }),
            task({ id: "t2", nodeId: "v1", slotId: "s2", status: "running", upstreamTaskId: "u2", boardNodeId: "board", shotId: "shot-1", channelId: "relay" }),
            task({ id: "t3", nodeId: "v1", slotId: "s3", status: "queued" }),
        ];
        const plan = planVideoRecovery([n], tasks, { projectId: "p1" });
        expect(plan.map((e) => [e.slotId, e.action])).toEqual([["s1", "reconcile"], ["s2", "poll"], ["s3", "not-sent"]]);
        expect(plan[1]).toMatchObject({ upstreamTaskId: "u2", boardNodeId: "board", shotId: "shot-1", channelId: "relay" });
        expect(summarizeRecovery(plan)).toEqual({ reconcile: 1, poll: 1, verify: 0, "not-sent": 1, cancelled: 0, failed: 0 });
    });

    test("单视频已受理照常续查；已发无 ID 待核实；取消不采纳；终态失败不轮询", () => {
        const single = node({ id: "v-single", metadata: { status: "loading", content: "", videoTaskId: "u1", taskId: "ta" } });
        const unknown = node({ id: "v-unknown", metadata: { status: "loading", content: "", taskId: "tb" } });
        const cancelled = node({ id: "v-cancel", metadata: { status: "loading", content: "", videoTaskId: "u3", taskId: "tc" } });
        const failed = node({ id: "v-fail", metadata: { status: "error", content: "", videoTaskId: "u4", taskId: "td" } });
        const tasks = [
            task({ id: "ta", nodeId: "v-single", status: "running", upstreamTaskId: "u1" }),
            task({ id: "tb", nodeId: "v-unknown", status: "submission_unknown" }),
            task({ id: "tc", nodeId: "v-cancel", status: "cancelled", upstreamTaskId: "u3" }),
            task({ id: "td", nodeId: "v-fail", status: "failed", upstreamTaskId: "u4" }),
        ];
        expect(planVideoRecovery([single, unknown, cancelled, failed], tasks).map((e) => e.action)).toEqual(["poll", "verify", "cancelled", "failed"]);
    });

    test("同一上游 ID 只续查一次；其他项目任务不串入", () => {
        const n = node({ metadata: { status: "loading", content: "", primaryVideoId: "s1", videos: [
            { id: "s1", status: "loading", content: "", videoTaskId: "u-dup" },
            { id: "s2", status: "loading", content: "", videoTaskId: "u-dup" },
        ] } });
        const plan = planVideoRecovery([n], [task({ id: "tx", nodeId: "v1", slotId: "s1", projectId: "other", upstreamTaskId: "u-dup" })], { projectId: "p1" });
        expect(plan.map((e) => e.action)).toEqual(["poll", "verify"]);
        expect(plan[0].taskId).toBeUndefined();
    });

    test("stored 以实际可读集合为准：storageKey 在但文件缺失不算 reconcile", () => {
        const n = node({ metadata: { status: "success", content: "blob:dead", storageKey: "video:gone", primaryVideoId: "s1", videos: [
            { id: "s1", status: "success", content: "blob:dead", storageKey: "video:gone", videoTaskId: "u9" },
        ] } });
        const plan = planVideoRecovery([n], [], { storedStorageKeys: new Set() });
        expect(plan[0].action).toBe("poll");
    });
});
