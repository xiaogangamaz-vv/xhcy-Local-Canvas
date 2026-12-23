import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";

import { applyBuiltinPromptTemplate, BUILTIN_PROMPT_TEMPLATES } from "./builtin-prompt-templates";

describe("内置提示词模板", () => {
    test("人物多视角设计资产在列且正文与用户原文逐字一致（sha256 锁定）", () => {
        const template = BUILTIN_PROMPT_TEMPLATES.find((item) => item.name === "人物多视角设计资产");
        expect(template).toBeTruthy();
        expect(template?.aspectRatio).toBe("16:9");
        // 期望哈希来自用户 2026-12-23 提供的模板原文正文（不含命名/类型抬头行）。
        const hash = createHash("sha256").update(template?.prompt || "", "utf8").digest("hex");
        expect(hash).toBe("15ed69871004af099d4079861becc0bbbb246cbb8fbe8edc23d4af520a3812e7");
        expect(template?.prompt.startsWith("THE PERSONA V4.1")).toBe(true);
        expect(template?.prompt.endsWith("explanatory text.")).toBe(true);
    });

    test("点选整段填入完整提示词", () => {
        const template = BUILTIN_PROMPT_TEMPLATES[0];
        expect(applyBuiltinPromptTemplate(template)).toBe(template.prompt);
        expect(applyBuiltinPromptTemplate(template).length).toBeGreaterThan(2000);
    });
});
