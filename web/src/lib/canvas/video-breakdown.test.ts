// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    buildBreakdownMirrorShots,
    buildShotsFromCuts,
    detectCutTimes,
    formatTimecode,
    frameSignatureDifference,
    parseShotAnalysis,
    planSampleTimes,
    representativeTime,
    type FrameSignature,
} from "./video-breakdown";

/** 合成签名：整帧同一亮度值，便于精确控制帧间差分。 */
const sig = (time: number, value: number, length = 8): FrameSignature => ({ time, gray: new Uint8Array(length).fill(value) });

describe("frameSignatureDifference", () => {
    test("identical frames differ by 0, opposite frames by 1", () => {
        expect(frameSignatureDifference(sig(0, 100), sig(1, 100))).toBe(0);
        expect(frameSignatureDifference(sig(0, 0), sig(1, 255))).toBe(1);
        expect(frameSignatureDifference(sig(0, 0), sig(1, 51))).toBeCloseTo(0.2);
    });

    test("mismatched signature lengths count as maximal difference", () => {
        expect(frameSignatureDifference(sig(0, 0, 4), sig(1, 0, 8))).toBe(1);
    });
});

describe("planSampleTimes", () => {
    test("samples every interval strictly below duration, starting at 0", () => {
        expect(planSampleTimes(5.5, 1)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(planSampleTimes(5, 1)).toEqual([0, 1, 2, 3, 4]);
        expect(planSampleTimes(0.5, 1)).toEqual([0]);
    });

    test("invalid duration yields an empty plan", () => {
        expect(planSampleTimes(0)).toEqual([]);
        expect(planSampleTimes(-3)).toEqual([]);
        expect(planSampleTimes(Number.NaN)).toEqual([]);
    });
});

describe("detectCutTimes", () => {
    test("a hard brightness jump is a cut at the new sample's time", () => {
        const samples = [sig(0, 10), sig(1, 12), sig(2, 11), sig(3, 240), sig(4, 238)];
        expect(detectCutTimes(samples)).toEqual([3]);
    });

    test("gradual change across samples stays below the threshold and yields no cut", () => {
        const samples = [sig(0, 0), sig(1, 40), sig(2, 80), sig(3, 120), sig(4, 160)];
        expect(detectCutTimes(samples)).toEqual([]);
    });
});

describe("buildShotsFromCuts", () => {
    test("no cuts means a single shot spanning the whole video", () => {
        expect(buildShotsFromCuts(12, [])).toEqual([{ start: 0, end: 12, duration: 12 }]);
    });

    test("cuts split the timeline into measured spans", () => {
        expect(buildShotsFromCuts(20, [5, 12])).toEqual([
            { start: 0, end: 5, duration: 5 },
            { start: 5, end: 12, duration: 7 },
            { start: 12, end: 20, duration: 8 },
        ]);
    });

    test("a short middle segment merges into the previous shot", () => {
        expect(buildShotsFromCuts(20, [5, 6.2, 12], 2)).toEqual([
            { start: 0, end: 6.2, duration: 6.2 },
            { start: 6.2, end: 12, duration: 5.8 },
            { start: 12, end: 20, duration: 8 },
        ]);
    });

    test("a short first segment merges into the next shot (no previous exists)", () => {
        expect(buildShotsFromCuts(20, [1, 9], 2)).toEqual([
            { start: 0, end: 9, duration: 9 },
            { start: 9, end: 20, duration: 11 },
        ]);
    });

    test("a short tail merges into the previous shot", () => {
        expect(buildShotsFromCuts(20, [19], 2)).toEqual([{ start: 0, end: 20, duration: 20 }]);
    });

    test("consecutive short segments collapse into one shot", () => {
        expect(buildShotsFromCuts(3, [1, 2], 2)).toEqual([{ start: 0, end: 3, duration: 3 }]);
    });

    test("out-of-range and duplicate cuts are ignored", () => {
        expect(buildShotsFromCuts(10, [0, 5, 5, 10, 99])).toEqual([
            { start: 0, end: 5, duration: 5 },
            { start: 5, end: 10, duration: 5 },
        ]);
        expect(buildShotsFromCuts(0, [1])).toEqual([]);
    });
});

describe("representativeTime / formatTimecode", () => {
    test("representative frame sits at the shot midpoint", () => {
        expect(representativeTime({ start: 4, end: 10, duration: 6 })).toBe(7);
    });

    test("timecode renders m:ss.d without ever showing 60.0 seconds", () => {
        expect(formatTimecode(0)).toBe("0:00.0");
        expect(formatTimecode(65.25)).toBe("1:05.3");
        expect(formatTimecode(59.97)).toBe("1:00.0");
        expect(formatTimecode(600)).toBe("10:00.0");
    });
});

describe("parseShotAnalysis", () => {
    test("parses a clean JSON object", () => {
        expect(parseShotAnalysis('{"shotSize":"特写","summary":"女子回头望向镜头","composition":"主体居中"}')).toEqual({ shotSize: "特写", summary: "女子回头望向镜头", composition: "主体居中" });
    });

    test("tolerates code fences and surrounding prose", () => {
        expect(parseShotAnalysis('好的，结果如下：\n```json\n{"shotSize":"远景","summary":"古镇全景"}\n```')).toEqual({ shotSize: "远景", summary: "古镇全景", composition: undefined });
    });

    test("non-JSON or field-less answers return null so the caller can flag the shot", () => {
        expect(parseShotAnalysis("这一镜是特写")).toBeNull();
        expect(parseShotAnalysis('{"foo":1}')).toBeNull();
        expect(parseShotAnalysis("")).toBeNull();
    });
});

describe("buildBreakdownMirrorShots", () => {
    test("keeps measured durations untouched (clamping is the postprocess layer's job) and titles from summaries", () => {
        const shots = buildBreakdownMirrorShots([
            { start: 0, end: 2.4, duration: 2.4, shotSize: "特写", summary: "手机壳特写" },
            { start: 2.4, end: 24, duration: 21.6, shotSize: "远景", summary: "街道全景" },
            { start: 24, end: 30, duration: 6, analysisError: "boom" },
        ]);
        expect(shots[0]).toMatchObject({ no: 1, title: "手机壳特写", shotSize: "特写", duration: 2.4, state: "draft" });
        expect(shots[1].duration).toBe(21.6);
        // 分析失败的镜头照样能落稿：标题留空（面板显示未命名），不因单镜失败整单作废。
        expect(shots[2]).toMatchObject({ no: 3, title: undefined, duration: 6 });
    });
});
