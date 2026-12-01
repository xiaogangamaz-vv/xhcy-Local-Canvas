import { describe, expect, test } from "bun:test";

import { askDraftValid, askQuestions, buildAskAnswerBody, createAskDraft, toggleAskSelection } from "../src/components/agent/agent-ask";
import type { AgentAskSpec } from "../src/stores/use-agent-store";

const single: AgentAskSpec = {
    prompt: "选哪个方向？",
    options: [
        { id: "o1", label: "清新" },
        { id: "o2", label: "浓艳" },
    ],
    minSelections: 1,
    maxSelections: 1,
    allowOther: false,
};

const multiPick: AgentAskSpec = {
    prompt: "选卖点",
    options: [
        { id: "o1", label: "甲" },
        { id: "o2", label: "乙" },
        { id: "o3", label: "丙" },
    ],
    minSelections: 2,
    maxSelections: 2,
    allowOther: true,
};

const multiQuestion: AgentAskSpec = {
    prompt: "生成前确认",
    questions: [
        { id: "size", prompt: "尺寸？", options: [{ id: "o1", label: "1:1" }, { id: "o2", label: "16:9" }], maxSelections: 1, allowOther: false, required: true },
        { id: "note", prompt: "补充？", options: [], maxSelections: 1, allowOther: true, required: false },
    ],
};

describe("ask_user 提问卡草稿逻辑", () => {
    test("单问展开为一题并带出最少选择数", () => {
        const questions = askQuestions(single);
        expect(questions).toHaveLength(1);
        expect(questions[0].minSelections).toBe(1);
        expect(questions[0].maxSelections).toBe(1);
        const multi = askQuestions(multiQuestion);
        expect(multi.map((item) => item.minSelections)).toEqual([1, 0]);
    });

    test("单选点选是替换、再点取消", () => {
        let draft = { selected: [] as string[], otherText: "" };
        draft = toggleAskSelection(draft, "o1", 1);
        expect(draft.selected).toEqual(["o1"]);
        draft = toggleAskSelection(draft, "o2", 1);
        expect(draft.selected).toEqual(["o2"]);
        draft = toggleAskSelection(draft, "o2", 1);
        expect(draft.selected).toEqual([]);
    });

    test("多选达到上限后点新选项不生效，取消已选项永远允许", () => {
        let draft = { selected: [] as string[], otherText: "" };
        draft = toggleAskSelection(draft, "o1", 2);
        draft = toggleAskSelection(draft, "o2", 2);
        draft = toggleAskSelection(draft, "o3", 2);
        expect(draft.selected).toEqual(["o1", "o2"]);
        draft = toggleAskSelection(draft, "o1", 2);
        expect(draft.selected).toEqual(["o2"]);
    });

    test("提交有效性按最少选择数与自由文本判定", () => {
        const drafts = createAskDraft(multiPick);
        expect(askDraftValid(multiPick, drafts)).toBe(false);
        drafts.single.selected = ["o1"];
        expect(askDraftValid(multiPick, drafts)).toBe(false);
        drafts.single.selected = ["o1", "o2"];
        expect(askDraftValid(multiPick, drafts)).toBe(true);
        // 只填自由文本也可满足（allowOther 且 minSelections>0）
        const textOnly = createAskDraft(multiPick);
        textOnly.single.otherText = "都行";
        expect(askDraftValid(multiPick, textOnly)).toBe(true);
        // 多问：required 题未答不可提交，非必填题可空
        const questionDrafts = createAskDraft(multiQuestion);
        expect(askDraftValid(multiQuestion, questionDrafts)).toBe(false);
        questionDrafts.size.selected = ["o2"];
        expect(askDraftValid(multiQuestion, questionDrafts)).toBe(true);
    });

    test("提交体形状：单问平铺、多问按题 id 归组且文本去空白", () => {
        const drafts = createAskDraft(single);
        drafts.single.selected = ["o2"];
        expect(buildAskAnswerBody(single, drafts)).toEqual({ selected: ["o2"], otherText: "" });
        const questionDrafts = createAskDraft(multiQuestion);
        questionDrafts.size.selected = ["o1"];
        questionDrafts.note.otherText = "  加急  ";
        expect(buildAskAnswerBody(multiQuestion, questionDrafts)).toEqual({
            answers: {
                size: { selected: ["o1"], otherText: "" },
                note: { selected: [], otherText: "加急" },
            },
        });
    });
});
