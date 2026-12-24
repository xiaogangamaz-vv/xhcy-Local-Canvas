import { type ReactNode, useState } from "react";
import { ChevronDown } from "lucide-react";
import { ConfigProvider, Switch } from "antd";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { computeMediaSize, extremeMediaRatioOptions, inferMediaRatio, inferMediaScale, mediaRatioOptions, mediaScaleOptions, readMediaDimensions } from "@/lib/media-size";
import { GROK_IMAGINE_EXACT_SIZES, GROK_IMAGINE_IMAGE_MODEL_ID, imageRatioSupport, isLayerDecompositionModel, isPlatformImageChannel, isSeedreamV5SizeTierModel, LAYER_DECOMPOSITION_SIZE_TIERS, platformDeclaredQualityValues, platformDeclaresBackground, platformFixedImageSizes, platformImageModelNote, platformImageSizeIssue } from "@/services/api/image-platform-compat";
import { resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import { GENERATION_COUNT_MAX } from "@/lib/canvas/generation-count";

const qualityOptions = [
    { value: "auto", labelKey: "auto" },
    { value: "low", labelKey: "low" },
    { value: "medium", labelKey: "medium" },
    { value: "high", labelKey: "high" },
    { value: "xhigh", labelKey: "xhigh" },
    { value: "max", labelKey: "max" },
];
const DIMENSION_STEP = 16;

export const imageQualityOptions = qualityOptions.map((item) => ({ value: item.value, get label() { return i18n.t(`settingsPanels.common.${item.labelKey}`); } }));
export const imageAspectOptions = mediaRatioOptions.map((item) => ({ value: item.value, label: item.value === "auto" ? i18n.t("settingsPanels.common.auto") : item.value }));
export const imageScaleOptions = mediaScaleOptions.map((value) => ({ value, label: value === "auto" ? i18n.t("settingsPanels.common.auto") : value }));

type ImageSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (key: "quality" | "size" | "count" | "background" | "seed" | "negativePrompt" | "layerSizeTier", value: string) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    className?: string;
    maxCount?: number;
    quickCount?: number;
    /** 宿主已提供背景语义档（保留/透明）时隐藏面板内透明开关，避免同一 config.background 两个控件。 */
    hideBackgroundSwitch?: boolean;
    /** reference：画布节点参数弹层按用户参考图排版（模型+分辨率双下拉 / 画质下拉 / 比例单行条）。 */
    layout?: "default" | "reference";
    /** reference 排版第一行左列的模型选择器（由宿主注入）；缺省时该行只出分辨率。 */
    modelPicker?: ReactNode;
};

export function ImageSettingsPanel({ config, onConfigChange, theme, showTitle = true, className = "w-[320px] space-y-4 rounded-2xl px-1 py-0.5", maxCount = GENERATION_COUNT_MAX, quickCount, hideBackgroundSwitch = false, layout = "default", modelPicker }: ImageSettingsPanelProps) {
    const { t } = useTranslation();
    const [snapDimensionToStep, setSnapDimensionToStep] = useState(true);
    const [moreOpen, setMoreOpen] = useState(false);
    const quality = config.quality || "auto";
    // 平台渠道下 quality 按当前模型的平台声明值域呈现：只有声明了扩展值域的模型才出现
    // xhigh / max；未声明 quality 的平台模型只剩 auto（不设置）——选了也不会下发，不摆假控件。
    // 非平台渠道维持全部选项不变。
    const requestConfig = resolveModelRequestConfig(config, config.model || config.imageModel);
    const isPlatform = isPlatformImageChannel(requestConfig.baseUrl);
    const platformQualityValues = isPlatform ? platformDeclaredQualityValues(requestConfig.model) : undefined;
    // 平台模型明示（文案口径、入口未接/付费未验）：只出说明文字，不摆假控件。
    const modelNote = isPlatform ? platformImageModelNote(requestConfig.model) : undefined;
    // grok 平台渠道只支持五组精确分辨率（文案口径）、固定框四模型只支持登记的固定尺寸：
    // 尺寸区换成合法框直选，通用 W/H/档位/比例控件隐藏，避免选出必被发送前拦截的尺寸。
    const isGrokExactSize = isPlatform && requestConfig.model === GROK_IMAGINE_IMAGE_MODEL_ID;
    const fixedSizes = isPlatform ? platformFixedImageSizes(requestConfig.model) : undefined;
    const exactSizes: readonly string[] | undefined = isGrokExactSize ? GROK_IMAGINE_EXACT_SIZES : fixedSizes;
    // seedream-v5-flash 档位文案 1K/1.5K/2K：隐藏 4K 档（1.5K 入口未接见明示）；
    // seedream-v5-pro 平台登记长边 ≤4096，4K 档放行、不隐藏。
    const visibleScaleOptions = isPlatform && isSeedreamV5SizeTierModel(requestConfig.model) ? mediaScaleOptions.filter((value) => value !== "4k") : mediaScaleOptions;
    const visibleQualityOptions = platformQualityValues ? qualityOptions.filter((item) => item.value === "auto" || platformQualityValues.includes(item.value)) : qualityOptions;
    const count = Math.max(1, Math.min(maxCount, Math.floor(Math.abs(Number(config.count)) || 1)));
    // 快选胶囊与数字输入同上限（批2 P36）：快选铺到 maxCount-1，最后一格是数字输入。
    const effectiveQuickCount = Math.min(quickCount ?? maxCount - 1, maxCount);
    const activeSize = config.size || "auto";
    const transparentBackground = config.background === "transparent";
    const selectedScale = inferMediaScale(activeSize);
    const selectedRatio = inferMediaRatio(activeSize);
    const dimensions = readMediaDimensions(activeSize, selectedScale, selectedRatio);
    const applySize = (scale: string, ratio: string) => onConfigChange("size", computeMediaSize(scale, ratio));
    const selectScale = (scale: string) => applySize(scale, selectedRatio === "auto" ? "1:1" : selectedRatio);
    const selectRatio = (ratio: string) => applySize(selectedScale, ratio);
    // 平台像素门禁（seedream-v5.5 总像素下限 / seedream-v5-flash 长边上限等）：
    // 必报组合在面板直接禁用并带原因，不让选到平台才 400；与发送前预检同一口径。
    const sizeIssueFor = (candidate: string) => (isPlatform ? platformImageSizeIssue(requestConfig.model, candidate) : undefined);
    const currentSizeIssue = sizeIssueFor(activeSize);
    const ratioSizeIssue = (ratio: string) => (ratio === "auto" ? undefined : sizeIssueFor(computeMediaSize(selectedScale, ratio)));
    const scaleSizeIssue = (scale: string) => (scale === "auto" ? undefined : sizeIssueFor(computeMediaSize(scale, selectedRatio === "auto" ? "1:1" : selectedRatio)));
    const updateDimension = (key: "width" | "height", value: number | null) => {
        const next = Math.max(1, Math.floor(value || dimensions[key] || 1024));
        const width = key === "width" ? next : dimensions.width;
        const height = key === "height" ? next : dimensions.height;
        onConfigChange("size", `${alignDimension(width, snapDimensionToStep)}x${alignDimension(height, snapDimensionToStep)}`);
    };

    if (layout === "reference") {
        const ratioOrder = ["9:16", "3:4", "1:1", "4:3", "16:9", "2:3", "3:2", "21:9", "9:21", "4:5", "5:4", "auto"];
        const orderedRatios = ratioOrder.map((value) => mediaRatioOptions.find((item) => item.value === value)).filter((item): item is (typeof mediaRatioOptions)[number] => Boolean(item));
        return (
            <ImageSettingsTheme theme={theme}>
                <div className="space-y-6" style={{ color: theme.node.text }} onMouseDown={(event) => { event.stopPropagation(); if (event.target instanceof HTMLInputElement) return; if (document.activeElement instanceof HTMLInputElement && event.currentTarget.contains(document.activeElement)) document.activeElement.blur(); }}>
                    {modelNote ? <div className="rounded-xl border px-3 py-2 text-xs leading-relaxed" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>{t(modelNote.key, { defaultValue: modelNote.defaultText })}</div> : null}
                    <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>{modelPicker ? t("settingsPanels.image.modelAndResolution", { defaultValue: "模型与分辨率" }) : t("settingsPanels.image.resolution")}</SettingTitle>
                        <div className="grid grid-cols-2 gap-3">
                            {modelPicker}
                            {exactSizes ? (
                                <RefSelect theme={theme} value={activeSize} onChange={(value) => onConfigChange("size", value)} options={[...exactSizes.map((value) => ({ value, label: value })), { value: "auto", label: t("settingsPanels.common.auto") }]} />
                            ) : (
                                <RefSelect theme={theme} value={selectedScale} onChange={selectScale} options={visibleScaleOptions.map((value) => { const issue = scaleSizeIssue(value); return { value, label: value === "auto" ? t("settingsPanels.common.auto") : value.toUpperCase(), disabled: Boolean(issue), title: issue }; })} />
                            )}
                        </div>
                    </div>
                    <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.quality")}</SettingTitle>
                        <div className="w-[calc(50%-6px)]">
                            <RefSelect theme={theme} value={quality} onChange={(value) => onConfigChange("quality", value)} options={visibleQualityOptions.map((item) => ({ value: item.value, label: t(`settingsPanels.common.${item.labelKey}`) }))} />
                        </div>
                    </div>
                    {exactSizes && currentSizeIssue ? <div className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>{currentSizeIssue}</div> : null}
                    {!exactSizes ? (
                        <div className="space-y-2.5">
                            <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.aspectRatio")}</SettingTitle>
                            <div className="flex rounded-2xl p-1.5" style={{ background: theme.node.fill }}>
                                {orderedRatios.map((item) => {
                                    const selected = selectedRatio === item.value;
                                    const issue = ratioSizeIssue(item.value);
                                    return (
                                        <button key={item.value} type="button" aria-pressed={selected} disabled={Boolean(issue)} title={issue} className="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl px-0.5 py-2 transition enabled:cursor-pointer enabled:hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40" style={{ background: selected ? theme.toolbar.activeBg : "transparent", color: selected ? theme.node.text : theme.node.muted }} onMouseDown={(event) => event.stopPropagation()} onClick={() => selectRatio(item.value)}>
                                            {item.value === "auto" ? <span className="grid h-5 place-items-center text-[10px] leading-none">{t("settingsPanels.common.auto")}</span> : <AspectIcon width={item.width} height={item.height} color={selected ? theme.node.text : theme.node.muted} small />}
                                            <span className="text-[11px] leading-none">{item.value === "auto" ? "" : item.value}</span>
                                        </button>
                                    );
                                })}
                            </div>
                            {currentSizeIssue ? <div className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>{currentSizeIssue}</div> : null}
                        </div>
                    ) : null}
                    <div>
                        <button type="button" aria-expanded={moreOpen} className="flex cursor-pointer items-center gap-1 text-[13px] font-semibold transition hover:opacity-80" style={{ color: theme.node.muted }} onMouseDown={(event) => event.stopPropagation()} onClick={() => setMoreOpen((open) => !open)}>
                            {t("settingsPanels.image.moreParams", { defaultValue: "更多参数" })}
                            <ChevronDown className={`size-3.5 transition-transform ${moreOpen ? "rotate-180" : ""}`} />
                        </button>
                        {moreOpen ? (
                            <div className="mt-4 space-y-5">
                                {isPlatform && isLayerDecompositionModel(requestConfig.model) ? (
                                    <div className="space-y-2.5">
                                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.layerSizeTier", { defaultValue: "图层分离尺寸档位" })}</SettingTitle>
                                        <div className="w-[calc(50%-6px)]"><RefSelect theme={theme} value={config.layerSizeTier || "auto"} onChange={(value) => onConfigChange("layerSizeTier", value)} options={LAYER_DECOMPOSITION_SIZE_TIERS.map((value) => ({ value, label: value === "auto" ? t("settingsPanels.common.auto") : value }))} /></div>
                                    </div>
                                ) : null}
                                {!exactSizes ? (
                                    <div className="space-y-2.5">
                                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.extremeAspectRatio", { defaultValue: "极端比例" })}</SettingTitle>
                                        <div className="flex w-[calc(50%-6px)] rounded-2xl p-1.5" style={{ background: theme.node.fill }}>
                                            {extremeMediaRatioOptions.map((item) => {
                                                const support = imageRatioSupport({ model: requestConfig.model, baseUrl: requestConfig.baseUrl, apiFormat: requestConfig.apiFormat, ratio: item.value });
                                                const selected = selectedRatio === item.value;
                                                return (
                                                    <button key={item.value} type="button" disabled={!support.supported} title={support.supported ? item.value : support.message} className="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl px-0.5 py-2 transition enabled:cursor-pointer enabled:hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40" style={{ background: selected ? theme.toolbar.activeBg : "transparent", color: selected ? theme.node.text : theme.node.muted }} onMouseDown={(event) => event.stopPropagation()} onClick={() => onConfigChange("size", item.value)}>
                                                        <AspectIcon width={item.width} height={item.height} color={selected ? theme.node.text : theme.node.muted} small />
                                                        <span className="text-[11px] leading-none">{item.value}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                        <div className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>{imageRatioSupport({ model: requestConfig.model, baseUrl: requestConfig.baseUrl, apiFormat: requestConfig.apiFormat, ratio: "1:4" }).supported ? t("settingsPanels.image.extremeAspectHint", { defaultValue: "当前模型放行极端比例，尺寸按比例下发（分辨率档不适用）。" }) : t("settingsPanels.image.extremeAspectBlockedHint", { defaultValue: "当前模型不支持极端比例，已禁用；平台仅 nano-banana-2 / gemini-nano-banana-2.1 / gemini-nano-banana-3（自定义比例）放行，Gemini 直连渠道亦可。" })}</div>
                                    </div>
                                ) : null}
                                {!exactSizes ? (
                                <div className="space-y-2.5">
                                    <div className="flex items-center justify-between gap-3">
                                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.size")}</SettingTitle>
                                        <div className="flex items-center gap-2"><span className="text-xs font-medium" style={{ color: theme.node.muted }}>{t("settingsPanels.image.align16")}</span><span title={t("settingsPanels.image.align16Hint")} onMouseDown={(event) => event.stopPropagation()}><Switch size="small" checked={snapDimensionToStep} onChange={setSnapDimensionToStep} /></span></div>
                                    </div>
                                    <div className="grid w-[calc(50%-6px)] grid-cols-[1fr_auto_1fr] items-center gap-2.5">
                                        <DimensionInput prefix="W" value={dimensions.width} disabled={selectedRatio === "auto"} theme={theme} alignToStep={snapDimensionToStep} onChange={(value) => updateDimension("width", value)} />
                                        <span className="text-lg opacity-45">↔</span>
                                        <DimensionInput prefix="H" value={dimensions.height} disabled={selectedRatio === "auto"} theme={theme} alignToStep={snapDimensionToStep} onChange={(value) => updateDimension("height", value)} />
                                    </div>
                                </div>
                                ) : null}
                                <div className="grid grid-cols-2 gap-3">
                                    <div className="space-y-2.5">
                                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.count")}</SettingTitle>
                                        <RefSelect theme={theme} value={String(count)} onChange={(value) => onConfigChange("count", value)} options={Array.from({ length: maxCount }, (_, index) => index + 1).map((value) => ({ value: String(value), label: t("settingsPanels.image.images", { count: value }) }))} />
                                    </div>
                                    <div className="space-y-2.5">
                                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.seed")}</SettingTitle>
                                        <SeedInput value={config.seed || ""} placeholder={t("settingsPanels.image.seedPlaceholder")} theme={theme} onChange={(value) => onConfigChange("seed", value)} />
                                    </div>
                                </div>
                                <div className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>{t("settingsPanels.image.seedHint")}</div>
                                <div className="space-y-2.5">
                                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.negativePrompt")}</SettingTitle>
                                    <TextCommitInput value={config.negativePrompt || ""} placeholder={t("settingsPanels.image.negativePromptPlaceholder")} theme={theme} onChange={(value) => onConfigChange("negativePrompt", value)} />
                                    <div className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>{t("settingsPanels.image.negativePromptHint")}</div>
                                </div>
                            </div>
                        ) : null}
                    </div>
                </div>
            </ImageSettingsTheme>
        );
    }

    return (
        <ImageSettingsTheme theme={theme}>
            <div
                className={className}
                style={{ color: theme.node.text }}
                onMouseDown={(event) => {
                    event.stopPropagation();
                    if (event.target instanceof HTMLInputElement) return;
                    if (document.activeElement instanceof HTMLInputElement && event.currentTarget.contains(document.activeElement)) document.activeElement.blur();
                }}
            >
                {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.image.title")}</div> : null}
                {modelNote ? (
                    <div className="rounded-xl border px-3 py-2 text-xs leading-relaxed" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                        {t(modelNote.key, { defaultValue: modelNote.defaultText })}
                    </div>
                ) : null}
                {isPlatform && isLayerDecompositionModel(requestConfig.model) ? (
                    <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.layerSizeTier", { defaultValue: "图层分离尺寸档位" })}</SettingTitle>
                        <div className="grid grid-cols-4 gap-2.5">
                            {LAYER_DECOMPOSITION_SIZE_TIERS.map((value) => (
                                <OptionPill key={value} selected={(config.layerSizeTier || "auto") === value} theme={theme} onClick={() => onConfigChange("layerSizeTier", value)}>
                                    {value === "auto" ? t("settingsPanels.common.auto") : value}
                                </OptionPill>
                            ))}
                        </div>
                    </div>
                ) : null}
                <div className="space-y-2.5">
                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.quality")}</SettingTitle>
                    <div className="grid grid-cols-3 gap-2.5">
                        {visibleQualityOptions.map((item) => (
                            <OptionPill key={item.value} selected={quality === item.value} theme={theme} onClick={() => onConfigChange("quality", item.value)}>
                                {t(`settingsPanels.common.${item.labelKey}`)}
                            </OptionPill>
                        ))}
                    </div>
                </div>
                {exactSizes ? (
                    <div className="space-y-2.5">
                        <SettingTitle color={theme.node.muted}>{isGrokExactSize ? t("settingsPanels.image.exactSize", { defaultValue: "精确分辨率（文案口径）" }) : t("settingsPanels.image.fixedSize", { defaultValue: "固定尺寸（平台登记）" })}</SettingTitle>
                        <div className="grid grid-cols-3 gap-2.5">
                            {exactSizes.map((value) => (
                                <OptionPill key={value} selected={activeSize === value} theme={theme} onClick={() => onConfigChange("size", value)}>
                                    {value}
                                </OptionPill>
                            ))}
                            <OptionPill selected={activeSize === "auto"} theme={theme} onClick={() => onConfigChange("size", "auto")}>
                                {t("settingsPanels.common.auto")}
                            </OptionPill>
                        </div>
                        {currentSizeIssue ? <div className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>{currentSizeIssue}</div> : null}
                    </div>
                ) : (
                    <>
                <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.size")}</SettingTitle>
                        <div className="flex items-center gap-2">
                            <span className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                {t("settingsPanels.image.align16")}
                            </span>
                            <span title={t("settingsPanels.image.align16Hint")} onMouseDown={(event) => event.stopPropagation()}>
                                <Switch size="small" checked={snapDimensionToStep} onChange={setSnapDimensionToStep} />
                            </span>
                        </div>
                    </div>
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5">
                        <DimensionInput prefix="W" value={dimensions.width} disabled={selectedRatio === "auto"} theme={theme} alignToStep={snapDimensionToStep} onChange={(value) => updateDimension("width", value)} />
                        <span className="text-lg opacity-45">↔</span>
                        <DimensionInput prefix="H" value={dimensions.height} disabled={selectedRatio === "auto"} theme={theme} alignToStep={snapDimensionToStep} onChange={(value) => updateDimension("height", value)} />
                    </div>
                </div>
                <div className="space-y-2.5">
                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.resolution")}</SettingTitle>
                    <div className="grid grid-cols-4 gap-2.5">
                        {visibleScaleOptions.map((value) => {
                            const issue = scaleSizeIssue(value);
                            return (
                                <OptionPill key={value} selected={selectedScale === value} disabled={Boolean(issue)} title={issue} theme={theme} onClick={() => selectScale(value)}>
                                    {value === "auto" ? t("settingsPanels.common.auto") : value}
                                </OptionPill>
                            );
                        })}
                    </div>
                </div>
                <div className="space-y-2.5">
                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.aspectRatio")}</SettingTitle>
                    <div className="grid grid-cols-4 gap-2.5">
                        {mediaRatioOptions.map((item) => {
                            const issue = ratioSizeIssue(item.value);
                            return (
                                <button
                                    key={item.value}
                                    type="button"
                                    disabled={Boolean(issue)}
                                    title={issue}
                                    className="flex h-[72px] flex-col items-center justify-center gap-1.5 rounded-xl border bg-transparent text-sm transition enabled:cursor-pointer enabled:hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
                                    style={{ borderColor: selectedRatio === item.value ? theme.node.text : theme.node.stroke, background: "transparent", color: theme.node.text }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={() => selectRatio(item.value)}
                                >
                                    <AspectIcon width={item.width} height={item.height} color={theme.node.text} />
                                    <span>{item.value === "auto" ? t("settingsPanels.common.auto") : item.value}</span>
                                </button>
                            );
                        })}
                    </div>
                    {currentSizeIssue ? <div className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>{currentSizeIssue}</div> : null}
                </div>
                <div className="space-y-2.5">
                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.extremeAspectRatio", { defaultValue: "极端比例" })}</SettingTitle>
                    <div className="grid grid-cols-4 gap-2.5">
                        {extremeMediaRatioOptions.map((item) => {
                            const support = imageRatioSupport({ model: requestConfig.model, baseUrl: requestConfig.baseUrl, apiFormat: requestConfig.apiFormat, ratio: item.value });
                            return (
                                <button
                                    key={item.value}
                                    type="button"
                                    disabled={!support.supported}
                                    title={support.supported ? item.value : support.message}
                                    className="flex h-[72px] flex-col items-center justify-center gap-1.5 rounded-xl border bg-transparent text-sm transition enabled:cursor-pointer enabled:hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
                                    style={{ borderColor: selectedRatio === item.value ? theme.node.text : theme.node.stroke, background: "transparent", color: theme.node.text }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={() => onConfigChange("size", item.value)}
                                >
                                    <AspectIcon width={item.width} height={item.height} color={theme.node.text} />
                                    <span>{item.value}</span>
                                </button>
                            );
                        })}
                    </div>
                    <div className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                        {imageRatioSupport({ model: requestConfig.model, baseUrl: requestConfig.baseUrl, apiFormat: requestConfig.apiFormat, ratio: "1:4" }).supported
                            ? t("settingsPanels.image.extremeAspectHint", { defaultValue: "当前模型放行极端比例，尺寸按比例下发（分辨率档不适用）。" })
                            : t("settingsPanels.image.extremeAspectBlockedHint", { defaultValue: "当前模型不支持极端比例，已禁用；平台仅 nano-banana-2 / gemini-nano-banana-2.1 / gemini-nano-banana-3（自定义比例）放行，Gemini 直连渠道亦可。" })}
                    </div>
                </div>
                    </>
                )}
                {hideBackgroundSwitch ? null : (
                <div className="flex items-center justify-between gap-3">
                    <div className="space-y-0.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.transparent")}</SettingTitle>
                        <div className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                            {t("settingsPanels.image.transparentHint")}
                            {isPlatformImageChannel(requestConfig.baseUrl) && !platformDeclaresBackground(requestConfig.model)
                                ? t("settingsPanels.image.transparentUndeclaredHint", { defaultValue: "当前平台模型未声明透明底参数，开启也不会下发，结果不是透明图；请换已声明模型（如 seedream-v5.5 / gemini-nano-banana-3 / gpt-image 已声明型号）。真透明以结果 alpha 检查为准，付费实测前不宣称通过。" })
                                : null}
                        </div>
                    </div>
                    <span onMouseDown={(event) => event.stopPropagation()}>
                        <Switch size="small" checked={transparentBackground} onChange={(checked) => onConfigChange("background", checked ? "transparent" : "")} />
                    </span>
                </div>
                )}
                <div className="space-y-2.5">
                    <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.count")}</SettingTitle>
                    <div className="grid grid-cols-4 gap-2.5">
                        {Array.from({ length: effectiveQuickCount }, (_, index) => index + 1).map((value) => (
                            <OptionPill key={value} selected={count === value} theme={theme} onClick={() => onConfigChange("count", String(value))}>
                                {t("settingsPanels.image.images", { count: value })}
                            </OptionPill>
                        ))}
                        <CountInput value={count} max={maxCount} theme={theme} onChange={(value) => onConfigChange("count", String(value || 1))} />
                    </div>
                </div>
                <div className="space-y-2.5">
                    <div className="space-y-0.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.seed")}</SettingTitle>
                        <div className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                            {t("settingsPanels.image.seedHint")}
                        </div>
                    </div>
                    <SeedInput value={config.seed || ""} placeholder={t("settingsPanels.image.seedPlaceholder")} theme={theme} onChange={(value) => onConfigChange("seed", value)} />
                </div>
                <div className="space-y-2.5">
                    <div className="space-y-0.5">
                        <SettingTitle color={theme.node.muted}>{t("settingsPanels.image.negativePrompt")}</SettingTitle>
                        <div className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                            {t("settingsPanels.image.negativePromptHint")}
                        </div>
                    </div>
                    <TextCommitInput value={config.negativePrompt || ""} placeholder={t("settingsPanels.image.negativePromptPlaceholder")} theme={theme} onChange={(value) => onConfigChange("negativePrompt", value)} />
                </div>
            </div>
        </ImageSettingsTheme>
    );
}

export function ImageSettingsTheme({ theme, children }: { theme: CanvasTheme; children: ReactNode }) {
    return (
        <ConfigProvider
            theme={{
                token: { colorBgContainer: theme.toolbar.panel, colorBgElevated: theme.toolbar.panel, colorBorder: theme.node.stroke, colorPrimary: theme.node.activeStroke, colorText: theme.node.text, colorTextLightSolid: theme.node.panel },
                components: {
                    Button: { defaultBg: theme.toolbar.panel, defaultBorderColor: theme.node.stroke, defaultColor: theme.node.text },
                    Slider: { railBg: theme.node.stroke, railHoverBg: theme.node.stroke, trackBg: theme.node.activeStroke, handleColor: theme.node.text, handleActiveColor: theme.node.text },
                },
            }}
        >
            {children}
        </ConfigProvider>
    );
}

export function imageQualityLabel(value: string) {
    return qualityOptions.some((item) => item.value === value) ? i18n.t(`settingsPanels.common.${value}`) : value;
}

export function imageSizeLabel(size: string) {
    const scale = inferMediaScale(size);
    const ratio = inferMediaRatio(size);
    if (ratio === "auto" || size === "auto") return i18n.t("settingsPanels.common.auto");
    if (scale === "auto") return ratio;
    return `${scale} · ${ratio}`;
}

function OptionPill({ selected, theme, onClick, children, disabled = false, title }: { selected: boolean; theme: CanvasTheme; onClick: () => void; children: ReactNode; disabled?: boolean; title?: string }) {
    return (
        <button
            type="button"
            disabled={disabled}
            title={title}
            className="h-9 rounded-full border px-2 text-sm transition enabled:cursor-pointer enabled:hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
            style={{ background: "transparent", borderColor: selected ? theme.node.text : theme.node.stroke, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={onClick}
        >
            {children}
        </button>
    );
}

function DimensionInput({ prefix, value, disabled, theme, alignToStep, onChange }: { prefix: string; value: number; disabled: boolean; theme: CanvasTheme; alignToStep: boolean; onChange: (value: number | null) => void }) {
    const commit = (input: HTMLInputElement) => {
        const next = alignDimension(Math.max(1, Math.floor(Number(input.value) || value || 1024)), alignToStep);
        input.value = String(next);
        onChange(next);
    };

    return (
        <label className="flex h-9 overflow-hidden rounded-xl text-sm" style={{ background: theme.node.fill, color: theme.node.text, opacity: disabled ? 0.55 : 1 }}>
            <span className="grid w-9 place-items-center" style={{ color: theme.node.muted }}>
                {prefix}
            </span>
            <input
                type="number"
                min={1}
                disabled={disabled}
                className="min-w-0 flex-1 bg-transparent px-2 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                defaultValue={value || ""}
                key={`${prefix}-${value}`}
                onBlur={(event) => commit(event.currentTarget)}
                onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                }}
                onMouseDown={(event) => event.stopPropagation()}
            />
        </label>
    );
}

export function SeedInput({ value, placeholder, theme, onChange }: { value: string; placeholder: string; theme: CanvasTheme; onChange: (value: string) => void }) {
    const commit = (input: HTMLInputElement) => {
        const text = input.value.trim();
        // 只收整数或空：非法输入回退为当前已存值，不把无法下发的 seed 静默存下。
        if (text && !/^-?\d+$/.test(text)) {
            input.value = value;
            return;
        }
        if (text !== value) onChange(text);
    };

    return (
        <label className="flex h-9 overflow-hidden rounded-xl text-sm" style={{ background: theme.node.fill, color: theme.node.text }}>
            <input
                type="text"
                inputMode="numeric"
                className="min-w-0 flex-1 bg-transparent px-3 outline-none"
                defaultValue={value}
                key={value}
                placeholder={placeholder}
                onBlur={(event) => commit(event.currentTarget)}
                onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                }}
                onMouseDown={(event) => event.stopPropagation()}
            />
        </label>
    );
}

function TextCommitInput({ value, placeholder, theme, onChange }: { value: string; placeholder: string; theme: CanvasTheme; onChange: (value: string) => void }) {
    const commit = (input: HTMLInputElement) => {
        const text = input.value.trim();
        if (text !== value) onChange(text);
    };

    return (
        <label className="flex h-9 overflow-hidden rounded-xl text-sm" style={{ background: theme.node.fill, color: theme.node.text }}>
            <input
                type="text"
                className="min-w-0 flex-1 bg-transparent px-3 outline-none"
                defaultValue={value}
                key={value}
                placeholder={placeholder}
                onBlur={(event) => commit(event.currentTarget)}
                onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                }}
                onMouseDown={(event) => event.stopPropagation()}
            />
        </label>
    );
}

function CountInput({ value, max, theme, onChange }: { value: number; max: number; theme: CanvasTheme; onChange: (value: number | null) => void }) {
    return (
        <label className="col-span-2 flex h-9 overflow-hidden rounded-full border text-sm" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
            <input
                type="number"
                min={1}
                max={max}
                className="min-w-0 flex-1 bg-transparent px-3 text-center outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                style={{ color: theme.node.text, WebkitTextFillColor: theme.node.text }}
                value={value || ""}
                onChange={(event) => onChange(Number(event.target.value) || null)}
                onMouseDown={(event) => event.stopPropagation()}
            />
        </label>
    );
}

export function AspectIcon({ width, height, color, small = false }: { width: number; height: number; color: string; small?: boolean }) {
    if (!width || !height) return null;
    const ratio = width / height;
    const base = small ? 18 : 24;
    const boxWidth = ratio >= 1 ? base : Math.max(7, base * ratio);
    const boxHeight = ratio >= 1 ? Math.max(7, base / ratio) : base;
    return (
        <span className={`grid place-items-center ${small ? "h-5 w-7" : "h-7 w-9"}`}>
            <span className={small ? "rounded-[2px] border-[1.5px]" : "border-2"} style={{ width: boxWidth, height: boxHeight, borderColor: color }} />
        </span>
    );
}

/** 参考图同款下拉：整行填充底、圆角、右箭头。 */
export function RefSelect({ theme, value, options, onChange, disabled = false }: { theme: CanvasTheme; value: string; options: { value: string; label: string; disabled?: boolean; title?: string }[]; onChange: (value: string) => void; disabled?: boolean }) {
    return (
        <label className="relative flex h-11 min-w-0 items-center rounded-xl border" style={{ background: theme.node.fill, borderColor: theme.node.stroke, color: theme.node.text }}>
            <select value={value} disabled={disabled} className="h-full w-full min-w-0 cursor-pointer appearance-none bg-transparent px-3.5 pr-9 text-sm font-medium outline-none" style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onChange={(event) => onChange(event.target.value)}>
                {options.map((option) => (
                    <option key={option.value} value={option.value} disabled={option.disabled} title={option.title}>{option.label}</option>
                ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 size-4 opacity-60" />
        </label>
    );
}

export function SettingTitle({ children, color }: { children: string; color: string }) {
    return (
        <div className="text-[13px] font-semibold" style={{ color }}>
            {children}
        </div>
    );
}

function alignDimension(value: number, enabled: boolean) {
    return enabled ? Math.ceil(value / DIMENSION_STEP) * DIMENSION_STEP : value;
}
