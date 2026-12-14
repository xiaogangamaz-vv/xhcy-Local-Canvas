import { GENERATION_MAX_CONCURRENCY } from "./generation-scheduler";

/**
 * 视频生成参数对齐（数量 1–4 / 画质档）的渠道核实结论与组装纯函数（ComfyReel 第二批泳道C）。
 *
 * 核实依据（2026-12-14 读 services/api/video.ts 三条创建路径）：
 * - 平台/OpenAI 路径 createOpenAIVideoTask：body 只有 model/prompt/resolution/duration/size/ratio/content/seed，
 *   无 count/n、无独立 quality 字段；
 * - Gemini 路径 createGeminiVideoTask：parameters 只有 aspectRatio/durationSeconds/resolution/generateAudio/addWatermark；
 * - 插件脚本路径 createPluginVideoTask：params 只有 seconds/size/resolution/ratio/generateAudio/watermark/mode。
 * 结论：单请求多条（count）与独立画质档（quality）当前渠道均不支持，不许假装下发；
 * 分辨率档（vquality：480/720/1080，MiniMax 480P/768P/1080P/2K）就是现有画质档且已真下发为 resolution。
 * 数量改走并行多任务（与图片数量同口径：每任务独立请求、独立计费），受全局并发上限
 * GENERATION_MAX_CONCURRENCY 约束，超出排队。
 */

export const VIDEO_COUNT_MIN = 1;
export const VIDEO_COUNT_MAX = 4;

export const VIDEO_CHANNEL_SUPPORT = {
    /** 单请求生成多条（count/n 字段）：三条路径均无此字段。 */
    countSingleRequest: false,
    /** 独立于分辨率的画质档（quality 字段）：三条路径均无此字段。 */
    qualityTier: false,
    /** 分辨率档（resolution）：三条路径均真下发，即现有画质档。 */
    resolution: true,
} as const;

/** 独立画质档选项（当前渠道不支持，UI 以禁用态明示，不下发）。 */
export const VIDEO_QUALITY_TIER_OPTIONS = ["standard", "fine"] as const;
export type VideoQualityTier = (typeof VIDEO_QUALITY_TIER_OPTIONS)[number];

export function clampVideoCount(value: unknown): number {
    const count = Math.floor(Number(value));
    if (!Number.isFinite(count)) return VIDEO_COUNT_MIN;
    return Math.min(VIDEO_COUNT_MAX, Math.max(VIDEO_COUNT_MIN, count));
}

export type ParallelVideoGenerationPlan = {
    /** 钳制后的生成数量 1–4。 */
    count: number;
    /** 需要派发的独立任务数（= count，每任务一条视频、独立计费）。 */
    taskCount: number;
    /** 同时占用调度槽的上限（全局并发上限内）。 */
    maxConcurrent: number;
    /** 超出并发上限、需要排队的任务数。 */
    queuedCount: number;
    /**
     * 每任务的 seed：用户设了整数 seed 时逐任务 +1 错开，避免多条同 seed 出近乎相同结果；
     * 未设 seed 时全为 undefined（各自随机）。
     */
    seeds: Array<string | undefined>;
};

export function planParallelVideoGeneration(countValue: unknown, seed?: string): ParallelVideoGenerationPlan {
    const count = clampVideoCount(countValue);
    const baseSeed = seed?.trim() && /^-?\d+$/.test(seed.trim()) ? Number(seed.trim()) : null;
    return {
        count,
        taskCount: count,
        maxConcurrent: Math.min(count, GENERATION_MAX_CONCURRENCY),
        queuedCount: Math.max(0, count - GENERATION_MAX_CONCURRENCY),
        seeds: Array.from({ length: count }, (_, index) => (baseSeed === null ? undefined : String(baseSeed + index))),
    };
}
