import { useEffect, useId, useMemo, useState } from "react";
import { Cpu } from "lucide-react";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { ModelSyncFooter } from "@/components/model-sync-footer";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { isNonGenerativeAudioModel } from "@/lib/canvas/audio-unlock";
import { isGeminiUpstreamAuthBlockedModel } from "@/lib/model-capabilities";
import { modelAvailability, modelOptionLabel, modelOptionName, modelOptionsByCapability, type AiConfig, type ModelCapability } from "@/stores/use-config-store";

type ModelPickerProps = {
    config: AiConfig;
    value?: string;
    onChange: (model: string) => void;
    capability?: ModelCapability;
    className?: string;
    fullWidth?: boolean;
    placeholder?: string;
    onMissingConfig?: () => void;
};

export function ModelPicker({ config, value, onChange, capability, className, fullWidth = false, placeholder, onMissingConfig }: ModelPickerProps) {
    const { t } = useTranslation();
    const pickerId = useId();
    const [open, setOpen] = useState(false);
    // 选项全集含渠道未返回的缺失模型（标注+禁用，不静默消失）；无能力过滤时当前值也保留可见。
    const options = useMemo(() => {
        const listed = modelOptionsByCapability(config, capability);
        const seen = new Set(listed.map((option) => option.value));
        const extra = config.channelMode === "local" && !capability && value && !seen.has(value) ? [{ value, custom: false, missing: modelAvailability(config, value) === "missing" }] : [];
        return [...extra, ...listed];
    }, [capability, config, value]);
    const current = value || "";
    const pickerPlaceholder = placeholder || t("settingsPanels.model.select");
    const currentMissing = Boolean(current) && modelAvailability(config, current) === "missing";
    const currentLabel = current ? `${modelOptionLabel(config, current)}${currentMissing ? ` · ${t("config.customModels.missingTag", { defaultValue: "渠道未返回/不可用" })}` : ""}` : pickerPlaceholder;

    useEffect(() => {
        const closeOtherPicker = (event: Event) => {
            if ((event as CustomEvent<string>).detail !== pickerId) setOpen(false);
        };
        window.addEventListener("model-picker-open", closeOtherPicker);
        return () => window.removeEventListener("model-picker-open", closeOtherPicker);
    }, [pickerId]);

    return (
        <Select
            open={open}
            value={current}
            onOpenChange={(nextOpen) => {
                if (nextOpen && !options.length && config.channelMode === "local") onMissingConfig?.();
                if (nextOpen) window.dispatchEvent(new CustomEvent("model-picker-open", { detail: pickerId }));
                setOpen(nextOpen);
            }}
            onValueChange={onChange}
        >
            <SelectTrigger
                className={cn(
                    "canvas-composer-model-picker h-8 w-fit max-w-full gap-2 rounded-full border border-input bg-transparent px-3 text-sm font-normal shadow-sm transition-colors",
                    fullWidth ? "w-full min-w-0 justify-start" : "min-w-[9rem] justify-start",
                    "data-[state=open]:border-ring data-[state=open]:ring-2 data-[state=open]:ring-ring/20",
                    className,
                )}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                title={currentLabel}
            >
                <ModelIcon model={current} />
                <span className="canvas-model-picker-text min-w-0 flex-1 truncate text-left">{currentLabel}</span>
            </SelectTrigger>
            <SelectContent
                data-canvas-no-zoom
                className="z-[1200] w-80 max-w-[calc(100vw-24px)] rounded-xl border border-border/70 bg-popover p-1 shadow-xl"
                position="popper"
                align="start"
                side="bottom"
                sideOffset={6}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
            >
                {options.length ? (
                    options.map((option) => (
                        <SelectItem key={option.value} value={option.value} disabled={option.missing} textValue={modelOptionLabel(config, option.value)}>
                            <ModelLabel config={config} model={option.value} custom={option.custom} missing={option.missing} />
                        </SelectItem>
                    ))
                ) : (
                    <SelectItem value="__empty__" disabled>
                        {emptyModelLabel(config, capability)}
                    </SelectItem>
                )}
                {capability === "audio" && config.channels.some((channel) => channel.models.some((model) => model.capability === "audio" && isNonGenerativeAudioModel(model.name))) ? (
                    <div className="px-2 py-1.5 text-xs opacity-70">{t("settingsPanels.model.audioNonGenerativeExcluded", { defaultValue: "Speech-to-Text / voice-clone / voice-design / audio-file 不是音频生成模型（选中生成必 400），已从这里排除：转写、克隆、设计请走对应入口，生成配音选 speech-2.8-hd/turbo。" })}</div>
                ) : null}
                {options.some((option) => option.missing) ? (
                    <div className="px-2 py-1.5 text-xs opacity-70">{t("config.customModels.missingHint", { defaultValue: "标「渠道未返回/不可用」的模型是已配置但最近一次渠道拉取未返回：重新拉取、改选其他模型，或在渠道设置里把它转为自定义模型。" })}</div>
                ) : null}
                <ModelSyncFooter />
            </SelectContent>
        </Select>
    );
}

function emptyModelLabel(config: AiConfig, capability?: ModelCapability) {
    const label = capability ? i18n.t(`settingsPanels.model.capabilities.${capability}`) : "";
    if (capability && config.models.length) return i18n.t("settingsPanels.model.assign", { capability: label });
    return config.models.length ? i18n.t("settingsPanels.model.noMatch", { capability: label }) : i18n.t("settingsPanels.model.addFirst");
}

function ModelLabel({ config, model, custom, missing }: { config: AiConfig; model: string; custom?: boolean; missing?: boolean }) {
    const { t } = useTranslation();
    return (
        <span className="flex min-w-0 items-center gap-2">
            <ModelIcon model={model} />
            <span className="truncate">{modelOptionLabel(config, model)}</span>
            {isGeminiUpstreamAuthBlockedModel(modelOptionName(model)) ? <span className="shrink-0 text-xs opacity-70">{t("settingsPanels.model.geminiAuthBlockedTag", { defaultValue: "上游鉴权 403·避让" })}</span> : null}
            {missing ? <span className="shrink-0 text-xs opacity-70">{t("config.customModels.missingTag", { defaultValue: "渠道未返回/不可用" })}</span> : null}
            {custom && !missing ? <span className="shrink-0 text-xs opacity-70">{t("config.customModels.customTag", { defaultValue: "自定义" })}</span> : null}
        </span>
    );
}

function ModelIcon({ model }: { model: string }) {
    const icon = resolveModelIcon(modelOptionName(model));
    return icon ? <img src={icon} alt="" className="size-4 shrink-0 dark:invert" /> : <Cpu className="size-4 shrink-0 opacity-70" />;
}

function resolveModelIcon(model: string) {
    const name = model.toLowerCase();
    if (name.includes("claude") || name.includes("anthropic")) return "/icons/claude.svg";
    if (name.includes("gemini") || name.includes("google")) return "/icons/gemini.svg";
    if (name.includes("gpt") || name.includes("openai")) return "/icons/openai.svg";
    if (name.includes("grok") || name.includes("grok")) return "/icons/grok.svg";
    if (name.includes("deepseek") || name.includes("deepseek")) return "/icons/deepseek.svg";
    if (name.includes("glm") || name.includes("glm")) return "/icons/glm.svg";
    return "";
}
