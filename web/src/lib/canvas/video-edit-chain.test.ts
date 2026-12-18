// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { runVideoEditChain } from "./video-edit-chain";

describe("video-edit-chain 两步编辑链", () => {
    test("两步顺序执行，第二步上游是第一步产物", async () => {
        const created: Array<[number, string]> = [];
        const outcome = await runVideoEditChain(
            "src",
            { step1Prompt: "换风格", step2Prompt: "精修" },
            {
                createStep: (step, _prompt, upstream) => {
                    created.push([step, upstream]);
                    return `cfg-${step}`;
                },
                runStep: async (configId) => (configId === "cfg-1" ? "mid-video" : "final-video"),
            },
        );
        expect(created).toEqual([[1, "src"], [2, "mid-video"]]);
        expect(outcome).toEqual({ status: "succeeded", step1ConfigId: "cfg-1", step1ProductId: "mid-video", step2ConfigId: "cfg-2", step2ProductId: "final-video" });
    });

    test("第一步失败停链并带原文，第二步不派发", async () => {
        let step2Created = false;
        const outcome = await runVideoEditChain(
            "src",
            { step1Prompt: "换风格", step2Prompt: "精修" },
            {
                createStep: (step) => {
                    if (step === 2) step2Created = true;
                    return `cfg-${step}`;
                },
                runStep: async () => {
                    throw new Error("上游 400 原文");
                },
            },
        );
        expect(outcome.status).toBe("failed");
        if (outcome.status === "failed") {
            expect(outcome.failedStep).toBe(1);
            expect(outcome.message).toBe("上游 400 原文");
        }
        expect(step2Created).toBe(false);
    });

    test("无产物与空提示词显形", async () => {
        const noProduct = await runVideoEditChain("src", { step1Prompt: "a", step2Prompt: "b" }, { createStep: () => "cfg", runStep: async () => undefined });
        expect(noProduct.status).toBe("failed");
        const empty = await runVideoEditChain("src", { step1Prompt: " ", step2Prompt: "b" }, { createStep: () => "cfg", runStep: async () => "x" });
        expect(empty.status).toBe("failed");
        if (empty.status === "failed") expect(empty.failedStep).toBe(1);
    });
});
