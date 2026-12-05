import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { CanvasSnapshot } from "../canvas/types.js";
import { FidelityStore } from "./fidelity.js";
import { NativeHistoryStore } from "./native-history.js";
import { runNativeTurn, type NativeDeps } from "./native.js";
import { PlanStore } from "./plans.js";

type SeenRequest = { kind: "classifier" | "planning" | "fidelity" | "review" | "main"; body: { messages: Array<{ role: string; content?: unknown }> } };

function listen(server: Server) {
    return new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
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
    if (first.includes("参考图分析器")) return "fidelity";
    if (first.includes("自检员")) return "review";
    return "main";
}

function sseText(res: import("node:http").ServerResponse, text: string) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
}

function sseToolCall(res: import("node:http").ServerResponse, name: string, args: string) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name, arguments: args } }] } }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
}

const FIDELITY_REPLY = JSON.stringify({
    items: [
        { id: "it-1", element: "粉色相机框", role: "product", mustPreserve: true, criterion: "相机框为粉色、形状完整", sourceRef: "img-1", sourceTitle: "手机壳图" },
        { id: "it-2", element: "小熊贴纸", role: "prop", mustPreserve: true, criterion: "小熊贴纸在右下角、图案清晰", sourceRef: "img-1", sourceTitle: "手机壳图" },
    ],
});

const REVIEW_REPLY = JSON.stringify({
    results: [
        { itemId: "it-1", verdict: "fail", evidence: "相机框是白色的，不是粉色" },
        { itemId: "it-2", verdict: "pass", evidence: "小熊贴纸在右下角、图案清晰" },
    ],
});

const snapshot: CanvasSnapshot = {
    projectId: "proj-ag4",
    nodes: [
        { id: "img-1", type: "image", title: "手机壳图", position: { x: 0, y: 0 }, width: 800, height: 800 },
        { id: "img-2", type: "image", title: "参考", position: { x: 900, y: 0 }, width: 400, height: 400 },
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
    fidelityStore: FidelityStore;
    close: () => void;
};

async function startHarness(
    replies: { fidelity?: string; review?: string; mainTexts?: string[]; mainToolCall?: { name: string; args: string } | null; mainToolCalls?: number },
    answerAsk: (spec: Record<string, unknown>) => unknown,
    selectedNodeIds: string[] = ["img-1"],
) {
    const seen: SeenRequest[] = [];
    let mainCount = 0;
    const server = createServer(async (req, res) => {
        const body = JSON.parse(await readBody(req)) as SeenRequest["body"];
        const kind = kindOf(body);
        seen.push({ kind, body });
        if (kind === "fidelity") return sseText(res, replies.fidelity ?? FIDELITY_REPLY);
        if (kind === "review") return sseText(res, replies.review ?? REVIEW_REPLY);
        if (kind === "main") {
            mainCount += 1;
            const toolCalls = replies.mainToolCalls ?? (replies.mainToolCall ? 1 : 0);
            if (mainCount <= toolCalls && replies.mainToolCall) return sseToolCall(res, replies.mainToolCall.name, replies.mainToolCall.args);
            return sseText(res, replies.mainTexts?.[mainCount - toolCalls - 1] ?? "好的。");
        }
        return sseText(res, "好的。");
    });
    const baseUrl = await listen(server);
    const events: Harness["events"] = [];
    const asks: Harness["asks"] = [];
    const snap: CanvasSnapshot = { ...snapshot, selectedNodeIds };
    const harness: Harness = {
        baseUrl,
        seen,
        events,
        asks,
        historyStore: new NativeHistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), "ag4-history-"))),
        planStore: new PlanStore(fs.mkdtempSync(path.join(os.tmpdir(), "ag4-plans-"))),
        fidelityStore: new FidelityStore(fs.mkdtempSync(path.join(os.tmpdir(), "ag4-fidelity-"))),
        close: () => server.close(),
    };
    harnessDeps.set(harness, { answerAsk, snapshot: snap });
    return harness;
}

const harnessDeps = new WeakMap<Harness, { answerAsk: (spec: Record<string, unknown>) => unknown; snapshot: CanvasSnapshot }>();

function depsFor(harness: Harness): NativeDeps {
    const { answerAsk, snapshot: snap } = harnessDeps.get(harness)!;
    return {
        callTool: async (name, input) => {
            if (name === "ask_user") {
                const spec = input as Record<string, unknown>;
                harness.asks.push(spec);
                return answerAsk(spec);
            }
            if (name === "generation_get_status") {
                return { items: [{ nodeId: "gen-1", status: "completed", resultImage: "data:image/png;base64,AAA" }] };
            }
            return {};
        },
        modelConfig: { baseUrl: harness.baseUrl, apiKey: "k", model: "m" },
        historyStore: harness.historyStore,
        planStore: harness.planStore,
        fidelityStore: harness.fidelityStore,
        intentClassification: false,
        costLedgerDir: fs.mkdtempSync(path.join(os.tmpdir(), "ag4-cost-")),
        retryDelaysMs: [1],
        getCanvasSnapshot: () => snap,
    };
}

function emitFor(harness: Harness) {
    return (type: string, payload: unknown) => {
        harness.events.push({ type, payload: (payload ?? {}) as Record<string, unknown> });
    };
}

function messageTexts(body: SeenRequest["body"]): string[] {
    const out: string[] = [];
    for (const message of body.messages) {
        if (typeof message.content === "string") out.push(message.content);
        else if (Array.isArray(message.content)) {
            for (const part of message.content) {
                const record = part as { type?: string; text?: string };
                if (record.type === "text" && record.text) out.push(record.text);
            }
        }
    }
    return out;
}

function reviewEvents(harness: Harness): Array<Record<string, unknown>> {
    return harness.events
        .filter((event) => event.type === "agent_event" && (event.payload as { type?: string }).type === "review.updated")
        .map((event) => event.payload.review as Record<string, unknown>);
}

function agentLogs(harness: Harness): string[] {
    return harness.events.filter((event) => event.type === "agent_log").map((event) => String((event.payload as { text?: string }).text || ""));
}

const ATTACHMENTS = [{ name: "vest.png", type: "image/png", dataUrl: "data:image/png;base64,AAA" }];
const ATTACHMENT_REFS = [{ id: "att-1", name: "vest.png", nodeId: "img-1" }];

test("多义指代候选 ≥2 时弹点选卡，用户点选后主模型收到点名目标的注记", async () => {
    const harness = await startHarness({}, () => ({ status: "answered", selected: ["img-2"] }), ["img-1", "img-2"]);
    try {
        const result = await runNativeTurn("把那个往左移", emitFor(harness), depsFor(harness), { conversationId: "conv-amb" });
        assert.equal(result.error, "");
        assert.equal(harness.asks.length, 1);
        const options = harness.asks[0].options as Array<{ id: string }>;
        assert.deepEqual(options.map((option) => option.id), ["img-1", "img-2"]);
        const main = harness.seen.find((request) => request.kind === "main")!;
        assert.ok(messageTexts(main.body).some((text) => text.includes("节点 img-2")), "主模型应收到点选目标注记");
    } finally {
        harness.close();
    }
});

test("多义指代用户未作答时不猜目标、注记不要猜并继续", async () => {
    const harness = await startHarness({}, () => ({ status: "expired" }), ["img-1", "img-2"]);
    try {
        const result = await runNativeTurn("把那个往左移", emitFor(harness), depsFor(harness), { conversationId: "conv-amb2" });
        assert.equal(result.error, "");
        assert.equal(harness.asks.length, 1);
        const main = harness.seen.find((request) => request.kind === "main")!;
        assert.ok(messageTexts(main.body).some((text) => text.includes("不要猜测目标节点")));
    } finally {
        harness.close();
    }
});

test("创作意图 + 参考图：先产保真清单、清单注入主模型上下文、落库", async () => {
    const harness = await startHarness({}, () => ({}));
    try {
        const result = await runNativeTurn("给这件背心做主图", emitFor(harness), depsFor(harness), {
            conversationId: "conv-fid",
            attachments: ATTACHMENTS,
            attachmentRefs: ATTACHMENT_REFS,
        });
        assert.equal(result.error, "");
        assert.ok(harness.seen.some((request) => request.kind === "fidelity"), "应发起参考图分析调用");
        const main = harness.seen.find((request) => request.kind === "main")!;
        assert.ok(messageTexts(main.body).some((text) => text.includes("粉色相机框")), "主模型上下文应含清单条目");
        const saved = harness.fidelityStore.latestForConversation("conv-fid");
        assert.equal(saved?.items.length, 2);
        assert.equal(saved?.status, "active");
        assert.equal(saved?.reviewRounds, 0);
    } finally {
        harness.close();
    }
});

test("有参考图但无视觉输入时不编造清单、不发起分析调用", async () => {
    const harness = await startHarness({}, () => ({}));
    try {
        const result = await runNativeTurn("给这件背心做主图", emitFor(harness), depsFor(harness), {
            conversationId: "conv-novision",
            attachmentRefs: ATTACHMENT_REFS,
        });
        assert.equal(result.error, "");
        assert.ok(!harness.seen.some((request) => request.kind === "fidelity"), "无视觉输入时不应发起分析调用");
        assert.ok(agentLogs(harness).some((text) => text.includes("看不清不许猜")));
        assert.equal(harness.fidelityStore.latestForConversation("conv-novision"), undefined);
    } finally {
        harness.close();
    }
});

test("结果图回来后跑一轮自检：fail 项走编辑路径、一轮后不再重检", async () => {
    const harness = await startHarness(
        { mainToolCall: { name: "generation_get_status", args: "{}" }, mainToolCalls: 2, mainTexts: ["好的。"] },
        () => ({}),
    );
    try {
        const result = await runNativeTurn("给这件背心做主图", emitFor(harness), depsFor(harness), {
            conversationId: "conv-rev",
            attachments: ATTACHMENTS,
            attachmentRefs: ATTACHMENT_REFS,
        });
        assert.equal(result.error, "");
        // 自检只跑一轮：两次 generation_get_status 回图，但 review 调用只有一次。
        assert.equal(harness.seen.filter((request) => request.kind === "review").length, 1);
        const reviews = reviewEvents(harness);
        assert.equal(reviews.length, 1);
        assert.equal(reviews[0].failed, 1);
        assert.equal(reviews[0].passed, 1);
        const repairs = reviews[0].repairs as Array<{ itemId: string; path: string }>;
        assert.deepEqual(repairs, [{ itemId: "it-1", path: "edit", reason: "优先走编辑路径（以结果图为参考的再次生成，只改该项）" }]);
        // 修复提示回填给主模型：走编辑路径、带 fail 项证据；第二轮回图后记一轮封顶日志。
        const mains = harness.seen.filter((request) => request.kind === "main");
        assert.ok(mains.length >= 2);
        assert.ok(messageTexts(mains[1].body).some((text) => text.includes("走编辑路径") && text.includes("相机框是白色的，不是粉色")));
        assert.ok(agentLogs(harness).some((text) => text.includes("自检已用完 1 轮")));
        // 清单落库状态：已检一轮、仍有 fail 待用户裁决。
        const saved = harness.fidelityStore.latestForConversation("conv-rev");
        assert.equal(saved?.reviewRounds, 1);
        assert.equal(saved?.status, "reported");
    } finally {
        harness.close();
    }
});
