import type { CanvasGenerationMode } from "@/types/canvas";
import { VIDEO_COUNT_MAX } from "./video-generation-params";

/**
 * 生成数量上限唯一口径（批2 P36/A14/A32/A46）：此前底行快选图/文 1–10、参数弹层
 * 可到 15、生成侧钳 15，三处不一致。统一后所有入口（底行快选/参数弹层/config
 * composer/生成侧钳制）都读这里：图/文 15（与生成侧既有钳制一致，不缩已有能力），
 * 视频 VIDEO_COUNT_MAX、音频 4（既有口径不变）。
 */
export const GENERATION_COUNT_MAX = 15;
export const AUDIO_COUNT_MAX = 4;

export function generationCountMax(mode: CanvasGenerationMode): number {
    return mode === "video" ? VIDEO_COUNT_MAX : mode === "audio" ? AUDIO_COUNT_MAX : GENERATION_COUNT_MAX;
}

export function clampGenerationCount(count: unknown, mode: CanvasGenerationMode = "image"): number {
    return Math.max(1, Math.min(generationCountMax(mode), Math.floor(Math.abs(Number(count)) || 1)));
}
