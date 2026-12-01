import type { AgentAskQuestion, AgentAskSpec } from "@/stores/use-agent-store";

/**
 * ask_user 提问卡的作答草稿逻辑（纯函数，供卡片组件与单测共用）。
 * 形状与服务端 agent/asks.ts 的归一 spec 一致：单问取 spec 顶层字段，多问取 spec.questions。
 */

/** 一道题的作答草稿。 */
export type AskDraft = {
    selected: string[];
    otherText: string;
};

/** 一张卡的全部作答草稿：单问只有一题（key 固定为 SINGLE_KEY），多问按题 id 分开。 */
export type AskDrafts = Record<string, AskDraft>;

const SINGLE_KEY = "single";

/** 把 spec 展开成统一的题目列表：单问合成一题，minSelections 一并带出供提交前校验。 */
export function askQuestions(spec: AgentAskSpec): Array<AgentAskQuestion & { minSelections: number }> {
    if (spec.questions?.length) return spec.questions.map((question) => ({ ...question, minSelections: question.required ? 1 : 0 }));
    return [{
        id: SINGLE_KEY,
        prompt: spec.prompt,
        options: spec.options || [],
        maxSelections: spec.maxSelections ?? 1,
        allowOther: Boolean(spec.allowOther),
        required: (spec.minSelections ?? 1) > 0,
        minSelections: spec.minSelections ?? 1,
    }];
}

/** 新卡的空草稿。 */
export function createAskDraft(spec: AgentAskSpec): AskDrafts {
    return Object.fromEntries(askQuestions(spec).map((question) => [question.id, { selected: [], otherText: "" }]));
}

/**
 * 点选一个选项：单选（maxSelections<=1）时点已选项取消、点别的直接替换；
 * 多选时切换选中态，已达上限再点新选项不生效（取消已选项永远允许）。
 */
export function toggleAskSelection(draft: AskDraft, optionId: string, maxSelections: number): AskDraft {
    if (draft.selected.includes(optionId)) return { ...draft, selected: draft.selected.filter((id) => id !== optionId) };
    if (maxSelections <= 1) return { ...draft, selected: [optionId] };
    if (draft.selected.length >= maxSelections) return draft;
    return { ...draft, selected: [...draft.selected, optionId] };
}

/** 单题是否已满足提交条件：已选数达到最少要求，或（允许自由填写且）填了文本。 */
export function askQuestionSatisfied(question: AgentAskQuestion & { minSelections: number }, draft: AskDraft | undefined): boolean {
    if (!draft) return question.minSelections <= 0;
    if (draft.selected.length >= question.minSelections) return true;
    return question.allowOther && question.minSelections > 0 && Boolean(draft.otherText.trim());
}

/** 整卡是否可提交：所有题都满足各自的最少选择数。 */
export function askDraftValid(spec: AgentAskSpec, drafts: AskDrafts): boolean {
    return askQuestions(spec).every((question) => askQuestionSatisfied(question, drafts[question.id]));
}

/** 组装提交给 POST /agent/asks/:id/answer 的请求体（单问平铺，多问按题 id 归入 answers）。 */
export function buildAskAnswerBody(spec: AgentAskSpec, drafts: AskDrafts): Record<string, unknown> {
    if (spec.questions?.length) {
        return {
            answers: Object.fromEntries(askQuestions(spec).map((question) => {
                const draft = drafts[question.id] || { selected: [], otherText: "" };
                return [question.id, { selected: draft.selected, otherText: draft.otherText.trim() }];
            })),
        };
    }
    const draft = drafts[SINGLE_KEY] || { selected: [], otherText: "" };
    return { selected: draft.selected, otherText: draft.otherText.trim() };
}
