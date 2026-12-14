// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    isIdentityTransform,
    isQuarterTurn,
    normalizeAngle,
    normalizeTransform,
    rotateTransformBy,
    rotatedBounds,
    transformDrawParams,
    transformPreviewCss,
} from "./image-transform";

describe("image-transform", () => {
    test("角度归一化到 (-180, 180]", () => {
        expect(normalizeAngle(0)).toBe(0);
        expect(normalizeAngle(90)).toBe(90);
        expect(normalizeAngle(270)).toBe(-90);
        expect(normalizeAngle(-270)).toBe(90);
        expect(normalizeAngle(360)).toBe(0);
        expect(normalizeAngle(180)).toBe(180);
        expect(normalizeAngle(-180)).toBe(180);
        expect(normalizeAngle(Number.NaN)).toBe(0);
    });

    test("90° 倍数精确换边、180° 不变", () => {
        expect(rotatedBounds(400, 300, 90)).toEqual({ width: 300, height: 400 });
        expect(rotatedBounds(400, 300, -90)).toEqual({ width: 300, height: 400 });
        expect(rotatedBounds(400, 300, 180)).toEqual({ width: 400, height: 300 });
        expect(rotatedBounds(400, 300, 0)).toEqual({ width: 400, height: 300 });
        expect(isQuarterTurn(270)).toBe(true);
        expect(isQuarterTurn(45)).toBe(false);
    });

    test("任意角度包围盒扩容且向上取整不裁边", () => {
        const bounds = rotatedBounds(400, 300, 30);
        // 400*cos30+300*sin30=496.41→497；400*sin30+300*cos30=459.81→460
        expect(bounds).toEqual({ width: 497, height: 460 });
        expect(rotatedBounds(100, 100, 45)).toEqual({ width: 142, height: 142 });
        expect(rotatedBounds(400, 300, -30)).toEqual(bounds);
    });

    test("绘制参数：居中、镜像符号、旋转弧度", () => {
        const params = transformDrawParams(400, 300, { angle: 90, flipX: true, flipY: false });
        expect(params.outputWidth).toBe(300);
        expect(params.outputHeight).toBe(400);
        expect(params.translateX).toBe(150);
        expect(params.translateY).toBe(200);
        expect(params.rotationRad).toBeCloseTo(Math.PI / 2);
        expect(params.scaleX).toBe(-1);
        expect(params.scaleY).toBe(1);
        expect(params.drawX).toBe(-200);
        expect(params.drawY).toBe(-150);
    });

    test("90° 左/右旋转累加并归一化", () => {
        const start = { angle: 170, flipX: false, flipY: true };
        expect(rotateTransformBy(start, 90)).toEqual({ angle: -100, flipX: false, flipY: true });
        expect(rotateTransformBy(start, -90).angle).toBe(80);
    });

    test("归一化与恒等判断、预览 CSS 与导出同序", () => {
        expect(normalizeTransform({ angle: 450 })).toEqual({ angle: 90, flipX: false, flipY: false });
        expect(isIdentityTransform({ angle: 360, flipX: false, flipY: false })).toBe(true);
        expect(isIdentityTransform({ angle: 0, flipX: true, flipY: false })).toBe(false);
        expect(transformPreviewCss({ angle: 30, flipX: true, flipY: false })).toBe("rotate(30deg) scale(-1, 1)");
    });
});
