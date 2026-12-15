import { useEffect, useRef, useState } from "react";
import { AudioLines, Merge, Scissors, Volume2, VolumeX } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    SEQUENCE_CLIP_FADE_MAX_SEC,
    SEQUENCE_CLIP_SPEED_MAX,
    SEQUENCE_CLIP_SPEED_MIN,
    SEQUENCE_CLIP_VOLUME_MAX,
    type SequenceClipEdit,
    type SequenceShotClip,
} from "@/lib/canvas/sequence-model";
import { useThemeStore } from "@/stores/use-theme-store";

/** 时间缩放范围（像素/秒）：6 一眼看全长片，80 精修单镜；默认沿用旧固定值 26。 */
export const TIMELINE_PX_PER_SEC_MIN = 6;
export const TIMELINE_PX_PER_SEC_MAX = 80;
export const TIMELINE_PX_PER_SEC_DEFAULT = 26;

export function clampPxPerSec(value: number): number {
    if (!Number.isFinite(value)) return TIMELINE_PX_PER_SEC_DEFAULT;
    return Math.min(TIMELINE_PX_PER_SEC_MAX, Math.max(TIMELINE_PX_PER_SEC_MIN, Math.round(value)));
}

/** 与模型 sanitizeClipEdits 同口径钳制（速度 0.25–4 / 音量 0–2 / 淡入淡出 0–5），UI 先钳再回写。 */
export function clampClipEditValue(field: "speed" | "volume" | "fadeInSec" | "fadeOutSec", value: number): number {
    const [min, max] =
        field === "speed"
            ? [SEQUENCE_CLIP_SPEED_MIN, SEQUENCE_CLIP_SPEED_MAX]
            : field === "volume"
              ? [0, SEQUENCE_CLIP_VOLUME_MAX]
              : [0, SEQUENCE_CLIP_FADE_MAX_SEC];
    return Math.min(max, Math.max(min, value));
}

export type SplitEvaluation =
    | { ok: true; atSourceSec: number }
    | { ok: false; reason: "no-playhead" | "outside" | "too-close-edge" | "duplicate" };

/**
 * 分割可行性（纯函数）：播放头须落在选中镜内；源时长偏移 = 镜内有效偏移 × 倍速。
 * 模型口径：分割点须 >0.2 且 < 基础时长-0.2（组装时过滤），与既有点距 <0.2 视为重复
 * （withSequenceSplitAdded）——这里提前逐条报因，面板不静默吞掉点击。
 */
export function evaluateSplit(shot: Pick<SequenceShotClip, "startSec" | "durationSec" | "baseDurationSec" | "speed" | "segments">, playheadSec: number | null): SplitEvaluation {
    if (playheadSec === null || !Number.isFinite(playheadSec)) return { ok: false, reason: "no-playhead" };
    const offsetEffSec = playheadSec - shot.startSec;
    if (offsetEffSec <= 0 || offsetEffSec >= shot.durationSec) return { ok: false, reason: "outside" };
    const atSourceSec = Math.round(offsetEffSec * shot.speed * 10) / 10;
    if (atSourceSec <= 0.2 || atSourceSec >= shot.baseDurationSec - 0.2) return { ok: false, reason: "too-close-edge" };
    const existing = shot.segments.slice(0, -1).map((segment) => segment.sourceEndSec);
    if (existing.some((point) => Math.abs(point - atSourceSec) < 0.2)) return { ok: false, reason: "duplicate" };
    return { ok: true, atSourceSec };
}

const SPEED_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4] as const;

function NumberField({
    label,
    rangeLabel,
    value,
    min,
    max,
    step,
    widthClass = "w-16",
    onCommit,
}: {
    label: string;
    rangeLabel: string;
    value: number;
    min: number;
    max: number;
    step: number;
    widthClass?: string;
    onCommit: (value: number) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [draft, setDraft] = useState<string | null>(null);
    const focusedRef = useRef(false);
    useEffect(() => {
        if (!focusedRef.current) setDraft(null);
    }, [value]);
    return (
        <label className="flex items-center gap-1 text-[11px]" style={{ color: theme.node.muted }} title={rangeLabel}>
            {label}
            <input
                type="number"
                min={min}
                max={max}
                step={step}
                aria-label={`${label}（${rangeLabel}）`}
                className={`${widthClass} rounded-md border bg-transparent px-1.5 py-0.5 text-xs tabular-nums outline-none`}
                style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                value={draft ?? String(value)}
                onFocus={() => {
                    focusedRef.current = true;
                }}
                onChange={(event) => {
                    setDraft(event.target.value);
                    const parsed = Number.parseFloat(event.target.value);
                    if (Number.isFinite(parsed)) onCommit(Math.min(max, Math.max(min, parsed)));
                }}
                onBlur={() => {
                    focusedRef.current = false;
                    setDraft(null);
                }}
                onKeyDown={(event) => {
                    if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                }}
            />
            <span className="tabular-nums" style={{ color: theme.node.faint }}>
                {rangeLabel}
            </span>
        </label>
    );
}

type SequenceClipEditorProps = {
    shot: SequenceShotClip;
    playheadSec: number | null;
    /** 片段编辑回写（变速/音量/淡入淡出/静音），面板走 withSequenceClipEdit。 */
    onPatch: (patch: Partial<SequenceClipEdit>) => void;
    /** 在播放头处分割（面板按 evaluateSplit 校验后走 withSequenceSplitAdded）。 */
    onSplit: () => void;
    /** 合并片段：清分割（withSequenceSplitsCleared）。 */
    onClearSplits: () => void;
    /** 分离/取消分离音频（withSequenceDetachedAudio）。 */
    onToggleDetach: () => void;
};

/**
 * 选中镜头编辑区（第四批 A 泳道）：变速（预设档+数字）/音量/淡入/淡出/静音、
 * 播放头分割与合并片段、分离音频。改动即时回写，数值范围标注与模型钳制一致；
 * 分割/分离条件不满足时明示原因，不静默。
 */
export function SequenceClipEditor({ shot, playheadSec, onPatch, onSplit, onClearSplits, onToggleDetach }: SequenceClipEditorProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const split = evaluateSplit(shot, playheadSec);
    const splitReasonKey =
        split.ok ? null : split.reason === "no-playhead" ? "splitNoPlayhead" : split.reason === "outside" ? "splitOutside" : split.reason === "too-close-edge" ? "splitTooClose" : "splitDuplicate";
    const isVideo = shot.productKind === "video";
    const btnClass = "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent";

    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-1.5" style={{ borderTop: `1px solid ${theme.toolbar.border}`, color: theme.node.text }}>
            <span className="flex items-center gap-1">
                <span className="text-[11px]" style={{ color: theme.node.muted }}>
                    {t("storyboard.timeline4a.speed")}
                </span>
                {SPEED_PRESETS.map((preset) => (
                    <button
                        key={preset}
                        type="button"
                        className="rounded-md px-1 py-0.5 text-[11px] tabular-nums transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={shot.speed === preset ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.toolbar.item }}
                        aria-pressed={shot.speed === preset}
                        onClick={() => onPatch({ speed: preset === 1 ? undefined : preset })}
                    >
                        {preset}×
                    </button>
                ))}
                <NumberField
                    label=""
                    rangeLabel={t("storyboard.timeline4a.speedRange")}
                    value={shot.speed}
                    min={SEQUENCE_CLIP_SPEED_MIN}
                    max={SEQUENCE_CLIP_SPEED_MAX}
                    step={0.05}
                    widthClass="w-14"
                    onCommit={(value) => onPatch({ speed: clampClipEditValue("speed", value) === 1 ? undefined : clampClipEditValue("speed", value) })}
                />
            </span>
            <span className="flex items-center gap-1.5">
                <NumberField
                    label={t("storyboard.timeline4a.volume")}
                    rangeLabel={t("storyboard.timeline4a.volumeRange")}
                    value={shot.volume}
                    min={0}
                    max={SEQUENCE_CLIP_VOLUME_MAX}
                    step={0.1}
                    widthClass="w-14"
                    onCommit={(value) => onPatch({ volume: clampClipEditValue("volume", value) === 1 ? undefined : clampClipEditValue("volume", value) })}
                />
                <input
                    type="range"
                    min={0}
                    max={SEQUENCE_CLIP_VOLUME_MAX}
                    step={0.05}
                    value={shot.volume}
                    aria-label={t("storyboard.timeline4a.volume")}
                    className="w-20 accent-current"
                    style={{ color: theme.toolbar.item }}
                    onChange={(event) => {
                        const value = clampClipEditValue("volume", Number.parseFloat(event.target.value));
                        onPatch({ volume: value === 1 ? undefined : value });
                    }}
                />
            </span>
            <NumberField
                label={t("storyboard.timeline4a.fadeIn")}
                rangeLabel={t("storyboard.timeline4a.fadeRange")}
                value={shot.fadeInSec}
                min={0}
                max={SEQUENCE_CLIP_FADE_MAX_SEC}
                step={0.1}
                widthClass="w-14"
                onCommit={(value) => onPatch({ fadeInSec: clampClipEditValue("fadeInSec", value) || undefined })}
            />
            <NumberField
                label={t("storyboard.timeline4a.fadeOut")}
                rangeLabel={t("storyboard.timeline4a.fadeRange")}
                value={shot.fadeOutSec}
                min={0}
                max={SEQUENCE_CLIP_FADE_MAX_SEC}
                step={0.1}
                widthClass="w-14"
                onCommit={(value) => onPatch({ fadeOutSec: clampClipEditValue("fadeOutSec", value) || undefined })}
            />
            <button type="button" className={btnClass} style={shot.muted ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.toolbar.item }} aria-pressed={shot.muted} onClick={() => onPatch({ muted: shot.muted ? undefined : true })}>
                {shot.muted ? <VolumeX className="size-3" /> : <Volume2 className="size-3" />}
                {shot.muted ? t("storyboard.timeline4a.muted") : t("storyboard.timeline4a.mute")}
            </button>
            <span className="flex items-center gap-1.5" style={{ borderLeft: `1px solid ${theme.toolbar.border}`, paddingLeft: 12 }}>
                <button type="button" className={btnClass} style={{ color: theme.toolbar.item }} disabled={!split.ok} title={split.ok ? t("storyboard.timeline4a.splitHint") : t(`storyboard.timeline4a.${splitReasonKey}`)} onClick={onSplit}>
                    <Scissors className="size-3" />
                    {t("storyboard.timeline4a.split")}
                </button>
                {splitReasonKey ? (
                    <span className="text-[11px]" style={{ color: theme.node.faint }}>
                        {t(`storyboard.timeline4a.${splitReasonKey}`)}
                    </span>
                ) : null}
                <span className="text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                    {t("storyboard.timeline4a.segments", { count: shot.segments.length })}
                </span>
                <button type="button" className={btnClass} style={{ color: theme.toolbar.item }} disabled={shot.segments.length <= 1} title={shot.segments.length <= 1 ? t("storyboard.timeline4a.mergeNone") : t("storyboard.timeline4a.mergeHint")} onClick={onClearSplits}>
                    <Merge className="size-3" />
                    {t("storyboard.timeline4a.mergeSegments")}
                </button>
            </span>
            <span className="flex items-center gap-1.5" style={{ borderLeft: `1px solid ${theme.toolbar.border}`, paddingLeft: 12 }}>
                <button
                    type="button"
                    className={btnClass}
                    style={shot.audioDetached ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.toolbar.item }}
                    disabled={!isVideo}
                    aria-pressed={shot.audioDetached}
                    title={!isVideo ? t(shot.productKind === "image" ? "storyboard.timeline4a.detachImageOnly" : "storyboard.timeline4a.detachNoProduct") : t("storyboard.timeline4a.detachHint")}
                    onClick={onToggleDetach}
                >
                    <AudioLines className="size-3" />
                    {shot.audioDetached ? t("storyboard.timeline4a.reattachAudio") : t("storyboard.timeline4a.detachAudio")}
                </button>
                {!isVideo ? (
                    <span className="text-[11px]" style={{ color: theme.node.faint }}>
                        {t(shot.productKind === "image" ? "storyboard.timeline4a.detachImageOnly" : "storyboard.timeline4a.detachNoProduct")}
                    </span>
                ) : null}
            </span>
        </div>
    );
}
