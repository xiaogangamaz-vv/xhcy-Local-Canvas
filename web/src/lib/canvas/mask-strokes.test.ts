// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { sanitizeMaskStrokes } from "./mask-strokes";

describe("sanitizeMaskStrokes", () => {
    test("合法笔触原样保留（可编辑恢复）", () => {
        const strokes = [{ mode: "paint", size: 40, points: [{ x: 1, y: 2 }] }];
        expect(sanitizeMaskStrokes(strokes)).toEqual(strokes);
    });
    test("损坏条目剔除", () => {
        expect(sanitizeMaskStrokes(null)).toEqual([]);
        expect(sanitizeMaskStrokes([{ mode: "x", size: 1, points: [{ x: 0, y: 0 }] }, { mode: "erase", size: -1, points: [{ x: 0, y: 0 }] }, { mode: "paint", size: 10, points: [{ x: Number.NaN, y: 0 }] }])).toEqual([]);
    });
});
