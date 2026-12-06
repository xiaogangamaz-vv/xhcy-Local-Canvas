import crypto from "node:crypto";

import { GARMENT_STAGES, stageById } from "./registry.js";
import { artifactHash, payloadHash, WorkflowStore } from "./store.js";
import type {
  Artifact,
  RunManifest,
  StageDefinition,
  StageRunState,
  TraceEvent,
  TraceKind,
  WorkflowPlan,
} from "./types.js";

/** 执行器抛此信号表示挂起（进程被杀/等待外部输入），运行可从断点恢复。 */
export class SuspendSignal extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "SuspendSignal";
  }
}

export interface StageContext {
  stage: StageDefinition;
  /** 按 inputTypes 命中的输入产物（按引用传）。 */
  inputs: Artifact[];
  /** 本次运行已产出的全部产物（deliver 阶段打包用）。 */
  artifacts: Artifact[];
  params: Record<string, unknown>;
}

/** 阶段执行器 = 能力槽位背后的端点（模型渠道/本地管线），测试以假端点注入。 */
export type StageExecutor = (ctx: StageContext) => Promise<{ payload: unknown }>;

export interface WorkflowEngineOptions {
  store: WorkflowStore;
  executors: Map<string, StageExecutor>;
  fallbacks?: Map<string, StageExecutor>;
  /** 阶段内重试退避（毫秒）；失败策略第一层：偶发错误自动重试 1 次。 */
  retryBackoffMs?: number;
  stages?: StageDefinition[];
}

const MAX_ATTEMPTS = 2; // 首跑 + 重试 1 次（调度架构 §3.2 第一层）

/**
 * 轻量 DAG 工作流引擎（L1 试点载体，与 Mastra 接口对齐的自研薄引擎）。
 * 每步状态迁移后立即落盘 manifest；失败走四层策略：
 * 重试 → 换路（fallback，trace 披露） → 降级跳过（可选/无硬依赖下游）
 * → 停链显形（关键阶段或硬依赖链断裂）。
 */
export class WorkflowEngine {
  private readonly stages: StageDefinition[];
  private readonly retryBackoffMs: number;

  constructor(private readonly opts: WorkflowEngineOptions) {
    this.stages = opts.stages ?? GARMENT_STAGES;
    this.retryBackoffMs = opts.retryBackoffMs ?? 250;
  }

  getTrace(runId: string): TraceEvent[] {
    return this.opts.store.loadRun(runId).trace;
  }

  async run(plan: WorkflowPlan, input: { payload: unknown }): Promise<RunManifest> {
    const now = Date.now();
    const run: RunManifest = {
      runId: crypto.randomUUID(),
      traceId: crypto.randomUUID(),
      templateId: plan.templateId,
      plan,
      status: "running",
      stages: plan.stages.map((s) => ({ stageId: s.stageId, status: "pending", attempts: 0 })),
      artifacts: [],
      trace: [],
      createdAt: now,
      updatedAt: now,
    };
    const source: Artifact = {
      artifactId: "",
      type: "SourceImage",
      stageId: "source",
      params: {},
      sourceArtifactIds: [],
      hash: artifactHash("source", {}, [payloadHash(input.payload)]),
      payload: input.payload,
      createdAt: now,
    };
    source.artifactId = source.hash;
    this.opts.store.saveArtifact(source);
    run.artifacts.push(source);
    this.trace(run, "run_started", undefined, `模板 ${plan.templateId}，共 ${plan.stages.length} 阶段`);
    this.opts.store.saveRun(run);
    return this.execute(run);
  }

  /** 从磁盘 manifest 恢复运行：已完成阶段不重算，只续跑 pending 阶段。 */
  async resume(runId: string): Promise<RunManifest> {
    const run = this.opts.store.loadRun(runId);
    if (run.status === "succeeded") return run;
    run.status = "running";
    this.trace(run, "run_resumed", undefined, `从断点恢复，已完成 ${run.stages.filter((s) => s.status === "done").length} 阶段不重算`);
    this.opts.store.saveRun(run);
    return this.execute(run);
  }

  private trace(run: RunManifest, kind: TraceKind, stageId?: string, detail?: string): void {
    run.trace.push({ seq: run.trace.length + 1, ts: Date.now(), traceId: run.traceId, kind, stageId, detail });
  }

  private stageState(run: RunManifest, stageId: string): StageRunState {
    const state = run.stages.find((s) => s.stageId === stageId);
    if (!state) throw new Error(`运行清单缺少阶段状态：${stageId}`);
    return state;
  }

  private conditionMet(run: RunManifest, key: string): boolean {
    return run.artifacts.some((a) => {
      const payload = a.payload as Record<string, unknown> | null;
      return !!payload && typeof payload === "object" && payload[key] === true;
    });
  }

  private async execute(run: RunManifest): Promise<RunManifest> {
    for (const planned of run.plan.stages) {
      const state = this.stageState(run, planned.stageId);
      if (state.status === "done" || state.status === "skipped") continue;
      const def = stageById(this.stages, planned.stageId);

      // 硬依赖阶段被跳过 → 本阶段连带跳过（降级链）。
      const blockedBy = def.hardDeps
        .map((dep) => run.stages.find((s) => s.stageId === dep))
        .find((s) => s?.status === "skipped");
      if (blockedBy) {
        state.status = "skipped";
        state.skipReason = `dependency_skipped:${blockedBy.stageId}`;
        this.trace(run, "stage_skipped", def.id, `硬依赖 ${blockedBy.stageId} 已跳过，连带跳过`);
        this.opts.store.saveRun(run);
        continue;
      }

      // 条件阶段：条件未满足（如未检出破损）直接跳过，不白跑付费阶段。
      if (planned.conditional && !this.conditionMet(run, planned.conditional)) {
        state.status = "skipped";
        state.skipReason = "condition_not_met";
        this.trace(run, "stage_skipped", def.id, `条件 ${planned.conditional} 未满足，跳过`);
        this.opts.store.saveRun(run);
        continue;
      }

      const inputs = run.artifacts.filter((a) => def.inputTypes.includes(a.type));
      const sourceHashes = (def.id === "deliver" ? run.artifacts : inputs).map((a) => a.hash);
      const hash = artifactHash(def.id, planned.params, sourceHashes);

      // 内容寻址缓存命中：不调端点、不重算。
      const cached = this.opts.store.findArtifactByHash(hash);
      if (cached) {
        state.status = "done";
        state.artifactId = cached.artifactId;
        if (!run.artifacts.some((a) => a.hash === cached.hash)) run.artifacts.push(cached);
        this.trace(run, "cache_hit", def.id, `产物 ${cached.hash} 命中缓存，跳过执行`);
        this.opts.store.saveRun(run);
        continue;
      }

      const outcome = await this.executeStage(run, def, planned.params, inputs, hash);
      if (outcome === "suspended") return run;
      if (outcome === "failed") return run;
      this.opts.store.saveRun(run);
    }
    run.status = "succeeded";
    this.trace(run, "run_done", undefined, run.degradedNote ? `降级完成：${run.degradedNote}` : "全链完成");
    this.opts.store.saveRun(run);
    return run;
  }

  private async executeStage(
    run: RunManifest,
    def: StageDefinition,
    params: Record<string, unknown>,
    inputs: Artifact[],
    hash: string,
  ): Promise<"done" | "suspended" | "failed"> {
    const state = this.stageState(run, def.id);
    const executor = this.opts.executors.get(def.id);
    if (!executor) return this.failOrDegrade(run, def, new Error(`阶段 ${def.id} 未绑定执行器（能力槽 ${def.capabilitySlot ?? "local"} 未绑定）`));
    state.status = "running";
    this.trace(run, "stage_started", def.id, def.name);
    this.opts.store.saveRun(run);

    let lastError: Error | undefined;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      state.attempts += 1;
      try {
        const { payload } = await executor({ stage: def, inputs, artifacts: [...run.artifacts], params });
        return this.completeStage(run, def, params, inputs, hash, payload);
      } catch (err) {
        if (err instanceof SuspendSignal) {
          state.status = "pending";
          run.status = "suspended";
          this.trace(run, "run_suspended", def.id, err.message);
          this.opts.store.saveRun(run);
          return "suspended";
        }
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < MAX_ATTEMPTS) {
          this.trace(run, "stage_retry", def.id, `第 ${attempt} 次失败后重试：${lastError.message}`);
          if (this.retryBackoffMs > 0) await new Promise((r) => setTimeout(r, this.retryBackoffMs));
        }
      }
    }

    // 换路：备选执行器只试一次，且必须在 trace 中披露（不许静默换路）。
    const fallback = this.opts.fallbacks?.get(def.id);
    if (fallback && lastError) {
      this.trace(run, "stage_fallback", def.id, `主路失败（${lastError.message}），换路 fallback${def.fallbackNote ? `：${def.fallbackNote}` : ""}`);
      state.attempts += 1;
      try {
        const { payload } = await fallback({ stage: def, inputs, artifacts: [...run.artifacts], params });
        return this.completeStage(run, def, params, inputs, hash, payload);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    return this.failOrDegrade(run, def, lastError ?? new Error("未知失败"));
  }

  private completeStage(
    run: RunManifest,
    def: StageDefinition,
    params: Record<string, unknown>,
    inputs: Artifact[],
    hash: string,
    payload: unknown,
  ): "done" {
    const artifact: Artifact = {
      artifactId: hash,
      type: def.outputType,
      stageId: def.id,
      params,
      sourceArtifactIds: inputs.map((a) => a.artifactId),
      hash,
      payload,
      createdAt: Date.now(),
    };
    this.opts.store.saveArtifact(artifact);
    run.artifacts.push(artifact);
    const state = this.stageState(run, def.id);
    state.status = "done";
    state.artifactId = artifact.artifactId;
    this.trace(run, "stage_done", def.id, `产物 ${artifact.type} ${hash}`);
    this.opts.store.saveRun(run);
    return "done";
  }

  /** 失败第四层/第三层分流：可选或无硬依赖下游 → 降级跳过；否则停链显形。 */
  private failOrDegrade(run: RunManifest, def: StageDefinition, err: Error): "done" | "failed" {
    const state = this.stageState(run, def.id);
    const hasHardDownstream = run.plan.stages.some((s) => {
      if (s.stageId === def.id) return false;
      return stageById(this.stages, s.stageId).hardDeps.includes(def.id);
    });
    if (!def.critical && (def.optional || !hasHardDownstream)) {
      state.status = "skipped";
      state.error = err.message;
      state.skipReason = "degraded_after_failure";
      run.degradedNote = [run.degradedNote, `${def.id} 未完成（${err.message}），结果为降级版`].filter(Boolean).join("；");
      this.trace(run, "stage_skipped", def.id, `失败后降级跳过：${err.message}`);
      this.opts.store.saveRun(run);
      return "done";
    }
    state.status = "failed";
    state.error = err.message;
    run.status = "failed";
    run.failure = { stageId: def.id, error: err.message };
    this.trace(run, "run_failed", def.id, `停链于阶段 ${def.id}（${def.name}）：${err.message}`);
    this.opts.store.saveRun(run);
    return "failed";
  }
}
