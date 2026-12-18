import { createImageThumbnail } from "@/lib/image-thumbnail";
import { requestImageQuestion, type AiTextMessage } from "@/services/api/image";
import { getMediaBlob } from "@/services/file-storage";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";
import { captureVideoFrame } from "./canvas-video-frame";
import { STORYBOARD_SHOT_SIZES } from "./storyboard-postprocess";
import {
    BREAKDOWN_AUDIO_NOT_ANALYZED,
    buildShotsFromCuts,
    detectCutTimes,
    parseShotAnalysis,
    planSampleTimes,
    representativeTime,
    type BreakdownShot,
    type FrameSignature,
} from "./video-breakdown";

/**
 * 参考视频拆解的解码/调用层：与 video-breakdown.ts 的纯算法层分工——
 * 这里负责打开视频逐点 seek 抽亮度签名、按镜头截代表帧、逐镜调 vision 模型。
 * vision 调用沿用画布既有通道 requestImageQuestion（文本/视觉模型由调用方经
 * buildGenerationConfig(..., "text") 解析好后传入），不新造渠道。
 */

/** 差分签名网格：固定 32×18（与视频原始比例无关，同一视频内一致即可比）。 */
const SIGNATURE_WIDTH = 32;
const SIGNATURE_HEIGHT = 18;

export type BreakdownProgress = { phase: "sampling"; done: number; total: number } | { phase: "analyzing"; done: number; total: number };

export type ResolvedVideoSource = { url: string; release: () => void };

/**
 * 解析视频节点的播放源：本地媒体（storageKey）从 media 库取 Blob 生成对象 URL
 * （与 video-poster 同口径，避免节点 content 里的对象 URL 已被回收）；取不到 Blob
 * 时回退节点 content；远程直链 content 原样用（无 CORS 时后续抽帧会失败并显形）。
 */
export async function resolveVideoNodeSource(node: CanvasNodeData): Promise<ResolvedVideoSource> {
    const storageKey = node.metadata?.storageKey;
    if (storageKey) {
        try {
            const blob = await getMediaBlob(storageKey);
            if (blob) {
                const url = URL.createObjectURL(blob);
                return { url, release: () => URL.revokeObjectURL(url) };
            }
        } catch {
            // 取 Blob 失败回退 content，与 requestVideoPoster 的降级口径一致。
        }
    }
    return { url: node.metadata?.content || "", release: () => undefined };
}

function waitForVideoEvent(video: HTMLVideoElement, eventName: "loadedmetadata" | "loadeddata" | "seeked") {
    return new Promise<void>((resolve, reject) => {
        const finish = () => {
            video.removeEventListener(eventName, finish);
            video.removeEventListener("error", fail);
            resolve();
        };
        const fail = () => {
            video.removeEventListener(eventName, finish);
            video.removeEventListener("error", fail);
            reject(new Error("Failed to read video frame"));
        };
        video.addEventListener(eventName, finish);
        video.addEventListener("error", fail);
    });
}

/**
 * 按采样计划逐点 seek 抽亮度签名：单个 video 元素顺序 seek（与 captureVideoFrame
 * 同样手法，只是复用元素避免逐帧重载元数据）。视频打不开/解码失败直接抛错，
 * 由调用方把整单失败显形在弹窗里（这与逐镜分析失败是两个阶段，不混淆）。
 */
async function sampleVideoSignatures(sourceUrl: string, isCancelled: () => boolean, onProgress?: (progress: BreakdownProgress) => void): Promise<{ duration: number; samples: FrameSignature[] }> {
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    try {
        const metadataLoaded = waitForVideoEvent(video, "loadedmetadata");
        video.src = sourceUrl;
        video.load();
        await metadataLoaded;
        const duration = video.duration;
        if (!Number.isFinite(duration) || duration <= 0) throw new Error("Invalid video duration");

        const times = planSampleTimes(duration);
        const canvas = document.createElement("canvas");
        canvas.width = SIGNATURE_WIDTH;
        canvas.height = SIGNATURE_HEIGHT;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("Canvas 2D context unavailable");

        const samples: FrameSignature[] = [];
        for (const [index, time] of times.entries()) {
            if (isCancelled()) throw new Error("Cancelled");
            if (time === 0) {
                if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) await waitForVideoEvent(video, "loadeddata");
            } else {
                const seeked = waitForVideoEvent(video, "seeked");
                video.currentTime = Math.min(time, Math.max(0, duration - 0.001));
                await seeked;
            }
            context.drawImage(video, 0, 0, SIGNATURE_WIDTH, SIGNATURE_HEIGHT);
            const pixels = context.getImageData(0, 0, SIGNATURE_WIDTH, SIGNATURE_HEIGHT).data;
            const gray = new Uint8Array(SIGNATURE_WIDTH * SIGNATURE_HEIGHT);
            for (let i = 0; i < gray.length; i++) {
                const offset = i * 4;
                gray[i] = Math.round(pixels[offset] * 0.299 + pixels[offset + 1] * 0.587 + pixels[offset + 2] * 0.114);
            }
            samples.push({ time, gray });
            onProgress?.({ phase: "sampling", done: index + 1, total: times.length });
        }
        return { duration, samples };
    } finally {
        video.removeAttribute("src");
        video.load();
    }
}

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(reader.error || new Error("Failed to read frame"));
        reader.readAsDataURL(blob);
    });
}

/** 代表帧：复用既有截帧 captureVideoFrame，再走既有缩略图通道压到 ≤768px WebP 后转 data URL（展示与 vision 共用同一份）。 */
async function captureRepresentativeFrame(sourceUrl: string, time: number): Promise<string> {
    const frame = await captureVideoFrame(sourceUrl, "current", time);
    const thumbnail = await createImageThumbnail(frame);
    return blobToDataUrl(thumbnail ?? frame);
}

const shotAnalysisPrompt = [
    "你是分镜拉片分析员。下面这张图是某个视频里一个镜头的代表帧（只有画面，没有音频）。",
    "请只输出一个 JSON 对象，不要输出任何其他文字，格式：",
    '{"shotSize":"景别","summary":"一句话内容","composition":"一句话构图","narrative":"叙事作用","cameraMovement":"运镜","action":"主体动作"}',
    `shotSize 必须从这组词里选一个：${STORYBOARD_SHOT_SIZES.join("、")}。`,
    "summary 不超过 30 个汉字，说清这一镜画面里有什么、在发生什么；composition 一句话说清构图（如主体位置、视角、画面层次）。",
    "narrative 一句话说清这一镜在叙事上的作用（如交代环境/推进冲突/情绪转折）；action 一句话说清主体正在做的动作。",
    "cameraMovement 只能依据单帧的运动模糊、构图倾向谨慎判断（如固定/推近/横移倾向），判断不了就写「单帧无法判断」，不要编造确定的运镜。不要输出任何音频相关字段——你没有听到音频。",
].join("\n");

/**
 * 拆解主流程：抽样切分 → 逐镜截代表帧 + vision 分析。
 * 逐镜失败逐镜显形：某镜的截帧或分析失败只在该镜的 analysisError 里带原文，
 * 其余镜照常完成；只有视频本身读不出来（采样阶段抛错）才是整单失败。
 */
export async function analyzeVideoBreakdown(
    sourceUrl: string,
    visionConfig: AiConfig,
    options: { isCancelled?: () => boolean; onProgress?: (progress: BreakdownProgress) => void } = {},
): Promise<BreakdownShot[]> {
    const isCancelled = options.isCancelled || (() => false);
    const { duration, samples } = await sampleVideoSignatures(sourceUrl, isCancelled, options.onProgress);
    const spans = buildShotsFromCuts(duration, detectCutTimes(samples));

    const shots: BreakdownShot[] = [];
    for (const [index, span] of spans.entries()) {
        if (isCancelled()) throw new Error("Cancelled");
        const shot: BreakdownShot = { ...span, audioNote: BREAKDOWN_AUDIO_NOT_ANALYZED };
        try {
            shot.frameDataUrl = await captureRepresentativeFrame(sourceUrl, representativeTime(span));
        } catch (error) {
            shot.analysisError = error instanceof Error ? error.message : String(error);
        }
        if (shot.frameDataUrl) {
            try {
                const messages: AiTextMessage[] = [
                    {
                        role: "user",
                        content: [
                            { type: "text", text: shotAnalysisPrompt },
                            { type: "image_url", image_url: { url: shot.frameDataUrl } },
                        ],
                    },
                ];
                const answer = await requestImageQuestion(visionConfig, messages, () => undefined);
                const analysis = parseShotAnalysis(answer);
                if (!analysis) throw new Error("Model returned no parseable analysis");
                shot.shotSize = analysis.shotSize;
                shot.summary = analysis.summary;
                shot.composition = analysis.composition;
                shot.narrative = analysis.narrative;
                shot.cameraMovement = analysis.cameraMovement;
                shot.action = analysis.action;
            } catch (error) {
                shot.analysisError = error instanceof Error ? error.message : String(error);
            }
        }
        shots.push(shot);
        options.onProgress?.({ phase: "analyzing", done: index + 1, total: spans.length });
    }
    return shots;
}
