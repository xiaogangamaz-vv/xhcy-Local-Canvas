// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { applySlashCommand, filterSlashCommands, matchSlashQuery, slashCommandsForMode } from "./slash-commands";

describe("slashCommandsForMode / filterSlashCommands", () => {
    test("图片模式九条全列，视频模式只有画面推演，文本/音频无指令", () => {
        expect(slashCommandsForMode("image")).toHaveLength(9);
        expect(slashCommandsForMode("video").map((item) => item.id)).toEqual(["scenePlus3", "sceneMinus3", "scenePlus5", "sceneMinus5"]);
        expect(slashCommandsForMode("text")).toEqual([]);
        expect(slashCommandsForMode("audio")).toEqual([]);
    });

    test("按中文名/别名过滤，空查询全列", () => {
        expect(filterSlashCommands("", "image")).toHaveLength(9);
        expect(filterSlashCommands("九宫格", "image").map((item) => item.id)).toEqual(["multiAngleGrid"]);
        // 剧情推演四宫格 + 四条画面推演都含「推演」。
        expect(filterSlashCommands("推演", "image")).toHaveLength(5);
        expect(filterSlashCommands("不存在", "image")).toEqual([]);
    });
});

describe("applySlashCommand", () => {
    test("九宫格：现有文本作主体并入预设，预填 1:1", () => {
        const result = applySlashCommand("multiAngleGrid", "红外套女孩");
        expect(result.prompt).toContain("3×3 九宫格");
        expect(result.prompt).toContain("红外套女孩");
        expect(result.configPatch).toEqual({ size: "1:1" });
    });

    test("四宫格/25宫格/光影矫正走既有预设组装", () => {
        expect(applySlashCommand("storyGrid", "小猫找家").prompt).toContain("2×2 剧情四宫格");
        expect(applySlashCommand("storyboardGrid25", "").prompt).toContain("25 宫格");
        const lighting = applySlashCommand("lightingCorrection", "");
        expect(lighting.prompt).toContain("光影校正");
        expect(lighting.configPatch).toEqual({});
    });

    test("角色三视图复用设定表组装，预填 16:9", () => {
        const result = applySlashCommand("characterTurnaround", "银发剑客");
        expect(result.prompt).toContain("全身三视图");
        expect(result.prompt).toContain("银发剑客");
        expect(result.configPatch).toEqual({ size: "16:9" });
    });

    test("画面推演保留原文追加推演要求，±秒方向正确", () => {
        const plus = applySlashCommand("scenePlus3", "女孩推开门");
        expect(plus.prompt.startsWith("女孩推开门")).toBe(true);
        expect(plus.prompt).toContain("3 秒后");
        expect(applySlashCommand("sceneMinus5", "").prompt).toContain("5 秒前");
        expect(applySlashCommand("scenePlus5", "", "en").prompt).toContain("5 seconds later");
    });
});

describe("matchSlashQuery", () => {
    test("/ 在行首或空白后触发，路径式斜杠不触发", () => {
        expect(matchSlashQuery("/")).toBe("");
        expect(matchSlashQuery("/九宫")).toBe("九宫");
        expect(matchSlashQuery("女孩推开门 /推演")).toBe("推演");
        expect(matchSlashQuery("http://x")).toBeNull();
        expect(matchSlashQuery("16/9 画幅")).toBeNull();
        expect(matchSlashQuery("/九宫格 女孩")).toBeNull();
    });
});
