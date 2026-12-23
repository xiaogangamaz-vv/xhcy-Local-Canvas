import { ArrowUp, Image as ImageIcon, LoaderCircle, MessageSquare, Music2, Settings2, Square, Video } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { defaultConfig, resolveModelForCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { GenerationConfigHint } from "./generation-config-hint";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import { insertVideoPresetPrompt } from "@/lib/canvas/video-camera-presets";
import { CanvasTextSettingsPopover } from "./canvas-text-settings-popover";
import type { TextSettingKey, TextSettingValue } from "@/components/text-settings-panel";
import type { CanvasGenerationMode, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

type CanvasConfigNodePanelProps = {
    node: CanvasNodeData;
    isRunning: boolean;
    inputSummary: { textCount: number; imageCount: number; videoCount: number; audioCount: number };
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onGenerate: (nodeId: string) => void;
    onStop: (nodeId: string) => void;
    onComposerToggle: () => void;
};

/**
 * 配置节点卡面（批2 CF01/CF08/CF18 双面统一）：标题只在框外标题行，卡内不再重复；
 * 模式/输入计数/模型/参数/生成全部用下方宽面板同一套扁平胶囊语言（无 antd
 * Segmented/primary 方钮、无灰底 chips），生成钮白色胶囊无价格，与 composer 同构。
 */
export function CanvasConfigNodePanel({ node, isRunning, inputSummary, onConfigChange, onGenerate, onStop, onComposerToggle }: CanvasConfigNodePanelProps) {
    const { t } = useTranslation();
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const mode = node.metadata?.generationMode || "image";
    const config = buildConfigNodeConfig(globalConfig, node, mode);
    const configReady = isAiConfigReady(config, config.model);
    const hasAnyInput = Boolean(inputSummary.textCount || inputSummary.imageCount || inputSummary.videoCount || inputSummary.audioCount);
    const hasComposerContent = Boolean((node.metadata?.composerContent ?? node.metadata?.prompt ?? "").trim());
    const canGenerate = hasComposerContent || (mode === "audio" ? inputSummary.textCount > 0 : hasAnyInput);
    const modes = [
        { value: "image" as const, icon: <ImageIcon className="size-3.5" />, label: t("canvas.configNode.image") },
        { value: "text" as const, icon: <MessageSquare className="size-3.5" />, label: t("canvas.configNode.text") },
        { value: "video" as const, icon: <Video className="size-3.5" />, label: t("canvas.configNode.video") },
        { value: "audio" as const, icon: <Music2 className="size-3.5" />, label: t("canvas.configNode.audio") },
    ];

    return (
        <div className="flex h-full w-full cursor-move flex-col px-3.5 pb-3.5 pt-3.5 text-sm" style={{ color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
            <div className="mb-2.5 flex items-center gap-2" onMouseDown={(event) => event.stopPropagation()}>
                <div className="flex items-center gap-1" role="tablist" aria-label={t("canvas.configNode.title")}>
                    {modes.map((item) => (
                        <button
                            key={item.value}
                            type="button"
                            role="tab"
                            aria-selected={mode === item.value}
                            className="flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-xs font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={mode === item.value ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.muted }}
                            onClick={() => onConfigChange(node.id, { generationMode: item.value })}
                        >
                            {item.icon}
                            {item.label}
                        </button>
                    ))}
                </div>
            </div>

            <div className="mb-2.5 flex items-center gap-x-2.5 whitespace-nowrap text-[11px]" style={{ color: theme.node.muted }} onMouseDown={(event) => event.stopPropagation()}>
                <span>
                    {t("canvas.configNode.prompt")} <span className="font-medium" style={{ color: theme.node.text }}>{t("canvas.configNode.items", { count: inputSummary.textCount })}</span>
                </span>
                <span>
                    {t("canvas.configNode.references")} <span className="font-medium" style={{ color: theme.node.text }}>{t("canvas.configNode.images", { count: inputSummary.imageCount })}</span>
                </span>
                <span>
                    {t("canvas.configNode.videoReferences")} <span className="font-medium" style={{ color: theme.node.text }}>{t("canvas.configNode.items", { count: inputSummary.videoCount })}</span>
                </span>
                <span>
                    {t("canvas.configNode.audioReferences")} <span className="font-medium" style={{ color: theme.node.text }}>{t("canvas.configNode.items", { count: inputSummary.audioCount })}</span>
                </span>
                <button type="button" className="ml-auto flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2 text-[11px] font-medium transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.muted }} onClick={onComposerToggle}>
                    <Settings2 className="size-3.5" />
                    {t("canvas.configNode.compose")}
                </button>
            </div>

            <ConfigModelControls node={node} config={config} mode={mode} onConfigChange={onConfigChange} />

            <div className="mt-auto">
                <GenerationConfigHint config={config} className="mb-2" />
            </div>
            <ConfigGenerateButton
                isRunning={isRunning}
                disabled={!isRunning && !canGenerate}
                fullWidth
                onClick={() => (isRunning ? onStop(node.id) : configReady ? onGenerate(node.id) : openConfigDialog(true))}
            />
        </div>
    );
}

/** 模型胶囊 + 参数弹层钮（卡面与 composer 共用同一实现，批2 双面统一）。 */
export function ConfigModelControls({ node, config, mode, onConfigChange, compact = false }: { node: CanvasNodeData; config: AiConfig; mode: CanvasGenerationMode; onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void; compact?: boolean }) {
    const { i18n } = useTranslation();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const paramsButtonClass = "canvas-compact-control !h-10 !w-full !justify-start !rounded-full !px-3";
    return (
        <div className={`grid min-w-0 cursor-default items-center gap-2 ${compact ? "grid-cols-[minmax(0,190px)_minmax(0,170px)]" : "grid-cols-[minmax(0,1fr)_148px]"}`} onMouseDown={(event) => event.stopPropagation()}>
            <ModelPicker className="canvas-compact-control h-10" config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability={mode} onMissingConfig={() => openConfigDialog(true)} fullWidth />
            {mode === "video" ? (
                <CanvasVideoSettingsPopover
                    config={config}
                    placement="topRight"
                    buttonClassName={paramsButtonClass}
                    onConfigChange={(key, value) => onConfigChange(node.id, videoConfigPatch(key, value))}
                    onInsertPrompt={(fragment, insertMode) => {
                        const result = insertVideoPresetPrompt(node.metadata?.composerContent ?? node.metadata?.prompt ?? "", fragment, insertMode, i18n.language);
                        if (result.inserted) onConfigChange(node.id, { composerContent: result.prompt });
                        return result.inserted;
                    }}
                />
            ) : mode === "image" ? (
                <CanvasImageSettingsPopover config={config} placement="topRight" autoAdjustOverflow={false} buttonClassName={paramsButtonClass} onConfigChange={(key, value) => onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : { [key]: value })} />
            ) : mode === "audio" ? (
                <CanvasAudioSettingsPopover config={config} placement="topRight" buttonClassName={paramsButtonClass} onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))} />
            ) : (
                <CanvasTextSettingsPopover config={config} count={node.metadata?.textCount || 1} placement="topRight" buttonClassName={paramsButtonClass} onConfigChange={(key, value) => onConfigChange(node.id, textConfigPatch(key, value))} onCountChange={(textCount) => onConfigChange(node.id, { textCount })} />
            )}
        </div>
    );
}

/** 白色胶囊生成钮（无价格，画布无价格口径；运行中红底停止），与提示词面板同形。 */
export function ConfigGenerateButton({ isRunning, disabled, fullWidth = false, onClick }: { isRunning: boolean; disabled: boolean; fullWidth?: boolean; onClick: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <button
            type="button"
            className={`flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full px-4 text-[13px] font-semibold transition enabled:hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40 ${fullWidth ? "w-full" : ""}`}
            style={isRunning ? { background: theme.error.strong, color: theme.node.panel } : { background: theme.node.activeStroke, color: theme.node.panel }}
            disabled={disabled}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={onClick}
        >
            {isRunning ? (
                <>
                    <LoaderCircle className="size-4 animate-spin" />
                    <Square className="size-3.5 fill-current" />
                    <span>{t("canvas.configNode.stop")}</span>
                </>
            ) : (
                <>
                    <ArrowUp className="size-4" />
                    <span>{t("canvas.configNode.generate")}</span>
                </>
            )}
        </button>
    );
}

export function buildConfigNodeConfig(globalConfig: AiConfig, node: CanvasNodeData, mode: CanvasGenerationMode): AiConfig {
    return {
        ...globalConfig,
        model: resolveModelForCapability(globalConfig, node.metadata?.model, mode),
        reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort,
        temperature: node.metadata?.temperature ?? globalConfig.temperature,
        topP: node.metadata?.topP ?? globalConfig.topP,
        maxTokens: node.metadata?.maxTokens ?? globalConfig.maxTokens,
        seed: node.metadata?.seed ?? globalConfig.seed,
        quality: node.metadata?.quality || globalConfig.quality || defaultConfig.quality,
        size: node.metadata?.size || globalConfig.size || defaultConfig.size,
        background: node.metadata?.background ?? globalConfig.background ?? defaultConfig.background,
        videoSeconds: node.metadata?.seconds || globalConfig.videoSeconds || defaultConfig.videoSeconds,
        vquality: node.metadata?.vquality || globalConfig.vquality || defaultConfig.vquality,
        videoGenerateAudio: node.metadata?.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node.metadata?.watermark || globalConfig.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node.metadata?.videoMode || globalConfig.videoMode || defaultConfig.videoMode,
        videoSubMode: node.metadata?.videoSubMode ?? globalConfig.videoSubMode,
        videoModelVersion: node.metadata?.videoModelVersion ?? globalConfig.videoModelVersion,
        videoMotionMode: node.metadata?.videoMotionMode ?? globalConfig.videoMotionMode,
        videoTtsSpeakerId: node.metadata?.videoTtsSpeakerId ?? globalConfig.videoTtsSpeakerId,
        videoTtsContent: node.metadata?.videoTtsContent ?? globalConfig.videoTtsContent,
        videoRestyleId: node.metadata?.videoRestyleId ?? globalConfig.videoRestyleId,
        videoOriginalSound: node.metadata?.videoOriginalSound ?? globalConfig.videoOriginalSound,
        videoKeyframeId: node.metadata?.videoKeyframeId ?? globalConfig.videoKeyframeId,
        videoMaskId: node.metadata?.videoMaskId ?? globalConfig.videoMaskId,
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        audioEmotion: node.metadata?.audioEmotion ?? globalConfig.audioEmotion,
        audioPitch: node.metadata?.audioPitch ?? globalConfig.audioPitch,
        audioVol: node.metadata?.audioVol ?? globalConfig.audioVol,
        audioModifyPitch: node.metadata?.audioModifyPitch ?? globalConfig.audioModifyPitch,
        audioModifyIntensity: node.metadata?.audioModifyIntensity ?? globalConfig.audioModifyIntensity,
        audioModifyTimbre: node.metadata?.audioModifyTimbre ?? globalConfig.audioModifyTimbre,
        audioSoundEffect: node.metadata?.audioSoundEffect ?? globalConfig.audioSoundEffect,
        count: String(node.metadata?.count || (mode === "image" ? globalConfig.canvasImageCount || globalConfig.count : globalConfig.count) || defaultConfig.count),
    };
}

export function textConfigPatch(key: TextSettingKey, value: TextSettingValue): Partial<CanvasNodeMetadata> {
    if (key === "reasoningEffort") return { reasoningEffort: value as CanvasNodeMetadata["reasoningEffort"] };
    if (key === "seed") return { seed: value === undefined ? "" : String(value) };
    return { [key]: value } as Partial<CanvasNodeMetadata>;
}

export function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "count") return { count: Number(value) || 1 };
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoMode") return { videoMode: value };
    return { [key]: value };
}

export function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    // CanvasAudioSettingKey 与节点 metadata 字段同名（含 MiniMax 语音参数），直落同名字段。
    return { [key]: value };
}
