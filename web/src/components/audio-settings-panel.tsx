import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ImageSettingsTheme } from "@/components/image-settings-panel";
import { useVoiceLibrary, VoicePresetBar } from "@/components/canvas/voice-preset-bar";
import { audioFormatOptions, audioSpeedLabel, audioVoiceOptions, minimaxAudioFormatOptions, normalizeAudioFormatValue, normalizeAudioSpeedValue, normalizeAudioVoiceValue, normalizeMinimaxAudioSpeedValue } from "@/lib/audio-generation";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";

const speedOptions = ["0.75", "1", "1.25", "1.5"];

type AudioSettingKey = "audioVoice" | "audioFormat" | "audioSpeed" | "audioInstructions";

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
    // 协议按当前音频模型所在渠道判定（与生成入口 resolveModelRequestConfig 同一口径）：
    // MiniMax 原生协议下音色是自由填写的 voice_id、语速只到 [0.5, 2]、格式只剩四种、没有声音指令。
    const isMinimax = resolveModelRequestConfig(config, config.model || config.audioModel).apiFormat === "minimax";
    const voice = normalizeAudioVoiceValue(config.audioVoice);
    const format = normalizeAudioFormatValue(config.audioFormat);
    const speed = isMinimax ? normalizeMinimaxAudioSpeedValue(config.audioSpeed) : normalizeAudioSpeedValue(config.audioSpeed);
    const formatOptions = isMinimax ? minimaxAudioFormatOptions : audioFormatOptions;

    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.audio.title")}</div> : null}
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
                <SettingGroup title={t("settingsPanels.audio.voice")} color={theme.node.muted}>
                    {isMinimax ? (
                        <input
                            type="text"
                            value={config.audioVoice || ""}
                            placeholder={t("settingsPanels.audio.minimaxVoicePlaceholder")}
                            className="h-9 w-full rounded-full border bg-transparent px-3 text-sm outline-none"
                            style={{ borderColor: theme.node.stroke, color: theme.node.text, WebkitTextFillColor: theme.node.text }}
                            onChange={(event) => onConfigChange("audioVoice", event.target.value)}
                            onMouseDown={(event) => event.stopPropagation()}
                        />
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
