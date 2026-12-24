// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";
import { agentModelErrorGuidance, heuristicVision, isGeminiUpstreamAuthBlockedModel, toolSupportSync, visionSupportSync } from "./model-capabilities";

// PT-149 残余：按模型名自动判定看图（如 gpt-4o-mini 应自动为支持）+ 手动覆盖优先。
// 同步版不触发网络（注册表未加载时只走人工标注与名字启发式），零真实调用。
describe("vision auto-detection by model name (PT-149)", () => {
    test("known vision families are auto-detected, incl. gpt-4o-mini", () => {
        for (const name of ["gpt-4o-mini", "gpt-4o", "qwen2.5-vl-72b", "gemini-2.5-flash", "claude-sonnet-4-5", "glm-4v-plus"]) {
            expect(heuristicVision(name)).toBe(true);
            expect(visionSupportSync(name)).toEqual({ vision: true, source: "heuristic" });
        }
    });

    test("text-only names get no vision signal", () => {
        for (const name of ["deepseek-chat", "gpt-3.5-turbo", "text-embedding-3-small"]) {
            expect(heuristicVision(name)).toBe(false);
            expect(visionSupportSync(name)).toEqual({ vision: false, source: "none" });
        }
    });

    test("manual channel marking wins over the heuristic in both directions", () => {
        expect(visionSupportSync("gpt-4o-mini", false)).toEqual({ vision: false, source: "channel" });
        expect(visionSupportSync("deepseek-chat", true)).toEqual({ vision: true, source: "channel" });
    });
});

describe("agent capability gates", () => {
    test("gemini upstream-auth-blocked models are named exactly, others pass", () => {
        expect(isGeminiUpstreamAuthBlockedModel("gemini-3.8-flash")).toBe(true);
        expect(isGeminiUpstreamAuthBlockedModel("Gemini-4-Hydrogen")).toBe(true);
        expect(isGeminiUpstreamAuthBlockedModel("gemini-2.5-flash")).toBe(false);
        expect(isGeminiUpstreamAuthBlockedModel("gpt-5")).toBe(false);
    });

    test("tool support without a loaded registry is unconfirmed, never faked", () => {
        expect(toolSupportSync("some-model")).toEqual({ tools: false, source: "none" });
    });

    test("400/403 capability errors get Chinese switch-model guidance, unrelated errors do not", () => {
        expect(agentModelErrorGuidance("400 tools are not supported by this model")).toContain("不支持工具调用");
        expect(agentModelErrorGuidance("This model does not support image input")).toContain("可看图");
        expect(agentModelErrorGuidance("gemini-3.8-flash 403 Forbidden")).toContain("上游鉴权被拒");
        expect(agentModelErrorGuidance("gemini-4-hydrogen unauthorized")).toContain("换一个文本模型");
        expect(agentModelErrorGuidance("network timeout")).toBe("");
        expect(agentModelErrorGuidance("")).toBe("");
    });
});
