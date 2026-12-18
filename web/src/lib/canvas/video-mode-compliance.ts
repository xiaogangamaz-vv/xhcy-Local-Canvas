/**
 * 视频模式合规差额判定（收尾批泳道 A 第 6 项）。
 * 发送侧真实口径（services/api/video resolveVideoMode + buildOpenAIVideoContent）：
 * - frames 模式图片 >2 张时自动改道 reference，全部图片按参考图发送（不再是首/尾帧语义）；
 * - frames 模式 1 张只作首帧、2 张首+尾帧、0 张纯文生视频；
 * - reference 模式全部图片按参考图发送，1–2 张也不会被当作首/尾帧锁定。
 * 此前改道/语义差额静默发生、无用户回告；本模块把差额算成结构化提示，
 * 面板在生成前明示（差额张数 + 实际发送方式），用户可改模式或减参考图。
 */

export type VideoModeNoticeKind = "auto-switch-reference" | "first-frame-only" | "text-to-video" | "reference-not-frames";

export type VideoModeNotice = {
    kind: VideoModeNoticeKind;
    /** 用户选的模式与实际发送模式（改道时不同）。 */
    selectedMode: "frames" | "reference";
    effectiveMode: "frames" | "reference";
    imageCount: number;
    /** 超出首尾帧容量（2 张）的差额张数，仅 auto-switch-reference 有值。 */
    excess: number;
    /** 是否需要用户注意（改道/语义差额为 true，纯信息为 false）。 */
    attention: boolean;
};

export function evaluateVideoModeCompliance(input: { mode: string | undefined; imageCount: number; videoCount?: number; audioCount?: number }): VideoModeNotice | null {
    const selectedMode = input.mode === "reference" ? "reference" : "frames";
    const imageCount = Math.max(0, Math.floor(input.imageCount) || 0);
    const mediaCount = imageCount + Math.max(0, input.videoCount || 0) + Math.max(0, input.audioCount || 0);
    if (selectedMode === "frames" && imageCount > 2) {
        return { kind: "auto-switch-reference", selectedMode, effectiveMode: "reference", imageCount, excess: imageCount - 2, attention: true };
    }
    if (selectedMode === "frames" && imageCount === 1) {
        return { kind: "first-frame-only", selectedMode, effectiveMode: "frames", imageCount, excess: 0, attention: false };
    }
    if (mediaCount === 0) {
        return { kind: "text-to-video", selectedMode, effectiveMode: selectedMode, imageCount, excess: 0, attention: false };
    }
    if (selectedMode === "reference" && imageCount >= 1 && imageCount <= 2) {
        return { kind: "reference-not-frames", selectedMode, effectiveMode: "reference", imageCount, excess: 0, attention: true };
    }
    return null;
}
