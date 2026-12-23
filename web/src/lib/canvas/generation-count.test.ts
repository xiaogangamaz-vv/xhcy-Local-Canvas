// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { VIDEO_COUNT_MAX } from "./video-generation-params";
import { AUDIO_COUNT_MAX, GENERATION_COUNT_MAX, clampGenerationCount, generationCountMax } from "./generation-count";

describe("generation count 上限统一口径", () => {
    test("图/文 15、视频 VIDEO_COUNT_MAX、音频 4", () => {
        expect(GENERATION_COUNT_MAX).toBe(15);
        expect(generationCountMax("image")).toBe(15);
        expect(generationCountMax("text")).toBe(15);
        expect(generationCountMax("video")).toBe(VIDEO_COUNT_MAX);
        expect(generationCountMax("audio")).toBe(AUDIO_COUNT_MAX);
    });

    test("钳制与各入口同上限，非法回 1", () => {
        expect(clampGenerationCount(99, "image")).toBe(15);
        expect(clampGenerationCount(99, "audio")).toBe(4);
        expect(clampGenerationCount("12", "text")).toBe(12);
        expect(clampGenerationCount(0)).toBe(1);
        expect(clampGenerationCount("abc")).toBe(1);
    });
});
