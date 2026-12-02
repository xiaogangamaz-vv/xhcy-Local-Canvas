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
