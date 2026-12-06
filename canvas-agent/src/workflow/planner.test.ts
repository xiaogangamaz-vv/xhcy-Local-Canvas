import assert from "node:assert/strict";
import test from "node:test";

import { GARMENT_STAGES, GARMENT_TEMPLATES } from "./registry.js";
import { planWorkflow } from "./planner.js";

function stageIds(plan: ReturnType<typeof planWorkflow>): string[] {
  return plan.stages.map((s) => s.stageId);
}

test("extract-basic：闭包恰为 0→2→4，矢量/超分等 opt-in 阶段不被自动纳入", () => {
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "extract-basic");
  assert.deepEqual(stageIds(plan), ["preflight", "locate", "cutout", "deliver"]);
  assert.ok(!stageIds(plan).includes("upscale"));
  assert.ok(!stageIds(plan).includes("vectorize"));
  assert.ok(!stageIds(plan).includes("flatten"));
});

test("extract-clean：免费软依赖 segment 被自动纳入并标注 origin=soft", () => {
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "extract-clean");
  assert.deepEqual(stageIds(plan), ["preflight", "segment", "locate", "cutout", "clean", "deliver"]);
  const segment = plan.stages.find((s) => s.stageId === "segment");
  assert.equal(segment?.origin, "soft");
  const clean = plan.stages.find((s) => s.stageId === "clean");
  assert.equal(clean?.origin, "seed");
});

test("print-vector：软依赖 clean 自动纳入，layer/upscale 不纳入", () => {
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "print-vector");
  assert.deepEqual(stageIds(plan), ["preflight", "locate", "cutout", "clean", "vectorize", "deliver"]);
  assert.ok(!stageIds(plan).includes("upscale"));
  assert.ok(!stageIds(plan).includes("layer"));
});

test("upscale-only：超分是种子才跑，闭包补齐 preflight/locate 前置", () => {
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "upscale-only");
  assert.deepEqual(stageIds(plan), ["preflight", "locate", "cutout", "upscale", "deliver"]);
  assert.equal(plan.stages.find((s) => s.stageId === "upscale")?.origin, "seed");
  assert.equal(plan.stages.find((s) => s.stageId === "preflight")?.origin, "closure");
});

test("extract-basic + 显式 enable upscale：opt-in 阶段经显式开启才纳入", () => {
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "extract-basic", {
    enableStages: ["upscale"],
  });
  assert.deepEqual(stageIds(plan), ["preflight", "locate", "cutout", "upscale", "deliver"]);
  assert.equal(plan.stages.find((s) => s.stageId === "upscale")?.origin, "seed");
});

test("print-press：repair 是条件阶段（检出破损才触发），规划期标注 conditional", () => {
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "print-press");
  const repair = plan.stages.find((s) => s.stageId === "repair");
  assert.ok(repair, "制版模板应包含 repair");
  assert.equal(repair?.conditional, "damageDetected");
  assert.ok(stageIds(plan).includes("deliver"));
  assert.ok(stageIds(plan).includes("layer"));
});

test("拓扑序：硬依赖永远排在被依赖者之前", () => {
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "print-press");
  const index = new Map(plan.stages.map((s, i) => [s.stageId, i]));
  for (const stage of plan.stages) {
    const def = GARMENT_STAGES.find((d) => d.id === stage.stageId);
    for (const dep of def?.hardDeps ?? []) {
      if (index.has(dep)) {
        assert.ok((index.get(dep) ?? 0) < (index.get(stage.stageId) ?? 0), `${dep} 应在 ${stage.stageId} 之前`);
      }
    }
  }
});

test("未知模板抛错，不许猜", () => {
  assert.throws(
    () => planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "no-such-template"),
    /未知任务模板/,
  );
});
