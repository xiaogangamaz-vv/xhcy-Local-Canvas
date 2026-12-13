// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { pickVideoRecorderMime, planVideoCrop, recordCroppedVideo } from "./video-crop";

// Bun 异步拒绝断言用 track() 观察者模式，禁止 expect(p).rejects（会阻塞事件循环）。
function track<T>(promise: Promise<T>) {
    const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
    promise.then(
        (value) => Object.assign(state, { settled: true, value }),
        (error) => Object.assign(state, { settled: true, error }),
    );
    return state;
}

describe("planVideoCrop", () => {
    test("源矩形与偶数输出尺寸", () => {
        const plan = planVideoCrop({ x: 0.25, y: 0, width: 0.5, height: 1 }, 1280, 720, 1, 4, 10);
        expect(plan.source).toEqual({ x: 320, y: 0, width: 640, height: 720 });
        expect(plan.outputWidth % 2).toBe(0);
        expect(plan.startSec).toBe(1);
        expect(plan.endSec).toBe(4);
    });
    test("时间区间钳制在时长内且至少 0.1s", () => {
        const plan = planVideoCrop({ x: 0, y: 0, width: 1, height: 1 }, 100, 100, 9.99, 99, 10);
        expect(plan.endSec).toBe(10);
        expect(plan.endSec - plan.startSec).toBeGreaterThanOrEqual(0.099);
    });
    test("尺寸未知抛错显形", () => {
        expect(() => planVideoCrop({ x: 0, y: 0, width: 1, height: 1 }, 0, 0, 0, 1, 1)).toThrow("视频尺寸未知");
    });
});

describe("pickVideoRecorderMime", () => {
    test("按偏好选第一个支持的", () => {
        expect(pickVideoRecorderMime((mime) => mime === "video/webm")).toBe("video/webm");
        expect(pickVideoRecorderMime(() => false)).toBe("");
    });
});

describe("recordCroppedVideo", () => {
    test("无 MediaRecorder 环境拒绝且带原文", async () => {
        const plan = planVideoCrop({ x: 0, y: 0, width: 1, height: 1 }, 100, 100, 0, 1, 1);
        const tracked = track(recordCroppedVideo({ src: "blob:fake", plan }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(tracked.settled).toBe(true);
        expect(String((tracked.error as Error)?.message || tracked.error)).toContain("MediaRecorder");
    });
});
