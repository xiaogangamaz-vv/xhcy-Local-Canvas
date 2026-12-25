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

/**
 * 转场类型：cut 硬切 / dissolve 溶解 / fade-black 黑场 / fade-white 白场 / pixel-dissolve 像素溶解。
 * 默认 dissolve（短溶解，用户既定偏好）。预览播放器按类型做视觉近似，导出按目标软件能力映射，
 * 映射不到的类型在导出报告里明示降级，不静默冒充。
 */
export type SequenceTransitionKind = "cut" | "dissolve" | "fade-black" | "fade-white" | "pixel-dissolve";
export const SEQUENCE_TRANSITION_KINDS: readonly SequenceTransitionKind[] = ["cut", "dissolve", "fade-black", "fade-white", "pixel-dissolve"];
export const SEQUENCE_DEFAULT_TRANSITION: SequenceTransitionKind = "dissolve";

/** 单镜片段编辑（第四批）：变速/音量/淡入淡出/静音，全部可选，缺省即原样。 */
export type SequenceClipEdit = {
    /** 播放倍速，钳制 0.25–4；有效时长 = 基础时长 / 倍速。 */
    speed?: number;
    /** 音量增益 0–2（1 为原音量）。 */
    volume?: number;
    /** 淡入秒数（有效时长口径），0–5。 */
    fadeInSec?: number;
    /** 淡出秒数（有效时长口径），0–5。 */
    fadeOutSec?: number;
    /** 本镜静音（不影响分离出的音轨条目，音轨条目自带静音口径）。 */
    muted?: boolean;
};

export const SEQUENCE_CLIP_SPEED_MIN = 0.25;
export const SEQUENCE_CLIP_SPEED_MAX = 4;
export const SEQUENCE_CLIP_VOLUME_MAX = 2;
export const SEQUENCE_CLIP_FADE_MAX_SEC = 5;

/** 轨道状态键：视频轨 `video-<轨号>`，另有 audio / subtitle / text 三条固定轨。 */
export type SequenceTrackStateKey = string;
export type SequenceTrackState = { muted?: boolean; hidden?: boolean };

/** 文本系统片段（标题/字幕/标注/创意片头）：独立于分镜台词字幕轨，自由起止。 */
export type SequenceTextClip = {
    id: string;
    kind: "title" | "subtitle" | "annotation" | "opener";
    text: string;
    startSec: number;
    durationSec: number;
    /** 预设 id（sequence-text-presets），未知 id 消毒时保留、渲染回落默认预设并明示。 */
    presetId?: string;
    /** 可商用字体 id（sequence-text-presets 字体库），缺省 Noto Sans CJK SC。 */
    fontId?: string;
    /** 文字动画 id（10 种，sequence-text-presets），缺省 none。 */
    animationId?: string;
    /** 变换：x/y 为画幅百分比偏移（-50–50），scale 0.25–4，rotate 度（-180–180）。 */
    transform?: { x?: number; y?: number; scale?: number; rotate?: number };
};

/** 片段数软上限（ComfyReel 口径 30）：超过只警告不拦截，避免旧项目被锁死。 */
export const SEQUENCE_CLIP_SOFT_LIMIT = 30;

/** 落盘的时间线编辑（项目数据 sequence 字段）：只记用户改动，镜头成员不落盘、按镜像现算对账。 */
export type SequenceEdits = {
    version: 1;
    /** B4 时间线编辑所属分镜表：编辑只套到该表；缺省=旧项目级编辑归属不明，多表时须用户明确指定。 */
    boardNodeId?: string;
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
    /** 单镜片段编辑（变速/音量/淡入淡出/静音），键为 shotKey。 */
    clipEdits?: Record<string, SequenceClipEdit>;
    /** 分割点（源时长口径秒偏移，升序），键为 shotKey；组装时展开为 segments。 */
    splits?: Record<string, number[]>;
    /** 被停用的片段 id（`${shotKey}#${段序号}`）：停用段不计入成片时长与导出。 */
    disabledSegments?: string[];
    /** 轨道静音/隐藏，键见 SequenceTrackStateKey。 */
    trackStates?: Record<SequenceTrackStateKey, SequenceTrackState>;
    /** 已分离音频的 shotKey：组装时在音频轨生成对应条目，本镜视频默认静音口径由 clipEdits.muted 表达。 */
    detachedAudioShotKeys?: string[];
    /** 文本系统片段（标题/字幕/标注/片头）。 */
    textClips?: SequenceTextClip[];
    /** 智能剪辑导出落点节点 id（导出工程/成片摘要写到该节点），未指定时缺省。 */
    exportTargetNodeId?: string;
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
    /**
     * 选定交付产物缺失（A5）：视频可用时参考图缺失不算产物缺失；视频已删但图片
     * 仍在时静帧产物可用、productMissing 为 false，视频缺失另见 videoProductMissing。
     */
    productMissing: boolean;
    /** 参考图（分镜图）引用存在但节点已删：分镜卡可提示缺图，不剔除可用视频。 */
    referenceImageMissing: boolean;
    /** 视频产物引用存在但节点已删：视频交付必须报缺视频，不能自动用静帧替代。 */
    videoProductMissing: boolean;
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
    /** 基础时长（未变速）：覆盖/镜像/媒体/兜底推导值，durationSec 为除以倍速后的有效时长。 */
    baseDurationSec: number;
    speed: number;
    volume: number;
    fadeInSec: number;
    fadeOutSec: number;
    muted: boolean;
    /** 所在视频轨被静音/隐藏（轨道状态派生）。 */
    trackMuted: boolean;
    trackHidden: boolean;
    /** 分割展开的片段（无分割时为单段全长）；段时长为有效时长口径。 */
    segments: SequenceShotSegment[];
    /** 本镜音频已分离到音频轨。 */
    audioDetached: boolean;
};

export type SequenceShotSegment = {
    /** `${shotKey}#${index}`。 */
    id: string;
    index: number;
    /** 源媒体入点/出点（秒，源时长口径）。 */
    sourceStartSec: number;
    sourceEndSec: number;
    /** 有效时长（源段长 / 倍速）。 */
    durationSec: number;
    enabled: boolean;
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
    /** 来自视频镜分离音频时为该镜 shotKey；普通音频节点缺省。 */
    detachedFromShotKey?: string;
    volume?: number;
    muted?: boolean;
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
    /** 轨道静音/隐藏状态（消毒后原样透传，面板与预览共用）。 */
    trackStates: Record<SequenceTrackStateKey, SequenceTrackState>;
    /** 文本系统片段（按 startSec 升序）。 */
    textClips: SequenceTextClip[];
    /** 素材同步报告：产物缺失/无产物的镜头逐条列明，导出与面板据此显形报错。 */
    missingReport: { key: string; no: number; reason: "product-missing" | "no-product"; enabled: boolean }[];
    /** 启用片段总数（分割展开后）；超过 SEQUENCE_CLIP_SOFT_LIMIT 时 overClipLimit 为真（只警告）。 */
    enabledSegmentCount: number;
    overClipLimit: boolean;
    exportTargetNodeId?: string;
};

/** 镜头稳定键：与故事板卡片 key 同口径（id 优先，无 id 时镜号+序号兜底）。 */
export function sequenceShotKey(shot: Pick<StoryboardShotMirror, "id" | "no">, index: number): string {
    return shot.id || `no-${shot.no}-${index}`;
}

const TRANSITION_KINDS: readonly string[] = SEQUENCE_TRANSITION_KINDS;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finiteIn = (value: unknown, min: number, max: number): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : undefined;

function sanitizeClipEdits(value: unknown): Record<string, SequenceClipEdit> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const result: Record<string, SequenceClipEdit> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        if (!key || !raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const item = raw as Record<string, unknown>;
        const edit: SequenceClipEdit = {};
        const speed = finiteIn(item.speed, SEQUENCE_CLIP_SPEED_MIN, SEQUENCE_CLIP_SPEED_MAX);
        if (speed !== undefined && speed !== 1) edit.speed = Math.round(speed * 100) / 100;
        const volume = finiteIn(item.volume, 0, SEQUENCE_CLIP_VOLUME_MAX);
        if (volume !== undefined && volume !== 1) edit.volume = Math.round(volume * 100) / 100;
        const fadeIn = finiteIn(item.fadeInSec, 0, SEQUENCE_CLIP_FADE_MAX_SEC);
        if (fadeIn) edit.fadeInSec = Math.round(fadeIn * 10) / 10;
        const fadeOut = finiteIn(item.fadeOutSec, 0, SEQUENCE_CLIP_FADE_MAX_SEC);
        if (fadeOut) edit.fadeOutSec = Math.round(fadeOut * 10) / 10;
        if (item.muted === true) edit.muted = true;
        if (Object.keys(edit).length) result[key] = edit;
    }
    return result;
}

function sanitizeSplits(value: unknown): Record<string, number[]> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const result: Record<string, number[]> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        if (!key || !Array.isArray(raw)) continue;
        const points = [...new Set(raw.filter((item): item is number => typeof item === "number" && Number.isFinite(item) && item > 0).map((item) => Math.round(item * 10) / 10))].sort((a, b) => a - b);
        if (points.length) result[key] = points.slice(0, 63);
    }
    return result;
}

function sanitizeTrackStates(value: unknown): Record<SequenceTrackStateKey, SequenceTrackState> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const result: Record<SequenceTrackStateKey, SequenceTrackState> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        if (!/^(video-\d+|audio|subtitle|text)$/.test(key) || !raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const item = raw as Record<string, unknown>;
        const state: SequenceTrackState = {};
        if (item.muted === true) state.muted = true;
        if (item.hidden === true) state.hidden = true;
        if (Object.keys(state).length) result[key] = state;
    }
    return result;
}

const TEXT_CLIP_KINDS: readonly string[] = ["title", "subtitle", "annotation", "opener"];

function sanitizeTextClips(value: unknown): SequenceTextClip[] {
    if (!Array.isArray(value)) return [];
    const result: SequenceTextClip[] = [];
    for (const raw of value.slice(0, 200)) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const item = raw as Record<string, unknown>;
        if (typeof item.id !== "string" || !item.id || typeof item.text !== "string") continue;
        const startSec = finiteIn(item.startSec, 0, 86400);
        const durationSec = finiteIn(item.durationSec, 0.1, 3600);
        if (startSec === undefined || durationSec === undefined) continue;
        const clip: SequenceTextClip = {
            id: item.id,
            kind: TEXT_CLIP_KINDS.includes(item.kind as string) ? (item.kind as SequenceTextClip["kind"]) : "subtitle",
            text: item.text.slice(0, 500),
            startSec: Math.round(startSec * 10) / 10,
            durationSec: Math.round(durationSec * 10) / 10,
        };
        if (typeof item.presetId === "string" && item.presetId) clip.presetId = item.presetId;
        if (typeof item.fontId === "string" && item.fontId) clip.fontId = item.fontId;
        if (typeof item.animationId === "string" && item.animationId) clip.animationId = item.animationId;
        if (item.transform && typeof item.transform === "object" && !Array.isArray(item.transform)) {
            const t = item.transform as Record<string, unknown>;
            const transform: NonNullable<SequenceTextClip["transform"]> = {};
            const x = finiteIn(t.x, -50, 50);
            if (x) transform.x = x;
            const y = finiteIn(t.y, -50, 50);
            if (y) transform.y = y;
            const scale = finiteIn(t.scale, 0.25, 4);
            if (scale !== undefined && scale !== 1) transform.scale = scale;
            const rotate = finiteIn(t.rotate, -180, 180);
            if (rotate) transform.rotate = rotate;
            if (Object.keys(transform).length) clip.transform = transform;
        }
        result.push(clip);
    }
    return result.sort((a, b) => a.startSec - b.startSec);
}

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
        clipEdits: sanitizeClipEdits(raw.clipEdits),
        splits: sanitizeSplits(raw.splits),
        disabledSegments: sanitizeKeyList(raw.disabledSegments),
        trackStates: sanitizeTrackStates(raw.trackStates),
        detachedAudioShotKeys: sanitizeKeyList(raw.detachedAudioShotKeys),
        textClips: sanitizeTextClips(raw.textClips),
        exportTargetNodeId: typeof raw.exportTargetNodeId === "string" && raw.exportTargetNodeId ? raw.exportTargetNodeId : undefined,
        boardNodeId: typeof raw.boardNodeId === "string" && raw.boardNodeId ? raw.boardNodeId : undefined,
    };
}

function editsBase(edits: SequenceEdits | undefined): SequenceEdits {
    return edits
        ? {
              ...edits,
              order: [...edits.order],
              durationOverridesSec: { ...edits.durationOverridesSec },
              disabledShotKeys: [...edits.disabledShotKeys],
              transitions: { ...edits.transitions },
              tracks: { ...(edits.tracks || {}) },
              clipEdits: Object.fromEntries(Object.entries(edits.clipEdits || {}).map(([key, value]) => [key, { ...value }])),
              splits: Object.fromEntries(Object.entries(edits.splits || {}).map(([key, value]) => [key, [...value]])),
              disabledSegments: [...(edits.disabledSegments || [])],
              trackStates: Object.fromEntries(Object.entries(edits.trackStates || {}).map(([key, value]) => [key, { ...value }])),
              detachedAudioShotKeys: [...(edits.detachedAudioShotKeys || [])],
              textClips: (edits.textClips || []).map((clip) => ({ ...clip, transform: clip.transform ? { ...clip.transform } : undefined })),
          }
        : { version: 1, order: [], durationOverridesSec: {}, disabledShotKeys: [], transitions: {}, tracks: {}, clipEdits: {}, splits: {}, disabledSegments: [], trackStates: {}, detachedAudioShotKeys: [], textClips: [] };
}

/** B4：把时间线编辑绑定到所属分镜表（用户明确指定/首次在该表编辑时写入）。 */
export function withSequenceBoardOwner(edits: SequenceEdits | undefined, boardNodeId: string | undefined): SequenceEdits {
    const next = editsBase(edits);
    next.boardNodeId = boardNodeId || undefined;
    return next;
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

/** 合并写入单镜片段编辑（变速/音量/淡入淡出/静音）；patch 里 undefined 表示清除该项。 */
export function withSequenceClipEdit(edits: SequenceEdits | undefined, shotKey: string, patch: Partial<SequenceClipEdit>): SequenceEdits {
    const next = editsBase(edits);
    const merged: SequenceClipEdit = { ...(next.clipEdits![shotKey] || {}) };
    for (const [field, value] of Object.entries(patch)) {
        if (value === undefined) delete merged[field as keyof SequenceClipEdit];
        else (merged as Record<string, unknown>)[field] = value;
    }
    const clean = sanitizeClipEdits({ [shotKey]: merged })[shotKey];
    if (clean) next.clipEdits![shotKey] = clean;
    else delete next.clipEdits![shotKey];
    return next;
}

/** 在源时长偏移处加分割点；与既有点距 <0.2 秒视为重复不加（返回原样新对象）。 */
export function withSequenceSplitAdded(edits: SequenceEdits | undefined, shotKey: string, atSourceSec: number): SequenceEdits {
    const next = editsBase(edits);
    if (!Number.isFinite(atSourceSec) || atSourceSec <= 0) return next;
    const points = next.splits![shotKey] || [];
    const at = Math.round(atSourceSec * 10) / 10;
    if (points.some((point) => Math.abs(point - at) < 0.2)) return next;
    next.splits![shotKey] = [...points, at].sort((a, b) => a - b).slice(0, 63);
    return next;
}

/** 移除某镜全部分割（合并片段）；同时清掉该镜的停用段记录，避免段序号错位误停。 */
export function withSequenceSplitsCleared(edits: SequenceEdits | undefined, shotKey: string): SequenceEdits {
    const next = editsBase(edits);
    delete next.splits![shotKey];
    next.disabledSegments = next.disabledSegments!.filter((id) => !id.startsWith(`${shotKey}#`));
    return next;
}

/** 启用/停用单个片段（分割后的段）。 */
export function withSequenceSegmentEnabled(edits: SequenceEdits | undefined, segmentId: string, enabled: boolean): SequenceEdits {
    const next = editsBase(edits);
    next.disabledSegments = enabled ? next.disabledSegments!.filter((id) => id !== segmentId) : [...new Set([...next.disabledSegments!, segmentId])];
    return next;
}

/** 写入轨道静音/隐藏；两项都关即删键。 */
export function withSequenceTrackState(edits: SequenceEdits | undefined, trackKey: SequenceTrackStateKey, patch: Partial<SequenceTrackState>): SequenceEdits {
    const next = editsBase(edits);
    const merged: SequenceTrackState = { ...(next.trackStates![trackKey] || {}), ...patch };
    const clean = sanitizeTrackStates({ [trackKey]: merged })[trackKey];
    if (clean) next.trackStates![trackKey] = clean;
    else delete next.trackStates![trackKey];
    return next;
}

/**
 * 分离/取消分离某镜音频：分离时音频轨多一条条目，本镜视频同步置静音避免双声；
 * 取消分离时恢复本镜声音（清 muted，其余片段编辑保留）。
 */
export function withSequenceDetachedAudio(edits: SequenceEdits | undefined, shotKey: string, detached: boolean): SequenceEdits {
    let next = editsBase(edits);
    next.detachedAudioShotKeys = detached ? [...new Set([...next.detachedAudioShotKeys!, shotKey])] : next.detachedAudioShotKeys!.filter((key) => key !== shotKey);
    next = withSequenceClipEdit(next, shotKey, { muted: detached ? true : undefined });
    return next;
}

/** 整表替换文本系统片段（文本编辑器唯一出口，消毒后落盘）。 */
export function withSequenceTextClips(edits: SequenceEdits | undefined, clips: readonly SequenceTextClip[]): SequenceEdits {
    const next = editsBase(edits);
    next.textClips = sanitizeTextClips(clips);
    return next;
}

/** 指定/清除智能剪辑导出落点节点。 */
export function withSequenceExportTarget(edits: SequenceEdits | undefined, nodeId: string | undefined): SequenceEdits {
    const next = editsBase(edits);
    next.exportTargetNodeId = nodeId || undefined;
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
    /** B4 目标分镜表；多表且编辑无所属时必填。 */
    boardNodeId?: string;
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
    const film = assembleFilmSequence(nodes, edits, input.boardNodeId);
    if (!film) {
        const boards = findStoryboardMirrorNodes(nodes || []);
        return { edits: base, errors: [boards.length > 1 ? `项目有多张分镜表（${boards.map((item) => item.node.id).join("、")}），edit_timeline 须带 boardNodeId 明确指定一张` : "当前画布没有分镜表，无法编辑时间线"], summary: [] };
    }
    if (edits?.boardNodeId && edits.boardNodeId !== film.storyboardNodeId) {
        return { edits: base, errors: [`现有时间线编辑属于分镜表 ${edits.boardNodeId}，不能套到 ${film.storyboardNodeId}；请先在画布明确指定归属`], summary: [] };
    }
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
            if (!TRANSITION_KINDS.includes(value)) errors.push(`镜头 ${key} 的转场非法：${String(value)}（只支持 ${SEQUENCE_TRANSITION_KINDS.join(" / ")}）`);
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
    next.boardNodeId = film.storyboardNodeId;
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
export function assembleFilmSequence(nodes: readonly CanvasNodeData[], edits?: SequenceEdits, boardNodeId?: string): FilmSequence | null {
    const found = findStoryboardMirrorNodes(nodes || []);
    if (!found.length) return null;
    // B4：显式选表只认该表（已删返回 null）；无显式选择时认编辑所属表；
    // 单表自动确定；多表且归属不明返回 null 由 UI 显示选表器，禁止默取第一张。
    const wantedBoardId = boardNodeId || edits?.boardNodeId;
    const entry = wantedBoardId ? found.find((item) => item.node.id === wantedBoardId) : found.length === 1 ? found[0] : undefined;
    if (!entry) return null;
    const { node: storyboardNode, mirror } = entry;
    const nodesById = new Map((nodes || []).map((node) => [node.id, node]));
    // 故事板卡片已按同一口径算好产物存在性/缺失/缩略图，按下标与镜像镜头对齐复用。
    const { cards } = buildStoryboardBoard(mirror, nodes || []);

    const sanitized = sanitizeSequenceEdits(edits);
    // 编辑属于另一张表时整份不套用（同名 shotId 跨表不串顺序/停用/字幕）。
    const cleanEdits = sanitized?.boardNodeId && sanitized.boardNodeId !== entry.node.id ? undefined : sanitized;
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
        const clipEdit = cleanEdits?.clipEdits?.[key] || {};
        const speed = clipEdit.speed || 1;
        const baseDurationSec = durationSec;
        const effectiveDurationSec = round3(baseDurationSec / speed);
        const track = cleanEdits?.tracks?.[key] || 0;
        const trackState = cleanEdits?.trackStates?.[`video-${track}`] || {};
        const disabledSegments = new Set(cleanEdits?.disabledSegments || []);
        const splitPoints = (cleanEdits?.splits?.[key] || []).filter((point) => point > 0.2 && point < baseDurationSec - 0.2);
        const bounds = [0, ...splitPoints, baseDurationSec];
        const segments: SequenceShotSegment[] = bounds.slice(0, -1).map((sourceStartSec, index) => {
            const sourceEndSec = bounds[index + 1];
            const id = `${key}#${index}`;
            return { id, index, sourceStartSec: round3(sourceStartSec), sourceEndSec: round3(sourceEndSec), durationSec: round3((sourceEndSec - sourceStartSec) / speed), enabled: !disabledSegments.has(id) };
        });
        const clip: SequenceShotClip = {
            key,
            storyboardNodeId: storyboardNode.id,
            shotId: shot.id,
            no: shot.no,
            title: shot.title,
            shotSize: shot.shotSize,
            productNodeId: productNode?.id,
            productKind: videoNode ? "video" : imageNode ? "image" : undefined,
            productMissing: Boolean((shot.videoNodeId && !videoNode && !imageNode) || (!shot.videoNodeId && shot.imageNodeId && !imageNode)),
            referenceImageMissing: Boolean(shot.imageNodeId && !imageNode),
            videoProductMissing: Boolean(shot.videoNodeId && !videoNode),
            thumbnail: card?.thumbnail,
            focusNodeId: productNode?.id || storyboardNode.id,
            durationSec: effectiveDurationSec,
            durationSource,
            transitionAfter: cleanEdits?.transitions[key] || SEQUENCE_DEFAULT_TRANSITION,
            enabled: !disabled.has(key),
            track,
            startSec: round3(cursor),
            dialogue: shot.dialogue,
            speaker: shot.speaker,
            baseDurationSec,
            speed,
            volume: clipEdit.volume ?? 1,
            fadeInSec: clipEdit.fadeInSec || 0,
            fadeOutSec: clipEdit.fadeOutSec || 0,
            muted: Boolean(clipEdit.muted),
            trackMuted: Boolean(trackState.muted),
            trackHidden: Boolean(trackState.hidden),
            segments,
            audioDetached: Boolean(cleanEdits?.detachedAudioShotKeys?.includes(key)),
        };
        cursor += effectiveDurationSec;
        productSizes.push(productNode ? nodeMediaSize(productNode) : undefined);
        return clip;
    });

    const subtitles: SequenceSubtitleCue[] = shots
        .filter((shot) => shot.enabled && !!shot.dialogue)
        .map((shot) => ({ key: shot.key, text: shot.dialogue as string, speaker: shot.speaker, startSec: shot.startSec, endSec: round3(shot.startSec + shot.durationSec) }));

    // B4 配音归属：带 boardNodeId 只归该表；只有 shotId 时须在本表且不与他表同名歧义；
    // 无镜头归属的自由音频（BGM 等）保留。字幕来自本表镜头台词，不混他表。
    const selectedShotIds = new Set(mirror.shots.map((shot) => shot.id).filter(Boolean));
    const otherShotIds = new Set(found.filter((item) => item.node.id !== entry.node.id).flatMap((item) => item.mirror.shots.map((shot) => shot.id).filter(Boolean)));
    let audioCursor = 0;
    const audioClips: SequenceAudioClip[] = (nodes || [])
        .filter((node) => node.type === CanvasNodeType.Audio)
        .filter((node) => {
            const owner = (node.metadata as { boardNodeId?: string } | undefined)?.boardNodeId;
            if (owner) return owner === entry.node.id;
            const shotId = node.metadata?.shotId;
            if (!shotId) return true;
            return selectedShotIds.has(shotId) && !otherShotIds.has(shotId);
        })
        .map((node) => {
            const durationSec = mediaDurationSec(node);
            const clip: SequenceAudioClip = { nodeId: node.id, title: node.title || "", startSec: round3(audioCursor), durationSec, hasMedia: Boolean(node.metadata?.content) };
            audioCursor += durationSec || 0;
            return clip;
        });
    // 分离音频：按镜头时间槽对齐追加（不占音频节点顺序游标），源镜无视频产物时如实标无媒体。
    for (const shot of shots) {
        if (!shot.audioDetached) continue;
        audioClips.push({
            nodeId: shot.productNodeId || shot.storyboardNodeId,
            title: `镜${shot.no} 音轨`,
            startSec: shot.startSec,
            durationSec: shot.durationSec,
            hasMedia: shot.productKind === "video" && !shot.productMissing,
            detachedFromShotKey: shot.key,
            volume: shot.volume,
            muted: Boolean(cleanEdits?.trackStates?.audio?.muted),
        });
    }

    const enabledShots = shots.filter((shot) => shot.enabled);
    const enabledSegmentCount = enabledShots.reduce((sum, shot) => sum + shot.segments.filter((segment) => segment.enabled).length, 0);
    return {
        storyboardNodeId: storyboardNode.id,
        shots,
        audioClips,
        subtitles,
        totalDurationSec: round3(enabledShots.reduce((sum, shot) => sum + shot.segments.filter((segment) => segment.enabled).reduce((segSum, segment) => segSum + segment.durationSec, 0), 0)),
        axisDurationSec: round3(cursor),
        enabledShots: enabledShots.length,
        missingProductShots: shots.filter((shot) => shot.productMissing).length,
        frame: resolveSequenceFrame(shots.flatMap((shot, index) => (shot.enabled ? [productSizes[index]] : []))),
        trackCount: shots.reduce((max, shot) => Math.max(max, shot.track + 1), 1),
        trackStates: cleanEdits?.trackStates || {},
        textClips: cleanEdits?.textClips || [],
        missingReport: shots.flatMap((shot): FilmSequence["missingReport"] =>
            shot.productMissing
                ? [{ key: shot.key, no: shot.no, reason: "product-missing" as const, enabled: shot.enabled }]
                : !shot.productNodeId
                  ? [{ key: shot.key, no: shot.no, reason: "no-product" as const, enabled: shot.enabled }]
                  : [],
        ),
        enabledSegmentCount,
        overClipLimit: enabledSegmentCount > SEQUENCE_CLIP_SOFT_LIMIT,
        exportTargetNodeId: cleanEdits?.exportTargetNodeId,
    };
}
