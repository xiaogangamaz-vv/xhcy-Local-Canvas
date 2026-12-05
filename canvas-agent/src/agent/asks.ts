import crypto from "node:crypto";

/**
 * ask_user 的服务端登记表与校验（语义对齐 ComfyReel bot_asks，字段用本仓的 camelCase 契约）：
 * 工具被调用时登记一条 pending ask 并原地等待面板应答，应答 / 超时 / 取消三态收尾。
 *
 * 等待上限 ASK_TIMEOUT_MS = 540 秒（与 ComfyReel 的 ASK_TIMEOUT_S 一致）：给用户留足读题作答的时间，
 * 超时按「未作答」收尾（expired），模型应据此保守行事，不要替用户拍板。各通道的工具超时都刻意大于它、
 * 不会先于它掐断等待：Codex 的 MCP tool_timeout_sec=600、Claude 的 MCP_TOOL_TIMEOUT=600000ms、
 * MCP stdio 桥的本地 HTTP fetch 超时 600 秒。
 */
export const ASK_TIMEOUT_MS = 540_000;
/** 单问与多问每题的选项数上限（与 ComfyReel 的 _MAX_OPTIONS 一致）。 */
export const MAX_ASK_OPTIONS = 12;
/** 多问形状的问题数上限（与 ComfyReel 的 MAX_QUESTIONS 一致）。 */
export const MAX_ASK_QUESTIONS = 8;

export type AskOption = { id: string; label: string; description?: string };
export type AskQuestion = { id: string; prompt: string; options: AskOption[]; maxSelections: number; allowOther: boolean; required: boolean };
export type AskSpec =
    | { prompt: string; options: AskOption[]; minSelections: number; maxSelections: number; allowOther: boolean }
    | { prompt: string; questions: AskQuestion[] };
export type AskAnswer = { selected: string[]; otherText: string };
export type AskOutcome =
    | ({ status: "answered" } & AskAnswer)
    | { status: "answered"; answers: Record<string, AskAnswer> }
    | { status: "expired" }
    | { status: "cancelled" };

/** 对外（SSE hello / agent_ask 事件）展示的 pending ask 形状，不含等待兑现细节。 */
export type PendingAskView = { askId: string; conversationId?: string; spec: AskSpec };

type PendingAsk = PendingAskView & { resolve: (outcome: AskOutcome) => void; timer: ReturnType<typeof setTimeout> };

const pendingAsks = new Map<string, PendingAsk>();

function recordOf(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function textOf(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

/** 归一选项列表：label 必填，id 缺省按 o1、o2… 补齐，重复 id 直接报错让模型修正。 */
function normalizeOptions(raw: unknown, where: string): AskOption[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw new Error(`${where}options 必须是数组`);
    if (raw.length > MAX_ASK_OPTIONS) throw new Error(`${where}options 最多 ${MAX_ASK_OPTIONS} 个，当前 ${raw.length} 个，请精简后重试`);
    const seen = new Set<string>();
    return raw.map((item, index) => {
        const option = recordOf(item);
        const label = textOf(option.label);
        if (!label) throw new Error(`${where}options[${index}] 缺少 label`);
        const id = textOf(option.id) || `o${index + 1}`;
        if (seen.has(id)) throw new Error(`${where}选项 id 重复：${id}`);
        seen.add(id);
        const description = textOf(option.description);
        return { id, label, ...(description ? { description } : {}) };
    });
}

/** 归一 maxSelections：缺省 1，合法范围 1..max(选项数, 1)。 */
function selectionCap(raw: unknown, optionsCount: number, where: string): number {
    const cap = Math.max(optionsCount, 1);
    const max = raw === undefined ? 1 : Number(raw);
    if (!Number.isInteger(max) || max < 1 || max > cap) throw new Error(`${where}maxSelections 必须是 1..${cap} 之间的整数`);
    return max;
}

/** 识别「看起来是一个问题对象」的字段：模型常把题面写在 question 里、或用 title 起头。 */
const QUESTION_HINT_FIELDS = ["prompt", "question", "title", "options"] as const;

function isQuestionLike(value: unknown): value is Record<string, unknown> {
    const record = recordOf(value);
    return QUESTION_HINT_FIELDS.some((key) => record[key] !== undefined);
}

/** 题面别名归一：prompt 缺失/为空时用 question 字段顶上（title 只是标题，不当题面，避免把标题误当问题）。 */
function aliasQuestionPrompt(question: Record<string, unknown>): Record<string, unknown> {
    if (textOf(question.prompt) || !textOf(question.question)) return question;
    return { ...question, prompt: question.question };
}

/**
 * 入参形状归一（纯函数，只修形状、不放宽任何实质约束；归一后仍走 validateAskSpec 的全套校验）：
 * 模型常见的三种传错形状——(1) 整个入参被序列化成 JSON 字符串（解析失败时原样返回，
 * 由后续校验按原错误口径拒绝）；(2) questions 传了单个问题对象而非数组，包成单元素数组；
 * (3) 入参本身就是单个问题对象（没有 questions、题面写在 question 里），整体视作一题。
 * 另：questions 数组里的每一题同样做 question → prompt 别名（模型常把数组题的题面也写在
 * question 里；不别名的话该题会被 prompt 必填拒掉，容忍层等于没覆盖这种形态）。
 * 有顶层 prompt 的是标准单问形状，不动。
 */
export function normalizeAskInput(rawInput: unknown): unknown {
    let input = rawInput;
    if (typeof input === "string") {
        try {
            input = JSON.parse(input);
        } catch {
            return rawInput;
        }
    }
    const record = recordOf(input);
    if (!Object.keys(record).length) return input;
    if (record.questions !== undefined) {
        if (Array.isArray(record.questions)) {
            return { ...record, questions: record.questions.map((item) => (item && typeof item === "object" && !Array.isArray(item) ? aliasQuestionPrompt(item as Record<string, unknown>) : item)) };
        }
        if (!isQuestionLike(record.questions)) return input;
        return { ...record, questions: [aliasQuestionPrompt(recordOf(record.questions))] };
    }
    if (!textOf(record.prompt) && (record.question !== undefined || record.title !== undefined)) return { questions: [aliasQuestionPrompt(record)] };
    return input;
}

/**
 * 校验并归一模型给出的提问 spec（单问 / 多问两形状）：非法时抛带可读原因的 Error，
 * 由工具层按工具级错误回给模型修正，不终止回合。校验前先过 normalizeAskInput 修掉
 * 模型常见的传参形状错误，实质约束（题数 1..8、逐题字段）一律不放宽。
 */
export function validateAskSpec(rawInput: unknown): AskSpec {
    const input = recordOf(normalizeAskInput(rawInput));
    if (input.questions !== undefined) {
        if (!Array.isArray(input.questions) || input.questions.length < 1 || input.questions.length > MAX_ASK_QUESTIONS) {
            throw new Error(`questions 必须是 1..${MAX_ASK_QUESTIONS} 个问题的数组`);
        }
        const seen = new Set<string>();
        const questions = input.questions.map((item, index) => {
            const where = `questions[${index}]：`;
            const raw = recordOf(item);
            const prompt = textOf(raw.prompt);
            if (!prompt) throw new Error(`${where}prompt 必填`);
            const id = textOf(raw.id) || `q${index + 1}`;
            if (seen.has(id)) throw new Error(`问题 id 重复：${id}`);
            seen.add(id);
            const options = normalizeOptions(raw.options, where);
            const allowOther = raw.allowOther === true;
            if (!options.length && !allowOther) throw new Error(`${where}至少需要一个选项，或开启 allowOther 让用户自由填写`);
            return { id, prompt, options, maxSelections: selectionCap(raw.maxSelections, options.length, where), allowOther, required: raw.required === true };
        });
        return { prompt: textOf(input.prompt), questions };
    }
    const prompt = textOf(input.prompt);
    if (!prompt) throw new Error("prompt 必填：请写明要问用户的问题");
    const options = normalizeOptions(input.options, "");
    if (options.length < 2) throw new Error(`单问需要 2..${MAX_ASK_OPTIONS} 个选项（当前 ${options.length} 个）；只想让用户自由填写时，请改用 questions 多问形状并为该题开启 allowOther`);
    const maxSelections = selectionCap(input.maxSelections, options.length, "");
    const minSelections = input.minSelections === undefined ? 1 : Number(input.minSelections);
    if (!Number.isInteger(minSelections) || minSelections < 0 || minSelections > maxSelections) throw new Error(`minSelections 必须是 0..${maxSelections} 之间的整数`);
    return { prompt, options, minSelections, maxSelections, allowOther: input.allowOther === true };
}

/** 校验一题的应答：未知选项、超选、不许自由填写却填了、低于最少选择数都抛错（卡片保留可改）。 */
function checkChoice(options: AskOption[], maxSelections: number, allowOther: boolean, minimum: number, rawSelected: unknown, rawOther: unknown, where: string): AskAnswer {
    const selected = Array.isArray(rawSelected) ? rawSelected.map((item) => String(item)) : [];
    const otherText = typeof rawOther === "string" ? rawOther.trim() : "";
    const validIds = new Set(options.map((option) => option.id));
    const unknown = selected.filter((id) => !validIds.has(id));
    if (unknown.length) throw new Error(`${where}未知选项：${unknown.join("、")}`);
    if (new Set(selected).size !== selected.length) throw new Error(`${where}选择里有重复项`);
    if (selected.length > maxSelections) throw new Error(`${where}最多选 ${maxSelections} 项，当前选了 ${selected.length} 项`);
    if (otherText && !allowOther) throw new Error(`${where}本题不允许自由填写`);
    if (selected.length < minimum && !(otherText && allowOther)) throw new Error(`${where}至少需要选择 ${minimum} 项`);
    return { selected, otherText };
}

/** 校验面板回传的应答并组装 answered 结果；多问按题逐个校验（required 题的最少选择数为 1，其余为 0）。 */
export function parseAskAnswer(spec: AskSpec, body: unknown): AskOutcome {
    const input = recordOf(body);
    if ("questions" in spec) {
        const rawAnswers = recordOf(input.answers);
        const answers: Record<string, AskAnswer> = {};
        for (const question of spec.questions) {
            const raw = recordOf(rawAnswers[question.id]);
            answers[question.id] = checkChoice(question.options, question.maxSelections, question.allowOther, question.required ? 1 : 0, raw.selected, raw.otherText, `问题「${question.prompt}」：`);
        }
        return { status: "answered", answers };
    }
    return { status: "answered", ...checkChoice(spec.options, spec.maxSelections, spec.allowOther, spec.minSelections, input.selected, input.otherText, "") };
}

function settle(ask: PendingAsk, outcome: AskOutcome): boolean {
    if (!pendingAsks.has(ask.askId)) return false;
    pendingAsks.delete(ask.askId);
    clearTimeout(ask.timer);
    ask.resolve(outcome);
    return true;
}

/**
 * 登记一条 pending ask 并返回等待句柄：超时（缺省 ASK_TIMEOUT_MS，测试可注入更短值）自动按 expired 收尾。
 * conversationId 可知时登记归属，供回合结束时按会话批量取消；归属不明时留空，不会被任何会话钩子误杀。
 */
export function createPendingAsk(spec: AskSpec, options: { conversationId?: string; timeoutMs?: number } = {}): { askId: string; outcome: Promise<AskOutcome> } {
    const askId = crypto.randomUUID();
    let resolve!: (outcome: AskOutcome) => void;
    const outcome = new Promise<AskOutcome>((done) => {
        resolve = done;
    });
    const ask: PendingAsk = {
        askId,
        ...(options.conversationId ? { conversationId: options.conversationId } : {}),
        spec,
        resolve,
        timer: setTimeout(() => settle(ask, { status: "expired" }), options.timeoutMs ?? ASK_TIMEOUT_MS),
    };
    ask.timer.unref?.();
    pendingAsks.set(askId, ask);
    return { askId, outcome };
}

export function hasPendingAsk(askId: string): boolean {
    return pendingAsks.has(askId);
}

/** 兑现一条应答：应答非法时抛错且 pending 保留（用户可改后重交）；ask 不存在返回 false。 */
export function answerPendingAsk(askId: string, body: unknown): boolean {
    const ask = pendingAsks.get(askId);
    if (!ask) return false;
    return settle(ask, parseAskAnswer(ask.spec, body));
}

/** 用户在卡上跳过/取消：按 cancelled 收尾。 */
export function cancelPendingAsk(askId: string): boolean {
    const ask = pendingAsks.get(askId);
    return ask ? settle(ask, { status: "cancelled" }) : false;
}

/** 回合结束/被中断时批量取消该会话名下未答的提问，返回取消条数；无归属的 ask 不受影响。 */
export function cancelConversationAsks(conversationId: string): number {
    let count = 0;
    [...pendingAsks.values()]
        .filter((ask) => ask.conversationId === conversationId)
        .forEach((ask) => {
            if (settle(ask, { status: "cancelled" })) count += 1;
        });
    return count;
}

/** 当前全部 pending ask 的展示快照（SSE hello 恢复卡片用）。 */
export function listPendingAsks(): PendingAskView[] {
    return [...pendingAsks.values()].map(({ askId, conversationId, spec }) => ({ askId, ...(conversationId ? { conversationId } : {}), spec }));
}
