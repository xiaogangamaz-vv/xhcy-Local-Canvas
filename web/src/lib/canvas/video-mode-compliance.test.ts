// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { evaluateVideoModeCompliance } from "./video-mode-compliance";

describe("video-mode-compliance 视频模式差额", () => {
    test("首尾帧超 2 张自动改道并报差额", () => {
        expect(evaluateVideoModeCompliance({ mode: "frames", imageCount: 5 })).toEqual({
            kind: "auto-switch-reference",
            selectedMode: "frames",
            effectiveMode: "reference",
            imageCount: 5,
            excess: 3,
            attention: true,
        });
    });

    test("首尾帧 1 张/0 张与参考模式语义差额", () => {
        expect(evaluateVideoModeCompliance({ mode: "frames", imageCount: 1 })?.kind).toBe("first-frame-only");
        expect(evaluateVideoModeCompliance({ mode: "frames", imageCount: 0 })?.kind).toBe("text-to-video");
        expect(evaluateVideoModeCompliance({ mode: "reference", imageCount: 2 })?.kind).toBe("reference-not-frames");
        expect(evaluateVideoModeCompliance({ mode: "reference", imageCount: 4 })).toBeNull();
        expect(evaluateVideoModeCompliance({ mode: "frames", imageCount: 2 })).toBeNull();
        expect(evaluateVideoModeCompliance({ mode: undefined, imageCount: 3 })?.excess).toBe(1);
    });
});
