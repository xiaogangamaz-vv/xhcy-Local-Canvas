import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { isCompactionExempt, partitionCompactionExempt} from "./compaction-exemptions.js";
import type { NativeMessage} from "./native-history.js";
import {
advancePlanStep,
beginPlanExecution,
buildPlanContextText,
confirmPlan,
createPlan,
currentPlanStep,
emitPlanEvents,
normalizePlanSteps,
parsePlanDraftReply,
planEstimatedPaidCalls,
planEventSteps,
planHistoryMessage,
PlanStore,
retryPlan,
revisePlan,
switchPlanToLatest,
} from "./plans.js";

function tempDir() {
return fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-plans-test-"));
}

function draftPlan(conversationId = "conv-1") {
return createPlan({
intent: "create",
title: "背心主图套图",
steps: normalizePlanSteps([
{ action: "分析产品图卖点", expectedOutput: "卖点清单", estimatedPaidCalls: 0},
{ action: "生成白底主图", expectedOutput: "主图节点", estimatedPaidCalls: 2},
{ action: "排版成套并汇报", expectedOutput: "套图节点组", estimatedPaidCalls: 0},
]),
canvasVersion: "cv-abc",
conversationId,
});
}

test("normalizePlanSteps: aliases, paid-call coercion, hard failures", () => {
const steps = normalizePlanSteps([
{ step: "第一步别名", output: "产物甲", paidCalls: 3},
{ title: "第二步别名", artifact: "产物乙", estimatedPaidCalls: 2.9},
{ action: "第三步", estimatedPaidCalls: -5},
]);
assert.deepEqual(
steps.map((step) => [step.index, step.action, step.expectedOutput, step.estimatedPaidCalls, step.status]),
[
[1, "第一步别名", "产物甲", 3, "pending"],
[2, "第二步别名", "产物乙", 2, "pending"],
[3, "第三步", undefined, 0, "pending"],
],
);
assert.throws(() => normalizePlanSteps("不是数组"));
assert.throws(() => normalizePlanSteps([]));
assert.throws(() => normalizePlanSteps([{ expectedOutput: "没有动作"}]), /缺少动作描述/);
});

test("parsePlanDraftReply: fenced JSON and title fallback", () => {
const parsed = parsePlanDraftReply('好的：```json\n{"title":"计划甲","steps":[{"action":"做甲"}]}\n```');
assert.equal(parsed.title, "计划甲");
assert.equal(parsed.steps.length, 1);
const noTitle = parsePlanDraftReply('{"steps":[{"action":"只有动作"}]}');
assert.equal(noTitle.title, "只有动作");
assert.throws(() => parsePlanDraftReply("没有 JSON"));
});

test("createPlan + PlanStore: save, versions, reload from disk, latestForConversation", () => {
const dir = tempDir();
const store = new PlanStore(dir);
const plan = draftPlan();
store.save(plan);
assert.equal(store.get(plan.id)?.version, 1);
assert.equal(store.get(plan.id)?.status, "draft");
assert.equal(store.latestForConversation("conv-1")?.id, plan.id);
assert.equal(store.latestForConversation("conv-other"), undefined);

const revised = revisePlan(plan, { removeIndexes: [3]});
store.save(revised);
assert.deepEqual(store.versions(plan.id).map((item) => item.version), [1, 2]);
assert.equal(store.get(plan.id)?.steps.length, 2);
assert.equal(store.get(plan.id, 1)?.steps.length, 3);

// 重新打开存储：版本留痕从磁盘恢复。
const reopened = new PlanStore(dir);
assert.deepEqual(reopened.versions(plan.id).map((item) => item.version), [1, 2]);
assert.equal(reopened.latestForConversation("conv-1")?.version, 2);

// 已收尾的计划不再算会话当前计划。
const done = {...revised, status: "completed" as const};
reopened.save(done);
assert.equal(reopened.latestForConversation("conv-1"), undefined);
});

test("PlanStore: corrupt file degrades to memory-only and never overwrites the original", () => {
const dir = tempDir();
const file = path.join(dir, "plans.json");
fs.writeFileSync(file, "{损坏的内容", "utf8");
const store = new PlanStore(dir);
assert.equal(store.degraded, true);
assert.equal(store.persistent, false);
const plan = draftPlan();
store.save(plan);
assert.equal(store.get(plan.id)?.id, plan.id);
assert.equal(fs.readFileSync(file, "utf8"), "{损坏的内容");
});

test("revisePlan: status carries only for same index + same action; plan status carries", () => {
const plan = draftPlan();
plan.steps[0].status = "done";
plan.steps[1].status = "running";
// 只改第 2 步的产物描述（动作不变）：状态结转；第 1 步原样保留 done。
const kept = revisePlan(plan, { updates: [{ index: 2, expectedOutput: "新的主图节点"}]});
assert.equal(kept.version, 2);
assert.equal(kept.steps[0].status, "done");
assert.equal(kept.steps[1].status, "running");
assert.equal(kept.steps[1].expectedOutput, "新的主图节点");
// 改第 1 步的动作原文：身份变了，状态回到 pending；旧对象不被改动。
const changed = revisePlan(plan, { updates: [{ index: 1, action: "换一种分析方式"}]});
assert.equal(changed.steps[0].status, "pending");
assert.equal(plan.steps[0].action, "分析产品图卖点");
// 删步后重编号：原第 3 步挪到第 2 位，（序号+动作）对不上，状态回 pending。
const removed = revisePlan(plan, { removeIndexes: [2]});
assert.deepEqual(removed.steps.map((step) => step.action), ["分析产品图卖点", "排版成套并汇报"]);
assert.equal(removed.steps[0].status, "done");
assert.equal(removed.steps[1].status, "pending");
// 改序：顺序变了且状态按新（序号+动作）重新判定。
const moved = revisePlan(draftPlan(), { move: { fromIndex: 3, toIndex: 1}});
assert.deepEqual(moved.steps.map((step) => step.action), ["排版成套并汇报", "分析产品图卖点", "生成白底主图"]);
assert.deepEqual(moved.steps.map((step) => step.index), [1, 2, 3]);
// 删光抛错；执行态修订后仍是执行态。
assert.throws(() => revisePlan(draftPlan(), { removeIndexes: [1, 2, 3]}), /没有步骤/);
const executing = {...draftPlan(), status: "executing" as const};
assert.equal(revisePlan(executing, { removeIndexes: [3]}).status, "executing");
});

test("executor: confirm -> begin -> advance to completion; failure stops the plan", () => {
const store = new PlanStore(tempDir());
const plan = draftPlan();
store.save(plan);
// 草稿态不能推进。
assert.equal(advancePlanStep(store, plan.id, "done")?.status, "draft");
const confirmed = confirmPlan(store, plan.id);
assert.equal(confirmed?.status, "confirmed");
assert.equal(confirmPlan(store, plan.id)?.status, "confirmed");

let current = beginPlanExecution(store, plan.id);
assert.equal(current?.status, "executing");
assert.equal(current?.steps[0].status, "running");
assert.equal(currentPlanStep(current!)?.index, 1);

current = advancePlanStep(store, plan.id, "done");
assert.equal(current?.steps[0].status, "done");
assert.equal(current?.steps[1].status, "running");
current = advancePlanStep(store, plan.id, "done");
current = advancePlanStep(store, plan.id, "done");
assert.equal(current?.status, "completed");
assert.equal(currentPlanStep(current!), null);
// 已收尾的计划推进是无操作。
assert.equal(advancePlanStep(store, plan.id, "done")?.status, "completed");

const failing = draftPlan("conv-2");
store.save(failing);
confirmPlan(store, failing.id);
beginPlanExecution(store, failing.id);
const failed = advancePlanStep(store, failing.id, "failed", "上游超时");
assert.equal(failed?.status, "failed");
assert.equal(failed?.steps[0].status, "failed");
assert.equal(failed?.steps[0].note, "上游超时");
assert.equal(failed?.steps[1].status, "pending");
});

test("switchPlanToLatest: step-boundary switch carries done steps and recomputes the running step", () => {
const store = new PlanStore(tempDir());
const plan = draftPlan();
store.save(plan);
confirmPlan(store, plan.id);
beginPlanExecution(store, plan.id);
advancePlanStep(store, plan.id, "done");
const executing = store.get(plan.id)!;
assert.equal(executing.steps[1].status, "running");

// 执行中修订第 2 步动作（新版本）：第 1 步 done 结转，第 2 步因动作变了回 pending。
const v2 = revisePlan(executing, { updates: [{ index: 2, action: "生成白底主图（改用新参考图）"}]});
store.save(v2);
const switched = switchPlanToLatest(store, plan.id, 1);
assert.equal(switched.switched, true);
assert.equal(switched.plan?.version, 2);
assert.equal(switched.plan?.status, "executing");
assert.equal(switched.plan?.steps[0].status, "done");
assert.equal(switched.plan?.steps[1].status, "running");
assert.equal(switched.plan?.steps[1].action, "生成白底主图（改用新参考图）");
// 已同步时不再切换。
const again = switchPlanToLatest(store, plan.id, 2);
assert.equal(again.switched, false);
assert.equal(again.plan?.version, 2);
});

test("events: plan.updated is Codex-shaped, plan.detail carries the frozen full Plan shape", () => {
const plan = draftPlan();
plan.steps[0].status = "done";
plan.steps[1].status = "running";
plan.steps[2].status = "failed";
assert.deepEqual(planEventSteps(plan), [
{ step: "分析产品图卖点", status: "completed"},
{ step: "生成白底主图", status: "inProgress"},
{ step: "排版成套并汇报", status: "pending"},
]);
const events: Array<[string, Record<string, unknown>]> = [];
emitPlanEvents((type, payload) => events.push([type, payload as Record<string, unknown>]), plan);
assert.equal(events.length, 2);
assert.equal(events[0][0], "agent_event");
assert.equal(events[0][1].type, "plan.updated");
assert.equal(events[0][1].agent, "native");
assert.equal(events[0][1].explanation, "背心主图套图");
assert.deepEqual(events[0][1].plan, planEventSteps(plan));
assert.equal(events[1][1].type, "plan.detail");
const detail = events[1][1].plan as typeof plan;
assert.equal(detail.id, plan.id);
assert.equal(detail.version, 1);
assert.equal(detail.canvasVersion, "cv-abc");
assert.equal(detail.steps[1].estimatedPaidCalls, 2);
});

test("plan history message carries the AG-3 plan compaction exemption; context text focuses the current step", () => {
const plan = draftPlan();
plan.status = "executing";
plan.steps[0].status = "running";
const message = planHistoryMessage(plan);
assert.equal(isCompactionExempt(message), true);
assert.match(String(message.content), new RegExp(plan.id));
assert.match(String(message.content), /计划全文（JSON）/);
const other: NativeMessage = { role: "user", content: "普通消息"};
const partitioned = partitionCompactionExempt([other, message]);
assert.deepEqual(partitioned.exempt, [message]);
assert.deepEqual(partitioned.rest, [other]);

const text = buildPlanContextText(plan);
assert.match(text, /背心主图套图（v1，状态 executing）/);
assert.match(text, /本轮聚焦第 1 步：分析产品图卖点/);
assert.equal(planEstimatedPaidCalls(plan), 2);
});

test("AG-1 批 2 retryPlan：失败计划的失败步回到 pending 并点亮执行，已完成步保留", () => {
const store = new PlanStore(tempDir());
const plan = draftPlan();
store.save(plan);
confirmPlan(store, plan.id);
beginPlanExecution(store, plan.id);
advancePlanStep(store, plan.id, "done");
advancePlanStep(store, plan.id, "failed", "本轮执行未成功收尾");
const failed = store.get(plan.id)!;
assert.equal(failed.status, "failed");
assert.equal(failed.steps[0].status, "done");
assert.equal(failed.steps[1].status, "failed");
assert.equal(failed.steps[1].note, "本轮执行未成功收尾");
const retried = retryPlan(store, plan.id)!;
assert.equal(retried.status, "executing");
assert.equal(retried.version, failed.version);
assert.equal(retried.steps[0].status, "done");
assert.equal(retried.steps[1].status, "running");
assert.equal(retried.steps[1].note, undefined);
assert.equal(retried.steps[2].status, "pending");
assert.equal(store.get(plan.id)?.status, "executing");
});

test("AG-1 批 2 retryPlan：非失败计划与不存在的计划原样返回、不改状态", () => {
const store = new PlanStore(tempDir());
const plan = draftPlan();
store.save(plan);
assert.equal(retryPlan(store, plan.id)?.status, "draft");
assert.equal(store.get(plan.id)?.status, "draft");
assert.equal(retryPlan(store, "no-such-plan"), undefined);
const done = draftPlan();
done.status = "completed";
store.save(done);
assert.equal(retryPlan(store, done.id)?.status, "completed");
});
