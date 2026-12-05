import assert from "node:assert/strict";
import test from "node:test";

import type { CanvasSnapshot } from "../canvas/types.js";
import { classifyIntentByRules, classifyTurnIntent, intentFromAskOutcome, parseIntentClassification, resolveTargetNodes } from "./intent.js";

const snapshot: CanvasSnapshot = {
    projectId: "proj-intent",
    nodes: [
        { id: "img-1", type: "image", title: "主图", position: { x: 0, y: 0 }, width: 800, height: 800 },
        { id: "txt-1", type: "text", title: "卖点", position: { x: 900, y: 0 }, width: 340, height: 240 },
    ],
    connections: [],
    selectedNodeIds: ["img-1"],
    viewport: { x: 0, y: 0, k: 1 },
};

function ruled(prompt: string, snap: CanvasSnapshot | null = snapshot) {
    return classifyIntentByRules(prompt, snap);
}

test("rules: operate short commands hit without a model call", () => {
    for (const prompt of ["把选中的节点往左移", "删掉这个节点", "将图片放大", "把「卖点」和「主图」连接起来", "选中所有图片节点", "把节点移到左上角", "对齐这些节点"]) {
        const result = ruled(prompt);
        assert.equal(result?.intent, "operate", prompt);
        assert.equal(result?.source, "rules", prompt);
    }
    // 引号标题解析出目标节点。
    assert.deepEqual(ruled("把「卖点」和「主图」连接起来")?.targets, ["txt-1", "img-1"]);
    // 指代词带上选区。
    assert.deepEqual(ruled("删掉这个节点")?.targets, ["img-1"]);
});

test("rules: create strong signals hit", () => {
    for (const prompt of ["帮我做一套背心电商主图", "生成一张海报图", "帮我画一张插画", "做一套详情页", "设计一套 banner", "生成主图"]) {
        assert.equal(ruled(prompt)?.intent, "create", prompt);
    }
});

test("rules: registered workflow keywords hit pipeline", () => {
    for (const prompt of ["把这件衣服的图案提取出来", "给这批图批量套图", "把图案提取一下", "抠图提取这件衣服的图案", "配音批处理这几段", "提取图案并转矢量"]) {
        assert.equal(ruled(prompt)?.intent, "pipeline", prompt);
    }
});

test("rules: edit needs a modification signal plus a resolvable target", () => {
    for (const prompt of ["把这张图往左挪一点", "把「主图」换成红色背景", "再亮一点", "把「主图」改成黑白风格", "把「主图」调整一下亮度", "把这张往右移"]) {
        assert.equal(ruled(prompt)?.intent, "edit", prompt);
    }
    // 有修改信号但没有任何可解析目标（无选区快照）时不拍板，落模型通道。
    assert.equal(ruled("把背景换成红色", { ...snapshot, selectedNodeIds: [] }), null);
});

test("rules: pure questions hit ask", () => {
    for (const prompt of ["什么是节点？", "为什么生成失败了？", "如何使用主体库", "画布和项目有什么区别？", "介绍一下分镜功能", "能不能导出 PSD？"]) {
        assert.equal(ruled(prompt)?.intent, "ask", prompt);
    }
});

test("rules: mixed or signal-free prompts return null (no guessing)", () => {
    // 修改 + 创作双强信号：混合要求不拍板。
    assert.equal(ruled("把主图换成新的，再做一套详情页"), null);
    // 操作动词（选中）+ 修改信号（改成）同时出现同样不拍板。
    assert.equal(ruled("将选中的图片改成黑白风格"), null);
    // 没有任何信号。
    assert.equal(ruled("帮我看看这个"), null);
    assert.equal(ruled("生成图片"), null);
    assert.equal(ruled("   "), null);
});

test("resolveTargetNodes: quoted titles, references, unknown titles", () => {
    assert.deepEqual(resolveTargetNodes("把「卖点」删了", snapshot), ["txt-1"]);
    assert.deepEqual(resolveTargetNodes("把「不存在的标题」删了", snapshot), []);
    assert.deepEqual(resolveTargetNodes("把它删了", snapshot), ["img-1"]);
    assert.deepEqual(resolveTargetNodes("随便看看", null), []);
});

test("parseIntentClassification: fences, target filtering, confidence clamp, bad shapes", () => {
    const parsed = parseIntentClassification('```json\n{"intent":"edit","targets":["img-1","ghost-9"],"confidence":1.4}\n```', snapshot);
    assert.deepEqual(parsed, { intent: "edit", targets: ["img-1"], confidence: 1 });
    assert.throws(() => parseIntentClassification("不是 JSON", snapshot));
    assert.throws(() => parseIntentClassification('{"intent":"dance","targets":[],"confidence":0.9}', snapshot));
    assert.equal(parseIntentClassification('{"intent":"ask","targets":[],"confidence":"high"}', snapshot).confidence, 0);
});

test("classifyTurnIntent: model channel resolves what rules cannot", async () => {
    let calls = 0;
    const result = await classifyTurnIntent({
        prompt: "帮我把这个产品做得好看一点",
        snapshot,
        chat: async () => {
            calls += 1;
            return '{"intent":"create","targets":[],"confidence":0.92}';
        },
    });
    assert.equal(calls, 1);
    assert.equal(result.intent, "create");
    assert.equal(result.source, "model");
    assert.equal(result.needsConfirmation, false);
});

test("classifyTurnIntent: rules hit never calls the model", async () => {
    let calls = 0;
    const result = await classifyTurnIntent({
        prompt: "什么是节点？",
        snapshot,
        chat: async () => {
            calls += 1;
            return "{}";
        },
    });
    assert.equal(calls, 0);
    assert.equal(result.intent, "ask");
});

test("classifyTurnIntent: low confidence, garbage and chat failure all ask for confirmation instead of guessing", async () => {
    const low = await classifyTurnIntent({ prompt: "嗯……弄一下吧", snapshot, chat: async () => '{"intent":"create","targets":[],"confidence":0.3}' });
    assert.equal(low.intent, null);
    assert.equal(low.needsConfirmation, true);
    assert.match(low.reason, /低于阈值/);

    const garbage = await classifyTurnIntent({ prompt: "嗯……弄一下吧", snapshot, chat: async () => "好的我来处理" });
    assert.equal(garbage.intent, null);
    assert.equal(garbage.needsConfirmation, true);
    assert.equal(garbage.source, "fallback");

    const failed = await classifyTurnIntent({
        prompt: "嗯……弄一下吧",
        snapshot,
        chat: async () => {
            throw new Error("上游 500");
        },
    });
    assert.equal(failed.intent, null);
    assert.equal(failed.needsConfirmation, true);
    assert.match(failed.reason, /上游 500/);

    // 阈值可配：把阈值降到 0.3 以下，同一份低置信度结果被采信。
    const lowered = await classifyTurnIntent({ prompt: "嗯……弄一下吧", snapshot, threshold: 0.25, chat: async () => '{"intent":"create","targets":[],"confidence":0.3}' });
    assert.equal(lowered.intent, "create");
    assert.equal(lowered.needsConfirmation, false);
});

test("intentFromAskOutcome: only an answered known intent counts", () => {
    assert.equal(intentFromAskOutcome({ status: "answered", selected: ["operate"], otherText: "" }), "operate");
    assert.equal(intentFromAskOutcome({ status: "cancelled" }), null);
    assert.equal(intentFromAskOutcome({ status: "expired" }), null);
    assert.equal(intentFromAskOutcome({ status: "answered", selected: ["whatever"] }), null);
    assert.equal(intentFromAskOutcome(null), null);
    assert.equal(intentFromAskOutcome("answered"), null);
});
