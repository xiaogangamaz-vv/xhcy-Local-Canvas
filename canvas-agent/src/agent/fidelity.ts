import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { CanvasSnapshot} from "../canvas/types.js";
import { CONFIG_DIR} from "../config.js";
import { logger} from "../utils/logger.js";
import { markStructuredState} from "./compaction-exemptions.js";
import type { NativeMessage} from "./native-history.js";
import type { AgentEmit} from "./types.js";

/**
* 保真清单与自检闭环（AG-4 WP4.1/WP4.2/WP4.3/WP4.4）：
* 把 agent-instructions.md「参考图纪律」里口头执行的规矩制度化成 agent 内置数据层——
* 生成类任务执行前先产出结构化保真清单（参考图分析 → 清单条目 → 生成提示词逐项点名），
* 生成结果落节点后 Reviewer 按清单逐项回看（自检只做一轮，一轮后仍有 fail 项如实汇报、不循环重试），
* fail 项的修复优先走编辑路径（本仓没有独立的图片编辑端点：编辑 = 以结果图为参考的再次生成，
* canvas_generate_image / canvas_run_generation 带参考图 +「改什么+保留什么」两段式提示词，
* 与平台 /v1/images/generations 的 JSON image 字段参考图形态一致），
* 只有编辑通道不可用或编辑会破坏已 pass 项时才允许重生成，且须写明原因。
* 多义指代（「那个」「它」「改一下」且候选 ≥2）不猜——走 ask_user 点选卡。
* 本批只做 agent 侧：数据结构、存储、事件形状与自检编排；web 自检结果渲染是下一批。
*/

/** 自检轮数上限：一轮封顶（设计方案七、风险与边界：防无限自修烧费用）。 */
export const MAX_REVIEW_ROUNDS = 1;

export type FidelityItemRole = "product" | "character" | "scene" | "prop" | "style";
export type FidelityItemStatus = "pending" | "pass" | "fail" | "unknown";

export type FidelityItem = {
id: string;
/** 来源参考图节点 id（有画布节点时填）。 */
sourceRef?: string;
/** 来源参考图标题（给人看的出处）。 */
sourceTitle?: string;
/** 角色（与 metadata.referenceRoles 的取值对齐）：产品本体/人物/场景/道具/风格。 */
role: FidelityItemRole;
/** 要素描述：必须具体到可逐项核对（如「粉色相机框」），禁止空泛词。 */
element: string;
/** 必须保留：清单里的项默认都要保住；明确可变的项才标 false。 */
mustPreserve: boolean;
/** 验收标准：这项在产物里长什么样才算通过（如「相机框为粉色、形状完整」）。 */
criterion?: string;
status: FidelityItemStatus;
};

export type FidelityChecklistStatus = "active" | "reviewed" | "reported";

export type FidelityChecklist = {
id: string;
conversationId?: string;
planId?: string;
items: FidelityItem[];
status: FidelityChecklistStatus;
/** 已用自检轮数（MAX_REVIEW_ROUNDS = 1，一轮封顶）。 */
reviewRounds: number;
/** 最近一次自检对应的生成节点/任务标识（有值时填，供复检定位）。 */
reviewedNodeId?: string;
createdAt: number;
updatedAt: number;
};

export type ReviewVerdict = "pass" | "fail";
export type ReviewItemResult = { itemId: string; verdict: ReviewVerdict; /** 证据：看到了什么/缺什么，不许空泛，必填。 */ evidence: string};

export type RepairPath = "edit" | "regenerate" | "report";
export type RepairDecision = { itemId: string; path: RepairPath; reason: string};

export type ReviewReport = {
checklistId: string;
nodeId?: string;
/** 第几轮自检（本批恒为 1）。 */
round: number;
results: ReviewItemResult[];
passed: number;
failed: number;
/** 本轮后仍有 fail 项：如实汇报给用户，不自动重生成。 */
needsUser: boolean;
repairs: RepairDecision[];
reviewedAt: number;
};

const ROLES: readonly FidelityItemRole[] = ["product", "character", "scene", "prop", "style"];

function textOf(value: unknown): string {
return typeof value === "string"? value.trim(): "";
}

function recordOf(value: unknown): Record<string, unknown> {
return value && typeof value === "object" &&!Array.isArray(value)? (value as Record<string, unknown>): {};
}

/** 归一模型产出的清单条目数组：每条必须有具体要素描述；角色非法时默认 prop（物件），不丢项。 */
export function normalizeFidelityItems(raw: unknown): FidelityItem[] {
if (!Array.isArray(raw) ||!raw.length) throw new Error("保真清单为空或不是数组");
return raw.map((item, position) => {
const record = recordOf(item);
const element = textOf(record.element) || textOf(record.item) || textOf(record.description);
if (!element) throw new Error(`保真清单第 ${position + 1} 项缺少要素描述`);
const role = textOf(record.role);
return {
id: textOf(record.id) || crypto.randomUUID(),
...(textOf(record.sourceRef)? { sourceRef: textOf(record.sourceRef)}: {}),
...(textOf(record.sourceTitle)? { sourceTitle: textOf(record.sourceTitle)}: {}),
role: (ROLES as readonly string[]).includes(role)? (role as FidelityItemRole): "prop",
element,
mustPreserve: record.mustPreserve!== false,
...(textOf(record.criterion)? { criterion: textOf(record.criterion)}: {}),
status: "pending" as FidelityItemStatus,
};
});
}

/** 参考图分析的系统提示：只许输出一个 JSON 对象，逐张参考图列出必须保留的元素。 */
export const FIDELITY_ANALYSIS_SYSTEM_PROMPT = [
"你是一个参考图分析器。只输出一个 JSON 对象，不要输出任何其他文字、不要用代码块包裹。",
"逐张分析给出的参考图，列出生成结果里必须保留的元素清单：每项写清要素、角色与验收标准。",
"要素必须具体到可逐项核对（如「粉色相机框」「LUCKY MUSIC 字样」），禁止用「保留服装、配色和主要细节」这类空泛词代替清单——清单里没写到的，生成模型就会自由发挥。",
"角色只能取 product（产品本体）/ character（人物）/ scene（场景）/ prop（道具）/ style（风格）之一；看不清某张图的内容时不要猜——那张图不列入清单，并在回复外由调用方另行说明。",
'输出形状：{"items":[{"sourceRef":"参考图节点 id","sourceTitle":"参考图标题","role":"product","element":"粉色相机框","mustPreserve":true,"criterion":"相机框为粉色、形状完整"}]}。',
].join("\n");

/** 解析参考图分析的原始回复（剥代码块、取第一个 JSON 对象）为归一后的清单条目；形状不对抛错。 */
export function parseFidelityAnalysisReply(raw: string): FidelityItem[] {
const cleaned = raw.replace(/```(?:json)?/gi, " ").trim();
const firstBrace = cleaned.indexOf("{");
const firstBracket = cleaned.indexOf("[");
// 裸数组形态：第一个 [ 在第一个 { 之前时按数组解析（对象里的 { 会先出现，不能只看有没有 {）。
if (firstBracket >= 0 && (firstBrace < 0 || firstBracket < firstBrace)) {
const arrayEnd = cleaned.lastIndexOf("]");
if (arrayEnd <= firstBracket) throw new Error("参考图分析未返回 JSON");
return normalizeFidelityItems(JSON.parse(cleaned.slice(firstBracket, arrayEnd + 1)));
}
if (firstBrace < 0) throw new Error("参考图分析未返回 JSON");
const end = cleaned.lastIndexOf("}");
if (end <= firstBrace) throw new Error("参考图分析未返回 JSON");
const parsed = JSON.parse(cleaned.slice(firstBrace, end + 1)) as { items?: unknown };
return normalizeFidelityItems(parsed.items);
}

/** 新建一份保真清单（待自检态、零轮）。 */
export function createFidelityChecklist(input: { items: FidelityItem[]; conversationId?: string; planId?: string}): FidelityChecklist {
const now = Date.now();
return {
id: crypto.randomUUID(),
...(input.conversationId? { conversationId: input.conversationId}: {}),
...(input.planId? { planId: input.planId}: {}),
items: input.items.map((item) => ({...item, status: "pending" as FidelityItemStatus})),
status: "active",
reviewRounds: 0,
createdAt: now,
updatedAt: now,
};
}

const ROLE_LABEL: Record<FidelityItemRole, string> = { product: "产品本体", character: "人物", scene: "场景", prop: "道具", style: "风格"};

/** 生成提示词里必须逐项点名的清单段（计划卡/提示词亮明时复用同一文本）。 */
export function buildFidelityPromptSection(checklist: FidelityChecklist): string {
const lines = checklist.items.map((item, index) => {
const keep = item.mustPreserve ? "【必须保留】" : "【可变】";
const source = item.sourceTitle? `（来源：${item.sourceTitle}）`: "";
const criterion = item.criterion? `；验收：${item.criterion}`: "";
return `${index + 1}. ${keep}${item.element}${source}（角色：${ROLE_LABEL[item.role]}）${criterion}`;
});
return [`保真清单（${checklist.items.length} 项，生成提示词必须逐项点名要保留的元素）：`,...lines].join("\n");
}

/** 清单注入上下文时的人话文本（[6 纪律] 层旁的清单节）：逐项点名 + 生成后自检口径。 */
export function buildFidelityContextText(checklist: FidelityChecklist): string {
return [
`【保真清单 ${checklist.id}｜状态 ${checklist.status}｜已自检 ${checklist.reviewRounds}/${MAX_REVIEW_ROUNDS} 轮】`,
buildFidelityPromptSection(checklist),
"生成提示词必须把以上清单逐项写进去（改什么+保留什么两段式）；生成完成后按清单逐项回看产物，缺项或走样要明说并给出重做方案，不要默认成功。",
].join("\n");
}

/** 自检员的系统提示：只许输出一个 JSON 对象，逐项给 verdict + 证据；证据必填、不许空泛。 */
export const REVIEW_SYSTEM_PROMPT = [
"你是一个生成结果自检员。只输出一个 JSON 对象，不要输出任何其他文字、不要用代码块包裹。",
"对照给出的保真清单，逐项核对下面这张生成结果图：每项给 pass 或 fail，并写清证据——看到了什么（pass）、缺了什么或哪里走样（fail），证据不许空泛（如「符合要求」不算证据，要写具体所见）。",
"看不清的项判 fail 并写明看不清什么，不许猜测通过；只判清单里的项，不另加项。",
'输出形状：{"results":[{"itemId":"清单条目 id","verdict":"pass","evidence":"粉色相机框完整、颜色为粉色"}]}。',
].join("\n");

/**
* 解析自检员的原始回复为逐项结果：itemId 必须在清单里（未知 id 抛错，不静默吞掉）、
* verdict 只能是 pass/fail、evidence trimmed 后至少 2 个字符（空泛证据不算数）。
*/
export function parseReviewReply(raw: string, checklist: FidelityChecklist): ReviewItemResult[] {
const cleaned = raw.replace(/```(?:json)?/gi, " ").trim();
const start = cleaned.indexOf("{");
const end = cleaned.lastIndexOf("}");
if (start < 0 || end <= start) throw new Error("自检员未返回 JSON");
const parsed = JSON.parse(cleaned.slice(start, end + 1)) as { results?: unknown};
if (!Array.isArray(parsed.results)) throw new Error("自检结果不是数组");
const known = new Set(checklist.items.map((item) => item.id));
const seen = new Set<string>();
return parsed.results.map((entry, position) => {
const record = recordOf(entry);
const itemId = textOf(record.itemId) || textOf(record.id);
if (!itemId ||!known.has(itemId)) throw new Error(`自检第 ${position + 1} 项引用了清单外的条目：${itemId || "（空）"}`);
if (seen.has(itemId)) throw new Error(`自检结果里条目 ${itemId} 重复出现`);
seen.add(itemId);
const verdict = textOf(record.verdict);
if (verdict!== "pass" && verdict!== "fail") throw new Error(`自检第 ${position + 1} 项的 verdict 非法：${verdict || "（空）"}`);
const evidence = textOf(record.evidence);
if (evidence.length < 2) throw new Error(`自检第 ${position + 1} 项缺少证据描述（不许空泛）`);
return { itemId, verdict: verdict as ReviewVerdict, evidence};
});
}

/**
* 把自检结果应用到清单：逐项更新状态（pass→pass、fail→fail，未判的项保持原状），
* reviewRounds +1；全部通过时清单 reviewed，仍有 fail 时 reported（待用户裁决）。
* 返回更新后的清单与本轮报告。
*/
export function applyReviewResults(checklist: FidelityChecklist, results: ReviewItemResult[], nodeId?: string): { checklist: FidelityChecklist; report: ReviewReport} {
const byId = new Map(results.map((result) => [result.itemId, result]));
const items = checklist.items.map((item) => {
const result = byId.get(item.id);
return result? {...item, status: result.verdict === "pass"? ("pass" as FidelityItemStatus): ("fail" as FidelityItemStatus)}: item;
});
const passed = results.filter((result) => result.verdict === "pass").length;
const failed = results.filter((result) => result.verdict === "fail").length;
const next: FidelityChecklist = {
...checklist,
items,
status: failed > 0? "reported": "reviewed",
reviewRounds: checklist.reviewRounds + 1,
...(nodeId? { reviewedNodeId: nodeId}: {}),
updatedAt: Date.now(),
};
const report: ReviewReport = {
checklistId: checklist.id,
...(nodeId? { nodeId}: {}),
round: next.reviewRounds,
results,
passed,
failed,
needsUser: failed > 0,
repairs: [],
reviewedAt: Date.now(),
};
return { checklist: next, report};
}

/**
* fail 项的修复路径裁决（纯函数，调用链测试可统计）：
* 默认全部走编辑路径；只有编辑通道不可用，或编辑会破坏已 pass 项时才允许重生成（须写明原因）；
* 修复路径本身不是模型自由发挥——裁决结果进报告与日志。
*/
export function decideRepairPaths(report: ReviewReport, options: { editAvailable: boolean; wouldBreakPassed?: ReadonlySet<string>}): { repairs: RepairDecision[]; editCount: number; regenerateCount: number} {
const wouldBreakPassed = options.wouldBreakPassed?? new Set<string>();
const repairs: RepairDecision[] = report.results
.filter((result) => result.verdict === "fail")
.map((result) => {
if (!options.editAvailable) return { itemId: result.itemId, path: "regenerate" as RepairPath, reason: "编辑通道不可用，只能重新生成"};
if (wouldBreakPassed.has(result.itemId)) return { itemId: result.itemId, path: "regenerate" as RepairPath, reason: "编辑会破坏已通过项，只能重新生成"};
return { itemId: result.itemId, path: "edit" as RepairPath, reason: "优先走编辑路径（以结果图为参考的再次生成，只改该项）"};
});
return { repairs, editCount: repairs.filter((repair) => repair.path === "edit").length, regenerateCount: repairs.filter((repair) => repair.path === "regenerate").length};
}

/** 自检修复提示（回填给主模型的用户消息）：fail 项 + 首选路径 + 复检口径 + 一轮封顶说明。 */
export function buildRepairNote(checklist: FidelityChecklist, report: ReviewReport, repairs: RepairDecision[]): string {
const lines = report.results
.filter((result) => result.verdict === "fail")
.map((result) => {
const item = checklist.items.find((entry) => entry.id === result.itemId);
const repair = repairs.find((entry) => entry.itemId === result.itemId);
return `- ${item?.element || result.itemId}：${result.evidence}（修复：${repair?.path === "edit"? "走编辑路径": "重新生成"}——${repair?.reason || ""}）`;
});
const head = report.failed > 0
? `（自检第 ${report.round} 轮：${report.passed} 项通过、${report.failed} 项未通过。自检一轮封顶，不再自动重检。)`
: `（自检第 ${report.round} 轮：全部 ${report.passed} 项通过。）`;
const tail = report.failed > 0
? "请按上面逐项修复：编辑时用「改什么+保留什么」两段式提示词、以结果图为参考，只改未通过项，不要动已通过项；修复后只复检这些未通过项，不要全量重检；仍有未通过项时如实向用户汇报，不要自动重生成。"
: "";
return [head,...lines, tail].filter(Boolean).join("\n");
}

/** 自检一致率：Reviewer 判定与预设标注的吻合（抽检用，30 张样本集的验收口径）。 */
export function reviewAgreement(results: ReviewItemResult[], expected: Record<string, ReviewVerdict>): { matched: number; total: number; rate: number} {
let matched = 0;
let total = 0;
for (const result of results) {
const want = expected[result.itemId];
if (!want) continue;
total += 1;
if (result.verdict === want) matched += 1;
}
return { matched, total, rate: total? matched / total: 0};
}

/** 快照 diff：返回两份快照之间内容变化的节点 id（含新增/删除/改动）；增量编辑的非目标 diff 断言用。 */
export function changedNodeIds(before: CanvasSnapshot | null, after: CanvasSnapshot | null): string[] {
const beforeById = new Map((before?.nodes || []).map((node) => [node.id, JSON.stringify(node)]));
const afterById = new Map((after?.nodes || []).map((node) => [node.id, JSON.stringify(node)]));
const changed: string[] = [];
for (const [id, json] of afterById) if (beforeById.get(id)!== json) changed.push(id);
for (const id of beforeById.keys()) if (!afterById.has(id)) changed.push(id);
return changed.sort();
}

/* ================= 存储 ================= */

export const FIDELITY_FILE_VERSION = 1;
const FIDELITY_FILE_NAME = "fidelity.json";

type FidelityFile = { version: number; checklists: Record<string, FidelityChecklist>};

function isChecklistLike(value: unknown): value is FidelityChecklist {
if (!value || typeof value!== "object") return false;
const checklist = value as Partial<FidelityChecklist>;
return typeof checklist.id === "string" && Array.isArray(checklist.items) && typeof checklist.reviewRounds === "number";
}

/**
* 保真清单存储：按清单 id 保存，落盘到配置目录的 fidelity.json。
* 存储纪律与 PlanStore 对齐：临时文件 + rename 原子替换；首次覆盖前先备份.bak；
* 文件损坏或版本未知时拒绝覆盖原文件、降级为纯内存模式并置 degraded 标记对外可见。
*/
export class FidelityStore {
readonly persistent: boolean;
private readonly filePath: string;
private readonly checklists = new Map<string, FidelityChecklist>();
private hadFileAtLoad = false;
private backedUp = false;
private degradedFlag = false;

constructor(dir: string) {
this.filePath = path.join(dir, FIDELITY_FILE_NAME);
this.persistent = this.load();
}

get degraded() {
return this.degradedFlag;
}

save(checklist: FidelityChecklist) {
this.checklists.set(checklist.id, checklist);
this.persist();
}

get(checklistId: string): FidelityChecklist | undefined {
return this.checklists.get(checklistId);
}

/** 某会话当前有效的清单（active 或 reported 的最新一份）；没有时返回 undefined。 */
latestForConversation(conversationId: string): FidelityChecklist | undefined {
let best: FidelityChecklist | undefined;
for (const checklist of this.checklists.values()) {
if (checklist.conversationId!== conversationId) continue;
if (!["active", "reported"].includes(checklist.status)) continue;
if (!best || checklist.updatedAt >= best.updatedAt) best = checklist;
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
const data = JSON.parse(raw) as FidelityFile;
if (!data || typeof data!== "object" || data.version!== FIDELITY_FILE_VERSION ||!data.checklists || typeof data.checklists!== "object") throw new Error("保真清单文件结构或版本不受支持");
for (const [id, checklist] of Object.entries(data.checklists)) {
if (isChecklistLike(checklist)) this.checklists.set(id, checklist);
}
return true;
} catch (error) {
logger.warn("保真清单文件损坏或版本未知，已降级为纯内存模式，原文件不会被覆盖", { file: this.filePath, error});
this.checklists.clear();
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
const data: FidelityFile = { version: FIDELITY_FILE_VERSION, checklists: Object.fromEntries(this.checklists)};
const tmpPath = `${this.filePath}.tmp-${process.pid}`;
fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600});
fs.renameSync(tmpPath, this.filePath);
} catch (error) {
logger.warn("保真清单落盘失败，清单只保留在内存中", { file: this.filePath, error});
}
}
}

let defaultFidelityStore: FidelityStore | null = null;

/** 默认保真清单存储（配置目录）；首次调用时加载已有文件。 */
export function getDefaultFidelityStore() {
defaultFidelityStore??= new FidelityStore(CONFIG_DIR);
return defaultFidelityStore;
}

/* ================= 事件与历史 ================= */

/** 自检事件（既有事件通道）：review.updated 与 plan.updated 同形——review 是完整报告，web 下一批渲染，本批只定版形状、面板收到不报错。 */
export function emitReviewEvents(emit: AgentEmit, report: ReviewReport) {
emit("agent_event", { agent: "native", type: "review.updated", review: report});
}

/**
* 清单落会话历史的标记消息（AG-3 的 fidelity-checklist 摘要豁免）：清单是状态不是聊天——
* 把当前清单全文以 structuredState: "fidelity-checklist" 打标写入历史，摘要压缩时原文保留。
*/
export function fidelityHistoryMessage(checklist: FidelityChecklist): NativeMessage {
const lines = checklist.items.map((item) => `第 ${item.id.slice(0, 8)} 项（${item.status}）：${item.element}`);
const text = `【保真清单 ${checklist.id}｜状态 ${checklist.status}｜已自检 ${checklist.reviewRounds}/${MAX_REVIEW_ROUNDS} 轮】\n${lines.join("\n")}\n清单全文（JSON）：${JSON.stringify(checklist)}`;
return markStructuredState({ role: "assistant", content: text} as NativeMessage, "fidelity-checklist");
}

/* ================= 指代消解（WP4.4） ================= */

/** 多义指代词：出现且候选 ≥2 时必须让用户点选，不猜。按长度降序匹配，避免「左边那个」被「那个」先截走。 */
export const AMBIGUOUS_REFERENCE_WORDS: readonly string[] = ["左边那个", "右边那个", "上面那个", "下面那个", "刚才那个", "那个", "它", "这张", "这幅"];

/** 无明确目标的含糊改动说法：没点名改什么时同样算多义。 */
const VAGUE_EDIT_PATTERNS: readonly RegExp[] = [/改一下/, /调整一下/, /换一下/, /弄一下/, /修一下/, /改改/];

export type ReferenceCandidate = { id: string; title: string};
export type AmbiguousReference =
| { ambiguous: false; matched?: string; resolved?: ReferenceCandidate}
| { ambiguous: true; matched: string; candidates: ReferenceCandidate[]};

/**
* 检测用户这句话里的多义指代（纯函数）：候选 = 画布选区 ∪ 焦点节点。
* 候选 ≥2 → 多义（须点选）；恰好 1 个 → 就地解析为该节点；无候选 → 多义但无可选项（调用方只注记、不弹空卡）。
*/
export function detectAmbiguousReference(prompt: string, snapshot: CanvasSnapshot | null): AmbiguousReference {
const text = prompt.replace(/\s+/g, " ").trim();
if (!text) return { ambiguous: false};
const matchedWord = AMBIGUOUS_REFERENCE_WORDS.find((word) => text.includes(word));
const matchedVague =!matchedWord && VAGUE_EDIT_PATTERNS.some((pattern) => pattern.test(text));
const matched = matchedWord || (matchedVague? "含糊改动说法": undefined);
if (!matched) return { ambiguous: false};
const byId = new Map((snapshot?.nodes || []).map((node) => [node.id, node]));
const candidates: ReferenceCandidate[] = [];
const push = (id: string) => {
const node = byId.get(id);
if (node &&!candidates.some((candidate) => candidate.id === id)) candidates.push({ id, title: node.title || "未命名节点"});
};
for (const id of snapshot?.selectedNodeIds || []) push(id);
for (const id of snapshot?.focusNodeIds || []) push(id);
if (candidates.length >= 2) return { ambiguous: true, matched, candidates};
if (candidates.length === 1) return { ambiguous: false, matched, resolved: candidates[0]};
return { ambiguous: true, matched, candidates: []};
}

/** 从 ask_user 的 answered 结果里取用户点选的指代目标节点 id；形状不对/没选/选了候选外的 id 时返回 null。 */
export function referenceFromAskOutcome(outcome: unknown, candidateIds: string[]): string | null {
if (!outcome || typeof outcome!== "object") return null;
const record = outcome as { status?: unknown; selected?: unknown};
if (record.status!== "answered" ||!Array.isArray(record.selected)) return null;
const first = String(record.selected[0] || "");
return candidateIds.includes(first)? first: null;
}

/* ================= 自检编排 ================= */

/** 自检编排的模型调用函数（与意图分类/计划生成共用 auxModelCall 口径，测试可回放固定回复）。 */
export type FidelityChatFn = (messages: NativeMessage[]) => Promise<string>;

export type FidelityReviewOutcome =
| { skipped: true; reason: string}
| { skipped: false; report: ReviewReport; checklist: FidelityChecklist; repairs: RepairDecision[]};

/**
* 跑一轮自检（编排层，Reviewer 本体）：
* 轮数已用完 → 跳过并记日志（不静默重检）；无结果图 → 跳过；自检调用/解析失败 → 跳过并记日志（自检失败不阻塞回合，失败显形在日志里）。
* 成功时：应用结果、裁决修复路径、落库、发 review.updated 事件。
*/
export async function runFidelityReview(args: {
checklist: FidelityChecklist;
imageUrls: string[];
chat: FidelityChatFn;
emit: AgentEmit;
store?: FidelityStore;
editAvailable: boolean;
wouldBreakPassed?: ReadonlySet<string>;
nodeId?: string;
}): Promise<FidelityReviewOutcome> {
const { checklist, emit} = args;
if (checklist.reviewRounds >= MAX_REVIEW_ROUNDS) {
emit("agent_log", { text: `自检已用完 ${MAX_REVIEW_ROUNDS} 轮，不再重复自检（清单 ${checklist.id}）`});
return { skipped: true, reason: "自检轮数已用完（一轮封顶）"};
}
if (!args.imageUrls.length) return { skipped: true, reason: "没有结果图可供自检"};
let raw: string;
try {
raw = await args.chat([
{ role: "system", content: REVIEW_SYSTEM_PROMPT},
{
role: "user",
content: [
{ type: "text", text: `保真清单如下，请逐项核对下面这张生成结果图：\n${buildFidelityPromptSection(checklist)}`},
...args.imageUrls.map((url): { type: "image_url"; image_url: { url: string}} => ({ type: "image_url", image_url: { url}})),
],
},
]);
} catch (error) {
emit("agent_log", { text: `自检调用失败（${error instanceof Error? error.message: String(error)}），本轮不带自检结果继续`});
return { skipped: true, reason: "自检调用失败"};
}
let results: ReviewItemResult[];
try {
results = parseReviewReply(raw, checklist);
} catch (error) {
emit("agent_log", { text: `自检结果不可解析（${error instanceof Error? error.message: String(error)}），本轮不带自检结果继续`});
return { skipped: true, reason: "自检结果不可解析"};
}
const applied = applyReviewResults(checklist, results, args.nodeId);
const decided = decideRepairPaths(applied.report, { editAvailable: args.editAvailable, wouldBreakPassed: args.wouldBreakPassed});
const report: ReviewReport = {...applied.report, repairs: decided.repairs};
args.store?.save(applied.checklist);
emitReviewEvents(emit, report);
emit("agent_log", { text: `自检第 ${report.round} 轮完成：${report.passed} 项通过、${report.failed} 项未通过${report.failed? `（修复路径：编辑 ${decided.editCount} 项、重新生成 ${decided.regenerateCount} 项）`: ""}`});
return { skipped: false, report, checklist: applied.checklist, repairs: decided.repairs};
}
