/**
 * AI 剪辑纯逻辑（第四批泳道 E）：自动剪提案（规则型、零调用）、AI 选片与音效建议的
 * prompt 构建 + 严格 JSON 解析、字幕生成的 ASR 门控判定。
 *
 * 纪律：本模块只产出「提案」，绝不直接落编辑——提案的 apply(edits) 由用户在面板逐条/
 * 一键确认后才调用（确认位仅用户）。LLM 调用不在这里发生：面板经注入的 callTextModel
 * 回调走宿主既有文本渠道（提示词优化同路 requestImageQuestion），本模块只管
 * prompt 文本与响应校验；畸形响应整单抛错显形，不落脏数据、不静默丢弃条目。
 */

import {
    withSequenceShotDuration,
    withSequenceShotEnabled,
    withSequenceShotOrder,
    type FilmSequence,
    type SequenceEdits,
    type SequenceShotClip,
    type SequenceSubtitleCue,
} from "./sequence-model";

export type SequenceAiProposalKind =
    | "disable-missing"
    | "disable-no-product"
    | "trim-long"
    | "duplicate-dialogue"
    | "enable-ready"
    | "ai-keep"
    | "ai-disable"
    | "ai-order";

/** 一条可应用的剪辑提案：description 给用户看，apply 是纯函数（edits 进、edits 出）。 */
export type SequenceAiProposal = {
    id: string;
    kind: SequenceAiProposalKind;
    /** 顺序提案没有单镜归属，缺省。 */
    shotKey?: string;
    shotNo?: number;
    description: string;
    apply: (edits: SequenceEdits | undefined) => SequenceEdits;
};

export type AutoEditOptions = {
    /** 超长镜阈值（有效时长秒）：超过即建议修剪。缺省 15 秒。 */
    longShotSec?: number;
    /** 修剪目标占原有效时长的比例（0–1），缺省 0.6，下限 3 秒。 */
    trimRatio?: number;
};

export const SEQUENCE_AI_LONG_SHOT_SEC = 15;
export const SEQUENCE_AI_TRIM_RATIO = 0.6;
export const SEQUENCE_AI_TRIM_MIN_SEC = 3;

const round1 = (value: number) => Math.round(value * 10) / 10;
const normalizeDialogue = (text: string) => text.replace(/[\s，。！？、；：「」『』“”‘’]/g, "").toLowerCase();

/**
 * 自动剪提案（规则型、零模型调用）：只看 film 现状逐镜判定——
 * 产物缺失/无产物却启用的镜建议停用（成片里是黑场占位）、超长镜建议修剪到目标时长、
 * 台词与前面启用镜重复的建议停用后者（保留首次出现）、已停用但产物齐全的建议恢复启用。
 * 返回顺序与镜头顺序一致；没有可提的返回空数组（面板如实显示「暂无提案」）。
 */
export function buildAutoEditProposals(film: FilmSequence, options: AutoEditOptions = {}): SequenceAiProposal[] {
    const longShotSec = options.longShotSec ?? SEQUENCE_AI_LONG_SHOT_SEC;
    const trimRatio = Math.min(0.95, Math.max(0.1, options.trimRatio ?? SEQUENCE_AI_TRIM_RATIO));
    const proposals: SequenceAiProposal[] = [];
    const seenDialogue = new Map<string, SequenceShotClip>();

    for (const shot of film.shots) {
        if (shot.enabled && shot.productMissing) {
            proposals.push({
                id: `disable-missing:${shot.key}`,
                kind: "disable-missing",
                shotKey: shot.key,
                shotNo: shot.no,
                description: `第 ${shot.no} 镜产物节点已被删除，启用状态下成片会出现黑场占位，建议停用（补回产物后可重新启用）`,
                apply: (edits) => withSequenceShotEnabled(edits, shot.key, false),
            });
            continue;
        }
        if (shot.enabled && !shot.productNodeId) {
            proposals.push({
                id: `disable-no-product:${shot.key}`,
                kind: "disable-no-product",
                shotKey: shot.key,
                shotNo: shot.no,
                description: `第 ${shot.no} 镜还没有生成产物，启用状态下成片会出现黑场占位，建议停用（生成产物后可重新启用）`,
                apply: (edits) => withSequenceShotEnabled(edits, shot.key, false),
            });
            continue;
        }
        if (!shot.enabled && shot.productNodeId && !shot.productMissing) {
            proposals.push({
                id: `enable-ready:${shot.key}`,
                kind: "enable-ready",
                shotKey: shot.key,
                shotNo: shot.no,
                description: `第 ${shot.no} 镜产物已齐全但处于停用状态，建议恢复启用计入成片`,
                apply: (edits) => withSequenceShotEnabled(edits, shot.key, true),
            });
            continue;
        }
        if (!shot.enabled) continue;

        const dialogue = shot.dialogue ? normalizeDialogue(shot.dialogue) : "";
        if (dialogue) {
            const first = seenDialogue.get(dialogue);
            if (first) {
                proposals.push({
                    id: `duplicate-dialogue:${shot.key}`,
                    kind: "duplicate-dialogue",
                    shotKey: shot.key,
                    shotNo: shot.no,
                    description: `第 ${shot.no} 镜台词与第 ${first.no} 镜重复（「${shot.dialogue}」），建议停用本镜保留首次出现`,
                    apply: (edits) => withSequenceShotEnabled(edits, shot.key, false),
                });
                continue;
            }
            seenDialogue.set(dialogue, shot);
        }

        if (shot.durationSec > longShotSec) {
            const targetSec = round1(Math.max(SEQUENCE_AI_TRIM_MIN_SEC, shot.durationSec * trimRatio));
            // 时长覆盖是基础时长口径：有效时长 = 基础 / 倍速，故覆盖值 = 目标有效时长 × 倍速。
            const overrideSec = round1(targetSec * shot.speed);
            proposals.push({
                id: `trim-long:${shot.key}`,
                kind: "trim-long",
                shotKey: shot.key,
                shotNo: shot.no,
                description: `第 ${shot.no} 镜时长 ${round1(shot.durationSec)} 秒，超过超长阈值 ${longShotSec} 秒，建议修剪到 ${targetSec} 秒（保留约 ${Math.round(trimRatio * 100)}%，可在时间线再微调）`,
                apply: (edits) => withSequenceShotDuration(edits, shot.key, overrideSec),
            });
        }
    }
    return proposals;
}

/** 一键应用：按提案顺序逐条折叠，每条都基于上一条的结果（面板只回调一次 onEditsChange，一条历史）。 */
export function applySequenceAiProposals(edits: SequenceEdits | undefined, proposals: readonly SequenceAiProposal[]): SequenceEdits {
    return proposals.reduce<SequenceEdits | undefined>((current, proposal) => proposal.apply(current), edits) as SequenceEdits;
}

/** 镜头清单文本（选片/音效 prompt 共用）：镜号/景别/台词/时长/产物状态逐行列明，shotKey 是回填键。 */
export function buildShotListText(film: FilmSequence): string {
    return film.shots
        .map((shot) => {
            const product = shot.productMissing ? "产物缺失" : shot.productNodeId ? `有产物(${shot.productKind === "video" ? "视频" : "图片"})` : "无产物";
            const parts = [
                `shotKey=${shot.key}`,
                `第${shot.no}镜`,
                shot.shotSize ? `景别:${shot.shotSize}` : "",
                shot.title ? `画面:${shot.title}` : "",
                shot.dialogue ? `台词:${shot.speaker ? `${shot.speaker}:` : ""}${shot.dialogue}` : "无台词",
                `时长:${round1(shot.durationSec)}秒`,
                product,
                shot.enabled ? "启用" : "停用",
            ].filter(Boolean);
            return `- ${parts.join(" | ")}`;
        })
        .join("\n");
}

/** AI 选片 prompt：要求严格 JSON，decisions 逐镜保留/停用，order 为可选的完整顺序建议。 */
export function buildAiSelectionPrompt(film: FilmSequence, instruction?: string): string {
    return [
        "你是短剧剪辑师。下面是当前成片的镜头清单，请做选片：逐镜判断保留(keep)还是停用(disable)，并可给出更顺的镜头顺序。",
        instruction?.trim() ? `用户要求：${instruction.trim()}` : "",
        "判断依据：台词重复或信息冗余的镜停用；无产物/产物缺失的镜停用；保留叙事必需镜；顺序只在明显更顺时才调整。",
        "只输出一个 JSON 对象，不要解释、不要 Markdown 代码块，格式严格如下：",
        '{"decisions":[{"shotKey":"镜头键","action":"keep或disable","reason":"一句话理由"}],"order":["按建议顺序排列的全部shotKey"]}',
        "decisions 必须覆盖每一个镜头恰好一次；order 若给出必须是全部 shotKey 的一个排列，不调整顺序时可省略 order。",
        "",
        "镜头清单：",
        buildShotListText(film),
    ]
        .filter(Boolean)
        .join("\n");
}

/** 音效建议 prompt：逐镜建议音效（只建议、不生成音频），严格 JSON。 */
export function buildSfxSuggestionPrompt(film: FilmSequence, instruction?: string): string {
    return [
        "你是短剧音效设计师。下面是当前成片的镜头清单，请逐镜建议音效（环境音/动作音/转场音/情绪音），没有合适音效的镜可以不给。",
        instruction?.trim() ? `用户要求：${instruction.trim()}` : "",
        "只输出一个 JSON 对象，不要解释、不要 Markdown 代码块，格式严格如下：",
        '{"suggestions":[{"shotKey":"镜头键","sfx":"音效描述","timing":"出现时机，如:开场/台词后/转场处","reason":"一句话理由"}]}',
        "sfx 必填且具体可找（如「木门吱呀声」而非「音效」）；timing 与 reason 可省略。",
        "",
        "镜头清单：",
        buildShotListText(film),
    ]
        .filter(Boolean)
        .join("\n");
}

/**
 * 从模型回复里抠出 JSON 对象并解析：容忍代码块围栏与前后闲聊文字（取首个 { 到末个 }），
 * 但抠不出/解析失败整单抛错并带原文片段显形，绝不返回半成品。
 */
function parseJsonObject(text: string, label: string): Record<string, unknown> {
    const raw = (text || "").trim();
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error(`${label}响应里没有 JSON 对象，原文：${raw.slice(0, 200) || "（空）"}`);
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw.slice(start, end + 1));
    } catch (error) {
        throw new Error(`${label}响应 JSON 解析失败：${error instanceof Error ? error.message : String(error)}；原文：${raw.slice(0, 200)}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${label}响应不是 JSON 对象，原文：${raw.slice(0, 200)}`);
    return parsed as Record<string, unknown>;
}

export type AiSelectionResult = {
    /** 转成的可应用提案（只含与现状不同的动作 + 顺序建议），仍需用户确认才落。 */
    proposals: SequenceAiProposal[];
    decisions: { shotKey: string; shotNo: number; action: "keep" | "disable"; reason?: string }[];
    /** 模型给出的顺序建议（校验为完整排列后原样透传），未给时缺省。 */
    order?: string[];
};

/**
 * 解析 AI 选片响应：严格校验——decisions 必须覆盖全部镜头恰好一次、action 只认
 * keep/disable、shotKey 必须存在、order 若给出必须是完整排列。任一不合规整单抛错
 * （带具体原因），不部分应用、不静默丢弃。
 */
export function parseAiSelectionResponse(text: string, film: FilmSequence): AiSelectionResult {
    const root = parseJsonObject(text, "AI 选片");
    const byKey = new Map(film.shots.map((shot) => [shot.key, shot]));
    if (!Array.isArray(root.decisions)) throw new Error("AI 选片响应缺少 decisions 数组，整单拒绝");
    const decisions: AiSelectionResult["decisions"] = [];
    const seen = new Set<string>();
    for (const [index, raw] of root.decisions.entries()) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`AI 选片 decisions[${index}] 不是对象，整单拒绝`);
        const item = raw as Record<string, unknown>;
        const shotKey = typeof item.shotKey === "string" ? item.shotKey : "";
        const shot = byKey.get(shotKey);
        if (!shot) throw new Error(`AI 选片 decisions[${index}] 的 shotKey 不存在：${shotKey || "（空）"}，整单拒绝`);
        if (seen.has(shotKey)) throw new Error(`AI 选片对第 ${shot.no} 镜重复判定，整单拒绝`);
        seen.add(shotKey);
        if (item.action !== "keep" && item.action !== "disable") throw new Error(`AI 选片第 ${shot.no} 镜的 action 非法：${String(item.action)}（只认 keep/disable），整单拒绝`);
        decisions.push({ shotKey, shotNo: shot.no, action: item.action, reason: typeof item.reason === "string" && item.reason.trim() ? item.reason.trim() : undefined });
    }
    if (seen.size !== film.shots.length) {
        const missing = film.shots.filter((shot) => !seen.has(shot.key)).map((shot) => `第${shot.no}镜`);
        throw new Error(`AI 选片没有覆盖全部镜头，缺：${missing.join("、")}，整单拒绝`);
    }

    let order: string[] | undefined;
    if (root.order !== undefined) {
        if (!Array.isArray(root.order) || root.order.some((key) => typeof key !== "string")) throw new Error("AI 选片 order 不是 shotKey 字符串数组，整单拒绝");
        order = root.order as string[];
        if (order.length !== film.shots.length || new Set(order).size !== order.length || order.some((key) => !byKey.has(key))) {
            throw new Error(`AI 选片 order 不是全部 ${film.shots.length} 个镜头的排列，整单拒绝`);
        }
    }

    const proposals: SequenceAiProposal[] = [];
    for (const decision of decisions) {
        const shot = byKey.get(decision.shotKey)!;
        const reason = decision.reason ? `（${decision.reason}）` : "";
        if (decision.action === "disable" && shot.enabled) {
            proposals.push({
                id: `ai-disable:${shot.key}`,
                kind: "ai-disable",
                shotKey: shot.key,
                shotNo: shot.no,
                description: `AI 选片建议停用第 ${shot.no} 镜${reason}`,
                apply: (edits) => withSequenceShotEnabled(edits, shot.key, false),
            });
        } else if (decision.action === "keep" && !shot.enabled) {
            proposals.push({
                id: `ai-keep:${shot.key}`,
                kind: "ai-keep",
                shotKey: shot.key,
                shotNo: shot.no,
                description: `AI 选片建议恢复启用第 ${shot.no} 镜${reason}`,
                apply: (edits) => withSequenceShotEnabled(edits, shot.key, true),
            });
        }
    }
    if (order && order.some((key, index) => key !== film.shots[index]?.key)) {
        const orderNos = order.map((key) => byKey.get(key)!.no).join(" → ");
        proposals.push({
            id: "ai-order",
            kind: "ai-order",
            description: `AI 选片建议调整镜头顺序为：第 ${orderNos} 镜`,
            apply: (edits) => withSequenceShotOrder(edits, order!),
        });
    }
    return { proposals, decisions, order };
}

export type SequenceSfxSuggestion = {
    shotKey: string;
    shotNo: number;
    sfx: string;
    timing?: string;
    reason?: string;
};

/**
 * 解析音效建议响应：suggestions 数组逐条校验（shotKey 存在、sfx 非空），
 * 畸形整单抛错。结果只是建议清单——平台无音效生成模型，不生成音频、不落编辑。
 */
export function parseSfxSuggestionResponse(text: string, film: FilmSequence): SequenceSfxSuggestion[] {
    const root = parseJsonObject(text, "音效建议");
    const byKey = new Map(film.shots.map((shot) => [shot.key, shot]));
    if (!Array.isArray(root.suggestions)) throw new Error("音效建议响应缺少 suggestions 数组，整单拒绝");
    const result: SequenceSfxSuggestion[] = [];
    for (const [index, raw] of root.suggestions.entries()) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`音效建议 suggestions[${index}] 不是对象，整单拒绝`);
        const item = raw as Record<string, unknown>;
        const shotKey = typeof item.shotKey === "string" ? item.shotKey : "";
        const shot = byKey.get(shotKey);
        if (!shot) throw new Error(`音效建议 suggestions[${index}] 的 shotKey 不存在：${shotKey || "（空）"}，整单拒绝`);
        const sfx = typeof item.sfx === "string" ? item.sfx.trim() : "";
        if (!sfx) throw new Error(`音效建议第 ${shot.no} 镜的 sfx 为空，整单拒绝`);
        result.push({
            shotKey,
            shotNo: shot.no,
            sfx,
            timing: typeof item.timing === "string" && item.timing.trim() ? item.timing.trim() : undefined,
            reason: typeof item.reason === "string" && item.reason.trim() ? item.reason.trim() : undefined,
        });
    }
    return result.sort((a, b) => a.shotNo - b.shotNo);
}

/**
 * ASR 核实结论（2026-12-18 收尾批泳道 C 复核）：平台公开目录已有
 * Speech-to-Text（按音频时长计费，文件 ≤50MB），音频节点 ASR 入口已接线
 * 单个音频转写；但本面板宿主尚未注入「成片音频 → 转写」通道（成片音频
 * 提取与回填字幕轨未接线），故面板内字幕生成仍明示未实际转写，不冒充。
 * 台词字幕由分镜台词直接派生（film.subtitles），已就绪；语义切分可对
 * 台词 cue 做文本模型二次分组（audio-unlock 的 prompt/解析）。
 */
export const SEQUENCE_ASR_GATED_REASON =
    "平台已有语音识别模型 Speech-to-Text（按时长计费），音频节点的 ASR 字幕入口可转写单个音频；但本面板尚未注入成片音频转写通道，本次未实际转写成片。分镜台词字幕已按镜头时间槽就绪，可直接随导出使用，也可先做语义切分重新分组。";

export type SubtitleGenerationAssessment = {
    /** true = 面板内 ASR 转写不可用（通道未注入），面板须明示 reason，不得冒充已生成。 */
    gated: boolean;
    reason: string;
    /** 目录声明了转写能力/模型但宿主尚未注入转写通道时为 true（仍不冒充完成）。 */
    requiresChannel?: boolean;
    /** 台词字幕（film.subtitles 原样透传）：启用且有台词的镜头按时间槽对齐，已就绪。 */
    dialogueCues: SequenceSubtitleCue[];
    dialogueReady: boolean;
};

/**
 * 字幕生成判定：declaredCapabilities 是宿主从模型目录读到的能力/模型清单；
 * 含 transcription/asr/Speech-to-Text 即平台有转写模型，但本模块没有成片
 * 转写通道可调——返回 requiresChannel 明示待宿主注入，不假装生成成功。
 */
export function assessSubtitleGeneration(film: FilmSequence, declaredCapabilities: readonly string[] = []): SubtitleGenerationAssessment {
    const dialogueCues = film.subtitles;
    const hasTranscription = declaredCapabilities.some((capability) => capability === "transcription" || capability === "asr" || capability === "Speech-to-Text");
    if (!hasTranscription) {
        return { gated: true, reason: SEQUENCE_ASR_GATED_REASON, dialogueCues, dialogueReady: dialogueCues.length > 0 };
    }
    return {
        gated: false,
        requiresChannel: true,
        reason: "模型目录已声明转写模型 Speech-to-Text，但宿主尚未注入成片转写通道，本次未实际转写；可先用音频节点 ASR 入口转写单个音频，台词字幕已就绪可先用。",
        dialogueCues,
        dialogueReady: dialogueCues.length > 0,
    };
}
