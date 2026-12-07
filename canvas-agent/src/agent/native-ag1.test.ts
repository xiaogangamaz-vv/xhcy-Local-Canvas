import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { toolCatalog, toolsForIntent } from "../canvas/tool-catalog.js";
import type { CanvasSnapshot } from "../canvas/types.js";
import { NativeHistoryStore } from "./native-history.js";
import { runNativeTurn, type NativeDeps } from "./native.js";
import { advancePlanStep, beginPlanExecution, confirmPlan, createPlan, normalizePlanSteps, PlanStore, revisePlan } from "./plans.js";

type SeenRequest = { kind: "classifier" | "planning" | "main"; body: { messages: Array<{ role: string; content?: unknown }>; tools?: Array<{ function?: { name?: string } }> } };

function listen(server: Server) {
    return new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
}

function sseText(res: import("node:http").ServerResponse, text: string) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
}

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
    return new Promise((resolve) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => resolve(raw));
    });
}

function kindOf(body: SeenRequest["body"]): SeenRequest["kind"] {
    const first = String(body.messages[0]?.content ?? "");
    if (first.includes("意图分类器")) return "classifier";
    if (first.includes("任务规划器")) return "planning";
    return "main";
}

const PLAN_REPLY = JSON.stringify({
    title: "背心主图套图",
    steps: [
        { action: "分析产品图卖点", expectedOutput: "卖点清单", estimatedPaidCalls: 0 },
        { action: "生成白底主图", expectedOutput: "主图节点", estimatedPaidCalls: 2 },
        { action: "排版成套并汇报", expectedOutput: "套图节点组", estimatedPaidCalls: 0 },
    ],
});

const snapshot: CanvasSnapshot = {
    projectId: "proj-ag1",
    nodes: [
        { id: "img-1", type: "image", title: "主图", position: { x: 0, y: 0 }, width: 800, height: 800 },
        { id: "txt-1", type: "text", title: "卖点", position: { x: 900, y: 0 }, width: 340, height: 240 },
    ],
    connections: [],
    selectedNodeIds: ["img-1"],
    viewport: { x: 0, y: 0, k: 1 },
};

type Harness = {
    baseUrl: string;
    seen: SeenRequest[];
    events: Array<{ type: string; payload: Record<string, unknown> }>;
    asks: Array<Record<string, unknown>>;
    historyStore: NativeHistoryStore;
    planStore: PlanStore;
    close: () => void;
};

/** 假上游：按系统提示区分分类/规划/主请求并回放固定回复；ask_user 由注入的 answerAsk 决定结局。 */
async function startHarness(replies: { classifier?: string; planning?: string; main?: string; mainStatus?: number }, answerAsk: (spec: Record<string, unknown>) => unknown) {
    const seen: SeenRequest[] = [];
    const server = createServer(async (req, res) => {
        const body = JSON.parse(await readBody(req)) as SeenRequest["body"];
        const kind = kindOf(body);
        seen.push({ kind, body });
        if (kind === "main" && replies.mainStatus) {
            res.writeHead(replies.mainStatus, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "上游故障" } }));
            return;
        }
        sseText(res, kind === "classifier" ? (replies.classifier ?? "") : kind === "planning" ? (replies.planning ?? PLAN_REPLY) : (replies.main ?? "好的。"));
    });
    const baseUrl = await listen(server);
    const events: Harness["events"] = [];
    const asks: Harness["asks"] = [];
    const harness: Harness = {
        baseUrl,
        seen,
        events,
        asks,
        historyStore: new NativeHistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), "ag1-history-"))),
        planStore: new PlanStore(fs.mkdtempSync(path.join(os.tmpdir(), "ag1-plans-"))),
        close: () => server.close(),
    };
    harnessDeps.set(harness, answerAsk);
    return harness;
}

const harnessDeps = new WeakMap<Harness, (spec: Record<string, unknown>) => unknown>();

function depsFor(harness: Harness): NativeDeps {
    const answerAsk = harnessDeps.get(harness)!;
    return {
        callTool: async (name, input) => {
            if (name === "ask_user") {
                const spec = input as Record<string, unknown>;
                harness.asks.push(spec);
                return answerAsk(spec);
            }
            return {};
        },
        modelConfig: { baseUrl: harness.baseUrl, apiKey: "k", model: "m" },
        historyStore: harness.historyStore,
        planStore: harness.planStore,
        intentClassification: true,
        costLedgerDir: fs.mkdtempSync(path.join(os.tmpdir(), "ag1-cost-")),
        retryDelaysMs: [1],
        getCanvasSnapshot: () => snapshot,
    };
}

function emitFor(harness: Harness) {
    return (type: string, payload: unknown) => {
        harness.events.push({ type, payload: (payload ?? {}) as Record<string, unknown> });
    };
}

function toolNamesOf(request: SeenRequest): string[] {
    return (request.body.tools ?? []).map((tool) => String(tool.function?.name));
}

function paidNames(names: string[]): string[] {
    return names.filter((name) => toolCatalog[name as keyof typeof toolCatalog]?.effect === "paid");
}

test("operate intent via rules: no classifier call, tool subset excludes every paid tool", async () => {
    const harness = await startHarness({}, () => ({}));
    try {
        const result = await runNativeTurn("把选中的节点往左移", emitFor(harness), depsFor(harness), { conversationId: "conv-op" });
        assert.equal(result.error, "");
        assert.deepEqual(harness.seen.map((request) => request.kind), ["main"]);
        const names = toolNamesOf(harness.seen[0]);
        assert.deepEqual(new Set(names), new Set(toolsForIntent("operate")));
        assert.deepEqual(paidNames(names), []);
    } finally {
        harness.close();
    }
});

test("wrapped panel prompt classifies by the raw user utterance, not the wrapper (regression: mode prefix + screenshot note broke the operate short-command gate)", async () => {
    const harness = await startHarness({}, () => ({}));
    try {
        // 包装形状按 web 源码重建：withCreationModePrefix（剧本原创前缀 + "\n\n"）+ 原话 + 面板追加的截图说明后缀。
        const wrapped = "当前模式：剧本原创。请根据我的想法创作原创剧本：先给出故事梗概、人物设定和分场大纲，再逐场写出完整剧本（场景、动作与对白）。\n\n把选中的节点往左移\n附带一张当前画布（选区/视口）截图，与 canvas_get_state 返回的结构为同一区域。";
        const result = await runNativeTurn(wrapped, emitFor(harness), depsFor(harness), { conversationId: "conv-wrapped", rawUserText: "把选中的节点往左移" });
        assert.equal(result.error, "");
        assert.deepEqual(harness.seen.map((request) => request.kind), ["main"]);
        const names = toolNamesOf(harness.seen[0]);
        assert.deepEqual(new Set(names), new Set(toolsForIntent("operate")));
        assert.deepEqual(paidNames(names), []);
    } finally {
        harness.close();
    }
});

test("ask intent via rules: tools are the readonly subset only", async () => {
    const harness = await startHarness({}, () => ({}));
    try {
        const result = await runNativeTurn("什么是节点？", emitFor(harness), depsFor(harness), { conversationId: "conv-ask" });
        assert.equal(result.error, "");
        assert.deepEqual(harness.seen.map((request) => request.kind), ["main"]);
        const names = toolNamesOf(harness.seen[0]);
        assert.deepEqual(new Set(names), new Set(toolsForIntent("ask")));
        assert.ok(names.every((name) => toolCatalog[name as keyof typeof toolCatalog]?.effect === "readonly"));
    } finally {
        harness.close();
    }
});

test("create intent: classifier -> plan -> user confirms -> plan executes and advances one step per successful turn", async () => {
    const harness = await startHarness(
        { classifier: '{"intent":"create","targets":[],"confidence":0.92}', main: "第一步做完了。" },
        () => ({ status: "answered", selected: ["execute"], otherText: "" }),
    );
    try {
        const result = await runNativeTurn("帮我把这个产品做得好看一点", emitFor(harness), depsFor(harness), { conversationId: "conv-create" });
        assert.equal(result.error, "");
        assert.deepEqual(harness.seen.map((request) => request.kind), ["classifier", "planning", "main"]);
        // create 意图工具是全量。
        assert.equal(toolNamesOf(harness.seen[2]).length, 44);
        // 主请求带计划上下文且聚焦第 1 步。
        const mainMessages = JSON.stringify(harness.seen[2].body.messages);
        assert.ok(mainMessages.includes("以下是当前正在执行的计划"));
        assert.ok(mainMessages.includes("本轮聚焦第 1 步：分析产品图卖点"));
        // 计划落库并按步推进：确认执行后第 1 步在本轮收尾标 done、第 2 步点亮。
        const plan = harness.planStore.latestForConversation("conv-create");
        assert.ok(plan);
        assert.equal(plan.status, "executing");
        assert.deepEqual(plan.steps.map((step) => step.status), ["done", "running", "pending"]);
        // 计划事件两条都发过，plan.detail 带完整计划 id。
        const planEvents = harness.events.filter((event) => event.type === "agent_event" && (event.payload.type === "plan.updated" || event.payload.type === "plan.detail"));
        assert.ok(planEvents.some((event) => event.payload.type === "plan.updated"));
        const detail = planEvents.find((event) => event.payload.type === "plan.detail");
        assert.equal((detail?.payload.plan as { id?: string })?.id, plan.id);
        // 历史里有带 plan 豁免标记的计划消息。
        const entry = harness.historyStore.getEntry("conv-create");
        assert.ok(entry?.messages.some((message) => (message as { structuredState?: string }).structuredState === "plan" && String(message.content).includes(plan.id)));
        // 确认卡只问了一次（计划确认），选项含 execute。
        assert.equal(harness.asks.length, 1);
        assert.ok(JSON.stringify(harness.asks[0]).includes('"execute"'));
    } finally {
        harness.close();
    }
});

test("low-confidence classification asks the user; picking operate narrows tools and skips planning", async () => {
    const harness = await startHarness({ classifier: '{"intent":"create","targets":[],"confidence":0.3}', main: "已按操作处理。" }, () => ({ status: "answered", selected: ["operate"], otherText: "" }));
    try {
        const result = await runNativeTurn("嗯……弄一下吧", emitFor(harness), depsFor(harness), { conversationId: "conv-low" });
        assert.equal(result.error, "");
        assert.deepEqual(harness.seen.map((request) => request.kind), ["classifier", "main"]);
        assert.equal(harness.asks.length, 1);
        const names = toolNamesOf(harness.seen[1]);
        assert.deepEqual(new Set(names), new Set(toolsForIntent("operate")));
        assert.deepEqual(paidNames(names), []);
        assert.equal(harness.planStore.latestForConversation("conv-low"), undefined);
    } finally {
        harness.close();
    }
});

test("classifier garbage plus a failing ask channel falls back to the full tool set, turn still completes", async () => {
    const harness = await startHarness({ classifier: "我不太确定", main: "你好。" }, () => {
        throw new Error("没有可用的提问通道");
    });
    try {
        const result = await runNativeTurn("嗯……弄一下吧", emitFor(harness), depsFor(harness), { conversationId: "conv-fallback" });
        assert.equal(result.error, "");
        assert.deepEqual(harness.seen.map((request) => request.kind), ["classifier", "main"]);
        assert.equal(toolNamesOf(harness.seen[1]).length, 44);
    } finally {
        harness.close();
    }
});

test("plan left unconfirmed stays a draft, injects a do-not-execute note, and never advances", async () => {
    const harness = await startHarness(
        { classifier: '{"intent":"create","targets":[],"confidence":0.92}', main: "好的，计划先放着。" },
        () => ({ status: "answered", selected: ["hold"], otherText: "" }),
    );
    try {
        const result = await runNativeTurn("帮我把这个产品做得好看一点", emitFor(harness), depsFor(harness), { conversationId: "conv-hold" });
        assert.equal(result.error, "");
        assert.deepEqual(harness.seen.map((request) => request.kind), ["classifier", "planning", "main"]);
        const plan = harness.planStore.latestForConversation("conv-hold");
        assert.ok(plan);
        assert.equal(plan.status, "draft");
        assert.deepEqual(plan.steps.map((step) => step.status), ["pending", "pending", "pending"]);
        assert.ok(JSON.stringify(harness.seen[2].body.messages).includes("尚未确认执行"));
    } finally {
        harness.close();
    }
});

test("an executing plan continues across turns; a mid-flight revision is picked up at the step boundary", async () => {
    const harness = await startHarness({ classifier: '{"intent":"create","targets":[],"confidence":0.9}', main: "第二步做完了。" }, () => ({}));
    try {
        // 预置：计划 v1 执行中（第 1 步已完成、第 2 步在跑），随后被修订出 v2（第 2 步动作变更）。
        const plan = createPlan({
            intent: "create",
            title: "背心主图套图",
            steps: normalizePlanSteps([
                { action: "分析产品图卖点", estimatedPaidCalls: 0 },
                { action: "生成白底主图", estimatedPaidCalls: 2 },
                { action: "排版成套并汇报", estimatedPaidCalls: 0 },
            ]),
            canvasVersion: null,
            conversationId: "conv-continue",
        });
        harness.planStore.save(plan);
        confirmPlan(harness.planStore, plan.id);
        beginPlanExecution(harness.planStore, plan.id);
        advancePlanStep(harness.planStore, plan.id, "done");
        const v2 = revisePlan(harness.planStore.get(plan.id)!, { updates: [{ index: 2, action: "生成白底主图（改用新参考图）" }] });
        harness.planStore.save(v2);

        const result = await runNativeTurn("继续下一步", emitFor(harness), depsFor(harness), { conversationId: "conv-continue" });
        assert.equal(result.error, "");
        // 续跑不重新规划：只有分类 + 主请求。
        assert.deepEqual(harness.seen.map((request) => request.kind), ["classifier", "main"]);
        // 主请求带的是 v2 的计划上下文。
        const mainMessages = JSON.stringify(harness.seen[1].body.messages);
        assert.ok(mainMessages.includes("生成白底主图（改用新参考图）"));
        assert.ok(mainMessages.includes("v2"));
        // 本轮收尾在 v2 上推进：第 2 步 done、第 3 步点亮，计划仍执行中。
        const latest = harness.planStore.get(plan.id);
        assert.equal(latest?.version, 2);
        assert.equal(latest?.status, "executing");
        assert.deepEqual(latest?.steps.map((step) => step.status), ["done", "done", "running"]);
    } finally {
        harness.close();
    }
});

test("a failed turn under an executing plan marks the current step and the plan failed", async () => {
    const harness = await startHarness({ classifier: '{"intent":"create","targets":[],"confidence":0.9}', mainStatus: 500 }, () => ({}));
    try {
        const plan = createPlan({
            intent: "create",
            title: "背心主图套图",
            steps: normalizePlanSteps([
                { action: "分析产品图卖点", estimatedPaidCalls: 0 },
                { action: "生成白底主图", estimatedPaidCalls: 2 },
            ]),
            canvasVersion: null,
            conversationId: "conv-fail",
        });
        harness.planStore.save(plan);
        confirmPlan(harness.planStore, plan.id);
        beginPlanExecution(harness.planStore, plan.id);

        const result = await runNativeTurn("继续下一步", emitFor(harness), depsFor(harness), { conversationId: "conv-fail" });
        assert.notEqual(result.error, "");
        const latest = harness.planStore.get(plan.id);
        assert.equal(latest?.status, "failed");
        assert.equal(latest?.steps[0].status, "failed");
        assert.equal(latest?.steps[1].status, "pending");
    } finally {
        harness.close();
    }
});

test("subagent turns skip classification and planning entirely", async () => {
    const harness = await startHarness({}, () => ({}));
    try {
        const result = await runNativeTurn("帮我把这个产品做得好看一点", emitFor(harness), depsFor(harness), { subagent: { parentTxnId: "txn-parent", parentConversationId: "conv-parent" } });
        assert.equal(result.error, "");
        assert.deepEqual(harness.seen.map((request) => request.kind), ["main"]);
        const names = toolNamesOf(harness.seen[0]);
        assert.ok(!names.includes("ask_user"));
        assert.ok(names.length < 44);
    } finally {
        harness.close();
    }
});
