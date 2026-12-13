// 视频播放器内裁剪（ComfyReel 中项 #15）：纯前端 canvas + MediaRecorder 重编码，不调模型。
// 空间裁剪（归一化矩形）+ 时间裁剪（起止秒）。跨源无 CORS 时 canvas 被污染，drawImage/captureStream
// 会抛错——错误原文向上抛，由调用方显形，不静默产出黑屏文件。
import { cropPixelRect, type CropRect } from "./crop-rect";

export type VideoCropPlan = {
    source: { x: number; y: number; width: number; height: number };
    outputWidth: number;
    outputHeight: number;
    startSec: number;
    endSec: number;
};

/** 输出尺寸取偶数（多数编码器要求），且不放大源。 */
export function planVideoCrop(crop: CropRect, sourceWidth: number, sourceHeight: number, startSec: number, endSec: number, durationSec: number): VideoCropPlan {
    if (!(sourceWidth > 0) || !(sourceHeight > 0)) throw new Error(`视频尺寸未知（${sourceWidth}x${sourceHeight}），无法裁剪`);
    const source = cropPixelRect(crop, sourceWidth, sourceHeight);
    const even = (value: number) => Math.max(2, value - (value % 2));
    const duration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : endSec;
    const roundMs = (value: number) => Math.round(value * 1000) / 1000;
    const start = roundMs(Math.min(Math.max(0, startSec || 0), Math.max(0, duration - 0.1)));
    const end = roundMs(Math.min(Math.max(start + 0.1, endSec || duration), duration));
    return { source, outputWidth: even(source.width), outputHeight: even(source.height), startSec: start, endSec: end };
}

export function pickVideoRecorderMime(isTypeSupported: (mime: string) => boolean): string {
    const candidates = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];
    return candidates.find((mime) => isTypeSupported(mime)) || "";
}

export type RecordCroppedVideoOptions = {
    src: string;
    plan: VideoCropPlan;
    onProgress?: (ratio: number) => void;
    signal?: AbortSignal;
};

/**
 * 实时重编码：隐藏 video 播放裁剪区间，逐帧画到 canvas 并 captureStream 录制。
 * 耗时约等于裁剪后时长（实时），这是纯前端无 ffmpeg 的固有代价，UI 必须明示。
 * 音轨尽力从源 video 的 captureStream 借取；拿不到则产出无声视频（不报错，但在结果里标注）。
 */
export async function recordCroppedVideo({ src, plan, onProgress, signal }: RecordCroppedVideoOptions): Promise<{ blob: Blob; mimeType: string; hasAudio: boolean }> {
    if (typeof MediaRecorder === "undefined") throw new Error("当前浏览器不支持 MediaRecorder，无法在前端裁剪视频");
    const video = document.createElement("video");
    video.src = src;
    video.crossOrigin = "anonymous";
    video.playsInline = true;
    video.muted = true;
    await waitForEvent(video, "loadedmetadata", signal);
    if (!video.videoWidth || !video.videoHeight) throw new Error("视频元数据读取失败（宽高为 0）");
    const canvas = document.createElement("canvas");
    canvas.width = plan.outputWidth;
    canvas.height = plan.outputHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas 2d 上下文创建失败");
    const drawFrame = () => context.drawImage(video, plan.source.x, plan.source.y, plan.source.width, plan.source.height, 0, 0, plan.outputWidth, plan.outputHeight);
    // 先试画一帧：跨源污染在这里就抛 SecurityError，提前显形而不是录完才发现。
    video.currentTime = plan.startSec;
    await waitForEvent(video, "seeked", signal);
    drawFrame();
    canvas.toDataURL("image/png");

    const stream = canvas.captureStream(30);
    let hasAudio = false;
    try {
        const sourceStream = (video as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream?.();
        sourceStream?.getAudioTracks().forEach((track) => {
            stream.addTrack(track);
            hasAudio = true;
        });
    } catch {
        hasAudio = false;
    }
    const mimeType = pickVideoRecorderMime((mime) => MediaRecorder.isTypeSupported(mime));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 8_000_000 } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => event.data.size && chunks.push(event.data);
    const stopped = new Promise<void>((resolve, reject) => {
        recorder.onstop = () => resolve();
        recorder.onerror = () => reject(new Error("MediaRecorder 录制失败"));
    });
    let raf = 0;
    const tick = () => {
        drawFrame();
        const span = Math.max(0.1, plan.endSec - plan.startSec);
        onProgress?.(Math.min(1, Math.max(0, (video.currentTime - plan.startSec) / span)));
        if (video.currentTime < plan.endSec && !video.ended) raf = requestAnimationFrame(tick);
    };
    const abort = () => {
        cancelAnimationFrame(raf);
        video.pause();
        if (recorder.state !== "inactive") recorder.stop();
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
        recorder.start(250);
        await video.play();
        tick();
        await waitForPlaybackEnd(video, plan.endSec, signal);
    } finally {
        cancelAnimationFrame(raf);
        video.pause();
        if (recorder.state !== "inactive") recorder.stop();
        signal?.removeEventListener("abort", abort);
    }
    await stopped;
    if (signal?.aborted) throw new DOMException("已取消视频裁剪", "AbortError");
    const type = recorder.mimeType || mimeType || "video/webm";
    const blob = new Blob(chunks, { type });
    if (!blob.size) throw new Error("裁剪结果为空（0 字节），源视频可能无法解码");
    onProgress?.(1);
    return { blob, mimeType: type, hasAudio };
}

function waitForEvent(target: HTMLVideoElement, event: string, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            target.removeEventListener(event, onEvent);
            target.removeEventListener("error", onError);
            signal?.removeEventListener("abort", onAbort);
        };
        const onEvent = () => (cleanup(), resolve());
        const onError = () => (cleanup(), reject(new Error(`视频加载失败（${target.error?.message || "未知错误"}）`)));
        const onAbort = () => (cleanup(), reject(new DOMException("已取消视频裁剪", "AbortError")));
        target.addEventListener(event, onEvent);
        target.addEventListener("error", onError);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function waitForPlaybackEnd(video: HTMLVideoElement, endSec: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const timer = window.setInterval(() => {
            if (video.ended || video.currentTime >= endSec) {
                window.clearInterval(timer);
                signal?.removeEventListener("abort", onAbort);
                resolve();
            }
        }, 100);
        const onAbort = () => {
            window.clearInterval(timer);
            reject(new DOMException("已取消视频裁剪", "AbortError"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}
