/**
 * 时间线文本系统（第四批 B 泳道）：标题 / 字幕 / 标注 / 创意片头四类文本片段的
 * 预设库、可商用字体库、文字动画与变换样式合成。纯数据 + 纯函数，不发请求、
 * 不打包字体二进制、不引外部 CDN。
 *
 * 口径：
 * - 预设是数据不是图片：字号以画幅高度比例（fontSizeRatio）表达，渲染时按
 *   实际画幅换算 px；颜色是「内容色」（成片画面里的文字颜色），与画布 UI
 *   主题无关，故允许硬编码，但只出现在此文件并逐项标注。
 * - 未知 presetId / fontId / animationId 一律回落默认并回报 fellBack，
 *   UI 据此明示，不静默冒充（与 sequence-model 消毒保留未知 id 的口径配套）。
 * - 字体只收明确可商用者：OFL-1.1 字体（本机已装则生效，未装按 font-family
 *   栈回落系统字体，UI 明示回落口径）+ 系统字体回落项。
 * - 动画以 CSS keyframes 数据提供；时长按片段时长比例钳制；
 *   prefers-reduced-motion 时由样式表媒体查询整体禁用。
 */

import { withSequenceTextClips, type SequenceTextClip } from "./sequence-model";
import type { SequenceFrame } from "./sequence-frame";

export type SequenceTextKind = SequenceTextClip["kind"];
export const SEQUENCE_TEXT_KINDS: readonly SequenceTextKind[] = ["title", "subtitle", "annotation", "opener"];

/** 位置锚点：九宫格，决定 left/top 基准百分比与 translate 对齐方式。 */
export type TextAnchor = "top-left" | "top-center" | "top-right" | "center-left" | "center" | "center-right" | "bottom-left" | "bottom-center" | "bottom-right";

/** 锚点九宫格坐标（MP4 烧录与 DOM 渲染共用一份口径，勿在别处复制）。 */
export const SEQUENCE_TEXT_ANCHOR_POINT: Record<TextAnchor, { x: number; y: number; tx: number; ty: number }> = {
    "top-left": { x: 6, y: 6, tx: 0, ty: 0 },
    "top-center": { x: 50, y: 6, tx: -50, ty: 0 },
    "top-right": { x: 94, y: 6, tx: -100, ty: 0 },
    "center-left": { x: 6, y: 50, tx: 0, ty: -50 },
    center: { x: 50, y: 50, tx: -50, ty: -50 },
    "center-right": { x: 94, y: 50, tx: -100, ty: -50 },
    "bottom-left": { x: 6, y: 92, tx: 0, ty: -100 },
    "bottom-center": { x: 50, y: 92, tx: -50, ty: -100 },
    "bottom-right": { x: 94, y: 92, tx: -100, ty: -100 },
};

/** 片头多行结构的一行：role 决定相对字号，placeholderKey 为 i18n 占位文案键。 */
export type TextPresetLine = {
    role: "main" | "sub" | "tag";
    /** 相对主字号的缩放（主行 1）。 */
    scale: number;
    /** 占位文案 i18n 键（timeline4b.openerLine.*），编辑器新增时填入可改文案。 */
    placeholderKey: string;
};

export type SequenceTextPreset = {
    id: string;
    kind: SequenceTextKind;
    /** 字号相对画幅高度的比例（0.05 = 画幅高 5%）。 */
    fontSizeRatio: number;
    fontWeight: number;
    /** 内容色：成片文字颜色，非 UI 主题色。 */
    color: string;
    /** 描边（内容色）：widthRatio 相对字号。 */
    stroke?: { color: string; widthRatio: number };
    /** 底衬（内容色）：paddingRatio / radiusRatio 相对字号。 */
    backdrop?: { color: string; paddingRatio: number; radiusRatio: number };
    anchor: TextAnchor;
    align: "left" | "center" | "right";
    letterSpacingEm?: number;
    lineHeight?: number;
    /** 新增片段的建议时长（秒）；片头预设必填。 */
    suggestedDurationSec: number;
    /** 多行结构（创意片头）；缺省为单行。 */
    lines?: readonly TextPresetLine[];
};

/**
 * 四类预设，每类 4 个。名称走 i18n `timeline4b.preset.<id>`，此处只存样式数据。
 * 颜色均为内容色（画面文字色），与画布明暗主题无关。
 */
export const SEQUENCE_TEXT_PRESETS: readonly SequenceTextPreset[] = [
    // 标题
    {
        id: "title-center-bold",
        kind: "title",
        fontSizeRatio: 0.085,
        fontWeight: 800,
        color: "#ffffff",
        stroke: { color: "rgba(0,0,0,.55)", widthRatio: 0.045 },
        anchor: "center",
        align: "center",
        letterSpacingEm: 0.04,
        lineHeight: 1.25,
        suggestedDurationSec: 3,
    },
    {
        id: "title-top-bar",
        kind: "title",
        fontSizeRatio: 0.055,
        fontWeight: 700,
        color: "#ffffff",
        backdrop: { color: "rgba(0,0,0,.55)", paddingRatio: 0.35, radiusRatio: 0.18 },
        anchor: "top-center",
        align: "center",
        letterSpacingEm: 0.08,
        lineHeight: 1.3,
        suggestedDurationSec: 3,
    },
    {
        id: "title-lower-third",
        kind: "title",
        fontSizeRatio: 0.06,
        fontWeight: 700,
        color: "#ffffff",
        stroke: { color: "rgba(0,0,0,.6)", widthRatio: 0.04 },
        anchor: "bottom-left",
        align: "left",
        letterSpacingEm: 0.02,
        lineHeight: 1.3,
        suggestedDurationSec: 3.5,
    },
    {
        id: "title-minimal-serif",
        kind: "title",
        fontSizeRatio: 0.07,
        fontWeight: 600,
        color: "#f5f0e6",
        stroke: { color: "rgba(0,0,0,.45)", widthRatio: 0.03 },
        anchor: "center",
        align: "center",
        letterSpacingEm: 0.18,
        lineHeight: 1.4,
        suggestedDurationSec: 3,
    },
    // 字幕
    { id: "subtitle-classic", kind: "subtitle", fontSizeRatio: 0.045, fontWeight: 600, color: "#ffffff", stroke: { color: "rgba(0,0,0,.8)", widthRatio: 0.07 }, anchor: "bottom-center", align: "center", lineHeight: 1.35, suggestedDurationSec: 2.5 },
    {
        id: "subtitle-backdrop",
        kind: "subtitle",
        fontSizeRatio: 0.042,
        fontWeight: 500,
        color: "#ffffff",
        backdrop: { color: "rgba(0,0,0,.62)", paddingRatio: 0.32, radiusRatio: 0.22 },
        anchor: "bottom-center",
        align: "center",
        lineHeight: 1.35,
        suggestedDurationSec: 2.5,
    },
    { id: "subtitle-yellow-pop", kind: "subtitle", fontSizeRatio: 0.05, fontWeight: 800, color: "#ffe14d", stroke: { color: "rgba(0,0,0,.85)", widthRatio: 0.08 }, anchor: "bottom-center", align: "center", lineHeight: 1.3, suggestedDurationSec: 2 },
    {
        id: "subtitle-top-note",
        kind: "subtitle",
        fontSizeRatio: 0.04,
        fontWeight: 500,
        color: "#ffffff",
        backdrop: { color: "rgba(0,0,0,.5)", paddingRatio: 0.3, radiusRatio: 0.2 },
        anchor: "top-center",
        align: "center",
        lineHeight: 1.35,
        suggestedDurationSec: 2.5,
    },
    // 标注
    { id: "annotation-tag", kind: "annotation", fontSizeRatio: 0.035, fontWeight: 700, color: "#111111", backdrop: { color: "#ffe14d", paddingRatio: 0.3, radiusRatio: 0.5 }, anchor: "top-left", align: "left", lineHeight: 1.3, suggestedDurationSec: 2 },
    {
        id: "annotation-corner-label",
        kind: "annotation",
        fontSizeRatio: 0.032,
        fontWeight: 600,
        color: "#ffffff",
        backdrop: { color: "rgba(0,0,0,.6)", paddingRatio: 0.28, radiusRatio: 0.16 },
        anchor: "top-right",
        align: "right",
        lineHeight: 1.3,
        suggestedDurationSec: 2,
    },
    { id: "annotation-arrow-note", kind: "annotation", fontSizeRatio: 0.038, fontWeight: 700, color: "#ff5a3c", stroke: { color: "#ffffff", widthRatio: 0.1 }, anchor: "center-right", align: "right", lineHeight: 1.3, suggestedDurationSec: 2 },
    {
        id: "annotation-price-badge",
        kind: "annotation",
        fontSizeRatio: 0.055,
        fontWeight: 900,
        color: "#ffffff",
        backdrop: { color: "#e63946", paddingRatio: 0.36, radiusRatio: 0.24 },
        anchor: "bottom-right",
        align: "center",
        letterSpacingEm: 0.02,
        lineHeight: 1.2,
        suggestedDurationSec: 2.5,
    },
    // 创意片头（多行：主标题 + 副标题，时长建议 3–5 秒）
    {
        id: "opener-cinematic",
        kind: "opener",
        fontSizeRatio: 0.11,
        fontWeight: 800,
        color: "#ffffff",
        stroke: { color: "rgba(0,0,0,.5)", widthRatio: 0.035 },
        anchor: "center",
        align: "center",
        letterSpacingEm: 0.12,
        lineHeight: 1.3,
        suggestedDurationSec: 4,
        lines: [
            { role: "main", scale: 1, placeholderKey: "timeline4b.openerLine.mainTitle" },
            { role: "sub", scale: 0.34, placeholderKey: "timeline4b.openerLine.subTitle" },
        ],
    },
    {
        id: "opener-ecommerce-pop",
        kind: "opener",
        fontSizeRatio: 0.1,
        fontWeight: 900,
        color: "#ffe14d",
        stroke: { color: "rgba(0,0,0,.85)", widthRatio: 0.06 },
        anchor: "center",
        align: "center",
        letterSpacingEm: 0.03,
        lineHeight: 1.25,
        suggestedDurationSec: 3,
        lines: [
            { role: "tag", scale: 0.32, placeholderKey: "timeline4b.openerLine.tag" },
            { role: "main", scale: 1, placeholderKey: "timeline4b.openerLine.mainTitle" },
            { role: "sub", scale: 0.36, placeholderKey: "timeline4b.openerLine.subTitle" },
        ],
    },
    {
        id: "opener-minimal-line",
        kind: "opener",
        fontSizeRatio: 0.075,
        fontWeight: 600,
        color: "#f5f0e6",
        stroke: { color: "rgba(0,0,0,.45)", widthRatio: 0.03 },
        anchor: "center",
        align: "center",
        letterSpacingEm: 0.3,
        lineHeight: 1.5,
        suggestedDurationSec: 3.5,
        lines: [
            { role: "main", scale: 1, placeholderKey: "timeline4b.openerLine.mainTitle" },
            { role: "sub", scale: 0.3, placeholderKey: "timeline4b.openerLine.episode" },
        ],
    },
    {
        id: "opener-lower-intro",
        kind: "opener",
        fontSizeRatio: 0.065,
        fontWeight: 700,
        color: "#ffffff",
        backdrop: { color: "rgba(0,0,0,.55)", paddingRatio: 0.4, radiusRatio: 0.14 },
        anchor: "bottom-left",
        align: "left",
        letterSpacingEm: 0.04,
        lineHeight: 1.35,
        suggestedDurationSec: 4,
        lines: [
            { role: "main", scale: 1, placeholderKey: "timeline4b.openerLine.mainTitle" },
            { role: "sub", scale: 0.42, placeholderKey: "timeline4b.openerLine.subTitle" },
        ],
    },
];

export const DEFAULT_TEXT_PRESET_ID: Record<SequenceTextKind, string> = {
    title: "title-center-bold",
    subtitle: "subtitle-classic",
    annotation: "annotation-tag",
    opener: "opener-cinematic",
};

export function textPresetsForKind(kind: SequenceTextKind): SequenceTextPreset[] {
    return SEQUENCE_TEXT_PRESETS.filter((preset) => preset.kind === kind);
}

/**
 * 解析预设：id 命中且（给了 kind 时）类别一致才算命中；
 * 缺省 id 用该类默认（不算回落）；未知 id 或类别不符回落该类默认并回报 fellBack。
 */
export function resolveTextPreset(presetId: string | undefined | null, kind?: SequenceTextKind): { preset: SequenceTextPreset; fellBack: boolean } {
    const fallbackKind = kind || "subtitle";
    const fallback = SEQUENCE_TEXT_PRESETS.find((preset) => preset.id === DEFAULT_TEXT_PRESET_ID[fallbackKind])!;
    if (!presetId) return { preset: fallback, fellBack: false };
    const hit = SEQUENCE_TEXT_PRESETS.find((preset) => preset.id === presetId);
    if (!hit || (kind && hit.kind !== kind)) return { preset: fallback, fellBack: true };
    return { preset: hit, fellBack: false };
}

/** 可商用字体库：只收 OFL-1.1 字体与系统字体回落，不打包二进制、不引 CDN。 */
export type SequenceTextFont = {
    id: string;
    /** 主字体名（本机已装则生效）。 */
    family: string;
    /** font-family 栈：主字体未装时逐级回落。 */
    fontFamily: string;
    /** 许可证口径：OFL-1.1（可商用）或 system（系统自带，随系统授权）。 */
    license: "OFL-1.1" | "system";
};

export const SEQUENCE_TEXT_FONTS: readonly SequenceTextFont[] = [
    { id: "noto-sans-cjk-sc", family: "Noto Sans CJK SC", fontFamily: '"Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif', license: "OFL-1.1" },
    { id: "noto-serif-cjk-sc", family: "Noto Serif CJK SC", fontFamily: '"Noto Serif CJK SC", "Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif', license: "OFL-1.1" },
    { id: "noto-sans-mono-cjk-sc", family: "Noto Sans Mono CJK SC", fontFamily: '"Noto Sans Mono CJK SC", "Noto Sans Mono", "Sarasa Mono SC", Consolas, monospace', license: "OFL-1.1" },
    { id: "source-han-sans-sc", family: "Source Han Sans SC", fontFamily: '"Source Han Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif', license: "OFL-1.1" },
    { id: "source-han-serif-sc", family: "Source Han Serif SC", fontFamily: '"Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "SimSun", serif', license: "OFL-1.1" },
    { id: "system-sans", family: "system-ui", fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif', license: "system" },
    { id: "system-serif", family: "serif", fontFamily: '"Songti SC", "SimSun", Georgia, serif', license: "system" },
    { id: "system-mono", family: "monospace", fontFamily: 'ui-monospace, Consolas, "Courier New", monospace', license: "system" },
];

export const DEFAULT_TEXT_FONT_ID = "noto-sans-cjk-sc";

export function resolveTextFont(fontId: string | undefined | null): { font: SequenceTextFont; fellBack: boolean } {
    const fallback = SEQUENCE_TEXT_FONTS.find((font) => font.id === DEFAULT_TEXT_FONT_ID)!;
    if (!fontId) return { font: fallback, fellBack: false };
    const hit = SEQUENCE_TEXT_FONTS.find((font) => font.id === fontId);
    return hit ? { font: hit, fellBack: false } : { font: fallback, fellBack: true };
}

/**
 * 文字动画（none 之外 11 种）：keyframes 为 CSS 数据，动画名统一前缀
 * xhcy-seq-text- 防与页面其它 keyframes 撞名。
 * durationRatio = 动画时长占片段时长的比例，实际时长再钳制到 [minSec, maxSec]
 * 且不超过片段时长；loop 型（上下浮动/描边闪烁）无限交替。
 */
export type SequenceTextAnimation = {
    id: string;
    keyframesName: string;
    /** @keyframes 内部帧体（不含外层 @keyframes 包裹）；none 为空串。 */
    keyframesBody: string;
    durationRatio: number;
    minSec: number;
    maxSec: number;
    timingFunction: string;
    iteration: "1" | "infinite";
    direction?: "alternate";
};

const anim = (id: string, keyframesBody: string, opts: Partial<Omit<SequenceTextAnimation, "id" | "keyframesName" | "keyframesBody">> = {}): SequenceTextAnimation => ({
    id,
    keyframesName: `xhcy-seq-text-${id}`,
    keyframesBody,
    durationRatio: opts.durationRatio ?? 0.35,
    minSec: opts.minSec ?? 0.3,
    maxSec: opts.maxSec ?? 1.6,
    timingFunction: opts.timingFunction ?? "ease-out",
    iteration: opts.iteration ?? "1",
    direction: opts.direction,
});

export const SEQUENCE_TEXT_ANIMATIONS: readonly SequenceTextAnimation[] = [
    anim("none", "", { durationRatio: 0, minSec: 0, maxSec: 0 }),
    anim("fade-in", "from { opacity: 0; } to { opacity: 1; }"),
    anim("rise-up", "from { opacity: 0; translate: 0 0.6em; } to { opacity: 1; translate: 0 0; }"),
    anim("typewriter", "from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); }", { durationRatio: 0.7, maxSec: 3, timingFunction: "steps(14, end)" }),
    anim("pop-scale", "0% { opacity: 0; scale: 0.6; } 60% { opacity: 1; scale: 1.08; } 100% { opacity: 1; scale: 1; }", { durationRatio: 0.3 }),
    anim("slide-left", "from { opacity: 0; translate: -1.2em 0; } to { opacity: 1; translate: 0 0; }"),
    anim("slide-right", "from { opacity: 0; translate: 1.2em 0; } to { opacity: 1; translate: 0 0; }"),
    anim("letter-spacing", "from { opacity: 0; letter-spacing: 0.6em; } to { opacity: 1; letter-spacing: var(--xhcy-seq-text-spacing, 0em); }", { durationRatio: 0.5, maxSec: 2 }),
    anim("stroke-blink", "from { filter: drop-shadow(0 0 0 transparent); } to { filter: drop-shadow(0 0 0.12em currentColor); }", {
        durationRatio: 0.25,
        minSec: 0.4,
        maxSec: 0.9,
        timingFunction: "ease-in-out",
        iteration: "infinite",
        direction: "alternate",
    }),
    anim("float-loop", "from { translate: 0 -0.08em; } to { translate: 0 0.08em; }", { durationRatio: 0.5, minSec: 0.8, maxSec: 2.4, timingFunction: "ease-in-out", iteration: "infinite", direction: "alternate" }),
    anim("rotate-in", "from { opacity: 0; rotate: -8deg; scale: 0.85; } to { opacity: 1; rotate: 0deg; scale: 1; }", { durationRatio: 0.4 }),
    anim("blur-in", "from { opacity: 0; filter: blur(0.18em); } to { opacity: 1; filter: blur(0); }", { durationRatio: 0.45, maxSec: 2 }),
];

export const DEFAULT_TEXT_ANIMATION_ID = "none";

/** 动画元素统一 class：reduced-motion 媒体查询靠它整体禁用。 */
export const SEQUENCE_TEXT_ANIMATION_CLASS = "xhcy-seq-text-anim";

export function resolveTextAnimation(animationId: string | undefined | null): { animation: SequenceTextAnimation; fellBack: boolean } {
    const fallback = SEQUENCE_TEXT_ANIMATIONS[0];
    if (!animationId) return { animation: fallback, fellBack: false };
    const hit = SEQUENCE_TEXT_ANIMATIONS.find((item) => item.id === animationId);
    return hit ? { animation: hit, fellBack: false } : { animation: fallback, fellBack: true };
}

/** 动画实际时长：片段时长 × 比例，钳制 [minSec, maxSec] 且不超过片段时长。 */
export function textAnimationDurationSec(animation: SequenceTextAnimation, clipDurationSec: number): number {
    if (animation.id === "none" || !(clipDurationSec > 0)) return 0;
    const raw = clipDurationSec * animation.durationRatio;
    const clamped = Math.max(animation.minSec, Math.min(animation.maxSec, raw));
    return Math.round(Math.min(clamped, clipDurationSec) * 1000) / 1000;
}

/**
 * 单片段动画 CSS：返回可直接挂到元素 style 的动画属性（camelCase 纯对象）
 * 与对应 keyframes 文本。elapsedSec = 播放头已进入片段的秒数，用负 delay
 * 让拖动播放头/中途挂载时动画进度与片段内进度对齐，而不是从头重播。
 */
export function animationCss(clip: Pick<SequenceTextClip, "animationId" | "durationSec">, elapsedSec = 0): { animation: SequenceTextAnimation; fellBack: boolean; style: Record<string, string>; keyframesCss: string } {
    const { animation, fellBack } = resolveTextAnimation(clip.animationId);
    if (animation.id === "none") return { animation, fellBack, style: {}, keyframesCss: "" };
    const duration = textAnimationDurationSec(animation, clip.durationSec);
    const delay = -Math.max(0, Math.min(elapsedSec, clip.durationSec));
    return {
        animation,
        fellBack,
        style: {
            animationName: animation.keyframesName,
            animationDuration: `${duration}s`,
            animationTimingFunction: animation.timingFunction,
            animationIterationCount: animation.iteration,
            animationDirection: animation.direction || "normal",
            animationFillMode: "both",
            animationDelay: `${Math.round(delay * 1000) / 1000}s`,
        },
        keyframesCss: `@keyframes ${animation.keyframesName} { ${animation.keyframesBody} }`,
    };
}

/**
 * 全量动画样式表文本（overlay 挂一个 <style> 即可，勿逐片段重复注入）：
 * 全部 keyframes + prefers-reduced-motion 时禁用动画（内容仍完整显示，
 * fill-mode both 的起始帧不会把文字藏掉）。
 */
export function textAnimationStyleSheet(): string {
    const frames = SEQUENCE_TEXT_ANIMATIONS.filter((item) => item.keyframesBody).map((item) => `@keyframes ${item.keyframesName} { ${item.keyframesBody} }`);
    return [...frames, `@media (prefers-reduced-motion: reduce) { .${SEQUENCE_TEXT_ANIMATION_CLASS} { animation: none !important; } }`].join("\n");
}

const clampNum = (value: number | undefined, min: number, max: number, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback);

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * 文本片段样式合成（纯函数）：预设（锚点/字号比例/内容色/描边/底衬）+
 * 字体栈 + 变换（x/y 画幅百分比偏移、scale、rotate）。
 * frame 为渲染画幅像素；画幅未知（0×0）时字号改用 cqh 相对容器高，
 * 挂载方需给容器 containerType: size（overlay 已做）。
 * 返回 camelCase 纯对象，可直接作 React style。
 */
export function textClipStyle(clip: SequenceTextClip, frame: SequenceFrame): Record<string, string | number> {
    const { preset } = resolveTextPreset(clip.presetId, clip.kind);
    const { font } = resolveTextFont(clip.fontId);
    const anchor = SEQUENCE_TEXT_ANCHOR_POINT[preset.anchor];
    const transform = clip.transform || {};
    const x = clampNum(transform.x, -50, 50, 0);
    const y = clampNum(transform.y, -50, 50, 0);
    const scale = clampNum(transform.scale, 0.25, 4, 1);
    const rotate = clampNum(transform.rotate, -180, 180, 0);
    const fontSizePx = frame && frame.height > 0 ? round2(frame.height * preset.fontSizeRatio) : null;
    const style: Record<string, string | number> = {
        position: "absolute",
        left: `${round2(anchor.x + x)}%`,
        top: `${round2(anchor.y + y)}%`,
        transform: `translate(${anchor.tx}%, ${anchor.ty}%) scale(${scale}) rotate(${rotate}deg)`,
        fontFamily: font.fontFamily,
        fontSize: fontSizePx !== null ? `${fontSizePx}px` : `${round2(preset.fontSizeRatio * 100)}cqh`,
        fontWeight: preset.fontWeight,
        color: preset.color,
        textAlign: preset.align,
        lineHeight: preset.lineHeight ?? 1.35,
        letterSpacing: `${preset.letterSpacingEm ?? 0}em`,
        whiteSpace: "pre-wrap",
        maxWidth: "88%",
        pointerEvents: "none",
        // letter-spacing 动画的终点读这个变量，保证动画结束停在预设字距。
        ["--xhcy-seq-text-spacing" as string]: `${preset.letterSpacingEm ?? 0}em`,
    };
    if (preset.stroke) {
        const width = fontSizePx !== null ? `${round2(fontSizePx * preset.stroke.widthRatio)}px` : `${round2(preset.stroke.widthRatio * 100)}cqh`;
        style.WebkitTextStroke = `${width} ${preset.stroke.color}`;
        style.paintOrder = "stroke fill";
    }
    if (preset.backdrop) {
        const pad = fontSizePx !== null ? fontSizePx * preset.backdrop.paddingRatio : null;
        style.backgroundColor = preset.backdrop.color;
        style.padding = pad !== null ? `${round2(pad * 0.55)}px ${round2(pad)}px` : `${round2(preset.backdrop.paddingRatio * 55)}cqh ${round2(preset.backdrop.paddingRatio * 100)}cqh`;
        style.borderRadius = pad !== null ? `${round2(fontSizePx! * preset.backdrop.radiusRatio)}px` : `${round2(preset.backdrop.radiusRatio * 100)}cqh`;
    }
    return style;
}

/** 当前时刻命中的文本片段（startSec ≤ t < startSec+durationSec），按开始时间排序。 */
export function activeTextClips(clips: readonly SequenceTextClip[], currentSec: number): SequenceTextClip[] {
    return clips.filter((clip) => currentSec >= clip.startSec && currentSec < clip.startSec + clip.durationSec).sort((a, b) => a.startSec - b.startSec);
}

export function sortTextClips(clips: readonly SequenceTextClip[]): SequenceTextClip[] {
    return [...clips].sort((a, b) => a.startSec - b.startSec || a.id.localeCompare(b.id));
}

/**
 * 新增片段（编辑器纯逻辑）：默认预设/字体/动画，时长取预设建议值，
 * 起点钳制在 [0, totalDurationSec]（给了总时长时不越过片尾太多：
 * 起点最多到片尾，时长不自动截断，用户可再改）。
 */
export function createTextClip(kind: SequenceTextKind, opts: { id: string; startSec?: number; totalDurationSec?: number; presetId?: string; text?: string }): SequenceTextClip {
    const { preset } = resolveTextPreset(opts.presetId, kind);
    const maxStart = opts.totalDurationSec && opts.totalDurationSec > 0 ? opts.totalDurationSec : Number.POSITIVE_INFINITY;
    return {
        id: opts.id,
        kind,
        text: opts.text ?? "",
        startSec: Math.round(clampNum(opts.startSec, 0, maxStart, 0) * 10) / 10,
        durationSec: preset.suggestedDurationSec,
        presetId: preset.id,
        fontId: DEFAULT_TEXT_FONT_ID,
        animationId: kind === "opener" ? "fade-in" : DEFAULT_TEXT_ANIMATION_ID,
    };
}

export function updateTextClip(clips: readonly SequenceTextClip[], id: string, patch: Partial<SequenceTextClip>): SequenceTextClip[] {
    return clips.map((clip) => (clip.id === id ? { ...clip, ...patch, id: clip.id } : clip));
}

export function removeTextClip(clips: readonly SequenceTextClip[], id: string): SequenceTextClip[] {
    return clips.filter((clip) => clip.id !== id);
}

/**
 * 编辑器唯一出口消毒：与落盘同口径（withSequenceTextClips 的 sanitize），
 * 保证回调出去的 clips 与最终落盘一致（排序、0.1 秒取整、变换钳制）。
 */
export function sanitizeTextClipsForEditor(clips: readonly SequenceTextClip[]): SequenceTextClip[] {
    return withSequenceTextClips(undefined, clips).textClips || [];
}
