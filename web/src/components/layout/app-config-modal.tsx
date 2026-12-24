import { App, Button, Form, Input, Modal, Radio, Select, Switch } from "antd";
import { Download, Pencil, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { PanelTabs, StatusTag } from "@/components/panel-ui";
import { videoResolutionOptions } from "@/components/video-settings-panel";
import { ChannelEditorDrawer } from "@/components/layout/channel-editor-drawer";
import { ConfigLocalProxy } from "@/components/layout/config-local-proxy";
import { ConfigPromptSources } from "@/components/layout/config-prompt-sources";
import { ConfigLocalStorage } from "@/components/layout/config-local-storage";
import { exportAppConfig, importAppConfig } from "@/services/config-file";
import { syncChannelModels } from "@/lib/channel-model-sync";
import { audioFormatOptions, audioVoiceOptions, normalizeAudioSpeedValue } from "@/lib/audio-generation";
import { computeMediaSize, inferMediaRatio, inferMediaScale, mediaScaleOptions, parseVideoResolution } from "@/lib/media-size";
import {
    isSelectableTextModel,
    modelOptionLabel,
    modelOptionsFromChannels,
    normalizeModelOptionValue,
    selectableModelsByCapability,
    LOCAL_PROXY_PACKAGE,
    useConfigStore,
    type AiConfig,
    type ConfigTabKey,
    type ModelCapability,
    type ModelChannel,
} from "@/stores/use-config-store";
import { useCanvasPreferencesStore } from "@/stores/use-canvas-preferences-store";

type ModelGroup = {
    capability: ModelCapability;
    modelKey: "imageModel" | "videoModel" | "textModel" | "audioModel";
    labelKey: string;
};

const modelGroups: ModelGroup[] = [
    { capability: "image", modelKey: "imageModel", labelKey: "config.preferences.defaultImageModel" },
    { capability: "video", modelKey: "videoModel", labelKey: "config.preferences.defaultVideoModel" },
    { capability: "text", modelKey: "textModel", labelKey: "config.preferences.defaultTextModel" },
    { capability: "audio", modelKey: "audioModel", labelKey: "config.preferences.defaultAudioModel" },
];

export function AppConfigPanel({ showDoneButton = false, initialTab = "channels" }: { showDoneButton?: boolean; initialTab?: ConfigTabKey }) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const configInputRef = useRef<HTMLInputElement>(null);
    const [activeTab, setActiveTab] = useState<ConfigTabKey>(initialTab);
    const [editingChannelId, setEditingChannelId] = useState("");
    const config = useConfigStore((state) => state.config);
    // 悬停播放/默认工具是用户级观看偏好，与画布工具栏外观设置同一 store，不造第二份。
    const videoHoverPlay = useCanvasPreferencesStore((state) => state.videoHoverPlay);
    const setVideoHoverPlay = useCanvasPreferencesStore((state) => state.setVideoHoverPlay);
    const defaultCanvasTool = useCanvasPreferencesStore((state) => state.defaultCanvasTool);
    const setDefaultCanvasTool = useCanvasPreferencesStore((state) => state.setDefaultCanvasTool);
    const agentTextModels = selectableModelsByCapability(config, "text");
    const agentModelStale = Boolean(config.agentModel) && !isSelectableTextModel(config, config.agentModel);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const shouldPromptContinue = useConfigStore((state) => state.shouldPromptContinue);
    const setConfigDialogOpen = useConfigStore((state) => state.setConfigDialogOpen);
    const clearPromptContinue = useConfigStore((state) => state.clearPromptContinue);
    const soleChannel = config.channels[0] || null;
    const archivedChannels = [...(config.archivedChannels || []), ...config.channels.slice(1)];
    const editingChannel = soleChannel && editingChannelId === soleChannel.id ? soleChannel : null;
    const imageResolutionOptions = mediaScaleOptions.map((value) => ({ value, label: value === "auto" ? t("settingsPanels.common.auto") : value.toUpperCase() }));
    useEffect(() => setActiveTab(initialTab), [initialTab]);

    const saveConfig = (nextConfig: AiConfig) => {
        (Object.keys(nextConfig) as Array<keyof AiConfig>).forEach((key) => updateConfig(key, nextConfig[key]));
    };

    const finishConfig = () => {
        const ready = config.channels.some((channel) => channel.baseUrl.trim() && channel.apiKey.trim() && channel.models.length);
        setConfigDialogOpen(false);
        if (!ready) return;
        message.success(t(shouldPromptContinue ? "config.savedContinue" : "config.saved"));
        clearPromptContinue();
    };

    const loadConfigFile = async (file: File) => {
        try {
            const result = await importAppConfig(file);
            void syncChannelModels({ force: true });
            if (result.archivedChannelCount) message.warning(t("config.importedArchivedChannels", { count: result.archivedChannelCount, names: result.archivedChannelNames.join("、") }));
            else message.success(t("config.imported"));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("config.importFailed"));
        } finally {
            if (configInputRef.current) configInputRef.current.value = "";
        }
    };

    const updateChannels = (channels: ModelChannel[]) => saveConfig(withChannels(config, channels));

    const saveChannel = (channel: ModelChannel) => {
        updateChannels([channel]);
        if (channel.apiKey.trim()) void syncChannelModels({ force: true });
    };

    return (
        <>
            <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
                <div className="text-xs text-muted-foreground">{t("config.fileSecurity")}</div>
                <div className="flex gap-2">
                    <Button icon={<Upload className="size-4" />} onClick={() => configInputRef.current?.click()}>
                        {t("config.import")}
                    </Button>
                    <Button icon={<Download className="size-4" />} onClick={exportAppConfig}>
                        {t("config.export")}
                    </Button>
                    <input ref={configInputRef} type="file" accept="application/json,.json" className="hidden" onChange={(event) => event.target.files?.[0] && void loadConfigFile(event.target.files[0])} />
                </div>
            </div>
            <PanelTabs
                activeKey={activeTab}
                onChange={(key) => setActiveTab(key as ConfigTabKey)}
                items={[
                    {
                        key: "channels",
                        label: t("config.tabs.channels"),
                        children: (
                            <div>
                                <div className="mb-4 text-xs leading-5 text-muted-foreground">{t("config.channels.description")}</div>
                                {soleChannel ? (
                                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-card-foreground">
                                        <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className="truncate text-sm font-semibold">{soleChannel.name}</span>
                                                <StatusTag>{t("config.channels.sole")}</StatusTag>
                                            </div>
                                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                                <StatusTag>OpenAI</StatusTag>
                                                <StatusTag>{t("config.channels.modelCount", { count: soleChannel.models.length })}</StatusTag>
                                                <span className="min-w-0 truncate">{soleChannel.baseUrl}</span>
                                                {!soleChannel.apiKey.trim() ? <StatusTag tone="warning">{t("config.channels.missingKey", { defaultValue: "未填 API Key" })}</StatusTag> : null}
                                                <span>{soleChannel.modelsSyncedAt ? t("config.channels.syncedAt", { time: new Date(soleChannel.modelsSyncedAt).toLocaleString() }) : t("config.channels.notSynced")}</span>
                                            </div>
                                            <div className="mt-1.5 text-xs text-muted-foreground">{t("config.modelSync.scopeHint")}</div>
                                        </div>
                                        <Button size="small" icon={<Pencil className="size-3.5" />} onClick={() => setEditingChannelId(soleChannel.id)}>
                                            {t("common.edit")}
                                        </Button>
                                    </div>
                                ) : null}
                                {archivedChannels.length ? (
                                    <div role="note" className="mt-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs leading-5 text-amber-700 dark:text-amber-300">
                                        {t("config.channels.archivedNotice", { count: archivedChannels.length, names: archivedChannels.map((channel) => channel.name).join("、") })}
                                    </div>
                                ) : null}
                            </div>
                        ),
                    },
                    ...(LOCAL_PROXY_PACKAGE
                        ? [
                              {
                                  key: "local-proxy",
                                  label: t("config.tabs.localProxy"),
                                  children: <ConfigLocalProxy />,
                              },
                          ]
                        : []),
                    {
                        key: "preferences",
                        label: t("config.tabs.preferences"),
                        children: (
                            <Form layout="vertical" requiredMark={false}>
                                <div className="mb-3 text-sm font-semibold">{t("config.preferences.defaultModels")}</div>
                                <div className="mb-4 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                                    {modelGroups.map((group) => (
                                        <Form.Item key={group.modelKey} label={t(group.labelKey)} className="mb-0">
                                            <ModelPicker config={config} value={config[group.modelKey]} onChange={(model) => updateConfig(group.modelKey, model)} capability={group.capability} fullWidth />
                                        </Form.Item>
                                    ))}
                                </div>
                                <Form.Item
                                    label={t("config.preferences.defaultAgentModel")}
                                    extra={
                                        agentModelStale
                                            ? t("config.preferences.defaultAgentModelStale", { model: modelOptionLabel(config, config.agentModel) })
                                            : !agentTextModels.length
                                              ? t("config.preferences.defaultAgentModelNone")
                                              : t("config.preferences.defaultAgentModelDescription")
                                    }
                                    className="mb-4 md:max-w-md"
                                >
                                    <Select
                                        value={config.agentModel}
                                        onChange={(value) => updateConfig("agentModel", value)}
                                        options={[
                                            { value: "", label: t("config.preferences.defaultAgentModelFollow", { model: config.textModel ? modelOptionLabel(config, config.textModel) : t("config.preferences.defaultAgentModelUnset") }) },
                                            ...(agentModelStale ? [{ value: config.agentModel, label: `${modelOptionLabel(config, config.agentModel)} · ${t("config.preferences.defaultAgentModelUnavailable")}`, disabled: true }] : []),
                                            ...agentTextModels.map((model) => ({ value: model, label: modelOptionLabel(config, model) })),
                                        ]}
                                    />
                                </Form.Item>
                                <div className="mt-6 mb-3 text-sm font-semibold">{t("config.preferences.generation")}</div>
                                <div className="grid gap-4 md:grid-cols-4">
                                    <Form.Item label={t("config.preferences.canvasImageCount")} extra={t("config.preferences.canvasImageCountDescription")} className="mb-4">
                                        <Input
                                            type="number"
                                            min={1}
                                            max={15}
                                            value={config.canvasImageCount}
                                            onChange={(event) => updateConfig("canvasImageCount", event.target.value)}
                                            onBlur={(event) => updateConfig("canvasImageCount", normalizeImageCount(event.target.value))}
                                        />
                                    </Form.Item>
                                    <Form.Item label={t("config.preferences.imageResolution")} className="mb-4">
                                        <Select value={inferMediaScale(config.size)} options={imageResolutionOptions} onChange={(scale) => updateConfig("size", computeMediaSize(scale, inferMediaRatio(config.size)))} />
                                    </Form.Item>
                                    <Form.Item label={t("config.preferences.videoResolution")} className="mb-4">
                                        <Select value={parseVideoResolution(config.vquality)} options={videoResolutionOptions} onChange={(value) => updateConfig("vquality", value)} />
                                    </Form.Item>
                                    <Form.Item label={t("config.preferences.audioVoice")} className="mb-4">
                                        <Select value={config.audioVoice} options={audioVoiceOptions} onChange={(value) => updateConfig("audioVoice", value)} />
                                    </Form.Item>
                                    <Form.Item label={t("config.preferences.audioFormat")} className="mb-4">
                                        <Select value={config.audioFormat} options={audioFormatOptions} onChange={(value) => updateConfig("audioFormat", value)} />
                                    </Form.Item>
                                    <Form.Item label={t("config.preferences.audioSpeed")} className="mb-4">
                                        <Input
                                            type="number"
                                            min={0.25}
                                            max={4}
                                            step={0.05}
                                            value={config.audioSpeed}
                                            onChange={(event) => updateConfig("audioSpeed", event.target.value)}
                                            onBlur={(event) => updateConfig("audioSpeed", normalizeAudioSpeedValue(event.target.value))}
                                        />
                                    </Form.Item>
                                </div>
                                <Form.Item label={t("config.preferences.regenerateBehavior")} className="mb-4">
                                    <Radio.Group value={config.nodeRegenerateBehavior} onChange={(event) => updateConfig("nodeRegenerateBehavior", event.target.value)} className="flex flex-col gap-2">
                                        <Radio value="overwrite">
                                            <span className="block text-sm font-medium">{t("config.preferences.regenerateBehaviorOverwrite")}</span>
                                            <span className="mt-0.5 block text-xs opacity-60">{t("config.preferences.regenerateBehaviorOverwriteDescription")}</span>
                                        </Radio>
                                        <Radio value="new-node">
                                            <span className="block text-sm font-medium">{t("config.preferences.regenerateBehaviorNewNode")}</span>
                                            <span className="mt-0.5 block text-xs opacity-60">{t("config.preferences.regenerateBehaviorNewNodeDescription")}</span>
                                        </Radio>
                                    </Radio.Group>
                                </Form.Item>
                                <div className="mt-6 mb-3 text-sm font-semibold">{t("config.preferences.canvas")}</div>
                                <Form.Item label={t("config.preferences.defaultCanvasTool")} extra={t("config.preferences.defaultCanvasToolDescription")} className="mb-4 md:max-w-md">
                                    <Radio.Group value={defaultCanvasTool} onChange={(event) => setDefaultCanvasTool(event.target.value)} className="flex gap-4">
                                        <Radio value="pan">{t("canvas.toolbar.pan")}</Radio>
                                        <Radio value="select">{t("canvas.toolbar.select")}</Radio>
                                    </Radio.Group>
                                </Form.Item>
                                <Form.Item className="mb-4">
                                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-muted/40 px-4 py-3">
                                        <span className="text-sm">{t("canvas.toolbar.videoHoverPlay")}</span>
                                        <Switch checked={videoHoverPlay} onChange={setVideoHoverPlay} />
                                    </div>
                                </Form.Item>
                                <Form.Item className="mb-4">
                                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-muted/40 px-4 py-3">
                                        <span className="text-sm">{t("config.preferences.autoFocusOnSelect")}</span>
                                        <Switch checked={config.autoFocusOnSelect} onChange={(checked) => updateConfig("autoFocusOnSelect", checked)} />
                                    </div>
                                </Form.Item>
                                <Form.Item label={t("config.preferences.audioInstructions")} className="mb-4">
                                    <Input.TextArea rows={2} value={config.audioInstructions} placeholder={t("config.preferences.audioInstructionsPlaceholder")} onChange={(event) => updateConfig("audioInstructions", event.target.value)} />
                                </Form.Item>
                                <Form.Item label={t("config.preferences.systemPrompt")} className="mb-0">
                                    <Input.TextArea rows={4} value={config.systemPrompt} placeholder={t("config.preferences.systemPromptPlaceholder")} onChange={(event) => updateConfig("systemPrompt", event.target.value)} />
                                </Form.Item>
                            </Form>
                        ),
                    },
                    {
                        key: "prompt-sources",
                        label: t("config.tabs.promptSources"),
                        children: <ConfigPromptSources />,
                    },
                    {
                        key: "local-storage",
                        label: t("config.tabs.localStorage"),
                        children: <ConfigLocalStorage active={activeTab === "local-storage"} />,
                    },
                ]}
            />
            {showDoneButton ? (
                <div className="mt-4 flex justify-end">
                    <Button type="primary" onClick={finishConfig}>
                        {t("common.done")}
                    </Button>
                </div>
            ) : null}
            <ChannelEditorDrawer open={Boolean(editingChannel)} channel={editingChannel} onSave={saveChannel} onClose={() => setEditingChannelId("")} />
        </>
    );
}

export function AppConfigModal() {
    const { t } = useTranslation();
    const isConfigOpen = useConfigStore((state) => state.isConfigOpen);
    const configTab = useConfigStore((state) => state.configTab);
    const setConfigDialogOpen = useConfigStore((state) => state.setConfigDialogOpen);
    return (
        <Modal
            title={
                <div>
                    <div className="text-lg font-semibold">{t("config.title")}</div>
                    <div className="mt-1 text-xs font-normal text-muted-foreground">{t("config.modalDescription")}</div>
                </div>
            }
            open={isConfigOpen}
            width={980}
            centered
            onCancel={() => setConfigDialogOpen(false)}
            styles={{ body: { maxHeight: "72vh", overflowY: "auto", paddingRight: 12 } }}
            classNames={{ body: "thin-scrollbar" }}
            footer={null}
        >
            <AppConfigPanel showDoneButton initialTab={configTab} />
        </Modal>
    );
}

function withChannels(config: AiConfig, channels: ModelChannel[]): AiConfig {
    const next: AiConfig = {
        ...config,
        channels,
        models: modelOptionsFromChannels(channels),
        baseUrl: channels[0]?.baseUrl || config.baseUrl,
        apiKey: channels[0]?.apiKey || "",
        apiFormat: "openai",
    };
    return {
        ...next,
        imageModel: pickDefaultModel(next, "image", config.imageModel),
        videoModel: pickDefaultModel(next, "video", config.videoModel),
        textModel: pickDefaultModel(next, "text", config.textModel),
        audioModel: pickDefaultModel(next, "audio", config.audioModel),
    };
}

function pickDefaultModel(config: AiConfig, capability: ModelCapability, current: string) {
    const options = selectableModelsByCapability(config, capability);
    const normalized = normalizeModelOptionValue(current, config.channels);
    return options.includes(normalized) ? normalized : options[0] || "";
}

function normalizeImageCount(value: string) {
    return String(Math.max(1, Math.min(15, Math.floor(Math.abs(Number(value)) || 3))));
}
