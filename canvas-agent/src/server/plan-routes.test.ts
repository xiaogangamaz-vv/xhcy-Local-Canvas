import assert from "node:assert/strict";
import fs from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import express from "express";

import {
  advancePlanStep,
  beginPlanExecution,
  confirmPlan,
  createPlan,
  normalizePlanSteps,
  PlanStore,
} from "../agent/plans.js";
import { registerPlanRoutes } from "./http.js";

/**
 * AG-1 批 2：计划修订/历史/重试的 HTTP 路由（web 计划卡的调用面）。
 * 全部走本地假数据：临时目录 PlanStore + 捕获 emit，不调模型、不花钱。
 */

type CapturedEvent = { type: string; payload: Record<string, unknown> };

const events: CapturedEvent[] = [];
const emit = (type: string, payload: unknown) => {
  events.push({ type, payload: payload as Record<string, unknown> });
};

let server: Server;
let baseUrl = "";
let store: PlanStore;
let planId = "";

async function call(
  method: string,
  route: string,
  body?: Record<string, unknown>,
) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

function planEventsOf(type: string) {
  return events.filter(
    (event) => event.type === "agent_event" && event.payload.type === type,
  );
}

before(async () => {
  store = new PlanStore(
    fs.mkdtempSync(path.join(os.tmpdir(), "ag1b2-plan-routes-")),
  );
  const plan = createPlan({
    intent: "create",
    title: "背心主图套图",
    steps: normalizePlanSteps([
      {
        action: "分析产品图卖点",
        expectedOutput: "卖点清单",
        estimatedPaidCalls: 0,
      },
      {
        action: "生成白底主图",
        expectedOutput: "主图节点",
        estimatedPaidCalls: 2,
      },
      {
        action: "排版成套并汇报",
        expectedOutput: "套图节点组",
        estimatedPaidCalls: 0,
      },
    ]),
    canvasVersion: "cv-abc",
    conversationId: "conv-route",
  });
  store.save(plan);
  planId = plan.id;
  const app = express();
  app.use(express.json());
  registerPlanRoutes(app, emit, store);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("GET 未知计划回 404；已知计划返回最新版与版本摘要", async () => {
  const missing = await call("GET", "/agent/native/plans/no-such-plan");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.ok, false);
  const res = await call("GET", `/agent/native/plans/${planId}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  const plan = res.body.plan as Record<string, unknown>;
  assert.equal(plan.id, planId);
  assert.equal(plan.version, 1);
  assert.equal(plan.title, "背心主图套图");
  const versions = res.body.versions as Array<Record<string, unknown>>;
  assert.equal(versions.length, 1);
  assert.equal(versions[0].version, 1);
  assert.equal((versions[0].steps as unknown[]).length, 3);
});

test("POST revise 未知计划回 404；空修订与删空全部步骤回 400", async () => {
  const missing = await call(
    "POST",
    "/agent/native/plans/no-such-plan/revise",
    { revision: { removeIndexes: [1] } },
  );
  assert.equal(missing.status, 404);
  const empty = await call("POST", `/agent/native/plans/${planId}/revise`, {
    revision: {},
  });
  assert.equal(empty.status, 400);
  const noBody = await call("POST", `/agent/native/plans/${planId}/revise`, {});
  assert.equal(noBody.status, 400);
  const wipe = await call("POST", `/agent/native/plans/${planId}/revise`, {
    revision: { removeIndexes: [1, 2, 3] },
  });
  assert.equal(wipe.status, 400);
  assert.match(String(wipe.body.error || ""), /没有步骤/);
  assert.equal(store.get(planId)?.version, 1);
});

test("POST revise 删步出新版：版本号 +1、旧版留痕、两条计划事件下发", async () => {
  const beforeUpdated = planEventsOf("plan.updated").length;
  const beforeDetail = planEventsOf("plan.detail").length;
  const res = await call("POST", `/agent/native/plans/${planId}/revise`, {
    revision: { removeIndexes: [3] },
  });
  assert.equal(res.status, 200);
  const plan = res.body.plan as Record<string, unknown>;
  assert.equal(plan.version, 2);
  assert.equal((plan.steps as unknown[]).length, 2);
  assert.equal(store.get(planId)?.version, 2);
  assert.equal(store.versions(planId).length, 2);
  assert.equal(store.versions(planId)[0].version, 1);
  assert.equal(store.versions(planId)[0].steps.length, 3);
  assert.equal(planEventsOf("plan.updated").length, beforeUpdated + 1);
  assert.equal(planEventsOf("plan.detail").length, beforeDetail + 1);
  const listed = await call("GET", `/agent/native/plans/${planId}`);
  assert.equal((listed.body.versions as unknown[]).length, 2);
});

test("POST revise 改步描述与改序：序号重编、动作更新", async () => {
  const res = await call("POST", `/agent/native/plans/${planId}/revise`, {
    revision: {
      updates: [{ index: 2, action: "生成白底主图（改用新参考图）" }],
      move: { fromIndex: 2, toIndex: 1 },
    },
  });
  assert.equal(res.status, 200);
  const plan = res.body.plan as Record<string, unknown>;
  assert.equal(plan.version, 3);
  const steps = plan.steps as Array<Record<string, unknown>>;
  assert.equal(steps[0].action, "生成白底主图（改用新参考图）");
  assert.equal(steps[0].index, 1);
  assert.equal(steps[1].action, "分析产品图卖点");
});

test("POST retry：非失败计划回 409；失败后重试回 executing 并点亮失败步", async () => {
  const draft = await call("POST", `/agent/native/plans/${planId}/retry`, {});
  assert.equal(draft.status, 409);
  const plan = store.get(planId)!;
  confirmPlan(store, plan.id);
  beginPlanExecution(store, plan.id);
  advancePlanStep(store, plan.id, "failed", "本轮执行未成功收尾");
  assert.equal(store.get(planId)?.status, "failed");
  const res = await call("POST", `/agent/native/plans/${planId}/retry`, {});
  assert.equal(res.status, 200);
  const retried = res.body.plan as Record<string, unknown>;
  assert.equal(retried.status, "executing");
  const steps = retried.steps as Array<Record<string, unknown>>;
  assert.equal(steps.find((step) => step.index === 1)?.status, "running");
});
