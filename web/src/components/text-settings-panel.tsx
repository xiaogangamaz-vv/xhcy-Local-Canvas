import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { InputNumber, Slider } from "antd";

import i18n from "@/i18n";
import { ImageSettingsTheme } from "@/components/image-settings-panel";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { resolveModelRequestConfig, type AiConfig, type ReasoningEffort } from "@/stores/use-config-store";

const reasoningEffortOptions: ReasoningEffort[] = ["auto", "low", "medium", "high", "xhigh"];

/** 文本设置面板可写的键：seed 在面板边界用整数传递，落盘时由调用方转回 AiConfig 的字符串口径。 */
export type TextSettingKey = "reasoningEffort" | "temperature" | "topP" | "maxTokens" | "seed";
export type TextSettingValue = ReasoningEffort | number | undefined;

type TextSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (key: TextSettingKey, value: TextSettingValue) => void;
    theme: CanvasTheme;
    className?: string;
};

export function TextSettingsPanel({ config, onConfigChange, theme, className = "space-y-4" }: TextSettingsPanelProps) {
    const { t } = useTranslation();
    const seedValue = config.seed?.trim() ? Number(config.seed) : undefined;
    const seed = seedValue !== undefined && Number.isInteger(seedValue) ? seedValue : undefined;
    // 当前文本模型走 Responses 路径（openai 格式，含唯一渠道 ai.xhcyai.org）时
    // seed 无落点、平台静默丢弃：控件禁用并明示无效，不让用户以为锁定了随机性。
    // chat-completions（openai-compat）/ Gemini 路径 seed 真下发，控件照常可用。
    const seedIneffective = resolveModelRequestConfig(config, config.model || config.textModel).apiFormat === "openai";
    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                <div className="text-lg font-semibold">{t("settingsPanels.text.title")}</div>
                <div className="space-y-2.5">
                    <div className="text-sm font-medium" style={{ color: theme.node.muted }}>
                        {t("settingsPanels.text.reasoning")}
                    </div>
                    <div className="grid grid-cols-5 gap-2">
                        {reasoningEffortOptions.map((value) => (
                            <OptionPill key={value} selected={config.reasoningEffort === value} theme={theme} onClick={() => onConfigChange("reasoningEffort", value)}>
                                {t(`settingsPanels.common.${value}`)}
                            </OptionPill>
                        ))}
                    </div>
                </div>
                <SliderParam
                    label={t("settingsPanels.text.temperature")}
                    theme={theme}
                    min={0}
                    max={2}
                    step={0.1}
                    value={config.temperature}
                    placeholder={t("settingsPanels.text.unset")}
                    onChange={(value) => onConfigChange("temperature", value)}
                />
                <SliderParam
                    label={t("settingsPanels.text.topP")}
                    theme={theme}
                    min={0}
                    max={1}
                    step={0.05}
                    value={config.topP}
                    placeholder={t("settingsPanels.text.unset")}
                    onChange={(value) => onConfigChange("topP", value)}
                />
                <div className="space-y-2.5">
                    <div className="text-sm font-medium" style={{ color: theme.node.muted }}>
                        {t("settingsPanels.text.maxTokens")}
                    </div>
                    <InputNumber className="w-full" min={1} step={1} precision={0} value={config.maxTokens ?? null} placeholder={t("settingsPanels.text.unsetHint")} onChange={(value) => onConfigChange("maxTokens", value ?? undefined)} />
                </div>
                <div className="space-y-2.5">
                    <div className="text-sm font-medium" style={{ color: theme.node.muted }}>
                        {t("settingsPanels.text.seed")}
                    </div>
                    <InputNumber className="w-full" step={1} precision={0} disabled={seedIneffective} value={seed ?? null} placeholder={t("settingsPanels.text.unsetHint")} onChange={(value) => onConfigChange("seed", value ?? undefined)} />
                    {seedIneffective ? (
                        <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                            {t("settingsPanels.text.seedResponsesIneffective", { defaultValue: "当前模型走 Responses 路径，seed 无落点、平台会静默丢弃，此控件无效且不下发；要锁定随机性请改用温度/top_p，或换 chat-completions/Gemini 路径模型。" })}
                        </div>
                    ) : null}
                </div>
            </div>
        </ImageSettingsTheme>
    );
}

function SliderParam({ label, theme, min, max, step, value, placeholder, onChange }: { label: string; theme: CanvasTheme; min: number; max: number; step: number; value?: number; placeholder: string; onChange: (value: number | undefined) => void }) {
    return (
        <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-medium" style={{ color: theme.node.muted }}>
                    {label}
                </div>
                <InputNumber size="small" className="w-24" min={min} max={max} step={step} value={value ?? null} placeholder={placeholder} onChange={(next) => onChange(next ?? undefined)} />
            </div>
            <Slider min={min} max={max} step={step} value={value ?? min} onChange={(next) => onChange(Array.isArray(next) ? next[0] : next)} />
        </div>
    );
}

export function reasoningEffortLabel(value: ReasoningEffort) {
    return reasoningEffortOptions.includes(value) ? i18n.t(`settingsPanels.common.${value}`) : value;
}

function OptionPill({ selected, theme, onClick, children }: { selected: boolean; theme: CanvasTheme; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button"
            className="h-9 cursor-pointer rounded-full border px-2 text-sm transition hover:opacity-80"
            style={{ background: "transparent", borderColor: selected ? theme.node.text : theme.node.stroke, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={onClick}
        >
            {children}
        </button>
    );
}
