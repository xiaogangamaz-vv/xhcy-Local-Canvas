/**
 * 预览播放计划（第四批 C 泳道）：把 FilmSequence 编译成一条可直接播放的计划。
 *
 * 口径（与 sequence-model 对账，改口径先改这里并同步单测）：
 * - 只排启用镜的启用段，依次首尾相接压缩排布；停用镜/停用段不占预览时长，
 *   因此 plan.totalDurationSec === film.totalDurationSec（模型同口径只累计启用段）。
 * - 转场不重叠、不缩短总时长：转场窗口以相邻段边界为中心，时长默认 0.5 秒，
 *   钳制到相邻两段较短者的一半（cut 为 0）。窗口前半段下一段以首帧/入点帧淡入，
 *   后半段上一段以尾帧淡出，段内源时间不被转场吃掉。只在跨镜边界生成转场，
 *   同镜分割段之间是连续源，永远硬切（中间段停用时是跳切）。
 * - 产物缺失/无产物/无媒体的段不跳过：标记 placeholder 占位（黑场+镜号文案），
 *   时长照常计入，原因如实带出（product-missing / no-product / no-media）。
 *   productMissing 即使还有另一类产物残存也占位——成片引用的产物已删，
 *   拿残存图冒充成片会掩盖源缺失（与 missingReport 同口径）。
 * - 轨隐藏（trackHidden）只隐藏画面，时长与声音照常；静音口径 audible =
 *   !muted && !trackMuted。字幕轨隐藏时 cuesSuppressed，文本轨隐藏时 textSuppressed，
 *   音频轨静音/隐藏都使音频条目 effectiveMuted（隐藏的音频轨不该出声）。
 * - 字幕 cue 按所属镜的启用段跨度对齐（模型 cue 是含停用占位的轴坐标，
 *   预览是压缩坐标，必须重映射）；所属镜无启用段的 cue 丢弃并计数。
 * - 文本片段 startSec 按时间轴轴坐标理解，经轴→预览映射换算（落在停用区间内
 *   被压缩到边界，整段落在停用区间的丢弃并计数）。
 * - 分离音轨条目对齐到源镜启用段跨度，源入点取首个启用段的 sourceStartSec；
 *   源镜停用/无启用段时条目丢弃并计数。普通音频条目 startSec 是模型按音频
 *   节点顺序首尾相接的坐标，原样作为预览坐标。
 * - 淡入只作用于本镜首个启用段、淡出只作用于末个启用段（单段时两者都作用），
 *   淡入/淡出时长钳制到段长。增益由 previewGainAt 计算，volume 可达 2，
 *   播放器落到 HTMLMediaElement.volume 时钳到 1（无 WebAudio 放大，属已知近似）。
 */

import type { FilmSequence, SequenceShotClip, SequenceSubtitleCue, SequenceTextClip, SequenceTransitionKind } from "./sequence-model";

/** 转场默认时长（秒）：窗口以段边界为中心，再钳制到相邻较短段的一半。 */
export const SEQUENCE_PREVIEW_TRANSITION_SEC = 0.5;

export type SequencePreviewPlaceholderReason = "product-missing" | "no-product" | "no-media";

export type SequencePreviewSegment = {
    /** `${shotKey}#${segmentIndex}`，与模型 segment id 一致。 */
    id: string;
    shotKey: string;
    shotNo: number;
    title?: string;
    segmentIndex: number;
    /** 预览坐标起点/终点（秒，压缩后）。 */
    startSec: number;
    endSec: number;
    /** 有效时长（源段长 / 倍速）。 */
    durationSec: number;
    /** 源媒体入点/出点（秒，源时长口径）。 */
    sourceStartSec: number;
    sourceEndSec: number;
    speed: number;
    volume: number;
    /** 本段实际生效的淡入/淡出（秒，已按首/末段与段长钳制）。 */
    fadeInSec: number;
    fadeOutSec: number;
    /** 静音口径：本镜静音或所在视频轨静音时为 false。 */
    audible: boolean;
    /** 所在视频轨隐藏时画面不显示（黑场），时长与声音不受影响。 */
    visualHidden: boolean;
    productNodeId?: string;
    /** 实际可渲染的媒体类型（缩略图口径优先，与面板取图一致）；占位段仍带引用类型供文案。 */
    mediaKind?: "video" | "image";
    storageKey?: string;
    contentUrl?: string;
    /** 非空即占位段：黑场+镜号文案，不跳过、不静默。 */
    placeholder?: { reason: SequencePreviewPlaceholderReason; label: string };
    /** 本段之后（跨镜时）的转场；同镜段间与末段缺省。 */
    transitionAfter?: SequencePreviewTransition;
};

export type SequencePreviewTransition = {
    kind: SequenceTransitionKind;
    /** 窗口时长（秒）；cut 为 0。 */
    durationSec: number;
    /**
     * 预览是否为近似渲染（泳道 B 标注一致性）：非 cut 转场的邻段在预览里是
     * 定格帧（入点/尾帧）而非真实运动画面，pixel-dissolve 更是 CSS 近似；
     * 播放器对所有 approximate 转场统一标注，不再只标 pixel-dissolve。
     */
    approximate: boolean;
    /** 窗口起点/边界/终点（预览坐标），窗口以边界为中心。 */
    startSec: number;
    boundarySec: number;
    endSec: number;
    fromSegmentId: string;
    toSegmentId: string;
};

export type SequencePreviewShotSpan = {
    shotKey: string;
    shotNo: number;
    startSec: number;
    endSec: number;
};

export type SequencePreviewSubtitle = SequenceSubtitleCue & { shotNo: number };

export type SequencePreviewTextClip = SequenceTextClip & {
    /** 预览坐标（轴坐标映射后）；durationSec 已按映射后跨度重算。 */
    previewStartSec: number;
    previewEndSec: number;
};

export type SequencePreviewAudio = {
    id: string;
    nodeId: string;
    title: string;
    /** 预览坐标起点（秒）。 */
    startSec: number;
    durationSec?: number;
    hasMedia: boolean;
    detachedFromShotKey?: string;
    /** 源媒体入点（秒）：分离音轨取源镜首个启用段入点，普通音频为 0。 */
    sourceStartSec: number;
    volume: number;
    /** 播放倍速：分离音轨跟随源镜倍速，普通音频为 1。 */
    speed: number;
    /** 生效静音：条目自身静音或音频轨静音/隐藏。 */
    muted: boolean;
};

export type SequencePreviewPlan = {
    segments: SequencePreviewSegment[];
    transitions: SequencePreviewTransition[];
    shotSpans: SequencePreviewShotSpan[];
    subtitles: SequencePreviewSubtitle[];
    /** 字幕轨被隐藏：cues 仍在计划里，播放器据此不显示。 */
    subtitlesSuppressed: boolean;
    textClips: SequencePreviewTextClip[];
    textSuppressed: boolean;
    audio: SequencePreviewAudio[];
    /** 与 film.totalDurationSec 对账（转场不缩短总时长，见文件头）。 */
    totalDurationSec: number;
    /** 因无启用段/落在停用区间被丢弃的条目计数，显形不静默。 */
    dropped: { subtitles: number; textClips: number; detachedAudio: number };
};

const round3 = (value: number) => Math.round(value * 1000) / 1000;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const PLACEHOLDER_LABEL: Record<SequencePreviewPlaceholderReason, string> = {
    "product-missing": "产物节点已被删除",
    "no-product": "尚无产物，待生成",
    "no-media": "产物节点无媒体内容",
};

function placeholderOf(shot: SequenceShotClip): SequencePreviewSegment["placeholder"] {
    const reason: SequencePreviewPlaceholderReason | undefined = shot.productMissing ? "product-missing" : !shot.productNodeId ? "no-product" : !shot.thumbnail?.storageKey && !shot.thumbnail?.contentUrl ? "no-media" : undefined;
    return reason ? { reason, label: `第 ${shot.no} 镜 · ${PLACEHOLDER_LABEL[reason]}` } : undefined;
}

/** 段在预览坐标的增益：静音口径、音量与淡入淡出斜坡（offset 为段内秒数）。 */
export function previewGainAt(segment: Pick<SequencePreviewSegment, "audible" | "volume" | "fadeInSec" | "fadeOutSec" | "durationSec">, offsetSec: number): number {
    if (!segment.audible) return 0;
    let gain = segment.volume;
    if (segment.fadeInSec > 0) gain *= clamp(offsetSec / segment.fadeInSec, 0, 1);
    if (segment.fadeOutSec > 0) gain *= clamp((segment.durationSec - offsetSec) / segment.fadeOutSec, 0, 1);
    return round3(clamp(gain, 0, 2));
}

/** 编译预览播放计划（纯函数，不改 film）。 */
export function compileSequencePreviewPlan(film: FilmSequence): SequencePreviewPlan {
    const segments: SequencePreviewSegment[] = [];
    const shotSpans: SequencePreviewShotSpan[] = [];
    const spanByShotKey = new Map<string, SequencePreviewShotSpan>();
    const firstSourceStartByShotKey = new Map<string, number>();
    // 轴坐标（含停用占位）→ 预览坐标的 piecewise 映射表：每个启用段一条。
    const axisMap: { axisStart: number; axisEnd: number; previewStart: number }[] = [];
    let cursor = 0;

    for (const shot of film.shots) {
        if (!shot.enabled) continue;
        const enabledSegments = shot.segments.filter((segment) => segment.enabled);
        if (!enabledSegments.length) continue;
        const placeholder = placeholderOf(shot);
        const spanStart = cursor;
        enabledSegments.forEach((segment, position) => {
            const durationSec = round3(segment.durationSec);
            const entry: SequencePreviewSegment = {
                id: segment.id,
                shotKey: shot.key,
                shotNo: shot.no,
                title: shot.title,
                segmentIndex: segment.index,
                startSec: round3(cursor),
                endSec: round3(cursor + durationSec),
                durationSec,
                sourceStartSec: segment.sourceStartSec,
                sourceEndSec: segment.sourceEndSec,
                speed: shot.speed,
                volume: shot.volume,
                fadeInSec: position === 0 ? round3(Math.min(shot.fadeInSec, durationSec)) : 0,
                fadeOutSec: position === enabledSegments.length - 1 ? round3(Math.min(shot.fadeOutSec, durationSec)) : 0,
                audible: !shot.muted && !shot.trackMuted,
                visualHidden: shot.trackHidden,
                productNodeId: shot.productNodeId,
                mediaKind: shot.thumbnail?.kind || shot.productKind,
                storageKey: shot.thumbnail?.storageKey,
                contentUrl: shot.thumbnail?.contentUrl,
                placeholder,
            };
            segments.push(entry);
            axisMap.push({
                axisStart: round3(shot.startSec + segment.sourceStartSec / shot.speed),
                axisEnd: round3(shot.startSec + segment.sourceEndSec / shot.speed),
                previewStart: entry.startSec,
            });
            cursor = round3(cursor + durationSec);
        });
        const span = { shotKey: shot.key, shotNo: shot.no, startSec: round3(spanStart), endSec: round3(cursor) };
        shotSpans.push(span);
        spanByShotKey.set(shot.key, span);
        firstSourceStartByShotKey.set(shot.key, enabledSegments[0].sourceStartSec);
    }

    const transitions: SequencePreviewTransition[] = [];
    const shotByKey = new Map(film.shots.map((shot) => [shot.key, shot]));
    for (let index = 0; index + 1 < segments.length; index += 1) {
        const from = segments[index];
        const to = segments[index + 1];
        if (from.shotKey === to.shotKey) continue;
        const kind = shotByKey.get(from.shotKey)?.transitionAfter || "dissolve";
        const durationSec = kind === "cut" ? 0 : round3(Math.min(SEQUENCE_PREVIEW_TRANSITION_SEC, from.durationSec / 2, to.durationSec / 2));
        const boundarySec = from.endSec;
        const transition: SequencePreviewTransition = {
            kind,
            durationSec,
            approximate: kind !== "cut" && durationSec > 0,
            startSec: round3(boundarySec - durationSec / 2),
            boundarySec,
            endSec: round3(boundarySec + durationSec / 2),
            fromSegmentId: from.id,
            toSegmentId: to.id,
        };
        from.transitionAfter = transition;
        transitions.push(transition);
    }

    const mapAxisTime = (axisSec: number): number => {
        if (!axisMap.length) return 0;
        for (const piece of axisMap) {
            if (axisSec < piece.axisStart) return piece.previewStart;
            if (axisSec <= piece.axisEnd) return round3(piece.previewStart + (axisSec - piece.axisStart));
        }
        return round3(cursor);
    };

    let droppedSubtitles = 0;
    const subtitles: SequencePreviewSubtitle[] = [];
    for (const cue of film.subtitles) {
        const span = spanByShotKey.get(cue.key);
        if (!span) {
            droppedSubtitles += 1;
            continue;
        }
        subtitles.push({ ...cue, shotNo: span.shotNo, startSec: span.startSec, endSec: span.endSec });
    }

    let droppedTextClips = 0;
    const textClips: SequencePreviewTextClip[] = [];
    for (const clip of film.textClips) {
        const previewStartSec = mapAxisTime(clip.startSec);
        const previewEndSec = mapAxisTime(clip.startSec + clip.durationSec);
        if (previewEndSec <= previewStartSec) {
            droppedTextClips += 1;
            continue;
        }
        textClips.push({ ...clip, previewStartSec, previewEndSec, durationSec: round3(previewEndSec - previewStartSec) });
    }

    const audioTrackMuted = Boolean(film.trackStates.audio?.muted || film.trackStates.audio?.hidden);
    let droppedDetachedAudio = 0;
    const audio: SequencePreviewAudio[] = [];
    film.audioClips.forEach((clip, index) => {
        if (clip.detachedFromShotKey) {
            const span = spanByShotKey.get(clip.detachedFromShotKey);
            if (!span) {
                droppedDetachedAudio += 1;
                return;
            }
            audio.push({
                id: `detached-${clip.detachedFromShotKey}`,
                nodeId: clip.nodeId,
                title: clip.title,
                startSec: span.startSec,
                durationSec: round3(span.endSec - span.startSec),
                hasMedia: clip.hasMedia,
                detachedFromShotKey: clip.detachedFromShotKey,
                sourceStartSec: firstSourceStartByShotKey.get(clip.detachedFromShotKey) || 0,
                volume: clip.volume ?? 1,
                speed: shotByKey.get(clip.detachedFromShotKey)?.speed ?? 1,
                muted: Boolean(clip.muted) || audioTrackMuted,
            });
            return;
        }
        audio.push({
            id: `audio-${clip.nodeId}-${index}`,
            nodeId: clip.nodeId,
            title: clip.title,
            startSec: clip.startSec,
            durationSec: clip.durationSec,
            hasMedia: clip.hasMedia,
            sourceStartSec: 0,
            volume: clip.volume ?? 1,
            speed: 1,
            muted: Boolean(clip.muted) || audioTrackMuted,
        });
    });

    return {
        segments,
        transitions,
        shotSpans,
        subtitles,
        subtitlesSuppressed: Boolean(film.trackStates.subtitle?.hidden),
        textClips,
        textSuppressed: Boolean(film.trackStates.text?.hidden),
        audio,
        totalDurationSec: round3(cursor),
        dropped: { subtitles: droppedSubtitles, textClips: droppedTextClips, detachedAudio: droppedDetachedAudio },
    };
}

/** 预览坐标 t 命中的段（末尾时刻归最后一段）；无段时 undefined。 */
export function previewSegmentAt(plan: SequencePreviewPlan, timeSec: number): SequencePreviewSegment | undefined {
    if (!plan.segments.length) return undefined;
    return plan.segments.find((segment) => timeSec >= segment.startSec && timeSec < segment.endSec) || (timeSec >= plan.totalDurationSec ? plan.segments[plan.segments.length - 1] : plan.segments[0]);
}

/** 预览坐标 t 命中的字幕 cue（轨隐藏时由调用方按 subtitlesSuppressed 决定是否显示）。 */
export function previewSubtitleAt(plan: SequencePreviewPlan, timeSec: number): SequencePreviewSubtitle | undefined {
    return plan.subtitles.find((cue) => timeSec >= cue.startSec && timeSec < cue.endSec);
}

/** 预览坐标 t 命中的文本片段（可多条叠加）。 */
export function previewTextClipsAt(plan: SequencePreviewPlan, timeSec: number): SequencePreviewTextClip[] {
    return plan.textClips.filter((clip) => timeSec >= clip.previewStartSec && timeSec < clip.previewEndSec);
}

export type SequenceTransitionVisual = {
    /** 缓动后的进度 0..1（smoothstep，起止柔和）。 */
    eased: number;
    /** from 层不透明度。 */
    fromOpacity: number;
    /** to 层不透明度。 */
    toOpacity: number;
    /** fade-black/white 过渡层不透明度（其余为 0）。 */
    overlayOpacity: number;
    /** pixel-dissolve 的 CSS filter（其余 undefined）。 */
    filter?: string;
};

/**
 * 转场视觉参数（纯函数，播放器与单测共用一份口径）：
 * - dissolve：smoothstep 缓动交叉淡化（此前线性，起止生硬）；
 * - fade-black/white：过渡层三角波，边界处全覆盖换段；
 * - pixel-dissolve：4 级阶梯透明度 + 中段最强 blur 的 CSS 近似（标注 approximate）；
 * - cut：直接切换。
 * progress 钳制 0..1。
 */
export function previewTransitionVisual(kind: SequenceTransitionKind, progress: number): SequenceTransitionVisual {
    const p = clamp(Number.isFinite(progress) ? progress : 0, 0, 1);
    const eased = round3(p * p * (3 - 2 * p));
    if (kind === "cut") return { eased: p >= 0.5 ? 1 : 0, fromOpacity: p >= 0.5 ? 0 : 1, toOpacity: p >= 0.5 ? 1 : 0, overlayOpacity: 0 };
    if (kind === "fade-black" || kind === "fade-white") {
        return { eased, fromOpacity: p < 0.5 ? 1 : 0, toOpacity: p < 0.5 ? 0 : 1, overlayOpacity: round3(p < 0.5 ? eased * 2 : (1 - eased) * 2) };
    }
    if (kind === "pixel-dissolve") {
        const stepped = Math.round(eased * 4) / 4;
        const blurPx = round3((1 - Math.abs(p - 0.5) * 2) * 6);
        return { eased, fromOpacity: round3(1 - stepped), toOpacity: stepped, overlayOpacity: 0, filter: `blur(${blurPx}px) contrast(1.15)` };
    }
    return { eased, fromOpacity: round3(1 - eased), toOpacity: eased, overlayOpacity: 0 };
}
