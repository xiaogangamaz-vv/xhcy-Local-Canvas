import type { CanvasSnapshot } from "../canvas/types.js";
import type { AgentIntent } from "../canvas/tool-catalog.js";
import type { NativeMessage } from "./native-history.js";

/**
 * 意图分类（AG-1 WP1.1，设计方案 4.1）：原生运行时每轮入口先把用户这句话归到五类意图之一，
 * 供工具子集组装（AG-3 的 toolsForIntent）与计划层（create 才出计划卡）消费。
 * 两条通道：确定性规则快速通道先行（明确的操作类短指令、明确节点引用、已注册工作流关键词——
 * 高精度才命中，含糊一律不猜、落到模型通道）；模型通道用一次无工具的结构化小调用补齐其余。
 * 两条都给不出可信结果（模型失败/解析失败/置信度低于阈值）时返回 intent=null 并标 needsConfirmation，
 * 由回合入口走 ask_user 请用户点选，仍拿不到就回退全量工具、不带意图继续（行为与未分类时一致）。
 */

/** 意图置信度阈值：低于此值的分类结果不采信，转 ask_user 确认。经 NativeDeps.intentThreshold 可覆盖（测试/调参用）。 */
export const INTENT_CONFIDENCE_THRESHOLD = 0.6;

/** 一次分类的结果：intent 为 null 表示本轮不带意图（回退全量）；needsConfirmation 表示回合入口应先向用户确认。 */
export type IntentClassification = {
    intent: AgentIntent | null;
    /** 命中的目标节点 id（只保留快照里真实存在的）；规则与模型两条通道同口径。 */
    targets: string[];
    /** 0..1；规则命中按通道固定值，模型通道取模型自报并钳制。 */
    confidence: number;
    source: "rules" | "model" | "fallback";
    /** true 时回合入口应走 ask_user 让用户点选意图（分类失败或低置信度）。 */
    needsConfirmation: boolean;
    /** 人话说明（落日志/审计用）：命中了什么规则、模型为何低置信度等。 */
    reason: string;
};

const INTENTS: readonly AgentIntent[] = ["operate", "create", "pipeline", "edit", "ask"];

/** 已注册工作流的触发关键词：命中即 pipeline（L1 已注册的工作流名/别名；新增工作流时在此登记）。 */
export const REGISTERED_WORKFLOW_KEYWORDS: readonly string[] = ["图案提取", "提取图案", "批量套图", "配音批处理", "抠图提取"];

/** 指代词：出现且画布有选区/焦点时，目标默认指向选区/焦点节点。 */
const REFERENCE_WORDS = ["这个", "这张", "这幅", "它", "选中的", "刚才那", "上面那"];

/** 即时操作动词：移动/缩放/选择类——一步到位的操作，不需要规划也不该触发生成。 */
const OPERATE_VERBS = ["移到", "移动", "挪到", "挪一下", "放大", "缩小", "删除", "删掉", "选中", "选择", "连接", "连起来", "对齐", "居中", "放到", "摆到"];

/** 迭代修改信号：在既有产物上改——改/换/调 + 程度补语（再亮一点之类）。 */
const EDIT_PATTERNS: readonly RegExp[] = [/改成/, /换成/, /换个/, /调整/, /再[亮暗大明小一点]{1,3}点/, /亮一点|暗一点|大一点|小一点/];

/** 方向补语（往左/往右挪）：单独出现时算弱修改信号；与操作动词同现时是移动节点的说法（「把选中的节点往左移」），归 operate 不构成混合信号。 */
const EDIT_DIRECTION_PATTERNS: readonly RegExp[] = [/往[左右上下]/, /挪[左右上下]/];

/** 创作信号：从无到有地做新内容（成套/单张都算），与「在既有节点上生成」的区别靠模型通道兜底，规则只认强信号。 */
const CREATE_PATTERNS: readonly RegExp[] = [/做一套/, /一套/, /生成一张/, /画一张/, /画一幅/, /帮我画/, /设计一套/, /做一组/, /出图/, /生成主图/, /做详情页/, /做主图/];

/** 咨询信号：问句外形且不带动词诉求时才是 ask；带诉求的问句（「怎么把图放大」）不走这里、落模型通道判。 */
const QUESTION_STARTERS = ["什么", "为什么", "怎么", "如何", "是否", "能不能", "可以吗", "介绍", "解释", "区别", "哪些"];

/** 从快照里解析目标节点：引号/书名号里写明的标题逐字匹配节点标题；指代词命中时带上选区/焦点。 */
export function resolveTargetNodes(prompt: string, snapshot: CanvasSnapshot | null): string[] {
    if (!snapshot) return [];
    const nodes = snapshot.nodes || [];
    const targets: string[] = [];
    const push = (id: string) => {
        if (id && !targets.includes(id)) targets.push(id);
    };
    for (const match of prompt.matchAll(/[「『《]([^」』》]{1,60})[」』》]/g)) {
        const title = match[1].trim();
        const node = nodes.find((item) => (item.title || "").trim() === title);
        if (node) push(node.id);
    }
    if (REFERENCE_WORDS.some((word) => prompt.includes(word))) {
        for (const id of snapshot.selectedNodeIds || []) push(id);
        for (const id of snapshot.focusNodeIds || []) push(id);
    }
    const known = new Set(nodes.map((node) => node.id));
    return targets.filter((id) => known.has(id));
}

function hit(text: string, patterns: readonly RegExp[]): boolean {
    return patterns.some((pattern) => pattern.test(text));
}

/**
 * 规则快速通道（纯函数）：只认高精度信号，命中返回分类、含糊返回 null 交模型通道。
 * 判定顺序体现优先级：工作流关键词（最具体）→ 操作短指令 → 修改信号 → 创作强信号 → 纯问句。
 * 多个类别同时出现强信号（如「把主图换成新的，再做一套详情页」）时不猜，返回 null。
 */
export function classifyIntentByRules(prompt: string, snapshot: CanvasSnapshot | null): IntentClassification | null {
    const text = prompt.replace(/\s+/g, " ").trim();
    if (!text) return null;
    const targets = resolveTargetNodes(text, snapshot);
    const workflow = REGISTERED_WORKFLOW_KEYWORDS.find((keyword) => text.includes(keyword));
    if (workflow) return { intent: "pipeline", targets, confidence: 0.9, source: "rules", needsConfirmation: false, reason: `命中已注册工作流关键词「${workflow}」` };

    const isOperate = OPERATE_VERBS.some((verb) => text.includes(verb));
    const isStrongEdit = hit(text, EDIT_PATTERNS);
    const isEdit = isStrongEdit || hit(text, EDIT_DIRECTION_PATTERNS);
    const isCreate = hit(text, CREATE_PATTERNS);
    // 强信号互斥检查：两个以上类别同时命中说明这句话是混合要求，规则不拍板（方向补语是弱信号，不计入互斥）。
    const strongCount = [isOperate, isStrongEdit, isCreate].filter(Boolean).length;
    if (strongCount > 1) return null;
    if (isOperate && text.length <= 40) return { intent: "operate", targets, confidence: 0.85, source: "rules", needsConfirmation: false, reason: "命中即时操作动词且为短指令" };
    if (isEdit && (targets.length > 0 || snapshot?.selectedNodeIds?.length)) return { intent: "edit", targets, confidence: 0.8, source: "rules", needsConfirmation: false, reason: "命中迭代修改信号且有明确目标（引用标题/选区）" };
    if (isCreate) return { intent: "create", targets, confidence: 0.85, source: "rules", needsConfirmation: false, reason: "命中创作强信号（成套/新作）" };
    const questionLike = /[？?]\s*$/.test(text) || QUESTION_STARTERS.some((word) => text.startsWith(word));
    if (questionLike && !isOperate && !isEdit && !isCreate) return { intent: "ask", targets, confidence: 0.85, source: "rules", needsConfirmation: false, reason: "纯问句且无动作诉求" };
    return null;
}

/** 分类器系统提示：只许输出一个 JSON 对象，五类定义与画布产品的口径对齐（设计方案 4.1）。 */
export const INTENT_CLASSIFIER_SYSTEM_PROMPT = [
    "你是一个意图分类器。只输出一个 JSON 对象，不要输出任何其他文字、不要用代码块包裹。",
    "把用户这句话归到以下五类之一，并给出你认为的目标画布节点 id 与置信度：",
    '- operate：即时操作——移动/缩放/删除/选中/连接/对齐已有节点，一步到位，不生成新内容。',
    '- create：创作任务——从无到有做新内容（生成图片/视频/音频/文本、做成套图、写文案），需要先拆解计划。',
    '- pipeline：命中已注册的固定流水线（图案提取、批量套图、配音批处理这类有固定阶段的工作流）。',
    '- edit：迭代修改——在已有产物上改（换风格、改内容、往左挪、再亮一点），目标是既有节点。',
    '- ask：咨询/闲聊——只是问问题，不需要动画面布。',
    '输出形状：{"intent":"operate|create|pipeline|edit|ask","targets":["节点id"],"confidence":0到1的小数}。',
    "targets 只能填画布摘要里真实存在的节点 id；没有明确目标就给空数组。拿不准时把 confidence 给低（低于 0.6），不要硬猜。",
].join("\n");

/** 解析模型通道的原始回复为分类结果：剥代码块、取第一个 JSON 对象、校验枚举、targets 只留快照里存在的、confidence 钳制 0..1。形状不对抛错，由编排层按分类失败处理。 */
export function parseIntentClassification(raw: string, snapshot: CanvasSnapshot | null): { intent: AgentIntent; targets: string[]; confidence: number } {
    const cleaned = raw.replace(/```(?:json)?/gi, " ").trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("分类器未返回 JSON");
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as { intent?: unknown; targets?: unknown; confidence?: unknown };
    if (typeof parsed.intent !== "string" || !(INTENTS as readonly string[]).includes(parsed.intent)) throw new Error(`分类器返回了未知意图：${String(parsed.intent)}`);
    const known = new Set((snapshot?.nodes || []).map((node) => node.id));
    const targets = Array.isArray(parsed.targets) ? parsed.targets.map((id) => String(id)).filter((id) => known.has(id)) : [];
    const confidence = typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence) ? Math.min(1, Math.max(0, parsed.confidence)) : 0;
    return { intent: parsed.intent as AgentIntent, targets, confidence };
}

/** 模型通道的一次补全函数（由回合入口以现有会话模型通道实现注入，测试可回放固定回复）。 */
export type IntentChatFn = (messages: NativeMessage[]) => Promise<string>;

/**
 * 意图分类编排：规则先行 → 模型兜底 → 失败/低置信度标 needsConfirmation（intent 置 null，回合入口走 ask_user）。
 * chat 抛错、回复不可解析、低置信度三种情况同口径：不猜、不阻塞，标确认后由入口决定（确认也拿不到就回退全量）。
 */
export async function classifyTurnIntent(input: { prompt: string; snapshot: CanvasSnapshot | null; canvasSummary?: string | null; chat: IntentChatFn; threshold?: number }): Promise<IntentClassification> {
    const threshold = input.threshold ?? INTENT_CONFIDENCE_THRESHOLD;
    const ruled = classifyIntentByRules(input.prompt, input.snapshot);
    if (ruled) return ruled;
    let raw: string;
    try {
        raw = await input.chat([
            { role: "system", content: INTENT_CLASSIFIER_SYSTEM_PROMPT },
            { role: "user", content: `${input.canvasSummary ? `当前画布结构摘要：\n${input.canvasSummary}\n\n` : ""}用户这句话：${input.prompt}` },
        ]);
    } catch (error) {
        return { intent: null, targets: [], confidence: 0, source: "fallback", needsConfirmation: true, reason: `分类模型调用失败：${error instanceof Error ? error.message : String(error)}` };
    }
    try {
        const parsed = parseIntentClassification(raw, input.snapshot);
        if (parsed.confidence < threshold) {
            return { intent: null, targets: parsed.targets, confidence: parsed.confidence, source: "model", needsConfirmation: true, reason: `分类置信度 ${parsed.confidence} 低于阈值 ${threshold}（模型倾向 ${parsed.intent}）` };
        }
        return { intent: parsed.intent, targets: parsed.targets, confidence: parsed.confidence, source: "model", needsConfirmation: false, reason: "模型分类" };
    } catch (error) {
        return { intent: null, targets: [], confidence: 0, source: "fallback", needsConfirmation: true, reason: `分类结果不可解析：${error instanceof Error ? error.message : String(error)}` };
    }
}

/** ask_user 确认卡的选项（id 即意图枚举）：分类拿不准时让用户点选，文案与五类定义一致。 */
export const INTENT_CONFIRM_OPTIONS: Array<{ id: AgentIntent; label: string; description: string }> = [
    { id: "operate", label: "直接操作画布", description: "移动/删除/选中/连接已有节点，一步到位" },
    { id: "create", label: "创作新内容", description: "生成图片/视频/文案等新内容，先出计划再执行" },
    { id: "edit", label: "修改已有内容", description: "在已有节点上改（换风格、调位置、改内容）" },
    { id: "pipeline", label: "跑固定流水线", description: "图案提取、批量套图这类有固定阶段的工作流" },
    { id: "ask", label: "只是问问", description: "咨询问题，不动画布" },
];

/** 从 ask_user 的 answered 结果里取用户点选的意图；形状不对/没选/选了未知 id 时返回 null。 */
export function intentFromAskOutcome(outcome: unknown): AgentIntent | null {
    if (!outcome || typeof outcome !== "object") return null;
    const record = outcome as { status?: unknown; selected?: unknown };
    if (record.status !== "answered" || !Array.isArray(record.selected)) return null;
    const first = String(record.selected[0] || "");
    return (INTENTS as readonly string[]).includes(first) ? (first as AgentIntent) : null;
}
