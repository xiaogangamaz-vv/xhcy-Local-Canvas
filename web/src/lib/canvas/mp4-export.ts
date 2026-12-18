/**
 * MP4 成片合成引擎（纯前端）：WebCodecs H.264 编码 + mp4-muxer 封装真 MP4。
 *
 * 路线论证（2026-12-18 泳道 D 探针）：
 * - mp4-muxer 5.2.2（MIT，mjs 69KB / gzip ≈14KB）：只做封装，编码走浏览器 WebCodecs
 *   硬件/软件 H.264，零服务端、零付费。作者已转向 mediabunny，但其为 MPL-2.0
 *   （文件级 copyleft）且 unpacked ≈12MB，本项目自定义许可证商用授权下不引入。
 * - ffmpeg.wasm：core 数十 MB 且常用构建含 GPL 组件，体积与许可证双否决。
 * - MediaRecorder 产 webm 不是 MP4（部分 Chrome 可录 mp4 但时间戳/音画同步不可控、
 *   无法逐帧确定性合成），不冒充。
 * - 音频编码：AAC 优先；部分浏览器（如开源 Chromium）无 AAC 编码器，降级 Opus-in-MP4
 *   并在能力探针与导出报告明示（Chrome/VLC/ffprobe 可播，QuickTime/部分剪辑软件可能不认）。
 *   两者皆无时导出纯视频并明示，不静默丢声。
 *
 * 合成方式：逐输出帧取帧——视频段播放驱动（play 到目标源时刻暂停后 drawImage，
 * 顺序解码；逐帧 seek 在长 GOP 素材上实测 0.72 秒/帧不可用，播放取帧为实时量级，
 * 故合成耗时下限约等于片长、编码慢时更长，UI 明示），转场窗口内前后两段真实
 * 运动画面交叉（优于预览的定格近似），图片段定格，字幕/文本按预设静态烧录；
 * 音频经 OfflineAudioContext 整段混音后 AudioEncoder 编码。
 * 失败带原文显形（Mp4ExportError.code + message），不产坏文件冒充成功；
 * 取消经 AbortSignal，编码器关闭、素材 objectURL 回收。
 */

import { ArrayBufferTarget, Muxer } from "mp4-muxer";

import { getMediaBlob } from "@/services/file-storage";
import type { CanvasNodeData } from "@/types/canvas";
import type { Mp4AudioItem, Mp4Degradation, Mp4ExportPlan } from "./mp4-export-plan";
import { previewSegmentAt, previewSubtitleAt, previewTextClipsAt, type SequencePreviewSegment } from "./sequence-preview-plan";
import { transitionLayersAt } from "./sequence-transition";
import { sequenceNodeMedia } from "./sequence-sync";
import { resolveTextFont, resolveTextPreset, SEQUENCE_TEXT_ANCHOR_POINT } from "./sequence-text-presets";

export type Mp4ExportErrorCode = "unsupported" | "blocked" | "media-load" | "seek-timeout" | "encode" | "audio-decode" | "cancelled";

export class Mp4ExportError extends Error {
    code: Mp4ExportErrorCode;
    constructor(code: Mp4ExportErrorCode, message: string) {
        super(message);
        this.code = code;
    }
}

export type Mp4ExportSupport = {
    /** H.264 VideoEncoder 可用（按 720p30 探针，实际导出按成片尺寸再验）。 */
    video: boolean;
    /** 实际将用的音频编码；null 为无音频编码器（导出纯视频并明示）。 */
    audioCodec: "aac" | "opus" | null;
    reason?: string;
};

export type Mp4ExportProgress = { phase: "loading" | "audio" | "video" | "finalize"; done: number; total: number };

export type Mp4ExportResult = {
    blob: Blob;
    report: {
        width: number;
        height: number;
        fps: number;
        durationSec: number;
        bytes: number;
        videoCodec: string;
        audioCodec: "aac" | "opus" | null;
        /** 计划降级 + 运行时降级（音频编码降级/解码失败条目等）合并清单。 */
        degradations: Mp4Degradation[];
        elapsedMs: number;
    };
};

const AUDIO_SAMPLE_RATE = 48000;
const SEEK_TIMEOUT_MS = 8000;
const LOAD_TIMEOUT_MS = 30000;

const errText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** H.264 codec 串候选：按像素量从高到低试，isConfigSupported 逐个验，不猜。 */
function avcCandidates(width: number, height: number, fps: number): string[] {
    const pixels = width * height;
    if (pixels > 1920 * 1080) return ["avc1.640033", "avc1.640032", "avc1.640028"];
    if (pixels > 1280 * 720 || fps > 30) return ["avc1.640028", "avc1.64001f"];
    return ["avc1.64001f", "avc1.42001f", "avc1.640028"];
}

function videoBitrate(width: number, height: number, fps: number): number {
    return Math.round(Math.min(16_000_000, Math.max(1_000_000, width * height * fps * 0.12)));
}

/** 浏览器能力探针：导出前 UI 明示（不支持就别给假按钮，音频降级提前说清）。 */
export async function probeMp4ExportSupport(): Promise<Mp4ExportSupport> {
    if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
        return { video: false, audioCodec: null, reason: "当前浏览器不支持 WebCodecs（VideoEncoder 不可用），无法在画布内合成 MP4，请换 Chrome/Edge，或用草稿导出到桌面软件渲染" };
    }
    let video = false;
    for (const codec of avcCandidates(1280, 720, 30)) {
        try {
            const result = await VideoEncoder.isConfigSupported({ codec, width: 1280, height: 720, bitrate: videoBitrate(1280, 720, 30), framerate: 30 });
            if (result.supported) {
                video = true;
                break;
            }
        } catch {
            // 单个候选抛错继续试下一个，最终结论以 video 布尔为准。
        }
    }
    if (!video) return { video: false, audioCodec: null, reason: "当前浏览器无可用 H.264 编码器（WebCodecs avc 不支持），无法合成 MP4，请换 Chrome/Edge，或用草稿导出到桌面软件渲染" };
    let audioCodec: Mp4ExportSupport["audioCodec"] = null;
    if (typeof AudioEncoder !== "undefined") {
        for (const [codec, label] of [
            ["mp4a.40.2", "aac"],
            ["opus", "opus"],
        ] as const) {
            try {
                const result = await AudioEncoder.isConfigSupported({ codec, sampleRate: AUDIO_SAMPLE_RATE, numberOfChannels: 2, bitrate: 160_000 });
                if (result.supported) {
                    audioCodec = label;
                    break;
                }
            } catch {
                // 同上，继续试下一个候选。
            }
        }
    }
    return { video, audioCodec };
}

type LoadedMedia = { blob: Blob; url: string };

/** 取素材 Blob：本地 storageKey 优先，远程 contentUrl fetch 兜底；失败带标题与原文抛错。 */
async function loadMediaBlob(title: string, storageKey: string | undefined, contentUrl: string | undefined, signal: AbortSignal): Promise<Blob> {
    if (storageKey) {
        try {
            const blob = await getMediaBlob(storageKey);
            if (blob) return blob;
        } catch (error) {
            if (!contentUrl) throw new Mp4ExportError("media-load", `素材「${title}」本地读取失败：${errText(error)}`);
        }
    }
    if (contentUrl) {
        try {
            const response = await fetch(contentUrl, { signal });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.blob();
        } catch (error) {
            if (signal.aborted) throw new Mp4ExportError("cancelled", "导出已取消");
            throw new Mp4ExportError("media-load", `素材「${title}」下载失败（远程素材需源站允许跨域 CORS）：${errText(error)}`);
        }
    }
    throw new Mp4ExportError("media-load", `素材「${title}」无可用媒体引用（storageKey 与 contentUrl 皆空）`);
}

function waitEvent(target: EventTarget, event: string, timeoutMs: number, makeError: () => Error): Promise<void> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            cleanup();
            reject(makeError());
        }, timeoutMs);
        const onEvent = () => {
            cleanup();
            resolve();
        };
        const onError = () => {
            cleanup();
            reject(makeError());
        };
        const cleanup = () => {
            clearTimeout(timer);
            target.removeEventListener(event, onEvent);
            target.removeEventListener("error", onError);
        };
        target.addEventListener(event, onEvent);
        target.addEventListener("error", onError);
    });
}

type SegmentSource = { kind: "video"; element: HTMLVideoElement; url: string } | { kind: "image"; bitmap: ImageBitmap } | { kind: "placeholder" };

/** 等比适配（contain）绘制，黑边由底色承担，与预览 object-contain 同口径。 */
function drawContain(ctx: CanvasRenderingContext2D, source: CanvasImageSource, sourceWidth: number, sourceHeight: number, width: number, height: number) {
    if (!sourceWidth || !sourceHeight) return;
    const scale = Math.min(width / sourceWidth, height / sourceHeight);
    const drawWidth = sourceWidth * scale;
    const drawHeight = sourceHeight * scale;
    ctx.drawImage(source, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
    const lines: string[] = [];
    for (const paragraph of text.split("\n")) {
        let line = "";
        for (const char of paragraph) {
            if (line && ctx.measureText(line + char).width > maxWidth) {
                lines.push(line);
                line = char;
            } else {
                line += char;
            }
        }
        lines.push(line);
    }
    return lines;
}

/** 烧录一条文本片段：预设锚点/字号/颜色/描边/底衬 + 变换，与 textClipStyle 同口径静态版。 */
function drawTextClip(ctx: CanvasRenderingContext2D, clip: Mp4ExportPlan["textClips"][number], width: number, height: number) {
    const { preset } = resolveTextPreset(clip.presetId, clip.kind);
    const { font } = resolveTextFont(clip.fontId);
    const anchor = SEQUENCE_TEXT_ANCHOR_POINT[preset.anchor];
    const transform = clip.transform || {};
    const scale = Math.min(4, Math.max(0.25, transform.scale ?? 1));
    const fontSize = height * preset.fontSizeRatio * scale;
    const lineHeight = fontSize * (preset.lineHeight ?? 1.35);
    ctx.save();
    ctx.font = `${preset.fontWeight} ${fontSize}px ${font.fontFamily}`;
    ctx.textBaseline = "top";
    const lines = wrapText(ctx, clip.text, width * 0.88);
    const textWidth = Math.max(...lines.map((line) => ctx.measureText(line).width), 0);
    const textHeight = lineHeight * lines.length;
    const pad = preset.backdrop ? fontSize * preset.backdrop.paddingRatio : 0;
    const boxWidth = textWidth + pad * 2;
    const boxHeight = textHeight + pad * 1.1;
    const anchorX = ((anchor.x + Math.min(50, Math.max(-50, transform.x ?? 0))) / 100) * width;
    const anchorY = ((anchor.y + Math.min(50, Math.max(-50, transform.y ?? 0))) / 100) * height;
    ctx.translate(anchorX, anchorY);
    ctx.rotate(((transform.rotate ?? 0) * Math.PI) / 180);
    const boxX = (anchor.tx / 100) * boxWidth;
    const boxY = (anchor.ty / 100) * boxHeight;
    if (preset.backdrop) {
        ctx.fillStyle = preset.backdrop.color;
        const radius = fontSize * preset.backdrop.radiusRatio;
        ctx.beginPath();
        ctx.roundRect(boxX, boxY, boxWidth, boxHeight, radius);
        ctx.fill();
    }
    ctx.textAlign = preset.align;
    const lineX = preset.align === "left" ? boxX + pad : preset.align === "right" ? boxX + boxWidth - pad : boxX + boxWidth / 2;
    lines.forEach((line, index) => {
        const y = boxY + pad * 0.55 + index * lineHeight;
        if (preset.stroke) {
            ctx.strokeStyle = preset.stroke.color;
            ctx.lineWidth = fontSize * preset.stroke.widthRatio * 2;
            ctx.lineJoin = "round";
            ctx.strokeText(line, lineX, y);
        }
        ctx.fillStyle = preset.color;
        ctx.fillText(line, lineX, y);
    });
    ctx.restore();
}

/** 烧录台词字幕：底部居中、白字深色底衬，带说话人前缀（与预览字幕条同信息）。 */
function drawSubtitle(ctx: CanvasRenderingContext2D, text: string, speaker: string | undefined, width: number, height: number) {
    const fontSize = Math.max(14, height * 0.045);
    ctx.save();
    ctx.font = `600 ${fontSize}px "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const full = speaker ? `${speaker}：${text}` : text;
    const lines = wrapText(ctx, full, width * 0.88);
    const lineHeight = fontSize * 1.35;
    const textWidth = Math.max(...lines.map((line) => ctx.measureText(line).width), 0);
    const padX = fontSize * 0.6;
    const padY = fontSize * 0.3;
    const boxWidth = textWidth + padX * 2;
    const boxHeight = lineHeight * lines.length + padY * 2;
    const boxX = (width - boxWidth) / 2;
    const boxY = height * 0.96 - boxHeight;
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxWidth, boxHeight, fontSize * 0.25);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    lines.forEach((line, index) => {
        ctx.fillText(line, width / 2, boxY + padY + (index + 1) * lineHeight - fontSize * 0.25);
    });
    ctx.restore();
}

/**
 * 执行 MP4 合成。plan.blockers 非空直接抛错（计划层已明示原因）；
 * onProgress 逐帧回调（调用方自行节流渲染）；signal 取消抛 cancelled 且不产文件。
 */
export async function exportMp4(plan: Mp4ExportPlan, nodes: readonly CanvasNodeData[], options: { signal: AbortSignal; onProgress?: (progress: Mp4ExportProgress) => void }): Promise<Mp4ExportResult> {
    const startedAt = performance.now();
    const { signal, onProgress } = options;
    if (plan.blockers.length) throw new Mp4ExportError("blocked", plan.blockers.join("；"));
    const support = await probeMp4ExportSupport();
    if (!support.video) throw new Mp4ExportError("unsupported", support.reason || "当前浏览器不支持 WebCodecs H.264 编码");
    const degradations: Mp4Degradation[] = [...plan.degradations];
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    const objectUrls: string[] = [];
    const checkCancelled = () => {
        if (signal.aborted) throw new Mp4ExportError("cancelled", "导出已取消");
    };

    try {
        // ---- 加载片段素材（同产物节点去重）----
        const sources = new Map<string, SegmentSource>();
        const mediaBlobs = new Map<string, Blob>();
        const loadable = plan.segments.filter((segment) => !segment.placeholder && !segment.visualHidden);
        onProgress?.({ phase: "loading", done: 0, total: loadable.length });
        for (const [index, segment] of loadable.entries()) {
            checkCancelled();
            const key = segment.productNodeId || segment.id;
            if (!sources.has(key)) {
                const title = segment.title || `第 ${segment.shotNo} 镜`;
                const blob = await loadMediaBlob(title, segment.storageKey, segment.contentUrl, signal);
                mediaBlobs.set(key, blob);
                if (segment.mediaKind === "image") {
                    sources.set(key, { kind: "image", bitmap: await createImageBitmap(blob) });
                } else {
                    const url = URL.createObjectURL(blob);
                    objectUrls.push(url);
                    const element = document.createElement("video");
                    element.muted = true;
                    element.playsInline = true;
                    element.preload = "auto";
                    element.src = url;
                    await waitEvent(element, "loadedmetadata", LOAD_TIMEOUT_MS, () => new Mp4ExportError("media-load", `素材「${title}」视频元数据加载超时或格式不支持（${blob.type || "未知类型"}）`));
                    sources.set(key, { kind: "video", element, url });
                    if (Number.isFinite(element.duration) && segment.sourceEndSec > element.duration + 0.1) {
                        degradations.push({ code: "segment-freeze-tail", message: `第 ${segment.shotNo} 镜时间线时长超过源素材实际时长（${element.duration.toFixed(1)} 秒），超出部分定格尾帧` });
                    }
                }
            }
            onProgress?.({ phase: "loading", done: index + 1, total: loadable.length });
        }

        // ---- 音频混音（OfflineAudioContext 整段渲染）----
        let mixedAudio: AudioBuffer | null = null;
        let audioCodec: Mp4ExportResult["report"]["audioCodec"] = null;
        if (plan.audioItems.length) {
            if (!support.audioCodec) {
                degradations.push({ code: "audio-encoder-missing", message: "当前浏览器无 AAC/Opus 音频编码器，成片为纯视频（声音未混入），换 Chrome/Edge 可带声音" });
            } else {
                audioCodec = support.audioCodec;
                if (audioCodec === "opus") degradations.push({ code: "audio-opus", message: "当前浏览器无 AAC 编码器，音轨为 Opus-in-MP4：Chrome/VLC 可播，QuickTime/部分剪辑软件可能不认音轨" });
                onProgress?.({ phase: "audio", done: 0, total: plan.audioItems.length });
                const decodeContext = new OfflineAudioContext(2, AUDIO_SAMPLE_RATE, AUDIO_SAMPLE_RATE);
                const decoded = new Map<string, AudioBuffer | null>();
                const offline = new OfflineAudioContext(2, Math.ceil(plan.totalDurationSec * AUDIO_SAMPLE_RATE), AUDIO_SAMPLE_RATE);
                for (const [index, item] of plan.audioItems.entries()) {
                    checkCancelled();
                    const buffer = await decodeAudioItem(item, nodesById, mediaBlobs, decoded, decodeContext, signal, degradations);
                    if (buffer) scheduleAudioItem(offline, buffer, item, plan.totalDurationSec);
                    onProgress?.({ phase: "audio", done: index + 1, total: plan.audioItems.length });
                }
                mixedAudio = await offline.startRendering();
                // 全部条目解码失败时不挂空音轨，降级已逐条记录。
                if (![...decoded.values()].some(Boolean)) {
                    mixedAudio = null;
                    audioCodec = null;
                }
            }
        }

        // ---- 编码器 + 封装器 ----
        const { width, height, fps } = plan;
        let videoCodec = "";
        for (const codec of avcCandidates(width, height, fps)) {
            const result = await VideoEncoder.isConfigSupported({ codec, width, height, bitrate: videoBitrate(width, height, fps), framerate: fps }).catch(() => null);
            if (result?.supported) {
                videoCodec = codec;
                break;
            }
        }
        if (!videoCodec) throw new Mp4ExportError("unsupported", `当前浏览器 H.264 编码器不支持 ${width}×${height}@${fps}fps，请降低分辨率档位重试`);

        const target = new ArrayBufferTarget();
        const muxer = new Muxer({
            target,
            video: { codec: "avc", width, height, frameRate: fps },
            ...(mixedAudio && audioCodec ? { audio: { codec: audioCodec, sampleRate: AUDIO_SAMPLE_RATE, numberOfChannels: 2 } } : {}),
            fastStart: "in-memory",
            firstTimestampBehavior: "offset",
        });
        let encodeError: Error | null = null;
        const videoEncoder = new VideoEncoder({
            output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
            error: (error) => {
                encodeError = error;
            },
        });
        videoEncoder.configure({ codec: videoCodec, width, height, bitrate: videoBitrate(width, height, fps), framerate: fps, latencyMode: "quality" });
        let audioEncoder: AudioEncoder | null = null;
        if (mixedAudio && audioCodec) {
            audioEncoder = new AudioEncoder({
                output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
                error: (error) => {
                    encodeError = error;
                },
            });
            audioEncoder.configure({ codec: audioCodec === "aac" ? "mp4a.40.2" : "opus", sampleRate: AUDIO_SAMPLE_RATE, numberOfChannels: 2, bitrate: 160_000 });
        }

        try {
            // 音频先行编码（整段已混好，分片喂入）。
            if (mixedAudio && audioEncoder) {
                const channels = [mixedAudio.getChannelData(0), mixedAudio.getChannelData(1)];
                const chunkFrames = 4096;
                for (let offset = 0; offset < mixedAudio.length; offset += chunkFrames) {
                    checkCancelled();
                    const frames = Math.min(chunkFrames, mixedAudio.length - offset);
                    const data = new Float32Array(frames * 2);
                    data.set(channels[0].subarray(offset, offset + frames), 0);
                    data.set(channels[1].subarray(offset, offset + frames), frames);
                    const audioData = new AudioData({
                        format: "f32-planar",
                        sampleRate: AUDIO_SAMPLE_RATE,
                        numberOfFrames: frames,
                        numberOfChannels: 2,
                        timestamp: Math.round((offset / AUDIO_SAMPLE_RATE) * 1_000_000),
                        data,
                    });
                    audioEncoder.encode(audioData);
                    audioData.close();
                    while (audioEncoder.encodeQueueSize > 16) await new Promise((resolve) => setTimeout(resolve, 0));
                    if (encodeError) throw new Mp4ExportError("encode", `音频编码失败：${errText(encodeError)}`);
                }
                await audioEncoder.flush();
            }

            // ---- 逐帧视频合成 ----
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Mp4ExportError("unsupported", "Canvas 2D 上下文不可用，无法合成画面");
            const planView = { segments: plan.segments, transitions: plan.transitions, totalDurationSec: plan.totalDurationSec } as Parameters<typeof previewSegmentAt>[0];
            const frameDurationUs = Math.round(1_000_000 / fps);
            for (let frame = 0; frame < plan.totalFrames; frame += 1) {
                checkCancelled();
                const t = frame / fps;
                await drawFrameAt(ctx, plan, planView, sources, t, width, height, signal);
                const videoFrame = new VideoFrame(canvas, { timestamp: frame * frameDurationUs, duration: frameDurationUs });
                videoEncoder.encode(videoFrame, { keyFrame: frame % (fps * 2) === 0 });
                videoFrame.close();
                while (videoEncoder.encodeQueueSize > 8) {
                    checkCancelled();
                    await new Promise((resolve) => setTimeout(resolve, 0));
                }
                if (encodeError) throw new Mp4ExportError("encode", `视频编码失败：${errText(encodeError)}`);
                onProgress?.({ phase: "video", done: frame + 1, total: plan.totalFrames });
            }
            onProgress?.({ phase: "finalize", done: 0, total: 1 });
            await videoEncoder.flush();
            if (encodeError) throw new Mp4ExportError("encode", `视频编码失败：${errText(encodeError)}`);
        } finally {
            if (videoEncoder.state !== "closed") videoEncoder.close();
            if (audioEncoder && audioEncoder.state !== "closed") audioEncoder.close();
        }

        muxer.finalize();
        const blob = new Blob([target.buffer], { type: "video/mp4" });
        if (!blob.size) throw new Mp4ExportError("encode", "封装产出为空文件，已拦截不下载坏文件");
        onProgress?.({ phase: "finalize", done: 1, total: 1 });
        return {
            blob,
            report: {
                width,
                height,
                fps,
                durationSec: plan.totalDurationSec,
                bytes: blob.size,
                videoCodec,
                audioCodec: mixedAudio ? audioCodec : null,
                degradations,
                elapsedMs: Math.round(performance.now() - startedAt),
            },
        };
    } finally {
        for (const url of objectUrls) URL.revokeObjectURL(url);
    }
}

/** 解码一路混音源（同源去重缓存）；解码失败记降级并返回 null，不整单失败也不静默。 */
async function decodeAudioItem(
    item: Mp4AudioItem,
    nodesById: Map<string, CanvasNodeData>,
    mediaBlobs: Map<string, Blob>,
    decoded: Map<string, AudioBuffer | null>,
    decodeContext: OfflineAudioContext,
    signal: AbortSignal,
    degradations: Mp4Degradation[],
): Promise<AudioBuffer | null> {
    const key = item.nodeId || item.id;
    if (decoded.has(key)) return decoded.get(key) ?? null;
    let buffer: AudioBuffer | null = null;
    try {
        let blob = mediaBlobs.get(key);
        if (!blob) {
            const node = item.nodeId ? nodesById.get(item.nodeId) : undefined;
            const media = sequenceNodeMedia(node);
            blob = await loadMediaBlob(item.title, item.storageKey || media.storageKey, item.contentUrl || media.contentUrl, signal);
            mediaBlobs.set(key, blob);
        }
        buffer = await decodeContext.decodeAudioData(await blob.arrayBuffer());
    } catch (error) {
        if (error instanceof Mp4ExportError && error.code === "cancelled") throw error;
        degradations.push({ code: "audio-decode-failed", message: `音频「${item.title}」解码失败未混入成片：${errText(error)}` });
        buffer = null;
    }
    decoded.set(key, buffer);
    return buffer;
}

/** 把一路音频调度进离线混音：入点/变速/音量/淡入淡出包络，片尾硬裁。 */
function scheduleAudioItem(offline: OfflineAudioContext, buffer: AudioBuffer, item: Mp4AudioItem, totalDurationSec: number) {
    const remaining = totalDurationSec - item.startSec;
    if (remaining <= 0) return;
    const sourceAvailable = Math.max(0, (buffer.duration - item.sourceStartSec) / item.speed);
    const duration = Math.min(item.durationSec ?? sourceAvailable, sourceAvailable, remaining);
    if (duration <= 0) return;
    const source = offline.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = item.speed;
    const gain = offline.createGain();
    const start = item.startSec;
    const end = start + duration;
    const volume = Math.min(2, Math.max(0, item.volume));
    if (item.fadeInSec > 0) {
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(volume, Math.min(end, start + item.fadeInSec));
    } else {
        gain.gain.setValueAtTime(volume, start);
    }
    if (item.fadeOutSec > 0) {
        const fadeStart = Math.max(start, end - item.fadeOutSec);
        gain.gain.setValueAtTime(volume, fadeStart);
        gain.gain.linearRampToValueAtTime(0, end);
    }
    source.connect(gain).connect(offline.destination);
    source.start(start, item.sourceStartSec, duration * item.speed);
}

/** 绘制成片坐标 t 的一帧：段画面（转场双段真实画面交叉）+ 字幕 + 文本。 */
async function drawFrameAt(ctx: CanvasRenderingContext2D, plan: Mp4ExportPlan, planView: Parameters<typeof previewSegmentAt>[0], sources: Map<string, SegmentSource>, t: number, width: number, height: number, signal: AbortSignal) {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    const transition = plan.transitions.find((item) => item.durationSec > 0 && t >= item.startSec && t < item.endSec);
    if (transition) {
        const from = plan.segments.find((segment) => segment.id === transition.fromSegmentId);
        const to = plan.segments.find((segment) => segment.id === transition.toSegmentId);
        // 双层参数与预览播放器共用 transitionLayersAt（时长/曲线/源时间/滤镜同一口径，
        // pixel-dissolve 不再降级为 dissolve，阶梯透明度+blur 与预览一致）。
        if (from && to) {
            const layers = transitionLayersAt(transition, from, to, t);
            for (const [segment, layer] of [
                [from, layers.from],
                [to, layers.to],
            ] as const) {
                if (layer.opacity <= 0) continue;
                ctx.save();
                ctx.globalAlpha = layer.opacity;
                ctx.filter = layer.filter ?? "none";
                await drawSegment(ctx, segment, sources, t, width, height, plan.fps, signal, layer.sourceTimeSec);
                ctx.restore();
            }
            if (layers.overlayOpacity > 0 && layers.overlayColor) {
                ctx.globalAlpha = layers.overlayOpacity;
                ctx.fillStyle = layers.overlayColor;
                ctx.fillRect(0, 0, width, height);
            }
        }
    } else {
        const segment = previewSegmentAt(planView, t);
        if (segment) await drawSegment(ctx, segment, sources, t, width, height, plan.fps, signal);
    }
    ctx.globalAlpha = 1;
    const subtitle = previewSubtitleAt({ subtitles: plan.subtitles } as Parameters<typeof previewSubtitleAt>[0], t);
    if (subtitle) drawSubtitle(ctx, subtitle.text, subtitle.speaker, width, height);
    for (const clip of previewTextClipsAt({ textClips: plan.textClips } as Parameters<typeof previewTextClipsAt>[0], t)) {
        drawTextClip(ctx, clip, width, height);
    }
    ctx.restore();
}

/** 绘制单个段在成片坐标 t 的画面：视频 seek 取帧、图片定格、占位/隐藏黑场+标注。sourceTimeSec 给定时以转场层源时间取帧（邻段定格入点/尾帧）。 */
async function drawSegment(ctx: CanvasRenderingContext2D, segment: SequencePreviewSegment, sources: Map<string, SegmentSource>, t: number, width: number, height: number, fps: number, signal: AbortSignal, sourceTimeOverrideSec?: number) {
    if (segment.placeholder || segment.visualHidden) {
        const label = segment.placeholder?.label || `第 ${segment.shotNo} 镜 · 视频轨已隐藏`;
        ctx.save();
        ctx.fillStyle = "#111111";
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = "#cccccc";
        ctx.font = `500 ${Math.max(14, height * 0.04)}px "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, width / 2, height / 2);
        ctx.restore();
        return;
    }
    const source = sources.get(segment.productNodeId || segment.id);
    if (!source || source.kind === "placeholder") return;
    if (source.kind === "image") {
        drawContain(ctx, source.bitmap, source.bitmap.width, source.bitmap.height, width, height);
        return;
    }
    const element = source.element;
    const offset = Math.min(Math.max(t - segment.startSec, 0), segment.durationSec);
    const sourceTime = sourceTimeOverrideSec ?? Math.min(segment.sourceStartSec + offset * segment.speed, Math.max(segment.sourceStartSec, segment.sourceEndSec - 0.001));
    const clamped = element.duration && Number.isFinite(element.duration) ? Math.min(sourceTime, Math.max(0, element.duration - 0.04)) : sourceTime;
    await ensureVideoFrame(element, clamped, segment.speed, fps, segment.shotNo, signal);
    drawContain(ctx, element, element.videoWidth, element.videoHeight, width, height);
}

/**
 * 播放驱动取帧：把视频元素推进到目标源时刻并暂停，供 drawImage。
 * - 已在容差内（半个输出帧）：直接用当前帧；
 * - 目标在后方或跳跃过大（换段/转场回退）：seek 一次（长 GOP seek 慢，只在跳变时付）；
 * - 目标在前方小步进：以倍速播放、rVFC 等呈现帧到达后暂停（顺序解码，实时量级）。
 * 超时/播放失败带镜号原文抛错，不拿旧帧冒充新帧。
 */
async function ensureVideoFrame(element: HTMLVideoElement, targetSec: number, speed: number, fps: number, shotNo: number, signal: AbortSignal): Promise<void> {
    const tolerance = 0.5 / fps;
    if (element.readyState >= 2 && Math.abs(element.currentTime - targetSec) <= tolerance) {
        element.pause();
        return;
    }
    if (element.currentTime > targetSec + tolerance || targetSec - element.currentTime > 2) {
        element.pause();
        element.currentTime = targetSec;
        await waitEvent(element, "seeked", SEEK_TIMEOUT_MS, () => new Mp4ExportError("seek-timeout", `第 ${shotNo} 镜视频 seek 到 ${targetSec.toFixed(2)} 秒超时（素材可能损坏或编码异常）`));
        return;
    }
    element.playbackRate = speed;
    try {
        await element.play();
    } catch (error) {
        throw new Mp4ExportError("media-load", `第 ${shotNo} 镜视频播放取帧失败：${errText(error)}`);
    }
    await new Promise<void>((resolve, reject) => {
        const deadline = setTimeout(() => {
            cleanup();
            reject(new Mp4ExportError("seek-timeout", `第 ${shotNo} 镜视频播放到 ${targetSec.toFixed(2)} 秒超时（素材可能损坏或编码异常）`));
        }, SEEK_TIMEOUT_MS);
        let settled = false;
        const check = () => {
            if (settled) return;
            if (signal.aborted) {
                settled = true;
                cleanup();
                reject(new Mp4ExportError("cancelled", "导出已取消"));
                return;
            }
            if (element.currentTime >= targetSec - tolerance || element.ended) {
                settled = true;
                cleanup();
                resolve();
                return;
            }
            // rVFC 为主、定时轮询兜底：片尾附近呈现帧停发时 rVFC 不再触发。
            if (typeof element.requestVideoFrameCallback === "function") element.requestVideoFrameCallback(check);
            setTimeout(check, 50);
        };
        const cleanup = () => clearTimeout(deadline);
        check();
    });
    element.pause();
}
