import { useMemo, useState } from "react";
import { Plus, RotateCcw, Trash2, Type } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import type { SequenceTextClip } from "@/lib/canvas/sequence-model";
import {
    createTextClip,
    removeTextClip,
    resolveTextAnimation,
    resolveTextFont,
    resolveTextPreset,
    sanitizeTextClipsForEditor,
    SEQUENCE_TEXT_ANIMATIONS,
    SEQUENCE_TEXT_FONTS,
    SEQUENCE_TEXT_KINDS,
    sortTextClips,
    textPresetsForKind,
    updateTextClip,
    type SequenceTextKind,
} from "@/lib/canvas/sequence-text-presets";
import { useThemeStore } from "@/stores/use-theme-store";

export type SequenceTextEditorProps = {
    /** 当前文本片段（film.textClips / edits.textClips）。 */
    clips: readonly SequenceTextClip[];
    /** 成片总时长（秒），新增片段起点钳制与范围提示用；0 = 未知。 */
    totalDurationSec: number;
    /** 唯一出口：已按落盘口径消毒（排序/取整/钳制）的完整片段表。 */
    onChange: (clips: SequenceTextClip[]) => void;
};

const newClipId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `text-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

/**
 * 时间线文本片段编辑器：列表（按开始时间排序）+ 四类新增 + 选中片段编辑
 * （文案 / 起止 / 预设 / 字体 / 动画 / 变换滑杆）+ 删除。
 * 所有变更经 sanitizeTextClipsForEditor（与落盘 withSequenceTextClips 同口径）
 * 后回调，挂载方直接把结果写回 edits 即可。未知预设/字体/动画 id 回落默认
 * 并在表单上方明示，不静默改写原 id（用户重新选择后才覆盖）。
 */
export function SequenceTextEditor({ clips, totalDurationSec, onChange }: SequenceTextEditorProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const sorted = useMemo(() => sortTextClips(clips), [clips]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const selected = sorted.find((clip) => clip.id === selectedId) || null;

    const emit = (next: readonly SequenceTextClip[]) => onChange(sanitizeTextClipsForEditor(next));
    const patchSelected = (patch: Partial<SequenceTextClip>) => {
        if (selected) emit(updateTextClip(clips, selected.id, patch));
    };

    const addClip = (kind: SequenceTextKind) => {
        const { preset } = resolveTextPreset(undefined, kind);
        const text = preset.lines ? preset.lines.map((line) => t(line.placeholderKey)).join("\n") : t(`timeline4b.defaultText.${kind}`);
        const lastEnd = sorted.reduce((max, clip) => Math.max(max, clip.startSec + clip.durationSec), 0);
        const clip = createTextClip(kind, { id: newClipId(), startSec: lastEnd, totalDurationSec, text });
        emit([...clips, clip]);
        setSelectedId(clip.id);
    };

    const inputStyle = {
        background: theme.toolbar.surface,
        color: theme.node.text,
        border: `1px solid ${theme.toolbar.surfaceBorder}`,
    } as const;
    const labelClass = "flex flex-col gap-1 text-[11px]";
    const fieldClass = "rounded-md px-2 py-1 text-xs outline-none";

    const presetInfo = selected ? resolveTextPreset(selected.presetId, selected.kind) : null;
    const fontInfo = selected ? resolveTextFont(selected.fontId) : null;
    const animationInfo = selected ? resolveTextAnimation(selected.animationId) : null;
    const transform = selected?.transform || {};

    const slider = (label: string, value: number, min: number, max: number, step: number, onValue: (value: number) => void) => (
        <label className={labelClass} style={{ color: theme.node.muted }}>
            <span className="flex justify-between">
                <span>{label}</span>
                <span className="tabular-nums" style={{ color: theme.node.text }}>
                    {value}
                </span>
            </span>
            <input type="range" min={min} max={max} step={step} value={value} onChange={(event) => onValue(Number(event.target.value))} />
        </label>
    );

    return (
        <div className="flex flex-col gap-2 text-xs" style={{ color: theme.node.text }}>
            <div className="flex items-center gap-1.5 font-medium">
                <Type size={13} />
                <span>{t("timeline4b.title")}</span>
                <span className="tabular-nums" style={{ color: theme.node.muted }}>
                    {sorted.length}
                </span>
            </div>

            {sorted.length === 0 ? (
                <div className="rounded-md px-2.5 py-2 leading-relaxed" style={{ border: `1px dashed ${theme.node.stroke}`, color: theme.node.muted }}>
                    <div className="font-medium" style={{ color: theme.node.text }}>
                        {t("timeline4b.empty")}
                    </div>
                    <div>{t("timeline4b.emptyHint")}</div>
                </div>
            ) : (
                <div className="flex max-h-44 flex-col gap-1 overflow-y-auto">
                    {sorted.map((clip) => (
                        <button
                            key={clip.id}
                            type="button"
                            onClick={() => setSelectedId(clip.id)}
                            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={clip.id === selectedId ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : undefined}
                        >
                            <span className="shrink-0 rounded px-1 py-0.5 text-[10px]" style={{ border: `1px solid ${theme.node.stroke}`, color: theme.node.muted }}>
                                {t(`timeline4b.kind.${clip.kind}`)}
                            </span>
                            <span className="min-w-0 flex-1 truncate">{clip.text.split("\n")[0] || t("timeline4b.textPlaceholder")}</span>
                            <span className="shrink-0 tabular-nums" style={{ color: theme.node.muted }}>
                                {t("timeline4b.range", { start: clip.startSec, end: Math.round((clip.startSec + clip.durationSec) * 10) / 10 })}
                            </span>
                        </button>
                    ))}
                </div>
            )}

            <div className="flex flex-wrap gap-1">
                {SEQUENCE_TEXT_KINDS.map((kind) => (
                    <button key={kind} type="button" onClick={() => addClip(kind)} className="flex items-center gap-1 rounded-md px-2 py-1 transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }}>
                        <Plus size={12} />
                        {t("timeline4b.add", { kind: t(`timeline4b.kind.${kind}`) })}
                    </button>
                ))}
            </div>

            {selected && presetInfo && fontInfo && animationInfo ? (
                <div className="flex flex-col gap-2 rounded-md px-2.5 py-2" style={{ border: `1px solid ${theme.node.stroke}` }}>
                    {(presetInfo.fellBack || fontInfo.fellBack || animationInfo.fellBack) && (
                        <div className="leading-relaxed" style={{ color: theme.error.text }}>
                            {[presetInfo.fellBack && t("timeline4b.presetFallback"), fontInfo.fellBack && t("timeline4b.fontFallback"), animationInfo.fellBack && t("timeline4b.animationFallback")].filter(Boolean).join("；")}
                        </div>
                    )}
                    <label className={labelClass} style={{ color: theme.node.muted }}>
                        {t("timeline4b.text")}
                        <textarea className={`${fieldClass} min-h-14 resize-y`} style={inputStyle} value={selected.text} placeholder={t("timeline4b.textPlaceholder")} onChange={(event) => patchSelected({ text: event.target.value })} />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                        <label className={labelClass} style={{ color: theme.node.muted }}>
                            {t("timeline4b.start")}
                            <input
                                type="number"
                                min={0}
                                step={0.1}
                                className={fieldClass}
                                style={inputStyle}
                                value={selected.startSec}
                                onChange={(event) => {
                                    const v = Number(event.target.value);
                                    if (Number.isFinite(v)) patchSelected({ startSec: Math.max(0, v) });
                                }}
                            />
                        </label>
                        <label className={labelClass} style={{ color: theme.node.muted }}>
                            {t("timeline4b.duration")}
                            <input
                                type="number"
                                min={0.1}
                                step={0.1}
                                className={fieldClass}
                                style={inputStyle}
                                value={selected.durationSec}
                                onChange={(event) => {
                                    const v = Number(event.target.value);
                                    if (Number.isFinite(v) && v > 0) patchSelected({ durationSec: v });
                                }}
                            />
                        </label>
                        <label className={labelClass} style={{ color: theme.node.muted }}>
                            {t("timeline4b.preset")}
                            <select className={fieldClass} style={inputStyle} value={presetInfo.preset.id} onChange={(event) => patchSelected({ presetId: event.target.value })}>
                                {textPresetsForKind(selected.kind).map((preset) => (
                                    <option key={preset.id} value={preset.id}>
                                        {t(`timeline4b.presetName.${preset.id}`)}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className={labelClass} style={{ color: theme.node.muted }}>
                            {t("timeline4b.animation")}
                            <select className={fieldClass} style={inputStyle} value={animationInfo.animation.id} onChange={(event) => patchSelected({ animationId: event.target.value })}>
                                {SEQUENCE_TEXT_ANIMATIONS.map((animation) => (
                                    <option key={animation.id} value={animation.id}>
                                        {t(`timeline4b.animationName.${animation.id}`)}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                    <label className={labelClass} style={{ color: theme.node.muted }}>
                        {t("timeline4b.font")}
                        <select className={fieldClass} style={inputStyle} value={fontInfo.font.id} onChange={(event) => patchSelected({ fontId: event.target.value })}>
                            {SEQUENCE_TEXT_FONTS.map((font) => (
                                <option key={font.id} value={font.id}>
                                    {t(`timeline4b.fontName.${font.id}`)} · {t(font.license === "OFL-1.1" ? "timeline4b.fontLicenseOfl" : "timeline4b.fontLicenseSystem")}
                                </option>
                            ))}
                        </select>
                        <span className="leading-relaxed">{t("timeline4b.fontFallbackNote")}</span>
                    </label>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                        {slider(t("timeline4b.transform.x"), transform.x ?? 0, -50, 50, 1, (v) => patchSelected({ transform: { ...transform, x: v } }))}
                        {slider(t("timeline4b.transform.y"), transform.y ?? 0, -50, 50, 1, (v) => patchSelected({ transform: { ...transform, y: v } }))}
                        {slider(t("timeline4b.transform.scale"), transform.scale ?? 1, 0.25, 4, 0.05, (v) => patchSelected({ transform: { ...transform, scale: v } }))}
                        {slider(t("timeline4b.transform.rotate"), transform.rotate ?? 0, -180, 180, 1, (v) => patchSelected({ transform: { ...transform, rotate: v } }))}
                    </div>
                    <div className="flex gap-1">
                        <button type="button" onClick={() => patchSelected({ transform: undefined })} className="flex items-center gap-1 rounded-md px-2 py-1 transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }}>
                            <RotateCcw size={12} />
                            {t("timeline4b.transform.reset")}
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                emit(removeTextClip(clips, selected.id));
                                setSelectedId(null);
                            }}
                            className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.error.text }}
                        >
                            <Trash2 size={12} />
                            {t("timeline4b.delete")}
                        </button>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
