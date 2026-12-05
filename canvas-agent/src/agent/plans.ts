import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { AgentIntent} from "../canvas/tool-catalog.js";
import { CONFIG_DIR} from "../config.js";
import { logger} from "../utils/logger.js";
import type { AgentEmit} from "./types.js";
import { markStructuredState} from "./compaction-exemptions.js";
import type { NativeMessage} from "./native-history.js";

/**
* 计划层数据（AG-1 WP1.2/WP1.3，设计方案 4.1/4.2 的 [5 计划]）：
* create 意图先由主模型在计划模式产出一份 Plan（步骤/每步预期产物/预计付费调用次数），
* 用户在计划卡上确认后才执行；执行按步推进并回写状态，用户中途改计划（删步/改参/改序）
* 产生新版本、旧版留痕，执行在步边界（回合边界）切换到新版，不硬切正在跑的那一步。
* 本批只做 agent 侧：数据结构、存储、事件形状与执行状态机；web 计划卡渲染是下一批——
* 事件走既有通道：plan.updated 与 Codex 同形（bot-events 已有翻译、面板已有渲染），
* plan.detail 携带完整 Plan JSON 定版形状（当前经翻译层 raw 兜底、面板默认忽略，不报错）。
*/

export type PlanStepStatus = "pending" | "running" | "done" | "failed" | "skipped";
export type PlanStatus = "draft" | "confirmed" | "executing" | "completed" | "failed" | "superseded";

export type PlanStep = {
/** 步序（从 1 起）；修订重排后按新顺序重新编号，步骤身份以（序号 + 动作原文）判定。 */
index: number;
action: string;
/** 这一步做完应产出什么（节点/文件/结论的人话描述），计划卡与自检对照用。 */
expectedOutput?: string;
/** 这一步预计触发的付费生成调用次数（0 = 不花钱）；计划确认时据此向用户预告总费用。 */
estimatedPaidCalls: number;
status: PlanStepStatus;
note?: string;
};

export type AgentPlan = {
/** 计划族 id：同一计划的全部版本共用它，版本以 version 区分。 */
id: string;
version: number;
intent: AgentIntent;
title: string;
steps: PlanStep[];
status: PlanStatus;
/** 计划产出时绑定的画布状态版本（AG-3 的内容哈希）；执行时画布已大变样应重规划，校验是 AG-2 的事。 */
canvasVersion: string | null;
conversationId?: string;
projectId?: string;
createdAt: number;
updatedAt: number;
};

/** 计划修订动作：删步（按当前序号）、改步（按当前序号改动作/产物/费用估计）、改序（把某步移到新位置）。 */
export type PlanRevision = {
removeIndexes?: number[];
updates?: Array<{ index: number; action?: string; expectedOutput?: string; estimatedPaidCalls?: number}>;
move?: { fromIndex: number; toIndex: number};
};

/** 归一付费次数估计：只收非负整数，其余一律 0（模型给的估计不可信到能当计费依据，只作预告）。 */
function paidCallsOf(value: unknown): number {
const num = Number(value);
return Number.isFinite(num) && num > 0? Math.floor(num): 0;
}

function textOf(value: unknown): string {
return typeof value === "string"? value.trim(): "";
}

/**
* 归一模型产出的步骤数组（计划模式的原始 JSON）：每步必须有 action（兼容 step/title 别名），
* expectedOutput 兼容 output/artifact 别名，付费估计兼容 estimatedPaidCalls/paidCalls 别名。
* 不是数组、为空、或任一步缺动作都抛错——计划宁可不出，也不出一份缺胳膊少腿的计划让执行层猜。
*/
export function normalizePlanSteps(raw: unknown): PlanStep[] {
if (!Array.isArray(raw) ||!raw.length) throw new Error("计划步骤为空或不是数组");
return raw.map((item, position) => {
const record = item && typeof item === "object"? (item as Record<string, unknown>): {};
const action = textOf(record.action) || textOf(record.step) || textOf(record.title);
if (!action) throw new Error(`计划第 ${position + 1} 步缺少动作描述`);
const expectedOutput = textOf(record.expectedOutput) || textOf(record.output) || textOf(record.artifact);
return {
index: position + 1,
action,
...(expectedOutput? { expectedOutput}: {}),
estimatedPaidCalls: paidCallsOf(record.estimatedPaidCalls?? record.paidCalls),
status: "pending" as PlanStepStatus,
};
});
}

/** 计划模式的系统提示：只许输出一个 JSON 对象，步骤要可执行、可验收，付费步必须给次数估计。 */
export const PLAN_GENERATION_SYSTEM_PROMPT = [
"你是一个任务规划器。只输出一个 JSON 对象，不要输出任何其他文字、不要用代码块包裹。",
"把用户的创作需求拆成一份可执行计划：每一步是一个独立可验收的动作（建节点、生成、编辑、整理、汇报），步骤之间有先后依赖的按执行顺序排。",
'输出形状：{"title":"计划标题（一句话）","steps":[{"action":"这一步做什么","expectedOutput":"做完产出什么","estimatedPaidCalls":0}]}。',
"estimatedPaidCalls 是这一步预计触发的付费生成调用次数（生图/生视频/生音频/文本生成的次数），不花钱的步骤填 0，不要漏填。",
"步骤数控制在 2..8 步；不要把一句话能做完的简单操作拆成计划。",
].join("\n");

/** 解析计划模式的原始回复（剥代码块、取第一个 JSON 对象）为标题 + 归一步骤；形状不对抛错。 */
export function parsePlanDraftReply(raw: string): { title: string; steps: PlanStep[]} {
const cleaned = raw.replace(/```(?:json)?/gi, " ").trim();
const start = cleaned.indexOf("{");
const end = cleaned.lastIndexOf("}");
if (start < 0 || end <= start) throw new Error("规划器未返回 JSON");
const parsed = JSON.parse(cleaned.slice(start, end + 1)) as { title?: unknown; steps?: unknown};
const steps = normalizePlanSteps(parsed.steps);
return { title: textOf(parsed.title) || steps[0].action, steps};
}

/** 新建一份计划（版本 1、草稿态、步骤全 pending）。 */
export function createPlan(input: { intent: AgentIntent; title: string; steps: PlanStep[]; canvasVersion: string | null; conversationId?: string; projectId?: string}): AgentPlan {
const now = Date.now();
return {
id: crypto.randomUUID(),
version: 1,
intent: input.intent,
title: input.title,
steps: input.steps.map((step, position) => ({...step, index: position + 1, status: "pending" as PlanStepStatus})),
status: "draft",
canvasVersion: input.canvasVersion,
...(input.conversationId? { conversationId: input.conversationId}: {}),
...(input.projectId? { projectId: input.projectId}: {}),
createdAt: now,
updatedAt: now,
};
}

/**
* 按修订动作产出新版本（旧版本对象不改动、由存储层留痕）：
* 先改步、再删步、最后改序，序号按新顺序重编。步骤状态结转口径：新版某步的（序号 + 动作原文）
* 与旧版某步完全一致时保留其状态（已完成的步改个产物描述不该重跑），其余一律回到 pending；
* 计划状态结转：执行中→执行中（running 由执行器按「第一个未完成步」重算）、已确认→已确认、其余→草稿。
*/
export function revisePlan(plan: AgentPlan, revision: PlanRevision): AgentPlan {
let steps = plan.steps.map((step) => ({...step}));
for (const update of revision.updates || []) {
const step = steps.find((item) => item.index === update.index);
if (!step) continue;
if (update.action!== undefined) step.action = update.action;
if (update.expectedOutput!== undefined) step.expectedOutput = update.expectedOutput || undefined;
if (update.estimatedPaidCalls!== undefined) step.estimatedPaidCalls = paidCallsOf(update.estimatedPaidCalls);
}
if (revision.removeIndexes?.length) {
const remove = new Set(revision.removeIndexes);
steps = steps.filter((step) =>!remove.has(step.index));
}
if (revision.move) {
const from = steps.findIndex((step) => step.index === revision.move!.fromIndex);
if (from >= 0) {
const [moved] = steps.splice(from, 1);
const to = Math.max(0, Math.min(steps.length, revision.move.toIndex - 1));
steps.splice(to, 0, moved);
}
}
if (!steps.length) throw new Error("修订后计划没有步骤了");
const oldStatusByKey = new Map(plan.steps.map((step) => [`${step.index}::${step.action}`, step.status]));
const renumbered = steps.map((step, position) => {
const index = position + 1;
const kept = oldStatusByKey.get(`${index}::${step.action}`);
if (kept) return {...step, index, status: kept};
const { note: _staleNote, ...rest } = step;
return {...rest, index, status: "pending" as PlanStepStatus};
});
return {
...plan,
version: plan.version + 1,
steps: renumbered,
status: plan.status === "executing"? "executing": plan.status === "confirmed"? "confirmed": "draft",
updatedAt: Date.now(),
};
}

/**
* 失败计划重试（AG-1 批 2，计划卡「重试」入口）：只接受 failed 态计划——失败步回到 pending
* （失败附注清除，避免旧原因留在新一轮里）、其余步状态不动，计划回 executing 并点亮第一步；
* 非失败态或不存在的计划原样返回，不改状态（调用方据此判 409/404）。
*/
export function retryPlan(store: PlanStore, planId: string): AgentPlan | undefined {
const plan = store.get(planId);
if (!plan || plan.status !== "failed") return plan;
const steps = plan.steps.map((step) => {
if (step.status !== "failed") return step;
const { note: _staleNote, ...rest } = step;
return {...rest, status: "pending" as PlanStepStatus};
});
const next = ensureRunningStep({...plan, steps, status: "executing" as PlanStatus, updatedAt: Date.now()});
store.save(next);
return next;
}

/** 当前应执行的步：正在跑的优先，其次第一个 pending；全部收尾时返回 null。 */
export function currentPlanStep(plan: AgentPlan): PlanStep | null {
return plan.steps.find((step) => step.status === "running")?? plan.steps.find((step) => step.status === "pending")?? null;
}

/** 计划的付费预告总数（各步估计求和），确认卡与费用预告共用。 */
export function planEstimatedPaidCalls(plan: AgentPlan): number {
return plan.steps.reduce((sum, step) => sum + step.estimatedPaidCalls, 0);
}

/* ================= 存储 ================= */

/** 计划文件格式版本；与历史文件、通信协议版本独立管理。 */
export const PLANS_FILE_VERSION = 1;

const PLANS_FILE_NAME = "plans.json";

type PlansFile = { version: number; plans: Record<string, AgentPlan[]>};

function isPlanLike(value: unknown): value is AgentPlan {
if (!value || typeof value!== "object") return false;
const plan = value as Partial<AgentPlan>;
return typeof plan.id === "string" && typeof plan.version === "number" && Array.isArray(plan.steps) && typeof plan.title === "string";
}

/**
* 计划存储：按计划族 id 保存全部版本，落盘到配置目录的 plans.json。
* 存储纪律与 ProjectMemoryStore 对齐：临时文件 + rename 原子替换；首次覆盖前先备份.bak；
* 文件损坏或版本未知时拒绝覆盖原文件、降级为纯内存模式并置 degraded 标记对外可见。
*/
export class PlanStore {
readonly persistent: boolean;
private readonly filePath: string;
private readonly families = new Map<string, AgentPlan[]>();
private hadFileAtLoad = false;
private backedUp = false;
private degradedFlag = false;

constructor(dir: string) {
this.filePath = path.join(dir, PLANS_FILE_NAME);
this.persistent = this.load();
}

get degraded() {
return this.degradedFlag;
}

/** 保存一份计划的某个版本（同族同版本已存在时原地替换），并落盘。 */
save(plan: AgentPlan) {
const versions = this.families.get(plan.id)?? [];
const at = versions.findIndex((item) => item.version === plan.version);
if (at >= 0) versions[at] = plan;
else versions.push(plan);
versions.sort((a, b) => a.version - b.version);
this.families.set(plan.id, versions);
this.persist();
}

/** 取某计划族的指定版本；不给版本时取最新版。 */
get(planId: string, version?: number): AgentPlan | undefined {
const versions = this.families.get(planId);
if (!versions?.length) return undefined;
return version === undefined? versions[versions.length - 1]: versions.find((item) => item.version === version);
}

/** 某计划族的全部版本（按版本升序），修订留痕的读取面。 */
versions(planId: string): AgentPlan[] {
return [...(this.families.get(planId)?? [])];
}

/** 某会话当前有效的计划（最新版仍处 draft/confirmed/executing 的，取最近更新的一族）；没有时返回 undefined。 */
latestForConversation(conversationId: string): AgentPlan | undefined {
let best: AgentPlan | undefined;
for (const versions of this.families.values()) {
const latest = versions[versions.length - 1];
if (!latest || latest.conversationId!== conversationId) continue;
if (!["draft", "confirmed", "executing"].includes(latest.status)) continue;
if (!best || latest.updatedAt > best.updatedAt) best = latest;
}
return best;
}

private load() {
let raw: string;
try {
raw = fs.readFileSync(this.filePath, "utf8");
} catch {
return true;
}
this.hadFileAtLoad = true;
try {
const data = JSON.parse(raw) as PlansFile;
if (!data || typeof data!== "object" || data.version!== PLANS_FILE_VERSION ||!data.plans || typeof data.plans!== "object") throw new Error("计划文件结构或版本不受支持");
for (const [id, versions] of Object.entries(data.plans)) {
if (Array.isArray(versions)) {
const valid = versions.filter(isPlanLike).sort((a, b) => a.version - b.version);
if (valid.length) this.families.set(id, valid);
}
}
return true;
} catch (error) {
logger.warn("计划文件损坏或版本未知，已降级为纯内存模式，原文件不会被覆盖", { file: this.filePath, error});
this.families.clear();
this.degradedFlag = true;
return false;
}
}

private persist() {
if (!this.persistent) return;
try {
fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700});
if (!this.backedUp && this.hadFileAtLoad && fs.existsSync(this.filePath)) {
fs.copyFileSync(this.filePath, `${this.filePath}.bak`);
this.backedUp = true;
}
const data: PlansFile = { version: PLANS_FILE_VERSION, plans: Object.fromEntries(this.families)};
const tmpPath = `${this.filePath}.tmp-${process.pid}`;
fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600});
fs.renameSync(tmpPath, this.filePath);
} catch (error) {
logger.warn("计划落盘失败，计划只保留在内存中", { file: this.filePath, error});
}
}
}

let defaultPlanStore: PlanStore | null = null;

/** 默认计划存储（配置目录）；首次调用时加载已有文件。 */
export function getDefaultPlanStore() {
defaultPlanStore??= new PlanStore(CONFIG_DIR);
return defaultPlanStore;
}

/* ================= 执行状态机（WP1.3 的 agent 侧） ================= */

/** 确认计划：草稿 → 已确认。已是确认/执行态时原样返回（幂等）。 */
export function confirmPlan(store: PlanStore, planId: string): AgentPlan | undefined {
const plan = store.get(planId);
if (!plan) return undefined;
if (plan.status!== "draft") return plan;
const next = {...plan, status: "confirmed" as PlanStatus, updatedAt: Date.now()};
store.save(next);
return next;
}

/** 保证执行态计划恰有一步在跑：没有 running 时把第一个 pending 置 running；无 pending 时不动。 */
function ensureRunningStep(plan: AgentPlan): AgentPlan {
if (plan.steps.some((step) => step.status === "running")) return plan;
const nextPending = plan.steps.find((step) => step.status === "pending");
if (!nextPending) return plan;
return {...plan, steps: plan.steps.map((step) => (step.index === nextPending.index? {...step, status: "running" as PlanStepStatus}: step))};
}

/** 开始执行：已确认（或草稿经确认后）→ 执行中，并点亮第一步。 */
export function beginPlanExecution(store: PlanStore, planId: string): AgentPlan | undefined {
const plan = store.get(planId);
if (!plan) return undefined;
if (plan.status === "completed" || plan.status === "failed") return plan;
const next = ensureRunningStep({...plan, status: "executing" as PlanStatus, updatedAt: Date.now()});
store.save(next);
return next;
}

/**
* 推进当前步：把正在跑的步（没有时取第一个 pending）按 outcome 收尾——
* done 则点亮下一步、无下一步时计划 completed；failed 则计划 failed（失败步之后的步保持 pending，计划不再往下走）。
* 本批的推进粒度是回合：执行计划的回合成功收尾推一步、失败收尾标失败步（回合入口接线，见 native.ts 的计划绑定）。
*/
export function advancePlanStep(store: PlanStore, planId: string, outcome: "done" | "failed", note?: string): AgentPlan | undefined {
const plan = store.get(planId);
if (!plan || plan.status!== "executing") return plan;
const current = currentPlanStep(plan);
if (!current) return plan;
let steps = plan.steps.map((step) => (step.index === current.index? {...step, status: outcome === "done"? ("done" as PlanStepStatus): ("failed" as PlanStepStatus),...(note? { note}: {})}: step));
let status: PlanStatus = plan.status;
if (outcome === "failed") {
status = "failed";
} else if (steps.every((step) => step.status === "done" || step.status === "skipped")) {
status = "completed";
}
let next: AgentPlan = {...plan, steps, status, updatedAt: Date.now()};
if (status === "executing") next = ensureRunningStep(next);
store.save(next);
return next;
}

/**
* 步边界版本切换：执行绑定的版本落后于存储中的最新版时，切到最新版继续执行——
* 已完成步的状态在修订时已按（序号+动作）结转（见 revisePlan），这里只需接管执行态并重算 running 步，不硬切。
* 已同步（或计划不在执行态）时返回 switched: false 与当前应执行的版本。
*/
export function switchPlanToLatest(store: PlanStore, planId: string, boundVersion: number): { plan: AgentPlan | undefined; switched: boolean} {
const latest = store.get(planId);
if (!latest) return { plan: undefined, switched: false};
if (latest.version <= boundVersion) return { plan: latest, switched: false};
if (latest.status!== "executing" && latest.status!== "confirmed") return { plan: latest, switched: false};
const next = ensureRunningStep({...latest, status: "executing" as PlanStatus, updatedAt: Date.now()});
store.save(next);
return { plan: next, switched: true};
}

/* ================= 事件与历史 ================= */

/** Codex 计划步骤形状（BotEvent 的 plan 事件既有消费面）：本计划的步骤向它投影，状态映射 done→completed、running→inProgress、其余→pending（失败步的成败由事件 status 字段的计划状态表达）。 */
export function planEventSteps(plan: AgentPlan): Array<{ step: string; status: "pending" | "inProgress" | "completed"}> {
return plan.steps.map((step) => ({
step: step.action,
status: step.status === "done"? "completed": step.status === "running"? "inProgress": "pending",
}));
}

/**
* 计划事件（既有事件通道的两条）：
* plan.updated 与 Codex 同形——payload.plan 是步骤数组、explanation 是计划标题、status 是计划状态，
* bot-events 已有翻译、面板已有计划渲染，本批不改 web 即可见；
* plan.detail 携带完整 Plan（id/版本/费用估计/canvasVersion），形状在此定版，
* 当前经翻译层 raw 兜底下发、面板默认忽略（不报错），供下一批计划卡渲染消费。
*/
export function emitPlanEvents(emit: AgentEmit, plan: AgentPlan) {
emit("agent_event", { agent: "native", type: "plan.updated", plan: planEventSteps(plan), explanation: plan.title, status: plan.status});
emit("agent_event", { agent: "native", type: "plan.detail", plan});
}

/** 计划注入上下文时的人话文本（[5 计划] 层）：标题、版本、状态与逐步清单，当前步明确标出。 */
export function buildPlanContextText(plan: AgentPlan): string {
const current = currentPlanStep(plan);
const lines = plan.steps.map((step) => {
const mark = step.status === "done"? "✓": step.status === "running"? "▶": step.status === "failed"? "✗": "·";
return `${mark} 第 ${step.index} 步：${step.action}${step.expectedOutput? `（产出：${step.expectedOutput}）`: ""}${step.estimatedPaidCalls? `（预计付费生成 ${step.estimatedPaidCalls} 次）`: ""}`;
});
return [
`【执行计划】${plan.title}（v${plan.version}，状态 ${plan.status}）`,
...lines,
current && plan.status === "executing"? `本轮聚焦第 ${current.index} 步：${current.action}。只做这一步，做完就汇报，不要抢跑后续步骤。`: "按计划顺序推进；计划之外的动作先向用户说明。",
].join("\n");
}

/**
* 计划落会话历史的标记消息（AG-3 的 plan 摘要豁免）：计划是状态不是聊天——把当前版本全文以
* structuredState: "plan" 打标写入历史，摘要压缩时原文保留，后续轮次也能从上下文里读到计划现状。
* 每次计划状态有实质变化（新建/修订/确认/执行收尾）时由回合入口追加一条（取最新一条为准）。
*/
export function planHistoryMessage(plan: AgentPlan): NativeMessage {
const lines = plan.steps.map((step) => `第 ${step.index} 步（${step.status}）：${step.action}`);
const text = `【执行计划 ${plan.id} v${plan.version}｜${plan.title}｜状态 ${plan.status}】\n${lines.join("\n")}\n计划全文（JSON）：${JSON.stringify(plan)}`;
return markStructuredState({ role: "assistant", content: text} as NativeMessage, "plan");
}
