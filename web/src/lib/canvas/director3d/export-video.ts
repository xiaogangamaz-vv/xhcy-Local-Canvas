import { getActiveCamera, type DirectorSceneState } from "./scene";

// 导演台动画导出视频（第五批泳道 B）：逐帧离屏渲染 + canvas.captureStream +
// MediaRecorder 录制 webm。帧的实际渲染由调用方注入 drawFrame（视口 handle
// drawAnimationFrame），本模块只管编码管线、节奏、进度、取消与失败分因。
// MediaRecorder 按墙钟时间戳编码，故逐帧按 1/fps 实时节奏推进——导出耗时约等于
// 动画时长，这是浏览器编码口径，如实披露，不冒充离线快速渲染。

export type DirectorExportResolution = "720p" | "1080p";
export const DIRECTOR_EXPORT_RESOLUTIONS: Record<DirectorExportResolution, { width: number; height: number }> = {
    "720p": { width: 1280, height: 720 },
    "1080p": { width: 1920, height: 1080 },
};
export const DIRECTOR_EXPORT_FPS = [24, 30] as const;
export type DirectorExportFps = (typeof DIRECTOR_EXPORT_FPS)[number];

export type DirectorExportErrorCode = "no-camera" | "zero-duration" | "unsupported-codec" | "no-frame" | "cancelled" | "recorder-error";

/** 导出失败分因：code 供面板映射 i18n 文案，message 带原文细节显形。 */
export class DirectorExportError extends Error {
    code: DirectorExportErrorCode;
    constructor(code: DirectorExportErrorCode, message: string) {
        super(message);
        this.name = "DirectorExportError";
        this.code = code;
    }
}

export type ExportAnimationVideoOptions = {
    scene: DirectorSceneState;
    resolution: DirectorExportResolution;
    fps: DirectorExportFps;
    /**
     * 渲染 timeSec 时刻一帧并返回承载该帧的 canvas（同一 canvas 复用即可）。
     * 返回 null 视为渲染失败（no-frame）。集成方接视口 handle.drawAnimationFrame。
     */
    drawFrame: (timeSec: number, width: number, height: number) => HTMLCanvasElement | null | Promise<HTMLCanvasElement | null>;
    /** 进度回调：已录帧/总帧（0–1）。 */
    onProgress?: (ratio: number, frame: number, totalFrames: number) => void;
    /** 取消信号：abort 后停止录制并以 cancelled 拒绝，不产出半截文件冒充完成。 */
    signal?: AbortSignal;
};

const MIME_CANDIDATES = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];

/** 当前浏览器可用的 webm 编码 mime；不支持 MediaRecorder/captureStream 返回 null。 */
export function pickExportMimeType(): string | null {
    if (typeof MediaRecorder === "undefined") return null;
    if (typeof HTMLCanvasElement === "undefined" || typeof HTMLCanvasElement.prototype.captureStream !== "function") return null;
    for (const mime of MIME_CANDIDATES) {
        if (MediaRecorder.isTypeSupported(mime)) return mime;
    }
    return null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 导出动画为 webm Blob。失败分因抛 DirectorExportError：
 * 无机位 no-camera、时长为零 zero-duration、编码不支持 unsupported-codec、
 * 帧渲染失败 no-frame、用户取消 cancelled、录制器错误 recorder-error。
 */
export async function exportAnimationVideo(options: ExportAnimationVideoOptions): Promise<Blob> {
    const { scene, resolution, fps, drawFrame, onProgress, signal } = options;
    if (!getActiveCamera(scene)) throw new DirectorExportError("no-camera", "导出失败：场景没有机位，先添加机位再导出动画视频");
    const durationSec = scene.animation.durationSec;
    if (!(durationSec > 0)) throw new DirectorExportError("zero-duration", "导出失败：动画时长为零，先设置时长并打关键帧");
    const mimeType = pickExportMimeType();
    if (!mimeType) throw new DirectorExportError("unsupported-codec", "导出失败：当前浏览器不支持 MediaRecorder webm 编码（captureStream/MediaRecorder 不可用），请换 Chrome/Edge 再试");
    if (signal?.aborted) throw new DirectorExportError("cancelled", "导出已取消");

    const { width, height } = DIRECTOR_EXPORT_RESOLUTIONS[resolution];
    const totalFrames = Math.max(1, Math.round(durationSec * fps));
    const firstCanvas = await drawFrame(0, width, height);
    if (!firstCanvas) throw new DirectorExportError("no-frame", "导出失败：首帧渲染失败（视口未就绪）");

    const stream = firstCanvas.captureStream(fps);
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: resolution === "1080p" ? 12_000_000 : 6_000_000 });
    const chunks: Blob[] = [];
    let recorderError: string | null = null;
    recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.onerror = (event) => {
        recorderError = (event as unknown as { error?: Error }).error?.message ?? "MediaRecorder error";
    };
    const stopped = new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
    });

    recorder.start(250);
    const startedAt = performance.now();
    try {
        for (let frame = 0; frame < totalFrames; frame++) {
            if (signal?.aborted) throw new DirectorExportError("cancelled", "导出已取消");
            if (recorderError) throw new DirectorExportError("recorder-error", `导出失败：录制器错误 ${recorderError}`);
            const timeSec = Math.min(durationSec, frame / fps);
            const canvas = frame === 0 ? firstCanvas : await drawFrame(timeSec, width, height);
            if (!canvas) throw new DirectorExportError("no-frame", `导出失败：第 ${frame + 1} 帧渲染失败`);
            onProgress?.((frame + 1) / totalFrames, frame + 1, totalFrames);
            // 按墙钟节奏推进：下一帧的应到时刻减已耗时，落后则不补睡（帧会被合并，如实）。
            const dueAt = startedAt + ((frame + 1) * 1000) / fps;
            const waitMs = dueAt - performance.now();
            if (waitMs > 0) await sleep(waitMs);
        }
        // 末帧停留一帧时长再停，保证尾帧进片。
        await sleep(1000 / fps);
    } finally {
        if (recorder.state !== "inactive") recorder.stop();
        for (const track of stream.getTracks()) track.stop();
    }
    await stopped;
    if (recorderError) throw new DirectorExportError("recorder-error", `导出失败：录制器错误 ${recorderError}`);
    const blob = new Blob(chunks, { type: "video/webm" });
    if (blob.size === 0) throw new DirectorExportError("recorder-error", "导出失败：录制结果为空（编码器未产出数据）");
    return blob;
}
