/**
 * 转场语义唯一口径（续批泳道 C）：预览播放器、转场库缩略预览、MP4 合成管线与
 * Premiere/FCPXML/EDL 导出共用同一份时长/窗口/曲线/图层参数，禁止各写一份。
 *
 * 口径：
 * - 时长：非 cut 默认 0.5 秒，钳制到相邻两段较短者的一半（窗口以剪辑点为中心，
 *   不重叠、不缩短总时长）；cut 为 0。此前 Premiere/FCPXML 钳到较短段全长、
 *   EDL 固定 0.5 秒，短镜头时与预览不一致，现统一到本函数。
 * - 曲线：dissolve 为 smoothstep 缓动交叉淡化；fade-black/white 为过渡层三角波，
 *   剪辑点处全覆盖换段；pixel-dissolve 为 4 级阶梯透明度 + 中段最强 blur 的近似
 *   （预览与 MP4 同一近似；Premiere 有原生 Pixel Dissolve，像素级效果以其为准，
 *   FCPXML/EDL 降级溶解并进导出报告，剪映草稿不带转场并进报告）。
 * - 图层源时间：窗口前半段 to 层定格入点帧、后半段 from 层定格尾帧（不吃
 *   入/出点之外的 handle 帧），当前段照常运动。原生剪辑软件用 handle 帧做
 *   运动转场，与本口径有别，故非 cut 转场在预览里统一标注近似，不冒充像素一致。
 */

import type { SequenceTransitionKind } from "./sequence-model";

/** 转场默认时长（秒）：窗口以剪辑点为中心，再钳制到相邻较短段的一半。 */
export const SEQUENCE_TRANSITION_SEC = 0.5;

const round3 = (value: number) => Math.round(value * 1000) / 1000;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** 转场时长（秒）：cut 为 0；其余 min(默认, 前段/2, 后段/2)，非法时长按 0。 */
export function transitionDurationSec(kind: SequenceTransitionKind, fromDurationSec: number, toDurationSec: number): number {
    if (kind === "cut") return 0;
    const from = Number.isFinite(fromDurationSec) ? Math.max(0, fromDurationSec) : 0;
    const to = Number.isFinite(toDurationSec) ? Math.max(0, toDurationSec) : 0;
    return round3(Math.min(SEQUENCE_TRANSITION_SEC, from / 2, to / 2));
}

export type SequenceTransitionWindow = {
    kind: SequenceTransitionKind;
    durationSec: number;
    /** 窗口起点/剪辑点/终点（成片坐标），窗口以剪辑点为中心。 */
    startSec: number;
    boundarySec: number;
    endSec: number;
};

/** 转场窗口：以剪辑点 boundarySec 为中心，时长走 transitionDurationSec。 */
export function transitionWindow(kind: SequenceTransitionKind, boundarySec: number, fromDurationSec: number, toDurationSec: number): SequenceTransitionWindow {
    const durationSec = transitionDurationSec(kind, fromDurationSec, toDurationSec);
    return {
        kind,
        durationSec,
        startSec: round3(boundarySec - durationSec / 2),
        boundarySec: round3(boundarySec),
        endSec: round3(boundarySec + durationSec / 2),
    };
}

export type SequenceTransitionVisual = {
    /** 缓动后的进度 0..1（smoothstep，起止柔和）。 */
    eased: number;
    /** from 层不透明度。 */
    fromOpacity: number;
    /** to 层不透明度。 */
    toOpacity: number;
    /** fade-black/white 过渡层不透明度（其余为 0）。 */
    overlayOpacity: number;
    /** 过渡层颜色（fade-black 黑、fade-white 白，其余 null）。 */
    overlayColor: "#000000" | "#ffffff" | null;
    /** pixel-dissolve 的 CSS/Canvas filter（其余 undefined）。 */
    filter?: string;
};

/** 转场视觉参数（纯函数）：progress 钳制 0..1，曲线口径见文件头。 */
export function transitionVisualAt(kind: SequenceTransitionKind, progress: number): SequenceTransitionVisual {
    const p = clamp(Number.isFinite(progress) ? progress : 0, 0, 1);
    const eased = round3(p * p * (3 - 2 * p));
    if (kind === "cut") return { eased: p >= 0.5 ? 1 : 0, fromOpacity: p >= 0.5 ? 0 : 1, toOpacity: p >= 0.5 ? 1 : 0, overlayOpacity: 0, overlayColor: null };
    if (kind === "fade-black" || kind === "fade-white") {
        return {
            eased,
            fromOpacity: p < 0.5 ? 1 : 0,
            toOpacity: p < 0.5 ? 0 : 1,
            overlayOpacity: round3(p < 0.5 ? eased * 2 : (1 - eased) * 2),
            overlayColor: kind === "fade-black" ? "#000000" : "#ffffff",
        };
    }
    if (kind === "pixel-dissolve") {
        const stepped = Math.round(eased * 4) / 4;
        const blurPx = round3((1 - Math.abs(p - 0.5) * 2) * 6);
        return { eased, fromOpacity: round3(1 - stepped), toOpacity: stepped, overlayOpacity: 0, overlayColor: null, filter: `blur(${blurPx}px) contrast(1.15)` };
    }
    return { eased, fromOpacity: round3(1 - eased), toOpacity: eased, overlayOpacity: 0, overlayColor: null };
}

/** 转场图层所需的段坐标（成片坐标 + 源范围 + 倍速），预览段/导出段同构。 */
export type SequenceTransitionLayerSegment = {
    startSec: number;
    durationSec: number;
    sourceStartSec: number;
    sourceEndSec: number;
    speed: number;
};

export type SequenceTransitionLayer = {
    opacity: number;
    filter?: string;
    /** 该层在成片时刻 t 应显示的源时间（秒）：段内运动、段外定格入点/尾帧。 */
    sourceTimeSec: number;
};

export type SequenceTransitionLayers = {
    /** 窗口内进度 0..1（窗口外钳制到端点）。 */
    progress: number;
    visual: SequenceTransitionVisual;
    from: SequenceTransitionLayer;
    to: SequenceTransitionLayer;
    overlayOpacity: number;
    overlayColor: "#000000" | "#ffffff" | null;
};

/**
 * 段在成片时刻 t 的源时间：段内按倍速运动，t 在段前定格入点、段后定格尾帧
 * （尾帧回退 0.05 秒源时间，避免源出点等于媒体结尾时取到黑帧/ended 帧）。
 */
export function transitionLayerSourceTimeSec(segment: SequenceTransitionLayerSegment, timeSec: number): number {
    const offset = clamp(timeSec - segment.startSec, 0, Math.max(0, segment.durationSec));
    const tailCap = Math.max(segment.sourceStartSec, segment.sourceEndSec - 0.05);
    return round3(Math.min(segment.sourceStartSec + offset * segment.speed, tailCap));
}

/**
 * 成片时刻 t 的转场双层合成参数：预览播放器（双视频层 opacity/filter 驱动）、
 * MP4 合成（双段 canvas 绘制 + ctx.filter）共用，同一 t 必得同一组参数。
 * 窗口时长为 0（cut）时 progress 按剪辑点前后取 0/1。
 */
export function transitionLayersAt(
    window: Pick<SequenceTransitionWindow, "kind" | "startSec" | "boundarySec" | "durationSec">,
    from: SequenceTransitionLayerSegment,
    to: SequenceTransitionLayerSegment,
    timeSec: number,
): SequenceTransitionLayers {
    const progress = window.durationSec > 0 ? clamp((timeSec - window.startSec) / window.durationSec, 0, 1) : timeSec < window.boundarySec ? 0 : 1;
    const visual = transitionVisualAt(window.kind, progress);
    return {
        progress: round3(progress),
        visual,
        from: { opacity: visual.fromOpacity, filter: visual.filter, sourceTimeSec: transitionLayerSourceTimeSec(from, timeSec) },
        to: { opacity: visual.toOpacity, filter: visual.filter, sourceTimeSec: transitionLayerSourceTimeSec(to, timeSec) },
        overlayOpacity: visual.overlayOpacity,
        overlayColor: visual.overlayColor,
    };
}

/** 转场是否只能近似呈现（非 cut 皆是：邻段定格帧，pixel 另加阶梯模糊近似）。 */
export function isTransitionApproximate(kind: SequenceTransitionKind): boolean {
    return kind !== "cut";
}

/**
 * 转场库缩略预览的循环进度：定格 from（holdSec）→ 按真实转场时长推进 →
 * 定格 to（holdSec）→ 循环。cut 时长为 0，在定格结束瞬间硬切。
 * 替代此前固定 2.4 秒 CSS keyframe 循环（与真实时长/曲线无关）。
 */
export function transitionPreviewProgress(elapsedSec: number, durationSec: number, holdSec = 0.6): number {
    const hold = Math.max(0, holdSec);
    const duration = Math.max(0, durationSec);
    const cycle = hold * 2 + duration;
    if (cycle <= 0) return 1;
    const at = ((elapsedSec % cycle) + cycle) % cycle;
    if (at < hold - 1e-9) return 0;
    if (duration <= 0) return 1;
    return round3(clamp((at - hold) / duration, 0, 1));
}
