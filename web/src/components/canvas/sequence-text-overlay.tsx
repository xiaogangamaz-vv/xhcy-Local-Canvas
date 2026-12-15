import type { CSSProperties } from "react";

import type { SequenceTextClip } from "@/lib/canvas/sequence-model";
import type { SequenceFrame } from "@/lib/canvas/sequence-frame";
import { activeTextClips, animationCss, resolveTextPreset, SEQUENCE_TEXT_ANIMATION_CLASS, textAnimationStyleSheet, textClipStyle } from "@/lib/canvas/sequence-text-presets";

export type SequenceTextOverlayProps = {
    /** 文本系统片段（film.textClips 透传）。 */
    textClips: readonly SequenceTextClip[];
    /** 预览播放头当前秒数；只渲染命中的片段（startSec ≤ t < startSec+durationSec）。 */
    currentSec: number;
    /** 成片画幅像素；未知（0×0）时字号按容器高 cqh 相对换算。 */
    frame?: SequenceFrame;
    className?: string;
    style?: CSSProperties;
};

/**
 * 文本层覆盖层：挂在预览播放器画面容器内（容器需 position: relative），
 * 本组件 absolute inset-0、pointer-events-none，不挡播放器交互。
 * 动画按片段内进度触发（负 delay 对齐），拖动播放头不会从头重播；
 * prefers-reduced-motion 时样式表媒体查询整体禁用动画、文字完整显示。
 * 多行文案（创意片头）：第一行按预设主行字号，其余行按预设 lines 的
 * sub/tag 比例缩小；无 lines 的预设各行同字号。
 */
export function SequenceTextOverlay({ textClips, currentSec, frame, className, style }: SequenceTextOverlayProps) {
    const active = activeTextClips(textClips, currentSec);
    if (!active.length) return null;
    return (
        <div className={className} style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none", containerType: "size", ...style }} aria-hidden="true">
            <style>{textAnimationStyleSheet()}</style>
            {active.map((clip) => {
                const { preset } = resolveTextPreset(clip.presetId, clip.kind);
                const anim = animationCss(clip, currentSec - clip.startSec);
                const lines = clip.text.split("\n");
                return (
                    <div key={clip.id} className={SEQUENCE_TEXT_ANIMATION_CLASS} style={{ ...(textClipStyle(clip, frame || { width: 0, height: 0 }) as CSSProperties), ...(anim.style as CSSProperties) }}>
                        {lines.map((line, index) => {
                            const scale = index === 0 ? 1 : (preset.lines?.[index]?.scale ?? preset.lines?.find((item) => item.role !== "main")?.scale ?? 1);
                            return (
                                <div key={index} style={scale === 1 ? undefined : { fontSize: `${scale}em` }}>
                                    {line || " "}
                                </div>
                            );
                        })}
                    </div>
                );
            })}
        </div>
    );
}
