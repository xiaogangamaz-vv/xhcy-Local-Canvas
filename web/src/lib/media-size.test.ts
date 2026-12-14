// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { computeMediaSize, imageBackgroundConfigValue, imageBackgroundMode, imageSizePresets, inferMediaRatio, inferMediaScale, mediaRatioOptions, parsePixelSize, videoRatioOptions } from "./media-size";

const ratioValues = mediaRatioOptions.filter((item) => item.value !== "auto").map((item) => item.value);
const allBoxes = Object.entries(imageSizePresets).flatMap(([scale, ratios]) => Object.entries(ratios).map(([ratio, box]) => ({ scale, ratio, box })));

describe("mediaRatioOptions / imageSizePresets 三处一致", () => {
    test("每个非 auto 比例在每个分辨率档都有像素框，且无多余框", () => {
        for (const scale of ["1k", "2k", "4k"]) {
            expect(Object.keys(imageSizePresets[scale]).sort()).toEqual([...ratioValues].sort());
        }
    });

    test("全部像素框互不重复（platformAspectParams 靠框反查档位，重复会串档）", () => {
        const boxes = allBoxes.map((item) => item.box);
        expect(new Set(boxes).size).toBe(boxes.length);
    });

    test("每框宽高均为 16 的倍数，且落在生图尺寸闸门内（长边≤3840、长宽比≤3、总像素 655360–8294400）", () => {
        for (const { box } of allBoxes) {
            const pixels = parsePixelSize(box);
            expect(pixels).not.toBeNull();
            const { width, height } = pixels!;
            expect(width % 16).toBe(0);
            expect(height % 16).toBe(0);
            expect(Math.max(width, height)).toBeLessThanOrEqual(3840);
            expect(Math.max(width, height) / Math.min(width, height)).toBeLessThanOrEqual(3);
            expect(width * height).toBeGreaterThanOrEqual(655360);
            expect(width * height).toBeLessThanOrEqual(8294400);
        }
    });

    test("每框实际比例与所标比例偏差不超过 1%", () => {
        for (const { ratio, box } of allBoxes) {
            const option = mediaRatioOptions.find((item) => item.value === ratio)!;
            const pixels = parsePixelSize(box)!;
            const expected = option.width / option.height;
            expect(Math.abs(pixels.width / pixels.height - expected) / expected).toBeLessThanOrEqual(0.01);
        }
    });

    test("新增 4:5 / 5:4 三档像素框为精确比例", () => {
        expect(computeMediaSize("1k", "4:5")).toBe("1024x1280");
        expect(computeMediaSize("2k", "4:5")).toBe("1600x2000");
        expect(computeMediaSize("4k", "4:5")).toBe("2560x3200");
        expect(computeMediaSize("1k", "5:4")).toBe("1280x1024");
        expect(computeMediaSize("2k", "5:4")).toBe("2000x1600");
        expect(computeMediaSize("4k", "5:4")).toBe("3200x2560");
    });

    test("新框反查档位与比例不串档", () => {
        expect(inferMediaScale("1600x2000")).toBe("2k");
        expect(inferMediaRatio("1600x2000")).toBe("4:5");
        expect(inferMediaRatio("3200x2560")).toBe("5:4");
        expect(inferMediaRatio("1024x1280")).toBe("4:5");
        expect(inferMediaScale("2560x3200")).toBe("4k");
    });

    test("auto 与分辨率自动口径不变", () => {
        expect(computeMediaSize("1k", "auto")).toBe("auto");
        expect(computeMediaSize("auto", "4:5")).toBe("4:5");
    });

    test("videoRatioOptions 语义未被图片比例改动波及", () => {
        expect(videoRatioOptions.map((item) => item.value)).toEqual(["1:1", "3:4", "4:3", "16:9", "9:16", "21:9", "auto"]);
    });
});

describe("背景保留档等价关系", () => {
    test("保留 = 不下发 background（空串），与既有 auto/默认语义等价，不新造上游值", () => {
        expect(imageBackgroundConfigValue("keep")).toBe("");
        expect(imageBackgroundConfigValue("transparent")).toBe("transparent");
    });

    test("只有 transparent 被识别为透明档，其余（空/auto/opaque/未知）都归保留档", () => {
        expect(imageBackgroundMode("transparent")).toBe("transparent");
        expect(imageBackgroundMode("")).toBe("keep");
        expect(imageBackgroundMode(undefined)).toBe("keep");
        expect(imageBackgroundMode("auto")).toBe("keep");
        expect(imageBackgroundMode("opaque")).toBe("keep");
    });
});
