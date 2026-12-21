import { useEffect, useState, type ReactNode } from "react";
import { Star } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ImageSettingsTheme } from "@/components/image-settings-panel";
import { useVoiceLibrary, VoicePresetBar } from "@/components/canvas/voice-preset-bar";
import { audioFormatOptions, audioSpeedLabel, audioVoiceOptions, isDedicatedMinimaxSpeechModel, minimaxAudioFormatOptions, minimaxEmotionOptions, minimaxSoundEffectOptions, normalizeAudioFormatValue, normalizeAudioSpeedValue, normalizeAudioVoiceValue, normalizeMinimaxAudioSpeedValue } from "@/lib/audio-generation";
import { filterVoices, loadVoiceFavorites, saveVoiceFavorites, toggleVoiceFavorite } from "@/lib/canvas/voice-favorites";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { fetchMinimaxVoices, type MinimaxVoiceGroups } from "@/services/api/audio";
import { resolveModelChannel, resolveModelRequestConfig, useConfigStore, type AiConfig } from "@/stores/use-config-store";

const speedOptions = ["0.75", "1", "1.25", "1.5"];

type AudioSettingKey = "audioVoice" | "audioFormat" | "audioSpeed" | "audioInstructions" | "audioEmotion" | "audioPitch" | "audioVol" | "audioModifyPitch" | "audioModifyIntensity" | "audioModifyTimbre" | "audioSoundEffect";

type AudioSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (key: AudioSettingKey, value: string) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    /** 配音弹窗自带预设条（且要用同一份库状态做预设溯源），在那里关掉内嵌的这一份。 */
    showPresets?: boolean;
    className?: string;
};

export function AudioSettingsPanel({ config, onConfigChange, theme, showTitle = true, showPresets = true, className = "w-[320px] space-y-4 rounded-2xl px-1 py-0.5" }: AudioSettingsPanelProps) {
    const { t } = useTranslation();
    const voiceLibrary = useVoiceLibrary();
    const globalConfig = useConfigStore((state) => state.config);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    // 协议按当前音频模型所在渠道判定（与生成入口 resolveModelRequestConfig 同一口径）：
    // MiniMax 原生协议下音色是自由填写的 voice_id、语速只到 [0.5, 2]、格式只剩四种、没有声音指令。
    const model = config.model || config.audioModel;
    const requestConfig = resolveModelRequestConfig(config, model);
    const isMinimax = requestConfig.apiFormat === "minimax";
    // 专用语音模型 + 渠道协议还没切原生时，生成入口的守卫会直接拦截：在这里给一键切换，
    // 点一下就把该渠道的协议改成 minimax，不用用户去渠道编辑里翻。
    const needsMinimaxSwitch = isDedicatedMinimaxSpeechModel(requestConfig.model) && !isMinimax;
    const [voices, setVoices] = useState<MinimaxVoiceGroups | null>(null);
    const [voiceQuery, setVoiceQuery] = useState("");
    const [onlyFavorites, setOnlyFavorites] = useState(false);
    const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
    const [favoritesCorrupt, setFavoritesCorrupt] = useState(false);
    useEffect(() => {
        let live = true;
        void loadVoiceFavorites().then(
            (loaded) => {
                if (!live) return;
                setFavoriteIds(loaded.ids);
                setFavoritesCorrupt(loaded.corrupt);
            },
            () => undefined,
        );
        return () => {
            live = false;
        };
    }, []);
    const toggleFavorite = (voiceId: string) => {
        if (favoritesCorrupt || !voiceId) return;
        const next = toggleVoiceFavorite(favoriteIds, voiceId);
        setFavoriteIds(next);
        void saveVoiceFavorites(next).catch(() => undefined);
    };
    const [voicesLoading, setVoicesLoading] = useState(false);
    const [voicesError, setVoicesError] = useState("");
    const switchToMinimax = () => {
        const channel = resolveModelChannel(globalConfig, model);
        updateConfig(
            "channels",
            globalConfig.channels.map((item) => (item.id === channel.id ? { ...item, apiFormat: "minimax" } : item)),
        );
    };
    const loadVoices = async () => {
        setVoicesLoading(true);
        setVoicesError("");
        try {
            setVoices(await fetchMinimaxVoices(config));
        } catch (error) {
            setVoicesError(error instanceof Error ? error.message : t("settingsPanels.audio.voicesEmpty"));
        } finally {
            setVoicesLoading(false);
        }
    };
    const voice = normalizeAudioVoiceValue(config.audioVoice);
    const format = normalizeAudioFormatValue(config.audioFormat);
    const speed = isMinimax ? normalizeMinimaxAudioSpeedValue(config.audioSpeed) : normalizeAudioSpeedValue(config.audioSpeed);
    const formatOptions = isMinimax ? minimaxAudioFormatOptions : audioFormatOptions;
    const totalVoices = voices ? voices.system.length + voices.cloning.length + voices.generation.length : 0;
    const filterGroup = (group: { voiceId: string; label: string }[]) =>
        filterVoices(group.map((item) => ({ id: item.voiceId, label: item.label })), { query: voiceQuery, favorites: favoriteIds, onlyFavorites }).map((item) => ({ voiceId: item.id, label: item.label }));
    const filteredVoices = voices ? { system: filterGroup(voices.system), cloning: filterGroup(voices.cloning), generation: filterGroup(voices.generation) } : null;
    const filteredTotal = filteredVoices ? filteredVoices.system.length + filteredVoices.cloning.length + filteredVoices.generation.length : 0;
    const currentVoiceFavorite = Boolean(config.audioVoice) && favoriteIds.includes(config.audioVoice);

    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.audio.title")}</div> : null}
                {isDedicatedMinimaxSpeechModel(requestConfig.model) ? (
                    <p className="rounded-xl px-3 py-2 text-xs leading-relaxed" style={{ background: theme.node.fill, color: theme.node.muted }}>
                        {t("settingsPanels.audio.speechTextLimitHint", { defaultValue: "speech-2.8 同步文本须少于 10000 字符，超长会在发送前拦截（未提交、未计费）；长文本请分段生成。" })}
                    </p>
                ) : null}
                {/* 音色预设（E1 音色库）：在本面板里应用预设只落声音/格式/语速/指令四项——
                    模型不在音频设置面板的职责内（预设里存的模型只在配音弹窗里跟随）。 */}
                {showPresets ? (
                <VoicePresetBar
                    theme={theme}
                    library={voiceLibrary}
                    current={{ model: "", audioVoice: isMinimax ? config.audioVoice || "" : voice, audioFormat: format, audioSpeed: speed, audioInstructions: config.audioInstructions || "" }}
                    onApply={(presetConfig) => {
                        onConfigChange("audioVoice", presetConfig.audioVoice);
                        onConfigChange("audioFormat", presetConfig.audioFormat);
                        onConfigChange("audioSpeed", presetConfig.audioSpeed);
                        onConfigChange("audioInstructions", presetConfig.audioInstructions);
                    }}
                />
                ) : null}
                {needsMinimaxSwitch ? (
                    <div className="space-y-2 rounded-xl border px-3 py-2.5" style={{ borderColor: theme.node.stroke }}>
                        <div className="text-xs leading-5" style={{ color: theme.node.text }}>
                            {t("settingsPanels.audio.switchToMinimaxHint")}
                        </div>
                        <button
                            type="button"
                            className="h-8 cursor-pointer rounded-full border px-3 text-xs transition hover:opacity-80"
                            style={{ borderColor: theme.node.text, color: theme.node.text }}
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={switchToMinimax}
                        >
                            {t("settingsPanels.audio.switchToMinimax")}
                        </button>
                    </div>
                ) : null}
                <SettingGroup title={t("settingsPanels.audio.voice")} color={theme.node.muted}>
                    {isMinimax ? (
                        <div className="space-y-2">
                            <input
                                type="text"
                                value={config.audioVoice || ""}
                                placeholder={t("settingsPanels.audio.minimaxVoicePlaceholder")}
                                className="h-9 w-full rounded-full border bg-transparent px-3 text-sm outline-none"
                                style={{ borderColor: theme.node.stroke, color: theme.node.text, WebkitTextFillColor: theme.node.text }}
                                onChange={(event) => onConfigChange("audioVoice", event.target.value)}
                                onMouseDown={(event) => event.stopPropagation()}
                            />
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    disabled={voicesLoading}
                                    className="h-8 shrink-0 cursor-pointer rounded-full border px-3 text-xs transition hover:opacity-80 disabled:opacity-50"
                                    style={{ borderColor: theme.node.text, color: theme.node.text }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={loadVoices}
                                >
                                    {voicesLoading ? t("settingsPanels.audio.fetchingVoices") : t("settingsPanels.audio.fetchVoices")}
                                </button>
                                <button
                                    type="button"
                                    disabled={!config.audioVoice || favoritesCorrupt}
                                    title={favoritesCorrupt ? t("settingsPanels.audio.favoritesCorrupt") : t(currentVoiceFavorite ? "settingsPanels.audio.unfavoriteVoice" : "settingsPanels.audio.favoriteVoice")}
                                    className="flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-3 text-xs transition hover:opacity-80 disabled:opacity-50"
                                    style={{ borderColor: theme.node.text, color: theme.node.text }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={() => toggleFavorite(config.audioVoice)}
                                >
                                    <Star className="size-3.5" fill={currentVoiceFavorite ? "currentColor" : "none"} />
                                    {t("settingsPanels.audio.favorite")}
                                </button>
                                {voicesError ? (
                                    <span className="text-xs leading-4" style={{ color: theme.node.muted }}>
                                        {voicesError}
                                    </span>
                                ) : null}
                            </div>
                            {voices ? (
                                <div className="flex items-center gap-2">
                                    <input
                                        type="text"
                                        value={voiceQuery}
                                        placeholder={t("settingsPanels.audio.voiceSearchPlaceholder")}
                                        className="h-8 min-w-0 flex-1 rounded-full border bg-transparent px-3 text-xs outline-none"
                                        style={{ borderColor: theme.node.stroke, color: theme.node.text, WebkitTextFillColor: theme.node.text }}
                                        onChange={(event) => setVoiceQuery(event.target.value)}
                                        onMouseDown={(event) => event.stopPropagation()}
                                    />
                                    <label className="flex shrink-0 cursor-pointer items-center gap-1 text-xs" style={{ color: theme.node.muted }} onMouseDown={(event) => event.stopPropagation()}>
                                        <input type="checkbox" checked={onlyFavorites} onChange={(event) => setOnlyFavorites(event.target.checked)} />
                                        {t("settingsPanels.audio.onlyFavorites")}
                                    </label>
                                </div>
                            ) : null}
                            {voices ? (
                                totalVoices === 0 ? (
                                    <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                                        {t("settingsPanels.audio.voicesEmpty")}
                                    </div>
                                ) : (
                                    <select
                                        value={config.audioVoice || ""}
                                        className="h-9 w-full rounded-full border bg-transparent px-3 text-sm outline-none"
                                        style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                                        onChange={(event) => onConfigChange("audioVoice", event.target.value)}
                                        onMouseDown={(event) => event.stopPropagation()}
                                    >
                                        <option value="">{filteredTotal === 0 ? t("settingsPanels.audio.voicesNoMatch") : t("settingsPanels.audio.minimaxVoicePlaceholder")}</option>
                                        {filteredVoices && filteredVoices.system.length ? (
                                            <optgroup label={t("settingsPanels.audio.voiceGroupSystem")}>
                                                {filteredVoices.system.map((item) => (
                                                    <option key={item.voiceId} value={item.voiceId}>
                                                        {item.label}
                                                    </option>
                                                ))}
                                            </optgroup>
                                        ) : null}
                                        {filteredVoices && filteredVoices.cloning.length ? (
                                            <optgroup label={t("settingsPanels.audio.voiceGroupCloning")}>
                                                {filteredVoices.cloning.map((item) => (
                                                    <option key={item.voiceId} value={item.voiceId}>
                                                        {item.label}
                                                    </option>
                                                ))}
                                            </optgroup>
                                        ) : null}
                                        {filteredVoices && filteredVoices.generation.length ? (
                                            <optgroup label={t("settingsPanels.audio.voiceGroupGeneration")}>
                                                {filteredVoices.generation.map((item) => (
                                                    <option key={item.voiceId} value={item.voiceId}>
                                                        {item.label}
                                                    </option>
                                                ))}
                                            </optgroup>
                                        ) : null}
                                    </select>
                                )
                            ) : null}
                        </div>
                    ) : (
                        <div className="grid grid-cols-3 gap-2.5">
                            {audioVoiceOptions.map((item) => (
                                <OptionPill key={item.value} selected={voice === item.value} theme={theme} onClick={() => onConfigChange("audioVoice", item.value)}>
                                    {item.label}
                                </OptionPill>
                            ))}
                        </div>
                    )}
                </SettingGroup>
                <SettingGroup title={t("settingsPanels.audio.format")} color={theme.node.muted}>
                    <div className="grid grid-cols-3 gap-2.5">
                        {formatOptions.map((item) => (
                            <OptionPill key={item.value} selected={format === item.value} theme={theme} onClick={() => onConfigChange("audioFormat", item.value)}>
                                {item.label}
                            </OptionPill>
                        ))}
                    </div>
                </SettingGroup>
                <SettingGroup title={t("settingsPanels.audio.speed")} color={theme.node.muted}>
                    <div className="grid grid-cols-4 gap-2.5">
                        {speedOptions.map((value) => (
                            <OptionPill key={value} selected={speed === value} theme={theme} onClick={() => onConfigChange("audioSpeed", value)}>
                                {audioSpeedLabel(value)}
                            </OptionPill>
                        ))}
                    </div>
                    <input
                        type="number"
                        min={isMinimax ? 0.5 : 0.25}
                        max={isMinimax ? 2 : 4}
                        step={0.05}
                        className="h-9 w-full rounded-full border bg-transparent px-3 text-center text-sm outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                        style={{ borderColor: theme.node.stroke, color: theme.node.text, WebkitTextFillColor: theme.node.text }}
                        value={config.audioSpeed || "1"}
                        onChange={(event) => onConfigChange("audioSpeed", event.target.value)}
                        onBlur={(event) => onConfigChange("audioSpeed", isMinimax ? normalizeMinimaxAudioSpeedValue(event.target.value) : normalizeAudioSpeedValue(event.target.value))}
                        onMouseDown={(event) => event.stopPropagation()}
                    />
                </SettingGroup>
                {isMinimax ? (
                    <>
                        <SettingGroup title={t("settingsPanels.audio.emotion")} color={theme.node.muted}>
                            <div className="flex flex-wrap gap-2">
                                <OptionPill selected={!config.audioEmotion} theme={theme} onClick={() => onConfigChange("audioEmotion", "")}>
                                    {t("settingsPanels.audio.emotionAuto")}
                                </OptionPill>
                                {minimaxEmotionOptions.map((emotion) => (
                                    <OptionPill key={emotion} selected={config.audioEmotion === emotion} theme={theme} onClick={() => onConfigChange("audioEmotion", emotion)}>
                                        {t(`settingsPanels.audio.emotions.${emotion}`)}
                                    </OptionPill>
                                ))}
                            </div>
                            <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                                {t("settingsPanels.audio.emotionHint")}
                            </div>
                        </SettingGroup>
                        <SettingGroup title={t("settingsPanels.audio.pitchVol")} color={theme.node.muted}>
                            <SliderRow label={t("settingsPanels.audio.pitch")} min={-12} max={12} step={1} value={config.audioPitch} fallback={0} theme={theme} onChange={(value) => onConfigChange("audioPitch", value)} />
                            <SliderRow label={t("settingsPanels.audio.vol")} min={0.1} max={10} step={0.1} value={config.audioVol} fallback={1} theme={theme} onChange={(value) => onConfigChange("audioVol", value)} />
                        </SettingGroup>
                        <SettingGroup title={t("settingsPanels.audio.voiceModify")} color={theme.node.muted}>
                            {format === "pcm" ? (
                                <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                                    {t("settingsPanels.audio.voiceModifyPcmGated")}
                                </div>
                            ) : (
                                <>
                                    <SliderRow label={t("settingsPanels.audio.modifyPitch")} min={-100} max={100} step={1} value={config.audioModifyPitch} fallback={0} theme={theme} onChange={(value) => onConfigChange("audioModifyPitch", value)} />
                                    <SliderRow label={t("settingsPanels.audio.modifyIntensity")} min={-100} max={100} step={1} value={config.audioModifyIntensity} fallback={0} theme={theme} onChange={(value) => onConfigChange("audioModifyIntensity", value)} />
                                    <SliderRow label={t("settingsPanels.audio.modifyTimbre")} min={-100} max={100} step={1} value={config.audioModifyTimbre} fallback={0} theme={theme} onChange={(value) => onConfigChange("audioModifyTimbre", value)} />
                                    <div className="flex flex-wrap gap-2">
                                        <OptionPill selected={!config.audioSoundEffect} theme={theme} onClick={() => onConfigChange("audioSoundEffect", "")}>
                                            {t("settingsPanels.audio.soundEffectNone")}
                                        </OptionPill>
                                        {minimaxSoundEffectOptions.map((effect) => (
                                            <OptionPill key={effect} selected={config.audioSoundEffect === effect} theme={theme} onClick={() => onConfigChange("audioSoundEffect", effect)}>
                                                {t(`settingsPanels.audio.soundEffects.${effect}`)}
                                            </OptionPill>
                                        ))}
                                    </div>
                                </>
                            )}
                            <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                                {t("settingsPanels.audio.gatedParamsHint")}
                            </div>
                            <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                                {t("canvas.audioUnlock.durationLyricsGated", {
                                    defaultValue: "时长/歌词参数随音乐生成门控：平台暂无音乐契约（歌词参数只在视频 MV 模型上），不提供假控件；稳定性/停顿标记原生语音无对应参数。",
                                })}
                            </div>
                        </SettingGroup>
                    </>
                ) : null}
                {isMinimax ? null : (
                    <SettingGroup title={t("settingsPanels.audio.instructions")} color={theme.node.muted}>
                        <textarea
                            value={config.audioInstructions || ""}
                            placeholder={t("settingsPanels.audio.instructionsPlaceholder")}
                            className="thin-scrollbar h-20 w-full resize-none rounded-xl border bg-transparent px-3 py-2 text-sm leading-5 outline-none"
                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                            onChange={(event) => onConfigChange("audioInstructions", event.target.value)}
                            onMouseDown={(event) => event.stopPropagation()}
                        />
                    </SettingGroup>
                )}
            </div>
        </ImageSettingsTheme>
    );
}

function OptionPill({ selected, theme, onClick, children }: { selected: boolean; theme: CanvasTheme; onClick: () => void; children: ReactNode }) {
    return (
        <button type="button" className="h-9 cursor-pointer rounded-full border px-2 text-sm transition hover:opacity-80" style={{ background: "transparent", borderColor: selected ? theme.node.text : theme.node.stroke, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onClick={onClick}>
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

/** 数值滑杆行：空/缺省显示上游默认值，拖动写字符串值（与 AiConfig 字段口径一致）。 */
function SliderRow({ label, min, max, step, value, fallback, theme, onChange }: { label: string; min: number; max: number; step: number; value?: string; fallback: number; theme: CanvasTheme; onChange: (value: string) => void }) {
    const num = value === undefined || value.trim() === "" || !Number.isFinite(Number(value)) ? fallback : Number(value);
    return (
        <label className="flex items-center gap-2 text-xs" style={{ color: theme.node.muted }} onMouseDown={(event) => event.stopPropagation()}>
            <span className="w-20 shrink-0">{label}</span>
            <input type="range" min={min} max={max} step={step} value={num} className="min-w-0 flex-1" onChange={(event) => onChange(event.target.value)} />
            <span className="w-10 shrink-0 text-right tabular-nums" style={{ color: theme.node.text }}>
                {num}
            </span>
        </label>
    );
}
