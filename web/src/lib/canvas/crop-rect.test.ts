// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { cropPixelRect, fitCropToRatio, moveCrop, resizeCrop } from "./crop-rect";

describe("crop-rect", () => {
    test("moveCrop 钳制在画面内", () => {
        expect(moveCrop({ x: 0.1, y: 0.1, width: 0.5, height: 0.5 }, 1, -1)).toEqual({ x: 0.5, y: 0, width: 0.5, height: 0.5 });
    });
    test("resizeCrop 自由比例有最小尺寸", () => {
        const next = resizeCrop({ x: 0.1, y: 0.1, width: 0.5, height: 0.5 }, -0.49, -0.49, "se", null, { width: 100, height: 100 });
        expect(next.width).toBeCloseTo(0.06);
        expect(next.height).toBeCloseTo(0.06);
    });
    test("resizeCrop 固定比例保持宽高比（像素口径）", () => {
        const next = resizeCrop({ x: 0, y: 0, width: 0.5, height: 0.5 }, 0.2, 0, "e", 16 / 9, { width: 1600, height: 900 });
        expect((next.width * 1600) / (next.height * 900)).toBeCloseTo(16 / 9, 5);
    });
    test("fitCropToRatio 居中收缩", () => {
        const next = fitCropToRatio({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, 1, { width: 200, height: 100 });
        expect(next.width * 200).toBeCloseTo(next.height * 100, 5);
        expect(next.x).toBeGreaterThanOrEqual(0);
        expect(next.y).toBeGreaterThanOrEqual(0);
    });
    test("cropPixelRect 钳制与至少 1px", () => {
        expect(cropPixelRect({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 }, 100, 80)).toEqual({ x: 50, y: 40, width: 50, height: 40 });
        expect(cropPixelRect({ x: 0.99, y: 0.99, width: 0.5, height: 0.5 }, 100, 80).width).toBe(1);
    });
});
