import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { zodToJsonSchema } from "zod-to-json-schema";

import { buildCanvasToolRequest } from "../canvas/operations.js";
import { isCanvasGuardError } from "../canvas/ops-guard.js";
import { toolDescriptions, toolInputSchemas, toolNames, type ToolName } from "../canvas/schemas.js";
import { buildCanvasStateSummary, computeCanvasVersion } from "../canvas/state-summary.js";
import { toolCatalog, toolsForIntent, type AgentIntent } from "../canvas/tool-catalog.js";
import { findFinalizedTargets } from "../canvas/tools.js";
import type { CanvasSnapshot } from "../canvas/types.js";
import { AGENT_PROMPT } from "../config.js";
import { logger } from "../utils/logger.js";
import { errorMessage } from "../utils/value.js";
import { cancelConversationAsks } from "./asks.js";
import { partitionCompactionExempt } from "./compaction-exemptions.js";
import { appendCostEntry, GENERATION_TOOL_NAMES } from "./cost-ledger.js";
import { agentErrorPayload, type AgentErrorCode, type TurnResult, type TurnUsage } from "./host.js";
import { getDefaultNativeHistoryStore, sanitizeHistoryTail, stripHistoryImages, toModelContextMessages, type NativeContentPart, type NativeHistoryStore, type NativeMessage, type NativeToolCall } from "./native-history.js";
import { buildProjectMemoryInjection, getDefaultProjectMemoryStore, type ProjectMemoryStore } from "./project-memory.js";
import { classifyIntentByRules, classifyTurnIntent, INTENT_CONFIRM_OPTIONS, intentFromAskOutcome } from "./intent.js";
import { advancePlanStep, beginPlanExecution, buildPlanContextText, confirmPlan, createPlan, emitPlanEvents, getDefaultPlanStore, parsePlanDraftReply, planEstimatedPaidCalls, planHistoryMessage, PLAN_GENERATION_SYSTEM_PROMPT, switchPlanToLatest, type AgentPlan, type PlanStore } from "./plans.js";
import { buildFidelityContextText, buildRepairNote, createFidelityChecklist, detectAmbiguousReference, FIDELITY_ANALYSIS_SYSTEM_PROMPT, fidelityHistoryMessage, getDefaultFidelityStore, parseFidelityAnalysisReply, referenceFromAskOutcome, runFidelityReview, type FidelityChecklist, type FidelityStore } from "./fidelity.js";
import { CANVAS_VIEW_ATTACHMENT_KIND, type AgentEmit } from "./types.js";

/** 原生模式使用的 OpenAI 兼容模型配置；apiKey 只进请求头，不写日志、不落盘。 */
export type NativeModelConfig = { baseUrl: string; apiKey: string; model: string };

/** 原生模式的外部依赖：画布工具执行入口、模型配置与站点工作区路径。 */
export type NativeDeps = {
    callTool: (name: unknown, input: unknown) => Promise<unknown>;
    modelConfig: NativeModelConfig;
    workspacePath?: string;
    /** 会话历史存储；默认用配置目录的落盘存储，测试可注入临时目录的实例。 */
    historyStore?: NativeHistoryStore;
    /** 项目记忆存储；默认用配置目录的落盘存储，测试可注入临时目录的实例。仅在本轮带 projectId 时才会读。 */
    projectMemoryStore?: ProjectMemoryStore;
    /** 成本账本所在目录；默认配置目录，测试可注入临时目录。 */
    costLedgerDir?: string;
    /** 模型服务空闲超时（毫秒）；默认 UPSTREAM_IDLE_TIMEOUT_MS，测试可注入更小值。 */
    idleTimeoutMs?: number;
    /** 上游可重试失败的退避间隔（毫秒）；默认 [1000, 3000]（最多再试 2 次），测试可注入更小值。 */
    retryDelaysMs?: number[];
    /** 跳过生成类工具的付费确认关卡；默认不跳过（关卡开启），仅测试等无面板场景显式设置。只影响生成审批，不影响已定稿节点的强确认门。 */
    skipGenerationApproval?: boolean;
    /** 回合上下文登记（HTTP 层把 session.setTurnContext 接进来）：回合入口登记 txnId 与会话、结束清除，操作审计靠它打归属。 */
    setTurnContext?: (context: { txnId: string; conversationId?: string } | null) => void;
    /** 回合基线版本登记（AG-2，HTTP 层接 session.setTurnBaseVersion）：L0 摘要注入处登记模型做计划时看到的版本，供 ops 执行时比对；回合结束清除。 */
    setTurnBaseVersion?: (version: string | null) => void;
    /** 读取当前画布快照（HTTP 层接 session.currentCanvasSnapshot）；已定稿强确认门按快照判定目标节点，未接或无画布时门禁跳过。 */
    getCanvasSnapshot?: () => CanvasSnapshot | null;
    /** 计划存储（AG-1）；默认用配置目录的落盘存储，测试可注入临时目录的实例。 */
    planStore?: PlanStore;
    /** 保真清单存储（AG-4）；默认用配置目录的落盘存储，测试可注入临时目录的实例。 */
    fidelityStore?: FidelityStore;
    /** 意图分类置信度阈值（AG-1）：模型分类置信度低于此值时不采信、转 ask_user 确认；默认 0.6（INTENT_CONFIDENCE_THRESHOLD）。 */
    intentThreshold?: number;
    /**
     * 意图分类的模型通道开关（AG-1）：开启时每轮入口走「规则 → 模型分类 → 低置信度 ask_user 确认 → 计划」全链；
     * 未开启时只走确定性规则通道做工具子集裁剪，不发起分类/规划模型调用、不弹确认卡（无面板与测试场景的既有请求形态不变）。
     * 生产由 providers 的原生 provider 默认开启（真实用户会话才有模型通道与提问通道可用）。
     */
    intentClassification?: boolean;
    /** 单轮预算上限覆盖；默认 TURN_BUDGET_CAPS，测试可注入更小值。 */
    budgetCaps?: TurnBudgetCaps;
};

/** 用户随本轮消息附带的文件；原生模式只把图片转成多模态内容发给模型。 */
export type NativeAttachment = { name?: string; type?: string; dataUrl?: string };

/** 单轮任务的可选参数：跨轮会话、启用技能与附件。 */
export type NativeTurnOptions = {
    conversationId?: string;
    /**
     * 用户原话（面板未包装的原文）：prompt 是面板组装后的完整提示词（模式前缀、附件/引用说明、截图说明后缀），
     * 意图分类与指代消解必须作用于原话而非包装文本——包装会把短指令撑长、击穿规则通道的长度门（AG-1 验收实锤）。
     * 缺省（子回合/直调）时用 prompt 本身。
     */
    rawUserText?: string;
    /** 当前画布项目 id（面板传入）；有值且该项目有有效项目记忆时，开局把项目记忆编译注入上下文。 */
    projectId?: string;
    skillName?: string;
    attachments?: NativeAttachment[];
    /** 当前模型的上下文长度（token，面板从 models.dev 注册表解析后传入）；缺省时用 DEFAULT_CONTEXT_LIMIT 估算压缩触发点。 */
    contextLimit?: number;
    /**
     * 本轮已在 Agent 侧登记的附件引用（由 HTTP 层从附件注册表生成，与面板附件按顺序对应）。
     * nodeId 有值表示这张图已是画布节点（引用图）；无值表示用户新上传的图，回合开始时由系统预先落成画布节点。
     */
    attachmentRefs?: Array<{ id: string; name: string; nodeId?: string; kind?: string }>;
    /**
     * 内部字段：本轮是 run_subagents 分发的子回合时携带父回合归属。子回合不带 conversationId（天然不落历史）、
     * 不登记回合上下文（session 的审计归属保持父回合）、成本按父会话与父 txnId 只记 call 行并入父回合账本。
     * 仅由 executeRunSubagents 设置，HTTP 层不要传。
     */
    subagent?: { parentConversationId?: string; parentTxnId: string };
    /** 内部字段：父回合的停止信号；父回合被中断时经它级联停止子回合。仅由 executeRunSubagents 设置。 */
    parentSignal?: AbortSignal;
};

/** 单轮预算上限：模型请求（含重试与压缩调用）/ 工具步数 / 生成次数；防止单轮无限循环烧额度（数值已在变更说明中告知用户）。 */
export type TurnBudgetCaps = { requests: number; toolSteps: number; generations: number };
export const TURN_BUDGET_CAPS: TurnBudgetCaps = { requests: 40, toolSteps: 60, generations: 10 };

/** 单轮模型请求预算耗尽时抛出，由回合统一错误通道展示给用户。 */
class TurnBudgetError extends Error {}

/** 历史消息超过这个条数就尝试压缩（低于 20 条硬裁剪线，压缩先于裁剪发生）。 */
const COMPACTION_MESSAGE_TRIGGER = 14;
/** 压缩后保留最近几轮原文（按 user 消息切分，工具往返不拆）。 */
const COMPACTION_KEEP_TURNS = 3;
/** 估算 token 超过上下文长度的这个比例就尝试压缩。 */
const COMPACTION_TRIGGER_RATIO = 0.8;
/** 面板未提供上下文长度时的保守默认（64k，数值已在变更说明中告知用户）。 */
const DEFAULT_CONTEXT_LIMIT = 64_000;

/** 单轮任务内模型与工具的最大往返轮数，防止模型无限调用工具。 */
const MAX_ROUNDS = 24;

/** 模型服务空闲超时：连续无任何数据返回超过 90 秒判定请求卡死，中断并报错；流式输出只要持续有数据就不受影响，用户手动停止优先。 */
const UPSTREAM_IDLE_TIMEOUT_MS = 90_000;

const NATIVE_MODE_NOTE = "你现在运行在画布的原生模式下：没有外部编程工具，所有画布操作都通过本轮提供的工具完成，工具结果会直接返回给你。完成任务后，用简洁中文向用户汇报做了什么；涉及费用的生成动作，仍按上文纪律先经用户确认再执行。";

/** 正在运行的原生任务的中断控制器，按 conversationId（无会话时用随机键）索引。 */
const activeNativeTurns = new Map<string, AbortController>();

/**
 * 中断正在运行的原生任务：给出 conversationId 时只停该会话，否则停全部。
 * 返回是否确有任务被中断。
 */
export function interruptNativeTurn(conversationId?: string) {
    if (conversationId) {
        const controller = activeNativeTurns.get(conversationId);
        if (!controller) return false;
        controller.abort();
        // ask_user 的等待不在本回合的 AbortSignal 上：不先把提问按取消收尾，工具步会一直等到应答/超时才解开。
        cancelConversationAsks(conversationId);
        return true;
    }
    if (!activeNativeTurns.size) return false;
    for (const [key, controller] of activeNativeTurns) {
        controller.abort();
        cancelConversationAsks(key);
    }
    return true;
}

/** 某会话当前是否有原生任务正在运行（消息级操作回退/分叉前用它拦截并发修改）。 */
export function isNativeTurnActive(conversationId: string) {
    return activeNativeTurns.has(conversationId);
}

/** 沿用 Codex 客户端的定位逻辑，判断随包的 Codex CLI 执行文件是否存在。 */
export function isCodexAvailable() {
    try {
        const require = createRequire(import.meta.url);
        const bin = path.join(path.dirname(require.resolve("@openai/codex/package.json")), "bin", "codex.js");
        return fs.existsSync(bin);
    } catch {
        return false;
    }
}

let cachedTools: unknown[] | null = null;

/**
 * 将现有画布工具定义转换为 OpenAI tools 格式（全量构建一次后缓存）。
 * 名单口径：传 allowedNames 时只下发其中的工具（子回合裁剪用）；否则走 toolsForIntent 按意图组装——
 * 回合入口（AG-1）把分类出的意图传进来按意图裁剪（operate/ask 不含付费工具）；意图为空（分类不可用）时返回全量，行为与未分类时一致。
 */
function nativeTools(allowedNames?: ReadonlySet<string>, intent?: AgentIntent | null) {
    cachedTools ??= toolNames.map((name) => {
        const parameters = zodToJsonSchema(toolInputSchemas[name], { target: "openApi3", $refStrategy: "none" }) as Record<string, unknown>;
        delete parameters.$schema;
        return { type: "function", function: { name, description: toolDescriptions[name], parameters } };
    });
    const names = allowedNames ?? new Set(toolsForIntent(intent));
    if (!allowedNames && !intent) return cachedTools;
    return cachedTools.filter((tool) => names.has((tool as { function: { name: string } }).function.name));
}

/** 子任务回复截断长度（与 ComfyReel 的 SUBAGENT_REPLY_MAX 对齐）：汇总回父回合时每条回复最多带回这么多字符，避免子结果撑爆父上下文。 */
const SUBAGENT_REPLY_MAX = 800;

/**
 * 子回合禁用工具集：run_subagents（防嵌套分发）、ask_user（防提问风暴），以及 generation 域全部工具
 * （含只读的配置/状态查询——生成这条线整体不进子回合，生成决策回父回合走正常审批链）。
 * 既从子回合下发的工具清单里剔除，也在执行层硬拒（模型臆造调用同样过不去）。
 */
const SUBAGENT_DENIED_TOOLS: ReadonlySet<string> = new Set(["run_subagents", "ask_user", ...toolNames.filter((name) => toolCatalog[name].domain === "generation")]);

/** 子回合实际可用的工具集：全集减去禁用集。 */
const SUBAGENT_ALLOWED_TOOLS: ReadonlySet<string> = new Set(toolNames.filter((name) => !SUBAGENT_DENIED_TOOLS.has(name)));

/** 技能 references 注入上限：单文件与总量都设上限，避免参考文件把上下文撑爆（数值已在变更说明中告知用户）。 */
const SKILL_REFERENCE_FILE_MAX_BYTES = 32_000;
const SKILL_REFERENCES_TOTAL_MAX_BYTES = 64_000;

/** 读取工作区技能的 SKILL.md 正文与 references/ 参考文件；找不到 SKILL.md 时记一条日志并返回 null，不中断任务。 */
async function loadSkillPack(workspacePath: string | undefined, skillName: string, emit: AgentEmit) {
    if (!workspacePath || /[/\\]/.test(skillName) || skillName === "." || skillName === "..") {
        emit("agent_log", { text: `技能「${skillName}」名称无效或工作区未知，本轮不注入技能正文` });
        return null;
    }
    const skillDir = path.join(workspacePath, ".agents", "skills", skillName);
    let body: string;
    try {
        body = await fs.promises.readFile(path.join(skillDir, "SKILL.md"), "utf8");
    } catch {
        emit("agent_log", { text: `未找到技能「${skillName}」的 SKILL.md，本轮不注入技能正文` });
        return null;
    }
    const references: { name: string; content: string }[] = [];
    try {
        const entries = (await fs.promises.readdir(path.join(skillDir, "references"), { withFileTypes: true }))
            .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
            .map((entry) => entry.name)
            .sort();
        let totalBytes = 0;
        for (const name of entries) {
            if (totalBytes >= SKILL_REFERENCES_TOTAL_MAX_BYTES) {
                emit("agent_log", { text: `技能「${skillName}」的参考文件总量已达注入上限，其余文件本轮不注入` });
                break;
            }
            const raw = await fs.promises.readFile(path.join(skillDir, "references", name), "utf8");
            const truncated = Buffer.byteLength(raw, "utf8") > SKILL_REFERENCE_FILE_MAX_BYTES ? `${raw.slice(0, SKILL_REFERENCE_FILE_MAX_BYTES)}\n（该参考文件过长，已截断）` : raw;
            totalBytes += Buffer.byteLength(truncated, "utf8");
            references.push({ name, content: truncated });
        }
    } catch {
        /* 没有 references 目录的技能很常见，静默跳过即可。 */
    }
    return { body, references };
}

/** 团队包成员：id 是 members/ 下的文件名（不带 .md），preset 按 id 或显示名（name）命中；skillName 缺省时子回合沿用父回合技能。 */
export type TeamMember = { id: string; name: string; skillName?: string; prompt: string };

/** 团队包：TEAM.md 的 frontmatter 给显示名与说明，members/*.md 逐个是成员定义。 */
export type TeamPack = { id: string; name: string; description?: string; members: TeamMember[] };

/** 团队包文件注入上限：与技能 references 同口径同值（单文件 32,000 字节、总量 64,000 字节），避免成员提示词把子回合上下文撑爆。 */
const TEAM_FILE_MAX_BYTES = SKILL_REFERENCE_FILE_MAX_BYTES;
const TEAM_TOTAL_MAX_BYTES = SKILL_REFERENCES_TOTAL_MAX_BYTES;

/** 解析文件开头的 frontmatter 小节（--- 包裹的 key: value 行）；没有 frontmatter 时元信息为空、正文为全文。 */
function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
    if (!raw.startsWith("---")) return { meta: {}, body: raw };
    const end = raw.indexOf("\n---", 3);
    if (end < 0) return { meta: {}, body: raw };
    const meta: Record<string, string> = {};
    for (const line of raw.slice(3, end).split("\n")) {
        const match = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line.trim());
        if (match) meta[match[1]] = match[2].trim();
    }
    return { meta, body: raw.slice(end + 4).replace(/^\r?\n/, "") };
}

/** 解析一个团队成员文件：frontmatter 给显示名（name）与可选技能（skill），正文是角色提示词；正文为空视为无效成员、返回 null。 */
export function parseTeamMember(id: string, raw: string): TeamMember | null {
    const { meta, body } = parseFrontmatter(raw);
    const prompt = body.trim();
    if (!prompt) return null;
    return { id, name: meta.name || id, ...(meta.skill ? { skillName: meta.skill } : {}), prompt };
}

/**
 * 读取工作区团队包：<工作区>/.agents/teams/<team>/TEAM.md + members/*.md（按文件名字典序）。
 * 找不到包（无 TEAM.md、无 members 目录）或没有任何可用成员时返回 null，由调用方以工具级错误回给模型，不静默回退普通子任务。
 */
export async function loadTeamPack(workspacePath: string | undefined, teamName: string, emit: AgentEmit): Promise<TeamPack | null> {
    if (!workspacePath || /[/\\]/.test(teamName) || teamName === "." || teamName === "..") return null;
    const teamDir = path.join(workspacePath, ".agents", "teams", teamName);
    let teamRaw: string;
    try {
        teamRaw = await fs.promises.readFile(path.join(teamDir, "TEAM.md"), "utf8");
    } catch {
        return null;
    }
    const { meta } = parseFrontmatter(teamRaw);
    let fileNames: string[];
    try {
        fileNames = (await fs.promises.readdir(path.join(teamDir, "members"), { withFileTypes: true }))
            .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
            .map((entry) => entry.name)
            .sort();
    } catch {
        return null;
    }
    const members: TeamMember[] = [];
    let totalBytes = Buffer.byteLength(teamRaw, "utf8");
    for (const fileName of fileNames) {
        if (totalBytes >= TEAM_TOTAL_MAX_BYTES) {
            emit("agent_log", { text: `团队包「${teamName}」文件总量已达注入上限，其余成员本轮不加载` });
            break;
        }
        const raw = await fs.promises.readFile(path.join(teamDir, "members", fileName), "utf8");
        const truncated = Buffer.byteLength(raw, "utf8") > TEAM_FILE_MAX_BYTES ? `${raw.slice(0, TEAM_FILE_MAX_BYTES)}\n（该成员文件过长，已截断）` : raw;
        totalBytes += Buffer.byteLength(truncated, "utf8");
        const member = parseTeamMember(fileName.replace(/\.md$/i, ""), truncated);
        if (member) members.push(member);
    }
    if (!members.length) return null;
    return { id: teamName, name: meta.name || teamName, ...(meta.description ? { description: meta.description } : {}), members };
}

/** 稳定序列化：对象键递归排序后 JSON 化，同一份参数不论键序都得到同一字符串（失败熔断指纹用）。 */
function stableStringify(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
    if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
}

/** 工具调用指纹：工具名 + 稳定序列化参数；同指纹失败计数是回合内熔断的依据。 */
function toolCallFingerprint(name: string, input: unknown) {
    return `${name}\n${stableStringify(input)}`;
}

/** 从工具错误里提取「找不到本轮图片附件」的 id 列表（新版报错会一次列出多个未命中 id）；不是这类错误时返回空数组。 */
function matchMissingAttachmentIds(error: string) {
    const match = error.match(/找不到本轮图片附件：([^\s。]+)/);
    if (!match) return [];
    return match[1].split(/[、,，]/).map((id) => id.trim()).filter(Boolean);
}

/** 已确认不存在的附件 id 提示：落图调用请求的 id 全部已确认不存在时，重复执行不可能成功，直接把这段话回给模型。 */
const DEAD_ATTACHMENT_NOTE = "（系统提示：该附件 id 在本轮不存在，重复调用不会成功；请改用上文列出的可用附件 id 或已落画布的节点。）";

/**
 * 附件缺失短路判断：canvas_create_attachment_nodes 请求的 id 全部已确认不存在时返回提示文案（不真正执行、不算失败），否则返回空串。
 */
function attachmentShortCircuitNote(call: NativeToolCall, deadAttachmentIds: Set<string>) {
    if (call.function.name !== "canvas_create_attachment_nodes" || !deadAttachmentIds.size) return "";
    let input: unknown = {};
    try {
        input = JSON.parse(call.function.arguments || "{}");
    } catch {
        input = {};
    }
    const rawIds = input && typeof input === "object" && Array.isArray((input as { attachmentIds?: unknown }).attachmentIds) ? (input as { attachmentIds: unknown[] }).attachmentIds : [];
    const ids = rawIds.map((id) => String(id)).filter(Boolean);
    return ids.length && ids.every((id) => deadAttachmentIds.has(id)) ? DEAD_ATTACHMENT_NOTE : "";
}

/** 把本轮附件转成用户消息内容：图片转 image_url 部分，非图片忽略并记日志。 */
function buildUserContent(prompt: string, attachments: NativeAttachment[] | undefined, emit: AgentEmit): string | NativeContentPart[] {
    const images: NativeContentPart[] = [];
    for (const attachment of attachments || []) {
        const type = String(attachment?.type || "");
        const dataUrl = String(attachment?.dataUrl || "");
        if (type.startsWith("image/") && dataUrl.startsWith("data:") && dataUrl.includes(";base64,")) {
            images.push({ type: "image_url", image_url: { url: dataUrl } });
        } else {
            emit("agent_log", { text: `已忽略附件「${String(attachment?.name || "未命名")}」：原生模式只接收图片附件` });
        }
    }
    return images.length ? [{ type: "text", text: prompt }, ...images] : prompt;
}

/** 使用用户自己的 OpenAI 兼容模型执行一轮带画布工具的 Agent 任务；返回值是宿主层归一的 TurnResult（事件通道保持不变）。 */
/** 本轮的意图与计划绑定结果（AG-1）：intent 供工具子集组装；plan/context/note/marker 供上下文组装与回合收尾推进。 */
type TurnPlanBinding = { intent: AgentIntent | null; plan?: AgentPlan; version: number; context?: string; note?: string; marker?: NativeMessage };

/**
 * 回合入口的意图分类与计划绑定（AG-1 WP1.1/WP1.2/WP1.3 的入口接线）：
 * 先分类（规则快速通道 → 模型通道 → 失败/低置信度走 ask_user 点选，仍拿不到就 intent=null 回退全量）；
 * 已有执行中/已确认计划的会话本轮续跑该计划（不另起新计划）；create 意图且无进行中计划时，
 * 主模型在计划模式产出 Plan 并落库、发计划事件、请用户在确认卡上点选——点选执行才开始按步执行，
 * 其余结局（先不执行/取消/超时/提问通道异常）计划只留草稿、本轮注入说明不执行。
 * 分类结果落服务端日志可审计（logger 的「意图分类」条目）；任何一步失败都不阻塞回合，按无计划继续。
 */
async function resolveTurnIntentAndPlan(args: {
    prompt: string;
    snapshot: CanvasSnapshot | null;
    canvasSummary: string | null;
    conversationId: string;
    projectId?: string;
    chat: (messages: NativeMessage[]) => Promise<string>;
    askUser: (spec: Record<string, unknown>) => Promise<unknown>;
    planStore: PlanStore;
    threshold?: number;
    /** 模型通道是否启用（deps.intentClassification）：未启用时只跑规则通道定工具子集，不分类兜底、不确认、不出计划。 */
    modelChannel: boolean;
    emit: AgentEmit;
}): Promise<TurnPlanBinding> {
    const { planStore, emit } = args;
    const classification = args.modelChannel
        ? await classifyTurnIntent({ prompt: args.prompt, snapshot: args.snapshot, canvasSummary: args.canvasSummary, chat: args.chat, threshold: args.threshold })
        : (classifyIntentByRules(args.prompt, args.snapshot) ?? { intent: null, targets: [], confidence: 0, source: "fallback" as const, needsConfirmation: false, reason: "分类模型通道未启用，仅规则通道" });
    logger.info("意图分类", { conversationId: args.conversationId || null, intent: classification.intent, confidence: classification.confidence, source: classification.source, targets: classification.targets, reason: classification.reason });
    // 面板日志只报有结论的分类；未定/回退是常态路径，不占日志位（审计在上面的 logger 条目里可查）。
    if (classification.intent) emit("agent_log", { text: `意图识别：${classification.intent}（置信度 ${classification.confidence}，来源 ${classification.source}）` });
    let intent = classification.intent;
    if (classification.needsConfirmation) {
        let picked: AgentIntent | null = null;
        try {
            picked = intentFromAskOutcome(await args.askUser({ prompt: "这句话我拿不准你想让我做哪类事，选一下我就照着办：", options: INTENT_CONFIRM_OPTIONS, maxSelections: 1 }));
        } catch {
            picked = null;
        }
        if (picked) {
            intent = picked;
            emit("agent_log", { text: `用户已确认意图：${picked}` });
        }
    }
    if (!args.modelChannel) return { intent, version: 0 };
    if (!args.conversationId || intent === "ask") return { intent, version: 0 };
    const active = planStore.latestForConversation(args.conversationId);
    if (active && (active.status === "executing" || active.status === "confirmed")) {
        const plan = active.status === "confirmed" ? (beginPlanExecution(planStore, active.id) ?? active) : active;
        return { intent, plan, version: plan.version, context: buildPlanContextText(plan) };
    }
    if (intent !== "create") return { intent, version: 0 };
    let plan = active?.status === "draft" ? active : undefined;
    let marker: NativeMessage | undefined;
    if (!plan) {
        try {
            const raw = await args.chat([
                { role: "system", content: PLAN_GENERATION_SYSTEM_PROMPT },
                { role: "user", content: `${args.canvasSummary ? `当前画布结构摘要：\n${args.canvasSummary}\n\n` : ""}用户需求：${args.prompt}` },
            ]);
            const draft = parsePlanDraftReply(raw);
            plan = createPlan({ intent: "create", title: draft.title, steps: draft.steps, canvasVersion: computeCanvasVersion(args.snapshot), conversationId: args.conversationId, ...(args.projectId ? { projectId: args.projectId } : {}) });
            planStore.save(plan);
            marker = planHistoryMessage(plan);
            emitPlanEvents(emit, plan);
            emit("agent_log", { text: `已生成计划「${plan.title}」（${plan.steps.length} 步，预计付费生成 ${planEstimatedPaidCalls(plan)} 次），等待用户确认` });
        } catch (error) {
            emit("agent_log", { text: `计划生成未成功（${errorMessage(error)}），本轮不带计划继续` });
            return { intent, version: 0 };
        }
    }
    let confirmed = false;
    try {
        const outcome = (await args.askUser({
            prompt: `我先列了个计划：${plan.title}（共 ${plan.steps.length} 步${planEstimatedPaidCalls(plan) ? `，预计付费生成 ${planEstimatedPaidCalls(plan)} 次` : ""}）。按这个计划执行吗？`,
            options: [
                { id: "execute", label: "按计划执行" },
                { id: "hold", label: "先不执行" },
            ],
            maxSelections: 1,
        })) as { status?: unknown; selected?: unknown } | null;
        confirmed = outcome?.status === "answered" && Array.isArray(outcome.selected) && outcome.selected.map(String).includes("execute");
    } catch {
        confirmed = false;
    }
    if (!confirmed) {
        return { intent, plan, version: plan.version, marker, note: `系统已生成计划「${plan.title}」（${plan.steps.length} 步），但用户尚未确认执行。本轮不要执行计划中的步骤；简单回应用户，可以介绍计划内容并请用户确认或调整。` };
    }
    confirmPlan(planStore, plan.id);
    const executing = beginPlanExecution(planStore, plan.id) ?? plan;
    emitPlanEvents(emit, executing);
    return { intent, plan: executing, version: executing.version, context: buildPlanContextText(executing), marker };
}

export async function runNativeTurn(prompt: string, emit: AgentEmit, deps: NativeDeps, options: NativeTurnOptions = {}): Promise<TurnResult> {
    if (!prompt.trim()) return { error: "", aborted: false };
    const conversationId = String(options.conversationId || "").trim();
    // 意图分类/指代消解作用的用户原话：面板带了 rawUserText 时用它（prompt 是包装后的完整提示词，见 NativeTurnOptions）。
    const userUtterance = String(options.rawUserText || "").trim() ? String(options.rawUserText) : prompt;
    const controller = new AbortController();
    const registryKey = conversationId || crypto.randomUUID();
    activeNativeTurns.set(registryKey, controller);
    /** 子回合（run_subagents 分发）：不落历史靠「不带 conversationId」天然成立；这里再处理归属与级联停止。 */
    const isSubagent = Boolean(options.subagent);
    // 停止级联：父回合的信号一断，子回合的控制器随之断（父回合 interrupt → 父 controller.abort → 本监听触发）。
    if (options.parentSignal) {
        if (options.parentSignal.aborted) controller.abort();
        else options.parentSignal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    /**
     * 本轮事务 id：回合入口铸造，登记到 session 的回合上下文里，本轮全部画布操作审计与费用记录共用它作关联键。
     * 子回合沿用父回合的 txnId 且不登记回合上下文——session 的审计归属保持父回合，子回合的画布操作自动记在父回合名下。
     */
    const txnId = options.subagent?.parentTxnId ?? `txn-${crypto.randomUUID()}`;
    if (!isSubagent) deps.setTurnContext?.({ txnId, ...(conversationId ? { conversationId } : {}) });
    /** 成本账本的会话归属：子回合记到父会话名下，用量并入父回合统计。 */
    const ledgerConversationId = options.subagent ? (options.subagent.parentConversationId ?? null) : (conversationId || null);
    const historyStore = deps.historyStore ?? getDefaultNativeHistoryStore();
    const entry = conversationId ? historyStore.getEntry(conversationId) : undefined;
    let history = sanitizeHistoryTail(entry?.messages ?? []);
    let summaryText = entry?.summary?.text;
    let summaryCovers = entry?.summary?.coversMessages ?? 0;
    /** 本轮成本累计：每收到一次模型回复记一行 call，整轮结束再记一行 turn 汇总。cached/reasoning 只有上游报告过才非 null。 */
    const cost: { modelCalls: number; promptTokens: number; completionTokens: number; cachedTokens: number | null; reasoningTokens: number | null; hasUsage: boolean; toolCalls: number; generationCalls: number } = { modelCalls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: null, reasoningTokens: null, hasUsage: false, toolCalls: 0, generationCalls: 0 };
    /** 把成本累计归一成宿主层 TurnResult：resumeToken 就是会话 id，usage 只在上游报告过用量时出现；code 只在失败原因明确时由调用方传入。 */
    const buildResult = (error: string, aborted = false, code?: AgentErrorCode): TurnResult => ({
        ...(conversationId ? { resumeToken: conversationId } : {}),
        error,
        aborted,
        ...(code ? { code } : {}),
        ...(cost.hasUsage
            ? {
                  usage: {
                      input_tokens: cost.promptTokens,
                      output_tokens: cost.completionTokens,
                      ...(cost.cachedTokens !== null ? { cache_read_input_tokens: cost.cachedTokens } : {}),
                      ...(cost.reasoningTokens !== null ? { reasoning_output_tokens: cost.reasoningTokens } : {}),
                  } satisfies TurnUsage,
              }
            : {}),
    });
    /** 本轮预算计数（内存即可：进程崩溃时预算随回合消失，防重复扣费靠付费确认与逐步落盘，不靠预算文件）。 */
    const caps = deps.budgetCaps ?? TURN_BUDGET_CAPS;
    const budget = { requests: 0, toolSteps: 0, generations: 0 };
    const countRequestAttempt = () => {
        budget.requests += 1;
        if (budget.requests > caps.requests) throw new TurnBudgetError(`本轮模型请求已达上限 ${caps.requests} 次，已停止本轮，避免无限循环消耗额度`);
    };
    /** AG-1 的辅助模型调用（意图分类/计划生成共用）：无工具、计入本轮请求预算与成本账本，失败由调用方按各自的回退口径处理。 */
    const auxModelCall = async (callMessages: NativeMessage[]): Promise<string> => {
        const reply = await requestChatCompletion(deps.modelConfig, callMessages, () => {}, controller.signal, deps.idleTimeoutMs, deps.retryDelaysMs, undefined, countRequestAttempt, undefined, []);
        cost.modelCalls += 1;
        if (reply.usage) {
            cost.hasUsage = true;
            cost.promptTokens += reply.usage.promptTokens || 0;
            cost.completionTokens += reply.usage.completionTokens || 0;
            if (reply.usage.cachedTokens != null) cost.cachedTokens = (cost.cachedTokens ?? 0) + reply.usage.cachedTokens;
            if (reply.usage.reasoningTokens != null) cost.reasoningTokens = (cost.reasoningTokens ?? 0) + reply.usage.reasoningTokens;
        }
        appendCostEntry({ type: "call", ts: new Date().toISOString(), conversationId: ledgerConversationId, txnId, model: deps.modelConfig.model, promptTokens: reply.usage?.promptTokens ?? null, completionTokens: reply.usage?.completionTokens ?? null, toolCalls: 0, generationCalls: 0 }, deps.costLedgerDir);
        return reply.content;
    };
    /** 本轮的意图与计划绑定（AG-1）：在 try 外声明，失败收尾（catch）也要按绑定收尾计划状态。 */
    let turnIntent: AgentIntent | null = null;
    let boundPlan: AgentPlan | undefined;
    let boundPlanVersion = 0;
    const planStore: PlanStore | null = isSubagent ? null : (deps.planStore ?? getDefaultPlanStore());
    const fidelityStore: FidelityStore | null = isSubagent ? null : (deps.fidelityStore ?? getDefaultFidelityStore());
    let settleBoundPlan: (outcome: "done" | "failed") => void = () => {};
    /** 本轮消息数组与轮次起点：回合失败收尾落盘时要引用，故在 try 外捕获（messages 在 try 内构建并原地增长）。 */
    let turnCapture: { messages: NativeMessage[]; turnStart: number } | null = null;
    try {
        // 先校验 Key：请求头只接受 ASCII，Key 里混了中文/空格（如把占位文字粘成 Key）时 fetch 会抛看不懂的 ByteString 错误，这里提前给出可读原因，也不浪费重试。
        const trimmedApiKey = deps.modelConfig.apiKey.trim();
        if (/[^\x21-\x7E]/.test(trimmedApiKey)) throw new Error("API Key 格式不对：里面混了中文或空格等非法字符（比如把「粘贴你的KEY」这类占位文字当成了 Key）。请到渠道设置里把该渠道的 API Key 换成模型站点生成的真实 Key，再重新发送");
        deps.modelConfig.apiKey = trimmedApiKey;
        // 上下文压缩：历史过长或估算 token 接近上下文上限时，把早期轮次压成结构化摘要（原文仍留在摘要里保标识符），失败则按原历史继续。
        if (conversationId && history.length) {
            const contextLimit = options.contextLimit && options.contextLimit > 0 ? options.contextLimit : DEFAULT_CONTEXT_LIMIT;
            const projectedTokens = estimateMessagesTokens(history) + Math.ceil(prompt.length / 1.8);
            if (history.length > COMPACTION_MESSAGE_TRIGGER || projectedTokens > Math.floor(contextLimit * COMPACTION_TRIGGER_RATIO)) {
                try {
                    const compacted = await compactHistory(history, summaryText, summaryCovers, deps.modelConfig, controller.signal, countRequestAttempt);
                    if (compacted) {
                        history = compacted.tail;
                        summaryText = compacted.summaryText;
                        summaryCovers = compacted.covers;
                        // 落盘的 tail 剥掉图片（内存里的 history 不剥，组装上下文时 toModelContextMessages 会再防御性剥离）。
                        historyStore.compact(conversationId, stripHistoryImages(compacted.tail), { text: compacted.summaryText, coversMessages: compacted.covers, updatedAt: Date.now() });
                        emit("agent_log", { text: `对话较长，已把早期 ${compacted.coveredCount} 条消息压缩为结构化摘要，后续以摘要加最近原文继续` });
                    }
                } catch (error) {
                    if (error instanceof TurnBudgetError) throw error;
                    emit("agent_log", { text: `上下文压缩未成功（${errorMessage(error)}），本轮按原历史继续` });
                }
            }
        }
        const messages: NativeMessage[] = [{ role: "system", content: `${AGENT_PROMPT}\n\n${NATIVE_MODE_NOTE}` }];
        if (options.skillName) {
            const skillName = String(options.skillName).trim();
            const pack = await loadSkillPack(deps.workspacePath, skillName, emit);
            if (pack) {
                const referenceText = pack.references.length ? `\n\n以下是该技能的参考文件，同样按它执行：${pack.references.map((ref) => `\n\n--- references/${ref.name} ---\n${ref.content}`).join("")}` : "";
                messages.push({
                    role: "system",
                    content: `以下是本轮启用的技能「${skillName}」的 SKILL.md 正文，请按它执行。\n\n${pack.body}${referenceText}`,
                });
            }
        }
        if (summaryText) {
            messages.push({ role: "system", content: `以下是本会话早期对话的结构化摘要（原文已压缩；摘要中的编号、节点与任务标识必须逐字沿用，不要臆造摘要之外的早期细节）：\n\n${summaryText}` });
        }
        // 项目记忆开局注入：本轮带了画布项目 id 且该项目有有效条目时，把项目级长期事实编译成一节系统提示；
        // 没有 projectId 或没有条目时不注入，行为与此前完全一致。F4 起 Codex/Claude 各自在自己的组装通道注入同一份项目记忆（codex.ts 前缀注入 / claude.ts --append-system-prompt），不走这里。
        const projectId = String(options.projectId || "").trim();
        if (projectId) {
            const section = buildProjectMemoryInjection(deps.projectMemoryStore ?? getDefaultProjectMemoryStore(), projectId);
            if (section) messages.push({ role: "system", content: section });
        }
        // L0 结构摘要注入（AG-3 WP3.1）：有画布快照时，把节点/连线/选区的紧凑摘要与状态版本带进本轮上下文，
        // 模型不必先花一次 canvas_get_state 往返就知道画布上有什么、要引用哪些节点 id；
        // 无快照来源或无画布时不注入，行为与此前一致。摘要只是观察快照：执行 ops 时 session 侧会把当时的
        // 状态版本随请求回带并记入审计（版本校验拒绝是 AG-2 的事，本批不做）。
        const canvasSnapshot = deps.getCanvasSnapshot?.() ?? null;
        const canvasSummary = canvasSnapshot ? buildCanvasStateSummary(canvasSnapshot) : null;
        if (canvasSummary) messages.push({ role: "system", content: `以下是当前画布的结构摘要（每轮刷新；其中的版本号是画布内容指纹，用户手动改动画布后会变）：\n\n${canvasSummary}` });
        // AG-2 回合基线登记：把模型本轮看到的版本记给 session，ops 执行时拿它与当前快照比对；
        // 无快照时不登记（守卫无基线放行，与此前行为一致）。
        deps.setTurnBaseVersion?.(computeCanvasVersion(canvasSnapshot));
        // 意图分类与计划绑定（AG-1）：分类决定本轮下发的工具子集；create 意图出计划、经用户确认后按步执行；
        // 已有执行中计划的会话直接续跑。子回合不分类、不出计划（决策面保持在父回合）。
        // 分类/计划任一步失败都不阻塞回合：意图为空时工具回退全量，计划缺失时按普通回合继续。
        if (!isSubagent && planStore) {
            const binding = await resolveTurnIntentAndPlan({
                prompt: userUtterance,
                snapshot: canvasSnapshot,
                canvasSummary,
                conversationId,
                projectId: projectId || undefined,
                chat: auxModelCall,
                askUser: (spec) => deps.callTool("ask_user", spec),
                planStore,
                threshold: deps.intentThreshold,
                modelChannel: deps.intentClassification === true,
                emit,
            });
            turnIntent = binding.intent;
            boundPlan = binding.plan;
            boundPlanVersion = binding.version;
            if (binding.marker) history = [...history, binding.marker];
            if (binding.context) messages.push({ role: "system", content: `以下是当前正在执行的计划（每轮刷新，以计划存储中的最新版本为准）：\n\n${binding.context}` });
            if (binding.note) messages.push({ role: "system", content: binding.note });
            settleBoundPlan = (outcome) => {
                if (!boundPlan || !conversationId) return;
                try {
                    let plan = planStore.get(boundPlan.id);
                    if (!plan || plan.status !== "executing") return;
                    // 步边界版本切换：回合期间计划被修订出新版时，先切到新版再推进，不硬切正在收尾的这一步。
                    if (plan.version !== boundPlanVersion) {
                        const switched = switchPlanToLatest(planStore, plan.id, boundPlanVersion);
                        if (switched.switched && switched.plan) {
                            plan = switched.plan;
                            boundPlanVersion = plan.version;
                            emitPlanEvents(emit, plan);
                            emit("agent_log", { text: `计划已更新到 v${plan.version}，按新版本继续执行` });
                        }
                    }
                    const advanced = advancePlanStep(planStore, plan.id, outcome, outcome === "failed" ? "本轮执行未成功收尾" : undefined);
                    if (advanced) {
                        boundPlan = advanced;
                        boundPlanVersion = advanced.version;
                        emitPlanEvents(emit, advanced);
                        const current = historyStore.get(conversationId);
                        historyStore.set(conversationId, stripHistoryImages([...current, planHistoryMessage(advanced)]), { model: deps.modelConfig.model });
                    }
                } catch {
                    /* 计划回写失败不影响回合结论。 */
                }
            };
        }
        // 指代消解（AG-4 WP4.4）：多义指代且候选 ≥2 时走 ask_user 点选卡，不猜；点选结果落日志。
        // 只对会动画布的意图做（ask 意图只是问问题，不需要目标）；点选失败/未作答时注记「不要猜」，不阻塞回合。
        if (!isSubagent && conversationId && turnIntent !== "ask") {
            const ref = detectAmbiguousReference(userUtterance, canvasSnapshot);
            if (ref.ambiguous && ref.candidates.length >= 2) {
                let picked: string | null = null;
                try {
                    const outcome = await deps.callTool("ask_user", {
                        prompt: "你说的指代我拿不准是指画布上哪一个，点选一下我就照着办：",
                        options: ref.candidates.map((candidate) => ({ id: candidate.id, label: candidate.title, description: `画布节点 ${candidate.id}` })),
                        maxSelections: 1,
                    });
                    picked = referenceFromAskOutcome(outcome, ref.candidates.map((candidate) => candidate.id));
                } catch {
                    picked = null;
                }
                if (picked) {
                    messages.push({ role: "system", content: `（系统）用户已点选指代目标：节点 ${picked}。本轮涉及「${ref.matched}」的操作都以该节点为准。` });
                    emit("agent_log", { text: `指代已由用户点选确认：节点 ${picked}` });
                } else {
                    messages.push({ role: "system", content: "（系统）本轮指代不明（用户未点选）：不要猜测目标节点，先向用户问清是指哪一个，或只做与指代无关的部分。" });
                }
            } else if (ref.ambiguous) {
                emit("agent_log", { text: "本轮出现多义指代但画布上没有可选候选节点，未弹点选卡" });
                messages.push({ role: "system", content: "（系统）本轮指代不明且画布上没有可选候选：不要猜测目标节点，先向用户问清。" });
            }
        }
        messages.push(...toModelContextMessages(history));
        const turnStart = messages.length;
        // 附件预落画布：已登记的上传图先由系统一次性落成画布节点（直接调工具，不走审批与预算计数），
        // 模型直接引用节点即可，不必再猜附件 id；引用图（已是画布节点）只追加一行说明。预落失败不中断回合。
        let effectivePrompt = prompt;
        const attachmentRefs = options.attachmentRefs ?? [];
        // 内部截图附件（kind = canvas-view）只供模型本轮观看：不预落画布、不作引用图注记。
        const referencedRefs = attachmentRefs.filter((ref) => ref.nodeId && ref.kind !== CANVAS_VIEW_ATTACHMENT_KIND);
        if (referencedRefs.length) {
            effectivePrompt += `\n\n（系统）本轮引用的画布图片：${referencedRefs.map((ref) => `${ref.name} → 节点 ${ref.nodeId}`).join("；")}，可直接引用。`;
        }
        const placedReferenceNodeIds: string[] = [];
        const uploadRefs = attachmentRefs.filter((ref) => !ref.nodeId && ref.kind !== CANVAS_VIEW_ATTACHMENT_KIND);
        if (uploadRefs.length) {
            try {
                const placed = (await deps.callTool("canvas_create_attachment_nodes", { attachmentIds: uploadRefs.map((ref) => ref.id) })) as { nodes?: Array<{ id?: unknown; attachmentId?: unknown; title?: unknown }>; missingAttachmentIds?: unknown } | null;
                const placedNodes = Array.isArray(placed?.nodes) ? placed.nodes : [];
                placedReferenceNodeIds.push(...placedNodes.filter((node) => node.id).map((node) => String(node.id)));
                const placedByAttachment = new Map(placedNodes.filter((node) => node.attachmentId && node.id).map((node) => [String(node.attachmentId), node]));
                const placedDescriptions = uploadRefs.filter((ref) => placedByAttachment.has(ref.id)).map((ref) => `${String(placedByAttachment.get(ref.id)?.title || ref.name)} → 节点 ${String(placedByAttachment.get(ref.id)?.id)}`);
                if (placedDescriptions.length) {
                    effectivePrompt += `\n\n（系统）本轮上传的图片已放上画布：${placedDescriptions.join("；")}。生成或编辑时直接引用这些节点作为参考图，不要再调用 canvas_create_attachment_nodes 重复落图。`;
                }
                const missingIds = Array.isArray(placed?.missingAttachmentIds) ? placed.missingAttachmentIds.map((id) => String(id)) : uploadRefs.filter((ref) => !placedByAttachment.has(ref.id)).map((ref) => ref.id);
                if (missingIds.length) {
                    emit("agent_log", { text: `有 ${missingIds.length} 张上传图片未能预先放上画布（附件 id：${missingIds.join("、")}），本轮继续` });
                    effectivePrompt += `\n\n（系统）有 ${missingIds.length} 张上传图片未能放上画布（附件 id：${missingIds.join("、")}），需要时可调用 canvas_create_attachment_nodes 重试，若仍失败请向用户说明。`;
                }
                if (!placedDescriptions.length && !missingIds.length) throw new Error("落图工具未返回任何节点");
            } catch (error) {
                emit("agent_log", { text: `附件预落画布未成功（${errorMessage(error)}），本轮继续` });
                effectivePrompt += `\n\n（系统）附件预落画布未成功（${errorMessage(error)}），附件 id 仍见上文清单，需要时可调用 canvas_create_attachment_nodes，若仍失败请向用户说明。`;
            }
        }
        messages.push({ role: "user", content: buildUserContent(effectivePrompt, options.attachments, emit) });
        // 保真清单（AG-4 WP4.1）：生成/编辑意图且本轮有参考图时，先做一次结构化参考图分析产出清单，
        // 注入上下文供主模型逐项点名进提示词；失败/无视觉输入时不编造清单、按既有流程继续（看不清不许猜）。
        let boundChecklist: FidelityChecklist | undefined;
        if (!isSubagent && fidelityStore && (turnIntent === "create" || turnIntent === "edit")) {
            const referenceNodeIds = [...referencedRefs.map((ref) => String(ref.nodeId)), ...placedReferenceNodeIds];
            const referenceImages = (options.attachments ?? []).filter((attachment) => String(attachment?.type || "").startsWith("image/") && String(attachment?.dataUrl || "").startsWith("data:"));
            if (referenceNodeIds.length && !referenceImages.length) {
                emit("agent_log", { text: "本轮有参考图但没有可供分析的视觉输入，保真清单未生成（看不清不许猜），按既有流程继续" });
            } else if (referenceNodeIds.length) {
                try {
                    const titleOf = (nodeId: string) => (canvasSnapshot?.nodes || []).find((node) => node.id === nodeId)?.title || nodeId;
                    const raw = await auxModelCall([
                        { role: "system", content: FIDELITY_ANALYSIS_SYSTEM_PROMPT },
                        {
                            role: "user",
                            content: [
                                { type: "text", text: `参考图节点：${referenceNodeIds.map((nodeId) => `${titleOf(nodeId)}（节点 ${nodeId}）`).join("；")}。请逐张分析并输出保真清单。` },
                                ...referenceImages.map((attachment): NativeContentPart => ({ type: "image_url", image_url: { url: String(attachment.dataUrl) } })),
                            ],
                        },
                    ]);
                    const items = parseFidelityAnalysisReply(raw);
                    boundChecklist = createFidelityChecklist({ items, conversationId: conversationId || undefined, ...(boundPlan ? { planId: boundPlan.id } : {}) });
                    fidelityStore.save(boundChecklist);
                    messages.push({ role: "system", content: buildFidelityContextText(boundChecklist) });
                    if (conversationId) history = [...history, fidelityHistoryMessage(boundChecklist)];
                    emit("agent_log", { text: `已生成保真清单（${items.length} 项），生成提示词将逐项点名保留元素` });
                } catch (error) {
                    emit("agent_log", { text: `保真清单生成未成功（${errorMessage(error)}），本轮不带清单继续` });
                }
            }
        }
        turnCapture = { messages, turnStart };
        // 意图先行（WAL 式）：发出首个上游请求之前，先把本轮 user 消息落盘到会话历史。
        // 这样进程在回合中途被杀/崩溃时，这轮至少以「已受理」形态存在，重启后由历史存储的恢复扫描补中断占位，
        // 而不是整轮凭空消失。与后续每步/收尾落盘的衔接不会重复：它们都以 [...history, ...messages.slice(turnStart)]
        // 同一基准续写，slice 里本轮 user 消息只出现一次，write-ahead 写的正是这同一份前缀。
        // 本文件全部落盘点都只对「写出去的那份拷贝」经 stripHistoryImages 剥掉图片部分：图片是 MB 级 dataUrl，
        // 随历史每轮原样重发会让请求体无限膨胀直至超时；内存里的 messages 不剥，本轮续轮请求仍带本轮图片。
        if (conversationId) historyStore.set(conversationId, stripHistoryImages([...history, ...messages.slice(turnStart)]), { model: deps.modelConfig.model });
        emit("agent_log", { text: `正在请求模型服务：${chatCompletionsUrl(deps.modelConfig)}（模型 ${deps.modelConfig.model}）` });
        const turnKey = crypto.randomUUID();
        /** 本轮失败熔断状态（只在本轮内有效）：同指纹失败计数、已确认不存在的附件 id、附件缺失失败次数。 */
        const toolFailureCounts = new Map<string, number>();
        const deadAttachmentIds = new Set<string>();
        let attachmentMissFailures = 0;
        for (let round = 0; round < MAX_ROUNDS; round++) {
            if (controller.signal.aborted) throw new Error("已被用户停止");
            const itemId = `${turnKey}-message-${round}`;
            const reasoningItemId = `${turnKey}-reasoning-${round}`;
            const reply = await requestChatCompletion(deps.modelConfig, messages, (delta) => {
                emit("agent_event", { agent: "native", type: "item.updated", item: { type: "agent_message", id: itemId, delta } });
            }, controller.signal, deps.idleTimeoutMs, deps.retryDelaysMs, (attempt, error) => {
                emit("agent_log", { text: `模型服务暂时不可用（${errorMessage(error)}），正在进行第 ${attempt} 次重试…` });
            }, countRequestAttempt, (reasoningDelta) => {
                // 思考增量走与 Codex 同形的 reasoning item 通道（item.updated 带 delta，完成时另发 item.completed 带 summary）。
                emit("agent_event", { agent: "native", type: "item.updated", item: { type: "reasoning", id: reasoningItemId, delta: reasoningDelta } });
            }, isSubagent ? nativeTools(SUBAGENT_ALLOWED_TOOLS) : nativeTools(undefined, turnIntent));
            const callGenerationCalls = reply.toolCalls.filter((call) => GENERATION_TOOL_NAMES.has(call.function.name)).length;
            cost.modelCalls += 1;
            cost.toolCalls += reply.toolCalls.length;
            cost.generationCalls += callGenerationCalls;
            if (reply.usage) {
                cost.hasUsage = true;
                cost.promptTokens += reply.usage.promptTokens || 0;
                cost.completionTokens += reply.usage.completionTokens || 0;
                if (reply.usage.cachedTokens != null) cost.cachedTokens = (cost.cachedTokens ?? 0) + reply.usage.cachedTokens;
                if (reply.usage.reasoningTokens != null) cost.reasoningTokens = (cost.reasoningTokens ?? 0) + reply.usage.reasoningTokens;
            }
            appendCostEntry({
                type: "call",
                ts: new Date().toISOString(),
                conversationId: ledgerConversationId,
                txnId,
                model: deps.modelConfig.model,
                promptTokens: reply.usage?.promptTokens ?? null,
                completionTokens: reply.usage?.completionTokens ?? null,
                toolCalls: reply.toolCalls.length,
                generationCalls: callGenerationCalls,
            }, deps.costLedgerDir);
            messages.push({ role: "assistant", content: reply.content || null, ...(reply.toolCalls.length ? { tool_calls: reply.toolCalls } : {}) });
            if (reply.reasoning) emit("agent_event", { agent: "native", type: "item.completed", item: { type: "reasoning", id: reasoningItemId, summary: reply.reasoning } });
            if (reply.content) emit("agent_event", { agent: "native", type: "item.completed", item: { type: "agent_message", id: itemId, text: reply.content } });
            if (!reply.toolCalls.length) {
                if (conversationId) historyStore.set(conversationId, stripHistoryImages([...history, ...messages.slice(turnStart)]), { model: deps.modelConfig.model });
                settleBoundPlan("done");
                emit("agent_done", { agent: "native", code: 0 });
                return buildResult("");
            }
            for (const call of reply.toolCalls) {
                let stopMessage = "";
                const shortCircuitNote = attachmentShortCircuitNote(call, deadAttachmentIds);
                if (shortCircuitNote) {
                    // 请求的附件 id 全部已确认不存在：不真正执行、不算失败，直接把提示回给模型换路。
                    let shortCircuitInput: unknown = {};
                    try {
                        shortCircuitInput = JSON.parse(call.function.arguments || "{}");
                    } catch {
                        shortCircuitInput = {};
                    }
                    emit("agent_event", { agent: "native", type: "item.started", item: { type: "mcp_tool_call", id: call.id, tool: call.function.name, arguments: shortCircuitInput } });
                    emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: call.function.name, arguments: shortCircuitInput, result: shortCircuitNote } });
                    messages.push({ role: "tool", tool_call_id: call.id, content: shortCircuitNote });
                } else {
                    const outcome = await runNativeToolCall(call, emit, deps, { conversationId, signal: controller.signal, budget: { caps, counters: budget }, txnId, skillName: options.skillName, projectId: projectId || undefined, subagent: isSubagent });
                    let content = outcome.content;
                    if (outcome.error) {
                        const missingIds = matchMissingAttachmentIds(outcome.error);
                        if (missingIds.length) {
                            missingIds.forEach((id) => deadAttachmentIds.add(id));
                            attachmentMissFailures += 1;
                            content += `\n${DEAD_ATTACHMENT_NOTE}`;
                            if (attachmentMissFailures >= 3) stopMessage = "附件多次调用失败（图片附件可能已失效），已停止本轮，请重新上传图片后再试。";
                        }
                        if (!stopMessage) {
                            const failures = (toolFailureCounts.get(outcome.fingerprint) || 0) + 1;
                            toolFailureCounts.set(outcome.fingerprint, failures);
                            if (failures >= 2) stopMessage = `同一操作已用相同参数失败两次（${call.function.name}），已停止本轮，避免无意义重试。已完成的部分保留，可调整后重新发送。`;
                        }
                    }
                    messages.push({ role: "tool", tool_call_id: call.id, content });
                    if (outcome.images?.length) {
                        messages.push({ role: "user", content: [{ type: "text", text: "（generation_get_status 带回的结果图如下，供你按生成前列出的保留清单逐项核对产物；缺项或走样要明说并给出重做方案，不要默认成功）" }, ...outcome.images.map((url): NativeContentPart => ({ type: "image_url", image_url: { url } }))] });
                    }
                    // 自检一轮（AG-4 WP4.2）：结果图回来了且本会话有保真清单时，跑一轮结构化自检；
                    // 轮数已用完（同一清单只检一轮）或自检失败时跳过、不阻塞回合；fail 项的修复提示回填给主模型。
                    if (outcome.images?.length && !isSubagent && fidelityStore && conversationId) {
                        const checklist = boundChecklist ?? fidelityStore.latestForConversation(conversationId);
                        if (checklist) {
                            const reviewed = await runFidelityReview({ checklist, imageUrls: outcome.images, chat: auxModelCall, emit, store: fidelityStore, editAvailable: true });
                            if (!reviewed.skipped && reviewed.checklist) boundChecklist = reviewed.checklist;
                            if (!reviewed.skipped) {
                                messages.push({ role: "user", content: buildRepairNote(reviewed.checklist, reviewed.report, reviewed.repairs) });
                            }
                        }
                    }
                }
                // 逐步落盘：每个工具步完成就回存一次，进程崩溃/被杀时已完成步骤（尤其已付费的生成）不丢、也不会被重复提交。
                if (conversationId) historyStore.set(conversationId, stripHistoryImages([...history, ...messages.slice(turnStart)]), { model: deps.modelConfig.model });
                if (controller.signal.aborted) throw new Error("已被用户停止");
                if (stopMessage) throw new Error(stopMessage);
            }
        }
        const maxRoundsMessage = `已达到单轮最大工具调用轮数（${MAX_ROUNDS} 轮），本次任务已停止`;
        settleBoundPlan("failed");
        emit("agent_error", { message: maxRoundsMessage });
        emit("agent_done", { agent: "native", code: 1 });
        return buildResult(maxRoundsMessage);
    } catch (error) {
        // 失败收尾落盘：把本轮已走完的部分（清理未完成工具往返的残尾后）加一条失败占位存回会话。
        // 否则在首个工具步完成前就失败的回合（典型是上游鉴权/网络错误）从不落盘，会话在历史里根本不存在，
        // 面板的重新生成/编辑/删除都先走 rewind，必然报「会话不存在或回退目标无效」，失败回合也无从恢复。
        // 还没构建到本轮消息时（Key 校验、压缩预算等前置失败）退化为只存原始用户消息 + 占位，同样保证会话存在。
        if (conversationId) {
            try {
                const note = controller.signal.aborted ? "（上一轮已被用户停止，未完成）" : `（上一轮请求失败：${errorMessage(error).slice(0, 200)}，未完成）`;
                const partial: NativeMessage[] = turnCapture ? sanitizeHistoryTail([...history, ...turnCapture.messages.slice(turnCapture.turnStart)]) : [...history, { role: "user", content: prompt }];
                historyStore.set(conversationId, stripHistoryImages([...partial, { role: "assistant", content: note, failed: true }]), { model: deps.modelConfig.model });
            } catch {
                /* 落盘失败不掩盖原始错误，照常走下面的报错通道。 */
            }
        }
        // 计划收尾：非用户停止的失败回合把当前步标失败（计划随之 failed，不再往下走）；用户停止不推进，计划保持执行态等续跑。
        if (!controller.signal.aborted) settleBoundPlan("failed");
        const aborted = controller.signal.aborted;
        if (aborted) {
            emit("agent_error", agentErrorPayload("已被用户停止", "ABORTED"));
        } else {
            emit("agent_error", agentErrorPayload(errorMessage(error), nativeTurnErrorCode(error)));
        }
        emit("agent_done", { agent: "native", code: 1 });
        return buildResult(aborted ? "已被用户停止" : errorMessage(error), aborted, aborted ? "ABORTED" : nativeTurnErrorCode(error));
    } finally {
        // 用量通道：回合结束时把本轮累计以与 Codex 同形的 usage.updated 发给面板（字段名对齐 Codex 的前端字段）。
        if (cost.hasUsage) {
            emit("agent_event", { agent: "native", type: "usage.updated", usage: { input_tokens: cost.promptTokens, output_tokens: cost.completionTokens, ...(cost.cachedTokens !== null ? { cached_input_tokens: cost.cachedTokens } : {}), ...(cost.reasoningTokens !== null ? { reasoning_output_tokens: cost.reasoningTokens } : {}) } });
        }
        // 子回合只记 call 行（上方已按父归属写入），不写 turn 汇总行——聚合口径里 turn 行计轮次，子回合写了会把父回合的轮次重复计。
        if (!isSubagent && cost.modelCalls > 0) {
            appendCostEntry({
                type: "turn",
                ts: new Date().toISOString(),
                conversationId: ledgerConversationId,
                txnId,
                model: deps.modelConfig.model,
                promptTokens: cost.hasUsage ? cost.promptTokens : null,
                completionTokens: cost.hasUsage ? cost.completionTokens : null,
                toolCalls: cost.toolCalls,
                generationCalls: cost.generationCalls,
            }, deps.costLedgerDir);
        }
        // 回合收尾：本会话名下未答的 ask_user 提问一律按取消收尾，避免提问卡在回合结束后还挂着、等待方悬空。
        if (conversationId) cancelConversationAsks(conversationId);
        if (!isSubagent) deps.setTurnContext?.(null);
        if (activeNativeTurns.get(registryKey) === controller) activeNativeTurns.delete(registryKey);
    }
}

/** 压缩摘要的系统提示：只输出摘要、严禁续写与编造、标识符逐字保留、正文固定六节（结构借 BeefTV 检查点摘要，字段换成本画布的）。 */
const COMPACTION_SYSTEM_PROMPT = [
    "你是一个对话检查点摘要器。只输出摘要正文，禁止续写对话、禁止调用工具、禁止编造未出现的信息。",
    "所有标识符（节点 ID、生成任务 ID、卖点编号、镜号、文件名、已确认的数值）必须逐字保留，一个都不能改写或省略。",
    "按以下固定结构输出（没有内容的节写“无”）：",
    "",
    "## 当前任务与画布",
    "## 已确认决策与编号",
    "## 资产与节点标识",
    "## 风格与约束",
    "## 进行中与待确认",
    "## 下一步",
].join("\n");

/** 粗估一组消息的 token 数（中英混合按约 1.8 字符/token 折算，偏保守，宁可早压缩）。 */
export function estimateMessagesTokens(messages: NativeMessage[]) {
    let chars = 0;
    for (const message of messages) {
        if (typeof message.content === "string") chars += message.content.length;
        else if (Array.isArray(message.content)) for (const part of message.content) chars += part.type === "text" ? part.text.length : 64;
        if (message.role === "assistant" && message.tool_calls) for (const call of message.tool_calls) chars += call.function.name.length + call.function.arguments.length;
    }
    return Math.ceil(chars / 1.8);
}

/** 转录文本截断：超长时保留头部并标注省略量（压缩喂料用，避免单条工具结果撑爆摘要请求）。 */
function truncateForTranscript(text: string, max: number) {
    return text.length > max ? `${text.slice(0, max)} [... omitted ${text.length - max} chars]` : text;
}

/** 把待压缩消息转成喂给摘要模型的转录文本：工具调用记为 名称(参数摘要)，工具结果截断到 2000 字符。 */
function buildCompactionTranscript(messages: NativeMessage[]) {
    const toolNames = new Map<string, string>();
    for (const message of messages) {
        if (message.role === "assistant" && message.tool_calls) for (const call of message.tool_calls) toolNames.set(call.id, call.function.name);
    }
    const lines: string[] = [];
    for (const message of messages) {
        if (message.role === "user") {
            const text = typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "[图片附件]")).join("\n");
            lines.push(`用户：${truncateForTranscript(text, 4000)}`);
        } else if (message.role === "assistant") {
            if (typeof message.content === "string" && message.content) lines.push(`助手：${truncateForTranscript(message.content, 4000)}`);
            for (const call of message.tool_calls || []) lines.push(`助手调用工具：${call.function.name}(${truncateForTranscript(call.function.arguments, 300)})`);
        } else if (message.role === "tool") {
            lines.push(`工具结果（${toolNames.get(message.tool_call_id) || "tool"}）：${truncateForTranscript(message.content, 2000)}`);
        }
    }
    return lines.join("\n");
}

/** 从序列化文本里提取标识符（"id"/"nodeId"/"taskId"/"requestId" 的值），供摘要后确定性回填。 */
function extractAnchorIds(serialized: string) {
    const ids = new Set<string>();
    for (const match of serialized.matchAll(/"(?:id|nodeId|taskId|requestId)"\s*:\s*"([^"]{3,80})"/g)) ids.add(match[1]);
    return [...ids].slice(0, 60);
}

/**
 * 把历史的早期轮次压成结构化摘要：保留最近 COMPACTION_KEEP_TURNS 轮原文，其余转录后请模型按六节结构总结，
 * 再把摘要漏掉的标识符确定性回填。摘要为空/带工具调用/过长时视为不合格，返回 null（本轮照旧用原历史，下轮再试）。
 * 结构化状态豁免（AG-3 WP3.3）：head 里带 structuredState 标记的消息（计划/保真清单/未决确认）不进摘要，
 * 原文移到 tail 前部保留，covers/coveredCount 只计真正被摘要覆盖的部分；head 全是豁免消息时无可压内容，返回 null。
 */
async function compactHistory(history: NativeMessage[], prevSummary: string | undefined, prevCovers: number, config: NativeModelConfig, signal: AbortSignal, onAttempt: () => void) {
    const userStarts: number[] = [];
    history.forEach((message, index) => {
        if (message.role === "user") userStarts.push(index);
    });
    if (userStarts.length <= COMPACTION_KEEP_TURNS) return null;
    const tailStart = userStarts[userStarts.length - COMPACTION_KEEP_TURNS];
    const head = history.slice(0, tailStart);
    const tail = history.slice(tailStart);
    if (!head.length) return null;
    const { exempt, rest } = partitionCompactionExempt(head);
    if (!rest.length) return null;
    const reply = await requestChatCompletion(
        config,
        [
            { role: "system", content: COMPACTION_SYSTEM_PROMPT },
            { role: "user", content: `${prevSummary ? `已有的早期摘要（请在此基础上合并更新，不要丢弃其中仍然有效的信息）：\n${prevSummary}\n\n` : ""}待压缩的对话转录：\n${buildCompactionTranscript(rest)}` },
        ],
        () => {},
        signal,
        undefined,
        [],
        undefined,
        onAttempt,
    );
    const text = (reply.content || "").trim();
    if (!text || reply.toolCalls.length || text.length > 20_000) return null;
    const anchorSource = rest.flatMap((message) => [typeof message.content === "string" ? message.content : "", ...(message.role === "assistant" ? (message.tool_calls || []).map((call) => call.function.arguments) : [])]).join("\n");
    const missing = extractAnchorIds(anchorSource).filter((id) => !text.includes(id));
    const summaryText = missing.length ? `${text}\n\n## 标识符回填（系统自动补回，勿删）\n${missing.join("、")}` : text;
    return { tail: [...exempt, ...tail], summaryText, covers: prevCovers + rest.length, coveredCount: rest.length };
}

/** 付费确认等待上限：5 分钟无人应答按拒绝处理，避免回合无限挂起（数值已在变更说明中告知用户）。 */
const NATIVE_APPROVAL_TIMEOUT_MS = 300_000;

/** 等待面板应答的付费确认请求：requestId → 决策兑现函数。 */
const pendingNativeApprovals = new Map<string, (decision: string) => void>();

/** 已选择「本会话不再询问」的会话（Agent 进程存活期内有效）。 */
const generationApprovedConversations = new Set<string>();

/** 面板回传付费确认决定时兑现等待中的请求；请求不存在或已超时返回 false。 */
export function resolveNativeApproval(requestId: string, decision: string): boolean {
    const finish = pendingNativeApprovals.get(requestId);
    if (!finish) return false;
    finish(decision);
    return true;
}

/** 生成类工具的人话摘要，展示在付费确认卡上。 */
function generationApprovalSummary(name: string, input: unknown): string {
    const label = name === "canvas_run_generation" ? "运行生成节点" : name.includes("video") ? "生成视频" : name.includes("image") ? "生成图片" : name.includes("audio") ? "生成音频" : "生成文本";
    const prompt = input && typeof input === "object" && "prompt" in input ? String((input as { prompt?: unknown }).prompt || "") : "";
    const flat = prompt.replace(/\s+/g, " ").trim();
    return flat ? `即将${label}（会产生费用）：${flat.length > 80 ? `${flat.slice(0, 80)}…` : flat}` : `即将${label}（会产生费用）`;
}

/**
 * 工具执行前向面板发确认请求并原地等待决定（复用 Codex 审批卡通道，生成审批与已定稿强确认共用）。
 * options.detail 是随载荷带给面板渲染的影响清单文本（如已定稿节点的删除/覆盖清单），面板会展示给用户看。
 * 拒绝/超时/被停止都由调用方按「跳过本次调用」处理，不算工具失败；关卡自身异常一律按拒绝处理（fail-closed）。
 */
function requestNativeApproval(call: NativeToolCall, input: unknown, emit: AgentEmit, signal?: AbortSignal, options: { reason?: string; detail?: string; approvalKind?: string } = {}): Promise<string> {
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
        let settled = false;
        const finish = (decision: string) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            pendingNativeApprovals.delete(requestId);
            emit("codex_approval_resolved", { requestId, decision });
            resolve(decision);
        };
        const timer = setTimeout(() => finish("decline"), NATIVE_APPROVAL_TIMEOUT_MS);
        timer.unref?.();
        pendingNativeApprovals.set(requestId, finish);
        signal?.addEventListener("abort", () => finish("cancel"), { once: true });
        emit("codex_approval", { requestId, method: "native_generation", reason: options.reason ?? generationApprovalSummary(call.function.name, input), ...(options.detail ? { detail: options.detail } : {}), ...(options.approvalKind ? { approvalKind: options.approvalKind } : {}), agent: "native" });
    });
}

/** 一次工具调用的结果：回填给模型的内容、失败时的原始错误（供回合熔断判定）、调用指纹。 */
type NativeToolOutcome = { content: string; error?: string; fingerprint: string; images?: string[] };

/** generation_get_status 的回执条目可能带 resultImage（M3c 结果图回路）：把图从 JSON 文本里摘出来单独走视觉内容块，避免模型只看到一串 base64 文本、也避免双倍体积。 */
function extractGenerationResultImages(name: string, result: unknown): string[] {
    if (name !== "generation_get_status" || !result || typeof result !== "object") return [];
    const images: string[] = [];
    const walk = (value: unknown): void => {
        if (Array.isArray(value)) {
            value.forEach(walk);
            return;
        }
        if (value && typeof value === "object") {
            const record = value as Record<string, unknown>;
            if (typeof record.resultImage === "string" && record.resultImage) {
                images.push(record.resultImage);
                delete record.resultImage;
            }
            Object.values(record).forEach(walk);
        }
    };
    walk(result);
    return images;
}

/**
 * 已定稿节点强确认门（仅 native）：本次调用翻译出的 ops 若包含对已定稿节点的删除/覆盖，
 * 先按快照算影响清单（标题、动作、关联连线数），走审批通道请用户确认后才放行。
 * 此门不受审批模式影响：不查「本会话已自动」的生成豁免集合，acceptForSession 也只对本次生效、不记录；
 * 拒绝/超时（300 秒，沿用审批通道的 fail-closed 语义）返回一条跳过说明回给模型，不算工具失败。
 * 无快照来源（deps 未接 getCanvasSnapshot）、无快照或无定稿目标时返回 null，行为与此前一致。
 */
async function requestFinalizedApproval(call: NativeToolCall, input: unknown, emit: AgentEmit, deps: NativeDeps, signal: AbortSignal | undefined, fingerprint: string): Promise<NativeToolOutcome | null> {
    const snapshot = deps.getCanvasSnapshot?.() ?? null;
    if (!snapshot) return null;
    let ops: unknown;
    try {
        ops = (buildCanvasToolRequest(call.function.name as ToolName, input as Record<string, unknown>, snapshot).input as { ops?: unknown }).ops;
    } catch {
        return null; // 非 ops 类工具（站点/读取/记忆等）翻译不出 ops，本门不适用。
    }
    const targets = findFinalizedTargets(ops, snapshot);
    if (!targets.length) return null;
    const describe = targets.map(({ node, action, connectionCount }) => `${action}「${node.title || "未命名节点"}」（${node.id}）${connectionCount ? `，关联连线 ${connectionCount} 条` : ""}`);
    const detail = `以下节点已被用户标记为已定稿，受保护：\n${describe.map((line) => `- ${line}`).join("\n")}\n请确认是否继续。`;
    let decision = "decline";
    try {
        decision = await requestNativeApproval(call, input, emit, signal, { reason: `即将删除/覆盖 ${targets.length} 个已定稿节点，需要你确认`, detail, approvalKind: "finalized" });
    } catch {
        decision = "decline";
    }
    if (decision === "accept" || decision === "acceptForSession") return null;
    const note = `用户未确认对已定稿节点的操作，已跳过本次调用。受影响的已定稿节点：${describe.join("；")}。请勿重试这次操作，向用户说明情况并等待下一步指示。`;
    emit("agent_event", { agent: "native", type: "item.started", item: { type: "mcp_tool_call", id: call.id, tool: call.function.name, arguments: input } });
    emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: call.function.name, arguments: input, result: note } });
    return { content: note, fingerprint };
}

/** 一条子任务的汇总结果：状态如实（done/error/aborted），reply 截断到 SUBAGENT_REPLY_MAX，toolCalls 是子回合实际发起的工具调用数；经团队包成员执行的带 member 显示名。 */
type SubagentTaskResult = { name: string; member?: string; status: "done" | "error" | "aborted"; reply: string; toolCalls: number };

/**
 * 执行 run_subagents：把 1..4 条子任务并行分发成临时 native 子回合（同模型、全新会话、不落历史），收齐后汇总回父回合。
 * 子回合的系统上下文与父回合一致（同样的 AGENT_PROMPT、技能与项目记忆注入），用户消息 = guide（若有）+ task；
 * 带 team/preset 命中团队包成员时（M3e），该条子回合的用户消息前置成员角色提示词、技能换成成员声明的，其余口径不变；
 * 工具边界、停止级联与记账口径见 SUBAGENT_DENIED_TOOLS、options.subagent 与 options.parentSignal 的说明。
 * 单条子任务失败/被停不拖垮整批（allSettled 语义），状态逐条如实回给父模型。
 */
async function executeRunSubagents(call: NativeToolCall, input: unknown, emit: AgentEmit, deps: NativeDeps, gate: { conversationId?: string; signal?: AbortSignal; txnId?: string; skillName?: string; projectId?: string }, fingerprint: string): Promise<NativeToolOutcome> {
    const name = call.function.name;
    emit("agent_event", { agent: "native", type: "item.started", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input } });
    // native 路径不经 session 的 zod 解析，这里自己校验：非法入参以工具级错误回给模型修正，不执行。
    const parsed = toolInputSchemas.run_subagents.safeParse(input);
    if (!parsed.success) {
        const note = `run_subagents 参数不合法：${parsed.error.issues.map((issue) => `${issue.path.join(".") || "入参"}：${issue.message}`).join("；")}。要求：tasks 为 1 到 4 条，每条 task 写清要做的事，可用 name 起个短名；guide 可选，写所有子任务共用的背景。`;
        emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, error: { message: note } } });
        return { content: `工具调用失败：${note}`, error: note, fingerprint };
    }
    const { tasks, guide } = parsed.data;
    // 团队包（M3e）：team/preset 尚未进工具 schema（中央集成补），这里从原始入参防御式读取，schema 补齐后同样生效。
    // 指定了 team 或 preset 却查不到包/成员时以工具级错误明确回绝，不静默回退成普通子任务；不带 team/preset 的老调用走原路径、行为不变。
    const rawInput = input && typeof input === "object" ? input as Record<string, unknown> : {};
    const rawTasks = Array.isArray(rawInput.tasks) ? rawInput.tasks : [];
    const teamName = typeof rawInput.team === "string" ? rawInput.team.trim() : "";
    const presetOf = (index: number) => {
        const rawTask = rawTasks[index] && typeof rawTasks[index] === "object" ? rawTasks[index] as Record<string, unknown> : {};
        return typeof rawTask.preset === "string" ? rawTask.preset.trim() : "";
    };
    const failDispatch = (note: string): NativeToolOutcome => {
        emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, error: { message: note } } });
        return { content: `工具调用失败：${note}`, error: note, fingerprint };
    };
    let teamPack: TeamPack | null = null;
    if (teamName || tasks.some((_, index) => presetOf(index))) {
        if (!teamName) return failDispatch("run_subagents 指定了 preset 却没有指定 team：preset 是团队包里的成员名，必须与 team（团队包名）一起传。");
        teamPack = await loadTeamPack(deps.workspacePath, teamName, emit);
        if (!teamPack) return failDispatch(`找不到团队包「${teamName}」：工作区 .agents/teams 下没有这个包，或包内没有可用成员。请确认团队包名称，或去掉 team 改用普通子任务分发。`);
        const missingPreset = tasks.map((_, index) => presetOf(index)).find((preset) => preset && !teamPack!.members.some((member) => member.id === preset || member.name === preset));
        if (missingPreset) return failDispatch(`团队包「${teamPack.name}」里没有成员「${missingPreset}」：现有成员为 ${teamPack.members.map((member) => `${member.name}（${member.id}）`).join("、")}。请改用现有成员，或去掉 preset。`);
    }
    const memberOf = (index: number): TeamMember | undefined => {
        const preset = presetOf(index);
        if (!teamPack || !preset) return undefined;
        return teamPack.members.find((member) => member.id === preset || member.name === preset);
    };
    const runOne = async (task: { name?: string; task: string }, index: number): Promise<SubagentTaskResult> => {
        const member = memberOf(index);
        const taskName = String(task.name || "").trim() || member?.name || `子任务 ${index + 1}`;
        emit("agent_log", { text: `子任务「${taskName}」开始执行` });
        // 子回合事件通道：正文只收集不转发（转发会污染父回合的消息流），工具活动转发给面板看，
        // 审批事件转发（子回合若触发已定稿强确认，用户得能应答），其余（agent_done/agent_error/用量）一律不转发，成败由汇总结果说话。
        const completedTexts: string[] = [];
        let toolCalls = 0;
        const childEmit: AgentEmit = (type, payload) => {
            if (type === "codex_approval" || type === "codex_approval_resolved") {
                emit(type, payload);
                return;
            }
            if (type !== "agent_event") return;
            const event = payload as { type?: string; item?: { type?: string; text?: string } };
            if (event.item?.type === "mcp_tool_call") {
                if (event.type === "item.started") toolCalls += 1;
                emit(type, payload);
                return;
            }
            if (event.type === "item.completed" && event.item?.type === "agent_message") completedTexts.push(String(event.item.text || ""));
        };
        // 命中成员时：用户消息 = 成员角色提示词 + guide + task，技能用成员声明的（没声明则沿用父回合）；无成员时与原有组装逐字节一致。
        const message = member ? [member.prompt, guide, task.task].filter((part) => part && part.trim()).join("\n\n") : guide ? `${guide}\n\n${task.task}` : task.task;
        const skillName = member?.skillName || gate.skillName;
        try {
            const result = await runNativeTurn(message, childEmit, deps, {
                ...(skillName ? { skillName } : {}),
                ...(gate.projectId ? { projectId: gate.projectId } : {}),
                ...(gate.signal ? { parentSignal: gate.signal } : {}),
                subagent: { ...(gate.conversationId ? { parentConversationId: gate.conversationId } : {}), parentTxnId: gate.txnId ?? "" },
            });
            const status: SubagentTaskResult["status"] = result.aborted ? "aborted" : result.error ? "error" : "done";
            const reply = completedTexts.at(-1) || (result.error ? result.error : "");
            emit("agent_log", { text: `子任务「${taskName}」结束：${status}` });
            return { name: taskName, ...(member ? { member: member.name } : {}), status, reply: reply.slice(0, SUBAGENT_REPLY_MAX), toolCalls };
        } catch (error) {
            // runNativeTurn 正常以 TurnResult 回报失败，不抛错；这里只兜底编程级异常，同样按单条 error 收尾不拖垮整批。
            emit("agent_log", { text: `子任务「${taskName}」结束：error` });
            return { name: taskName, ...(member ? { member: member.name } : {}), status: "error", reply: errorMessage(error).slice(0, SUBAGENT_REPLY_MAX), toolCalls };
        }
    };
    const settled = await Promise.allSettled(tasks.map((task, index) => runOne(task, index)));
    const results: SubagentTaskResult[] = settled.map((entry, index) => (entry.status === "fulfilled" ? entry.value : { name: String(tasks[index].name || "").trim() || `子任务 ${index + 1}`, status: "error", reply: errorMessage(entry.reason).slice(0, SUBAGENT_REPLY_MAX), toolCalls: 0 }));
    emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, result: { results } } });
    return { content: JSON.stringify({ results }), fingerprint };
}

/** 执行一次工具调用，广播工具活动事件，并返回回填给模型的结果文本。生成类工具先过付费确认关卡。 */
async function runNativeToolCall(call: NativeToolCall, emit: AgentEmit, deps: NativeDeps, gate: { conversationId?: string; signal?: AbortSignal; budget?: { caps: TurnBudgetCaps; counters: { toolSteps: number; generations: number } }; txnId?: string; skillName?: string; projectId?: string; subagent?: boolean } = {}): Promise<NativeToolOutcome> {
    const name = call.function.name;
    let input: unknown = {};
    try {
        input = JSON.parse(call.function.arguments || "{}");
    } catch {
        input = {};
    }
    const fingerprint = toolCallFingerprint(name, input);
    // 子回合工具边界硬拒：禁用集已从下发清单里剔除，这里再拦模型臆造/照旧调用的情况，不真执行、不算失败，只回说明让子代理改道。
    if (gate.subagent && SUBAGENT_DENIED_TOOLS.has(name)) {
        const note = name === "run_subagents"
            ? "子任务里不能再分发子任务（防嵌套）：请直接完成你被分到的这一件子任务，把结论写进回复。"
            : name === "ask_user"
                ? "子任务里不能向用户提问：拿不准的地方在回复里写明你的假设与不确定点，交父回合处理。"
                : `子任务里不能调用生成类工具（${name}）：把需要生成的内容与参数写进回复，由父回合走正常确认流程执行。`;
        emit("agent_event", { agent: "native", type: "item.started", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input } });
        emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, result: note } });
        return { content: note, fingerprint };
    }
    // 预算熔断（先检后增）：步数/生成次数超限不真执行，把说明作为工具结果回给模型收尾，成果不丢；生成次数在付费确认之前先查，避免为注定跳过的生成打扰用户。
    if (gate.budget) {
        const skipWithNote = (note: string): NativeToolOutcome => {
            emit("agent_event", { agent: "native", type: "item.started", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input } });
            emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, result: note } });
            return { content: note, fingerprint };
        };
        if (gate.budget.counters.toolSteps >= gate.budget.caps.toolSteps) return skipWithNote(`本轮工具步数已达上限 ${gate.budget.caps.toolSteps}，已跳过本次调用。请基于已有结果向用户收尾汇报，不要再调用工具。`);
        gate.budget.counters.toolSteps += 1;
        if (GENERATION_TOOL_NAMES.has(name) && gate.budget.counters.generations >= gate.budget.caps.generations) return skipWithNote(`本轮生成次数已达上限 ${gate.budget.caps.generations}，已跳过本次生成。请基于已有结果向用户收尾汇报。`);
    }
    // run_subagents 在回合内直办：分发要用到本回合的模型配置与上下文（技能/项目/停止信号），不经 session 的工具桥。
    if (name === "run_subagents") return executeRunSubagents(call, input, emit, deps, gate, fingerprint);
    // 已定稿强确认门排在生成审批之前：先护内容资产（删/覆盖定稿）再谈付费（生成），且此门独立于生成审批的模式与跳过开关。
    const finalizedSkip = await requestFinalizedApproval(call, input, emit, deps, gate.signal, fingerprint);
    if (finalizedSkip) return finalizedSkip;
    if (!deps.skipGenerationApproval && GENERATION_TOOL_NAMES.has(name) && !(gate.conversationId && generationApprovedConversations.has(gate.conversationId))) {
        let decision = "decline";
        try {
            decision = await requestNativeApproval(call, input, emit, gate.signal);
        } catch {
            decision = "decline";
        }
        if (decision === "acceptForSession" && gate.conversationId) generationApprovedConversations.add(gate.conversationId);
        if (decision !== "accept" && decision !== "acceptForSession") {
            const skipped = "用户未确认本次生成，已跳过。请勿重试这次生成，向用户说明情况并等待下一步指示。";
            emit("agent_event", { agent: "native", type: "item.started", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input } });
            emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, result: skipped } });
            return { content: skipped, fingerprint };
        }
    }
    if (gate.budget && GENERATION_TOOL_NAMES.has(name)) gate.budget.counters.generations += 1;
    emit("agent_event", { agent: "native", type: "item.started", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input } });
    try {
        const result = await deps.callTool(name, input);
        const resultImages = extractGenerationResultImages(name, result);
        emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, result } });
        return { content: typeof result === "string" ? result : JSON.stringify(result ?? null), fingerprint, ...(resultImages.length ? { images: resultImages } : {}) };
    } catch (error) {
        const message = errorMessage(error);
        // AG-2 最小事件透传：版本过期拒绝时记一条 agent_log（带计划时版本与当前版本），让面板与计划层可观测；
        // 计划状态机不动口径——本轮失败收尾仍按既有 settleBoundPlan 标记失败步，模型按工具结果里的重规划指引下一轮重出计划。
        if (isCanvasGuardError(error) && error.code === "CANVAS_VERSION_STALE") {
            emit("agent_log", { text: `画布版本已过期（计划基于 ${String(error.details.expectedVersion || "?")}，当前 ${String(error.details.currentVersion || "?")}），本批操作已拒绝、未写入节点；将基于最新画布状态重新规划。` });
        }
        emit("agent_event", { agent: "native", type: "item.completed", item: { type: "mcp_tool_call", id: call.id, tool: name, arguments: input, error: { message } } });
        return { content: `工具调用失败：${message}`, error: message, fingerprint };
    }
}

/** 流式请求失败且疑似不支持流式时，回退为非流式请求。 */
class StreamFallbackError extends Error {}

/** 上游 HTTP 失败（带状态码与响应摘要），供重试分类使用；message 与原先的报错文案一致。 */
class UpstreamHttpError extends Error {
    constructor(readonly status: number, readonly detail: string) {
        super(`模型服务请求失败（HTTP ${status}）${detail ? `：${detail}` : ""}`);
    }
}

/**
 * 把 native 回合的最终失败归类成宿主层错误码（只分明确的几类，其余返回 undefined 保持不给码）：
 * 上游 HTTP 401/403 → AUTH_REQUIRED、其余 HTTP 失败 → UPSTREAM_ERROR；空闲超时文案 → UPSTREAM_TIMEOUT；
 * fetch 网络层失败（undici 的 TypeError "fetch failed"）→ UPSTREAM_ERROR。
 */
function nativeTurnErrorCode(error: unknown): AgentErrorCode | undefined {
    if (error instanceof UpstreamHttpError) return error.status === 401 || error.status === 403 ? "AUTH_REQUIRED" : "UPSTREAM_ERROR";
    if (error instanceof Error && /连续 \d+ 秒没有任何响应/.test(error.message)) return "UPSTREAM_TIMEOUT";
    if (error instanceof TypeError && /fetch failed/i.test(error.message)) return "UPSTREAM_ERROR";
    return undefined;
}

/** 上游失败的退避间隔默认值：最多再试 2 次（数值已在变更说明中告知用户）。 */
const UPSTREAM_RETRY_DELAYS_MS = [1000, 3000];

/**
 * 判断上游失败是否值得重试：限流（余额/配额耗尽伪装的 429 除外）、网关与服务不可用、网络层错误。
 * 空闲超时不在此列（上游已挂起，重试只会让用户等更久）；参数/鉴权类错误重试也不会变好。
 */
function isRetryableUpstreamError(error: unknown): boolean {
    if (error instanceof UpstreamHttpError) {
        if (![429, 502, 503, 504].includes(error.status)) return false;
        return !/insufficient|quota|balance|余额|配额|欠费/i.test(error.detail);
    }
    return error instanceof TypeError;
}

/** 可被用户停止打断的等待。 */
function sleepWithAbort(ms: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(new Error("已被用户停止"));
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(new Error("已被用户停止"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

/**
 * 请求一次聊天补全，优先流式输出文本增量，不支持流式时自动回退。
 * 上游可重试失败（限流/5xx/网络抖动）且本轮尚未产出任何文本时，按退避间隔重试流式请求；
 * 已产出文本绝不重试（会重复输出、可能重复执行工具）；流式重试用尽后仍走一次非流式回退。
 */
async function requestChatCompletion(config: NativeModelConfig, messages: NativeMessage[], onDelta: (text: string) => void, signal: AbortSignal, idleTimeoutMs?: number, retryDelaysMs: number[] = UPSTREAM_RETRY_DELAYS_MS, onRetry?: (attempt: number, error: unknown) => void, onAttempt?: () => void, onReasoningDelta?: (text: string) => void, tools?: unknown[]) {
    let emitted = false;
    const trackingDelta = (text: string) => {
        if (text) emitted = true;
        onDelta(text);
    };
    // 思考增量同样算「已产出」：已经流出思考内容后再重试会重复输出，与正文同规则处理。
    const trackingReasoningDelta = (text: string) => {
        if (text) emitted = true;
        onReasoningDelta?.(text);
    };
    for (let attempt = 0; ; attempt++) {
        try {
            onAttempt?.();
            return await postChatCompletion(config, messages, true, trackingDelta, signal, idleTimeoutMs, trackingReasoningDelta, tools);
        } catch (error) {
            if (error instanceof TurnBudgetError) throw error;
            if (error instanceof StreamFallbackError && !signal.aborted) {
                onAttempt?.();
                return postChatCompletion(config, messages, false, trackingDelta, signal, idleTimeoutMs, trackingReasoningDelta, tools);
            }
            if (emitted || signal.aborted || !isRetryableUpstreamError(error)) throw error;
            if (attempt >= retryDelaysMs.length) {
                onAttempt?.();
                return postChatCompletion(config, messages, false, trackingDelta, signal, idleTimeoutMs, trackingReasoningDelta, tools);
            }
            onRetry?.(attempt + 1, error);
            await sleepWithAbort(retryDelaysMs[attempt] + Math.floor(Math.random() * 500), signal);
        }
    }
}

/** 模型服务返回的 token 用量；服务不给 usage 时为 null。cached/reasoning 来自 usage 的 details 子字段，服务不给时为 null。 */
type NativeUsage = { promptTokens: number | null; completionTokens: number | null; cachedTokens: number | null; reasoningTokens: number | null };

/** 上游 usage 原始形状（OpenAI 兼容）。 */
type RawUsage = { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; completion_tokens_details?: { reasoning_tokens?: number } };

/** 把 OpenAI 形状的 usage 字段转成内部记录；两个主字段都没有时返回 null。 */
function toNativeUsage(usage: RawUsage | undefined): NativeUsage | null {
    if (!usage || (typeof usage.prompt_tokens !== "number" && typeof usage.completion_tokens !== "number")) return null;
    return {
        promptTokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : null,
        completionTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : null,
        cachedTokens: typeof usage.prompt_tokens_details?.cached_tokens === "number" ? usage.prompt_tokens_details.cached_tokens : null,
        reasoningTokens: typeof usage.completion_tokens_details?.reasoning_tokens === "number" ? usage.completion_tokens_details.reasoning_tokens : null,
    };
}

/**
 * 在用户停止信号之上叠一层空闲超时：poke() 表示刚收到数据、重置计时；
 * 连续 UPSTREAM_IDLE_TIMEOUT_MS 无数据则自动中断，并用 timedOut() 与用户手动停止区分。
 */
function createIdleAbort(upstream: AbortSignal, idleTimeoutMs: number) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const onUpstreamAbort = () => controller.abort();
    if (upstream.aborted) controller.abort();
    else upstream.addEventListener("abort", onUpstreamAbort, { once: true });
    const poke = () => {
        if (controller.signal.aborted) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, idleTimeoutMs);
        timer.unref?.();
    };
    poke();
    return {
        signal: controller.signal,
        poke,
        timedOut: () => timedOut,
        dispose: () => {
            if (timer) clearTimeout(timer);
            upstream.removeEventListener("abort", onUpstreamAbort);
        },
    };
}

/** 与网页端 buildApiUrl 同规则：渠道地址未以 /v1 结尾时补上，避免只填域名时请求落到站点首页而非 API。 */
export function normalizeChatBaseUrl(baseUrl: string) {
    const trimmed = baseUrl.trim().replace(/\/+$/, "");
    return trimmed.toLowerCase().endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

/** 本轮实际请求的聊天补全地址（不含密钥），用于日志与报错定位。 */
function chatCompletionsUrl(config: NativeModelConfig) {
    return `${normalizeChatBaseUrl(config.baseUrl)}/chat/completions`;
}

/** 拉取模型列表的超时（毫秒）：浏览器直连会被跨域/Cloudflare 挡住时改由本地 Agent 代拉，15 秒无结果即报错，不无限等。 */
const MODELS_FETCH_TIMEOUT_MS = 15_000;

/**
 * 用给定 Key 向 {baseUrl}/models 拉取该 Key 可见的全部模型 ID（排序后返回）。
 * 供面板在浏览器直连失败时经本地 Agent 代拉；上游非 2xx 或返回非 JSON 时抛带状态码的可读错误。
 */
export async function listUpstreamModels(baseUrl: string, apiKey: string): Promise<string[]> {
    let response: Response;
    try {
        response = await fetch(`${normalizeChatBaseUrl(baseUrl)}/models`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS) });
    } catch (error) {
        throw new Error(`拉取模型列表失败：连接模型服务出错（${errorMessage(error)}）`);
    }
    const raw = await response.text().catch(() => "");
    if (!response.ok) {
        let detail = "";
        try {
            const parsed = JSON.parse(raw) as { error?: { message?: string }; message?: string };
            detail = parsed.error?.message || parsed.message || "";
        } catch { /* 非 JSON 错误体只报状态码 */ }
        throw new Error(`拉取模型列表失败：模型服务返回 HTTP ${response.status}${detail ? `（${detail}）` : ""}，请确认 Key 有效且渠道地址正确`);
    }
    let data: Array<{ id?: string }> = [];
    try {
        data = (JSON.parse(raw) as { data?: Array<{ id?: string }> }).data || [];
    } catch {
        throw new Error("拉取模型列表失败：模型服务返回的不是 JSON（多半是渠道地址不对或被站点拦截页顶替）");
    }
    return data.map((model) => model.id).filter((id): id is string => Boolean(id)).sort((a, b) => a.localeCompare(b));
}

/** 向 {baseUrl}/chat/completions 发送一次请求并解析回复；上游长时间无响应时中断并给出可读原因，不再无限等待。 */
async function postChatCompletion(config: NativeModelConfig, messages: NativeMessage[], stream: boolean, onDelta: (text: string) => void, signal: AbortSignal, idleTimeoutMs = UPSTREAM_IDLE_TIMEOUT_MS, onReasoningDelta?: (text: string) => void, tools?: unknown[]) {
    const idle = createIdleAbort(signal, idleTimeoutMs);
    const url = chatCompletionsUrl(config);
    try {
        const response = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
            body: JSON.stringify({ model: config.model, messages, tools: tools ?? nativeTools(), stream, ...(stream ? { stream_options: { include_usage: true } } : {}) }),
            signal: idle.signal,
        });
        if (!response.ok) {
            const detail = (await response.text().catch(() => "")).slice(0, 300);
            if (stream && [400, 404, 405, 415, 422].includes(response.status)) throw new StreamFallbackError();
            throw new UpstreamHttpError(response.status, detail);
        }
        if (stream && response.headers.get("content-type")?.includes("text/event-stream") && response.body) {
            return await readStreamingCompletion(response.body, onDelta, idle.poke, onReasoningDelta);
        }
        let data: { choices?: Array<{ message?: { content?: string | null; reasoning_content?: string | null; tool_calls?: NativeToolCall[] } }>; usage?: RawUsage };
        try {
            data = (await response.json()) as typeof data;
        } catch {
            throw new Error(`模型服务返回的不是 JSON（HTTP ${response.status}），多半是渠道地址不对：本次请求 ${url}，渠道地址应以 /v1 结尾`);
        }
        const message = data.choices?.[0]?.message;
        const content = message?.content || "";
        const reasoning = message?.reasoning_content || "";
        if (reasoning) onReasoningDelta?.(reasoning);
        if (content) onDelta(content);
        return { content, toolCalls: message?.tool_calls || [], usage: toNativeUsage(data.usage), reasoning };
    } catch (error) {
        if (idle.timedOut()) {
            throw new Error(`模型服务连续 ${Math.round(idleTimeoutMs / 1000)} 秒没有任何响应，已中断本次请求；请检查网络与模型配置（例如纯文本模型收到图片输入时，上游可能直接不响应）`);
        }
        throw error;
    } finally {
        idle.dispose();
    }
}

/** 解析 SSE 流式补全，累积文本增量、思考增量与分片到达的工具调用；每收到一块数据回调 onChunk 以重置空闲超时。 */
async function readStreamingCompletion(body: ReadableStream<Uint8Array>, onDelta: (text: string) => void, onChunk?: () => void, onReasoningDelta?: (text: string) => void) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let reasoning = "";
    let usage: NativeUsage | null = null;
    const toolCalls = new Map<number, NativeToolCall>();
    const consume = (line: string) => {
        if (!line.startsWith("data:")) return;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") return;
        let chunk: { choices?: Array<{ delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }>; usage?: RawUsage };
        try {
            chunk = JSON.parse(data);
        } catch {
            return;
        }
        if (chunk.usage) usage = toNativeUsage(chunk.usage) ?? usage;
        const delta = chunk.choices?.[0]?.delta;
        if (!delta) return;
        // 思考字段各家命名不一：DeepSeek 系用 reasoning_content，另一些网关用 reasoning，两者都收。
        const reasoningDelta = typeof delta.reasoning_content === "string" ? delta.reasoning_content : typeof delta.reasoning === "string" ? delta.reasoning : "";
        if (reasoningDelta) {
            reasoning += reasoningDelta;
            onReasoningDelta?.(reasoningDelta);
        }
        if (delta.content) {
            content += delta.content;
            onDelta(delta.content);
        }
        for (const part of delta.tool_calls || []) {
            const index = part.index ?? 0;
            const current = toolCalls.get(index) || { id: "", type: "function" as const, function: { name: "", arguments: "" } };
            if (part.id) current.id = part.id;
            if (part.function?.name) current.function.name += part.function.name;
            if (part.function?.arguments) current.function.arguments += part.function.arguments;
            toolCalls.set(index, current);
        }
    };
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        onChunk?.();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        lines.forEach(consume);
    }
    if (buffer) consume(buffer);
    const calls = [...toolCalls.values()].filter((call) => call.function.name);
    calls.forEach((call, index) => {
        if (!call.id) call.id = `native-tool-${index}`;
    });
    return { content, toolCalls: calls, usage, reasoning };
}
