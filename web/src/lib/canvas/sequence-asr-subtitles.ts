import { segmentsToCues, type AsrSegment, type SubtitleCueLike } from "./audio-unlock";
import { withSequenceTextClips, withSequenceTrackState, type FilmSequence, type SequenceEdits, type SequenceTextClip } from "./sequence-model";
import type { CanvasNodeData } from "@/types/canvas";

/**
 * AI 剪辑 ASR 成片回填（续批泳道 B）：把时间线成片的音频逐源转写成带时间戳
 * 字幕，回填为文本系统 subtitle 类片段（textClips），随既有通道导出
 * （SRT / 剪映文本轨 / FCPXML / Premiere / MP4 烧录都已吃 textClips），
 * 在文本编辑器里可改文案与时间。
 *
 * 音频源口径（与成片实际听得到的声音一致，不给听不到的声音编字幕）：
 * - 启用镜的视频产物：未静音（本镜/所在视频轨）或已分离到音频轨时入选，
 *   提取走既有音视频分离 extractAudioTrack（实时重编码，耗时约等于时长）。
 * - 音频轨普通音频节点条目：有媒体且未静音/未隐藏时入选，音频文件直送转写。
 * - 分离音轨条目与源镜是同一份声音，只按源镜转写一次，不重复计费。
 * 每个音频源一次 ASR 调用（Speech-to-Text 按时长计费）：调用前必须计费确认，
 * 本模块与 services/api/audio-unlock.transcribeAudio 双重守卫；不自动重试，
 * 单源失败显形原文、其余源继续，成功部分仍可预览后由用户确认回填。
 * ASR 时间戳是源媒体时间：回填时按镜起点偏移、按倍速缩放、钳到镜头时间槽，
 * 落在停用片段区间或槽外的 cue 丢弃并计数明示，不静默。
 */

export type SequenceAsrSource = {
    id: string;
    kind: "shot-video" | "audio-clip";
    /** 展示名（镜号/音频标题），进度与失败点名用。 */
    label: string;
    nodeId: string;
    shotKey?: string;
    storageKey?: string;
    contentUrl?: string;
    /** 在时间轴上的起点（秒，轴坐标，与 textClips/台词字幕同口径）。 */
    startSec: number;
    /** 时间槽时长（秒，有效时长口径）；cue 钳到 [startSec, startSec+durationSec]。 */
    durationSec: number;
    /** 源媒体时长（秒，未变速口径），计费时长估算用；推不出时缺省。 */
    sourceDurationSec?: number;
    speed: number;
    /** 停用片段的源时间区间：cue 中点落入即丢弃计数。 */
    disabledSourceRanges: { startSec: number; endSec: number }[];
};

export type SequenceAsrSkipped = { label: string; reason: string };

export type SequenceAsrPlan = {
    sources: SequenceAsrSource[];
    skipped: SequenceAsrSkipped[];
    /** 计费时长估算（秒）：各源源媒体时长之和，未知时长按时间槽估。 */
    estimatedAudioSec: number;
};

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** 从成片序列现算 ASR 音频源清单（纯函数）：入选与跳过都逐条明示原因。 */
export function planSequenceAsrSources(film: FilmSequence, nodes: readonly CanvasNodeData[]): SequenceAsrPlan {
    const nodesById = new Map((nodes || []).map((node) => [node.id, node]));
    const sources: SequenceAsrSource[] = [];
    const skipped: SequenceAsrSkipped[] = [];
    const audioTrack = film.trackStates.audio || {};

    for (const shot of film.shots) {
        const label = `第 ${shot.no} 镜${shot.title ? ` · ${shot.title}` : ""}`;
        if (!shot.enabled) {
            skipped.push({ label, reason: "镜头已停用，不进成片" });
            continue;
        }
        if (shot.productKind !== "video" || !shot.productNodeId) {
            skipped.push({ label, reason: shot.productKind === "image" ? "产物是图片，没有可转写的声音" : "尚无视频产物" });
            continue;
        }
        if (shot.productMissing) {
            skipped.push({ label, reason: "视频产物节点已被删除" });
            continue;
        }
        const storageKey = shot.thumbnail?.kind === "video" ? shot.thumbnail.storageKey : undefined;
        const contentUrl = shot.thumbnail?.kind === "video" ? shot.thumbnail.contentUrl : undefined;
        if (!storageKey && !contentUrl) {
            skipped.push({ label, reason: "视频产物无可用媒体引用" });
            continue;
        }
        // 成片里听得到的判定：分离到音频轨的声音看音频轨状态，否则看本镜/视频轨静音。
        if (shot.audioDetached) {
            if (audioTrack.muted || audioTrack.hidden) {
                skipped.push({ label, reason: "已分离的音轨被静音/隐藏，成片里听不到" });
                continue;
            }
        } else if (shot.muted || shot.trackMuted) {
            skipped.push({ label, reason: "本镜已静音且未分离音轨，成片里听不到" });
            continue;
        }
        sources.push({
            id: `shot-${shot.key}`,
            kind: "shot-video",
            label,
            nodeId: shot.productNodeId,
            shotKey: shot.key,
            storageKey,
            contentUrl,
            startSec: shot.startSec,
            durationSec: shot.durationSec,
            sourceDurationSec: shot.baseDurationSec,
            speed: shot.speed || 1,
            disabledSourceRanges: shot.segments.filter((segment) => !segment.enabled).map((segment) => ({ startSec: segment.sourceStartSec, endSec: segment.sourceEndSec })),
        });
    }

    for (const clip of film.audioClips) {
        if (clip.detachedFromShotKey) continue; // 与源镜同一份声音，已按源镜入选/跳过，不重复。
        const label = clip.title || "音频条目";
        if (!clip.hasMedia) {
            skipped.push({ label, reason: "音频节点尚无媒体内容" });
            continue;
        }
        if (clip.muted || audioTrack.muted || audioTrack.hidden) {
            skipped.push({ label, reason: "音频轨/条目已静音或隐藏，成片里听不到" });
            continue;
        }
        const node = nodesById.get(clip.nodeId);
        const storageKey = node?.metadata?.storageKey || undefined;
        const contentUrl = node?.metadata?.content || undefined;
        if (!storageKey && !contentUrl) {
            skipped.push({ label, reason: "音频节点无可用媒体引用" });
            continue;
        }
        sources.push({
            id: `audio-${clip.nodeId}`,
            kind: "audio-clip",
            label,
            nodeId: clip.nodeId,
            storageKey,
            contentUrl,
            startSec: clip.startSec,
            durationSec: clip.durationSec ?? 0,
            sourceDurationSec: clip.durationSec,
            speed: 1,
            disabledSourceRanges: [],
        });
    }

    sources.sort((a, b) => a.startSec - b.startSec);
    const estimatedAudioSec = round3(sources.reduce((sum, source) => sum + (source.sourceDurationSec ?? source.durationSec), 0));
    return { sources, skipped, estimatedAudioSec };
}

export type OffsetAsrCuesResult = {
    cues: SubtitleCueLike[];
    /** 落在停用片段区间被丢弃的 cue 数。 */
    droppedDisabled: number;
    /** 起点在时间槽外被丢弃的 cue 数（源媒体比镜头槽长等）。 */
    droppedOutside: number;
    /** 终点被钳到槽尾的 cue 数。 */
    clamped: number;
};

/**
 * ASR 片段 → 时间轴 cue：先按 segmentsToCues 组装（合并/拆分口径与音频节点
 * ASR 一致），再偏移+倍速缩放+钳槽。durationSec 为 0（音频时长未知）时不钳槽。
 */
export function offsetAsrCues(segments: readonly AsrSegment[], source: Pick<SequenceAsrSource, "startSec" | "durationSec" | "speed" | "disabledSourceRanges">): OffsetAsrCuesResult {
    const speed = source.speed > 0 ? source.speed : 1;
    const slotEnd = source.durationSec > 0 ? source.startSec + source.durationSec : Number.POSITIVE_INFINITY;
    const cues: SubtitleCueLike[] = [];
    let droppedDisabled = 0;
    let droppedOutside = 0;
    let clamped = 0;
    for (const cue of segmentsToCues(segments)) {
        const midSourceSec = (cue.startSec + cue.endSec) / 2;
        if (source.disabledSourceRanges.some((range) => midSourceSec >= range.startSec && midSourceSec < range.endSec)) {
            droppedDisabled += 1;
            continue;
        }
        const startSec = round3(source.startSec + cue.startSec / speed);
        let endSec = round3(source.startSec + cue.endSec / speed);
        if (startSec >= slotEnd) {
            droppedOutside += 1;
            continue;
        }
        if (endSec > slotEnd) {
            endSec = round3(slotEnd);
            clamped += 1;
        }
        if (endSec <= startSec) {
            droppedOutside += 1;
            continue;
        }
        cues.push({ startSec, endSec, text: cue.text });
    }
    return { cues, droppedDisabled, droppedOutside, clamped };
}

export type SequenceAsrSourceResult = {
    source: SequenceAsrSource;
    status: "done" | "no-timestamps" | "failed" | "cancelled";
    cues: SubtitleCueLike[];
    /** 转写纯文本（无时间戳时靠它显形，不编造时间轴）。 */
    text: string;
    /** 失败原文（status=failed 时）。 */
    error?: string;
    droppedDisabled: number;
    droppedOutside: number;
    clamped: number;
};

export type SequenceAsrDeps = {
    /** 取该源的音频 Blob：视频源走音视频分离提取，音频源直读媒体。失败抛 Error 原文。 */
    loadAudio: (source: SequenceAsrSource, signal: AbortSignal, onProgress: (ratio: number | null) => void) => Promise<Blob>;
    /** ASR 转写（付费）：宿主接 services/api/audio-unlock.transcribeAudio，计费守卫在服务层再守一次。 */
    transcribe: (source: SequenceAsrSource, file: Blob, signal: AbortSignal) => Promise<{ text: string; segments: AsrSegment[] }>;
};

export type SequenceAsrProgress = { source: SequenceAsrSource; phase: "loading" | "transcribing" | "done" | "failed" | "cancelled"; ratio?: number | null; error?: string };

/**
 * 逐源顺序转写（付费调用不并行轰炸、提取是实时重编码）：单源失败记录原文后
 * 继续下一源；取消后未开始的源记 cancelled。billingConfirmed 不为 true 时
 * 在任何取音频/转写之前抛错——提取本身虽免费，也不让用户白等实时提取。
 */
export async function runSequenceAsrTranscription(
    sources: readonly SequenceAsrSource[],
    deps: SequenceAsrDeps,
    options: { billingConfirmed?: boolean; signal?: AbortSignal; onProgress?: (progress: SequenceAsrProgress) => void },
): Promise<SequenceAsrSourceResult[]> {
    if (options.billingConfirmed !== true) {
        throw new Error("未确认计费：ASR 按音频时长计费，每个音频源一次调用。确认后再开始转写。");
    }
    const results: SequenceAsrSourceResult[] = [];
    const signal = options.signal ?? new AbortController().signal;
    for (const source of sources) {
        if (signal.aborted) {
            results.push({ source, status: "cancelled", cues: [], text: "", droppedDisabled: 0, droppedOutside: 0, clamped: 0 });
            options.onProgress?.({ source, phase: "cancelled" });
            continue;
        }
        try {
            options.onProgress?.({ source, phase: "loading", ratio: 0 });
            const file = await deps.loadAudio(source, signal, (ratio) => options.onProgress?.({ source, phase: "loading", ratio }));
            if (signal.aborted) throw new DOMException("已取消转写", "AbortError");
            options.onProgress?.({ source, phase: "transcribing" });
            const transcription = await deps.transcribe(source, file, signal);
            const offset = offsetAsrCues(transcription.segments, source);
            const status = transcription.segments.length ? "done" : "no-timestamps";
            results.push({ source, status, cues: offset.cues, text: transcription.text, droppedDisabled: offset.droppedDisabled, droppedOutside: offset.droppedOutside, clamped: offset.clamped });
            options.onProgress?.({ source, phase: "done" });
        } catch (error) {
            const cancelled = signal.aborted || (error instanceof Error && error.name === "AbortError");
            const message = error instanceof Error ? error.message : String(error);
            results.push({ source, status: cancelled ? "cancelled" : "failed", cues: [], text: "", error: cancelled ? undefined : message, droppedDisabled: 0, droppedOutside: 0, clamped: 0 });
            options.onProgress?.({ source, phase: cancelled ? "cancelled" : "failed", error: cancelled ? undefined : message });
        }
    }
    return results;
}

/** ASR 回填片段的 id 前缀：重跑回填只替换上一批 ASR 片段，手动文本片段不动。 */
export const ASR_SUBTITLE_CLIP_ID_PREFIX = "asr-";
/** 文本片段落盘上限（与 sequence-model sanitizeTextClips 的 slice 口径一致，超限显形不静默截断）。 */
export const SEQUENCE_TEXT_CLIP_CAP = 200;

export type AsrSubtitleBackfillResult = {
    edits: SequenceEdits;
    appliedCount: number;
    /** 被替换掉的上一批 ASR 片段数。 */
    replacedCount: number;
    /** 因文本片段上限没落进去的 cue 数（>0 时 UI 必须明示）。 */
    droppedOverCap: number;
};

/**
 * cue → 字幕轨条目回填：写成 kind="subtitle" 的 textClips（可编辑、随导出），
 * 一次 onEditsChange 一条历史。hideDialogueTrack 时同批隐藏台词字幕轨，
 * 避免台词字幕与 ASR 字幕双份导出（用户可在轨道开关处恢复）。
 * 注意 textClips 落盘时间精度 0.1 秒（sanitize 口径），ASR 时间戳据此取整。
 */
export function buildAsrSubtitleBackfill(edits: SequenceEdits | undefined, cues: readonly SubtitleCueLike[], options: { batchId: string; hideDialogueTrack?: boolean }): AsrSubtitleBackfillResult {
    const existing = edits?.textClips || [];
    const kept = existing.filter((clip) => !clip.id.startsWith(ASR_SUBTITLE_CLIP_ID_PREFIX));
    const replacedCount = existing.length - kept.length;
    const sorted = [...cues].filter((cue) => cue.text.trim() && cue.endSec > cue.startSec).sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
    const room = Math.max(0, SEQUENCE_TEXT_CLIP_CAP - kept.length);
    const applied = sorted.slice(0, room);
    const clips: SequenceTextClip[] = [
        ...kept,
        ...applied.map((cue, index) => ({
            id: `${ASR_SUBTITLE_CLIP_ID_PREFIX}${options.batchId}-${index}`,
            kind: "subtitle" as const,
            text: cue.text.trim(),
            startSec: cue.startSec,
            durationSec: Math.max(0.1, cue.endSec - cue.startSec),
        })),
    ];
    let next = withSequenceTextClips(edits, clips);
    if (options.hideDialogueTrack) next = withSequenceTrackState(next, "subtitle", { hidden: true });
    return { edits: next, appliedCount: applied.length, replacedCount, droppedOverCap: sorted.length - applied.length };
}
