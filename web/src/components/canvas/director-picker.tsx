import { useMemo, useState } from "react";
import { ChevronDown, Clapperboard, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    buildDirectorPrompt,
    DIRECTOR_DIMENSIONS,
    DIRECTOR_PRESETS,
    getDirectorPreset,
    type DirectorDimension,
    type DirectorSelection,
} from "@/lib/canvas/director-presets";
import { useThemeStore } from "@/stores/use-theme-store";
import { StylePaletteEditor } from "./style-palette-editor";
import { StylePreview } from "./style-preview";

type DirectorPickerProps = {
    /** 当前勾选（受控，来自配置节点或风格节点的 metadata，两处同数据结构）。 */
    selections: DirectorSelection[];
    /** 勾选变化时回调：挂载方即时写回节点 metadata。 */
    onSelectionsChange: (selections: DirectorSelection[]) => void;
    /** 默认折叠（配置节点内嵌）；风格节点面上默认展开。 */
    defaultCollapsed?: boolean;
    /** 自建配色/调色分级（与勾选同路拼后缀）；不传则不渲染配色编辑区。 */
    palette?: string[];
    gradingId?: string;
    onPaletteChange?: (palette: string[]) => void;
    onGradingChange?: (gradingId: string | undefined) => void;
    upstreamImageUrl?: string;
};

/**
 * 电影导演选择器（D3）：由生成配置节点承载的内嵌区块，默认折叠。
 * 预设目录按维度（色板/构图/机位/光影/节奏）勾选与混搭，同维度后选覆盖先选（覆盖关系在预览区明示）；
 * 勾选只存结构化数据，生成定稿时才拼成提示词后缀。画幅只作为建议展示，本组件不改任何生成参数。
 */
export function DirectorPicker({ selections, onSelectionsChange, defaultCollapsed = true, palette, gradingId, onPaletteChange, onGradingChange, upstreamImageUrl }: DirectorPickerProps) {
    const { t, i18n } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [collapsed, setCollapsed] = useState(defaultCollapsed);
    const [query, setQuery] = useState("");

    const zh = i18n.language?.startsWith("zh") ?? true;
    const result = useMemo(() => buildDirectorPrompt(selections), [selections]);

    const flatButton = "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10";

    const togglePreset = (presetId: string) => {
        onSelectionsChange(
            selections.some((selection) => selection.presetId === presetId)
                ? selections.filter((selection) => selection.presetId !== presetId)
                : [...selections, { presetId, dimensions: [...DIRECTOR_DIMENSIONS] }],
        );
    };

    const toggleDimension = (presetId: string, dimension: DirectorDimension) => {
        onSelectionsChange(
            selections
                .map((selection) =>
                    selection.presetId === presetId
                        ? { ...selection, dimensions: selection.dimensions.includes(dimension) ? selection.dimensions.filter((item) => item !== dimension) : [...selection.dimensions, dimension] }
                        : selection,
                )
                .filter((selection) => selection.dimensions.length > 0),
        );
    };

    return (
        <div className="mt-2 border-t pt-2" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
            <button type="button" className="flex w-full items-center justify-between rounded-md px-1 py-0.5 text-left transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => setCollapsed((current) => !current)} aria-expanded={!collapsed}>
                <span className="flex items-center gap-1.5 text-xs font-medium">
                    <Clapperboard className="size-3.5" />
                    {t("director.title")}
                    {selections.length ? (
                        <span className="text-[11px] font-normal" style={{ color: theme.node.muted }}>
                            {selections.length}
                        </span>
                    ) : null}
                </span>
                <ChevronDown className={`size-3.5 transition ${collapsed ? "" : "rotate-180"}`} style={{ color: theme.node.muted }} />
            </button>

            {collapsed ? null : (
                <div className="thin-scrollbar mt-1 max-h-[28rem] overflow-y-auto pr-0.5">
                    <label className="mt-1 flex items-center gap-1.5 rounded-md border px-1.5 py-1" style={{ borderColor: theme.node.stroke }}>
                        <Search className="size-3.5 shrink-0" style={{ color: theme.node.muted }} />
                        <input
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder={t("director.searchPlaceholder")}
                            aria-label={t("director.searchPlaceholder")}
                            className="min-w-0 flex-1 bg-transparent text-[11px] outline-none"
                            onMouseDown={(event) => event.stopPropagation()}
                        />
                    </label>
                    <ul className="flex flex-col gap-1 pt-1">
                        {DIRECTOR_PRESETS.filter((preset) => {
                            const keyword = query.trim().toLowerCase();
                            if (!keyword) return true;
                            return [preset.name.zh, preset.name.en, preset.tagline.zh, preset.tagline.en, preset.id].some((text) => text.toLowerCase().includes(keyword));
                        }).map((preset) => {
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
                                    <div className="mt-1.5">
                                        <StylePreview preset={preset} />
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
                    {onPaletteChange && onGradingChange ? (
                        <StylePaletteEditor palette={palette || []} gradingId={gradingId} onPaletteChange={onPaletteChange} onGradingChange={onGradingChange} upstreamImageUrl={upstreamImageUrl} />
                    ) : null}
                </div>
            )}
        </div>
    );
}
