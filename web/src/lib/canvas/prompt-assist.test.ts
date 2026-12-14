// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildPromptAssistMessages, buildRewritePresetPrompt, cleanPromptAssistResult, detectTranslateDirection, REWRITE_PRESET_IDS, REWRITE_PRESET_INSTRUCTIONS } from "./prompt-assist";

describe("buildPromptAssistMessages · 优化", () => {
    test("image 模式指令点名生图要素并带上原提示词", () => {
        const [message] = buildPromptAssistMessages({ action: "optimize", mode: "image", prompt: " 一只猫 " });
        expect(message.role).toBe("user");
        expect(message.content).toContain("生图提示词");
        expect(message.content).toContain("构图");
        expect(message.content).toContain("原提示词：\n一只猫");
        expect(message.content).toContain("只输出改写后的提示词正文");
    });

    test("video / text 模式各用对应指令", () => {
        expect(buildPromptAssistMessages({ action: "optimize", mode: "video", prompt: "猫跑" })[0].content).toContain("镜头运动");
        expect(buildPromptAssistMessages({ action: "optimize", mode: "text", prompt: "写文案" })[0].content).toContain("文本生成要求");
    });

    test("指令要求保留参考标记", () => {
        expect(buildPromptAssistMessages({ action: "optimize", mode: "image", prompt: "照生成" })[0].content).toContain("");
    });
});

describe("翻译判向与指令", () => {
    test("中文判 zh-to-en，英文判 en-to-zh", () => {
        expect(detectTranslateDirection("一只坐在窗边的猫")).toBe("zh-to-en");
        expect(detectTranslateDirection("a cat sitting by the window")).toBe("en-to-zh");
    });

    test("中文夹英文术语仍判中文，英文夹少量中文判英文", () => {
        expect(detectTranslateDirection("电商主图 product photo 白底")).toBe("zh-to-en");
        expect(detectTranslateDirection("a product photo of a 猫")).toBe("en-to-zh");
        expect(detectTranslateDirection("12345")).toBe("en-to-zh");
    });

    test("翻译指令点名目标语言并带原文", () => {
        expect(buildPromptAssistMessages({ action: "translate", mode: "image", prompt: "一只猫" })[0].content).toContain("翻译成英文");
        expect(buildPromptAssistMessages({ action: "translate", mode: "image", prompt: "a cat" })[0].content).toContain("翻译成中文");
        expect(buildPromptAssistMessages({ action: "translate", mode: "image", prompt: "a cat" })[0].content).toContain("原文：\na cat");
    });
});

describe("cleanPromptAssistResult", () => {
    test("剥掉整段代码块围栏与首尾空白", () => {
        expect(cleanPromptAssistResult("```\n一只猫\n```")).toBe("一只猫");
        expect(cleanPromptAssistResult("```text\n一只猫\n``` ")).toBe("一只猫");
        expect(cleanPromptAssistResult(" 一只猫 ")).toBe("一只猫");
    });

    test("正文内部的代码块不动，空结果保持空", () => {
        expect(cleanPromptAssistResult("说明\n```\ncode\n```\n结尾")).toContain("```");
        expect(cleanPromptAssistResult(" ")).toBe("");
    });
});

describe("AI 改写预设", () => {
    test("五个预设齐全且指令各点名改写要求", () => {
        expect(REWRITE_PRESET_IDS).toEqual(["polish", "condenseHalf", "expand", "storyboard", "translate"]);
        expect(REWRITE_PRESET_INSTRUCTIONS.polish).toContain("润色");
        expect(REWRITE_PRESET_INSTRUCTIONS.condenseHalf).toContain("一半");
        expect(REWRITE_PRESET_INSTRUCTIONS.expand).toContain("扩写");
        expect(REWRITE_PRESET_INSTRUCTIONS.storyboard).toContain("分镜");
        expect(REWRITE_PRESET_INSTRUCTIONS.translate).toContain("译成英文");
    });

    test("提示词框为空时只填指令（原文由生成侧拼入）", () => {
        expect(buildRewritePresetPrompt("polish", "")).toBe(REWRITE_PRESET_INSTRUCTIONS.polish);
        expect(buildRewritePresetPrompt("polish", " ", { hasSourceText: true })).toBe(REWRITE_PRESET_INSTRUCTIONS.polish);
    });

    test("无既有原文时草稿作原文保留，不丢用户输入", () => {
        expect(buildRewritePresetPrompt("expand", "春天的公园")).toBe(`${REWRITE_PRESET_INSTRUCTIONS.expand}\n\n原文：\n春天的公园`);
    });

    test("已有原文时框内内容作补充要求", () => {
        expect(buildRewritePresetPrompt("polish", "语气更活泼", { hasSourceText: true })).toBe(`${REWRITE_PRESET_INSTRUCTIONS.polish}\n\n补充要求：\n语气更活泼`);
    });

    test("换预设先剥旧指令，不叠指令且保留原文", () => {
        const first = buildRewritePresetPrompt("polish", "春天的公园");
        expect(buildRewritePresetPrompt("condenseHalf", first)).toBe(`${REWRITE_PRESET_INSTRUCTIONS.condenseHalf}\n\n原文：\n春天的公园`);
        expect(buildRewritePresetPrompt("expand", REWRITE_PRESET_INSTRUCTIONS.polish)).toBe(REWRITE_PRESET_INSTRUCTIONS.expand);
    });
});
