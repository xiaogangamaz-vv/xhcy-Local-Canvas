/**
 * 成片序列数据模型（B1）：把分镜镜像 + 画布产物节点 + 音频资产组装成统一的
 * 「镜头序列 + 音轨 + 字幕轨」中间表示，供时间线面板（B4）与后续导出共用。
 *
 * 序列是分镜镜像的成片视图，不回写镜像：镜头成员、产物引用、字幕内容全部由组装器
 * 按镜像与节点现状现算（产物节点被删如实标 missing，口径与故事板一致）；
 * 落盘的只有用户在时间线上的编辑（顺序 / 时长覆盖 / 停用 / 转场），挂在项目数据的
 * sequence 字段（SequenceEdits），经 sanitizeSequenceEdits 消毒后才进组装。
 * 组装器与编辑写入函数都是纯函数。
 */

import { nodeMediaSize, resolveSequenceFrame, type SequenceFrame } from "./sequence-frame";
import { findStoryboardMirrorNodes, type StoryboardShotMirror } from "./storyboard-mirror";
import { buildStoryboardBoard, type StoryboardCardThumbnail } from "./storyboard-view-model";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

/**
 * 镜像与产物媒体都推不出时长时的兜底镜头时长（秒）。
 * 取值口径：与分镜后处理层对镜头时长的钳制下限（5 秒，见 storyboard-postprocess）一致，
 * 不是新造的经验值；镜头有镜像时长或视频媒体时长时永远优先用真实值。
 */
export const SEQUENCE_DEFAULT_SHOT_DURATION_SEC = 5;

/** 转场类型：一期只落数据字段与显示标记，不做渲染；默认 dissolve（短溶解，用户既定偏好）。 */
export type SequenceTransitionKind = "cut" | "dissolve";
export const SEQUENCE_DEFAULT_TRANSITION: SequenceTransitionKind = "dissolve";

/** 落盘的时间线编辑（项目数据 sequence 字段）：只记用户改动，镜头成员不落盘、按镜像现算对账。 */
export type SequenceEdits = {
    version: 1;
    /** 期望的镜头顺序（shotKey 列表）；组装时与镜像对账：失效键忽略，新镜头按镜像序追加。 */
    order: string[];
    /** 镜头时长覆盖（秒），键为 shotKey；删除键即恢复推导。 */
    durationOverridesSec: Record<string, number>;
    /** 被停用的 shotKey 列表（停用镜头保留时间轴占位，但不计入成片时长与字幕轨）。 */
    disabledShotKeys: string[];
    /** 转场覆盖，键为 shotKey，表示该镜到下一镜的转场；缺省 dissolve。 */
    transitions: Record<string, SequenceTransitionKind>;
    /**
     * 镜头所在视频轨（0 起），键为 shotKey；缺省 0 轨（主轨）。
     * 轨道只是时间线上的组织层：镜头顺序、起点、成片时长与导出顺序不随轨道变化
     * （导出仍按 order 串联），拖到轨道间隙开新轨只是把镜头挪到新的一行。
     */
    tracks?: Record<string, number>;
};

export type SequenceShotDurationSource = "override" | "mirror" | "media" | "default";

export type SequenceShotClip = {
    /** 镜头稳定键：镜像镜头 id 优先，早期镜像无 id 时用 `no-<镜号>-<序号>` 兜底（与故事板卡片 key 同口径）。 */
    key: string;
    storyboardNodeId: string;
    shotId?: string;
    no: number;
    title?: string;
    shotSize?: string;
    /** 产物引用：视频产物优先，其次图片（成片口径，与故事板缩略图/定位目标一致）。 */
    productNodeId?: string;
    productKind?: "video" | "image";
    /** 镜像引用了产物但节点已被删除（图或视频任一缺失即标，与故事板「产物缺失」同口径）。 */
    productMissing: boolean;
    /** 展示用缩略图（故事板同口径：视频优先）；产物无可用媒体时缺省。 */
    thumbnail?: StoryboardCardThumbnail;
    /** 点击定位目标：产物节点优先，无产物时为分镜表节点。 */
    focusNodeId: string;
    durationSec: number;
    durationSource: SequenceShotDurationSource;
    /** 该镜到下一镜的转场（最后一镜的值不展示）。 */
    transitionAfter: SequenceTransitionKind;
    enabled: boolean;
    /** 所在视频轨（0 起，0 为主轨）；组织层口径见 SequenceEdits.tracks。 */
    track: number;
    /** 在时间轴上的起点（秒）：按最终顺序逐镜累加全部镜头时长（停用镜头也占位，保证三轨同轴）。 */
    startSec: number;
    /** 本镜台词（镜像 dialogue 原样透传），没写时缺省。 */
    dialogue?: string;
    speaker?: string;
};

export type SequenceAudioClip = {
    nodeId: string;
    title: string;
    /** 按画布节点顺序首尾相接排布的起点（秒）。 */
    startSec: number;
    /** 资产时长（秒，来自节点 durationMs）；推不出时缺省（组件显示「时长未知」、占位宽）。 */
    durationSec?: number;
    /** 节点上是否已有可播放的媒体内容。 */
    hasMedia: boolean;
};

export type SequenceSubtitleCue = {
    /** 与所属镜头的 shotKey 相同。 */
    key: string;
    text: string;
    speaker?: string;
    startSec: number;
    endSec: number;
};

export type FilmSequence = {
    storyboardNodeId: string;
    shots: SequenceShotClip[];
    audioClips: SequenceAudioClip[];
    /** 字幕轨：仅启用且有台词的镜头，按镜头时间槽对齐。 */
    subtitles: SequenceSubtitleCue[];
    /** 成片总时长（秒）：只累计启用镜头。 */
    totalDurationSec: number;
    /** 时间轴全长（秒）：累计全部镜头（含停用占位），三轨布局同轴用。 */
    axisDurationSec: number;
    enabledShots: number;
    /** 有产物引用但节点已删的镜头数。 */
    missingProductShots: number;
    /**
     * 成片画幅：启用镜头产物素材按 resolveSequenceFrame 同一口径定（与剪映/Premiere 导出一致），
     * 停用镜头不计（与 totalDurationSec 只累计启用镜头同口径）。
     * 无启用镜头或产物尺寸都未知时为 { width: 0, height: 0 }，面板如实显示未知，不假定横屏。
     */
    frame: SequenceFrame;
    /** 视频轨数（至少 1）：最大镜头轨道 + 1，面板据此渲染多行与「开新轨」间隙。 */
    trackCount: number;
};

/** 镜头稳定键：与故事板卡片 key 同口径（id 优先，无 id 时镜号+序号兜底）。 */
export function sequenceShotKey(shot: Pick<StoryboardShotMirror, "id" | "no">, index: number): string {
    return shot.id || `no-${shot.no}-${index}`;
}

const TRANSITION_KINDS: readonly string[] = ["cut", "dissolve"];

function sanitizeKeyList(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter((item): item is string => typeof item === "string" && !!item))];
}

function sanitizeDurationOverrides(value: unknown): Record<string, number> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const result: Record<string, number> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        if (!key || typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) continue;
        result[key] = Math.round(raw * 10) / 10;
    }
    return result;
}

function sanitizeTransitions(value: unknown): Record<string, SequenceTransitionKind> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const result: Record<string, SequenceTransitionKind> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        if (key && typeof raw === "string" && TRANSITION_KINDS.includes(raw)) result[key] = raw as SequenceTransitionKind;
    }
    return result;
}

/** 轨道上限（防脏数据把面板撑爆）：手动开轨的合理范围，超出逐项丢弃。 */
export const SEQUENCE_MAX_TRACK = 7;

function sanitizeTracks(value: unknown): Record<string, number> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const result: Record<string, number> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        if (key && typeof raw === "number" && Number.isInteger(raw) && raw > 0 && raw <= SEQUENCE_MAX_TRACK) result[key] = raw;
    }
    return result;
}

/**
 * 消毒项目数据里的 sequence 字段：结构不对（非对象、version 不是 1）返回 undefined（视作未编辑）；
 * 字段级脏数据逐项丢弃，不整份拒绝。消毒结果不校验 shotKey 是否还存在——那是对账，归组装器。
 */
export function sanitizeSequenceEdits(value: unknown): SequenceEdits | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>;
    if (raw.version !== 1) return undefined;
    return {
        version: 1,
        order: sanitizeKeyList(raw.order),
        durationOverridesSec: sanitizeDurationOverrides(raw.durationOverridesSec),
        disabledShotKeys: sanitizeKeyList(raw.disabledShotKeys),
        transitions: sanitizeTransitions(raw.transitions),
        tracks: sanitizeTracks(raw.tracks),
    };
}

function editsBase(edits: SequenceEdits | undefined): SequenceEdits {
    return edits
        ? { ...edits, order: [...edits.order], durationOverridesSec: { ...edits.durationOverridesSec }, disabledShotKeys: [...edits.disabledShotKeys], transitions: { ...edits.transitions }, tracks: { ...(edits.tracks || {}) } }
        : { version: 1, order: [], durationOverridesSec: {}, disabledShotKeys: [], transitions: {}, tracks: {} };
}

/** 写入镜头顺序（拖拽排序的落盘口径：整表替换，组装时再与镜像对账）。 */
export function withSequenceShotOrder(edits: SequenceEdits | undefined, orderedKeys: readonly string[]): SequenceEdits {
    const next = editsBase(edits);
    next.order = [...new Set(orderedKeys.filter((key) => !!key))];
    return next;
}

/** 写入/清除某镜时长覆盖；seconds 缺省或非法时清除覆盖（恢复推导）。 */
export function withSequenceShotDuration(edits: SequenceEdits | undefined, shotKey: string, seconds: number | undefined): SequenceEdits {
    const next = editsBase(edits);
    if (seconds !== undefined && Number.isFinite(seconds) && seconds > 0) next.durationOverridesSec[shotKey] = Math.round(seconds * 10) / 10;
    else delete next.durationOverridesSec[shotKey];
    return next;
}

/** 启用/停用某镜（停用只记编辑，镜头成员仍由镜像决定）。 */
export function withSequenceShotEnabled(edits: SequenceEdits | undefined, shotKey: string, enabled: boolean): SequenceEdits {
    const next = editsBase(edits);
    next.disabledShotKeys = enabled ? next.disabledShotKeys.filter((key) => key !== shotKey) : [...new Set([...next.disabledShotKeys, shotKey])];
    return next;
}

/** 写入某镜到下一镜的转场（转场库面板与 edit_timeline 共用这一写入 API）。 */
export function withSequenceTransition(edits: SequenceEdits | undefined, shotKey: string, kind: SequenceTransitionKind): SequenceEdits {
    const next = editsBase(edits);
    next.transitions[shotKey] = kind;
    return next;
}

/** 把某镜挪到指定视频轨（0 回主轨即删键）；轨道号夹到 [0, SEQUENCE_MAX_TRACK]。 */
export function withSequenceShotTrack(edits: SequenceEdits | undefined, shotKey: string, track: number): SequenceEdits {
    const next = editsBase(edits);
    const clamped = Number.isFinite(track) ? Math.min(SEQUENCE_MAX_TRACK, Math.max(0, Math.round(track))) : 0;
    if (clamped > 0) next.tracks![shotKey] = clamped;
    else delete next.tracks![shotKey];
    return next;
}

/**
 * 框选批量启用/停用：一次调用产出一份新 edits，面板只回调一次 onEditsChange，
 * 项目历史因此只记一条（批量历史），撤销一次全回。
 */
export function withSequenceShotsEnabled(edits: SequenceEdits | undefined, shotKeys: readonly string[], enabled: boolean): SequenceEdits {
    const next = editsBase(edits);
    const keys = new Set(shotKeys.filter((key) => !!key));
    next.disabledShotKeys = enabled ? next.disabledShotKeys.filter((key) => !keys.has(key)) : [...new Set([...next.disabledShotKeys, ...keys])];
    return next;
}

/** 框选批量恢复自动时长（删覆盖键）：同 withSequenceShotsEnabled 的单条历史口径。 */
export function withSequenceShotsDurationReset(edits: SequenceEdits | undefined, shotKeys: readonly string[]): SequenceEdits {
    const next = editsBase(edits);
    for (const key of shotKeys) delete next.durationOverridesSec[key];
    return next;
}

/**
 * 修剪吸附（纯函数）：把修剪手柄拖出的原始时长吸附到播放头与相邻镜头边界。
 * 候选吸附点（秒，时间轴坐标）：播放头、下一镜起点（= 本镜终点原位）。
 * 原始终点落在阈值内时终点对齐吸附点；时长下限 0.5 秒（与面板时长输入同口径），
 * 结果按 0.1 秒取整（与时长覆盖落盘口径一致）。snappedTo 回报命中的吸附点供 UI 显形。
 */
export function snapTrimDuration(input: { startSec: number; rawDurationSec: number; playheadSec?: number | null; nextStartSec?: number | null; thresholdSec?: number }): { durationSec: number; snappedTo: "playhead" | "next" | null } {
    const threshold = input.thresholdSec ?? 0.35;
    const rawEnd = input.startSec + input.rawDurationSec;
    const candidates: { at: number; kind: "playhead" | "next" }[] = [];
    if (typeof input.playheadSec === "number" && Number.isFinite(input.playheadSec)) candidates.push({ at: input.playheadSec, kind: "playhead" });
    if (typeof input.nextStartSec === "number" && Number.isFinite(input.nextStartSec)) candidates.push({ at: input.nextStartSec, kind: "next" });
    let end = rawEnd;
    let snappedTo: "playhead" | "next" | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
        const distance = Math.abs(rawEnd - candidate.at);
        if (distance <= threshold && distance < bestDistance) {
            bestDistance = distance;
            end = candidate.at;
            snappedTo = candidate.kind;
        }
    }
    const durationSec = Math.max(0.5, Math.round((end - input.startSec) * 10) / 10);
    return { durationSec, snappedTo };
}

/** Agent 经 MCP edit_timeline 改时间线的入参（web op 与 canvas-agent schema 共用同一形状）。 */
export type TimelineEditInput = {
    /** 期望的镜头顺序（shotKey 列表）；给定时必须是当前全部镜头的一个排列。 */
    order?: string[];
    /** 镜头时长覆盖（秒），键为 shotKey；值为 null 表示清除覆盖恢复推导。 */
    durationsSec?: Record<string, number | null>;
    /** 停用镜头清单（整表替换）；与 enabledShotKeys 同时给时以 disabled 为准。 */
    disabledShotKeys?: string[];
    /** 启用镜头清单：把这些镜头从停用里移出。 */
    enabledShotKeys?: string[];
    /** 转场覆盖，键为 shotKey（该镜到下一镜）。 */
    transitions?: Record<string, SequenceTransitionKind>;
    /** 镜头所在视频轨（0 起），键为 shotKey。 */
    tracks?: Record<string, number>;
};

export type TimelineEditResult = {
    edits: SequenceEdits;
    /** 失败原因（中文原文，逐条显形）；非空时 edits 原样返回入参（整单拒绝，不半落）。 */
    errors: string[];
    /** 实际应用的改动摘要（回执用）。 */
    summary: string[];
};

/**
 * edit_timeline 的校验+应用（纯函数）：先按当前镜像对账全部 shotKey，
 * 任一键不存在、顺序不是排列、时长非法都整单拒绝并逐条报因，不静默丢弃、不半落。
 * 画幅口径不在此列：frame 仍由 assembleFilmSequence 的 resolveSequenceFrame 现算，不回退。
 */
export function applyTimelineEdit(nodes: readonly CanvasNodeData[], edits: SequenceEdits | undefined, input: TimelineEditInput): TimelineEditResult {
    const base = editsBase(edits);
    const film = assembleFilmSequence(nodes, edits);
    if (!film) return { edits: base, errors: ["当前画布没有分镜表，无法编辑时间线"], summary: [] };
    const known = new Set(film.shots.map((shot) => shot.key));
    const errors: string[] = [];
    const checkKeys = (keys: readonly string[], label: string) => {
        for (const key of keys) if (!known.has(key)) errors.push(`${label}里有不存在的镜头键：${key}（先读时间线确认 shotKey）`);
    };
    if (input.order !== undefined) {
        checkKeys(input.order, "order");
        if (input.order.length !== known.size || new Set(input.order).size !== input.order.length) {
            errors.push(`order 必须是全部 ${known.size} 个镜头的排列（当前给了 ${input.order.length} 个）`);
        }
    }
    if (input.durationsSec) {
        checkKeys(Object.keys(input.durationsSec), "durationsSec");
        for (const [key, value] of Object.entries(input.durationsSec)) {
            if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0.5)) errors.push(`镜头 ${key} 的时长非法：${String(value)}（须为 ≥0.5 的秒数，清除覆盖传 null）`);
        }
    }
    if (input.disabledShotKeys) checkKeys(input.disabledShotKeys, "disabledShotKeys");
    if (input.enabledShotKeys) checkKeys(input.enabledShotKeys, "enabledShotKeys");
    if (input.transitions) {
        checkKeys(Object.keys(input.transitions), "transitions");
        for (const [key, value] of Object.entries(input.transitions)) {
            if (!TRANSITION_KINDS.includes(value)) errors.push(`镜头 ${key} 的转场非法：${String(value)}（只支持 cut / dissolve）`);
        }
    }
    if (input.tracks) {
        checkKeys(Object.keys(input.tracks), "tracks");
        for (const [key, value] of Object.entries(input.tracks)) {
            if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > SEQUENCE_MAX_TRACK) errors.push(`镜头 ${key} 的轨道非法：${String(value)}（须为 0–${SEQUENCE_MAX_TRACK} 的整数）`);
        }
    }
    if (errors.length) return { edits: base, errors, summary: [] };

    let next = base;
    const summary: string[] = [];
    if (input.order !== undefined) {
        next = withSequenceShotOrder(next, input.order);
        summary.push(`顺序已更新（${input.order.length} 镜）`);
    }
    if (input.durationsSec && Object.keys(input.durationsSec).length) {
        for (const [key, value] of Object.entries(input.durationsSec)) next = withSequenceShotDuration(next, key, value === null ? undefined : value);
        summary.push(`时长已更新（${Object.keys(input.durationsSec).length} 镜）`);
    }
    if (input.disabledShotKeys !== undefined) {
        next = { ...next, disabledShotKeys: [...new Set(input.disabledShotKeys)] };
        summary.push(`停用清单已更新（${next.disabledShotKeys.length} 镜停用）`);
    } else if (input.enabledShotKeys?.length) {
        next = withSequenceShotsEnabled(next, input.enabledShotKeys, true);
        summary.push(`已启用 ${input.enabledShotKeys.length} 镜`);
    }
    if (input.transitions && Object.keys(input.transitions).length) {
        for (const [key, value] of Object.entries(input.transitions)) next = withSequenceTransition(next, key, value);
        summary.push(`转场已更新（${Object.keys(input.transitions).length} 处）`);
    }
    if (input.tracks && Object.keys(input.tracks).length) {
        for (const [key, value] of Object.entries(input.tracks)) next = withSequenceShotTrack(next, key, value);
        summary.push(`轨道已更新（${Object.keys(input.tracks).length} 镜）`);
    }
    if (!summary.length) return { edits: base, errors: ["edit_timeline 没有给出任何改动（order / durationsSec / disabledShotKeys / enabledShotKeys / transitions / tracks 至少给一项）"], summary: [] };
    return { edits: next, errors: [], summary };
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** 媒体时长（毫秒）→ 秒：有限正数才成立，与剪映组装的 durationMs 口径一致。 */
function mediaDurationSec(node: CanvasNodeData | undefined): number | undefined {
    const ms = node?.metadata?.durationMs;
    return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? round3(ms / 1000) : undefined;
}

/**
 * 组装成片序列：画布上没有有效分镜镜像时返回 null（调用方据此不渲染时间线）。
 * 多个分镜表时取第一个（与故事板默认选中口径一致）。
 * 镜头顺序：编辑 order 里仍存在的键在前（按编辑序），其余镜头按镜像序追加；
 * 时长推导优先级：用户覆盖 > 镜像时长 > 视频产物媒体时长 > 兜底常量。
 */
export function assembleFilmSequence(nodes: readonly CanvasNodeData[], edits?: SequenceEdits): FilmSequence | null {
    const found = findStoryboardMirrorNodes(nodes || []);
    if (!found.length) return null;
    const { node: storyboardNode, mirror } = found[0];
    const nodesById = new Map((nodes || []).map((node) => [node.id, node]));
    // 故事板卡片已按同一口径算好产物存在性/缺失/缩略图，按下标与镜像镜头对齐复用。
    const { cards } = buildStoryboardBoard(mirror, nodes || []);

    const cleanEdits = sanitizeSequenceEdits(edits);
    const keyed = mirror.shots.map((shot, index) => ({ shot, card: cards[index], key: sequenceShotKey(shot, index) }));
    const byKey = new Map(keyed.map((item) => [item.key, item]));
    const ordered: typeof keyed = [];
    const seen = new Set<string>();
    for (const key of cleanEdits?.order || []) {
        const item = byKey.get(key);
        if (item && !seen.has(key)) {
            ordered.push(item);
            seen.add(key);
        }
    }
    for (const item of keyed) {
        if (!seen.has(item.key)) ordered.push(item);
    }

    const disabled = new Set(cleanEdits?.disabledShotKeys || []);
    const productSizes: ({ width?: number; height?: number } | undefined)[] = [];
    let cursor = 0;
    const shots: SequenceShotClip[] = ordered.map(({ shot, card, key }) => {
        const videoNode = shot.videoNodeId ? nodesById.get(shot.videoNodeId) : undefined;
        const imageNode = shot.imageNodeId ? nodesById.get(shot.imageNodeId) : undefined;
        const productNode = videoNode || imageNode;
        const override = cleanEdits?.durationOverridesSec[key];
        let durationSec: number;
        let durationSource: SequenceShotDurationSource;
        const mediaSec = videoNode ? mediaDurationSec(videoNode) : undefined;
        if (override !== undefined) {
            durationSec = override;
            durationSource = "override";
        } else if (card?.durationSec !== undefined) {
            durationSec = card.durationSec;
            durationSource = "mirror";
        } else if (mediaSec !== undefined) {
            durationSec = mediaSec;
            durationSource = "media";
        } else {
            durationSec = SEQUENCE_DEFAULT_SHOT_DURATION_SEC;
            durationSource = "default";
        }
        const clip: SequenceShotClip = {
            key,
            storyboardNodeId: storyboardNode.id,
            shotId: shot.id,
            no: shot.no,
            title: shot.title,
            shotSize: shot.shotSize,
            productNodeId: productNode?.id,
            productKind: videoNode ? "video" : imageNode ? "image" : undefined,
            productMissing: Boolean(card?.imageMissing || card?.videoMissing),
            thumbnail: card?.thumbnail,
            focusNodeId: productNode?.id || storyboardNode.id,
            durationSec,
            durationSource,
            transitionAfter: cleanEdits?.transitions[key] || SEQUENCE_DEFAULT_TRANSITION,
            enabled: !disabled.has(key),
            track: cleanEdits?.tracks?.[key] || 0,
            startSec: round3(cursor),
            dialogue: shot.dialogue,
            speaker: shot.speaker,
        };
        cursor += durationSec;
        productSizes.push(productNode ? nodeMediaSize(productNode) : undefined);
        return clip;
    });

    const subtitles: SequenceSubtitleCue[] = shots
        .filter((shot) => shot.enabled && !!shot.dialogue)
        .map((shot) => ({ key: shot.key, text: shot.dialogue as string, speaker: shot.speaker, startSec: shot.startSec, endSec: round3(shot.startSec + shot.durationSec) }));

    let audioCursor = 0;
    const audioClips: SequenceAudioClip[] = (nodes || [])
        .filter((node) => node.type === CanvasNodeType.Audio)
        .map((node) => {
            const durationSec = mediaDurationSec(node);
            const clip: SequenceAudioClip = { nodeId: node.id, title: node.title || "", startSec: round3(audioCursor), durationSec, hasMedia: Boolean(node.metadata?.content) };
            audioCursor += durationSec || 0;
            return clip;
        });

    const enabledShots = shots.filter((shot) => shot.enabled);
    return {
        storyboardNodeId: storyboardNode.id,
        shots,
        audioClips,
        subtitles,
        totalDurationSec: round3(enabledShots.reduce((sum, shot) => sum + shot.durationSec, 0)),
        axisDurationSec: round3(cursor),
        enabledShots: enabledShots.length,
        missingProductShots: shots.filter((shot) => shot.productMissing).length,
        frame: resolveSequenceFrame(shots.flatMap((shot, index) => (shot.enabled ? [productSizes[index]] : []))),
        trackCount: shots.reduce((max, shot) => Math.max(max, shot.track + 1), 1),
    };
}
