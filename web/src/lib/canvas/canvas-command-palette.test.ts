// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { filterCommandPaletteItems, firstEnabledCommandIndex, flattenCommandPaletteGroups, moveCommandPaletteIndex, type CommandPaletteItem } from "./canvas-command-palette";

const item = (partial: Partial<CommandPaletteItem> & Pick<CommandPaletteItem, "id" | "group" | "title">): CommandPaletteItem => partial;

const ITEMS: CommandPaletteItem[] = [
    item({ id: "open-tasks", group: "打开", title: "生成任务", keywords: "tasks renwu" }),
    item({ id: "open-inspiration", group: "打开", title: "灵感面板", keywords: "inspiration linggan" }),
    item({ id: "create-image", group: "新建节点", title: "新建图片节点", keywords: "image tupian" }),
    item({ id: "create-video", group: "新建节点", title: "新建视频节点", keywords: "video shipin" }),
    item({ id: "undo", group: "动作", title: "撤销", disabled: true, disabledReason: "没有可撤销的操作" }),
    item({ id: "tidy", group: "动作", title: "一键整理画布", keywords: "tidy zhengli" }),
    item({ id: "node-1", group: "定位节点", title: "产品主图", hint: "图片", preMatched: true }),
];

describe("filterCommandPaletteItems", () => {
    test("空查询返回全部，分组与条目保原序", () => {
        const groups = filterCommandPaletteItems(ITEMS, "  ");
        expect(groups.map((group) => group.group)).toEqual(["打开", "新建节点", "动作", "定位节点"]);
        expect(flattenCommandPaletteGroups(groups).map((entry) => entry.id)).toEqual(ITEMS.map((entry) => entry.id));
    });

    test("标题前缀优先于包含，关键词（拼音/英文）可搜", () => {
        const byTitle = filterCommandPaletteItems(ITEMS, "新建");
        expect(flattenCommandPaletteGroups(byTitle).map((entry) => entry.id)).toEqual(["create-image", "create-video", "node-1"]);
        const byPinyin = filterCommandPaletteItems(ITEMS, "linggan");
        expect(flattenCommandPaletteGroups(byPinyin).map((entry) => entry.id)).toEqual(["open-inspiration", "node-1"]);
        const byEnglish = filterCommandPaletteItems(ITEMS, "VIDEO");
        expect(flattenCommandPaletteGroups(byEnglish).map((entry) => entry.id)).toEqual(["create-video", "node-1"]);
    });

    test("搜节点名时定位节点组浮到前面（组按最佳命中分排序）", () => {
        const groups = filterCommandPaletteItems(ITEMS, "产品");
        expect(groups[0].group).toBe("定位节点");
        expect(groups[0].items[0].id).toBe("node-1");
    });

    test("preMatched 内容命中不被二次过滤掉，但排在标题命中之后", () => {
        const groups = filterCommandPaletteItems(ITEMS, "不存在的词");
        // 只有预筛命中的节点保留（宿主已按内容筛过），其余全滤掉。
        expect(flattenCommandPaletteGroups(groups).map((entry) => entry.id)).toEqual(["node-1"]);
    });

    test("无匹配返回空分组（空状态文案由 UI 显形）", () => {
        const withoutPreMatched = ITEMS.filter((entry) => !entry.preMatched);
        expect(filterCommandPaletteItems(withoutPreMatched, "zzzz")).toEqual([]);
    });

    test("disabled 条目保留在结果里（带原因显形，不静默消失）", () => {
        const groups = filterCommandPaletteItems(ITEMS, "撤销");
        const flat = flattenCommandPaletteGroups(groups);
        expect(flat[0].id).toBe("undo");
        expect(flat[0].disabledReason).toBe("没有可撤销的操作");
    });
});

describe("键盘导航", () => {
    const flat = flattenCommandPaletteGroups(filterCommandPaletteItems(ITEMS, ""));
    test("上下移动跳过 disabled 并环绕", () => {
        const undoIndex = flat.findIndex((entry) => entry.id === "undo");
        expect(moveCommandPaletteIndex(flat, undoIndex - 1, 1)).toBe(undoIndex + 1);
        expect(moveCommandPaletteIndex(flat, flat.length - 1, 1)).toBe(0);
        expect(moveCommandPaletteIndex(flat, 0, -1)).toBe(flat.length - 1);
    });

    test("空列表/全 disabled 返回 -1，首个可执行下标正确", () => {
        expect(moveCommandPaletteIndex([], 0, 1)).toBe(-1);
        expect(moveCommandPaletteIndex([item({ id: "a", group: "g", title: "a", disabled: true })], 0, 1)).toBe(-1);
        expect(firstEnabledCommandIndex(flat)).toBe(0);
        expect(firstEnabledCommandIndex([item({ id: "a", group: "g", title: "a", disabled: true }), item({ id: "b", group: "g", title: "b" })])).toBe(1);
        expect(firstEnabledCommandIndex([])).toBe(-1);
    });
});
