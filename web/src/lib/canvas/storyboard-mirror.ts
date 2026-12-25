/**
 * 分镜表节点的结构化镜像（metadata.storyboard）：给程序与 Agent 读的进度数据，
 * 与《项目状态》文本节点（给人看）双写，约定见 storyboard-production 技能的「项目状态与续跑」。
 * 阶段完成度不落盘：deriveStoryboardStages 按产物现状现算，产物被改坏会自动回退、补齐会自动完成。
 * 镜头的景别/时长/id 由确定性后处理层（storyboard-postprocess）归一与继承，校验路径统一过这一层。
 */

import { isAtmosphereTimeId, isAtmosphereWeatherId, isLightingPresetId, type AtmosphereSelection } from "./atmosphere";
import { normalizeStoryboardShotDuration, normalizeStoryboardShotSize } from "./storyboard-postprocess";

export type StoryboardShotState = "draft" | "ready" | "generating" | "image_done" | "video_done" | "failed";

/**
 * 人工采用版（C1）：绑定不可变的具体素材身份（节点 + 候选槽 + 存储键）。
 * 与主槽（预览/切主）、任务状态、评分完全独立：切主、重做新版、评分都不得改写它，
 * 只有用户在审片/清单里明确采用或换版（applyShotReview）才能变更。
 */
export type AdoptedTake = { nodeId: string; slotId?: string; storageKey: string };

/** 连续性检查项（C2）：人工勾选记录，不做自动视觉审片。 */
export const CONTINUITY_CHECK_IDS = ["costume", "screenDirection", "eyeline", "props", "weatherLight", "actionMatch"] as const;
export type ContinuityCheckId = (typeof CONTINUITY_CHECK_IDS)[number];

/**
 * 每镜人工审片记录（C1/C2 权威来源：镜像 shot.review）。
 * 写入纪律与 confirmedSteps 同口径：只有用户事件经 applyShotReview 写；
 * Agent/改稿经后处理层时 review 一律继承旧镜、自填忽略（见 storyboard-postprocess），
 * 程序不得自行确认采用。reshootReason 存在表示待补拍，原采用版保留不删。
 */
export type ShotReview = {
    adopted?: AdoptedTake;
    continuityNote?: string;
    continuityChecks?: ContinuityCheckId[];
    reshootReason?: string;
};

export type StoryboardShotMirror = {
    /** 镜头稳定 id：由后处理层分配/继承，改稿时不变（见 storyboard-postprocess）；早期镜像可缺省。 */
    id?: string;
    no: number;
    title?: string;
    /** 景别：后处理层归一到规范词表，映射不了的保留原值。 */
    shotSize?: string;
    /** 时长（秒）：后处理层解析并钳制到 5–15 的整数。 */
    duration?: number;
    characterNodeIds?: string[];
    sceneRef?: string;
    /**
     * 本镜台词与说话人：由规则引擎草稿（剧本文本切分）或 LLM 写入，可选字段——
     * 早期镜像与纯画面镜头没有台词，缺失属正常，不作必填校验。
     */
    dialogue?: string;
    speaker?: string;
    /**
     * 本镜机位所在轴线侧（"A" | "B"）：规则引擎按 180° 轴线规则标注，供越轴质检消费；
     * 可选字段，规则引擎未跑或单人镜头可缺失，缺失属正常。
     */
    cameraSide?: "A" | "B";
    /**
     * 本镜氛围（时间/天气/光照，id 取自 atmosphere.ts 的共享词表）：由规则引擎草稿或
     * LLM 按镜头标注，生成时拼进提示词；可选字段，缺失属正常（回退项目级氛围或不指定）。
     */
    atmosphere?: AtmosphereSelection;
    /**
     * 每镜合成提示词（第三批泳道 C）：分镜图提示词与视频运动提示词，由本地确定性合成
     * 或用户明确触发的 LLM 合成写入（见 storyboard-orchestration）；可选字段，缺失即
     * 该镜未就绪，就绪判定按字段现算不落盘。批量生图/生视频编排直接消费这两字段。
     */
    /**
     * 本镜锚定的主体库主体 id（角色/场景/道具资产锚定，见 storyboard-assets）：
     * 生成提示词组装时按锚定注入主体设定与锁定图一致性要求。可选字段，version 保持 1、
     * 存量镜像无此字段即未锚定；校验时只保留非空字符串并去重，类型不对整字段丢弃。
     */
    subjectIds?: string[];
    /**
     * 本镜合成的分镜图提示词 / 视频运动提示词（剧本资产管理批）：由用户在分镜表表格里
     * 直编或 Agent 写入，阶段环「合成提示词」就绪计数按两字段齐备派生。可选字段，
     * version 保持 1；校验时非字符串/空串丢弃。
     */
    imagePrompt?: string;
    motionPrompt?: string;
    /**
     * 拉片多维分析（LibTV 对照泳道 B）：构图/叙事/运镜/动作/音频参考，由参考视频
     * 拆解的 vision 分析写入（此前构图分析完即丢弃，无字段承接）。可选字段，
     * version 保持 1；校验时非字符串/空串丢弃。audioNote 在无音频输入时写明示
     * 「未分析」，不许由 vision 模型编造音频内容。
     */
    composition?: string;
    narrative?: string;
    cameraMovement?: string;
    action?: string;
    audioNote?: string;
    imageNodeId?: string;
    videoNodeId?: string;
    /** 人工采用/连续性/补拍记录（C1）；缺省 = 未审。校验白名单保留，后处理只继承不接受自填。 */
    review?: ShotReview;
    state: StoryboardShotState;
};

export type StoryboardMirror = {
    version: 1;
    /** 当前停留的 Step（0-5），只作定位；完成度看 deriveStoryboardStages 的派生结果。 */
    step: number;
    /** 已被用户确认的 Step 编号；只能由用户确认事件写入，Agent 不得自填。 */
    confirmedSteps: number[];
    shots: StoryboardShotMirror[];
};

export type StoryboardStageProgress = { step: number; total: number; ready: number; done: boolean };

/**
 * 可由用户确认/撤销的 Step：只有 1（剧本）、3（分镜表）、5（交付）的派生完成度读 confirmedSteps，
 * 0/2/4 纯按产物现状派生，确认位写了也不算数，UI 不要给这三步放确认按钮。
 */
export const STORYBOARD_CONFIRMABLE_STEPS: readonly number[] = [1, 3, 5];

export type StoryboardStageView = StoryboardStageProgress & {
    /** 该 Step 的确认位当前是否已置位（仅 confirmable 的 Step 有意义）。 */
    confirmed: boolean;
    confirmable: boolean;
};

const SHOT_STATES: StoryboardShotState[] = ["draft", "ready", "generating", "image_done", "video_done", "failed"];

/**
 * 按产物完整度派生 Step 0-5 的进度（借 ComfyReel stages() 的思路：完成度现算不存）。
 * 校验边界：Step 2 只校验 shots 引用的角色节点是否还存在，不校验锁定图是否已出图
 * （镜像里没有出图凭据，硬校验只会误报）；sceneRef 是文本引用，本档不做存在性校验。
 * 对空镜、缺字段、脏数据只降级不抛错。
 */
export function deriveStoryboardStages(mirror: StoryboardMirror, nodeExists: (id: string) => boolean): StoryboardStageProgress[] {
    const shots = Array.isArray(mirror?.shots) ? mirror.shots : [];
    const confirmed = new Set(Array.isArray(mirror?.confirmedSteps) ? mirror.confirmedSteps : []);
    const exists = (id: string) => {
        try {
            return !!nodeExists(id);
        } catch {
            return false;
        }
    };
    const stateOf = (shot: StoryboardShotMirror) => shot?.state || "draft";
    const stage = (step: number, total: number, ready: number, done: boolean = total > 0 && ready >= total): StoryboardStageProgress => ({ step, total, ready, done });

    // Step 0 素材定调：已有分镜产出即算起步（total 恒为 1）。
    const step0 = stage(0, 1, shots.length > 0 ? 1 : 0);
    // Step 1 剧本确认：只认用户确认位。
    const step1 = stage(1, 1, confirmed.has(1) ? 1 : 0);
    // Step 2 角色场景锁定：shots 引用的角色节点（去重）全部存在；无引用不算完成。
    const characterIds = [...new Set(shots.flatMap((shot) => (Array.isArray(shot?.characterNodeIds) ? shot.characterNodeIds : [])))].filter((id) => typeof id === "string" && !!id);
    const step2 = stage(2, characterIds.length, characterIds.filter((id) => exists(id)).length);
    // Step 3 分镜表确认：确认位在手，且全部镜头已脱离 draft。
    const nonDraft = shots.filter((shot) => stateOf(shot) !== "draft").length;
    const step3 = stage(3, shots.length, nonDraft, confirmed.has(3) && shots.length > 0 && nonDraft === shots.length);
    // Step 4 逐镜生成：全部镜头出片（video_done），ready 为已出片数。
    const step4 = stage(4, shots.length, shots.filter((shot) => stateOf(shot) === "video_done").length);
    // Step 5 串联交付：Step 4 完成后再认用户确认位。
    const step5 = stage(5, 1, step4.done && confirmed.has(5) ? 1 : 0);
    return [step0, step1, step2, step3, step4, step5];
}

/**
 * 校验并归一未知数据为 StoryboardMirror；结构坏了返回 null（读取方据此回退读文本状态），不抛错。
 * 严格处：version 必须是 1、shots 必须是数组、每镜必须有数字镜号、state（存在时）必须合法。
 * 宽容处：可选文本字段类型不对时丢弃该字段；confirmedSteps 只保留 0-5 的整数并去重排序；step 夹到 0-5。
 * 台词/说话人/cameraSide/氛围同理逐字段消毒（类型不对或 id 不在词表内只丢该字段/该项，
 * 三项氛围全非法则整个 atmosphere 丢弃），新字段全缺的旧镜像读出与此前完全一致。
 * 后处理口径：景别过后处理层归一（映射不了保留原值）；时长解析为秒数并钳制到 5–15，
 * 解析不了丢弃该字段（带计数的完整处理走 postprocessStoryboardShots，校验路径只做无声归一）。
 */
export function validateStoryboardMirror(value: unknown): StoryboardMirror | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    if (raw.version !== 1) return null;
    if (raw.step !== undefined && typeof raw.step !== "number") return null;
    if (raw.confirmedSteps !== undefined && !Array.isArray(raw.confirmedSteps)) return null;
    if (!Array.isArray(raw.shots)) return null;

    const text = (field: unknown) => (typeof field === "string" && field ? field : undefined);
    // 氛围逐项过词表守卫：非法 id 只丢该项，三项全丢则整个 atmosphere 不落（不整镜拒绝）。
    const atmosphereOf = (field: unknown): AtmosphereSelection | undefined => {
        if (!field || typeof field !== "object" || Array.isArray(field)) return undefined;
        const rawAtmo = field as Record<string, unknown>;
        const atmo: AtmosphereSelection = {
            timeId: isAtmosphereTimeId(rawAtmo.timeId) ? rawAtmo.timeId : undefined,
            weatherId: isAtmosphereWeatherId(rawAtmo.weatherId) ? rawAtmo.weatherId : undefined,
            lightingId: isLightingPresetId(rawAtmo.lightingId) ? rawAtmo.lightingId : undefined,
        };
        return atmo.timeId || atmo.weatherId || atmo.lightingId ? atmo : undefined;
    };
    // 人工审片记录消毒：adopted 三要素须为非空字符串（slotId 可缺），备注去空白，
    // 检查项只保留词表内 id 并去重；全空则整字段丢弃（未审与空记录同义）。
    const reviewOf = (field: unknown): ShotReview | undefined => {
        if (!field || typeof field !== "object" || Array.isArray(field)) return undefined;
        const rawReview = field as Record<string, unknown>;
        const review: ShotReview = {};
        const rawAdopted = rawReview.adopted;
        if (rawAdopted && typeof rawAdopted === "object" && !Array.isArray(rawAdopted)) {
            const adopted = rawAdopted as Record<string, unknown>;
            if (typeof adopted.nodeId === "string" && adopted.nodeId && typeof adopted.storageKey === "string" && adopted.storageKey) {
                review.adopted = { nodeId: adopted.nodeId, slotId: text(adopted.slotId), storageKey: adopted.storageKey };
            }
        }
        const note = typeof rawReview.continuityNote === "string" ? rawReview.continuityNote.trim() : "";
        if (note) review.continuityNote = note;
        const reshoot = typeof rawReview.reshootReason === "string" ? rawReview.reshootReason.trim() : "";
        if (reshoot) review.reshootReason = reshoot;
        if (Array.isArray(rawReview.continuityChecks)) {
            const checks = [...new Set(rawReview.continuityChecks.filter((item): item is ContinuityCheckId => (CONTINUITY_CHECK_IDS as readonly string[]).includes(item as string)))];
            if (checks.length) review.continuityChecks = checks;
        }
        return Object.keys(review).length ? review : undefined;
    };
    const shots: StoryboardShotMirror[] = [];
    for (const item of raw.shots) {
        if (!item || typeof item !== "object" || Array.isArray(item)) return null;
        const shot = item as Record<string, unknown>;
        if (typeof shot.no !== "number" || !Number.isFinite(shot.no)) return null;
        if (shot.state !== undefined && !SHOT_STATES.includes(shot.state as StoryboardShotState)) return null;
        shots.push({
            id: text(shot.id),
            no: shot.no,
            title: text(shot.title),
            shotSize: typeof shot.shotSize === "string" && shot.shotSize ? normalizeStoryboardShotSize(shot.shotSize).value : undefined,
            duration: normalizeStoryboardShotDuration(shot.duration).seconds,
            characterNodeIds: Array.isArray(shot.characterNodeIds) ? shot.characterNodeIds.filter((id): id is string => typeof id === "string" && !!id) : undefined,
            sceneRef: text(shot.sceneRef),
            dialogue: text(shot.dialogue),
            speaker: text(shot.speaker),
            cameraSide: shot.cameraSide === "A" || shot.cameraSide === "B" ? shot.cameraSide : undefined,
            atmosphere: atmosphereOf(shot.atmosphere),
            subjectIds: (() => {
                const ids = Array.isArray(shot.subjectIds) ? [...new Set(shot.subjectIds.filter((id): id is string => typeof id === "string" && !!id))] : [];
                return ids.length ? ids : undefined;
            })(),
            imagePrompt: text(shot.imagePrompt),
            motionPrompt: text(shot.motionPrompt),
            composition: text(shot.composition),
            narrative: text(shot.narrative),
            cameraMovement: text(shot.cameraMovement),
            action: text(shot.action),
            audioNote: text(shot.audioNote),
            imageNodeId: text(shot.imageNodeId),
            videoNodeId: text(shot.videoNodeId),
            review: reviewOf(shot.review),
            state: (shot.state as StoryboardShotState | undefined) || "draft",
        });
    }

    const step = typeof raw.step === "number" && Number.isFinite(raw.step) ? Math.min(5, Math.max(0, Math.round(raw.step))) : 0;
    const confirmedSteps = [...new Set((Array.isArray(raw.confirmedSteps) ? raw.confirmedSteps : []).filter((s): s is number => typeof s === "number" && Number.isInteger(s) && s >= 0 && s <= 5))].sort((a, b) => a - b);
    return { version: 1, step, confirmedSteps, shots };
}

/** 某个 Step 的确认位是否已置位；脏数据只降级为未确认，不抛错。 */
export function isStoryboardStepConfirmed(mirror: StoryboardMirror, step: number): boolean {
    return Array.isArray(mirror?.confirmedSteps) && mirror.confirmedSteps.includes(step);
}

/**
 * confirmedSteps 的唯一写入 API（用户确认事件专用，Agent 不得调用）：
 * 置位/撤销某个 Step 的确认，返回归一后的新镜像——结果必过 validateStoryboardMirror，
 * 与落盘口径一致（只保留 0-5 整数、去重、升序）。step 非法或确认位无变化时原样返回入参（同引用，调用方可据此跳过写回）。
 */
export function setStoryboardStepConfirmed(mirror: StoryboardMirror, step: number, confirmed: boolean): StoryboardMirror {
    if (!mirror || !Number.isInteger(step) || step < 0 || step > 5) return mirror;
    if (isStoryboardStepConfirmed(mirror, step) === confirmed) return mirror;
    const next = confirmed ? [...(Array.isArray(mirror.confirmedSteps) ? mirror.confirmedSteps : []), step] : mirror.confirmedSteps.filter((s) => s !== step);
    return validateStoryboardMirror({ ...mirror, confirmedSteps: next }) ?? mirror;
}

/** 面板用的阶段视图：派生进度 + 确认位 + 是否可确认，一次算齐，组件只渲染不判断。 */
export function deriveStoryboardStageViews(mirror: StoryboardMirror, nodeExists: (id: string) => boolean): StoryboardStageView[] {
    return deriveStoryboardStages(mirror, nodeExists).map((stage) => ({
        ...stage,
        confirmed: isStoryboardStepConfirmed(mirror, stage.step),
        confirmable: STORYBOARD_CONFIRMABLE_STEPS.includes(stage.step),
    }));
}

/** 读节点上的镜像：metadata.storyboard 校验不过（缺失/版本不对/结构坏）返回 null，读取方据此当作无分镜节点。 */
export function readNodeStoryboardMirror(node: { metadata?: { storyboard?: unknown } | null } | null | undefined): StoryboardMirror | null {
    return validateStoryboardMirror(node?.metadata?.storyboard);
}

/** 从节点列表里挑出带有效镜像的分镜表节点（通常只有一个；多个时全返回，顺序同节点列表）。 */
export function findStoryboardMirrorNodes<N extends { metadata?: { storyboard?: unknown } | null }>(nodes: readonly N[]): { node: N; mirror: StoryboardMirror }[] {
    const found: { node: N; mirror: StoryboardMirror }[] = [];
    for (const node of nodes || []) {
        const mirror = readNodeStoryboardMirror(node);
        if (mirror) found.push({ node, mirror });
    }
    return found;
}

/**
 * 镜像回写：把某个分镜表节点的确认位变更写回节点列表，返回新数组（只替换目标节点，其余节点同引用，
 * 目标节点的其它 metadata 字段原样保留）。节点不存在、镜像无效或确认位无变化时原样返回入参数组（同引用）。
 */
export function applyStoryboardStepConfirmation<N extends { id: string; metadata?: { storyboard?: unknown } | null }>(nodes: readonly N[], nodeId: string, step: number, confirmed: boolean): N[] {
    const index = (nodes || []).findIndex((node) => node?.id === nodeId);
    if (index < 0) return nodes as N[];
    const node = nodes[index];
    const mirror = readNodeStoryboardMirror(node);
    if (!mirror) return nodes as N[];
    const next = setStoryboardStepConfirmed(mirror, step, confirmed);
    if (next === mirror) return nodes as N[];
    const copy = [...nodes];
    copy[index] = { ...node, metadata: { ...node.metadata, storyboard: next } };
    return copy;
}

export type ShotReviewEditResult<N> = { nodes: N[]; error?: string };

/**
 * 人工审片记录的唯一写入 API（用户事件专用，Agent 不得调用，与 confirmedSteps 同纪律）：
 * patch 逐字段合并，字段给 null 表示清除该字段（adopted=null 撤销采用、reshootReason=null 取消补拍）；
 * 未给的字段原样保留。采用版校验素材身份真实存在：节点在画布上、给了 slotId 时该槽存在
 * 且存储键与记录一致、没给 slotId 时节点主存储键一致——对不上显形拒绝，不写假采用。
 * 镜头须有稳定 id（无 id 的早期镜头先经后处理补 id 再审片，避免按镜号串记录）。
 */
export function applyShotReview<N extends { id: string; metadata?: { storyboard?: unknown; storageKey?: string; videos?: { id: string; storageKey?: string }[] } | null }>(
    nodes: readonly N[],
    boardNodeId: string,
    shotId: string,
    patch: { adopted?: AdoptedTake | null; continuityNote?: string | null; continuityChecks?: ContinuityCheckId[] | null; reshootReason?: string | null },
): ShotReviewEditResult<N> {
    const index = (nodes || []).findIndex((node) => node?.id === boardNodeId);
    if (index < 0) return { nodes: nodes as N[], error: "分镜表节点不存在，无法记录审片结果" };
    const mirror = readNodeStoryboardMirror(nodes[index]);
    if (!mirror) return { nodes: nodes as N[], error: "分镜表镜像无效，无法记录审片结果" };
    const shotIndex = mirror.shots.findIndex((shot) => shot.id === shotId);
    if (shotIndex < 0) return { nodes: nodes as N[], error: "镜头不存在或缺少稳定 id（可能已被删除），请刷新后重试" };
    if (patch.adopted) {
        const target = (nodes || []).find((node) => node?.id === patch.adopted!.nodeId);
        if (!target) return { nodes: nodes as N[], error: `采用的素材节点不存在：${patch.adopted.nodeId}` };
        if (patch.adopted.slotId) {
            const slot = target.metadata?.videos?.find((item) => item.id === patch.adopted!.slotId);
            if (!slot) return { nodes: nodes as N[], error: `采用的候选槽不存在：${patch.adopted.slotId}` };
            if (slot.storageKey !== patch.adopted.storageKey) return { nodes: nodes as N[], error: "采用记录的存储键与候选槽不一致，已拒绝写入" };
        } else if (target.metadata?.storageKey !== patch.adopted.storageKey) {
            return { nodes: nodes as N[], error: "采用记录的存储键与节点素材不一致，已拒绝写入" };
        }
    }
    const shot = mirror.shots[shotIndex];
    const review: ShotReview = { ...shot.review };
    if (patch.adopted !== undefined) {
        if (patch.adopted) review.adopted = { ...patch.adopted };
        else delete review.adopted;
    }
    if (patch.continuityNote !== undefined) {
        const note = patch.continuityNote?.trim();
        if (note) review.continuityNote = note;
        else delete review.continuityNote;
    }
    if (patch.reshootReason !== undefined) {
        const reason = patch.reshootReason?.trim();
        if (reason) review.reshootReason = reason;
        else delete review.reshootReason;
    }
    if (patch.continuityChecks !== undefined) {
        const checks = patch.continuityChecks ? [...new Set(patch.continuityChecks.filter((item) => (CONTINUITY_CHECK_IDS as readonly string[]).includes(item)))] : [];
        if (checks.length) review.continuityChecks = checks;
        else delete review.continuityChecks;
    }
    const nextShots = mirror.shots.map((item, i) => (i === shotIndex ? { ...item, review: Object.keys(review).length ? review : undefined } : item));
    const nextMirror = validateStoryboardMirror({ ...mirror, shots: nextShots }) ?? mirror;
    const copy = [...nodes];
    copy[index] = { ...nodes[index], metadata: { ...nodes[index].metadata, storyboard: nextMirror } };
    return { nodes: copy };
}
