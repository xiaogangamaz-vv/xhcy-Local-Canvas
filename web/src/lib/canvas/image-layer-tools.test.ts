// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { checkAlphaTransparency, checkLayerDecompositionInput, decideElementEditChain } from "./image-layer-tools";
import type { LayerDecompositionLayer } from "@/services/api/image-platform-compat";

describe("checkLayerDecompositionInput", () => {
    test("契约内输入放行", () => {
        expect(checkLayerDecompositionInput({ width: 1024, height: 1024, mimeType: "image/png", byteSize: 1024 }).ok).toBe(true);
        expect(checkLayerDecompositionInput({ width: 6000, height: 1000, mimeType: "image/jpeg" }).ok).toBe(true);
    });
    test("格式/像素/比例/体积逐项拦截说明", () => {
        expect(checkLayerDecompositionInput({ width: 1024, height: 1024, mimeType: "image/webp" })).toMatchObject({ ok: false, reason: "format" });
        expect(checkLayerDecompositionInput({ width: 256, height: 256, mimeType: "image/png" })).toMatchObject({ ok: false, reason: "pixels" });
        expect(checkLayerDecompositionInput({ width: 6000, height: 300, mimeType: "image/png" })).toMatchObject({ ok: false, reason: "ratio" });
        expect(checkLayerDecompositionInput({ width: 1024, height: 1024, mimeType: "image/png", byteSize: 31 * 1024 * 1024 })).toMatchObject({ ok: false, reason: "bytes" });
    });
});

describe("checkAlphaTransparency", () => {
    const pixels = (alphaAt: (index: number) => number) => {
        const data = new Uint8ClampedArray(100 * 100 * 4);
        for (let index = 0; index < 100 * 100; index += 1) {
            data[index * 4 + 3] = alphaAt(index);
        }
        return data;
    };
    test("全不透明 = 假透明，检出为无透明", () => {
        const result = checkAlphaTransparency(pixels(() => 255), 100, 100);
        expect(result.hasTransparency).toBe(false);
        expect(result.transparentRatio).toBe(0);
    });
    test("半数透明检出占比", () => {
        const result = checkAlphaTransparency(pixels((index) => (index < 5000 ? 0 : 255)), 100, 100);
        expect(result.hasTransparency).toBe(true);
        expect(result.transparentRatio).toBeCloseTo(0.5, 2);
    });
    test("非法输入不给假结论", () => {
        expect(checkAlphaTransparency(new Uint8ClampedArray(4), 100, 100).hasTransparency).toBe(false);
    });
});

describe("decideElementEditChain", () => {
    const layers: LayerDecompositionLayer[] = [
        { source: "base", zIndex: 0, isBase: true },
        { source: "cat", zIndex: 1, isBase: false, name: "猫", description: "orange cat" },
        { source: "text", zIndex: 2, isBase: false, name: "标题文字" },
    ];
    test("目标命中图层走图层链", () => {
        const decision = decideElementEditChain({ target: "猫", layers });
        expect(decision.route).toBe("layer");
        if (decision.route === "layer") expect(decision.layer.source).toBe("cat");
    });
    test("未命中回退预设并明示非真分割", () => {
        const decision = decideElementEditChain({ target: "狗", layers });
        expect(decision.route).toBe("preset-fallback");
        expect(decision.notice).toContain("非真分割");
    });
    test("分离失败回退并带原文", () => {
        const decision = decideElementEditChain({ target: "猫", layerError: "HTTP 400 param_not_supported" });
        expect(decision.route).toBe("preset-fallback");
        expect(decision.notice).toContain("param_not_supported");
        expect(decision.notice).toContain("非真分割");
    });
});
