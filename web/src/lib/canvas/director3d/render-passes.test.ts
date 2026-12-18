// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { depthRangeForBounds, depthToLineArt, linearDepthGray } from "./render-passes";

describe("linear depth range", () => {
    test("bounds in front of camera give tight near/far with margin", () => {
        // 相机在 (0,1.6,8) 朝 -z 看，场景盒 z∈[-2,2]：距离 6–10 米。
        const [near, far] = depthRangeForBounds([0, 1.6, 8], [0, 0, -1], [-3, 0, -2], [3, 3, 2]);
        expect(near).toBeCloseTo(5.5);
        expect(far).toBeCloseTo(11);
    });

    test("degenerate or behind-camera bounds fall back instead of NaN range", () => {
        expect(depthRangeForBounds([0, 0, 0], [0, 0, 0], [-1, 0, -1], [1, 1, 1])).toEqual([0.1, 60]);
        expect(depthRangeForBounds([0, 0, 0], [0, 0, -1], [-1, 0, 5], [1, 1, 9])).toEqual([0.1, 60]);
    });

    test("linear gray spreads mid distances instead of compressing to white", () => {
        // 旧 BasicDepthPacking（near=0.1/far=300）下 5m≈250、10m≈253 几乎同色；
        // 线性归一 [5.5,11] 下两者必须明显可分，深度参考才有结构信息。
        expect(linearDepthGray(5.5, 5.5, 11)).toBe(255);
        expect(linearDepthGray(11, 5.5, 11)).toBe(0);
        expect(linearDepthGray(6, 5.5, 11) - linearDepthGray(10, 5.5, 11)).toBeGreaterThan(150);
        expect(linearDepthGray(100, 5.5, 11)).toBe(0);
        expect(linearDepthGray(0, 5.5, 11)).toBe(255);
    });
});

describe("depth+normal line art", () => {
    const width = 8;
    const height = 8;
    const flatDepth = new Uint8ClampedArray(width * height * 4).fill(200);

    test("flat depth and flat normal give blank line art", () => {
        const flatNormal = new Uint8ClampedArray(width * height * 4).fill(128);
        const line = depthToLineArt(flatDepth, width, height, 24, flatNormal);
        expect([...line].every((value) => value === 255)).toBe(true);
    });

    test("normal discontinuity at equal depth still produces a structure line", () => {
        // 同深度两面交界：深度全平，法线 x 通道阶跃——旧深度-only 线稿出不了这条线。
        const normal = new Uint8ClampedArray(width * height * 4);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const index = (y * width + x) * 4;
                normal[index] = x < 4 ? 40 : 215;
                normal[index + 1] = 128;
                normal[index + 2] = 200;
                normal[index + 3] = 255;
            }
        }
        const depthOnly = depthToLineArt(flatDepth, width, height);
        expect([...depthOnly].every((value) => value === 255)).toBe(true);
        const combined = depthToLineArt(flatDepth, width, height, 24, normal);
        const blackAt = (x: number, y: number) => combined[(y * width + x) * 4] === 0;
        expect(blackAt(3, 4) || blackAt(4, 4)).toBe(true);
        expect(blackAt(0, 4)).toBe(false);
        expect(blackAt(7, 4)).toBe(false);
    });
});
