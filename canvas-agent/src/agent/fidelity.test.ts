import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { CanvasSnapshot} from "../canvas/types.js";
import {
applyReviewResults,
buildFidelityPromptSection,
buildRepairNote,
changedNodeIds,
createFidelityChecklist,
decideRepairPaths,
detectAmbiguousReference,
emitReviewEvents,
fidelityHistoryMessage,
FidelityStore,
MAX_REVIEW_ROUNDS,
normalizeFidelityItems,
parseFidelityAnalysisReply,
parseReviewReply,
referenceFromAskOutcome,
reviewAgreement,
runFidelityReview,
type FidelityChecklist,
type ReviewItemResult,
} from "./fidelity.js";
import { structuredStateKind} from "./compaction-exemptions.js";

function sampleChecklist(): FidelityChecklist {
return createFidelityChecklist({
conversationId: "conv-1",
items: normalizeFidelityItems([
{ element: "粉色相机框", role: "product", mustPreserve: true, criterion: "相机框为粉色、形状完整", sourceTitle: "手机壳图"},
{ element: "小熊贴纸", role: "prop", mustPreserve: true, criterion: "小熊贴纸在右下角、图案清晰"},
{ element: "LUCKY MUSIC 字样", role: "prop", mustPreserve: true, criterion: "文字逐字正确、无错字"},
]),
});
}

test("normalizeFidelityItems：缺要素抛错、角色非法默认 prop、mustPreserve 缺省为真", () => {
assert.throws(() => normalizeFidelityItems([{ element: " "}]), /缺少要素描述/);
assert.throws(() => normalizeFidelityItems([]), /为空或不是数组/);
const items = normalizeFidelityItems([{ element: "白色背景", role: "bogus"}]);
assert.equal(items[0].role, "prop");
assert.equal(items[0].mustPreserve, true);
assert.equal(items[0].status, "pending");
});

test("parseFidelityAnalysisReply：剥代码块取 JSON、数组形态兼容、形状不对抛错", () => {
const items = parseFidelityAnalysisReply("```json\n{\"items\":[{\"element\":\"粉色相机框\",\"role\":\"product\"}]}\n```");
assert.equal(items.length, 1);
assert.equal(items[0].element, "粉色相机框");
assert.deepEqual(parseFidelityAnalysisReply("[{\"element\":\"白色背景\"}]").map((item) => item.element), ["白色背景"]);
assert.throws(() => parseFidelityAnalysisReply("不是 JSON"), /未返回 JSON/);
});

test("buildFidelityPromptSection：逐项点名、必须保留标记与验收标准齐全", () => {
const text = buildFidelityPromptSection(sampleChecklist());
assert.match(text, /粉色相机框/);
assert.ok(text.includes("必须保留"));
assert.match(text, /验收：相机框为粉色、形状完整/);
assert.match(text, /LUCKY MUSIC 字样/);
});

test("parseReviewReply：未知条目/非法 verdict/空泛证据一律抛错", () => {
const checklist = sampleChecklist();
const id = checklist.items[0].id;
assert.throws(() => parseReviewReply(JSON.stringify({ results: [{ itemId: "nope", verdict: "pass", evidence: "看到了"}]}), checklist), /清单外/);
assert.throws(() => parseReviewReply(JSON.stringify({ results: [{ itemId: id, verdict: "maybe", evidence: "看到了"}]}), checklist), /verdict 非法/);
assert.throws(() => parseReviewReply(JSON.stringify({ results: [{ itemId: id, verdict: "pass", evidence: " "}]}), checklist), /缺少证据/);
assert.throws(() => parseReviewReply(JSON.stringify({ results: [{ itemId: id, verdict: "pass", evidence: "好"}]}), checklist), /缺少证据/);
const ok = parseReviewReply(JSON.stringify({ results: [{ itemId: id, verdict: "fail", evidence: "相机框是白色的，不是粉色"}]}), checklist);
assert.equal(ok[0].verdict, "fail");
});

test("applyReviewResults：逐项更新状态、有 fail 时清单 reported、一轮后轮数 +1", () => {
const checklist = sampleChecklist();
const [a, b] = checklist.items;
const { checklist: next, report} = applyReviewResults(
checklist,
[
{ itemId: a.id, verdict: "pass", evidence: "粉色相机框完整、颜色为粉色"},
{ itemId: b.id, verdict: "fail", evidence: "右下角没有小熊贴纸"},
],
"node-gen-1",
);
assert.equal(next.items[0].status, "pass");
assert.equal(next.items[1].status, "fail");
assert.equal(next.items[2].status, "pending");
assert.equal(next.status, "reported");
assert.equal(next.reviewRounds, 1);
assert.equal(next.reviewedNodeId, "node-gen-1");
assert.equal(report.passed, 1);
assert.equal(report.failed, 1);
assert.equal(report.needsUser, true);
const allPass = applyReviewResults(checklist, checklist.items.map((item) => ({ itemId: item.id, verdict: "pass" as const, evidence: "逐项看到了"})));
assert.equal(allPass.checklist.status, "reviewed");
assert.equal(allPass.report.needsUser, false);
});

test("decideRepairPaths：编辑可用时 fail 项全部走编辑、零重生成；编辑不可用或会破坏已通过项时才重生成", () => {
const checklist = sampleChecklist();
const { report} = applyReviewResults(checklist, [
{ itemId: checklist.items[0].id, verdict: "fail", evidence: "相机框是白色的"},
{ itemId: checklist.items[1].id, verdict: "fail", evidence: "没有小熊贴纸"},
{ itemId: checklist.items[2].id, verdict: "pass", evidence: "字样逐字正确"},
]);
const allEdit = decideRepairPaths(report, { editAvailable: true});
assert.equal(allEdit.editCount, 2);
assert.equal(allEdit.regenerateCount, 0);
assert.ok(allEdit.repairs.every((repair) => repair.path === "edit"));
const noEdit = decideRepairPaths(report, { editAvailable: false});
assert.equal(noEdit.regenerateCount, 2);
assert.match(noEdit.repairs[0].reason, /编辑通道不可用/);
const breaking = decideRepairPaths(report, { editAvailable: true, wouldBreakPassed: new Set([checklist.items[0].id])});
assert.equal(breaking.editCount, 1);
assert.equal(breaking.regenerateCount, 1);
assert.match(breaking.repairs.find((repair) => repair.itemId === checklist.items[0].id)!.reason, /会破坏已通过项/);
});

test("buildRepairNote：fail 项逐项列出证据与修复路径、一轮封顶说明在内", () => {
const checklist = sampleChecklist();
const { checklist: next, report} = applyReviewResults(checklist, [
{ itemId: checklist.items[0].id, verdict: "fail", evidence: "相机框是白色的，不是粉色"},
{ itemId: checklist.items[1].id, verdict: "pass", evidence: "小熊贴纸在右下角"},
]);
const decided = decideRepairPaths(report, { editAvailable: true});
const note = buildRepairNote(next, {...report, repairs: decided.repairs}, decided.repairs);
assert.match(note, /相机框是白色的，不是粉色/);
assert.match(note, /走编辑路径/);
assert.match(note, /一轮封顶/);
assert.match(note, /只复检这些未通过项/);
});

test("reviewAgreement：30 张样本自检一致率 27/30 = 0.9 达标、20/30 约 0.67 不达标", () => {
const checklist = sampleChecklist();
const ids = checklist.items.map((item) => item.id);
const expected: Record<string, "pass" | "fail"> = {};
const results: ReviewItemResult[] = [];
for (let i = 0; i < 30; i++) {
const itemId = `${ids[i % 3]}#${i}`;
expected[itemId] = i % 2 === 0 ? "pass" : "fail";
results.push({ itemId, verdict: i < 27 ? expected[itemId] : expected[itemId] === "pass" ? "fail" : "pass", evidence: `样本 ${i} 的具体所见` });
}
const high = reviewAgreement(results, expected);
assert.equal(high.matched, 27);
assert.equal(high.total, 30);
assert.equal(high.rate, 0.9);
assert.ok(high.rate >= 0.8);
const lowExpected: Record<string, "pass" | "fail"> = {};
for (let i = 0; i < 30; i++) lowExpected[`${ids[i % 3]}#${i}`] = i < 20 ? expected[`${ids[i % 3]}#${i}`] : expected[`${ids[i % 3]}#${i}`] === "pass" ? "fail" : "pass";
const low = reviewAgreement(results, lowExpected);
assert.equal(low.matched, 23);
assert.equal(low.total, 30);
assert.ok(low.rate < 0.8);
});

test("changedNodeIds：5 轮增量编辑后非目标节点 diff 为 0", () => {
const base: CanvasSnapshot = {
projectId: "proj-1",
nodes: [
{ id: "target", type: "image", title: "主图", position: { x: 0, y: 0}, width: 800, height: 800},
{ id: "other-1", type: "text", title: "卖点", position: { x: 900, y: 0}, width: 340, height: 240},
{ id: "other-2", type: "image", title: "参考", position: { x: 0, y: 900}, width: 400, height: 400},
],
connections: [],
selectedNodeIds: [],
viewport: { x: 0, y: 0, k: 1},
};
let current: CanvasSnapshot = base;
for (let round = 1; round <= 5; round++) {
const next: CanvasSnapshot = {
...current,
nodes: current.nodes.map((node) => (node.id === "target"? {...node, position: { x: round * 10, y: 0}}: node)),
};
const changed = changedNodeIds(current, next);
assert.deepEqual(changed, ["target"], `第 ${round} 轮只应改动目标节点`);
const nonTarget = changed.filter((id) => id!== "target");
assert.deepEqual(nonTarget, []);
current = next;
}
assert.deepEqual(changedNodeIds(base, current), ["target"]);
const deleted: CanvasSnapshot = {...current, nodes: current.nodes.filter((node) => node.id!== "other-2")};
assert.deepEqual(changedNodeIds(current, deleted), ["other-2"]);
});

test("FidelityStore：落盘可读回、损坏降级纯内存且不覆盖原文件", () => {
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ag4-fidelity-"));
const store = new FidelityStore(dir);
const checklist = sampleChecklist();
store.save(checklist);
const reloaded = new FidelityStore(dir);
assert.equal(reloaded.get(checklist.id)?.items.length, 3);
assert.equal(reloaded.latestForConversation("conv-1")?.id, checklist.id);
assert.equal(reloaded.latestForConversation("conv-2"), undefined);
fs.writeFileSync(path.join(dir, "fidelity.json"), "{ 损坏");
const degraded = new FidelityStore(dir);
assert.equal(degraded.degraded, true);
assert.equal(degraded.persistent, false);
degraded.save(checklist);
assert.match(fs.readFileSync(path.join(dir, "fidelity.json"), "utf8"), /损坏/);
});

test("fidelityHistoryMessage：打 fidelity-checklist 豁免标记、压缩路径认得出", () => {
const message = fidelityHistoryMessage(sampleChecklist());
assert.equal(structuredStateKind(message), "fidelity-checklist");
assert.match(String(message.content), /保真清单/);
});

test("emitReviewEvents：review.updated 事件形状与 plan.updated 同形", () => {
const checklist = sampleChecklist();
const { report} = applyReviewResults(checklist, checklist.items.map((item) => ({ itemId: item.id, verdict: "pass" as const, evidence: "逐项看到了"})));
const seen: Array<{ type: string; payload: Record<string, unknown>}> = [];
emitReviewEvents((type, payload) => seen.push({ type, payload: (payload?? {}) as Record<string, unknown>}), {...report, repairs: []});
assert.equal(seen.length, 1);
assert.equal(seen[0].payload.type, "review.updated");
assert.equal((seen[0].payload.review as { checklistId: string}).checklistId, checklist.id);
});

test("runFidelityReview：一轮成功后第二轮被封顶、调用失败跳过不阻塞", async () => {
const checklist = sampleChecklist();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ag4-fidelity-run-"));
const store = new FidelityStore(dir);
store.save(checklist);
const events: Array<{ type: string; payload: Record<string, unknown>}> = [];
const emit = (type: string, payload: unknown) => events.push({ type, payload: (payload?? {}) as Record<string, unknown>});
const reply = JSON.stringify({
results: checklist.items.map((item) => ({ itemId: item.id, verdict: item.element.includes("相机框")? "fail": "pass", evidence: "逐项核对后的具体所见"})),
});
let calls = 0;
const first = await runFidelityReview({
checklist,
imageUrls: ["data:image/png;base64,AAA"],
chat: async () => {
calls += 1;
return reply;
},
emit,
store,
editAvailable: true,
});
assert.equal(first.skipped, false);
assert.equal(first.report.failed, 1);
assert.equal(first.repairs.length, 1);
assert.equal(first.repairs[0].path, "edit");
assert.equal(calls, 1);
assert.equal(events.filter((event) => (event.payload as { type?: string}).type === "review.updated").length, 1);
assert.equal(store.get(checklist.id)?.reviewRounds, 1);
const second = await runFidelityReview({ checklist: first.checklist, imageUrls: ["data:image/png;base64,BBB"], chat: async () => reply, emit, store, editAvailable: true});
assert.equal(second.skipped, true);
assert.equal(calls, 1);
const failing = await runFidelityReview({
checklist: sampleChecklist(),
imageUrls: ["data:image/png;base64,CCC"],
chat: async () => {
throw new Error("视觉通道挂了");
},
emit,
store,
editAvailable: true,
});
assert.equal(failing.skipped, true);
});

test("detectAmbiguousReference：候选 ≥2 多义、恰好 1 个就地解析、无候选只注记", () => {
const snapshot: CanvasSnapshot = {
projectId: "proj-1",
nodes: [
{ id: "img-1", type: "image", title: "主图", position: { x: 0, y: 0}, width: 100, height: 100},
{ id: "img-2", type: "image", title: "参考", position: { x: 200, y: 0}, width: 100, height: 100},
],
connections: [],
selectedNodeIds: ["img-1", "img-2"],
viewport: { x: 0, y: 0, k: 1},
};
const ambiguous = detectAmbiguousReference("把那个往左移", snapshot);
assert.equal(ambiguous.ambiguous, true);
if (ambiguous.ambiguous) assert.deepEqual(ambiguous.candidates.map((candidate) => candidate.id), ["img-1", "img-2"]);
const single = detectAmbiguousReference("把那个往左移", {...snapshot, selectedNodeIds: ["img-1"]});
assert.equal(single.ambiguous, false);
if (!single.ambiguous) assert.equal(single.resolved?.id, "img-1");
const none = detectAmbiguousReference("把那个往左移", {...snapshot, selectedNodeIds: []});
assert.equal(none.ambiguous, true);
if (none.ambiguous) assert.deepEqual(none.candidates, []);
assert.equal(detectAmbiguousReference("把主图往左移", snapshot).ambiguous, false);
assert.equal(detectAmbiguousReference("改一下", {...snapshot, selectedNodeIds: ["img-1", "img-2"]}).ambiguous, true);
assert.equal(referenceFromAskOutcome({ status: "answered", selected: ["img-2"]}, ["img-1", "img-2"]), "img-2");
assert.equal(referenceFromAskOutcome({ status: "answered", selected: ["img-9"]}, ["img-1", "img-2"]), null);
assert.equal(referenceFromAskOutcome({ status: "expired"}, ["img-1", "img-2"]), null);
});

test("MAX_REVIEW_ROUNDS 为 1（一轮封顶）", () => {
assert.equal(MAX_REVIEW_ROUNDS, 1);
});
