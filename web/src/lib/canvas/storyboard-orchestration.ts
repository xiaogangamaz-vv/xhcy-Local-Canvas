/**
 * 分镜编排（ComfyReel 第三批泳道 C）：每镜提示词合成与就绪判定、批量生成分镜图/
 * 视频的编排计划与逐镜拦截。全部纯逻辑：不发请求、不读配置，LLM 合成只组装消息
 * 与解析结果（调用方经既有文本渠道 requestImageQuestion 发送，且必须由用户明确
 * 动作触发）；批量派发只产计划与新建节点/连线，真正生成由调用方注入 runner
 * （生产 = handleGenerateNode 走既有任务系统排队，测试 = 假端点）。
 *
 * 口径：
 * - 就绪 = 分镜图提示词与运动提示词都已合成（非空）。缺什么逐镜列明，可定位。
 * - 本地合成是确定性拼装（标题/景别/场景/角色/氛围/台词），零费用、零调用；
 *   LLM 合成覆盖同一字段，用户确认付费文案后才发。
 * - 批量生图：从分镜表一键建组——每镜一个配置节点（提示词=分镜图提示词）成组，
 *   角色节点连线作参考；已有分镜图的镜跳过并显形（已有图作首帧口径在生视频侧）。
 * - 批量生视频：每镜一个视频配置节点，已有分镜图连线作首帧参考，角色节点作
 *   参考；资产缺失（无分镜图/角色节点已删）或参考数超已核模型上限时逐镜拦截
 *   并给出原因，不静默跳过；可生成的镜正常派发，失败不连坐（独立计费）。
 * - 锚定注入（泳道 D 残余接线）：调用方传入主体库 subjects 时，每镜提示词经
 *   buildAnchoredShotPrompt 注入锚定主体设定（图=分镜图提示词、视频=运动提示词
 *   作基础），锚定锁定图作为参考排在角色/首帧参考之后（与既有参考节点同图去重、
 *   锚定内同图去重），并计入参考限额；超限拦截带 anchoredCount 区分锁定图张数。
 *   无锚定（未传 subjects / 镜头无 subjectIds / 主体已删）的镜提示词、参考序与
 *   拦截 detail 与接线前逐字节一致。
 */

import { buildAtmospherePrompt } from "./atmosphere";
import { declaredReferenceLimit } from "./reference-limit";
import { anchoredSubjectReferences, buildAnchoredShotPrompt } from "./storyboard-assets";
import { readNodeStoryboardMirror, type StoryboardMirror, type StoryboardShotMirror } from "./storyboard-mirror";
import type { Subject } from "./subject-library";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

// ---------------------------------------------------------------- 就绪判定

export type ShotPromptMissing = "imagePrompt" | "motionPrompt";

export type ShotReadiness = {
    index: number;
    no: number;
    shotId?: string;
    title?: string;
    hasImagePrompt: boolean;
    hasMotionPrompt: boolean;
    missing: ShotPromptMissing[];
    ready: boolean;
};

export type StoryboardReadiness = {
    total: number;
    ready: number;
    imagePromptReady: number;
    motionPromptReady: number;
    shots: ShotReadiness[];
};

/** 每镜提示词合成状态与就绪计数（现算不落盘，字段被改坏自动回退）。 */
export function assessStoryboardReadiness(mirror: StoryboardMirror | null | undefined): StoryboardReadiness {
    const shots = Array.isArray(mirror?.shots) ? mirror.shots : [];
    const assessed = shots.map((shot, index) => {
        const hasImagePrompt = Boolean(shot?.imagePrompt?.trim());
        const hasMotionPrompt = Boolean(shot?.motionPrompt?.trim());
        const missing: ShotPromptMissing[] = [...(hasImagePrompt ? [] : (["imagePrompt"] as const)), ...(hasMotionPrompt ? [] : (["motionPrompt"] as const))];
        return { index, no: shot?.no ?? index + 1, shotId: shot?.id, title: shot?.title, hasImagePrompt, hasMotionPrompt, missing, ready: missing.length === 0 };
    });
    return {
        total: assessed.length,
        ready: assessed.filter((shot) => shot.ready).length,
        imagePromptReady: assessed.filter((shot) => shot.hasImagePrompt).length,
        motionPromptReady: assessed.filter((shot) => shot.hasMotionPrompt).length,
        shots: assessed,
    };
}

// ---------------------------------------------------------------- 本地合成

export type ShotPromptPair = { imagePrompt: string; motionPrompt: string };

function shotCharacterNames(shot: StoryboardShotMirror, nodesById: Map<string, CanvasNodeData>): string[] {
    return (shot.characterNodeIds || []).map((id) => nodesById.get(id)?.title?.trim()).filter((name): name is string => Boolean(name));
}

/**
 * 本地确定性合成一镜的双提示词：只用镜像已有字段拼装，不编造画面内容。
 * 标题缺失时回退「第 N 镜」占位——拼出的提示词仍可被用户/LLM 再改，
 * 但不会是空串（就绪判定只认非空，内容质量由用户核对）。
 */
export function composeShotPromptsLocally(shot: StoryboardShotMirror, nodes: readonly CanvasNodeData[] = []): ShotPromptPair {
    const nodesById = new Map((nodes || []).map((node) => [node.id, node]));
    const characters = shotCharacterNames(shot, nodesById);
    const atmosphere = shot.atmosphere ? buildAtmospherePrompt(shot.atmosphere, "zh") : "";
    const subject = shot.title?.trim() || `第 ${shot.no} 镜画面`;
    const imageParts = [
        shot.shotSize ? `${shot.shotSize}镜头` : "",
        subject,
        characters.length ? `出场角色：${characters.join("、")}（与角色锁定图保持一致）` : "",
        shot.sceneRef?.trim() ? `场景：${shot.sceneRef.trim()}` : "",
        atmosphere,
        "电影感构图，画面细节完整，主体清晰",
    ].filter(Boolean);
    const motionParts = [
        shot.shotSize ? `${shot.shotSize}镜头` : "",
        subject,
        characters.length ? `${characters.join("、")}按剧情自然动作，表演连贯` : "主体按剧情自然运动",
        shot.dialogue?.trim() ? `台词：「${shot.dialogue.trim()}」${shot.speaker?.trim() ? `（${shot.speaker.trim()}）` : ""}，口型与台词同步` : "",
        atmosphere,
        shot.duration ? `时长约 ${shot.duration} 秒` : "",
        "镜头运动平稳，动作连贯，无跳切",
    ].filter(Boolean);
    return { imagePrompt: imageParts.join("，"), motionPrompt: motionParts.join("，") };
}

/** 把合成结果写回分镜表节点镜像（只替换目标节点，其余同引用；无变化返回原数组）。 */
export function applyShotPrompts(nodes: readonly CanvasNodeData[], boardNodeId: string, promptsByIndex: ReadonlyMap<number, Partial<ShotPromptPair>>): CanvasNodeData[] {
    const index = (nodes || []).findIndex((node) => node?.id === boardNodeId);
    if (index < 0) return nodes as CanvasNodeData[];
    const mirror = readNodeStoryboardMirror(nodes[index]);
    if (!mirror) return nodes as CanvasNodeData[];
    let changed = false;
    const shots = mirror.shots.map((shot, shotIndex) => {
        const patch = promptsByIndex.get(shotIndex);
        if (!patch) return shot;
        const next = { ...shot };
        if (patch.imagePrompt?.trim() && patch.imagePrompt.trim() !== shot.imagePrompt) {
            next.imagePrompt = patch.imagePrompt.trim();
            changed = true;
        }
        if (patch.motionPrompt?.trim() && patch.motionPrompt.trim() !== shot.motionPrompt) {
            next.motionPrompt = patch.motionPrompt.trim();
            changed = true;
        }
        return next;
    });
    if (!changed) return nodes as CanvasNodeData[];
    const copy = [...nodes];
    copy[index] = { ...nodes[index], metadata: { ...nodes[index].metadata, storyboard: { ...mirror, shots } } };
    return copy;
}

// ---------------------------------------------------------------- LLM 合成

export type ShotSynthesisMessage = { role: "user"; content: string };

/**
 * LLM 合成请求消息：一次调用合成全部目标镜，要求严格 JSON 数组回包，
 * 每项带镜号 no 与双提示词。指令正文是发给模型的内容（中文），界面文案走 i18n。
 */
export function buildShotSynthesisMessages(mirror: StoryboardMirror, shotIndexes: readonly number[], nodes: readonly CanvasNodeData[] = []): ShotSynthesisMessage[] {
    const nodesById = new Map((nodes || []).map((node) => [node.id, node]));
    const lines = shotIndexes
        .map((index) => mirror.shots[index])
        .filter(Boolean)
        .map((shot) => {
            const characters = shotCharacterNames(shot, nodesById);
            const atmosphere = shot.atmosphere ? buildAtmospherePrompt(shot.atmosphere, "zh") : "";
            const fields = [
                `镜号 ${shot.no}`,
                shot.title?.trim() ? `标题：${shot.title.trim()}` : "",
                shot.shotSize ? `景别：${shot.shotSize}` : "",
                shot.duration ? `时长：${shot.duration} 秒` : "",
                characters.length ? `角色：${characters.join("、")}` : "",
                shot.sceneRef?.trim() ? `场景：${shot.sceneRef.trim()}` : "",
                atmosphere ? `氛围：${atmosphere}` : "",
                shot.dialogue?.trim() ? `台词：${shot.speaker?.trim() ? `${shot.speaker.trim()}：` : ""}${shot.dialogue.trim()}` : "",
                shot.imagePrompt?.trim() ? `现有分镜图提示词：${shot.imagePrompt.trim()}` : "",
                shot.motionPrompt?.trim() ? `现有运动提示词：${shot.motionPrompt.trim()}` : "",
            ].filter(Boolean);
            return `- ${fields.join("；")}`;
        });
    return [
        {
            role: "user",
            content: `你是短剧分镜提示词合成师。为下面每一镜合成两条提示词：imagePrompt（分镜图提示词：静态画面，含主体、景别构图、场景、光线氛围、风格）与 motionPrompt（视频运动提示词：主体动作过程、镜头运动、节奏、台词口型同步）。保留原意与角色/场景设定，不要编造原文没有的品牌、文字或人物；已有提示词的镜在其基础上补齐完善。\n\n镜头清单：\n${lines.join("\n")}\n\n只输出 JSON 数组，不要解释、不要代码块：[{"no":镜号,"imagePrompt":"...","motionPrompt":"..."}]`,
        },
    ];
}

export type ShotSynthesisParseResult = {
    /** 镜号 → 双提示词（只收双字段都非空的项）。 */
    byNo: Map<number, ShotPromptPair>;
    /** 回包里出现但字段不全被丢弃的镜号（显形用，不静默）。 */
    droppedNos: number[];
};

/** 解析 LLM 合成回包：容忍代码块围栏与前后杂文，结构坏了返回空结果+丢弃清单。 */
export function parseShotSynthesisResult(text: string): ShotSynthesisParseResult {
    const byNo = new Map<number, ShotPromptPair>();
    const droppedNos: number[] = [];
    const raw = (text || "").trim();
    const start = raw.indexOf("[");
    const end = raw.lastIndexOf("]");
    if (start < 0 || end <= start) return { byNo, droppedNos };
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw.slice(start, end + 1));
    } catch {
        return { byNo, droppedNos };
    }
    if (!Array.isArray(parsed)) return { byNo, droppedNos };
    for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const entry = item as Record<string, unknown>;
        const no = typeof entry.no === "number" && Number.isFinite(entry.no) ? entry.no : undefined;
        const imagePrompt = typeof entry.imagePrompt === "string" ? entry.imagePrompt.trim() : "";
        const motionPrompt = typeof entry.motionPrompt === "string" ? entry.motionPrompt.trim() : "";
        if (no === undefined) continue;
        if (!imagePrompt || !motionPrompt) {
            droppedNos.push(no);
            continue;
        }
        byNo.set(no, { imagePrompt, motionPrompt });
    }
    return { byNo, droppedNos };
}

// ---------------------------------------------------------------- 批量编排

export type BatchBlockReason = "missing_shot_id" | "duplicate_shot_id" | "missing_image_prompt" | "missing_motion_prompt" | "missing_storyboard_image" | "missing_character_asset" | "reference_over_limit" | "already_has_image" | "already_has_video";

/** 锚定锁定图参考（主体库引用，建组时落图片节点连线；同图跨镜共享一个节点）。 */
export type AnchoredShotReference = ReturnType<typeof anchoredSubjectReferences>[number];

export type BatchShotPlan = {
    index: number;
    no: number;
    shotId?: string;
    title?: string;
    /** 可派发时为生成提示词（有锚定时已注入主体设定）；被拦截时缺省。 */
    prompt?: string;
    /** 参考节点 id（角色/首帧图），派发时连线到新建配置节点。 */
    referenceNodeIds: string[];
    /** 锚定锁定图参考（排在 referenceNodeIds 之后）；无锚定时缺省，不改变既有形状。 */
    anchoredReferences?: AnchoredShotReference[];
    blocked?: { reason: BatchBlockReason; detail?: string; /** 超限拦截中锚定锁定图占的张数（与角色/首帧参考区分显形）。 */ anchoredCount?: number };
};

/** 批量计划选项：subjects 缺省 = 不做锚定注入（行为与接线前一致）；lang 定注入文案语言。 */
export type StoryboardBatchOptions = { model?: string; includeExisting?: boolean; subjects?: readonly Subject[]; lang?: "zh" | "en" };

export type StoryboardBatchPlan = {
    kind: "image" | "video";
    dispatch: BatchShotPlan[];
    blocked: BatchShotPlan[];
};

/** A3：派发前镜头 ID 必须存在且在本表内唯一，否则结果无法按稳定 ID 回绑，逐镜拦截。 */
function shotIdBlock(mirror: StoryboardMirror, shot: StoryboardShotMirror): { reason: BatchBlockReason } | null {
    if (!shot.id?.trim()) return { reason: "missing_shot_id" };
    if (mirror.shots.filter((item) => item.id === shot.id).length > 1) return { reason: "duplicate_shot_id" };
    return null;
}

function nodeHasMedia(node: CanvasNodeData | undefined): boolean {
    return Boolean(node?.metadata?.content || node?.metadata?.storageKey || node?.metadata?.images?.some((image) => image.content || image.storageKey));
}

/** 媒体去重键：同一张图在节点/锁定图两侧以 storageKey 或 url 任一形态出现都认同一。 */
function mediaKeysOfNode(node: CanvasNodeData | undefined): string[] {
    if (!node) return [];
    const keys = [node.metadata?.content, node.metadata?.storageKey, ...(node.metadata?.images ?? []).flatMap((image) => [image.content, image.storageKey])];
    return keys.filter((key): key is string => Boolean(key));
}

const anchoredMediaKey = (reference: AnchoredShotReference): string => reference.storageKey || reference.url || reference.assetId || "";

/**
 * 一镜的锚定锁定图参考：与既有参考节点（角色/首帧）同图去重（角色节点已带该图
 * 时不再重复下发），锚定内同图多视图条目只留第一张（生成参考按图计、不按视图计）。
 * 未传 subjects / 无锚定主体时返回空数组，调用方据此保持原行为。
 */
function anchoredReferencesForShot(shot: StoryboardShotMirror, subjects: readonly Subject[] | undefined, existingReferenceNodes: readonly (CanvasNodeData | undefined)[]): AnchoredShotReference[] {
    if (!subjects?.length || !shot.subjectIds?.length) return [];
    const taken = new Set(existingReferenceNodes.flatMap(mediaKeysOfNode));
    const references: AnchoredShotReference[] = [];
    for (const reference of anchoredSubjectReferences(shot, subjects)) {
        const key = anchoredMediaKey(reference);
        if (!key || taken.has(key) || (reference.url && taken.has(reference.url)) || (reference.storageKey && taken.has(reference.storageKey))) continue;
        taken.add(key);
        if (reference.url) taken.add(reference.url);
        if (reference.storageKey) taken.add(reference.storageKey);
        references.push(reference);
    }
    return references;
}

/** 超限拦截形状：无锚定时与接线前逐字节一致，有锚定时附 anchoredCount 区分。 */
function overLimitBlocked(total: number, limit: number, anchoredCount: number): NonNullable<BatchShotPlan["blocked"]> {
    return { reason: "reference_over_limit", detail: `${total}/${limit}`, ...(anchoredCount > 0 ? { anchoredCount } : {}) };
}

/**
 * 批量生成分镜图计划：缺分镜图提示词拦截；已有分镜图（产物节点还在且有媒体）
 * 跳过并显形（不重复付费）；角色节点已删拦截（资产缺失）；参考数（角色 +
 * 锚定锁定图，去重后）超已核图片模型上限拦截。model 未核上限时不拦截
 * （与 reference-limit 同口径）。有锚定时提示词注入主体设定、锁定图随参考下发。
 */
export function planStoryboardImageBatch(mirror: StoryboardMirror, nodes: readonly CanvasNodeData[], options: StoryboardBatchOptions = {}): StoryboardBatchPlan {
    const nodesById = new Map((nodes || []).map((node) => [node.id, node]));
    const limit = declaredReferenceLimit(options.model);
    const dispatch: BatchShotPlan[] = [];
    const blocked: BatchShotPlan[] = [];
    mirror.shots.forEach((shot, index) => {
        const base = { index, no: shot.no, shotId: shot.id, title: shot.title, referenceNodeIds: [] as string[] };
        const idBlock = shotIdBlock(mirror, shot);
        if (idBlock) return blocked.push({ ...base, blocked: idBlock });
        const prompt = shot.imagePrompt?.trim();
        if (!prompt) return blocked.push({ ...base, blocked: { reason: "missing_image_prompt" } });
        const existing = shot.imageNodeId ? nodesById.get(shot.imageNodeId) : undefined;
        if (!options.includeExisting && existing && nodeHasMedia(existing)) return blocked.push({ ...base, blocked: { reason: "already_has_image" } });
        const characterIds = shot.characterNodeIds || [];
        const missingCharacters = characterIds.filter((id) => !nodesById.has(id));
        if (missingCharacters.length) return blocked.push({ ...base, blocked: { reason: "missing_character_asset", detail: missingCharacters.join(",") } });
        const anchoredReferences = anchoredReferencesForShot(
            shot,
            options.subjects,
            characterIds.map((id) => nodesById.get(id)),
        );
        const referenceCount = characterIds.length + anchoredReferences.length;
        if (limit !== undefined && referenceCount > limit) return blocked.push({ ...base, blocked: overLimitBlocked(referenceCount, limit, anchoredReferences.length) });
        dispatch.push({
            ...base,
            prompt: options.subjects?.length && shot.subjectIds?.length ? buildAnchoredShotPrompt(shot, options.subjects, options.lang ?? "zh", prompt) : prompt,
            referenceNodeIds: [...characterIds],
            ...(anchoredReferences.length ? { anchoredReferences } : {}),
        });
    });
    return { kind: "image", dispatch, blocked };
}

/**
 * 批量生成视频计划与逐镜拦截：缺运动提示词、无分镜图首帧（产物缺失/无媒体）、
 * 角色资产已删、参考数（首帧图+角色+锚定锁定图，去重后）超已核上限，逐镜拦截
 * 并给原因；已有视频产物跳过显形。可生成的镜参考序 = 首帧图在前、角色随后、
 * 锚定锁定图最后；有锚定时运动提示词注入主体设定。
 */
export function planStoryboardVideoBatch(mirror: StoryboardMirror, nodes: readonly CanvasNodeData[], options: StoryboardBatchOptions = {}): StoryboardBatchPlan {
    const nodesById = new Map((nodes || []).map((node) => [node.id, node]));
    const limit = declaredReferenceLimit(options.model);
    const dispatch: BatchShotPlan[] = [];
    const blocked: BatchShotPlan[] = [];
    mirror.shots.forEach((shot, index) => {
        const base = { index, no: shot.no, shotId: shot.id, title: shot.title, referenceNodeIds: [] as string[] };
        const idBlock = shotIdBlock(mirror, shot);
        if (idBlock) return blocked.push({ ...base, blocked: idBlock });
        const prompt = shot.motionPrompt?.trim();
        if (!prompt) return blocked.push({ ...base, blocked: { reason: "missing_motion_prompt" } });
        const existingVideo = shot.videoNodeId ? nodesById.get(shot.videoNodeId) : undefined;
        if (!options.includeExisting && existingVideo && nodeHasMedia(existingVideo)) return blocked.push({ ...base, blocked: { reason: "already_has_video" } });
        const firstFrame = shot.imageNodeId ? nodesById.get(shot.imageNodeId) : undefined;
        if (!firstFrame || !nodeHasMedia(firstFrame)) return blocked.push({ ...base, blocked: { reason: "missing_storyboard_image" } });
        const characterIds = shot.characterNodeIds || [];
        const missingCharacters = characterIds.filter((id) => !nodesById.has(id));
        if (missingCharacters.length) return blocked.push({ ...base, blocked: { reason: "missing_character_asset", detail: missingCharacters.join(",") } });
        const referenceNodeIds = [firstFrame.id, ...characterIds];
        const anchoredReferences = anchoredReferencesForShot(
            shot,
            options.subjects,
            referenceNodeIds.map((id) => nodesById.get(id)),
        );
        const referenceCount = referenceNodeIds.length + anchoredReferences.length;
        if (limit !== undefined && referenceCount > limit) return blocked.push({ ...base, blocked: overLimitBlocked(referenceCount, limit, anchoredReferences.length) });
        dispatch.push({
            ...base,
            prompt: options.subjects?.length && shot.subjectIds?.length ? buildAnchoredShotPrompt(shot, options.subjects, options.lang ?? "zh", prompt) : prompt,
            referenceNodeIds,
            ...(anchoredReferences.length ? { anchoredReferences } : {}),
        });
    });
    return { kind: "video", dispatch, blocked };
}

export type BatchBuildResult = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    groupId: string;
    /** 派发清单：新建配置节点 id + 模式 + 提示词（调用方逐个走既有生成路径）。 */
    dispatch: Array<{ nodeId: string; mode: "image" | "video"; prompt: string; shotNo: number; shotIndex: number; shotId: string }>;
};

const BATCH_CONFIG_WIDTH = 340;
const BATCH_CONFIG_HEIGHT = 240;
const BATCH_GAP = 48;
const BATCH_GROUP_PADDING = 32;
const BATCH_ANCHORED_WIDTH = 240;
const BATCH_ANCHORED_HEIGHT = 180;
const BATCH_ANCHORED_GAP = 24;

/**
 * 从批量计划建组：一个分组框 + 每镜一个配置节点（网格排布、groupId 归属、
 * groupOrder 记镜序），参考节点连线到对应配置节点。锚定锁定图在组内配置网格
 * 下方落图片节点（同图跨镜共享一个节点、逐镜连线，连接序排在角色/首帧参考
 * 之后，与计划参考序一致）；无锚定时节点/连线/布局与接线前完全一致。
 * 纯构造不派发；id 由调用方注入工厂（生产 nanoid/时间戳，测试确定性 id）。
 * 标题文案由调用方传入（i18n 在组件层），本层不拼界面文案；锁定图节点标题
 * 用主体库引用 label（数据本身，非界面文案）。
 */
export function buildStoryboardBatchNodes(
    plan: StoryboardBatchPlan,
    options: { origin: { x: number; y: number }; groupTitle: string; shotTitle: (shot: BatchShotPlan) => string; createId: (kind: "group" | "config" | "connection" | "reference", shot?: BatchShotPlan) => string },
): BatchBuildResult {
    const columns = Math.max(1, Math.ceil(Math.sqrt(plan.dispatch.length || 1)));
    const rows = Math.max(1, Math.ceil(plan.dispatch.length / columns));
    const groupId = options.createId("group");
    // 锚定锁定图去重清单（首现序）：同图被多镜锚定只落一个图片节点。
    const anchoredUnique: AnchoredShotReference[] = [];
    const anchoredNodeIdByKey = new Map<string, string>();
    for (const shot of plan.dispatch) {
        for (const reference of shot.anchoredReferences ?? []) {
            const key = anchoredMediaKey(reference);
            if (!key || anchoredNodeIdByKey.has(key)) continue;
            anchoredNodeIdByKey.set(key, options.createId("reference", shot));
            anchoredUnique.push(reference);
        }
    }
    const anchoredRows = anchoredUnique.length ? Math.ceil(anchoredUnique.length / columns) : 0;
    const innerWidth = columns * BATCH_CONFIG_WIDTH + (columns - 1) * BATCH_GAP;
    const innerHeight = rows * BATCH_CONFIG_HEIGHT + (rows - 1) * BATCH_GAP + (anchoredRows ? BATCH_GAP + anchoredRows * BATCH_ANCHORED_HEIGHT + (anchoredRows - 1) * BATCH_ANCHORED_GAP : 0);
    const groupNode: CanvasNodeData = {
        id: groupId,
        type: CanvasNodeType.Group,
        title: options.groupTitle,
        position: { x: options.origin.x, y: options.origin.y },
        width: innerWidth + BATCH_GROUP_PADDING * 2,
        height: innerHeight + BATCH_GROUP_PADDING * 2,
        metadata: { status: "idle" },
    };
    const nodes: CanvasNodeData[] = [groupNode];
    const connections: CanvasConnection[] = [];
    const dispatch: BatchBuildResult["dispatch"] = [];
    plan.dispatch.forEach((shot, order) => {
        const column = order % columns;
        const row = Math.floor(order / columns);
        const configId = options.createId("config", shot);
        nodes.push({
            id: configId,
            type: CanvasNodeType.Config,
            title: options.shotTitle(shot),
            position: {
                x: options.origin.x + BATCH_GROUP_PADDING + column * (BATCH_CONFIG_WIDTH + BATCH_GAP),
                y: options.origin.y + BATCH_GROUP_PADDING + row * (BATCH_CONFIG_HEIGHT + BATCH_GAP),
            },
            width: BATCH_CONFIG_WIDTH,
            height: BATCH_CONFIG_HEIGHT,
            metadata: {
                content: "",
                status: "idle",
                generationMode: plan.kind,
                composerContent: shot.prompt || "",
                prompt: shot.prompt || "",
                groupId,
                groupOrder: order,
                shotId: shot.shotId,
                shotNo: shot.no,
            },
        });
        for (const referenceId of shot.referenceNodeIds) {
            connections.push({ id: options.createId("connection", shot), fromNodeId: referenceId, toNodeId: configId });
        }
        for (const reference of shot.anchoredReferences ?? []) {
            const referenceNodeId = anchoredNodeIdByKey.get(anchoredMediaKey(reference));
            if (referenceNodeId) connections.push({ id: options.createId("connection", shot), fromNodeId: referenceNodeId, toNodeId: configId });
        }
        dispatch.push({ nodeId: configId, mode: plan.kind, prompt: shot.prompt || "", shotNo: shot.no, shotIndex: shot.index, shotId: shot.shotId || "" });
    });
    anchoredUnique.forEach((reference, index) => {
        const column = index % columns;
        const row = Math.floor(index / columns);
        nodes.push({
            id: anchoredNodeIdByKey.get(anchoredMediaKey(reference)) as string,
            type: CanvasNodeType.Image,
            title: reference.label,
            position: {
                x: options.origin.x + BATCH_GROUP_PADDING + column * (BATCH_ANCHORED_WIDTH + BATCH_ANCHORED_GAP),
                y: options.origin.y + BATCH_GROUP_PADDING + rows * BATCH_CONFIG_HEIGHT + (rows - 1) * BATCH_GAP + BATCH_GAP + row * (BATCH_ANCHORED_HEIGHT + BATCH_ANCHORED_GAP),
            },
            width: BATCH_ANCHORED_WIDTH,
            height: BATCH_ANCHORED_HEIGHT,
            metadata: { content: reference.url, storageKey: reference.storageKey, mimeType: "image/png", groupId },
        });
    });
    return { nodes, connections, groupId, dispatch };
}

export type BatchRunOutcome = {
    succeeded: string[];
    failed: Array<{ nodeId: string; message: string }>;
};

/**
 * 批量派发执行：全部并行提交既有任务系统（并发/排队由任务系统管），
 * 单镜失败不连坐其余镜（独立计费口径）；失败原文逐条带回显形。
 * runOne 由调用方注入（生产 = handleGenerateNode + 回读状态判成败）。
 */
export async function runStoryboardBatch<T extends { nodeId: string }>(items: readonly T[], runOne: (item: T) => Promise<void>): Promise<BatchRunOutcome> {
    const settled = await Promise.allSettled(items.map((item) => runOne(item)));
    const succeeded: string[] = [];
    const failed: BatchRunOutcome["failed"] = [];
    settled.forEach((result, index) => {
        if (result.status === "fulfilled") succeeded.push(items[index].nodeId);
        else failed.push({ nodeId: items[index].nodeId, message: result.reason instanceof Error ? result.reason.message : String(result.reason) });
    });
    return { succeeded, failed };
}

export type ShotRef = { projectId?: string; boardNodeId: string; shotId: string };
export type UnclaimedShotProduct = { shotId: string; resultNodeId: string; reason: "shot_missing" | "board_missing" };

/**
 * 批量产物回绑（A3）：按稳定 shot.id 写回镜像（imageNodeId/videoNodeId + 状态
 * 升级），调序/倒序完成不串镜。只升级不降级：绑图不覆盖已有 video_done；
 * 绑视频直接 video_done。镜头/分镜表已不存在的结果进待认领清单（结果节点
 * 本身保留在画布，不覆盖任何新版本），调用方必须显形。无变化返回原数组。
 */
export function bindStoryboardShotProductsDetailed(nodes: readonly CanvasNodeData[], boardNodeId: string, kind: "image" | "video", productByShotId: ReadonlyMap<string, string>): { nodes: CanvasNodeData[]; unclaimed: UnclaimedShotProduct[] } {
    const unclaimed: UnclaimedShotProduct[] = [];
    const index = (nodes || []).findIndex((node) => node?.id === boardNodeId);
    if (!productByShotId.size) return { nodes: nodes as CanvasNodeData[], unclaimed };
    if (index < 0) {
        productByShotId.forEach((resultNodeId, shotId) => unclaimed.push({ shotId, resultNodeId, reason: "board_missing" }));
        return { nodes: nodes as CanvasNodeData[], unclaimed };
    }
    const mirror = readNodeStoryboardMirror(nodes[index]);
    if (!mirror) {
        productByShotId.forEach((resultNodeId, shotId) => unclaimed.push({ shotId, resultNodeId, reason: "board_missing" }));
        return { nodes: nodes as CanvasNodeData[], unclaimed };
    }
    const knownIds = new Set(mirror.shots.map((shot) => shot.id).filter(Boolean));
    productByShotId.forEach((resultNodeId, shotId) => {
        if (!knownIds.has(shotId)) unclaimed.push({ shotId, resultNodeId, reason: "shot_missing" });
    });
    let changed = false;
    const shots = mirror.shots.map((shot) => {
        const productId = shot.id ? productByShotId.get(shot.id) : undefined;
        if (!productId) return shot;
        if (kind === "image") {
            if (shot.imageNodeId === productId) return shot;
            changed = true;
            return { ...shot, imageNodeId: productId, state: shot.state === "video_done" ? shot.state : ("image_done" as const) };
        }
        if (shot.videoNodeId === productId && shot.state === "video_done") return shot;
        changed = true;
        return { ...shot, videoNodeId: productId, state: "video_done" as const };
    });
    if (!changed) return { nodes: nodes as CanvasNodeData[], unclaimed };
    const copy = [...nodes];
    copy[index] = { ...nodes[index], metadata: { ...nodes[index].metadata, storyboard: { ...mirror, shots } } };
    return { nodes: copy, unclaimed };
}

export function bindStoryboardShotProducts(nodes: readonly CanvasNodeData[], boardNodeId: string, kind: "image" | "video", productByShotId: ReadonlyMap<string, string>): CanvasNodeData[] {
    return bindStoryboardShotProductsDetailed(nodes, boardNodeId, kind, productByShotId).nodes;
}

/**
 * 同镜尝试注册表（A3）：同一镜重做时新尝试取代旧尝试，旧请求迟到完成时
 * isCurrent 为 false，结果转待认领、不得覆盖新版本。尝试标识只在本页会话内
 * 有效；任务级身份仍用既有 clientOperationId，不另造任务身份。
 */
export function createShotAttemptRegistry() {
    const current = new Map<string, number>();
    let seq = 0;
    const key = (boardNodeId: string, shotId: string) => `${boardNodeId}\u0000${shotId}`;
    return {
        begin(boardNodeId: string, shotId: string): number {
            seq += 1;
            current.set(key(boardNodeId, shotId), seq);
            return seq;
        },
        isCurrent(boardNodeId: string, shotId: string, attempt: number): boolean {
            return current.get(key(boardNodeId, shotId)) === attempt;
        },
    };
}
