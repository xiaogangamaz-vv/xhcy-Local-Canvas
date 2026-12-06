import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { WorkflowEngine } from "./engine.js";
import { createLocalGarmentExecutors, type DeliveryBundlePayload } from "./garment.js";
import { planWorkflow } from "./planner.js";
import { GARMENT_STAGES, GARMENT_TEMPLATES } from "./registry.js";
import { WorkflowStore } from "./store.js";

function tmpEngine(): WorkflowEngine {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-garment-"));
  return new WorkflowEngine({
    store: new WorkflowStore(dir),
    executors: createLocalGarmentExecutors(),
    retryBackoffMs: 0,
  });
}

test("成套交付演示：extract-clean 端到端跑通，交付包列全各阶段产物引用与质检结论", async () => {
  const engine = tmpEngine();
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "extract-clean");
  const run = await engine.run(plan, { payload: { imageRef: "img-vest-1", form: "flat", printCount: 1 } });
  assert.equal(run.status, "succeeded");
  const bundle = run.artifacts.find((a) => a.type === "CleanPrint");
  assert.ok(bundle, "应产出 CleanPrint");
  const delivery = run.artifacts.find((a) => a.type === "DeliveryBundle");
  assert.ok(delivery, "extract-clean 计划应含交付阶段产物");
  const payload = delivery?.payload as unknown as DeliveryBundlePayload;
  assert.equal(payload.qc.passed, true);
  assert.ok(payload.items.length >= 4, "交付清单应列出各阶段产物引用");
  for (const item of payload.items) {
    assert.ok(item.artifactId && item.type && item.stageId, "每项须带产物引用、类型与来源阶段");
  }
});

test("默认口径：extract-basic 不含超分/矢量（用户未明确要求不做精修类阶段）", async () => {
  const engine = tmpEngine();
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "extract-basic");
  const run = await engine.run(plan, { payload: { imageRef: "img-tee-1" } });
  assert.equal(run.status, "succeeded");
  assert.deepEqual(
    run.artifacts.map((a) => a.type).sort(),
    ["AlphaCutout", "DeliveryBundle", "PreflightReport", "PrintRegionSet", "SourceImage"].sort(),
  );
});

test("print-press 检出破损时 repair 条件触发，交付披露含生成成分", async () => {
  const engine = tmpEngine();
  const plan = planWorkflow(GARMENT_STAGES, GARMENT_TEMPLATES, "print-press");
  const run = await engine.run(plan, {
    payload: { imageRef: "img-damaged-1", damageDetected: true },
  });
  assert.equal(run.status, "succeeded");
  assert.equal(run.stages.find((s) => s.stageId === "repair")?.status, "done");
  const delivery = run.artifacts.find((a) => a.type === "DeliveryBundle");
  const payload = delivery?.payload as unknown as DeliveryBundlePayload;
  assert.equal(payload.qc.containsGenerated, true, "经生成式修复的交付必须披露含生成成分");
});
