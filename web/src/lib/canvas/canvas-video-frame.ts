export type VideoFramePosition = "first" | "last" | "current";

/** 单步等待（元数据/首帧/seek）超时：源站挂起时截帧必须显形失败，不能无限等。 */
export const VIDEO_FRAME_CAPTURE_TIMEOUT_MS = 15_000;

// 截帧目标时间：首帧 0、尾帧取结尾前 1ms（正好 duration 处可能无帧）、当前帧钳制在
// [0, 结尾前 1ms]；duration 未知（NaN/0）时只保证非负，交给浏览器 seek。
export function frameCaptureTime(position: VideoFramePosition, currentTime: number, duration: number) {
    if (position === "first") return 0;
    const safeCurrent = Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0;
    if (!Number.isFinite(duration) || duration <= 0) return safeCurrent;
    const endTime = Math.max(0, duration - 0.001);
    return position === "last" ? endTime : Math.min(safeCurrent, endTime);
}

export async function captureVideoFrame(source: string, position: VideoFramePosition, currentTime: number) {
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    try {
        const metadataLoaded = waitForVideo(video, "loadedmetadata");
        video.src = source;
        video.load();

        await metadataLoaded;
        const time = frameCaptureTime(position, currentTime, video.duration);
        if (time) {
            const seeked = waitForVideo(video, "seeked");
            video.currentTime = time;
            await seeked;
        } else if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
            await waitForVideo(video, "loadeddata");
        }
        if (!video.videoWidth || !video.videoHeight) throw new Error(`Video has no frame data (${video.videoWidth}x${video.videoHeight})`);

        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        // 跨源无 CORS 时 drawImage 后 canvas 被污染，toBlob 抛 SecurityError；原文上抛，调用方显形。
        canvas.getContext("2d")!.drawImage(video, 0, 0);
        return await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => (result ? resolve(result) : reject(new Error("Failed to capture video frame"))), "image/png"));
    } finally {
        video.removeAttribute("src");
        video.load();
    }
}

function waitForVideo(video: HTMLVideoElement, eventName: "loadedmetadata" | "loadeddata" | "seeked") {
    return new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
            cleanup();
            reject(new Error(`Timed out after ${VIDEO_FRAME_CAPTURE_TIMEOUT_MS}ms waiting for video ${eventName}`));
        }, VIDEO_FRAME_CAPTURE_TIMEOUT_MS);
        const cleanup = () => {
            window.clearTimeout(timer);
            video.removeEventListener(eventName, finish);
            video.removeEventListener("error", fail);
        };
        const finish = () => {
            cleanup();
            resolve();
        };
        const fail = () => {
            cleanup();
            const mediaError = video.error;
            reject(new Error(mediaError?.message ? `Failed to read video frame: ${mediaError.message}` : `Failed to read video frame (media error code ${mediaError?.code ?? "unknown"})`));
        };
        video.addEventListener(eventName, finish);
        video.addEventListener("error", fail);
    });
}
