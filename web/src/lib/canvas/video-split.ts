import { DEFAULT_CROP } from "./crop-rect";
import { pickVideoRecorderMime, planVideoCrop } from "./video-crop";

/**
 * 音视频分离（ComfyReel 第二批泳道C）：拆音轨（产出音频）+ 去音轨（产出无声视频）。
 * 纯前端实时重编码，复用 video-crop 的编码管线口径（canvas + MediaRecorder、进度/可取消、
 * 跨源无 CORS 时加载即失败显形），不调模型。耗时约等于视频时长，UI 必须明示。
 *
 * 拆音轨走 WebAudio tap（MediaElementSource → MediaStreamDestination，监听支路增益 0 不出声），
 * 避免 muted/volume=0 时 captureStream 录到静音；录制中用 AnalyserNode 监测实际信号，
 * 全程零信号判「无音轨或全程静音」显形失败，不产出空音频文件假装成功。
 */

/**
 * 实时重编码的工具栏禁用上限（秒）：超过此时长的拆音轨/去音轨在工具栏禁用并给出原因，
 * 请先裁剪再分离。这是本批新引入的边界值（现有裁剪无此上限），待用户确认后可调。
 */
export const VIDEO_SPLIT_MAX_DURATION_SEC = 600;
/** 超过此时长在弹窗里明示「实时处理、耗时约等于时长」的提醒阈值（不拦截）。 */
export const VIDEO_SPLIT_LONG_HINT_SEC = 180;

export type VideoAudioPresence = "has" | "none" | "unknown";

export type VideoAudioProbeSignals = {
    /** captureStream().getAudioTracks().length，拿不到为 null。 */
    captureAudioTracks: number | null;
    /** HTMLVideoElement.audioTracks?.length（部分浏览器），拿不到为 null。 */
    audioTracksLength: number | null;
    /** Firefox mozHasAudio，拿不到为 null。 */
    mozHasAudio: boolean | null;
    /** Chrome webkitAudioDecodedByteCount（需播放过才 >0），拿不到为 null。 */
    decodedAudioBytes: number | null;
};

/** 由探针信号判定有无音轨：任一阳性即有；全部明确为零/假才判无；其余未知（尝试处理时再验）。 */
export function decideVideoAudioPresence(signals: VideoAudioProbeSignals): VideoAudioPresence {
    if ((signals.captureAudioTracks ?? 0) > 0 || (signals.audioTracksLength ?? 0) > 0 || signals.mozHasAudio === true || (signals.decodedAudioBytes ?? 0) > 0) return "has";
    const known = [signals.captureAudioTracks, signals.audioTracksLength, signals.mozHasAudio].filter((value) => value !== null);
    if (known.length && known.every((value) => value === 0 || value === false)) return "none";
    return "unknown";
}

export function pickAudioRecorderMime(isTypeSupported: (mime: string) => boolean): string {
    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];
    return candidates.find((mime) => isTypeSupported(mime)) || "";
}

export type VideoSplitPlan = {
    durationSec: number | null;
    /** 超过实时处理上限：工具栏/弹窗禁用并明示原因。 */
    tooLong: boolean;
    /** 长视频提醒（不拦截）：实时处理耗时约等于时长。 */
    longHint: boolean;
};

export function planVideoSplit(durationSec: number | null | undefined): VideoSplitPlan {
    const duration = typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : null;
    return {
        durationSec: duration,
        tooLong: duration !== null && duration > VIDEO_SPLIT_MAX_DURATION_SEC,
        longHint: duration !== null && duration > VIDEO_SPLIT_LONG_HINT_SEC,
    };
}

export type VideoProbeResult = {
    width: number;
    height: number;
    durationSec: number | null;
    audio: VideoAudioPresence;
};

/** 只读探针：加载元数据判尺寸/时长/音轨，不播放、不出声。跨源无 CORS 时加载失败原文抛。 */
export async function probeVideoSource(src: string, signal?: AbortSignal): Promise<VideoProbeResult> {
    const video = createProbeVideo(src);
    try {
        await waitForEvent(video, "loadedmetadata", signal, "已取消音视频分离");
        return { width: video.videoWidth, height: video.videoHeight, durationSec: finiteDuration(video), audio: decideVideoAudioPresence(readProbeSignals(video)) };
    } finally {
        video.removeAttribute("src");
        video.load();
    }
}

export type ExtractAudioResult = { blob: Blob; mimeType: string; durationMs: number };
export type StripAudioResult = { blob: Blob; mimeType: string; width: number; height: number; durationMs: number };

export type VideoSplitOptions = {
    src: string;
    /** 0–1 进度；时长未知（部分 webm）时回调 null 表示不确定进度。 */
    onProgress?: (ratio: number | null) => void;
    signal?: AbortSignal;
};

/** 拆音轨：实时播放并录制音频流。无音轨/全程静音/拿不到音频流均显形抛错，不产出空文件。 */
export async function extractAudioTrack({ src, onProgress, signal }: VideoSplitOptions): Promise<ExtractAudioResult> {
    assertRecorderSupport();
    const video = createProbeVideo(src);
    let audioContext: AudioContext | null = null;
    try {
        await waitForEvent(video, "loadedmetadata", signal, "已取消音视频分离");
        const presence = decideVideoAudioPresence(readProbeSignals(video));
        if (presence === "none") throw new Error("该视频没有音轨，无法拆出音频");
        const durationSec = finiteDuration(video);
        assertWithinSplitLimit(durationSec);

        let stream: MediaStream;
        let analyser: AnalyserNode | null = null;
        const AudioContextCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioContextCtor) {
            audioContext = new AudioContextCtor();
            const source = audioContext.createMediaElementSource(video);
            const destination = audioContext.createMediaStreamDestination();
            analyser = audioContext.createAnalyser();
            analyser.fftSize = 2048;
            const monitorGain = audioContext.createGain();
            monitorGain.gain.value = 0;
            source.connect(destination);
            source.connect(analyser);
            source.connect(monitorGain);
            monitorGain.connect(audioContext.destination);
            stream = destination.stream;
            await audioContext.resume().catch(() => undefined);
        } else {
            const capture = (video as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream?.();
            const tracks = capture?.getAudioTracks() || [];
            if (!tracks.length) throw new Error("当前浏览器拿不到该视频的音轨（不支持 WebAudio/captureStream 音频），无法拆音轨");
            stream = new MediaStream(tracks);
            video.muted = false;
            video.volume = 0;
        }
        if (!stream.getAudioTracks().length) throw new Error("该视频没有可录制的音轨，无法拆出音频");

        const mimeType = pickAudioRecorderMime((mime) => MediaRecorder.isTypeSupported(mime));
        const recorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 192_000 } : undefined);
        const { blob, peak } = await recordWhilePlaying(video, recorder, analyser, durationSec, onProgress, signal);
        if (analyser && peak <= 0) throw new Error("未检测到声音信号：该视频可能没有音轨，或音轨全程静音，未生成音频节点");
        const type = recorder.mimeType || mimeType || "audio/webm";
        return { blob: new Blob([blob], { type }), mimeType: type, durationMs: Math.round((durationSec ?? video.currentTime) * 1000) };
    } finally {
        video.pause();
        video.removeAttribute("src");
        video.load();
        if (audioContext) void audioContext.close().catch(() => undefined);
    }
}

/** 去音轨：全画幅实时重编码且不带任何音轨（复用 video-crop 的 plan/mime 口径）。 */
export async function stripAudioTrack({ src, onProgress, signal }: VideoSplitOptions): Promise<StripAudioResult> {
    assertRecorderSupport();
    const video = createProbeVideo(src);
    try {
        await waitForEvent(video, "loadedmetadata", signal, "已取消音视频分离");
        if (!video.videoWidth || !video.videoHeight) throw new Error("视频元数据读取失败（宽高为 0）");
        const presence = decideVideoAudioPresence(readProbeSignals(video));
        if (presence === "none") throw new Error("该视频本身就没有音轨，无需去音轨");
        const durationSec = finiteDuration(video);
        assertWithinSplitLimit(durationSec);
        const plan = planVideoCrop(DEFAULT_CROP, video.videoWidth, video.videoHeight, 0, durationSec ?? 0, durationSec ?? 0);
        const canvas = document.createElement("canvas");
        canvas.width = plan.outputWidth;
        canvas.height = plan.outputHeight;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("canvas 2d 上下文创建失败");
        const drawFrame = () => context.drawImage(video, 0, 0, plan.outputWidth, plan.outputHeight);
        video.currentTime = 0;
        await waitForEvent(video, "seeked", signal, "已取消音视频分离");
        drawFrame();
        canvas.toDataURL("image/png");

        const stream = canvas.captureStream(30);
        const mimeType = pickVideoRecorderMime((mime) => MediaRecorder.isTypeSupported(mime));
        const recorder = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 8_000_000 } : undefined);
        let raf = 0;
        const tick = () => {
            drawFrame();
            if (!video.ended) raf = requestAnimationFrame(tick);
        };
        try {
            const { blob } = await recordWhilePlaying(video, recorder, null, durationSec, onProgress, signal, tick);
            const type = recorder.mimeType || mimeType || "video/webm";
            return { blob: new Blob([blob], { type }), mimeType: type, width: plan.outputWidth, height: plan.outputHeight, durationMs: Math.round((durationSec ?? video.currentTime) * 1000) };
        } finally {
            cancelAnimationFrame(raf);
        }
    } finally {
        video.pause();
        video.removeAttribute("src");
        video.load();
    }
}

function assertRecorderSupport() {
    if (typeof MediaRecorder === "undefined") throw new Error("当前浏览器不支持 MediaRecorder，无法在前端分离音视频");
}

function assertWithinSplitLimit(durationSec: number | null) {
    if (durationSec !== null && durationSec > VIDEO_SPLIT_MAX_DURATION_SEC) {
        throw new Error(`视频时长 ${Math.round(durationSec)} 秒超过实时分离上限 ${VIDEO_SPLIT_MAX_DURATION_SEC} 秒，请先裁剪后再分离`);
    }
}

function createProbeVideo(src: string) {
    const video = document.createElement("video");
    video.src = src;
    video.crossOrigin = "anonymous";
    video.playsInline = true;
    video.preload = "metadata";
    return video;
}

function finiteDuration(video: HTMLVideoElement): number | null {
    return Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
}

function readProbeSignals(video: HTMLVideoElement): VideoAudioProbeSignals {
    let captureAudioTracks: number | null = null;
    try {
        const capture = (video as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream;
        if (capture) captureAudioTracks = capture.call(video).getAudioTracks().length;
    } catch {
        captureAudioTracks = null;
    }
    const withExtras = video as HTMLVideoElement & { audioTracks?: { length: number }; mozHasAudio?: boolean; webkitAudioDecodedByteCount?: number };
    return {
        captureAudioTracks,
        audioTracksLength: withExtras.audioTracks ? withExtras.audioTracks.length : null,
        mozHasAudio: typeof withExtras.mozHasAudio === "boolean" ? withExtras.mozHasAudio : null,
        decodedAudioBytes: typeof withExtras.webkitAudioDecodedByteCount === "number" ? withExtras.webkitAudioDecodedByteCount : null,
    };
}

/** 播放到结尾的同时录制；进度/取消/信号峰值监测都在这里收口，取消不产出半成品。 */
async function recordWhilePlaying(
    video: HTMLVideoElement,
    recorder: MediaRecorder,
    analyser: AnalyserNode | null,
    durationSec: number | null,
    onProgress: VideoSplitOptions["onProgress"],
    signal: AbortSignal | undefined,
    onFrame?: () => void,
): Promise<{ blob: Blob; peak: number }> {
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => event.data.size && chunks.push(event.data);
    const stopped = new Promise<void>((resolve, reject) => {
        recorder.onstop = () => resolve();
        recorder.onerror = () => reject(new Error("MediaRecorder 录制失败"));
    });
    let peak = 0;
    const samples = analyser ? new Uint8Array(analyser.fftSize) : null;
    const timer = window.setInterval(() => {
        if (analyser && samples) {
            analyser.getByteTimeDomainData(samples);
            for (const value of samples) peak = Math.max(peak, Math.abs(value - 128));
        }
        onProgress?.(durationSec ? Math.min(1, Math.max(0, video.currentTime / durationSec)) : null);
    }, 200);
    const abort = () => {
        video.pause();
        if (recorder.state !== "inactive") recorder.stop();
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
        onProgress?.(durationSec ? 0 : null);
        recorder.start(250);
        await video.play();
        onFrame?.();
        await waitForPlaybackEnd(video, signal);
    } finally {
        window.clearInterval(timer);
        video.pause();
        if (recorder.state !== "inactive") recorder.stop();
        signal?.removeEventListener("abort", abort);
    }
    await stopped;
    if (signal?.aborted) throw new DOMException("已取消音视频分离", "AbortError");
    const blob = new Blob(chunks);
    if (!blob.size) throw new Error("分离结果为空（0 字节），源视频可能无法解码");
    onProgress?.(1);
    return { blob, peak };
}

function waitForEvent(target: HTMLVideoElement, event: string, signal: AbortSignal | undefined, cancelMessage: string) {
    return new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            target.removeEventListener(event, onEvent);
            target.removeEventListener("error", onError);
            signal?.removeEventListener("abort", onAbort);
        };
        const onEvent = () => (cleanup(), resolve());
        const onError = () => (cleanup(), reject(new Error(`视频加载失败（${target.error?.message || "未知错误"}），跨源视频需源站允许 CORS 才能在前端分离`)));
        const onAbort = () => (cleanup(), reject(new DOMException(cancelMessage, "AbortError")));
        target.addEventListener(event, onEvent);
        target.addEventListener("error", onError);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function waitForPlaybackEnd(video: HTMLVideoElement, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            video.removeEventListener("ended", onEnded);
            signal?.removeEventListener("abort", onAbort);
        };
        const onEnded = () => (cleanup(), resolve());
        const onAbort = () => (cleanup(), reject(new DOMException("已取消音视频分离", "AbortError")));
        video.addEventListener("ended", onEnded);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (video.ended) onEnded();
    });
}
