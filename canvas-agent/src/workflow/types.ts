/**
 * L1 工作流层（AG-5 试点）核心类型。
 *
 * 与 Mastra 的对齐形态：Stage ≈ Mastra createStep（带 typed 输入/输出声明），
 * Plan ≈ createWorkflow 的静态编排结果，Engine 的 suspend/resume 与
 * run snapshot 持久化对应 Mastra workflow 的挂起/恢复语义。
 * 接口刻意保持引擎无关：日后替换为真 Mastra 时，registry/planner/store
 * 的数据形状不变，只换 engine 的执行内核。
 */

export type ArtifactType =
  | "SourceImage"
  | "PreflightReport"
  | "GarmentMask"
  | "PrintRegionSet"
  | "FlatPrint"
  | "AlphaCutout"
  | "RepairedPrint"
  | "CleanPrint"
  | "HiResPrint"
  | "VectorPrint"
  | "LayeredPrint"
  | "DeliveryBundle";

export type FeeClass = "free" | "paid";

export interface StageDefinition {
  id: string;
  numericId: number;
  name: string;
  /** 消费的产物类型（按引用取，不按值传）。 */
  inputTypes: ArtifactType[];
  outputType: ArtifactType;
  hardDeps: string[];
  softDeps: string[];
  /** 软依赖是否在「免费且有益」时自动纳入闭包（替代输入路径型软依赖为 false）。 */
  softAutoInclude?: boolean;
  fee: FeeClass;
  /** 关键阶段：失败即停链显形。 */
  critical: boolean;
  /** 可选阶段：失败可降级跳过并注明。 */
  optional: boolean;
  /** 仅用户明确要求才跑（超分/矢量等精修类），规划器永不自动纳入。 */
  optInOnly?: boolean;
  /** 模型能力槽位（不写死模型名，见调度架构第五章）。 */
  capabilitySlot?: string;
  /** 换路：主路失败后的一次备选路线说明（执行器由 fallbacks 注入）。 */
  fallbackNote?: string;
  defaultParams?: Record<string, unknown>;
}

export interface TemplateDefinition {
  id: string;
  name: string;
  seedStages: string[];
  /** 条件种子：stageId → 条件键（对已产出产物 payload 求值，为 true 才执行）。 */
  conditionalStages?: Record<string, string>;
  /** 本模板自动纳入的软依赖阶段（逐模板声明，与调度架构模板表逐行口径一致）。 */
  autoIncludeSoftDeps?: string[];
  params?: Record<string, Record<string, unknown>>;
  deliverySpec: string;
}

export interface PlannedStage {
  stageId: string;
  origin: "seed" | "closure" | "soft";
  conditional?: string;
  params: Record<string, unknown>;
}

export interface WorkflowPlan {
  templateId: string;
  stages: PlannedStage[];
}

export interface Artifact {
  artifactId: string;
  type: ArtifactType;
  stageId: string;
  params: Record<string, unknown>;
  sourceArtifactIds: string[];
  /** 内容寻址哈希：hash(源产物哈希 + 阶段 + 参数)。 */
  hash: string;
  payload: unknown;
  createdAt: number;
}

export type StageRunStatus = "pending" | "running" | "done" | "failed" | "skipped";
export type RunStatus = "running" | "succeeded" | "failed" | "suspended";

export interface StageRunState {
  stageId: string;
  status: StageRunStatus;
  attempts: number;
  artifactId?: string;
  error?: string;
  skipReason?: string;
}

export type TraceKind =
  | "run_started"
  | "run_resumed"
  | "run_suspended"
  | "run_done"
  | "run_failed"
  | "stage_started"
  | "stage_done"
  | "stage_retry"
  | "stage_fallback"
  | "stage_skipped"
  | "cache_hit";

export interface TraceEvent {
  seq: number;
  ts: number;
  traceId: string;
  kind: TraceKind;
  stageId?: string;
  detail?: string;
}

export interface RunManifest {
  runId: string;
  traceId: string;
  templateId: string;
  plan: WorkflowPlan;
  status: RunStatus;
  stages: StageRunState[];
  artifacts: Artifact[];
  trace: TraceEvent[];
  degradedNote?: string;
  failure?: { stageId: string; error: string };
  createdAt: number;
  updatedAt: number;
}
