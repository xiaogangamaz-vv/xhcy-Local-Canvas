// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { failedPlanStep, isNewerPlan, normalizePlanDetail, planDetailEnvelope, planProgress, revisionForMove, revisionForRemove, revisionForUpdate, summarizePlanVersions, type AgentPlanView } from "./plan-detail";

/** AG-1 批 2：plan.detail 的 web 侧归一/版本选择/修订构造（纯函数，bun test）。 */

function fullPlan(): Record<string, unknown> {
    return {
        id: "plan-1",
        version: 2,
        intent: "create",
        title: "背心主图套图",
        steps: [
            { index: 1, action: "分析卖点", expectedOutput: "卖点清单", estimatedPaidCalls: 0, status: "done" },
            { index: 2, action: "生成白底主图", expectedOutput: "主图节点", estimatedPaidCalls: 2, status: "running" },
            { index: 3, action: "排版成套并汇报", expectedOutput: "套图节点组", estimatedPaidCalls: 0, status: "failed", note: "上游超时" },
        ],
        status: "executing",
        canvasVersion: "cv-abc",
        updatedAt: 1000,
    };
}

function view(): AgentPlanView {
    return normalizePlanDetail(fullPlan())!;
}

describe("normalizePlanDetail", () => {
    test("完整计划：步骤状态映射、付费合计、版本与画布版本保留", () => {
        const plan = view();
        expect(plan.id).toBe("plan-1");
        expect(plan.version).toBe(2);
        expect(plan.intent).toBe("create");
        expect(plan.title).toBe("背心主图套图");
        expect(plan.status).toBe("executing");
        expect(plan.canvasVersion).toBe("cv-abc");
        expect(plan.estimatedPaidCalls).toBe(2);
        expect(plan.steps.map((step) => step.status)).toEqual(["completed", "inProgress", "failed"]);
        expect(plan.steps[2].note).toBe("上游超时");
        expect(plan.steps[1].expectedOutput).toBe("主图节点");
    });

    test("缺字段降级：只给标题时不报错，默认值补齐、可渲染", () => {
        const plan = normalizePlanDetail({ title: "只有标题" });
        expect(plan).not.toBeNull();
        expect(plan!.id).toBe("");
        expect(plan!.version).toBe(1);
        expect(plan!.title).toBe("只有标题");
        expect(plan!.steps).toEqual([]);
        expect(plan!.status).toBe("unknown");
        expect(plan!.estimatedPaidCalls).toBe(0);
    });

    test("缺标题时用第一步动作兜底；全缺时用「计划」", () => {
        expect(normalizePlanDetail({ steps: [{ action: "先做这一步" }] })!.title).toBe("先做这一步");
        expect(normalizePlanDetail({})!.title).toBe("计划");
    });

    test("非对象/空值返回 null（不渲染空卡）", () => {
        expect(normalizePlanDetail(null)).toBeNull();
        expect(normalizePlanDetail(undefined)).toBeNull();
        expect(normalizePlanDetail("计划")).toBeNull();
        expect(normalizePlanDetail(42)).toBeNull();
        expect(normalizePlanDetail([])).toBeNull();
    });

    test("步骤状态未知字符串与付费估计非法值都收敛，不抛错", () => {
        const plan = normalizePlanDetail({
            id: "p",
            steps: [
                { action: "一步", status: "weird-status", estimatedPaidCalls: "3" },
                { action: "二步", status: "skipped", estimatedPaidCalls: -2 },
                { action: "三步", estimatedPaidCalls: Number.NaN },
            ],
        })!;
        expect(plan.steps.map((step) => step.status)).toEqual(["pending", "skipped", "pending"]);
        expect(plan.steps.map((step) => step.estimatedPaidCalls)).toEqual([3, 0, 0]);
        expect(plan.steps.map((step) => step.index)).toEqual([1, 2, 3]);
        expect(plan.estimatedPaidCalls).toBe(3);
    });

    test("无动作的步骤被丢弃；全部无动作时步骤为空但计划仍可渲染", () => {
        const plan = normalizePlanDetail({ id: "p", title: "空步骤", steps: [{ status: "pending" }, { action: "  " }] })!;
        expect(plan.steps).toEqual([]);
        expect(plan.title).toBe("空步骤");
    });
});

describe("planDetailEnvelope", () => {
    test("只认 typed plan_detail 信封，带作用域字段", () => {
        const plan = fullPlan();
        expect(planDetailEnvelope({ v: 1, agent: "native", threadId: "th-1", turnId: "tu-1", event: { t: "plan_detail", plan } })).toEqual({
            plan,
            agent: "native",
            threadId: "th-1",
            turnId: "tu-1",
            replayed: false,
        });
    });

    test("未知事件类型不消费（兜底锁）：plan.updated、raw plan.detail、缺 event 都返回 null", () => {
        expect(planDetailEnvelope({ event: { t: "plan", plan: [] } })).toBeNull();
        expect(planDetailEnvelope({ event: { t: "raw", type: "plan.detail", payload: { plan: fullPlan() } } })).toBeNull();
        expect(planDetailEnvelope({ event: { t: "delta", id: "m1", text: "hi" } })).toBeNull();
        expect(planDetailEnvelope({})).toBeNull();
        expect(planDetailEnvelope(null)).toBeNull();
        expect(planDetailEnvelope("plan_detail")).toBeNull();
    });

    test("plan_detail 缺 plan 字段时返回 null（不渲染空卡）", () => {
        expect(planDetailEnvelope({ event: { t: "plan_detail" } })).toBeNull();
    });
});

describe("isNewerPlan", () => {
    test("无当前计划时任何计划都更新；不同计划族直接替换", () => {
        expect(isNewerPlan(null, view())).toBe(true);
        const other = { ...view(), id: "plan-2", version: 1 };
        expect(isNewerPlan(view(), other)).toBe(true);
    });

    test("同族按 version 取大者；同版本按 updatedAt 取新者", () => {
        const current = view();
        expect(isNewerPlan(current, { ...current, version: 3 })).toBe(true);
        expect(isNewerPlan(current, { ...current, version: 1 })).toBe(false);
        expect(isNewerPlan(current, { ...current, version: 2, updatedAt: 2000 })).toBe(true);
        expect(isNewerPlan(current, { ...current, version: 2, updatedAt: 1000 })).toBe(false);
        expect(isNewerPlan(current, { ...current, version: 2, updatedAt: 500 })).toBe(false);
    });
});

describe("planProgress / failedPlanStep", () => {
    test("进度只计 completed；空计划为 0", () => {
        expect(planProgress(view())).toEqual({ done: 1, total: 3, percent: 33 });
        expect(planProgress({ ...view(), steps: [] })).toEqual({ done: 0, total: 0, percent: 0 });
    });

    test("失败步定位：有失败步返回第一步失败步，否则 null", () => {
        expect(failedPlanStep(view())?.index).toBe(3);
        expect(failedPlanStep({ ...view(), steps: view().steps.slice(0, 2) })).toBeNull();
    });
});

describe("修订构造器", () => {
    test("删步：存在序号出修订，不存在返回 null", () => {
        expect(revisionForRemove(view(), 2)).toEqual({ removeIndexes: [2] });
        expect(revisionForRemove(view(), 9)).toBeNull();
    });

    test("改步：有实际改动才出修订，无改动/空动作返回 null", () => {
        expect(revisionForUpdate(view(), 2, { action: "生成白底主图（改用新参考图）" })).toEqual({
            updates: [{ index: 2, action: "生成白底主图（改用新参考图）" }],
        });
        expect(revisionForUpdate(view(), 2, { action: "生成白底主图" })).toBeNull();
        expect(revisionForUpdate(view(), 2, { action: "   " })).toBeNull();
        expect(revisionForUpdate(view(), 9, { action: "x" })).toBeNull();
        expect(revisionForUpdate(view(), 1, { expectedOutput: "新产物" })).toEqual({
            updates: [{ index: 1, expectedOutput: "新产物" }],
        });
    });

    test("改序：上下移一位出修订，原地/越界/不存在返回 null", () => {
        expect(revisionForMove(view(), 2, 1)).toEqual({ move: { fromIndex: 2, toIndex: 1 } });
        expect(revisionForMove(view(), 2, 3)).toEqual({ move: { fromIndex: 2, toIndex: 3 } });
        expect(revisionForMove(view(), 2, 2)).toBeNull();
        expect(revisionForMove(view(), 1, 0)).toBeNull();
        expect(revisionForMove(view(), 3, 4)).toBeNull();
        expect(revisionForMove(view(), 9, 1)).toBeNull();
    });
});

describe("summarizePlanVersions", () => {
    test("版本列表取步骤摘要；非法输入返回空数组", () => {
        const versions = [
            { version: 1, title: "第一版", status: "draft", updatedAt: 10, steps: [{ index: 1, action: "A", status: "pending" }] },
            { version: 2, title: "第二版", status: "executing", updatedAt: 20, steps: fullPlan().steps },
        ];
        const summaries = summarizePlanVersions(versions);
        expect(summaries.length).toBe(2);
        expect(summaries[1].steps.length).toBe(3);
        expect(summaries[1].steps[1].status).toBe("inProgress");
        expect(summarizePlanVersions(null)).toEqual([]);
        expect(summarizePlanVersions("x")).toEqual([]);
        expect(summarizePlanVersions([{ version: "bad" }])).toEqual([]);
    });
});
