/**
 * MP4 成片合成计划（纯逻辑）：把 FilmSequence 编译成画布内 MP4 导出可直接执行的计划。
 *
 * 口径（与 sequence-preview-plan 对账，不另造一套排布）：
 * - 片段排布/转场窗口/字幕/文本/分离音轨坐标全部复用 compileSequencePreviewPlan
 *   的压缩坐标，plan.totalDurationSec === film.totalDurationSec。
 * - 混音计划三路：视频段自身声音（audible 口径，含音量/淡入淡出/变速）、
 *   分离音轨条目、普通音频条目；静音是用户意图不算降级，无媒体/越界裁剪逐条降级显形。
 * - 成片总时长以视频轨为准：音频条目超出片尾的部分裁掉并降级说明，不延长成片。
 * - 多视频轨是组织层（sequence-model 口径），成片按顺序串联、无画中画叠加，轨数 >1 时降级明示。
 * - 带不了的（占位段黑场、像素溶解近似、文字动画静态化、片头多行合并等）全部进
 *   degradations 逐条列明，导出前 UI 展示、导出后报告保留，不静默冒充。
 *
 * 时长上限（诚实口径）：纯前端管线把整片文件攒在内存（mp4-muxer ArrayBufferTarget +
 * fastStart in-memory 二次整理）且混音用 OfflineAudioContext 整段渲染
 * （48kHz 立体声 float32 ≈ 0.38MB/秒，10 分钟 ≈ 230MB，仅混音缓冲一项），
 * 再叠加各源素材解码缓冲与成片 Blob 副本，20 分钟在普通机器上大概率 OOM/被浏览器杀页。
 * 因此硬上限 MP4_EXPORT_MAX_DURATION_SEC = 600 秒（10 分钟），超限在计划层 blockers
 * 拦截并指路草稿导出/拆分时间线，不假承诺 20 分钟。编码耗时另按实测帧率在 UI 明示量级。
 */

import type { FilmSequence } from "./sequence-model";
import { compileSequencePreviewPlan, type SequencePreviewAudio, type SequencePreviewPlan, type SequencePreviewSegment, type SequencePreviewSubtitle, type SequencePreviewTextClip, type SequencePreviewTransition } from "./sequence-preview-plan";
import { resolveTextFont, resolveTextPreset } from "./sequence-text-presets";

/** MP4 成片时长硬上限（秒）：内存口径见文件头，超限拦截不假承诺。 */
export const MP4_EXPORT_MAX_DURATION_SEC = 600;

export type Mp4ResolutionOption = "source" | "720p" | "1080p";
export type Mp4FpsOption = 24 | 30;

export type Mp4Degradation = {
    /** 稳定降级码，UI/报告按码计数，不靠解析 message。 */
    code: string;
    /** 中文原文，可直接展示。 */
    message: string;
};

/** 一路混音条目：源媒体引用 + 放置坐标 + 增益包络，运行时按此调度 OfflineAudioContext。 */
export type Mp4AudioItem = {
    id: string;
    kind: "segment" | "detached" | "audio";
    title: string;
    /** 源节点 id（分离/普通音频按节点现查媒体；视频段自身声音用 storageKey/contentUrl）。 */
    nodeId?: string;
    storageKey?: string;
    contentUrl?: string;
    /** 成片坐标起点（秒）。 */
    startSec: number;
    /** 有效时长（秒，已按片尾裁剪）；普通音频时长未知时为 undefined，运行时按解码实长再裁。 */
    durationSec?: number;
    /** 源媒体入点（秒）。 */
    sourceStartSec: number;
    speed: number;
    volume: number;
    fadeInSec: number;
    fadeOutSec: number;
};

export type Mp4ExportPlan = {
    width: number;
    height: number;
    fps: number;
    totalDurationSec: number;
    totalFrames: number;
    segments: SequencePreviewSegment[];
    transitions: SequencePreviewTransition[];
    /** 烧录字幕（字幕轨隐藏时为空，降级清单说明）。 */
    subtitles: SequencePreviewSubtitle[];
    /** 烧录文本片段（文本轨隐藏时为空，降级清单说明）。 */
    textClips: SequencePreviewTextClip[];
    audioItems: Mp4AudioItem[];
    degradations: Mp4Degradation[];
    /** 非空即不可导出（无片段/零时长/超上限），逐条原文显形。 */
    blockers: string[];
};

const round3 = (value: number) => Math.round(value * 1000) / 1000;
const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/**
 * 成片尺寸：源尺寸原样（仅取偶数，H.264 4:2:0 要求）；720p/1080p 按画幅等比缩进
 * 1280×720 / 1920×1080 盒内，不放大超过源尺寸（放大不产生细节，只涨体积与耗时）。
 * 画幅未知（frame 0×0）回落 1280×720 并由调用方记降级，不假定素材就是这个尺寸。
 */
export function resolveMp4FrameSize(frame: { width: number; height: number }, resolution: Mp4ResolutionOption): { width: number; height: number; frameUnknown: boolean; cappedToSource: boolean } {
    const frameUnknown = !(frame.width > 0 && frame.height > 0);
    const source = frameUnknown ? { width: 1280, height: 720 } : frame;
    if (resolution === "source") return { width: even(source.width), height: even(source.height), frameUnknown, cappedToSource: false };
    const box = resolution === "720p" ? { width: 1280, height: 720 } : { width: 1920, height: 1080 };
    const scale = Math.min(box.width / source.width, box.height / source.height, 1);
    return { width: even(source.width * scale), height: even(source.height * scale), frameUnknown, cappedToSource: scale >= 1 && !frameUnknown };
}

/** 编译 MP4 合成计划（纯函数，不改 film）。 */
export function buildMp4ExportPlan(film: FilmSequence, options: { resolution: Mp4ResolutionOption; fps: Mp4FpsOption }): Mp4ExportPlan {
    const preview: SequencePreviewPlan = compileSequencePreviewPlan(film);
    const degradations: Mp4Degradation[] = [];
    const blockers: string[] = [];
    const totalDurationSec = preview.totalDurationSec;

    if (!preview.segments.length) blockers.push("时间线没有启用的镜头片段，无法导出 MP4 成片（先启用至少一镜）");
    if (preview.segments.length && totalDurationSec <= 0) blockers.push("成片总时长为 0 秒，无法导出 MP4 成片");
    if (totalDurationSec > MP4_EXPORT_MAX_DURATION_SEC) {
        blockers.push(
            `成片总时长 ${Math.round(totalDurationSec)} 秒超过画布内 MP4 上限 ${MP4_EXPORT_MAX_DURATION_SEC} 秒（10 分钟）：纯前端合成把整片与混音缓冲都攒在浏览器内存，20 分钟量级大概率内存不足被杀页，不做假承诺。请拆分时间线分段导出，或改用剪映/Premiere 草稿导出后在桌面软件渲染长片`,
        );
    }

    const size = resolveMp4FrameSize(film.frame, options.resolution);
    if (size.frameUnknown) degradations.push({ code: "frame-unknown", message: "素材尺寸未知，成片画幅按 1280×720 假定，画面等比适配留黑边" });
    if (size.cappedToSource) degradations.push({ code: "resolution-capped", message: `源素材小于所选档位，成片按源尺寸 ${size.width}×${size.height} 导出，不放大` });

    if (film.trackCount > 1) {
        degradations.push({ code: "multi-track-sequential", message: `时间线有 ${film.trackCount} 条视频轨：轨道是组织层，成片按镜头顺序串联拼接，不做画中画叠加合成` });
    }
    for (const segment of preview.segments) {
        if (segment.placeholder) {
            degradations.push({ code: `placeholder-${segment.placeholder.reason}`, message: `${segment.placeholder.label}：该段成片为黑场占位（时长保留），不拿残存素材冒充` });
        } else if (segment.visualHidden) {
            degradations.push({ code: "track-hidden", message: `第 ${segment.shotNo} 镜所在视频轨已隐藏：该段成片为黑场（声音保留）` });
        }
    }
    const pixelDissolves = preview.transitions.filter((transition) => transition.kind === "pixel-dissolve" && transition.durationSec > 0).length;
    if (pixelDissolves) degradations.push({ code: "pixel-dissolve-approx", message: `${pixelDissolves} 处像素溶解转场在成片中为阶梯透明度+模糊近似（与预览同一口径，无真像素块效果；Premiere 导出为原生 Pixel Dissolve）` });

    const subtitles = preview.subtitlesSuppressed ? [] : preview.subtitles;
    if (preview.subtitlesSuppressed && preview.subtitles.length) degradations.push({ code: "subtitles-suppressed", message: "字幕轨已隐藏：台词字幕不烧录进成片" });
    if (preview.dropped.subtitles) degradations.push({ code: "subtitles-dropped", message: `${preview.dropped.subtitles} 条字幕所属镜头无启用段，未烧录` });

    const textClips = preview.textSuppressed ? [] : preview.textClips;
    if (preview.textSuppressed && preview.textClips.length) degradations.push({ code: "text-suppressed", message: "文本轨已隐藏：标题/标注等文本片段不烧录进成片" });
    if (preview.dropped.textClips) degradations.push({ code: "text-dropped", message: `${preview.dropped.textClips} 条文本片段整段落在停用区间，未烧录` });
    for (const clip of textClips) {
        if (clip.animationId && clip.animationId !== "none") {
            degradations.push({ code: "text-animation-static", message: `文本「${clip.text.slice(0, 20)}」带文字动画（${clip.animationId}）：成片静态烧录，不带动画` });
        }
        const preset = resolveTextPreset(clip.presetId, clip.kind);
        if (preset.fellBack) degradations.push({ code: "text-preset-fallback", message: `文本「${clip.text.slice(0, 20)}」预设 ${clip.presetId} 未知，按默认预设烧录` });
        else if (preset.preset.lines?.length) degradations.push({ code: "text-opener-merged", message: `片头文本「${clip.text.slice(0, 20)}」的多行版式在成片中合并为单块文本烧录` });
        const font = resolveTextFont(clip.fontId);
        if (font.fellBack) degradations.push({ code: "text-font-fallback", message: `文本「${clip.text.slice(0, 20)}」字体 ${clip.fontId} 未知，按默认字体烧录` });
    }

    const audioItems: Mp4AudioItem[] = [];
    // 一路：视频段自身声音。分离音轨的源镜按 audioDetached 直接排除原声防双声，
    // 不只依赖 clipEdits.muted（落盘数据不一致时也不能双声）。
    const detachedShotKeys = new Set(film.shots.filter((shot) => shot.audioDetached).map((shot) => shot.key));
    for (const segment of preview.segments) {
        if (segment.placeholder || segment.mediaKind !== "video" || !segment.audible || detachedShotKeys.has(segment.shotKey)) continue;
        audioItems.push({
            id: `segment-${segment.id}`,
            kind: "segment",
            title: `第 ${segment.shotNo} 镜原声`,
            nodeId: segment.productNodeId,
            storageKey: segment.storageKey,
            contentUrl: segment.contentUrl,
            startSec: segment.startSec,
            durationSec: segment.durationSec,
            sourceStartSec: segment.sourceStartSec,
            speed: segment.speed,
            volume: segment.volume,
            fadeInSec: segment.fadeInSec,
            fadeOutSec: segment.fadeOutSec,
        });
    }
    // 二/三路：分离音轨 + 普通音频条目。
    if (preview.dropped.detachedAudio) degradations.push({ code: "detached-audio-dropped", message: `${preview.dropped.detachedAudio} 条分离音轨所属镜头无启用段，未混入成片` });
    for (const clip of preview.audio as SequencePreviewAudio[]) {
        if (clip.muted) continue;
        if (!clip.hasMedia) {
            degradations.push({ code: "audio-no-media", message: `音频条目「${clip.title || clip.nodeId}」无可用媒体，未混入成片` });
            continue;
        }
        if (clip.startSec >= totalDurationSec) {
            degradations.push({ code: "audio-beyond-end", message: `音频条目「${clip.title || clip.nodeId}」起点在片尾之后，未混入成片（成片时长以视频轨为准）` });
            continue;
        }
        let durationSec = clip.durationSec;
        if (durationSec !== undefined && clip.startSec + durationSec > totalDurationSec) {
            degradations.push({ code: "audio-trimmed", message: `音频条目「${clip.title || clip.nodeId}」超出片尾的部分已裁掉（成片时长以视频轨为准）` });
            durationSec = round3(totalDurationSec - clip.startSec);
        }
        if (durationSec === undefined) degradations.push({ code: "audio-duration-unknown", message: `音频条目「${clip.title || clip.nodeId}」时长未知，按实际解码长度混入并在片尾裁剪` });
        audioItems.push({
            id: clip.id,
            kind: clip.detachedFromShotKey ? "detached" : "audio",
            title: clip.title || clip.nodeId,
            nodeId: clip.nodeId,
            startSec: clip.startSec,
            durationSec,
            sourceStartSec: clip.sourceStartSec,
            speed: clip.speed,
            volume: clip.volume,
            fadeInSec: 0,
            fadeOutSec: 0,
        });
    }
    if (!audioItems.length && preview.segments.length) degradations.push({ code: "no-audio", message: "成片无音轨（无可用音频：镜头静音/图片镜/无音频条目），导出为纯视频 MP4" });

    return {
        width: size.width,
        height: size.height,
        fps: options.fps,
        totalDurationSec,
        totalFrames: Math.max(0, Math.round(totalDurationSec * options.fps)),
        segments: preview.segments,
        transitions: preview.transitions,
        subtitles,
        textClips,
        audioItems,
        degradations,
        blockers,
    };
}
