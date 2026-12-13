// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { frameCaptureTime } from "./canvas-video-frame";

describe("frameCaptureTime", () => {
    test("首帧恒为 0", () => {
        expect(frameCaptureTime("first", 42, 120)).toBe(0);
    });
    test("尾帧取结尾前 1ms", () => {
        expect(frameCaptureTime("last", 0, 120)).toBeCloseTo(119.999);
    });
    test("当前帧钳制在 [0, 结尾前 1ms]", () => {
        expect(frameCaptureTime("current", 42, 120)).toBe(42);
        expect(frameCaptureTime("current", 999, 120)).toBeCloseTo(119.999);
        expect(frameCaptureTime("current", -5, 120)).toBe(0);
        expect(frameCaptureTime("current", Number.NaN, 120)).toBe(0);
    });
    test("duration 未知时只保证非负", () => {
        expect(frameCaptureTime("current", 42, Number.NaN)).toBe(42);
        expect(frameCaptureTime("last", 42, Number.NaN)).toBe(42);
        expect(frameCaptureTime("current", -1, 0)).toBe(0);
    });
});
