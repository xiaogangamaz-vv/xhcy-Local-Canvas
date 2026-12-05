import assert from "node:assert/strict";
import test from "node:test";

import { answerPendingAsk, cancelConversationAsks, cancelPendingAsk, createPendingAsk, hasPendingAsk, listPendingAsks, normalizeAskInput, parseAskAnswer, validateAskSpec } from "./asks.js";

const singleInput = { prompt: "选哪个方向？", options: [{ label: "清新" }, { label: "浓艳", id: "bold", description: "饱和度高" }] };

test("validateAskSpec normalizes a single question with default ids and caps", () => {
    const spec = validateAskSpec(singleInput);
    assert.deepEqual(spec, {
        prompt: "选哪个方向？",
        options: [
            { id: "o1", label: "清新" },
            { id: "bold", label: "浓艳", description: "饱和度高" },
        ],
        minSelections: 1,
        maxSelections: 1,
        allowOther: false,
    });
});

test("validateAskSpec normalizes multi questions with filled ids", () => {
    const spec = validateAskSpec({
        prompt: "生成前确认",
        questions: [
            { prompt: "尺寸？", options: [{ label: "1:1" }, { label: "16:9" }], required: true },
            { id: "note", prompt: "补充要求？", allowOther: true },
        ],
    });
    assert.deepEqual(spec, {
        prompt: "生成前确认",
        questions: [
            { id: "q1", prompt: "尺寸？", options: [{ id: "o1", label: "1:1" }, { id: "o2", label: "16:9" }], maxSelections: 1, allowOther: false, required: true },
            { id: "note", prompt: "补充要求？", options: [], maxSelections: 1, allowOther: true, required: false },
        ],
    });
});

test("validateAskSpec rejects invalid specs with readable errors", () => {
    // 单问少于 2 个选项
    assert.throws(() => validateAskSpec({ prompt: "x", options: [{ label: "a" }] }), /2\.\.12 个选项/);
    // 选项超过 12 个
    assert.throws(() => validateAskSpec({ prompt: "x", options: Array.from({ length: 13 }, (_, i) => ({ label: `选项${i}` })) }), /最多 12 个/);
    // 选项 id 重复
    assert.throws(() => validateAskSpec({ prompt: "x", options: [{ label: "a", id: "same" }, { label: "b", id: "same" }] }), /选项 id 重复/);
    // maxSelections 越界
    assert.throws(() => validateAskSpec({ prompt: "x", options: [{ label: "a" }, { label: "b" }], maxSelections: 3 }), /maxSelections/);
    // minSelections 大于 maxSelections
    assert.throws(() => validateAskSpec({ prompt: "x", options: [{ label: "a" }, { label: "b" }], minSelections: 2 }), /minSelections/);
    // 缺 prompt
    assert.throws(() => validateAskSpec({ options: [{ label: "a" }, { label: "b" }] }), /prompt 必填/);
    // 多问数量越界
    assert.throws(() => validateAskSpec({ questions: [] }), /1\.\.8/);
    assert.throws(() => validateAskSpec({ questions: Array.from({ length: 9 }, () => ({ prompt: "q", allowOther: true })) }), /1\.\.8/);
    // 多问题 id 重复
    assert.throws(() => validateAskSpec({ questions: [{ id: "q", prompt: "a", allowOther: true }, { id: "q", prompt: "b", allowOther: true }] }), /问题 id 重复/);
    // 题目既无选项又不许自由填写
    assert.throws(() => validateAskSpec({ questions: [{ prompt: "a" }] }), /至少需要一个选项/);
});

test("normalizeAskInput repairs the JSON-string shape and leaves unparseable strings to the original errors", () => {
    const multi = { questions: [{ prompt: "尺寸？", options: [{ label: "1:1" }, { label: "16:9" }] }] };
    assert.deepEqual(normalizeAskInput(JSON.stringify(multi)), multi);
    // 解析失败原样返回，validateAskSpec 按原口径拒绝（顶层 prompt 必填）
    assert.equal(normalizeAskInput("{not json"), "{not json");
    assert.throws(() => validateAskSpec("{not json"), /prompt 必填/);
    // 合法 JSON 但不是对象，同样落回原口径
    assert.throws(() => validateAskSpec("123"), /prompt 必填/);
});

test("normalizeAskInput wraps a single question object passed as questions", () => {
    const question = { prompt: "尺寸？", options: [{ label: "1:1" }, { label: "16:9" }] };
    assert.deepEqual(normalizeAskInput({ questions: question }), { questions: [question] });
    const spec = validateAskSpec({ questions: question });
    assert.deepEqual(spec, {
        prompt: "",
        questions: [{ id: "q1", prompt: "尺寸？", options: [{ id: "o1", label: "1:1" }, { id: "o2", label: "16:9" }], maxSelections: 1, allowOther: false, required: false }],
    });
    // 题面写在 question 字段里时别名到 prompt
    const aliased = validateAskSpec({ questions: { question: "选哪个尺寸？", options: [{ label: "1:1" }, { label: "16:9" }] } });
    assert.equal("questions" in aliased && aliased.questions[0].prompt, "选哪个尺寸？");
    // questions 是字符串等非问题对象时不归一，仍按原 1..8 文案拒绝
    assert.throws(() => validateAskSpec({ questions: "尺寸？" }), /questions 必须是 1\.\.8 个问题的数组/);
});

test("normalizeAskInput aliases question to prompt inside a questions array", () => {
    const input = { questions: [{ question: "选哪种氛围？", options: [{ label: "黄昏" }, { label: "夜晚" }] }] };
    assert.deepEqual(normalizeAskInput(input), { questions: [{ question: "选哪种氛围？", prompt: "选哪种氛围？", options: [{ label: "黄昏" }, { label: "夜晚" }] }] });
    const spec = validateAskSpec(input);
    assert.equal("questions" in spec && spec.questions[0].prompt, "选哪种氛围？");
    // 已有 prompt 的题不被 question 覆盖，非对象元素原样保留
    const kept = { questions: [{ prompt: "原题面", question: "别名", allowOther: true }] };
    assert.deepEqual(normalizeAskInput(kept), kept);
});

test("normalizeAskInput treats a bare single-question args object as one question", () => {
    const spec = validateAskSpec({ question: "选哪个方向？", options: [{ label: "清新" }, { label: "浓艳" }] });
    assert.equal("questions" in spec && spec.questions.length, 1);
    assert.equal("questions" in spec && spec.questions[0].prompt, "选哪个方向？");
    // title 只作识别不当题面：只有 title 没有题面时包成一题后仍被 prompt 必填拒绝
    assert.throws(() => validateAskSpec({ title: "方向确认", options: [{ label: "a" }, { label: "b" }] }), /prompt 必填/);
    // 标准单问形状（顶层 prompt + options）不被误包
    const single = validateAskSpec(singleInput);
    assert.equal("options" in single, true);
});

test("validateAskSpec still rejects normalized-but-invalid shapes with the original errors", () => {
    // 包成一题后既无选项又不许自由填写
    assert.throws(() => validateAskSpec({ questions: { prompt: "补充要求？" } }), /至少需要一个选项/);
    // 包成一题后选项超上限
    assert.throws(() => validateAskSpec({ question: "选？", options: Array.from({ length: 13 }, (_, i) => ({ label: `选项${i}` })) }), /最多 12 个/);
});

test("parseAskAnswer accepts valid answers and rejects invalid ones", () => {
    const spec = validateAskSpec({ prompt: "选 2 个", options: [{ label: "a" }, { label: "b" }, { label: "c" }], minSelections: 1, maxSelections: 2, allowOther: true });
    assert.deepEqual(parseAskAnswer(spec, { selected: ["o1", "o3"], otherText: " 备注 " }), { status: "answered", selected: ["o1", "o3"], otherText: "备注" });
    // 未知选项
    assert.throws(() => parseAskAnswer(spec, { selected: ["nope"] }), /未知选项/);
    // 超选
    assert.throws(() => parseAskAnswer(spec, { selected: ["o1", "o2", "o3"] }), /最多选 2 项/);
    // 低于最少选择数
    assert.throws(() => parseAskAnswer(spec, { selected: [] }), /至少需要选择 1 项/);
    // 只填自由文本（allowOther 时可满足最少选择数）
    assert.deepEqual(parseAskAnswer(spec, { selected: [], otherText: "都行" }), { status: "answered", selected: [], otherText: "都行" });

    const strict = validateAskSpec({ prompt: "单选", options: [{ label: "a" }, { label: "b" }] });
    // 不许自由填写却填了
    assert.throws(() => parseAskAnswer(strict, { selected: ["o1"], otherText: "x" }), /不允许自由填写/);
});

test("parseAskAnswer validates multi answers per question", () => {
    const spec = validateAskSpec({
        questions: [
            { id: "size", prompt: "尺寸？", options: [{ label: "1:1" }, { label: "16:9" }], required: true },
            { id: "note", prompt: "补充？", allowOther: true },
        ],
    });
    assert.deepEqual(parseAskAnswer(spec, { answers: { size: { selected: ["o2"] } } }), {
        status: "answered",
        answers: { size: { selected: ["o2"], otherText: "" }, note: { selected: [], otherText: "" } },
    });
    // required 题未答
    assert.throws(() => parseAskAnswer(spec, { answers: {} }), /至少需要选择 1 项/);
    // 某题未知选项
    assert.throws(() => parseAskAnswer(spec, { answers: { size: { selected: ["zz"] } } }), /未知选项/);
});

test("pending ask resolves answered through answerPendingAsk and leaves the registry", async () => {
    const spec = validateAskSpec(singleInput);
    const { askId, outcome } = createPendingAsk(spec, { conversationId: "conv-1" });
    assert.equal(hasPendingAsk(askId), true);
    assert.deepEqual(listPendingAsks().map((item) => item.askId), [askId]);
    // 非法应答抛错且 pending 保留，可改后重交
    assert.throws(() => answerPendingAsk(askId, { selected: ["nope"] }), /未知选项/);
    assert.equal(hasPendingAsk(askId), true);
    assert.equal(answerPendingAsk(askId, { selected: ["bold"] }), true);
    assert.deepEqual(await outcome, { status: "answered", selected: ["bold"], otherText: "" });
    assert.equal(hasPendingAsk(askId), false);
    // 已收尾的 ask 再答返回 false
    assert.equal(answerPendingAsk(askId, { selected: ["bold"] }), false);
    assert.equal(cancelPendingAsk(askId), false);
});

test("pending ask expires on timeout and cancels per conversation without touching others", async () => {
    const spec = validateAskSpec(singleInput);
    const expiring = createPendingAsk(spec, { timeoutMs: 20 });
    assert.deepEqual(await expiring.outcome, { status: "expired" });
    assert.equal(hasPendingAsk(expiring.askId), false);

    const mine = createPendingAsk(spec, { conversationId: "conv-a" });
    const other = createPendingAsk(spec, { conversationId: "conv-b" });
    const anonymous = createPendingAsk(spec, {});
    assert.equal(cancelConversationAsks("conv-a"), 1);
    assert.deepEqual(await mine.outcome, { status: "cancelled" });
    // 别的会话与无归属的 ask 不被误杀
    assert.equal(hasPendingAsk(other.askId), true);
    assert.equal(hasPendingAsk(anonymous.askId), true);
    assert.equal(cancelPendingAsk(other.askId), true);
    assert.deepEqual(await other.outcome, { status: "cancelled" });
    assert.equal(cancelPendingAsk(anonymous.askId), true);
    await anonymous.outcome;
});
