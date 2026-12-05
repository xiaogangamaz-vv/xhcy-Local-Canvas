import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server} from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { computeCanvasVersion} from "../canvas/state-summary.js";
import type { CanvasSnapshot} from "../canvas/types.js";
import { markStructuredState} from "./compaction-exemptions.js";
import { NativeHistoryStore, type NativeMessage} from "./native-history.js";
import { runNativeTurn} from "./native.js";

const testCostDir = fs.mkdtempSync(path.join(os.tmpdir(), "native-ag3-cost-"));

type SeenRequest = { body: { messages: Array<{ role: string; content?: unknown}>; tools?: Array<{ function?: { name?: string}}>}};

function listen(server: Server) {
return new Promise<string>((resolve) => {
server.listen(0, "127.0.0.1", () => {
const address = server.address();
resolve(`http://127.0.0.1:${typeof address === "object" && address? address.port: 0}`);
});
});
}

function sseText(res: import("node:http").ServerResponse, text: string) {
res.writeHead(200, { "content-type": "text/event-stream"});
res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text}}]})}\n\n`);
res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop"}]})}\n\ndata: [DONE]\n\n`);
}

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
return new Promise((resolve) => {
let raw = "";
req.on("data", (chunk) => (raw += chunk));
req.on("end", () => resolve(raw));
});
}

const isCompactionRequest = (request: SeenRequest) => typeof request.body.messages[0]?.content === "string" && request.body.messages[0].content.includes("检查点摘要器");

test("native turn injects the L0 canvas summary with its version, and tools stay the full set", async () => {
const seen: SeenRequest[] = [];
const server = createServer(async (req, res) => {
seen.push({ body: JSON.parse(await readBody(req)) as SeenRequest["body"]});
sseText(res, "好的。");
});
const baseUrl = await listen(server);
const snapshot: CanvasSnapshot = {
projectId: "proj-ag3",
nodes: [
{ id: "img-1", type: "image", title: "背心主图", position: { x: 0, y: 0}, width: 800, height: 800, metadata: { status: "success"}},
{ id: "txt-1", type: "text", title: "卖点", position: { x: 900, y: 0}, width: 340, height: 240, metadata: { locked: true}},
],
connections: [{ id: "c1", fromNodeId: "txt-1", toNodeId: "img-1"}],
selectedNodeIds: ["img-1"],
viewport: { x: 0, y: 0, k: 1},
};
try {
await runNativeTurn("看看画布", () => {}, {
callTool: async () => ({}),
modelConfig: { baseUrl, apiKey: "k", model: "m"},
costLedgerDir: testCostDir,
getCanvasSnapshot: () => snapshot,
});
assert.equal(seen.length, 1);
const request = seen[0] as SeenRequest;
const summaryMessage = request.body.messages.find((message) => message.role === "system" && typeof message.content === "string" && message.content.includes("以下是当前画布的结构摘要"));
assert.ok(summaryMessage, "main request must carry the L0 summary system message");
const summaryText = String(summaryMessage.content);
assert.ok(summaryText.includes(`版本 ${computeCanvasVersion(snapshot)}`));
assert.ok(summaryText.includes("img-1"));
assert.ok(summaryText.includes("txt-1"));
assert.ok(summaryText.includes("锁定"));
// 工具组装走 toolsForIntent 的默认全量分支：44 个工具一个不少，行为不回退。
assert.equal(request.body.tools?.length, 44);
} finally {
server.close();
}
});

test("native turn without a canvas snapshot injects no summary (previous behavior)", async () => {
const seen: SeenRequest[] = [];
const server = createServer(async (req, res) => {
seen.push({ body: JSON.parse(await readBody(req)) as SeenRequest["body"]});
sseText(res, "好的。");
});
const baseUrl = await listen(server);
try {
await runNativeTurn("你好", () => {}, {
callTool: async () => ({}),
modelConfig: { baseUrl, apiKey: "k", model: "m"},
costLedgerDir: testCostDir,
});
assert.equal(seen.length, 1);
assert.ok(!JSON.stringify(seen[0]?.body.messages).includes("画布状态摘要"));
} finally {
server.close();
}
});

test("compaction exempts structured-state messages: plan survives verbatim, summary covers only the rest", async () => {
const seen: SeenRequest[] = [];
const server = createServer(async (req, res) => {
const request = { body: JSON.parse(await readBody(req)) as SeenRequest["body"]};
seen.push(request);
if (isCompactionRequest(request)) {
sseText(res, "## 当前任务与画布\n继续推进。");
return;
}
sseText(res, "好的，继续。");
});
const baseUrl = await listen(server);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-ag3-compact-"));
const PLAN_TEXT = "【执行计划 v1】第一步建卖点库；第二步生成主图；第三步写详情页。PLANMARK-7f3a";
try {
const store = new NativeHistoryStore(dir);
const history: NativeMessage[] = [];
for (let turn = 1; turn <= 8; turn++) {
history.push({ role: "user", content: `第 ${turn} 轮需求`});
if (turn === 1) {
history.push(markStructuredState({ role: "assistant", content: PLAN_TEXT} as NativeMessage, "plan"));
history.push({ role: "assistant", content: "第一轮普通回复"});
} else {
history.push({ role: "assistant", content: `第 ${turn} 轮回复`});
}
}
// 17 条消息（首轮 3 条 + 其余 7 轮各 2 条），超过压缩触发线 14。
assert.equal(history.length, 17);
store.set("conv-ag3", history);
await runNativeTurn("继续下一轮", () => {}, {
callTool: async () => ({}),
modelConfig: { baseUrl, apiKey: "k", model: "m"},
historyStore: store,
costLedgerDir: testCostDir,
}, { conversationId: "conv-ag3"});

// 摘要请求不得包含计划原文（它根本没被喂给摘要模型）。
const compactionRequest = seen.find(isCompactionRequest);
assert.ok(compactionRequest);
assert.ok(!JSON.stringify(compactionRequest.body.messages).includes("PLANMARK-7f3a"));

const entry = store.getEntry("conv-ag3");
assert.ok(entry?.summary);
// head 共 11 条（前 5 轮），其中 1 条豁免 → 摘要只覆盖 10 条。
assert.equal(entry.summary.coversMessages, 10);
// 落盘历史里计划原文逐字还在，且存储层标记仍在（下一轮压缩继续豁免）。
const storedPlan = entry.messages.find((message) => typeof message.content === "string" && message.content.includes("PLANMARK-7f3a"));
assert.ok(storedPlan);
assert.equal(storedPlan.content, PLAN_TEXT);
assert.equal((storedPlan as { structuredState?: string}).structuredState, "plan");

// 主请求里计划以原文出现（在摘要之外独立保留），且请求里不带存储层标记字段。
const mainRequest = seen.find((request) =>!isCompactionRequest(request));
assert.ok(mainRequest);
assert.ok(JSON.stringify(mainRequest.body.messages).includes("PLANMARK-7f3a"));
assert.ok(!JSON.stringify(mainRequest.body).includes("structuredState"));
} finally {
server.close();
fs.rmSync(dir, { recursive: true, force: true});
}
});
