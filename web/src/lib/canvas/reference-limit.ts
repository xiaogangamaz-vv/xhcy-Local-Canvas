/**
 * 图片模型参考图数量上限（ComfyReel 电商批：参考数按模型限额拦截+一键切模型）。
 *
 * 口径（2026-12-14 核定）：
 * - 平台本身无参考数上限；实际天花板在各上游模型，超限请求会被上游拒绝。
 * - 下表只收「上游公开上限多源一致」的模型，逐条注释出处口径；2026-12-21 起另收
 *   广场文案明示上限的模型，逐条标注「文案口径未核实」（无公开图像规格接口、付费未验）。
 *   来源冲突或文案未给上限的模型一律不收录，declaredReferenceLimit 返回 undefined，
 *   调用方不拦截（宁可放行撞上游原文，也不用猜的上限误拦用户）。
 *   未收录示例：nano-banana-pro（公开来源冲突 4 vs 14）、nano-banana-fast、
 *   gemini-2.5-flash-image、gemini-nano-banana-3（文案未给参考上限）、
 *   grok-imagine-image-2.0（文案批量 1–10 不是参考数）及其余未核模型。
 * - 模型值可能是渠道编码形态（channelId::model，见 use-config-store 的
 *   encodeChannelModel），查表前先剥掉渠道前缀；大小写不敏感、首尾空白忽略。
 * - 这里只做纯判定，不读配置、不拼文案；「已配置图片模型」由调用方传入候选列表。
 */

/**
 * 已核上限表（键为裸模型名小写）。每条均为多源一致的公开参数；
 * 平台无上限，上游为实际天花板。
 */
const DECLARED_REFERENCE_LIMITS: Readonly<Record<string, number>> = {
    // gpt-image 家族：公开参数多源一致，参考图上限 16。
    "gpt-image-2": 16,
    "gpt-image-2.5": 16,
    "gpt-image-2.5-flare": 16,
    "gpt-image-2.5-sunburst": 16,
    "gpt-image-2.6-flare": 16,
    "gpt-image-2.6-sunburst": 16,
    // gpt-image-2-vip：按 gpt-image 家族上限 16（2026-12-21 文案口径未核实，文案只说
    // 1k/2k/4k 与任意 size 比例，未明示参考数；与家族同 extra 声明配套收录）。
    "gpt-image-2-vip": 16,
    // nano-banana-2 / gemini-nano-banana-2.1：公开参数多源一致，参考图上限 14。
    "nano-banana-2": 14,
    "gemini-nano-banana-2.1": 14,
    // seedream-v5.5：公开参数多源一致，参考图上限 10。
    "seedream-v5.5": 10,
    // seedream-v5-flash / seedream-v5-pro：广场文案原文「最多 10 张参考图」
    // （2026-12-21 文案口径未核实）。
    "seedream-v5-flash": 10,
    "seedream-v5-pro": 10,
};

/** 剥掉渠道编码前缀（channelId::model → model），与 modelOptionName 同口径。 */
function bareModelName(model: string): string {
    const trimmed = model.trim();
    const index = trimmed.indexOf("::");
    return (index >= 0 ? trimmed.slice(index + 2) : trimmed).trim().toLowerCase();
}

/**
 * 该模型已核的参考图上限；未核/来源冲突/空值返回 undefined（不拦截）。
 */
export function declaredReferenceLimit(model: string | undefined | null): number | undefined {
    if (!model) return undefined;
    return DECLARED_REFERENCE_LIMITS[bareModelName(model)];
}

export type ReferenceLimitSwitchCandidate = {
    /** 候选模型值（原样回传，可能是渠道编码形态，切换时直接写入节点 model）。 */
    model: string;
    /** 该候选已核的参考图上限（≥ 当前参考数，切过去不会再超限）。 */
    limit: number;
};

export type ReferenceLimitEvaluation =
    | { status: "ok"; limit: number; switchCandidates: ReferenceLimitSwitchCandidate[] }
    | { status: "over"; limit: number; excess: number; switchCandidates: ReferenceLimitSwitchCandidate[] }
    | { status: "unknown"; switchCandidates: ReferenceLimitSwitchCandidate[] };

/**
 * 评估当前模型在给定参考图数下是否超限。
 * - unknown：当前模型上限未核，不拦截（switchCandidates 仍按候选上限≥参考数给出，
 *   供调用方需要时展示；面板只在 over 时显示警告条）。
 * - ok：参考数 ≤ 上限（含恰好等于）。
 * - over：参考数 > 上限，excess 为超出张数。
 * switchCandidates：candidateModels（调用方传入的已配置图片模型）中上限已核且
 * ≥ 当前参考数的模型，保输入顺序、按模型值去重，并排除与当前模型同裸名的条目
 * （换渠道同名模型上限相同，切过去仍超限/无意义）。
 * referenceCount 非有限或为负时按 0 处理。
 */
export function evaluateReferenceLimit(input: { model: string | undefined | null; referenceCount: number; candidateModels?: readonly string[] }): ReferenceLimitEvaluation {
    const referenceCount = Number.isFinite(input.referenceCount) ? Math.max(0, Math.floor(input.referenceCount)) : 0;
    const currentBareName = input.model ? bareModelName(input.model) : "";
    const seen = new Set<string>();
    const switchCandidates: ReferenceLimitSwitchCandidate[] = [];
    for (const candidate of input.candidateModels ?? []) {
        if (!candidate || seen.has(candidate)) continue;
        seen.add(candidate);
        if (bareModelName(candidate) === currentBareName) continue;
        const limit = declaredReferenceLimit(candidate);
        if (limit !== undefined && limit >= referenceCount) switchCandidates.push({ model: candidate, limit });
    }
    const limit = declaredReferenceLimit(input.model);
    if (limit === undefined) return { status: "unknown", switchCandidates };
    if (referenceCount > limit) return { status: "over", limit, excess: referenceCount - limit, switchCandidates };
    return { status: "ok", limit, switchCandidates };
}
