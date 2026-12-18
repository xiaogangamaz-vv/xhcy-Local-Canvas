// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildImagePresetPrompt, getImagePreset, IMAGE_PRESETS, imagePresetDefaultValues, missingImagePresetFields, type ImagePresetId } from "./image-presets";
import { IMAGE_TOOL_MASK_MARK_COLOR } from "./image-tools";

describe("IMAGE_PRESETS 定义", () => {
    test("十四预设齐全且 id 不重复（六图片工具 + 七宫格/设定板 + Mockup 样机）", () => {
        expect(IMAGE_PRESETS.map((preset) => preset.id)).toEqual(["portrait", "mood", "relight", "complete", "replaceText", "elementEdit", "multiAngleGrid", "storyGrid", "sceneSheet", "productSheet", "storyboardGrid25", "lightingCorrection", "beforeAfter", "mockup"]);
    });

    test("每个 select 字段都有非空 options，字段 key 在预设内不重复", () => {
        for (const preset of IMAGE_PRESETS) {
            const keys = preset.fields.map((field) => field.key);
            expect(new Set(keys).size).toBe(keys.length);
            for (const field of preset.fields) {
                if (field.kind === "select") expect(field.options?.length).toBeGreaterThan(0);
            }
        }
    });

    test("未知预设 id 抛明确错误，不静默降级", () => {
        expect(() => getImagePreset("nope" as ImagePresetId)).toThrow("未知图片预设");
    });
});

describe("buildImagePresetPrompt 模板含用户字段", () => {
    test("人像：焦点选项与补充要求进模板", () => {
        const prompt = buildImagePresetPrompt("portrait", { focus: "skin", extra: "保留雀斑" });
        expect(prompt).toContain("皮肤质感");
        expect(prompt).toContain("保留雀斑");
        expect(prompt).toContain("不要换脸");
    });

    test("情绪：情绪词与强度进模板", () => {
        const prompt = buildImagePresetPrompt("mood", { emotion: "孤独清冷", intensity: "strong" });
        expect(prompt).toContain("孤独清冷");
        expect(prompt).toContain("强烈重塑");
    });

    test("打光：方向/强度/色温进模板", () => {
        const prompt = buildImagePresetPrompt("relight", { direction: "back", intensity: "dramatic", colorTemperature: "warm" });
        expect(prompt).toContain("背后（逆光）");
        expect(prompt).toContain("强对比戏剧光");
        expect(prompt).toContain("暖色温");
    });

    test("补齐画面：缺失部位与风格进模板，且声明不改变画框", () => {
        const prompt = buildImagePresetPrompt("complete", { missingArea: "被裁掉的左手", style: "写实摄影" });
        expect(prompt).toContain("被裁掉的左手");
        expect(prompt).toContain("写实摄影");
        expect(prompt).toContain("不改变画框尺寸");
    });

    test("改文字：原文→新文进模板并要求逐字准确", () => {
        const prompt = buildImagePresetPrompt("replaceText", { originalText: "夏日大促", newText: "秋日上新" });
        expect(prompt).toContain("「夏日大促」替换为「秋日上新」");
        expect(prompt).toContain("逐字准确");
    });

    test("元素编辑：动作/目标/要求进模板，标记约定与蒙版标注口径一致", () => {
        const prompt = buildImagePresetPrompt("elementEdit", { action: "move", target: "红色水杯", instruction: "移到画面右侧" });
        expect(prompt).toContain("移动");
        expect(prompt).toContain("红色水杯");
        expect(prompt).toContain("移到画面右侧");
        // 与 buildErasePrompt 同约定：蓝色半透明标注 + 同一标记色 + 结果不留标注。
        expect(prompt).toContain("蓝色半透明");
        expect(prompt).toContain(IMAGE_TOOL_MASK_MARK_COLOR);
        expect(prompt).toContain("不要保留任何蓝色标注");
    });
});

describe("空字段降级文案", () => {
    test("全空字段时六预设都能组装出完整提示词（不出现 undefined/空引号）", () => {
        for (const preset of IMAGE_PRESETS) {
            const prompt = buildImagePresetPrompt(preset.id, {});
            expect(prompt.length).toBeGreaterThan(30);
            expect(prompt).not.toContain("undefined");
            expect(prompt).not.toContain("「」");
        }
    });

    test("情绪空词降级为默认情绪，改文字无新文降级为文字修复（不臆造文案）", () => {
        expect(buildImagePresetPrompt("mood", {})).toContain("温暖治愈");
        const prompt = buildImagePresetPrompt("replaceText", { originalText: "旧标题" });
        expect(prompt).toContain("修复");
        expect(prompt).not.toContain("替换为");
    });

    test("非法 select 值降级为默认档，不把非法值写进提示词", () => {
        const prompt = buildImagePresetPrompt("relight", { direction: "diagonal-xyz" });
        expect(prompt).toContain("左侧");
        expect(prompt).not.toContain("diagonal-xyz");
    });

    test("默认字段值与空值降级组装结果一致（弹窗显示档位=实际组装档位）", () => {
        for (const preset of IMAGE_PRESETS) {
            expect(buildImagePresetPrompt(preset.id, imagePresetDefaultValues(preset.id))).toBe(buildImagePresetPrompt(preset.id, {}));
        }
    });

    test("必填字段缺失可被检出（弹窗禁用确认的依据）", () => {
        expect(missingImagePresetFields("replaceText", {})).toEqual(["newText"]);
        expect(missingImagePresetFields("replaceText", { newText: "新文" })).toEqual([]);
        expect(missingImagePresetFields("elementEdit", { target: "  " })).toEqual(["target"]);
        expect(missingImagePresetFields("portrait", {})).toEqual([]);
    });
});

describe("九宫格/设定板预设模板", () => {
    test("多机位九宫格：九机位与一致性要求进模板", () => {
        const prompt = buildImagePresetPrompt("multiAngleGrid", { subject: "保温杯" });
        expect(prompt).toContain("3×3 九宫格");
        expect(prompt).toContain("保温杯");
        expect(prompt).toContain("背面");
        expect(prompt).toContain("保持完全一致");
    });

    test("剧情四宫格与 25 宫格：格数与剧情进模板", () => {
        expect(buildImagePresetPrompt("storyGrid", { story: "小猫追蝴蝶" })).toContain("2×2 剧情四宫格");
        expect(buildImagePresetPrompt("storyGrid", { story: "小猫追蝴蝶" })).toContain("小猫追蝴蝶");
        const grid25 = buildImagePresetPrompt("storyboardGrid25", {});
        expect(grid25).toContain("5×5 共 25 宫格");
        expect(grid25).toContain("相邻格");
    });

    test("场景/产品设定图：分区与一致性进模板", () => {
        expect(buildImagePresetPrompt("sceneSheet", { subject: "江南茶馆" })).toContain("江南茶馆");
        expect(buildImagePresetPrompt("sceneSheet", {})).toContain("场景设定图");
        expect(buildImagePresetPrompt("productSheet", { subject: "保温杯" })).toContain("产品设定图");
        expect(buildImagePresetPrompt("productSheet", {})).toContain("不要添加文字、价格");
    });

    test("光影校正不换光源方向；推演前后必填变化说明", () => {
        const correction = buildImagePresetPrompt("lightingCorrection", { intensity: "strong" });
        expect(correction).toContain("不改变光源方向");
        expect(correction).toContain("强烈重塑");
        expect(missingImagePresetFields("beforeAfter", {})).toEqual(["instruction"]);
        expect(buildImagePresetPrompt("beforeAfter", { instruction: "装修成原木风" })).toContain("装修成原木风");
        expect(buildImagePresetPrompt("beforeAfter", {})).toContain("左右分屏");
    });

    test("Mockup 样机：载体选项/自定义载体进模板，设计不变口径明示", () => {
        expect(buildImagePresetPrompt("mockup", {})).toContain("产品包装盒正面");
        expect(buildImagePresetPrompt("mockup", { carrier: "apparel" })).toContain("T 恤");
        const custom = buildImagePresetPrompt("mockup", { carrier: "custom", instruction: "咖啡杯杯身", extra: "木桌场景" });
        expect(custom).toContain("咖啡杯杯身");
        expect(custom).toContain("木桌场景");
        expect(custom).toContain("不要重绘、不要改字");
        expect(imagePresetDefaultValues("mockup")).toEqual({ carrier: "packaging" });
    });
});
