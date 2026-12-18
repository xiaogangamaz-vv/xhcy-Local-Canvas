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

import { maskStrokeBounds, planMaskFeed } from "./mask-strokes";

describe("planMaskFeed 蒙版喂入判定", () => {
    const strokes = [{ mode: "paint" as const, size: 40, points: [{ x: 10, y: 10 }, { x: 50, y: 30 }] }];
    const base = { strokes, sourceType: "image", sourceTitle: "原图", targetType: "config" };

    test("支持蒙版的编辑链放行，提示词指明标注区域", () => {
        const plan = planMaskFeed({ ...base, mode: "image", model: "gpt-image-2" });
        expect(plan.ok).toBe(true);
        if (plan.ok) expect(plan.promptNote).toContain("蓝色半透明");
    });

    test("不支持情形逐项拦截带原因，不静默丢弃", () => {
        expect(planMaskFeed({ ...base, strokes: [] })).toMatchObject({ ok: false, reason: "no-strokes" });
        expect(planMaskFeed({ ...base, sourceType: "video" })).toMatchObject({ ok: false, reason: "source-not-image" });
        expect(planMaskFeed({ ...base, targetType: "video" })).toMatchObject({ ok: false, reason: "target-not-image-edit" });
        expect(planMaskFeed({ ...base, mode: "video" })).toMatchObject({ ok: false, reason: "mode-not-image" });
        const blocked = planMaskFeed({ ...base, mode: "video" });
        if (!blocked.ok) expect(blocked.message).toContain("未丢弃");
    });

    test("模型上限未核不拦截；包围盒含笔刷半径", () => {
        expect(planMaskFeed({ ...base, model: "unknown-model" }).ok).toBe(true);
        expect(maskStrokeBounds(strokes)).toEqual({ x: -10, y: -10, width: 80, height: 60 });
        expect(maskStrokeBounds([])).toBeNull();
    });
});
