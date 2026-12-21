// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { declaredReferenceLimit, evaluateReferenceLimit } from "./reference-limit";

describe("declaredReferenceLimit · 已核上限表", () => {
    test("gpt-image 家族上限 16", () => {
        for (const model of ["gpt-image-2", "gpt-image-2.5", "gpt-image-2.5-flare", "gpt-image-2.5-sunburst", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst", "gpt-image-2-vip"]) {
            expect(declaredReferenceLimit(model)).toBe(16);
        }
    });

    test("nano-banana-2 / gemini-nano-banana-2.1 上限 14，seedream-v5.5 上限 10", () => {
        expect(declaredReferenceLimit("nano-banana-2")).toBe(14);
        expect(declaredReferenceLimit("gemini-nano-banana-2.1")).toBe(14);
        expect(declaredReferenceLimit("seedream-v5.5")).toBe(10);
        // 2026-12-21 文案口径未核实：seedream-v5-flash/pro 文案原文最多 10 张。
        expect(declaredReferenceLimit("seedream-v5-flash")).toBe(10);
        expect(declaredReferenceLimit("seedream-v5-pro")).toBe(10);
    });

    test("来源冲突/未核模型返回 undefined，不拦截", () => {
        for (const model of ["nano-banana-pro", "nano-banana-fast", "gemini-2.5-flash-image", "gemini-nano-banana-3", "grok-imagine-image-2.0", "flux-1", "gpt-image-2.7", ""]) {
            expect(declaredReferenceLimit(model)).toBeUndefined();
        }
        expect(declaredReferenceLimit(undefined)).toBeUndefined();
        expect(declaredReferenceLimit(null)).toBeUndefined();
    });

    test("渠道编码形态剥前缀，大小写与首尾空白不敏感", () => {
        expect(declaredReferenceLimit("default::gpt-image-2")).toBe(16);
        expect(declaredReferenceLimit("xhcy::Seedream-V5.5")).toBe(10);
        expect(declaredReferenceLimit("  nano-banana-2  ")).toBe(14);
        expect(declaredReferenceLimit("default::nano-banana-pro")).toBeUndefined();
    });
});

describe("evaluateReferenceLimit", () => {
    test("参考数未超上限为 ok，恰好等于上限也 ok", () => {
        expect(evaluateReferenceLimit({ model: "seedream-v5.5", referenceCount: 3 })).toEqual({ status: "ok", limit: 10, switchCandidates: [] });
        expect(evaluateReferenceLimit({ model: "seedream-v5.5", referenceCount: 10 }).status).toBe("ok");
        expect(evaluateReferenceLimit({ model: "gpt-image-2", referenceCount: 0 }).status).toBe("ok");
    });

    test("超限为 over 并给出超出张数", () => {
        expect(evaluateReferenceLimit({ model: "seedream-v5.5", referenceCount: 13 })).toEqual({ status: "over", limit: 10, excess: 3, switchCandidates: [] });
    });

    test("seedream-v5-flash 参考 11 张为 over（文案口径上限 10）", () => {
        expect(evaluateReferenceLimit({ model: "seedream-v5-flash", referenceCount: 11 })).toEqual({ status: "over", limit: 10, excess: 1, switchCandidates: [] });
        expect(evaluateReferenceLimit({ model: "gpt-image-2-vip", referenceCount: 16 }).status).toBe("ok");
        expect(evaluateReferenceLimit({ model: "gpt-image-2-vip", referenceCount: 17 }).status).toBe("over");
    });

    test("未核模型为 unknown，不拦截", () => {
        expect(evaluateReferenceLimit({ model: "nano-banana-pro", referenceCount: 99 })).toEqual({ status: "unknown", switchCandidates: [] });
        expect(evaluateReferenceLimit({ model: undefined, referenceCount: 99 }).status).toBe("unknown");
    });

    test("switchCandidates 只收上限已核且 ≥ 参考数的已配置模型，保序去重并排除同名当前模型", () => {
        const result = evaluateReferenceLimit({
            model: "xhcy::seedream-v5.5",
            referenceCount: 13,
            candidateModels: ["xhcy::nano-banana-2", "other::seedream-v5.5", "xhcy::gpt-image-2", "xhcy::nano-banana-2", "xhcy::nano-banana-pro", "xhcy::gemini-nano-banana-2.1"],
        });
        expect(result.status).toBe("over");
        // seedream 同名排除；nano-banana-pro 未核排除；重复去重；14/16 均 ≥ 13。
        expect(result.switchCandidates).toEqual([
            { model: "xhcy::nano-banana-2", limit: 14 },
            { model: "xhcy::gpt-image-2", limit: 16 },
            { model: "xhcy::gemini-nano-banana-2.1", limit: 14 },
        ]);
    });

    test("候选上限小于参考数时不入选；无候选时为空数组（面板据此明说无可切换模型）", () => {
        const result = evaluateReferenceLimit({ model: "seedream-v5.5", referenceCount: 17, candidateModels: ["gpt-image-2", "nano-banana-2"] });
        expect(result).toEqual({ status: "over", limit: 10, excess: 7, switchCandidates: [] });
    });

    test("referenceCount 异常值按 0 处理", () => {
        expect(evaluateReferenceLimit({ model: "seedream-v5.5", referenceCount: Number.NaN }).status).toBe("ok");
        expect(evaluateReferenceLimit({ model: "seedream-v5.5", referenceCount: -5 }).status).toBe("ok");
    });
});
