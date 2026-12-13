// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { createPromptHistory, filterMentionCandidates, pushPromptHistory, redoPromptHistory, undoPromptHistory } from "./prompt-editor-history";

describe("prompt-editor-history", () => {
    test("撤销/重做往返", () => {
        const history = createPromptHistory();
        pushPromptHistory(history, "", 1000, true);
        pushPromptHistory(history, "a", 3000, true);
        expect(undoPromptHistory(history, "ab")).toBe("a");
        expect(undoPromptHistory(history, "a")).toBe("");
        expect(undoPromptHistory(history, "")).toBeNull();
        expect(redoPromptHistory(history, "")).toBe("a");
        expect(redoPromptHistory(history, "a")).toBe("ab");
    });
    test("连续打字合并为一步，结构操作单独一步", () => {
        const history = createPromptHistory();
        pushPromptHistory(history, "", 1000);
        pushPromptHistory(history, "a", 1200);
        pushPromptHistory(history, "ab", 1400);
        expect(history.past).toEqual([""]);
        pushPromptHistory(history, "abc", 1500, true);
        expect(history.past).toEqual(["", "abc"]);
    });
    test("新变更清重做栈", () => {
        const history = createPromptHistory();
        pushPromptHistory(history, "", 1000, true);
        undoPromptHistory(history, "a");
        pushPromptHistory(history, "", 5000, true);
        expect(redoPromptHistory(history, "b")).toBeNull();
    });
});

describe("filterMentionCandidates", () => {
    const items = [{ label: "图片1", title: "海报" }, { label: "音频1", title: "旁白" }];
    const fields = (item: (typeof items)[number]) => `${item.label} ${item.title}`;
    test("空查询返回全部", () => {
        expect(filterMentionCandidates(items, ["", " "], fields)).toHaveLength(2);
    });
    test("@查询与独立搜索词同时生效", () => {
        expect(filterMentionCandidates(items, ["图", "海"], fields)).toEqual([items[0]]);
        expect(filterMentionCandidates(items, ["图", "旁"], fields)).toEqual([]);
    });
});
