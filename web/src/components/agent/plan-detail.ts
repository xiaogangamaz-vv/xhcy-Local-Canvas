/**
 * AG-1 批 2：plan.detail 的 web 侧归一与修订构造（纯函数，供计划卡与单测共用）。
 * 容忍口径：plan.detail 缺字段（旧版本事件）时降级只渲染已给字段，不报错；非对象直接返回 null（不渲染空卡）。
 * 状态映射（agent 侧 plans.ts 的 PlanStepStatus/PlanStatus → 卡片口径）：running→inProgress、done→completed，
 * 其余 pending/failed/skipped 原样；未知状态收敛为 pending（步骤）/ unknown（计划）。
 */

export type AgentPlanStepStatusView = "pending" | "inProgress" | "completed" | "failed" | "skipped";
export type AgentPlanStatusView = "draft" | "confirmed" | "executing" | "completed" | "failed" | "superseded" | "unknown";

export type AgentPlanStepView = {
    index: number;
    action: string;
    expectedOutput?: string;
    estimatedPaidCalls: number;
    status: AgentPlanStepStatusView;
    note?: string;
};

export type AgentPlanView = {
    id: string;
    version: number;
    intent?: string;
    title: string;
    steps: AgentPlanStepView[];
    status: AgentPlanStatusView;
    /** 计划状态原文（unknown 时保留，供卡片按原文展示，不猜）。 */
    rawStatus?: string;
    estimatedPaidCalls: number;
    canvasVersion?: string;
    updatedAt?: number;
};

export type AgentPlanVersionSummary = {
    version: number;
    title: string;
    status: AgentPlanStatusView;
    updatedAt?: number;
    steps: AgentPlanStepView[];
};

/** 与 agent 侧 PlanRevision 同形的修订动作（删步/改步/改序）。 */
export type AgentPlanRevision = {
    removeIndexes?: number[];
    updates?: Array<{ index: number; action?: string; expectedOutput?: string; estimatedPaidCalls?: number }>;
    move?: { fromIndex: number; toIndex: number };
};

const PLAN_STATUSES: readonly string[] = ["draft", "confirmed", "executing", "completed", "failed", "superseded"];

function record(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function textOf(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

function paidCallsOf(value: unknown): number {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

function stepStatusOf(value: unknown): AgentPlanStepStatusView {
    switch (String(value || "")) {
        case "done":
        case "completed":
            return "completed";
        case "running":
        case "inProgress":
            return "inProgress";
        case "failed":
        case "error":
            return "failed";
        case "skipped":
            return "skipped";
        default:
            return "pending";
    }
}

function planStatusOf(value: unknown): { status: AgentPlanStatusView; rawStatus?: string } {
    const raw = textOf(value);
    if ((PLAN_STATUSES as readonly string[]).includes(raw)) return { status: raw as AgentPlanStatusView };
    return { status: "unknown", ...(raw ? { rawStatus: raw } : {}) };
}

function normalizeStep(item: unknown, position: number): AgentPlanStepView | null {
    const step = record(item);
    if (!step) return null;
    const action = textOf(step.action) || textOf(step.step) || textOf(step.title);
    if (!action) return null;
    const expectedOutput = textOf(step.expectedOutput) || textOf(step.output) || textOf(step.artifact);
    const note = textOf(step.note);
    return {
        index: Number.isInteger(Number(step.index)) && Number(step.index) > 0 ? Number(step.index) : position + 1,
        action,
        ...(expectedOutput ? { expectedOutput } : {}),
        estimatedPaidCalls: paidCallsOf(step.estimatedPaidCalls ?? step.paidCalls),
        status: stepStatusOf(step.status),
        ...(note ? { note } : {}),
    };
}

/** 归一 plan.detail 的完整 Plan：缺字段降级补默认值；非对象返回 null（不渲染空卡）。 */
export function normalizePlanDetail(value: unknown): AgentPlanView | null {
    const plan = record(value);
    if (!plan) return null;
    const rawSteps = Array.isArray(plan.steps) ? plan.steps : [];
    const steps = rawSteps
        .map((item, position) => normalizeStep(item, position))
        .flatMap((step) => (step ? [step] : []))
        .map((step, position) => ({ ...step, index: position + 1 }));
    const title = textOf(plan.title) || steps[0]?.action || "计划";
    const { status, rawStatus } = planStatusOf(plan.status);
    const version = Number.isInteger(Number(plan.version)) && Number(plan.version) > 0 ? Number(plan.version) : 1;
    const canvasVersion = textOf(plan.canvasVersion);
    const updatedAt = Number.isFinite(Number(plan.updatedAt)) ? Number(plan.updatedAt) : undefined;
    return {
        id: textOf(plan.id),
        version,
        ...(textOf(plan.intent) ? { intent: textOf(plan.intent) } : {}),
        title,
        steps,
        status,
        ...(rawStatus ? { rawStatus } : {}),
        estimatedPaidCalls: steps.reduce((sum, step) => sum + step.estimatedPaidCalls, 0),
        ...(canvasVersion ? { canvasVersion } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
    };
}

/**
 * plan_detail 信封的结构守卫（SSE 拦截用，不依赖 formatters 的 BotEvent 联合类型）：
 * 只认 agent 侧翻译层新出的 typed plan_detail；raw 兜底的旧形与 plan.updated 一律不消费。
 * plan 字段缺失时返回 null（不渲染空卡）。
 */
export function planDetailEnvelope(value: unknown): { plan: unknown; agent?: string; threadId?: string; turnId?: string; replayed: boolean } | null {
    const envelope = record(value);
    if (!envelope) return null;
    const event = record(envelope.event);
    if (!event || event.t !== "plan_detail" || event.plan === undefined) return null;
    return {
        plan: event.plan,
        ...(textOf(envelope.agent) ? { agent: textOf(envelope.agent) } : {}),
        ...(textOf(envelope.threadId) ? { threadId: textOf(envelope.threadId) } : {}),
        ...(textOf(envelope.turnId) ? { turnId: textOf(envelope.turnId) } : {}),
        replayed: envelope.replayed === true,
    };
}

/**
 * 多计划并存时只渲染最新版本：不同计划族直接替换；同族按 version 取大者，同版本按 updatedAt 取新者。
 * 同版本且 updatedAt 不变时返回 false（避免同一事件重复刷卡）。
 */
export function isNewerPlan(current: AgentPlanView | null, incoming: AgentPlanView): boolean {
    if (!current) return true;
    if (current.id !== incoming.id) return true;
    if (incoming.version !== current.version) return incoming.version > current.version;
    if (incoming.updatedAt !== undefined && current.updatedAt !== undefined) return incoming.updatedAt > current.updatedAt;
    return false;
}

/** 进度：只计 completed 步；空计划为 0。 */
export function planProgress(plan: AgentPlanView): { done: number; total: number; percent: number } {
    const total = plan.steps.length;
    const done = plan.steps.filter((step) => step.status === "completed").length;
    return { done, total, percent: total ? Math.round((done / total) * 100) : 0 };
}

/** 第一个失败步（卡片标红与重试入口用），无失败步时返回 null。 */
export function failedPlanStep(plan: AgentPlanView): AgentPlanStepView | null {
    return plan.steps.find((step) => step.status === "failed") ?? null;
}

/** 删步修订：序号不存在时返回 null（不发无效请求）。 */
export function revisionForRemove(plan: AgentPlanView, index: number): AgentPlanRevision | null {
    if (!plan.steps.some((step) => step.index === index)) return null;
    return { removeIndexes: [index] };
}

/** 改步修订：无实际改动、空动作或序号不存在时返回 null。 */
export function revisionForUpdate(plan: AgentPlanView, index: number, patch: { action?: string; expectedOutput?: string; estimatedPaidCalls?: number }): AgentPlanRevision | null {
    const step = plan.steps.find((item) => item.index === index);
    if (!step) return null;
    const updates: NonNullable<AgentPlanRevision["updates"]>[number] = { index };
    let changed = false;
    if (patch.action !== undefined) {
        const action = patch.action.trim();
        if (!action || action === step.action) return null;
        updates.action = action;
        changed = true;
    }
    if (patch.expectedOutput !== undefined) {
        const expectedOutput = patch.expectedOutput.trim();
        if (expectedOutput !== (step.expectedOutput || "")) {
            updates.expectedOutput = expectedOutput;
            changed = true;
        }
    }
    if (patch.estimatedPaidCalls !== undefined) {
        const paid = paidCallsOf(patch.estimatedPaidCalls);
        if (paid !== step.estimatedPaidCalls) {
            updates.estimatedPaidCalls = paid;
            changed = true;
        }
    }
    return changed ? { updates: [updates] } : null;
}

/** 改序修订：原地、越界或序号不存在时返回 null。 */
export function revisionForMove(plan: AgentPlanView, fromIndex: number, toIndex: number): AgentPlanRevision | null {
    if (fromIndex === toIndex) return null;
    if (!plan.steps.some((step) => step.index === fromIndex)) return null;
    if (!Number.isInteger(toIndex) || toIndex < 1 || toIndex > plan.steps.length) return null;
    return { move: { fromIndex, toIndex } };
}

/** 版本历史摘要：非法输入返回空数组，不抛错。 */
export function summarizePlanVersions(value: unknown): AgentPlanVersionSummary[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
        const version = record(item);
        if (!version || !Number.isInteger(Number(version.version))) return [];
        const rawSteps = Array.isArray(version.steps) ? version.steps : [];
        const steps = rawSteps
            .map((entry, position) => normalizeStep(entry, position))
            .flatMap((step) => (step ? [step] : []))
            .map((step, position) => ({ ...step, index: position + 1 }));
        const { status } = planStatusOf(version.status);
        const updatedAt = Number.isFinite(Number(version.updatedAt)) ? Number(version.updatedAt) : undefined;
        return [{ version: Number(version.version), title: textOf(version.title) || steps[0]?.action || "计划", status, ...(updatedAt !== undefined ? { updatedAt } : {}), steps }];
    });
}
