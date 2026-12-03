// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { IMAGE_INFO_AUTO_SHOW_MIN_ZOOM, LOD_FAR_MAX_ZOOM, LOD_FAR_MIN_NODES, LOD_HYSTERESIS_ZOOM, LOD_PLACEHOLDER_MAX_ZOOM, LOD_PLACEHOLDER_MIN_NODES, resolveCanvasLodTier } from "./canvas-lod";

describe("resolveCanvasLodTier", () => {
    test("阈值常量与方案口径一致", () => {
        expect(LOD_FAR_MIN_NODES).toBe(30);
        expect(LOD_FAR_MAX_ZOOM).toBe(0.35);
        expect(LOD_PLACEHOLDER_MIN_NODES).toBe(60);
        expect(LOD_PLACEHOLDER_MAX_ZOOM).toBe(0.2);
        expect(LOD_HYSTERESIS_ZOOM).toBe(0.05);
        expect(IMAGE_INFO_AUTO_SHOW_MIN_ZOOM).toBe(0.5);
    });

    test("节点数或缩放任一不达标都保持完整档", () => {
        expect(resolveCanvasLodTier(29, 0.1, "full")).toBe("full");
        expect(resolveCanvasLodTier(100, 0.36, "full")).toBe("full");
        expect(resolveCanvasLodTier(0, 0.1, "full")).toBe("full");
    });

    test("达到远景档阈值进入远景档（边界含等号）", () => {
        expect(resolveCanvasLodTier(30, 0.35, "full")).toBe("far");
        expect(resolveCanvasLodTier(59, 0.21, "full")).toBe("far");
    });

    test("达到占位档阈值直接进入占位档（边界含等号）", () => {
        expect(resolveCanvasLodTier(60, 0.2, "full")).toBe("placeholder");
        expect(resolveCanvasLodTier(120, 0.1, "far")).toBe("placeholder");
    });

    test("远景档滞回：缩放略高于进档上限仍保持，超过出档上限才回完整档", () => {
        expect(resolveCanvasLodTier(40, 0.39, "far")).toBe("far");
        expect(resolveCanvasLodTier(40, 0.4, "far")).toBe("far");
        expect(resolveCanvasLodTier(40, 0.41, "far")).toBe("full");
    });

    test("占位档滞回：先保持占位，再退到远景，不直接跳完整档", () => {
        expect(resolveCanvasLodTier(80, 0.24, "placeholder")).toBe("placeholder");
        expect(resolveCanvasLodTier(80, 0.25, "placeholder")).toBe("placeholder");
        expect(resolveCanvasLodTier(80, 0.26, "placeholder")).toBe("far");
        expect(resolveCanvasLodTier(80, 0.45, "placeholder")).toBe("full");
    });

    test("节点数跌破下限时逐档退出（占位→远景→完整）", () => {
        expect(resolveCanvasLodTier(59, 0.15, "placeholder")).toBe("far");
        expect(resolveCanvasLodTier(29, 0.15, "far")).toBe("full");
        expect(resolveCanvasLodTier(29, 0.15, "placeholder")).toBe("full");
    });

    test("临界缩放小幅来回不横跳", () => {
        let tier = resolveCanvasLodTier(50, 0.34, "full");
        expect(tier).toBe("far");
        tier = resolveCanvasLodTier(50, 0.36, tier);
        expect(tier).toBe("far");
        tier = resolveCanvasLodTier(50, 0.34, tier);
        expect(tier).toBe("far");
        tier = resolveCanvasLodTier(50, 0.42, tier);
        expect(tier).toBe("full");
        tier = resolveCanvasLodTier(50, 0.36, tier);
        expect(tier).toBe("full");
    });
});
