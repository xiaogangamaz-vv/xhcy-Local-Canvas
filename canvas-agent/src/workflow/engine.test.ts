import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { WorkflowEngine, SuspendSignal, type StageExecutor } from "./engine.js";
import { planWorkflow } from "./planner.js";
import { GARMENT_STAGES, GARMENT_TEMPLATES } from "./registry.js";
import { WorkflowStore } from "./store.js";

function tmpStore(): { store: WorkflowStore; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-engine-"));
  return { store: new WorkflowStore(dir), dir };
}

/** 假模型端点：按阶段 id 计数，返回确定性产物。 */
function countingExecutors(failures: Record<string, Error | "always"> = {}): {
  executors: Map<string, StageExecutor>;
  calls: Map<string, number>;
} {
  const calls = new Map<string, number>();
  const executors = new Map<string, StageExecutor>();
  for (const def of GARMENT_STAGES) {
    executors.set(def.id, async (ctx) => {
      const n = (calls.get(def.id) ?? 0) + 1;
      calls.set(def.id, n);
      const failure = failures[def.id];
      if (failure === "always") throw new Error(`${def.id} 端点持续失败`);
      if (failure && n === 1) throw failure;
      return { payload: { stage: def.id, from: ctx.inputs.map((a) => a.type) } };
    });
  }
  return { executors, calls };
}

const INPUT = { payload: { imageRef: "img-1", form: "flat" } };

test("硬指标②：同输入同参数二跑全命中内容寻址缓存，已完成阶段不重算", async () => {
  const { store } = tmpStore();
  const { executors, calls } = countingExecutors();
  const engine = new WorkflowEngine({ store, executors, retryBackoffMs: 0 });
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "extract-clean");

  const first = await engine.run(plan, INPUT);
  assert.equal(first.status, "succeeded");
  const callsAfterFirst = new Map(calls);

  const second = await engine.run(plan, INPUT);
  assert.equal(second.status, "succeeded");
  assert.deepEqual(new Map(calls), callsAfterFirst, "二跑不应再调用任何阶段端点");
  const hits = second.trace.filter((e) => e.kind === "cache_hit");
  assert.equal(hits.length, plan.stages.length, "每个阶段都应记 cache_hit");
});

test("硬指标①：中途挂起（模拟进程被杀）后新引擎实例从断点续跑，已完成阶段不重算", async () => {
  const { store, dir } = tmpStore();
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "extract-clean");

  // 第一程：flatten 不在计划内；让 cutout 抛 SuspendSignal 模拟进程在此被杀。
  const first = countingExecutors();
  const crashing = new Map(first.executors);
  crashing.set("cutout", async () => {
    throw new SuspendSignal("simulated-kill");
  });
  const engineA = new WorkflowEngine({ store, executors: crashing, retryBackoffMs: 0 });
  const suspended = await engineA.run(plan, INPUT);
  assert.equal(suspended.status, "suspended");
  assert.equal(suspended.stages.find((s) => s.stageId === "locate")?.status, "done");
  assert.equal(suspended.stages.find((s) => s.stageId === "cutout")?.status, "pending");

  // 第二程：全新引擎实例 + 全新存储对象（同目录），只从磁盘 manifest 恢复。
  const second = countingExecutors();
  const engineB = new WorkflowEngine({ store: new WorkflowStore(dir), executors: second.executors, retryBackoffMs: 0 });
  const resumed = await engineB.resume(suspended.runId);
  assert.equal(resumed.status, "succeeded");
  assert.equal(second.calls.get("preflight") ?? 0, 0, "preflight 不应重算");
  assert.equal(second.calls.get("segment") ?? 0, 0, "segment 不应重算");
  assert.equal(second.calls.get("locate") ?? 0, 0, "locate 不应重算");
  assert.equal(second.calls.get("cutout") ?? 0, 1);
  assert.equal(second.calls.get("clean") ?? 0, 1);
  assert.ok(resumed.trace.some((e) => e.kind === "run_resumed"));
});

test("硬指标③：关键阶段失败时单条 trace 链即可定位阶段与原因", async () => {
  const { store } = tmpStore();
  const { executors } = countingExecutors({ cutout: "always" });
  const engine = new WorkflowEngine({ store, executors, retryBackoffMs: 0 });
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "extract-basic");
  const run = await engine.run(plan, INPUT);
  assert.equal(run.status, "failed");
  const trace = engine.getTrace(run.runId);
  const failure = trace.find((e) => e.kind === "run_failed");
  assert.equal(failure?.stageId, "cutout");
  assert.match(failure?.detail ?? "", /cutout 端点持续失败/);
  // trace 自包含：失败前的每个阶段都有 started/done，序号单调。
  const seqs = trace.map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  assert.ok(trace.some((e) => e.kind === "stage_done" && e.stageId === "locate"));
  // 失败阶段之后的阶段从未启动。
  assert.ok(!trace.some((e) => e.kind === "stage_started" && e.stageId === "clean"));
});

test("失败策略-重试：偶发失败重试一次后成功，trace 记 stage_retry", async () => {
  const { store } = tmpStore();
  const { executors, calls } = countingExecutors({ locate: new Error("网络超时") });
  const engine = new WorkflowEngine({ store, executors, retryBackoffMs: 0 });
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "extract-basic");
  const run = await engine.run(plan, INPUT);
  assert.equal(run.status, "succeeded");
  assert.equal(calls.get("locate"), 2);
  assert.ok(run.trace.some((e) => e.kind === "stage_retry" && e.stageId === "locate"));
});

test("失败策略-换路：主路重试耗尽后走备选执行器，trace 披露 stage_fallback", async () => {
  const { store } = tmpStore();
  const { executors } = countingExecutors({ segment: "always" });
  const fallbacks = new Map<string, StageExecutor>([
    ["segment", async () => ({ payload: { stage: "segment", via: "fallback-pipeline" } })],
  ]);
  const engine = new WorkflowEngine({ store, executors, fallbacks, retryBackoffMs: 0 });
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "extract-clean");
  const run = await engine.run(plan, INPUT);
  assert.equal(run.status, "succeeded");
  const fb = run.trace.find((e) => e.kind === "stage_fallback" && e.stageId === "segment");
  assert.ok(fb, "换路必须在 trace 中披露");
  assert.match(fb?.detail ?? "", /fallback/);
});

test("失败策略-降级跳过：可选阶段 upscale 失败则跳过并注明，链路继续交付", async () => {
  const { store } = tmpStore();
  const { executors } = countingExecutors({ upscale: "always" });
  const engine = new WorkflowEngine({ store, executors, retryBackoffMs: 0 });
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "upscale-only");
  const run = await engine.run(plan, INPUT);
  assert.equal(run.status, "succeeded");
  assert.equal(run.stages.find((s) => s.stageId === "upscale")?.status, "skipped");
  assert.ok(run.trace.some((e) => e.kind === "stage_skipped" && e.stageId === "upscale"));
  assert.match(run.degradedNote ?? "", /upscale/);
});

test("失败策略-终止：关键阶段失败即停链，其后阶段不执行", async () => {
  const { store } = tmpStore();
  const { executors, calls } = countingExecutors({ preflight: "always" });
  const engine = new WorkflowEngine({ store, executors, retryBackoffMs: 0 });
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "extract-clean");
  const run = await engine.run(plan, INPUT);
  assert.equal(run.status, "failed");
  assert.equal(calls.get("locate") ?? 0, 0);
  assert.equal(calls.get("cutout") ?? 0, 0);
});

test("条件阶段：print-press 无破损时 repair 跳过（condition_not_met），不白跑付费阶段", async () => {
  const { store } = tmpStore();
  const { executors, calls } = countingExecutors();
  const engine = new WorkflowEngine({ store, executors, retryBackoffMs: 0 });
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "print-press");
  const run = await engine.run(plan, { payload: { imageRef: "img-2", damageDetected: false } });
  assert.equal(run.status, "succeeded");
  assert.equal(run.stages.find((s) => s.stageId === "repair")?.status, "skipped");
  assert.equal(calls.get("repair") ?? 0, 0, "无破损不得调用付费修复端点");
});
