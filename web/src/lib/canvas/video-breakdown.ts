import type { StoryboardShotDraft } from "./storyboard-postprocess";

/**
 * 参考视频拆解（拉片）的纯算法层：采样计划、帧间差分、镜头切分、短镜头合并、
 * 模型分析结果解析、拆解镜头 → 分镜镜像草稿的转换。全部纯函数，可单测；
 * 真正的视频解码/截帧/vision 调用在 video-breakdown-source.ts。
 *
 * 边界值披露（仓库口径：改行为的边界值必须具名并说明出处）：
 * 以下三个常量没有现成的生产样本口径，是按「保守、可解释」原则取的经验值，
 * 已在交付报告中向用户披露为待真机调的边界值——真机拉片后若发现漏检/误检，
 * 优先调这三个常量，而不是改算法结构。
 */

/** 采样间隔（秒）：每隔 1 秒抽一帧做差分。更密则解码开销线性上升，更疏则漏掉短镜头。 */
export const VIDEO_BREAKDOWN_SAMPLE_INTERVAL_SECONDS = 1;
/**
 * 切分阈值：相邻采样帧的平均绝对亮度差（归一化到 0..1）达到此值判为硬切。
 * 0.3 是帧差法在归一化 SAD 上的常用保守档：低于它容易把快速运动/闪光误判为切分，
 * 高于它容易漏掉同场景内的机位切换。渐变转场（叠化）会被摊薄到多帧上、单步差分
 * 达不到阈值，本算法只检硬切——这是已知边界，拆解稿的镜头数会因此偏少。
 */
export const VIDEO_BREAKDOWN_CUT_DIFF_THRESHOLD = 0.3;
/**
 * 最短镜头时长（秒）：短于此的片段并入相邻镜头。采样间隔 1 秒决定了切分粒度
 * 本来就只有 1 秒级，2 秒下限主要用来吸收闪帧、单帧插入这类噪声切分；
 * 真实的 1–2 秒快切镜头会被并入前一镜，这是取舍，已在报告披露。
 */
export const VIDEO_BREAKDOWN_MIN_SHOT_SECONDS = 2;

/** 一帧的亮度签名：固定网格（32×18）逐像素亮度 0..255，由 source 层从视频帧降采样得到。 */
export type FrameSignature = {
    time: number;
    gray: Uint8Array;
};

/** 两帧签名的平均绝对差，归一化到 0..1；签名长度不一致（不应发生）按最大差异 1 处理。 */
export function frameSignatureDifference(a: FrameSignature, b: FrameSignature): number {
    if (a.gray.length !== b.gray.length || a.gray.length === 0) return 1;
    let sum = 0;
    for (let i = 0; i < a.gray.length; i++) sum += Math.abs(a.gray[i] - b.gray[i]);
    return sum / a.gray.length / 255;
}

/** 采样计划：从 0 开始每 interval 秒一个采样点，严格小于 duration（末尾由镜头 end=duration 收口）。 */
export function planSampleTimes(duration: number, interval: number = VIDEO_BREAKDOWN_SAMPLE_INTERVAL_SECONDS): number[] {
    if (!Number.isFinite(duration) || duration <= 0 || !(interval > 0)) return [];
    const times: number[] = [];
    for (let time = 0; time < duration; time += interval) times.push(Number(time.toFixed(3)));
    return times;
}

/** 切分点：与前一采样帧差分达到阈值的采样时刻（该时刻是新镜头的起点）。 */
export function detectCutTimes(samples: readonly FrameSignature[], threshold: number = VIDEO_BREAKDOWN_CUT_DIFF_THRESHOLD): number[] {
    const cuts: number[] = [];
    for (let i = 1; i < samples.length; i++) {
        if (frameSignatureDifference(samples[i - 1], samples[i]) >= threshold) cuts.push(samples[i].time);
    }
    return cuts;
}

export type BreakdownShotSpan = { start: number; end: number; duration: number };

/**
 * 由切分点生成镜头区间，并把短于 minShotSeconds 的片段并入相邻镜头
 * （优先并入前一镜；首镜无前镜时并入后一镜；全片只有一个片段时原样保留）。
 */
export function buildShotsFromCuts(duration: number, cutTimes: readonly number[], minShotSeconds: number = VIDEO_BREAKDOWN_MIN_SHOT_SECONDS): BreakdownShotSpan[] {
    if (!Number.isFinite(duration) || duration <= 0) return [];
    const cuts = [...new Set(cutTimes.filter((time) => time > 0 && time < duration))].sort((a, b) => a - b);
    const bounds = [0, ...cuts, duration];
    const segments = bounds.slice(0, -1).map((start, index) => ({ start, end: bounds[index + 1] }));

    const merged: { start: number; end: number }[] = [];
    for (const segment of segments) {
        const last = merged[merged.length - 1];
        if (last && segment.end - segment.start < minShotSeconds) {
            last.end = segment.end;
        } else {
            merged.push({ ...segment });
        }
    }
    if (merged.length > 1 && merged[0].end - merged[0].start < minShotSeconds) {
        merged[1].start = merged[0].start;
        merged.shift();
    }
    return merged.map((segment) => ({ ...segment, duration: segment.end - segment.start }));
}

/** 代表帧时刻：取镜头中点（避开切点附近的过渡帧），并夹在镜头内。 */
export function representativeTime(shot: BreakdownShotSpan): number {
    return Math.min(shot.end, Math.max(shot.start, shot.start + shot.duration / 2));
}

/** 时码展示：m:ss.d（如 1:05.3）。按十分之一秒取整后拆分，避免 59.97 显示成 60.0。 */
export function formatTimecode(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00.0";
    const tenths = Math.round(seconds * 10);
    const minutes = Math.floor(tenths / 600);
    const rest = tenths - minutes * 600;
    return `${minutes}:${String(Math.floor(rest / 10)).padStart(2, "0")}.${rest % 10}`;
}

/**
 * 单镜多维分析（LibTV 对照泳道 B）：景别/内容/构图之外补叙事/运镜/动作三维。
 * 音频维度不在此类型里：拉片只喂代表帧图片、无音频输入，音频参考由调用方写
 * BREAKDOWN_AUDIO_NOT_ANALYZED 明示，解析端即使模型编造 audio 字段也丢弃。
 */
export type ShotAnalysis = { shotSize?: string; summary?: string; composition?: string; narrative?: string; cameraMovement?: string; action?: string };

/** 音频维度明示文案：无音频输入时写入分镜表 audioNote，不编造。 */
export const BREAKDOWN_AUDIO_NOT_ANALYZED = "无音频输入，未分析音频（拉片只分析画面帧）";

/**
 * 解析 vision 模型对单镜代表帧的回答：期望是一个 JSON 对象
 * （{"shotSize": "...", "summary": "...", "composition": "...", "narrative": "...",
 * "cameraMovement": "...", "action": "..."}），
 * 容忍代码围栏与前后缀文字（取首个 { 到末个 }）；字段只收非空字符串，
 * 全部字段都缺失或 JSON 不合法返回 null（调用方据此把该镜标为分析失败）。
 */
export function parseShotAnalysis(text: string): ShotAnalysis | null {
    if (!text) return null;
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const pick = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
    const analysis: ShotAnalysis = {
        shotSize: pick(record.shotSize),
        summary: pick(record.summary),
        composition: pick(record.composition),
        narrative: pick(record.narrative),
        cameraMovement: pick(record.cameraMovement),
        action: pick(record.action),
    };
    return Object.values(analysis).some(Boolean) ? analysis : null;
}

/** 拆解稿的一镜：实测区间 + 代表帧 + 分析结果（分析失败带原文错误，不静默）。 */
export type BreakdownShot = BreakdownShotSpan & {
    frameDataUrl?: string;
    shotSize?: string;
    summary?: string;
    composition?: string;
    narrative?: string;
    cameraMovement?: string;
    action?: string;
    /** 音频参考：无音频输入时为明示文案（BREAKDOWN_AUDIO_NOT_ANALYZED），不编造。 */
    audioNote?: string;
    /** 分析或代表帧抽取失败的原因（原文）；有此字段即该镜分析未完成，其余镜不受影响。 */
    analysisError?: string;
};

/**
 * 拆解稿 → 分镜镜像草稿：标题取内容一句话（缺失则留空，面板显示未命名镜头），
 * 景别原样带入（写盘时由后处理层归一到 12 值表），构图/叙事/运镜/动作/音频
 * 参考五维一并带入镜像对应列（构图此前无字段承接被丢弃，现已补齐），时长带**实测值**——
 * 后处理层会在落镜像时按镜像口径钳制到 5–15 秒整数，拆解稿本身不预先篡改实测数据。
 */
export function buildBreakdownMirrorShots(shots: readonly BreakdownShot[]): StoryboardShotDraft[] {
    return shots.map((shot, index) => ({
        no: index + 1,
        title: shot.summary || undefined,
        shotSize: shot.shotSize,
        duration: Number(shot.duration.toFixed(3)),
        composition: shot.composition,
        narrative: shot.narrative,
        cameraMovement: shot.cameraMovement,
        action: shot.action,
        audioNote: shot.audioNote || BREAKDOWN_AUDIO_NOT_ANALYZED,
        state: "draft" as const,
    }));
}
