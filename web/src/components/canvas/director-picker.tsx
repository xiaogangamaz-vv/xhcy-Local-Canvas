import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ChevronDown, Clapperboard, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    buildDirectorPrompt,
    DIRECTOR_DIMENSIONS,
    DIRECTOR_PRESETS,
    getDirectorPreset,
    type DirectorBuildResult,
    type DirectorDimension,
    type DirectorSelection,
} from "@/lib/canvas/director-presets";
import { useThemeStore } from "@/stores/use-theme-store";

type DirectorPickerProps = {
    /** 拼装结果变化时回调：集成方决定把 prompt 后缀拼到哪（提示词框/生成配置节点），画幅建议如何呈现。 */
    onChange?: (result: DirectorBuildResult) => void;
    /** 可选：覆盖浮层定位（默认右上；同屏与其他面板共存时由挂载方错开）。 */
    style?: CSSProperties;
};

/**
 * 电影导演选择器（D3）：预设目录按维度（色板/构图/机位/光影/节奏）勾选与混搭，
 * 同维度后选覆盖先选（覆盖关系在预览区明示），拼装结果经 onChange 交给集成方。
 * 画幅只作为建议展示，本组件不改任何生成参数。
 */
export function DirectorPicker({ onChange, style }: DirectorPickerProps) {
    const { t, i18n } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [collapsed, setCollapsed] = useState(false);
    const [selections, setSelections] = useState<DirectorSelection[]>([]);

    const zh = i18n.language?.startsWith("zh") ?? true;
    const result = useMemo(() => buildDirectorPrompt(selections), [selections]);

    useEffect(() => {
        onChange?.(result);
        // result 随 selections 变化；onChange 身份变化不重复回调。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [result]);

    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };
    const flatButton = "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10";

    const togglePreset = (presetId: string) => {
        setSelections((current) =>
            current.some((selection) => selection.presetId === presetId)
                ? current.filter((selection) => selection.presetId !== presetId)
                : [...current, { presetId, dimensions: [...DIRECTOR_DIMENSIONS] }],
        );
    };

    const toggleDimension = (presetId: string, dimension: DirectorDimension) => {
        setSelections((current) =>
            current
                .map((selection) =>
                    selection.presetId === presetId
                        ? { ...selection, dimensions: selection.dimensions.includes(dimension) ? selection.dimensions.filter((item) => item !== dimension) : [...selection.dimensions, dimension] }
                        : selection,
                )
                .filter((selection) => selection.dimensions.length > 0),
        );
    };

    if (collapsed) {
        return (
            <div className="absolute right-4 top-[76px] z-40" style={style} {...stop}>
                <button
                    type="button"
                    className="flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs shadow-lg backdrop-blur transition hover:opacity-80"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={() => setCollapsed(false)}
                    aria-label={t("director.expand")}
                >
                    <Clapperboard className="size-3.5" />
                    {t("director.title")}
                    <ChevronDown className="size-3.5" style={{ color: theme.node.muted }} />
                </button>
            </div>
        );
    }

    return (
        <div className="absolute right-4 top-[76px] z-40 flex max-h-[70vh] w-80 flex-col rounded-xl border shadow-xl backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, ...style }} {...stop}>
            <div className="flex items-center justify-between px-3 pb-1 pt-2.5">
                <span className="flex items-center gap-1.5 text-xs font-medium">
                    <Clapperboard className="size-3.5" />
                    {t("director.title")}
                </span>
                <button type="button" className={flatButton} onClick={() => setCollapsed(true)} aria-label={t("director.title")}>
                    <ChevronDown className="size-3.5 rotate-180" />
                </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
                <ul className="flex flex-col gap-1 pt-1">
                    {DIRECTOR_PRESETS.map((preset) => {
                        const selection = selections.find((item) => item.presetId === preset.id);
                        return (
                            <li key={preset.id} className="rounded-lg border px-2 py-1.5" style={{ borderColor: selection ? theme.node.activeStroke : theme.node.stroke }}>
                                <div className="flex items-start justify-between gap-2">
                                    <button type="button" className="min-w-0 text-left" onClick={() => togglePreset(preset.id)}>
                                        <span className="block truncate text-xs font-medium">{zh ? preset.name.zh : preset.name.en}</span>
                                        <span className="block text-[11px] leading-snug" style={{ color: theme.node.muted }}>
                                            {zh ? preset.tagline.zh : preset.tagline.en}
                                        </span>
                                    </button>
                                    {selection ? (
                                        <button type="button" className={flatButton} aria-label={t("director.remove")} onClick={() => togglePreset(preset.id)}>
                                            <X className="size-3.5" />
                                        </button>
                                    ) : null}
                                </div>
                                <div className="mt-1 flex gap-0.5" aria-hidden>
                                    {preset.palette.map((color) => (
                                        <span key={color} className="h-2.5 flex-1 rounded-sm" style={{ background: color }} />
                                    ))}
                                </div>
                                {selection ? (
                                    <div className="mt-1.5 flex flex-wrap gap-1">
                                        {DIRECTOR_DIMENSIONS.map((dimension) => {
                                            const active = selection.dimensions.includes(dimension);
                                            return (
                                                <button
                                                    key={dimension}
                                                    type="button"
                                                    className="rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                                                    style={active ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : { color: theme.node.muted }}
                                                    onClick={() => toggleDimension(preset.id, dimension)}
                                                >
                                                    {t(`director.dimension.${dimension}`)}
                                                </button>
                                            );
                                        })}
                                    </div>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>

                {selections.length ? (
                    <div className="mt-2 flex flex-col gap-1.5 border-t pt-2" style={{ borderColor: theme.node.stroke }}>
                        <span className="text-[11px]" style={{ color: theme.node.muted }}>
                            {t("director.promptPreview")}
                        </span>
                        <p className="text-[11px] leading-relaxed">{zh ? result.promptZh : result.promptEn}</p>
                        {result.palette.length ? (
                            <div>
                                <span className="text-[11px]" style={{ color: theme.node.muted }}>
                                    {t("director.palette")}
                                </span>
                                <div className="mt-0.5 flex gap-0.5" aria-hidden>
                                    {result.palette.map((color) => (
                                        <span key={color} className="h-2.5 flex-1 rounded-sm" style={{ background: color }} />
                                    ))}
                                </div>
                            </div>
                        ) : null}
                        {result.overridden.map((item) => (
                            <p key={`${item.dimension}-${item.toPresetId}`} className="text-[11px]" style={{ color: theme.node.muted }}>
                                {t("director.overridden", {
                                    dimension: t(`director.dimension.${item.dimension}`),
                                    from: (zh ? getDirectorPreset(item.fromPresetId)?.name.zh : getDirectorPreset(item.fromPresetId)?.name.en) ?? item.fromPresetId,
                                    to: (zh ? getDirectorPreset(item.toPresetId)?.name.zh : getDirectorPreset(item.toPresetId)?.name.en) ?? item.toPresetId,
                                })}
                            </p>
                        ))}
                        {result.aspectHints.map((hint) => (
                            <p key={hint.presetId} className="text-[11px]" style={{ color: theme.node.muted }}>
                                {t("director.aspectHint", { ratio: hint.aspectRatio, name: (zh ? getDirectorPreset(hint.presetId)?.name.zh : getDirectorPreset(hint.presetId)?.name.en) ?? hint.presetId })}
                            </p>
                        ))}
                        <p className="text-[11px]" style={{ color: theme.node.faint }}>
                            {t("director.suggestionNote")}
                        </p>
                    </div>
                ) : (
                    <p className="px-1 pt-2 text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                        {t("director.empty")}
                    </p>
                )}
            </div>
        </div>
    );
}
