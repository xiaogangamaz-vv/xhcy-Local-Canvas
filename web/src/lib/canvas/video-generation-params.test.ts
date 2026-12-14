// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { VIDEO_CHANNEL_SUPPORT, clampVideoCount, planParallelVideoGeneration } from "./video-generation-params";

describe("渠道支持结论", () => {
    test("单请求多条与独立画质档不支持，分辨率档支持", () => {
        expect(VIDEO_CHANNEL_SUPPORT.countSingleRequest).toBe(false);
        expect(VIDEO_CHANNEL_SUPPORT.qualityTier).toBe(false);
        expect(VIDEO_CHANNEL_SUPPORT.resolution).toBe(true);
    });
});

describe("clampVideoCount", () => {
    test("钳制在 1–4，非法值回 1", () => {
        expect(clampVideoCount(1)).toBe(1);
        expect(clampVideoCount(4)).toBe(4);
        expect(clampVideoCount(9)).toBe(4);
        expect(clampVideoCount(0)).toBe(1);
        expect(clampVideoCount("3")).toBe(3);
        expect(clampVideoCount("abc")).toBe(1);
        expect(clampVideoCount(undefined)).toBe(1);
    });
});

describe("planParallelVideoGeneration", () => {
    test("数量 4：4 个独立任务，并发上限内 3 个、排队 1 个", () => {
        const plan = planParallelVideoGeneration(4);
        expect(plan.count).toBe(4);
        expect(plan.taskCount).toBe(4);
        expect(plan.maxConcurrent).toBe(3);
        expect(plan.queuedCount).toBe(1);
        expect(plan.seeds).toEqual([undefined, undefined, undefined, undefined]);
    });
    test("数量 2 不排队；超上限先钳制", () => {
        expect(planParallelVideoGeneration(2).queuedCount).toBe(0);
        expect(planParallelVideoGeneration(99).count).toBe(4);
    });
    test("设了整数 seed 时逐任务错开，未设或非法不带 seed", () => {
        expect(planParallelVideoGeneration(3, "42").seeds).toEqual(["42", "43", "44"]);
        expect(planParallelVideoGeneration(2, "").seeds).toEqual([undefined, undefined]);
        expect(planParallelVideoGeneration(2, "abc").seeds).toEqual([undefined, undefined]);
    });
});
