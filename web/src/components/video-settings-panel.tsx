import { useEffect, useState, type ReactNode } from "react";
import { Slider, Switch } from "antd";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { ImageSettingsTheme, SeedInput } from "@/components/image-settings-panel";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { clampVideoSeconds, computeVideoSize, inferVideoRatio, parseVideoResolution, readVideoDimensions, VIDEO_SECONDS_MAX, VIDEO_SECONDS_MIN, videoRatioOptions } from "@/lib/media-size";
import { isPlatformImageChannel } from "@/services/api/image-platform-compat";
import { fetchPixverseRestylePresets, fetchPixverseTtsSpeakers, type PixverseRestylePreset, type PixverseTtsSpeaker } from "@/services/api/video";
import { resolveContractResolution, videoModelCapability, type VideoModelCapability } from "@/services/api/video-model-contract";
import { isMinimaxVideoModel, MINIMAX_VIDEO_RESOLUTIONS, resolveMinimaxVideoResolution } from "@/services/api/video-platform-compat";
import { modelOptionName, resolveModelRequestConfig, resolveModelScript, type AiConfig } from "@/stores/use-config-store";

const resolutionOptions = [
    { value: "480", label: "480p" },
    { value: "720", label: "720p" },
    { value: "1080", label: "1080p" },
];
// MiniMax 视频模型在平台上只认大写四档（无 720p 档）：该模型下面板只出这四档，不出 720p。
const minimaxVideoResolutionOptions = MINIMAX_VIDEO_RESOLUTIONS.map((value) => ({ value, label: value }));
const videoModeOptions = [
    { value: "frames", labelKey: "frames" },
    { value: "reference", labelKey: "reference" },
];
// PixVerse Video 子模式（契约 mode 枚举 + auto 按输入判定）。
const pixverseSubModeOptions = [
    { value: "auto", labelDefault: "自动判定" },
    { value: "text", labelDefault: "文生" },
    { value: "img", labelDefault: "图生" },
    { value: "transition", labelDefault: "首尾帧" },
    { value: "fusion", labelDefault: "融合" },
    { value: "extend", labelDefault: "延长" },
    { value: "expand", labelDefault: "扩图" },
];

export const videoResolutionOptions = resolutionOptions.map((item) => ({ value: item.value, label: item.label }));
export const videoSizeOptions = videoRatioOptions.map((item) => ({ value: item.value, get label() { return item.value === "auto" ? i18n.t("settingsPanels.common.auto") : item.value; } }));
export const videoSecondsRange = { min: VIDEO_SECONDS_MIN, max: VIDEO_SECONDS_MAX };

export type VideoSettingKey =
    | "vquality" | "size" | "videoSeconds" | "videoGenerateAudio" | "videoWatermark" | "videoMode" | "seed"
    | "videoSubMode" | "videoModelVersion" | "videoMotionMode" | "videoTtsSpeakerId" | "videoTtsContent" | "videoRestyleId" | "videoOriginalSound" | "videoKeyframeId" | "videoMaskId";

type VideoSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (key: VideoSettingKey, value: string) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    className?: string;
};

/**
 * 视频参数面。渠道门控与组装对齐：只有平台渠道 + 非插件 + 非 Gemini 路径才按登记规格
 * 收窄（PixVerse 11 contract 对齐、Kling/HappyWan/Wan 7 登记对齐付费未验、
 * magi-2/MiniMax H3 家族规格登记通用组装付费未验，档位由 verification 机器可读区分
 * 并在面板明示）；非平台渠道同名模型不显示「规格已登记」承诺，hint 改通用口径。
 * 通用 OpenAI 组装不下发音频/水印开关：无声明模型两开关禁用明示，不摆假控件；
 * Gemini/插件路径两开关真实下发，保持可用。登记上限外输入在服务层发送前拦截。
 */
export function VideoSettingsPanel({ config, onConfigChange, theme, showTitle = true, className = "w-[320px] space-y-4 rounded-2xl px-1 py-0.5" }: VideoSettingsPanelProps) {
    const { t } = useTranslation();
    const capability = videoModelCapability(modelOptionName(config.model || ""));
    // 渠道门控与组装分流对齐（video.ts：插件脚本 > Gemini > 平台 contract/规格 > 通用）。
    const requestConfig = resolveModelRequestConfig(config, config.model || "");
    const pluginPath = Boolean(resolveModelScript(config, config.model || ""));
    const geminiPath = !pluginPath && requestConfig.apiFormat === "gemini";
    const platformPath = !pluginPath && !geminiPath && isPlatformImageChannel(requestConfig.baseUrl);
    const declared = platformPath ? capability : undefined;
    const contractModel = declared?.contractVerified ? declared : undefined;
    const specModel = declared;
    const secondsMin = declared ? declared.minDuration : VIDEO_SECONDS_MIN;
    const secondsMax = declared ? declared.maxDuration : VIDEO_SECONDS_MAX;
    const rawSeconds = Math.floor(Number(config.videoSeconds)) || 6;
    const seconds = declared ? Math.max(secondsMin, Math.min(secondsMax, rawSeconds)) : Number(clampVideoSeconds(config.videoSeconds || "6"));
    const videoMode = normalizeVideoModeValue(config.videoMode);
    const minimaxVideo = platformPath && isMinimaxVideoModel(modelOptionName(config.model || ""));
    const shownResolutionOptions = specModel
        ? specModel.resolutions.map((value) => ({ value, label: value }))
        : minimaxVideo
          ? minimaxVideoResolutionOptions
          : resolutionOptions;
    const resolution = specModel
        ? // MiniMax H3 家族保留 720→768P 换算（与组装一致），不用契约降档口径。
          specModel.family === "minimax"
            ? resolveMinimaxVideoResolution(config.vquality) ?? "768P"
            : resolveContractResolution(specModel, config.vquality) ?? specModel.resolutions[0]
        : minimaxVideo
          ? resolveMinimaxVideoResolution(config.vquality) ?? "768P"
          : parseVideoResolution(config.vquality);
    const fixedResolution = Boolean(specModel && specModel.resolutions.length === 1);
    // 分辨率降档明示：存档 vquality 高于该模型登记档位时组装按低档发送，面板先说清，不静默降档。
    const storedResolutionNumeric = (() => {
        const raw = String(config.vquality || "").trim().toLowerCase();
        if (raw === "2k") return 1440;
        if (raw === "4k") return 2160;
        const numeric = Number(raw.replace(/p$/, ""));
        return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
    })();
    const resolvedResolutionNumeric = resolution === "2K" ? 1440 : resolution === "4K" ? 2160 : Number(String(resolution).replace(/P$/, "")) || 0;
    const resolutionDowngraded = Boolean(specModel) && storedResolutionNumeric > resolvedResolutionNumeric && resolvedResolutionNumeric > 0;
    // adaptive 是登记画幅枚举值（Kling/HappyWan/Wan），选中态原样识别，不推断成 16:9。
    const selectedRatio = (config.size || "").trim() === "adaptive" ? "adaptive" : inferVideoRatio(config.size || "auto");
    const dimensions = readVideoDimensions(config.size || "auto", resolution, selectedRatio);
    const applySize = (nextResolution: string, ratio: string) => {
        onConfigChange("vquality", nextResolution);
        onConfigChange("size", computeVideoSize(nextResolution, ratio));
    };
    const selectResolution = (nextResolution: string) => {
        if (specModel) {
            // 登记规格模型不下发像素 size，只存档位原值（如 720P / 4K）。
            onConfigChange("vquality", nextResolution);
            return;
        }
        if (selectedRatio === "auto") onConfigChange("vquality", nextResolution);
        else applySize(nextResolution, selectedRatio);
    };
    const showRatio = !specModel || specModel.ratios.length > 0;
    // PixVerse 用专属子模式选择；登记模式无首尾帧的模型（H3-Lite/Manju）不摆模式假控件；
    // 其余首尾帧/全能参考决定图片角色，保留模式选择。
    const showMode = (!contractModel || contractModel.family !== "pixverse") && (!declared?.modes || declared.modes.includes("first_last_frame"));
    const smartDurationSelected = Boolean(declared?.smartDuration) && String(config.videoSeconds).trim() === "-1";
    // 音频/水印开关只在真实下发的路径可用：Gemini/插件恒下发；平台登记模型按声明；
    // 通用 OpenAI 组装不下发，无声明（或非平台同名）禁用明示，不摆假控件。
    const audioSupported = geminiPath || pluginPath || Boolean(declared?.generateAudio);
    const watermarkSupported = geminiPath || pluginPath || Boolean(declared?.watermark);
    const seedSupported = !declared || declared.seed;
    const verificationLabel = declared
        ? declared.verification === "contract"
            ? t("settingsPanels.video.verificationContract", { defaultValue: "契约对齐" })
            : declared.verification === "registered-unpaid"
              ? t("settingsPanels.video.verificationRegisteredUnpaid", { defaultValue: "登记对齐 · 付费未验" })
              : t("settingsPanels.video.verificationSpecGenericUnpaid", { defaultValue: "规格已登记 · 通用组装 · 付费未验" })
        : "";

    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.video.title")}</div> : null}
                {declared ? (
                    <div className="space-y-1.5 rounded-xl px-3 py-2 text-xs leading-relaxed" style={{ background: theme.node.fill, color: theme.node.muted }}>
                        <p className="font-medium" style={{ color: theme.node.text }}>{verificationLabel}</p>
                        <p>{t(`settingsPanels.video.contractHints.${declared.hintKey}`, { defaultValue: declared.hintDefault })}</p>
                        {declared.unavailableModes?.length ? (
                            <p>
                                {t("settingsPanels.video.unavailableModesHint", {
                                    defaultValue: "登记模式 {{modes}} 无 contract 入口，画布不提供该控件。",
                                    modes: declared.unavailableModes.join(" / "),
                                })}
                            </p>
                        ) : null}
                    </div>
                ) : capability ? (
                    <p className="rounded-xl px-3 py-2 text-xs leading-relaxed" style={{ background: theme.node.fill, color: theme.node.muted }}>
                        {t("settingsPanels.video.genericChannelHint", {
                            defaultValue: "当前渠道不是平台登记规格的适用路径（非平台渠道/插件/Gemini），参数按通用口径组装，平台登记规格与上限不适用于本次请求。",
                        })}
                    </p>
                ) : null}
                <SettingGroup title={t("settingsPanels.video.quality")} color={theme.node.muted}>
                    <div className="grid grid-cols-4 gap-2.5">
                        {shownResolutionOptions.map((item) => (
                            <OptionPill key={item.value} selected={resolution === item.value} disabled={fixedResolution} theme={theme} onClick={() => selectResolution(item.value)}>
                                {item.label}
                            </OptionPill>
                        ))}
                        {specModel || minimaxVideo ? null : <ResolutionInput value={resolution} theme={theme} onChange={selectResolution} />}
                    </div>
                    {fixedResolution ? (
                        <p className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                            {t("settingsPanels.video.contractFixedResolution", { defaultValue: "该模型输出分辨率固定为 {{resolution}}，不可调。", resolution })}
                        </p>
                    ) : null}
                    {resolutionDowngraded ? (
                        <p className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                            {t("settingsPanels.video.resolutionDowngradeHint", { defaultValue: "当前存档分辨率 {{from}} 超出该模型登记档位，生成时将按 {{to}} 发送（降档）。", from: String(config.vquality), to: resolution })}
                        </p>
                    ) : null}
                </SettingGroup>
                {specModel ? null : (
                    <SettingGroup title={t("settingsPanels.video.size")} color={theme.node.muted}>
                        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5">
                            <DimensionInput prefix="W" value={dimensions.width} disabled={selectedRatio === "auto"} theme={theme} onChange={(value) => updateDimension("width", value, dimensions, onConfigChange)} />
                            <span className="text-lg opacity-45">↔</span>
                            <DimensionInput prefix="H" value={dimensions.height} disabled={selectedRatio === "auto"} theme={theme} onChange={(value) => updateDimension("height", value, dimensions, onConfigChange)} />
                        </div>
                    </SettingGroup>
                )}
                {showRatio ? (
                    <SettingGroup title={t("settingsPanels.video.ratio")} color={theme.node.muted}>
                        {specModel ? (
                            <div className="grid grid-cols-4 gap-2.5">
                                {specModel.ratios.map((ratio) => (
                                    <OptionPill key={ratio} selected={selectedRatio === ratio} theme={theme} onClick={() => onConfigChange("size", ratio)}>
                                        {ratio === "adaptive" ? t("settingsPanels.video.adaptive") : ratio}
                                    </OptionPill>
                                ))}
                            </div>
                        ) : (
                            <div className="grid grid-cols-4 gap-2.5">
                                {videoRatioOptions.map((item) => (
                                    <button
                                        key={item.value}
                                        type="button"
                                        className="flex h-[72px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border bg-transparent text-sm transition hover:opacity-80"
                                        style={{ borderColor: selectedRatio === item.value ? theme.node.text : theme.node.stroke, color: theme.node.text }}
                                        onMouseDown={(event) => event.stopPropagation()}
                                        onClick={() => applySize(resolution, item.value)}
                                    >
                                        <SizePreview width={item.width} height={item.height} color={theme.node.text} />
                                        <span>{item.value === "auto" ? t("settingsPanels.common.auto") : item.value}</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </SettingGroup>
                ) : null}
                <SettingGroup title={t("settingsPanels.video.seconds")} color={theme.node.muted}>
                    <div className="flex items-center gap-3" onMouseDown={(event) => event.stopPropagation()}>
                        <Slider className="min-w-0 flex-1" min={secondsMin} max={secondsMax} step={1} value={seconds} onChange={(value) => onConfigChange("videoSeconds", String(Array.isArray(value) ? value[0] : value))} />
                        <SecondsInput value={seconds} min={secondsMin} max={secondsMax} theme={theme} onCommit={(value) => onConfigChange("videoSeconds", String(value))} />
                        <span className="shrink-0 text-sm" style={{ color: theme.node.muted }}>s</span>
                    </div>
                    {declared ? (
                        <p className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                            {t("settingsPanels.video.contractDurationRange", { defaultValue: "该模型时长范围 {{min}}–{{max}} 秒。", min: secondsMin, max: secondsMax })}
                        </p>
                    ) : null}
                    {declared?.smartDuration ? (
                        <div className="flex items-center gap-2.5">
                            <OptionPill selected={smartDurationSelected} theme={theme} onClick={() => onConfigChange("videoSeconds", "-1")}>
                                {t("settingsPanels.video.contractSmartDuration", { defaultValue: "智能时长" })}
                            </OptionPill>
                            <span className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                                {t("settingsPanels.video.contractSmartDurationHint", { defaultValue: "平台按内容决定时长；拖动滑杆改回固定秒数。" })}
                            </span>
                        </div>
                    ) : null}
                </SettingGroup>
                {showMode ? (
                    <SettingGroup title={t("settingsPanels.video.mode")} color={theme.node.muted}>
                        <div className="grid grid-cols-2 gap-2.5">
                            {videoModeOptions.map((item) => (
                                <OptionPill key={item.value} selected={videoMode === item.value} theme={theme} onClick={() => onConfigChange("videoMode", item.value)}>
                                    {t(`settingsPanels.video.modes.${item.labelKey}`)}
                                </OptionPill>
                            ))}
                        </div>
                    </SettingGroup>
                ) : null}
                {contractModel ? <ContractModelFields capability={contractModel} config={config} onConfigChange={onConfigChange} theme={theme} /> : null}
                <div className="flex items-center justify-between gap-3">
                    <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                        {t("settingsPanels.video.generateAudio")}
                        {audioSupported ? null : (
                            <span className="ml-2 font-normal opacity-75">
                                {declared
                                    ? t("settingsPanels.video.contractAudioUnsupported", { defaultValue: "该模型无音频开关参数，不下发" })
                                    : t("settingsPanels.video.genericAudioUnsupported", { defaultValue: "当前组装路径不下发音频开关，已禁用" })}
                            </span>
                        )}
                    </div>
                    <span onMouseDown={(event) => event.stopPropagation()}>
                        <Switch size="small" disabled={!audioSupported} checked={audioSupported && config.videoGenerateAudio !== "false"} onChange={(checked) => onConfigChange("videoGenerateAudio", checked ? "true" : "false")} />
                    </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                    <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                        {t("settingsPanels.video.watermark")}
                        {watermarkSupported ? null : (
                            <span className="ml-2 font-normal opacity-75">
                                {declared
                                    ? t("settingsPanels.video.contractWatermarkUnsupported", { defaultValue: "该模型无水印参数，不下发" })
                                    : t("settingsPanels.video.genericWatermarkUnsupported", { defaultValue: "当前组装路径不下发水印开关，已禁用" })}
                            </span>
                        )}
                    </div>
                    <span onMouseDown={(event) => event.stopPropagation()}>
                        <Switch size="small" disabled={!watermarkSupported} checked={watermarkSupported && config.videoWatermark === "true"} onChange={(checked) => onConfigChange("videoWatermark", checked ? "true" : "false")} />
                    </span>
                </div>
                {seedSupported ? (
                    <div className="space-y-2.5">
                        <div className="space-y-0.5">
                            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                {t("settingsPanels.video.seed")}
                            </div>
                            <div className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                                {t("settingsPanels.video.seedHint")}
                            </div>
                        </div>
                        <SeedInput value={config.seed || ""} placeholder={t("settingsPanels.video.seedPlaceholder")} theme={theme} onChange={(value) => onConfigChange("seed", value)} />
                    </div>
                ) : null}
            </div>
        </ImageSettingsTheme>
    );
}

/** 契约模型专属参数区：子模式/版本/运动模式/TTS/转绘预设/原声保留，按模型逐项出。 */
function ContractModelFields({ capability, config, onConfigChange, theme }: { capability: VideoModelCapability; config: AiConfig; onConfigChange: VideoSettingsPanelProps["onConfigChange"]; theme: CanvasTheme }) {
    const { t } = useTranslation();
    const needsSpeakers = capability.id === "pixverse-image-avatar" || capability.id === "pixverse-lipsync";
    const needsPresets = capability.id === "pixverse-video-restyle";
    const [speakers, setSpeakers] = useState<PixverseTtsSpeaker[] | null>(null);
    const [presets, setPresets] = useState<PixverseRestylePreset[] | null>(null);
    const [lookupError, setLookupError] = useState("");

    useEffect(() => {
        if (!needsSpeakers && !needsPresets) return;
        let cancelled = false;
        const requestConfig = resolveModelRequestConfig(config, config.model);
        const load = needsSpeakers ? fetchPixverseTtsSpeakers(requestConfig).then(setSpeakers) : fetchPixverseRestylePresets(requestConfig).then(setPresets);
        load.catch((error: unknown) => {
            if (!cancelled) setLookupError(error instanceof Error ? error.message : String(error));
        });
        return () => {
            cancelled = true;
        };
        // 只在打开面板/换模型时拉一次（服务层有渠道缓存）；config 对象每次渲染都变，不进依赖。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [capability.id]);

    return (
        <>
            {capability.id === "pixverse-video" ? (
                <SettingGroup title={t("settingsPanels.video.contractSubMode", { defaultValue: "生成模式" })} color={theme.node.muted}>
                    <div className="grid grid-cols-4 gap-2.5">
                        {pixverseSubModeOptions.map((item) => (
                            <OptionPill key={item.value} selected={(config.videoSubMode || "auto") === item.value} theme={theme} onClick={() => onConfigChange("videoSubMode", item.value)}>
                                {t(`settingsPanels.video.contractSubModes.${item.value}`, { defaultValue: item.labelDefault })}
                            </OptionPill>
                        ))}
                    </div>
                </SettingGroup>
            ) : null}
            {capability.modelVersions.length && capability.entryWired ? (
                <SettingGroup title={t("settingsPanels.video.contractModelVersion", { defaultValue: "模型版本" })} color={theme.node.muted}>
                    <div className="grid grid-cols-4 gap-2.5">
                        {capability.modelVersions.map((version) => (
                            <OptionPill key={version} selected={(config.videoModelVersion || capability.defaultModelVersion) === version} theme={theme} onClick={() => onConfigChange("videoModelVersion", version)}>
                                {version}
                            </OptionPill>
                        ))}
                    </div>
                </SettingGroup>
            ) : null}
            {capability.id === "pixverse-multi-transition" ? (
                <SettingGroup title={t("settingsPanels.video.contractMotionMode", { defaultValue: "运动模式" })} color={theme.node.muted}>
                    <div className="grid grid-cols-2 gap-2.5">
                        {[
                            { value: "normal", labelDefault: "普通" },
                            { value: "fast", labelDefault: "快速" },
                        ].map((item) => (
                            <OptionPill key={item.value} selected={(config.videoMotionMode || "normal") === item.value} theme={theme} onClick={() => onConfigChange("videoMotionMode", item.value)}>
                                {t(`settingsPanels.video.contractMotionModes.${item.value}`, { defaultValue: item.labelDefault })}
                            </OptionPill>
                        ))}
                    </div>
                </SettingGroup>
            ) : null}
            {needsSpeakers ? (
                <SettingGroup title={t("settingsPanels.video.contractTts", { defaultValue: "TTS 说话人 + 台词（与连音频二选一）" })} color={theme.node.muted}>
                    {lookupError ? (
                        <p className="text-xs" style={{ color: theme.node.muted }}>
                            {t("settingsPanels.video.contractLookupFailedSpeakers", { defaultValue: "拉取说话人列表失败：{{error}}（仍可连音频驱动）", error: lookupError })}
                        </p>
                    ) : speakers === null ? (
                        <p className="text-xs" style={{ color: theme.node.muted }}>{t("settingsPanels.video.contractLookupLoadingSpeakers", { defaultValue: "拉取说话人列表中…" })}</p>
                    ) : (
                        <select
                            className="h-9 w-full rounded-full border bg-transparent px-3 text-sm outline-none"
                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                            value={config.videoTtsSpeakerId || ""}
                            onMouseDown={(event) => event.stopPropagation()}
                            onChange={(event) => onConfigChange("videoTtsSpeakerId", event.target.value)}
                        >
                            <option value="">{t("settingsPanels.video.contractTtsSpeakerPlaceholder", { defaultValue: "不选（改连音频）" })}</option>
                            {speakers.map((speaker) => (
                                <option key={speaker.speakerId} value={speaker.speakerId}>
                                    {speaker.name}
                                    {speaker.gender ? ` · ${speaker.gender}` : ""}
                                </option>
                            ))}
                        </select>
                    )}
                    <textarea
                        className="w-full rounded-xl border bg-transparent px-3 py-2 text-sm outline-none"
                        style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        rows={3}
                        value={config.videoTtsContent || ""}
                        placeholder={capability.id === "pixverse-image-avatar" ? t("settingsPanels.video.contractTtsContentPlaceholderAvatar", { defaultValue: "台词 30–200 字" }) : t("settingsPanels.video.contractTtsContentPlaceholderMin", { defaultValue: "台词至少 30 字" })}
                        onMouseDown={(event) => event.stopPropagation()}
                        onChange={(event) => onConfigChange("videoTtsContent", event.target.value)}
                    />
                    <p className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                        {t("settingsPanels.video.contractTtsCount", { defaultValue: "当前 {{count}} 字", count: (config.videoTtsContent || "").trim().length })}
                    </p>
                </SettingGroup>
            ) : null}
            {needsPresets ? (
                <SettingGroup title={t("settingsPanels.video.contractRestylePreset", { defaultValue: "预设风格（与文字提示二选一）" })} color={theme.node.muted}>
                    {lookupError ? (
                        <p className="text-xs" style={{ color: theme.node.muted }}>
                            {t("settingsPanels.video.contractLookupFailedRestyle", { defaultValue: "拉取预设风格失败：{{error}}（仍可用文字提示）", error: lookupError })}
                        </p>
                    ) : presets === null ? (
                        <p className="text-xs" style={{ color: theme.node.muted }}>{t("settingsPanels.video.contractLookupLoadingRestyle", { defaultValue: "拉取预设风格中…" })}</p>
                    ) : (
                        <div className="grid grid-cols-3 gap-2.5">
                            <OptionPill selected={!config.videoRestyleId} theme={theme} onClick={() => onConfigChange("videoRestyleId", "")}>
                                {t("settingsPanels.video.contractRestyleNone", { defaultValue: "文字提示" })}
                            </OptionPill>
                            {presets.map((preset) => (
                                <OptionPill key={preset.restyleId} selected={config.videoRestyleId === String(preset.restyleId)} theme={theme} onClick={() => onConfigChange("videoRestyleId", String(preset.restyleId))}>
                                    {preset.name}
                                </OptionPill>
                            ))}
                        </div>
                    )}
                </SettingGroup>
            ) : null}
            {capability.id === "pixverse-subject-swap" ? (
                <SettingGroup title={t("settingsPanels.video.contractMask", { defaultValue: "指定遮罩（留空 = 自动检测）" })} color={theme.node.muted}>
                    <input
                        className="h-9 w-full rounded-full border bg-transparent px-3 text-sm outline-none"
                        style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        value={config.videoKeyframeId || ""}
                        placeholder={t("settingsPanels.video.contractKeyframeIdPlaceholder", { defaultValue: "keyframe_id（遮罩选择流程返回）" })}
                        onMouseDown={(event) => event.stopPropagation()}
                        onChange={(event) => onConfigChange("videoKeyframeId", event.target.value)}
                    />
                    <input
                        className="h-9 w-full rounded-full border bg-transparent px-3 text-sm outline-none"
                        style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        value={config.videoMaskId || ""}
                        placeholder={t("settingsPanels.video.contractMaskIdPlaceholder", { defaultValue: "mask_id（必须与 keyframe_id 成对）" })}
                        onMouseDown={(event) => event.stopPropagation()}
                        onChange={(event) => onConfigChange("videoMaskId", event.target.value)}
                    />
                    <p className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                        {t("settingsPanels.video.contractMaskHint", { defaultValue: "画布内遮罩选择流程未接；ID 需先经平台 mask-selection 接口取得，成对填入。" })}
                    </p>
                </SettingGroup>
            ) : null}
            {capability.id === "pixverse-sound-effect" ? (
                <div className="flex items-center justify-between gap-3">
                    <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                        {t("settingsPanels.video.contractOriginalSound", { defaultValue: "保留并混合原视频声音" })}
                    </div>
                    <span onMouseDown={(event) => event.stopPropagation()}>
                        <Switch size="small" checked={config.videoOriginalSound === "true"} onChange={(checked) => onConfigChange("videoOriginalSound", checked ? "true" : "false")} />
                    </span>
                </div>
            ) : null}
        </>
    );
}

export function videoResolutionLabel(value: string) {
    return `${parseVideoResolution(value)}p`;
}

export function videoSizeLabel(value: string) {
    if ((value || "").trim() === "adaptive") return i18n.t("settingsPanels.video.adaptive");
    const ratio = inferVideoRatio(value);
    return ratio === "auto" ? i18n.t("settingsPanels.video.adaptive") : ratio;
}

export function videoSecondsLabel(value: string) {
    if (String(value).trim() === "-1") return i18n.t("settingsPanels.video.smart");
    return `${value || "6"}s`;
}

export function videoModeLabel(value: string) {
    return i18n.t(`settingsPanels.video.modes.${normalizeVideoModeValue(value)}`);
}

export function normalizeVideoModeValue(value: string | undefined) {
    return value === "reference" ? "reference" : "frames";
}

export function normalizeVideoSizeValue(value: string, resolution = "720") {
    if (value === "auto") return "auto";
    if (/^\d+x\d+$/.test(value || "")) return value;
    const ratio = inferVideoRatio(value);
    return ratio === "auto" ? "auto" : computeVideoSize(resolution, ratio);
}

export function normalizeVideoResolutionValue(value: string) {
    return parseVideoResolution(value);
}

function updateDimension(key: "width" | "height", value: number | null, dimensions: { width: number; height: number }, onConfigChange: VideoSettingsPanelProps["onConfigChange"]) {
    const next = Math.max(1, Math.floor(value || dimensions[key] || 720));
    onConfigChange("size", `${key === "width" ? next : dimensions.width}x${key === "height" ? next : dimensions.height}`);
}

function OptionPill({ selected, disabled = false, theme, onClick, children }: { selected: boolean; disabled?: boolean; theme: CanvasTheme; onClick: () => void; children: ReactNode }) {
    return (
        <button type="button" disabled={disabled} className="h-9 cursor-pointer rounded-full border px-2 text-sm transition hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-35" style={{ background: "transparent", borderColor: selected ? theme.node.text : theme.node.stroke, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onClick={onClick}>
            {children}
        </button>
    );
}

function SettingGroup({ title, color, children }: { title: string; color: string; children: ReactNode }) {
    return (
        <div className="space-y-2.5">
            <div className="text-xs font-medium" style={{ color }}>
                {title}
            </div>
            {children}
        </div>
    );
}

function ResolutionInput({ value, theme, onChange }: { value: string; theme: CanvasTheme; onChange: (value: string) => void }) {
    return (
        <label className="flex h-9 overflow-hidden rounded-full border text-sm" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
            <input type="number" min={1} className="min-w-0 flex-1 bg-transparent px-3 text-center outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" value={value} onChange={(event) => onChange(event.target.value)} onMouseDown={(event) => event.stopPropagation()} />
            <span className="grid w-7 place-items-center pr-1" style={{ color: theme.node.muted }}>
                p
            </span>
        </label>
    );
}

function SecondsInput({ value, min, max, theme, onCommit }: { value: number; min: number; max: number; theme: CanvasTheme; onCommit: (value: number) => void }) {
    const commit = (input: HTMLInputElement) => {
        const next = Math.max(min, Math.min(max, Math.floor(Number(input.value)) || value));
        input.value = String(next);
        onCommit(next);
    };

    return (
        <label className="flex h-9 w-[68px] shrink-0 overflow-hidden rounded-xl text-sm" style={{ background: theme.node.fill, color: theme.node.text }}>
            <input
                type="number"
                min={min}
                max={max}
                className="min-w-0 flex-1 bg-transparent px-2 text-center outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                defaultValue={value}
                key={value}
                onBlur={(event) => commit(event.currentTarget)}
                onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                }}
                onMouseDown={(event) => event.stopPropagation()}
            />
        </label>
    );
}

function DimensionInput({ prefix, value, disabled, theme, onChange }: { prefix: string; value: number; disabled: boolean; theme: CanvasTheme; onChange: (value: number | null) => void }) {
    return (
        <label className="flex h-9 overflow-hidden rounded-xl text-sm" style={{ background: theme.node.fill, color: theme.node.text, opacity: disabled ? 0.55 : 1 }}>
            <span className="grid w-9 place-items-center" style={{ color: theme.node.muted }}>
                {prefix}
            </span>
            <input type="number" min={1} disabled={disabled} className="min-w-0 flex-1 bg-transparent px-2 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" value={value || ""} onChange={(event) => onChange(Number(event.target.value) || null)} onMouseDown={(event) => event.stopPropagation()} />
        </label>
    );
}

function SizePreview({ width, height, color }: { width: number; height: number; color: string }) {
    if (!width || !height) return null;
    const longSide = Math.max(width, height);
    const previewWidth = Math.max(10, Math.round((width / longSide) * 26));
    const previewHeight = Math.max(10, Math.round((height / longSide) * 26));
    return <span className="rounded-[3px] border-2" style={{ width: previewWidth, height: previewHeight, borderColor: color }} />;
}
