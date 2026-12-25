/**
 * 分镜故事板视图模型：把分镜表节点的结构化镜像（storyboard-mirror）+ 画布节点列表
 * 构建成镜头卡片墙要渲染的数据——组件只渲染不判断。
 * 口径与 deriveStoryboardStages 一致：产物「有无」只看镜像引用指向的节点是否还存在，
 * 节点已删如实标 missing，不抛错、不臆造；卡片顺序就是镜像顺序（改稿排序归后处理层与 Agent）。
 */

import { ATMOSPHERE_TIMES, ATMOSPHERE_WEATHERS, LIGHTING_PRESETS } from "./atmosphere";
import { findStoryboardMirrorNodes, type StoryboardMirror, type StoryboardShotMirror, type StoryboardShotState } from "./storyboard-mirror";
import type { CanvasNodeData } from "@/types/canvas";

/** 全部镜头状态（总览计数与状态筛选的固定顺序）。 */
export const STORYBOARD_SHOT_STATES: readonly StoryboardShotState[] = ["draft", "ready", "generating", "image_done", "video_done", "failed"];

/**
 * 卡片缩略图来源（同步可得的部分）：storageKey 供组件用 previewUrlFor 取本地 WebP 缩略图，
 * contentUrl 是节点上现成的直连地址（图片主图 content / 视频 content）。
 * 只有 storageKey 的视频没有同步预览，组件侧降级为图标占位。
 */
export type StoryboardCardThumbnail = {
    kind: "image" | "video";
    nodeId: string;
    storageKey?: string;
    contentUrl?: string;
};

export type StoryboardCardModel = {
    /** React key：优先镜头稳定 id，早期镜像无 id 时用镜号+序号兜底。 */
    key: string;
    shotId?: string;
    no: number;
    title?: string;
    shotSize?: string;
    /** 时长（秒），镜像没写时缺省。 */
    durationSec?: number;
    /** 本镜台词（镜像 dialogue 原样透传），没写时缺省。 */
    dialogue?: string;
    /** 说话人（镜像 speaker 原样透传），没写时缺省。 */
    speaker?: string;
    /** 氛围展示标签：时间·天气·光照的词表 label 按序拼接；镜头没标氛围时为 ""。 */
    atmosphereLabel: string;
    state: StoryboardShotState;
    imageNodeId?: string;
    videoNodeId?: string;
    /** 引用存在且节点还在画布上。 */
    hasImage: boolean;
    hasVideo: boolean;
    /** 引用还在但节点已被删除（数据如实标记，组件侧提示产物缺失）。 */
    imageMissing: boolean;
    videoMissing: boolean;
    /** 展示用缩略图：有视频产物优先视频（成片是最终产物），否则图片；产物无可用媒体时缺省。 */
    thumbnail?: StoryboardCardThumbnail;
    /** 点击卡片的定位目标：视频产物 > 图片产物；都没有时缺省（组件回退到分镜表节点）。 */
    focusNodeId?: string;
};

export type StoryboardBoardSummary = {
    totalShots: number;
    /** 六个状态全键计数（没有的为 0）。 */
    stateCounts: Record<StoryboardShotState, number>;
    withImage: number;
    withVideo: number;
    /** 有产物引用但节点已删的镜头数（图或视频任一缺失计 1）。 */
    missingProductShots: number;
    /** 只累计写了时长的镜头。 */
    totalDurationSec: number;
    durationShots: number;
};

export type StoryboardBoardModel = {
    /** 分镜表节点 id。 */
    nodeId: string;
    /** 分镜表节点标题。 */
    title: string;
    step: number;
    cards: StoryboardCardModel[];
    summary: StoryboardBoardSummary;
};

function productThumbnail(kind: "image" | "video", node: CanvasNodeData | undefined): StoryboardCardThumbnail | undefined {
    if (!node) return undefined;
    const metadata = node.metadata;
    if (kind === "image") {
        // 与 jianying-project 的 imageSource 同口径：主图优先，节点自身字段兜底。
        const images = metadata?.images || [];
        const primary = images.find((image) => image.id === (metadata?.primaryImageId || images[0]?.id));
        const storageKey = primary?.storageKey || metadata?.storageKey || undefined;
        const contentUrl = primary?.content || metadata?.content || undefined;
        return storageKey || contentUrl ? { kind, nodeId: node.id, storageKey, contentUrl } : undefined;
    }
    const storageKey = metadata?.storageKey || undefined;
    const contentUrl = metadata?.content || undefined;
    return storageKey || contentUrl ? { kind, nodeId: node.id, storageKey, contentUrl } : undefined;
}

/** 氛围 id → 展示标签：查 atmosphere.ts 词表的中文 label，按 时间·天气·光照 顺序拼，没标的项跳过。 */
function atmosphereLabelOf(shot: StoryboardShotMirror): string {
    const atmo = shot.atmosphere;
    if (!atmo) return "";
    const labels = [
        ATMOSPHERE_TIMES.find((entry) => entry.id === atmo.timeId)?.label,
        ATMOSPHERE_WEATHERS.find((entry) => entry.id === atmo.weatherId)?.label,
        LIGHTING_PRESETS.find((entry) => entry.id === atmo.lightingId)?.label,
    ].filter((label): label is string => !!label);
    return labels.join(" · ");
}

function buildCard(shot: StoryboardShotMirror, index: number, nodesById: Map<string, CanvasNodeData>): StoryboardCardModel {
    const imageNode = shot.imageNodeId ? nodesById.get(shot.imageNodeId) : undefined;
    const videoNode = shot.videoNodeId ? nodesById.get(shot.videoNodeId) : undefined;
    const hasImage = !!imageNode;
    const hasVideo = !!videoNode;
    return {
        key: shot.id || `no-${shot.no}-${index}`,
        shotId: shot.id,
        no: shot.no,
        title: shot.title,
        shotSize: shot.shotSize,
        durationSec: typeof shot.duration === "number" && Number.isFinite(shot.duration) ? shot.duration : undefined,
        dialogue: shot.dialogue,
        speaker: shot.speaker,
        atmosphereLabel: atmosphereLabelOf(shot),
        state: shot.state || "draft",
        imageNodeId: shot.imageNodeId,
        videoNodeId: shot.videoNodeId,
        hasImage,
        hasVideo,
        imageMissing: !!shot.imageNodeId && !imageNode,
        videoMissing: !!shot.videoNodeId && !videoNode,
        thumbnail: (hasVideo ? productThumbnail("video", videoNode) : undefined) || (hasImage ? productThumbnail("image", imageNode) : undefined),
        focusNodeId: videoNode?.id || imageNode?.id,
    };
}

/** 单个镜像 → 卡片列表 + 总览统计。镜像为 null/undefined 时返回空卡片与全零统计。 */
export function buildStoryboardBoard(mirror: StoryboardMirror | null | undefined, nodes: readonly CanvasNodeData[]): { cards: StoryboardCardModel[]; summary: StoryboardBoardSummary } {
    const nodesById = new Map((nodes || []).map((node) => [node.id, node]));
    const shots = Array.isArray(mirror?.shots) ? mirror.shots : [];
    const cards = shots.map((shot, index) => buildCard(shot, index, nodesById));
    const stateCounts = Object.fromEntries(STORYBOARD_SHOT_STATES.map((state) => [state, 0])) as Record<StoryboardShotState, number>;
    for (const card of cards) stateCounts[card.state] = (stateCounts[card.state] || 0) + 1;
    const durations = cards.filter((card) => card.durationSec !== undefined);
    return {
        cards,
        summary: {
            totalShots: cards.length,
            stateCounts,
            withImage: cards.filter((card) => card.hasImage).length,
            withVideo: cards.filter((card) => card.hasVideo).length,
            missingProductShots: cards.filter((card) => card.imageMissing || card.videoMissing).length,
            totalDurationSec: durations.reduce((sum, card) => sum + (card.durationSec || 0), 0),
            durationShots: durations.length,
        },
    };
}

/** 从节点列表挑出全部分镜表节点并逐个构建故事板模型（顺序同节点列表）；没有有效镜像时返回空数组。 */
export function buildStoryboardBoards(nodes: readonly CanvasNodeData[]): StoryboardBoardModel[] {
    return findStoryboardMirrorNodes(nodes || []).map(({ node, mirror }) => ({
        nodeId: node.id,
        title: node.title,
        step: mirror.step,
        ...buildStoryboardBoard(mirror, nodes),
    }));
}

// ---------------------------------------------------------------- C1 生产清单

import type { AdoptedTake, ShotReview } from "./storyboard-mirror";

/**
 * 生产主状态（互斥，一镜只归一类，统计之和 = 总镜数）：
 * missing 缺片（无可读候选）/ pending_review 待审（有候选未采用）/ reshoot 补拍 /
 * verify 待核实（提交结果未知）/ adopted_undelivered 已选未交 / delivered 已交付 /
 * adopted_invalid 采用失效（采用文件已删/存储键对不上，绝不自动换版）。
 */
export type ShotProductionStatus = "missing" | "pending_review" | "reshoot" | "verify" | "adopted_undelivered" | "delivered" | "adopted_invalid";
export const SHOT_PRODUCTION_STATUSES: readonly ShotProductionStatus[] = ["missing", "pending_review", "reshoot", "verify", "adopted_undelivered", "delivered", "adopted_invalid"];

/** 异常标签（允许重叠，与主状态分开计数）。 */
export type ShotProductionTag = "missing_media" | "verify" | "reshoot" | "adopted_invalid" | "reference_missing" | "continuity_unchecked";

export type ShotProductionRow = {
    shotId?: string;
    key: string;
    no: number;
    title?: string;
    /** 计划秒数（镜像 duration）。 */
    plannedSec?: number;
    /** 实际秒数：采用版优先，否则当前主槽；无实测缺省。 */
    actualSec?: number;
    candidateCount: number;
    readyCandidateCount: number;
    /** 采用版展示名 V1/V2…（按候选槽序）；无采用缺省。 */
    adoptedLabel?: string;
    adopted?: AdoptedTake;
    review?: ShotReview;
    status: ShotProductionStatus;
    tags: ShotProductionTag[];
    thumbnail?: StoryboardCardThumbnail;
    focusNodeId?: string;
    videoNodeId?: string;
};

export type ShotProductionSummary = {
    total: number;
    byStatus: Record<ShotProductionStatus, number>;
    byTag: Record<ShotProductionTag, number>;
};

function adoptedSlotState(adopted: AdoptedTake, nodesById: Map<string, CanvasNodeData>): { valid: boolean; durationMs?: number; label?: string; contentUrl?: string } {
    const node = nodesById.get(adopted.nodeId);
    if (!node) return { valid: false };
    const slots = node.metadata?.videos || [];
    if (adopted.slotId) {
        const index = slots.findIndex((slot) => slot.id === adopted.slotId);
        const slot = slots[index];
        if (!slot || slot.storageKey !== adopted.storageKey || slot.status === "error") return { valid: false, label: index >= 0 ? `V${index + 1}` : undefined };
        return { valid: true, durationMs: slot.durationMs, label: `V${index + 1}`, contentUrl: slot.content || undefined };
    }
    if (node.metadata?.storageKey !== adopted.storageKey) return { valid: false };
    return { valid: true, durationMs: node.metadata?.durationMs, label: "V1", contentUrl: node.metadata?.content || undefined };
}

/**
 * 生产清单行派生（C1）：任务状态、媒体可读、人工采用、已交付分别派生，互不冒充。
 * deliveredStorageKeyByShotId 来自已确认交付基线（C3）：采用存储键与基线一致才算已交付，
 * 换版后自动回落已选未交。verifyShotIds 来自任务中心 submission_unknown 记录。
 */
export function buildShotProductionRows(
    mirror: StoryboardMirror | null | undefined,
    nodes: readonly CanvasNodeData[],
    options: { deliveredStorageKeyByShotId?: ReadonlyMap<string, string>; verifyShotIds?: ReadonlySet<string> } = {},
): { rows: ShotProductionRow[]; summary: ShotProductionSummary } {
    const nodesById = new Map((nodes || []).map((node) => [node.id, node]));
    const shots = Array.isArray(mirror?.shots) ? mirror.shots : [];
    const { cards } = buildStoryboardBoard(mirror, nodes || []);
    const rows = shots.map((shot, index): ShotProductionRow => {
        const card = cards[index];
        const videoNode = shot.videoNodeId ? nodesById.get(shot.videoNodeId) : undefined;
        const slots = videoNode?.metadata?.videos || [];
        const readySlots = slots.filter((slot) => slot.status === "success" && (slot.storageKey || slot.content));
        const candidateCount = slots.length || (videoNode?.metadata?.storageKey || videoNode?.metadata?.content ? 1 : 0);
        const readyCandidateCount = slots.length ? readySlots.length : candidateCount && videoNode?.metadata?.status !== "error" ? 1 : 0;
        const adopted = shot.review?.adopted;
        const adoptedState = adopted ? adoptedSlotState(adopted, nodesById) : undefined;
        const verify = Boolean(shot.id && options.verifyShotIds?.has(shot.id));
        const delivered = Boolean(adopted && adoptedState?.valid && shot.id && options.deliveredStorageKeyByShotId?.get(shot.id) === adopted.storageKey);
        const tags: ShotProductionTag[] = [];
        if (!readyCandidateCount && !adoptedState?.valid) tags.push("missing_media");
        if (verify) tags.push("verify");
        if (shot.review?.reshootReason) tags.push("reshoot");
        if (adopted && !adoptedState?.valid) tags.push("adopted_invalid");
        if (card?.imageMissing) tags.push("reference_missing");
        if (adopted && (shot.review?.continuityChecks?.length || 0) < 6) tags.push("continuity_unchecked");
        const status: ShotProductionStatus =
            adopted && !adoptedState?.valid
                ? "adopted_invalid"
                : shot.review?.reshootReason
                  ? "reshoot"
                  : delivered
                    ? "delivered"
                    : adopted
                      ? "adopted_undelivered"
                      : verify
                        ? "verify"
                        : readyCandidateCount
                          ? "pending_review"
                          : "missing";
        const primaryDurationMs = slots.find((slot) => slot.id === videoNode?.metadata?.primaryVideoId)?.durationMs ?? videoNode?.metadata?.durationMs;
        const actualMs = adoptedState?.valid ? adoptedState.durationMs : primaryDurationMs;
        return {
            shotId: shot.id,
            key: card?.key || shot.id || `no-${shot.no}-${index}`,
            no: shot.no,
            title: shot.title,
            plannedSec: card?.durationSec,
            actualSec: typeof actualMs === "number" && actualMs > 0 ? Math.round(actualMs / 100) / 10 : undefined,
            candidateCount,
            readyCandidateCount,
            adoptedLabel: adoptedState?.label,
            adopted,
            review: shot.review,
            status,
            tags,
            thumbnail: adopted && adoptedState?.valid ? { kind: "video", nodeId: adopted.nodeId, storageKey: adopted.storageKey, contentUrl: adoptedState.contentUrl } : card?.thumbnail,
            focusNodeId: adopted?.nodeId || card?.focusNodeId,
            videoNodeId: shot.videoNodeId,
        };
    });
    const byStatus = Object.fromEntries(SHOT_PRODUCTION_STATUSES.map((status) => [status, 0])) as Record<ShotProductionStatus, number>;
    const byTag: Record<ShotProductionTag, number> = { missing_media: 0, verify: 0, reshoot: 0, adopted_invalid: 0, reference_missing: 0, continuity_unchecked: 0 };
    for (const row of rows) {
        byStatus[row.status] += 1;
        for (const tag of row.tags) byTag[tag] += 1;
    }
    return { rows, summary: { total: rows.length, byStatus, byTag } };
}

/** 生产状态筛选（C1）：点击统计筛选并定位，all 返回全部。 */
export function filterProductionRows(rows: readonly ShotProductionRow[], status: ShotProductionStatus | "all"): ShotProductionRow[] {
    return status === "all" ? [...rows] : rows.filter((row) => row.status === status);
}
