import { useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { nanoid } from "nanoid";

import i18n from "@/i18n";
import { isNonGenerativeAudioModel } from "@/lib/canvas/audio-unlock";
import { matchesAnyKeyword } from "@/lib/keyword-match";

export type ApiCallFormat = "openai" | "gemini" | "openai-compat" | "minimax";
export type ModelCapability = "image" | "video" | "text" | "audio";
export type ReasoningEffort = "auto" | "low" | "medium" | "high" | "xhigh";

export type ChannelModel = {
    name: string;
    capability: ModelCapability;
    script?: string;
    /** 人工标注是否支持图片输入（视觉）：true/false 为人工结论，undefined 表示自动识别（注册表/名字启发式）。 */
    vision?: boolean;
    /** 手动添加的自定义模型 ID：渠道模型列表未必返回，生成仍走本渠道请求路径，不因拉取未返回而标缺失。 */
    custom?: boolean;
    /** 最近一次渠道拉取未返回该已配置模型：保留配置并在选择器标注「渠道未返回/不可用」，不静默消失、不假装可用。 */
    missing?: boolean;
    /** 能力类型由用户在渠道编辑器人工指定：自动同步时不再按名字重猜覆盖。 */
    capabilityManual?: boolean;
};

export type ModelChannel = {
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    models: ChannelModel[];
    /** 用户在模型选择里明确取消勾选/移除过的模型名：自动同步不再把它们加回来（手动重新勾选可恢复）。 */
    dismissedModelNames?: string[];
    /** 最近一次自动同步成功的时间戳（ms）：节流与选择器状态明示用。 */
    modelsSyncedAt?: number;
};

export type AiConfig = {
    channelMode: "remote" | "local";
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    channels: ModelChannel[];
    /** 唯一渠道化后停用的旧渠道：只保留在本机配置/导出文件中，不参与模型选择、同步或生成。 */
    archivedChannels?: ModelChannel[];
    model: string;
    imageModel: string;
    videoModel: string;
    textModel: string;
    /** 内置 Agent 默认模型（渠道编码值）；空 = 跟随默认文本模型。只认 text 能力模型，失效时回退文本模型并在设置里明示。 */
    agentModel: string;
    audioModel: string;
    audioVoice: string;
    audioFormat: string;
    audioSpeed: string;
    audioInstructions: string;
    /** MiniMax 原生语音可选参数（情绪/音高/音量/音色修正/音效，口径见 lib/audio-generation）：
     * 可选字段，缺省/空串 = 不发送；值来自节点 metadata 合并，全局设置不提供入口。 */
    audioEmotion?: string;
    audioPitch?: string;
    audioVol?: string;
    audioModifyPitch?: string;
    audioModifyIntensity?: string;
    audioModifyTimbre?: string;
    audioSoundEffect?: string;
    videoSeconds: string;
    vquality: string;
    videoGenerateAudio: string;
    videoWatermark: string;
    videoMode: string;
    /** 平台契约视频模型专属参数（PixVerse，口径见 services/api/video-model-contract）：可选字段，
     * 缺省/空串 = 不发送；值来自节点 metadata 合并，全局设置不提供入口。 */
    videoSubMode?: string;
    videoModelVersion?: string;
    videoMotionMode?: string;
    videoTtsSpeakerId?: string;
    videoTtsContent?: string;
    videoRestyleId?: string;
    videoOriginalSound?: string;
    videoKeyframeId?: string;
    videoMaskId?: string;
    systemPrompt: string;
    reasoningEffort: ReasoningEffort;
    models: string[];
    quality: string;
    size: string;
    background: string;
    /** 图片 seed（空 = 随机）与负面提示词：全局设置不提供入口，值来自节点 metadata 经 buildGenerationConfig 合并；可选字段，缺省即未设置。文本路径另复用 seed 字段：整数文本解析后以 seed 下发（见 services/api/image.ts 的文本参数组装）。 */
    seed?: string;
    negativePrompt?: string;
    /** 图层分离 size 档位（auto/1K/1.5K/2K，默认 auto）：可选字段，值来自全局设置或节点 metadata 合并。 */
    layerSizeTier?: string;
    /** 文本生成参数（温度 0–2 / top_p 0–1 / 最大 token 正整数）：未设置即不发送，不给默认值填充；值来自全局配置或节点 metadata 合并。 */
    temperature?: number;
    topP?: number;
    maxTokens?: number;
    count: string;
    canvasImageCount: string;
    proxyEnabled: boolean;
    proxyUrl: string;
    nodeRegenerateBehavior: "new-node" | "overwrite";
    autoFocusOnSelect: boolean;
};

export type ConfigTabKey = "channels" | "local-proxy" | "preferences" | "prompt-sources" | "local-storage";

export type ChannelCredentialsImportResult = {
    status: "created" | "updated" | "missing-base-url" | "invalid-base-url" | "unsupported-channel";
    channelName?: string;
};

export const CONFIG_STORE_KEY = "xhcy-canvas:ai_config_store";
/** 配置存储格式版本（zustand persist version）：新写入带版本号；旧数据无版本号按 merge 归一载入。 */
export const CONFIG_STORE_VERSION = 1;
export const configStoreBackupKey = (version: number | string) => `${CONFIG_STORE_KEY}:backup:v${version}`;
const CHANNEL_MODEL_SEPARATOR = "::";
const OPENAI_BASE_URL = "https://api.openai.com";
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
/** 画布唯一 API 中转渠道（用户 2026-12-24 定版）：只填 Key，地址与协议不开放编辑。 */
export const XHCY_CHANNEL_NAME = "ai.xhcyai.org";
export const XHCY_CHANNEL_HOST = "ai.xhcyai.org";
export const XHCY_CHANNEL_BASE_URL = "https://ai.xhcyai.org/v1";
// 白标：本地代理转发工具的 npm 包名。留空则不显示「本地代理」页签，
// 需要时用 VITE_PROXY_PACKAGE 指向自己发布的转发工具。
export const LOCAL_PROXY_PACKAGE = import.meta.env.VITE_PROXY_PACKAGE || "";
export const DEFAULT_LOCAL_PROXY_URL = "http://127.0.0.1:23210";

export const defaultConfig: AiConfig = {
    channelMode: "local",
    baseUrl: XHCY_CHANNEL_BASE_URL,
    apiKey: "",
    apiFormat: "openai",
    channels: [
        {
            id: "default",
            name: XHCY_CHANNEL_NAME,
            baseUrl: XHCY_CHANNEL_BASE_URL,
            apiKey: "",
            apiFormat: "openai",
            // 不预置猜测模型：填 Key 后自动同步令牌可见名单，避免把令牌未包含的模型假装可用。
            models: [],
        },
    ],
    model: "",
    imageModel: "",
    videoModel: "",
    textModel: "",
    agentModel: "",
    audioModel: "",
    audioVoice: "alloy",
    audioFormat: "mp3",
    audioSpeed: "1",
    audioInstructions: "",
    videoSeconds: "6",
    vquality: "720",
    videoGenerateAudio: "true",
    videoWatermark: "false",
    videoMode: "frames",
    systemPrompt: "",
    reasoningEffort: "auto",
    models: [],
    quality: "auto",
    size: "1:1",
    background: "",
    count: "1",
    canvasImageCount: "3",
    proxyEnabled: false,
    proxyUrl: DEFAULT_LOCAL_PROXY_URL,
    nodeRegenerateBehavior: "new-node",
    autoFocusOnSelect: false,
};

type ConfigStore = {
    config: AiConfig;
    isConfigOpen: boolean;
    configTab: ConfigTabKey;
    shouldPromptContinue: boolean;
    updateConfig: <K extends keyof AiConfig>(key: K, value: AiConfig[K]) => void;
    importChannelCredentials: (input: { baseUrl?: string | null; apiKey?: string | null }) => ChannelCredentialsImportResult;
    isAiConfigReady: (config: AiConfig, model: string) => boolean;
    openConfigDialog: (shouldPromptContinue?: boolean, tab?: ConfigTabKey) => void;
    setConfigDialogOpen: (isOpen: boolean) => void;
    clearPromptContinue: () => void;
};

// pixverse 全系 11 模型均为视频输出（lipsync/avatar/motion-control 等 id 不含 video 字样，
// 不加此词会被误判为 text/image/audio 而进不了视频模型选择器）。
const VIDEO_KEYWORDS = ["video", "sora", "veo", "kling", "wan", "hailuo", "pixverse"];

export function boolConfig(value: string, fallback: boolean) {
    return value ? value === "true" : fallback;
}
// soundtrack 单列：整词匹配后 sound 不再子串命中 soundtrack-*，显式保留原口径。
const AUDIO_KEYWORDS = ["audio", "tts", "speech", "voice", "music", "sound", "soundtrack"];
const IMAGE_KEYWORDS = ["seedream", "gpt-image", "image", "dall-e", "dalle", "imagen", "flux", "sdxl", "stable-diffusion", "midjourney"];

/**
 * Best-effort default capability for a freshly fetched model name; user can override in the channel editor.
 * 英文关键词整词匹配（#12c）：music 不命中 musical、voice 不命中 invoice、wan 不命中 wander；
 * 版本数字粘连仍命中（veo3 / wan2.2 / flux1），口径见 lib/keyword-match。
 */
// 精确 ID 模态表（2026-12-21 现网公开目录核对）：这些 id 不含模态关键词、整词匹配会误判
// text，进不了对应选择器。精确 ID 优先于关键词，只认全名（去空白、大小写不敏感），
// 不做前缀/子串匹配，避免误伤对话模型（如 gemini-3.8-flash、deepseek-* 仍判 text）。
const EXACT_VIDEO_MODEL_IDS = new Set(["happywan", "happywan-prime", "minimax-h3", "minimax-h3-lite", "minimax-h3-manju", "magi-2"]);
const EXACT_IMAGE_MODEL_IDS = new Set(["nano-banana-2", "nano-banana-pro", "gemini-nano-banana-2.1", "gemini-nano-banana-3", "gemini-2.5-flash-image"]);

export function guessCapability(name: string): ModelCapability {
    const exact = name.trim().toLowerCase();
    if (EXACT_VIDEO_MODEL_IDS.has(exact)) return "video";
    if (EXACT_IMAGE_MODEL_IDS.has(exact)) return "image";
    if (matchesAnyKeyword(name, VIDEO_KEYWORDS)) return "video";
    if (matchesAnyKeyword(name, AUDIO_KEYWORDS)) return "audio";
    if (matchesAnyKeyword(name, IMAGE_KEYWORDS)) return "image";
    return "text";
}

function findChannelModel(config: AiConfig, value: string): { channel: ModelChannel; model: ChannelModel } | null {
    const decoded = decodeChannelModel(value);
    const name = decoded?.model || value;
    const channel = decoded ? config.channels.find((item) => item.id === decoded.channelId) : config.channels.find((item) => item.models.some((model) => model.name === name));
    const model = channel?.models.find((item) => item.name === name);
    return channel && model ? { channel, model } : null;
}

export function modelCapabilityOf(config: AiConfig, value: string): ModelCapability | undefined {
    return findChannelModel(config, value)?.model.capability;
}

export function modelMatchesCapability(config: AiConfig, value: string, capability?: ModelCapability) {
    if (!capability) return true;
    return modelCapabilityOf(config, value) === capability;
}

export function resolveModelForCapability(config: AiConfig, currentModel: string | undefined, capability: ModelCapability) {
    const defaultModel = capability === "image" ? config.imageModel : capability === "video" ? config.videoModel : capability === "audio" ? config.audioModel : config.textModel;
    const fallbackModel = capability === "image" ? defaultConfig.imageModel : capability === "video" ? defaultConfig.videoModel : capability === "audio" ? defaultConfig.audioModel : defaultConfig.textModel;
    for (const model of [currentModel, defaultModel]) {
        if (!model) continue;
        // 非生成类音频模型（转写/克隆/设计/文件 id）选中生成必 400：不保留为
        // 生效模型，落到首个可生成的音频模型；没有则回空让选择器明示改选。
        if (capability === "audio" && isNonGenerativeAudioModel(modelOptionName(model))) continue;
        const configuredCapability = modelCapabilityOf(config, model);
        // Keep unavailable selections visible so the readiness check blocks the
        // request. Only a known capability switch may choose another model.
        if (!configuredCapability || configuredCapability === capability) return model;
    }
    if (capability === "audio") return selectableModelsByCapability(config, "audio")[0] || fallbackModel;
    return fallbackModel;
}

export type ModelOptionState = { value: string; custom: boolean; missing: boolean };

/**
 * 选择器选项全集（含渠道未返回的缺失模型，供界面标注「渠道未返回/不可用」并禁用，
 * 而非静默消失）；生成/默认挑选走 selectableModelsByCapability（只含可用）。
 */
export function modelOptionsByCapability(config: AiConfig, capability?: ModelCapability): ModelOptionState[] {
    return config.channels.flatMap((channel) =>
        channel.models
            // 音频生成选择器排除非生成类（Speech-to-Text/voice-design/voice-clone/
            // audio-file）：选中生成必 400；排除本身在选择器底部明示，不静默消失。
            .filter((model) => (!capability || model.capability === capability) && !(capability === "audio" && isNonGenerativeAudioModel(model.name)))
            .map((model) => ({ value: encodeChannelModel(channel.id, model.name), custom: Boolean(model.custom), missing: Boolean(model.missing) })),
    );
}

export function selectableModelsByCapability(config: AiConfig, capability?: ModelCapability) {
    return modelOptionsByCapability(config, capability)
        .filter((option) => !option.missing)
        .map((option) => option.value);
}

/** 某模型值的可用状态：missing=已配置但渠道未返回；unknown=渠道里根本没有该模型。 */
export function modelAvailability(config: AiConfig, value: string): "available" | "missing" | "unknown" {
    const match = findChannelModel(config, value);
    if (!match) return "unknown";
    return match.model.missing ? "missing" : "available";
}

/** 该值当前是否仍是渠道里可选的文本模型（设置页失效明示与 Agent 解析共用同一判定）。 */
export function isSelectableTextModel(config: AiConfig, value: string) {
    const normalized = normalizeModelOptionValue(value, config.channels);
    return Boolean(normalized) && selectableModelsByCapability(config, "text").includes(normalized);
}

/**
 * 内置 Agent 生效模型唯一口径：本会话选择 > 设置里的默认 Agent 模型 > 默认文本模型。
 * 前两级只认仍可选的文本模型（渠道删改后失效不假装可用，静默回退下一级，失效本身在设置页明示）；
 * 文本模型原样返回（与此前行为一致，配置缺失由发送前就绪检查显形拦截）。
 */
export function resolveAgentModelValue(config: AiConfig, sessionValue = "") {
    for (const candidate of [sessionValue, config.agentModel]) {
        if (candidate && isSelectableTextModel(config, candidate)) return normalizeModelOptionValue(candidate, config.channels);
    }
    return config.textModel;
}

/**
 * 提示词优化/翻译的文本模型选择：只在渠道就绪（baseUrl + apiKey 非空）的文本模型里选，
 * 优先 config.textModel（归一后仍在就绪集合内）、其次调用方当前模型（如节点已选的文本模型）、
 * 否则就绪集合第一个。textModel 失效（如默认 default::gpt-5.5 而渠道已换平台模型）时回退到
 * 真正可用的模型，不再拿一个不存在的模型去撞就绪检查、永远弹配置弹窗。
 * fellBack = 选中的不是 config.textModel 本身，调用方据此把选择记回 textModel；
 * 无可用文本模型返回空 model，由调用方明示下一步。
 */
export function resolveTextAssistModel(config: AiConfig, currentModel?: string): { model: string; fellBack: boolean } {
    const ready = selectableModelsByCapability(config, "text").filter((model) => isAiConfigReady(config, model));
    if (!ready.length) return { model: "", fellBack: false };
    const preferred = normalizeModelOptionValue(config.textModel, config.channels);
    if (preferred && ready.includes(preferred)) return { model: preferred, fellBack: false };
    const current = normalizeModelOptionValue(currentModel, config.channels);
    if (current && ready.includes(current)) return { model: current, fellBack: true };
    return { model: ready[0], fellBack: true };
}

/** The user script (if any) attached to a model; empty string means use the system default call. */
export function resolveModelScript(config: AiConfig, value: string) {
    return findChannelModel(config, value)?.model.script?.trim() || "";
}

function isAiConfigReady(config: AiConfig, model: string) {
    const match = findChannelModel(config, model);
    // 渠道未返回（missing）的模型不假装可用：就绪检查拦截，界面引导改选/重新拉取/转自定义。
    return Boolean(match && !match.model.missing && match.channel.baseUrl.trim() && match.channel.apiKey.trim());
}

export type ConfigBackupStorage = { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void };

function defaultBackupStorage(): ConfigBackupStorage | null {
    try {
        return typeof localStorage !== "undefined" ? localStorage : null;
    } catch {
        return null;
    }
}

/**
 * 迁移/拒绝前备份原始持久化内容：备份槽已有不同内容时拒绝覆盖（返回 false），
 * 避免把更早的原始数据冲掉；无存储环境（测试/SSR）视为无备份可写返回 true。
 */
export function backupPersistedConfig(raw: string, version: number | string, storage: ConfigBackupStorage | null = defaultBackupStorage()): boolean {
    if (!storage) return true;
    const key = configStoreBackupKey(version);
    try {
        const existing = storage.getItem(key);
        if (existing !== null && existing !== raw) return false;
        if (existing === null) storage.setItem(key, raw);
        return true;
    } catch {
        return false;
    }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * 持久化配置形状校验：只拒绝明确损坏的类型（历史部分字段缺失仍可归一载入，
 * 不把旧数据误判损坏）。返回损坏原因，null=可载入。
 */
export function validatePersistedConfigState(persisted: unknown): string | null {
    if (persisted === null || persisted === undefined) return null;
    if (!isPlainObject(persisted)) return "持久化状态不是对象";
    // 旧版本持久化里的 webdav 字段（WebDAV 功能已下线）直接忽略，不判损坏、不载入。
    const { config } = persisted as { config?: unknown };
    if (config !== undefined && !isPlainObject(config)) return "config 不是对象";
    const channelLists = isPlainObject(config) ? [config.channels, config.archivedChannels] : [];
    for (const channels of channelLists) {
    if (channels !== undefined) {
        if (!Array.isArray(channels)) return "config.channels 不是数组";
        for (const channel of channels) {
            if (!isPlainObject(channel)) return "config.channels 含非对象条目";
            if (channel.models !== undefined) {
                if (!Array.isArray(channel.models)) return "channel.models 不是数组";
                for (const model of channel.models) {
                    if (typeof model === "string") continue;
                    if (!isPlainObject(model) || typeof model.name !== "string") return "channel.models 含无 name 的条目";
                    if (model.capability !== undefined && !["image", "video", "text", "audio"].includes(String(model.capability))) return "channel.models 含未知能力类型";
                }
            }
        }
    }
    }
    return null;
}

/**
 * 版本迁移入口（zustand persist migrate）：未来版本/损坏数据先备份再拒绝（抛错，
 * 原始存储不被覆盖，应用以默认配置运行）；旧版本备份后原样交给 merge 归一。
 */
export function migratePersistedConfigState(persisted: unknown, version: number, storage: ConfigBackupStorage | null = defaultBackupStorage()): unknown {
    const raw = JSON.stringify(persisted ?? null);
    if (version > CONFIG_STORE_VERSION) {
        const backed = backupPersistedConfig(raw, version, storage);
        throw new Error(`配置存储版本 v${version} 高于当前支持的 v${CONFIG_STORE_VERSION}，已拒绝载入${backed ? "并备份原始数据" : "（备份槽已有不同内容，未覆盖）"}，请升级应用后再打开`);
    }
    const corrupt = validatePersistedConfigState(persisted);
    if (corrupt) {
        const backed = backupPersistedConfig(raw, version, storage);
        throw new Error(`配置存储损坏（${corrupt}），已拒绝载入${backed ? "并备份原始数据" : "（备份槽已有不同内容，未覆盖）"}`);
    }
    if (!backupPersistedConfig(raw, version, storage)) {
        throw new Error(`配置存储备份槽 v${version} 已有不同内容，拒绝覆盖备份并中止迁移`);
    }
    return persisted;
}

export const useConfigStore = create<ConfigStore>()(
    persist(
        (set, get) => ({
            config: defaultConfig,
            isConfigOpen: false,
            configTab: "channels",
            shouldPromptContinue: false,
            updateConfig: (key, value) =>
                set((state) => {
                    let next = { ...state.config, [key]: value } as AiConfig;
                    if (key === "apiKey") {
                        const sole = state.config.channels[0];
                        if (sole) next = { ...next, channels: [{ ...sole, apiKey: String(value || "") }] };
                    }
                    if (key === "channels" || key === "archivedChannels" || key === "baseUrl" || key === "apiKey" || key === "apiFormat") next = normalizeSoleXhcyChannelConfig(next);
                    return { config: next };
                }),
            importChannelCredentials: (input) => {
                const currentConfig = get().config;
                const result = upsertChannelCredentials(currentConfig, input);
                if (result.config !== currentConfig) set({ config: result.config });
                return { status: result.status, channelName: result.channelName };
            },
            isAiConfigReady: (config, model) => isAiConfigReady(config, model),
            openConfigDialog: (shouldPromptContinue = false, configTab = "channels") => set({ isConfigOpen: true, shouldPromptContinue, configTab }),
            setConfigDialogOpen: (isConfigOpen) => set({ isConfigOpen }),
            clearPromptContinue: () => set({ shouldPromptContinue: false }),
        }),
        {
            name: CONFIG_STORE_KEY,
            version: CONFIG_STORE_VERSION,
            migrate: (persisted, version) => migratePersistedConfigState(persisted, version) as ConfigStore,
            partialize: (state) => ({ config: state.config }),
            merge: (persisted, current) => {
                // 无版本号的旧数据不经 migrate：损坏形状在这里同样先备份再拒绝，
                // 不静默归一成默认渠道把原始配置冲掉（抛错后以默认配置运行，原始存储保留）。
                const corrupt = validatePersistedConfigState(persisted);
                if (corrupt) {
                    const backed = backupPersistedConfig(JSON.stringify(persisted ?? null), "legacy", defaultBackupStorage());
                    throw new Error(`配置存储损坏（${corrupt}），已拒绝载入${backed ? "并备份原始数据" : "（备份槽已有不同内容，未覆盖）"}`);
                }
                const persistedState = (persisted || {}) as Partial<ConfigStore>;
                const persistedConfig = (persistedState.config || {}) as Partial<AiConfig>;
                const config = { ...defaultConfig, ...persistedConfig };
                if (!Array.isArray(persistedConfig.channels)) config.channels = [];
                const soleConfig = normalizeSoleXhcyChannelConfig(config);
                const channels = soleConfig.channels;
                const models = modelOptionsFromChannels(channels);
                return {
                    ...current,
                    config: {
                        ...config,
                        channelMode: "local",
                        baseUrl: soleConfig.baseUrl,
                        apiKey: soleConfig.apiKey,
                        apiFormat: soleConfig.apiFormat,
                        channels,
                        archivedChannels: soleConfig.archivedChannels,
                        models,
                        imageModel: soleConfig.imageModel,
                        videoModel: soleConfig.videoModel,
                        textModel: soleConfig.textModel,
                        agentModel: soleConfig.agentModel,
                        audioModel: soleConfig.audioModel,
                        audioVoice: config.audioVoice || defaultConfig.audioVoice,
                        audioFormat: config.audioFormat || defaultConfig.audioFormat,
                        audioSpeed: config.audioSpeed || defaultConfig.audioSpeed,
                        audioInstructions: config.audioInstructions || "",
                        reasoningEffort: config.reasoningEffort || "auto",
                        videoSeconds: config.videoSeconds || "6",
                        vquality: config.vquality || "720",
                        videoGenerateAudio: config.videoGenerateAudio || "true",
                        videoWatermark: config.videoWatermark || "false",
                        videoMode: config.videoMode === "reference" ? "reference" : "frames",
                        canvasImageCount: config.canvasImageCount || "3",
                        proxyEnabled: Boolean(config.proxyEnabled),
                        proxyUrl: config.proxyUrl || DEFAULT_LOCAL_PROXY_URL,
                        nodeRegenerateBehavior: config.nodeRegenerateBehavior === "overwrite" ? "overwrite" : "new-node",
                        autoFocusOnSelect: Boolean(config.autoFocusOnSelect),
                    },
                };
            },
        },
    ),
);

export function useEffectiveConfig() {
    const config = useConfigStore((state) => state.config);
    return useMemo(() => ({ ...config, channelMode: "local" as const }), [config]);
}

/** Normalize a mixed list of raw model names or model objects into deduped ChannelModel entries. */
export function normalizeChannelModels(models: Array<string | ChannelModel> | undefined): ChannelModel[] {
    const seen = new Set<string>();
    const result: ChannelModel[] = [];
    for (const item of models || []) {
        const name = (typeof item === "string" ? item : item?.name || "").trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const capability = typeof item === "string" ? guessCapability(name) : item.capability || guessCapability(name);
        const script = typeof item === "string" ? undefined : item.script?.trim() || undefined;
        const vision = typeof item === "string" ? undefined : typeof item.vision === "boolean" ? item.vision : undefined;
        const custom = typeof item === "string" ? undefined : item.custom === true ? true : undefined;
        // 自定义模型不标缺失（本就不指望渠道列表返回）；其余只认显式 true，损坏值不冒充状态。
        const missing = typeof item === "string" || custom ? undefined : item.missing === true ? true : undefined;
        const capabilityManual = typeof item === "string" ? undefined : item.capabilityManual === true ? true : undefined;
        result.push({ name, capability, script, vision, custom, missing, capabilityManual });
    }
    return result;
}

export function createModelChannel(channel?: Partial<ModelChannel>): ModelChannel {
    const apiFormat = normalizeApiFormat(channel?.apiFormat);
    return {
        id: channel?.id?.trim() || nanoid(),
        name: channel?.name?.trim() || i18n.t("config.channels.newName"),
        baseUrl: channel?.baseUrl?.trim() || defaultBaseUrlForApiFormat(apiFormat),
        apiKey: channel?.apiKey || "",
        apiFormat,
        models: normalizeChannelModels(channel?.models),
        dismissedModelNames: normalizeDismissedModelNames(channel?.dismissedModelNames),
        modelsSyncedAt: typeof channel?.modelsSyncedAt === "number" && channel.modelsSyncedAt > 0 ? channel.modelsSyncedAt : undefined,
    };
}

/** 取消勾选名单归一：只留非空去重字符串；空名单返回 undefined 不占存储。 */
export function normalizeDismissedModelNames(names: unknown): string[] | undefined {
    if (!Array.isArray(names)) return undefined;
    const cleaned = [...new Set(names.map((name) => (typeof name === "string" ? name.trim() : "")).filter(Boolean))];
    return cleaned.length ? cleaned : undefined;
}


export function isXhcyChannelBaseUrl(baseUrl: string | undefined) {
    try {
        return new URL((baseUrl || "").trim()).hostname.toLowerCase() === XHCY_CHANNEL_HOST;
    } catch {
        return false;
    }
}

function normalizePersistedChannels(channels: ModelChannel[] | undefined, fallbackPrefix: string) {
    return (Array.isArray(channels) ? channels : []).map((channel, index) =>
        createModelChannel({
            ...channel,
            id: channel.id || (index === 0 ? "default" : `${fallbackPrefix}-${index + 1}`),
            name: channel.name || (index === 0 ? i18n.t("config.channels.defaultName") : i18n.t("config.channels.indexedName", { index: index + 1 })),
            models: normalizeChannelModels(channel.models),
        }),
    );
}

function isPristineLegacyDefaultChannel(channel: ModelChannel) {
    return !channel.apiKey.trim() && normalizedBaseUrlKey(channel.baseUrl) === normalizedBaseUrlKey(OPENAI_BASE_URL);
}

function remapModelValueToSole(value: string | undefined, sole: ModelChannel) {
    const name = modelOptionName((value || "").trim());
    return name && sole.models.some((model) => model.name === name) ? encodeChannelModel(sole.id, name) : "";
}

function pickSoleDefault(value: string | undefined, sole: ModelChannel, capability: ModelCapability) {
    const remapped = remapModelValueToSole(value, sole);
    const generative = (name: string) => !(capability === "audio" && isNonGenerativeAudioModel(name));
    if (remapped && generative(modelOptionName(remapped)) && sole.models.find((model) => model.name === modelOptionName(remapped))?.capability === capability) return remapped;
    const first = sole.models.find((model) => model.capability === capability && !model.missing && generative(model.name));
    return first ? encodeChannelModel(sole.id, first.name) : "";
}

/**
 * 唯一渠道归一：无论存量配置、导入文件还是代码写入，最终只保留 ai.xhcyai.org 参与
 * 模型选择/同步/生成。旧的其他渠道不删除，移入 archivedChannels 停用保留；
 * 已有 ai.xhcyai.org 渠道的 id/Key/模型勾选与人工标注原样保留，只收敛名称、地址与协议。
 */
export function normalizeSoleXhcyChannelConfig(config: AiConfig): AiConfig {
    const active = normalizePersistedChannels(config.channels, "channel");
    const archivedExisting = normalizePersistedChannels(config.archivedChannels, "archived-channel");
    const all = [...active, ...archivedExisting];
    const xhcyCandidates = all.filter((channel) => isXhcyChannelBaseUrl(channel.baseUrl));
    const candidateScore = (channel: ModelChannel) => (channel.apiKey.trim() ? 10000 : 0) + channel.models.length * 10 + (channel.modelsSyncedAt ? 1 : 0);
    const primary = [...xhcyCandidates].sort((a, b) => candidateScore(b) - candidateScore(a))[0];
    const archived: ModelChannel[] = [];
    let sole: ModelChannel;
    if (primary) {
        const duplicateModels = xhcyCandidates.filter((channel) => channel !== primary).flatMap((channel) => channel.models);
        const dismissed = normalizeDismissedModelNames(xhcyCandidates.flatMap((channel) => channel.dismissedModelNames || []));
        sole = createModelChannel({
            ...primary,
            name: XHCY_CHANNEL_NAME,
            baseUrl: XHCY_CHANNEL_BASE_URL,
            apiKey: primary.apiKey || xhcyCandidates.find((channel) => channel.apiKey.trim())?.apiKey || "",
            apiFormat: "openai",
            // 主渠道模型在前，重复 ai.xhcyai.org 渠道的模型/脚本只补缺，不覆盖主渠道人工标注。
            models: normalizeChannelModels([...primary.models, ...duplicateModels]),
            dismissedModelNames: dismissed,
            modelsSyncedAt: Math.max(0, ...xhcyCandidates.map((channel) => channel.modelsSyncedAt || 0)) || undefined,
        });
        archived.push(...all.filter((channel) => !isXhcyChannelBaseUrl(channel.baseUrl) && !isPristineLegacyDefaultChannel(channel)));
    } else {
        const pristine = active.length === 1 && isPristineLegacyDefaultChannel(active[0]) ? active[0] : undefined;
        const topLevelIsXhcy = isXhcyChannelBaseUrl(config.baseUrl);
        const usedIds = new Set(all.map((channel) => channel.id));
        sole = createModelChannel({
            id: pristine?.id || (usedIds.has("default") ? "xhcyai" : "default"),
            name: XHCY_CHANNEL_NAME,
            baseUrl: XHCY_CHANNEL_BASE_URL,
            apiKey: topLevelIsXhcy ? config.apiKey || "" : "",
            apiFormat: "openai",
            models: topLevelIsXhcy ? normalizeChannelModels((config.models || []).map(modelOptionName)) : [],
        });
        archived.push(...all.filter((channel) => channel !== pristine && !isPristineLegacyDefaultChannel(channel)));
    }
    const channels = [sole];
    const imageModel = pickSoleDefault(config.imageModel || config.model, sole, "image");
    const videoModel = pickSoleDefault(config.videoModel, sole, "video");
    const textModel = pickSoleDefault(config.textModel || config.model, sole, "text");
    const audioModel = pickSoleDefault(config.audioModel, sole, "audio");
    return {
        ...config,
        channelMode: "local",
        baseUrl: XHCY_CHANNEL_BASE_URL,
        apiKey: sole.apiKey,
        apiFormat: "openai",
        channels,
        archivedChannels: archived.length ? archived : undefined,
        models: modelOptionsFromChannels(channels),
        model: remapModelValueToSole(config.model, sole) || imageModel || textModel,
        imageModel,
        videoModel,
        textModel,
        agentModel: remapModelValueToSole(config.agentModel, sole),
        audioModel,
    };
}

export function upsertChannelCredentials(
    config: AiConfig,
    input: { baseUrl?: string | null; apiKey?: string | null },
): ChannelCredentialsImportResult & { config: AiConfig } {
    const rawBaseUrl = input.baseUrl?.trim() || "";
    const apiKey = input.apiKey?.trim() || "";
    // 唯一渠道后，导入链接可只带 Key；带地址时只接受 ai.xhcyai.org，其他地址明示拒绝、不新建渠道。
    if (rawBaseUrl && !isHttpBaseUrl(rawBaseUrl)) return { status: "invalid-base-url", config };
    if (rawBaseUrl && !isXhcyChannelBaseUrl(rawBaseUrl)) return { status: "unsupported-channel", channelName: XHCY_CHANNEL_NAME, config };
    if (!rawBaseUrl && !apiKey) return { status: "missing-base-url", config };
    const normalized = normalizeSoleXhcyChannelConfig(config);
    const sole = normalized.channels[0];
    if (!apiKey || sole.apiKey === apiKey) return { status: "updated", channelName: XHCY_CHANNEL_NAME, config: normalized };
    return {
        status: "updated",
        channelName: XHCY_CHANNEL_NAME,
        config: normalizeSoleXhcyChannelConfig({ ...normalized, apiKey, channels: [{ ...sole, apiKey }] }),
    };
}

function isHttpBaseUrl(baseUrl: string) {
    try {
        const url = new URL(baseUrl);
        return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
    } catch {
        return false;
    }
}

function normalizedBaseUrlKey(baseUrl: string) {
    try {
        return stripTrailingApiVersion(normalizeImportedBaseUrl(baseUrl));
    } catch {
        return stripTrailingApiVersion(baseUrl.trim().replace(/\/+$/, ""));
    }
}

function normalizeImportedBaseUrl(baseUrl: string) {
    const url = new URL(baseUrl.trim());
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
}

function stripTrailingApiVersion(baseUrl: string) {
    return baseUrl.replace(/\/v1$/i, "");
}

function importedChannelName(baseUrl: string) {
    const hostname = new URL(baseUrl).hostname;
    return hostname.replace(/^(?:www|api)\./i, "") || i18n.t("config.channels.newName");
}

export function encodeChannelModel(channelId: string, model: string) {
    return `${channelId}${CHANNEL_MODEL_SEPARATOR}${model.trim()}`;
}

export function isChannelModelValue(value: string) {
    return value.includes(CHANNEL_MODEL_SEPARATOR);
}

export function decodeChannelModel(value: string) {
    const index = value.indexOf(CHANNEL_MODEL_SEPARATOR);
    if (index < 0) return null;
    return { channelId: value.slice(0, index), model: value.slice(index + CHANNEL_MODEL_SEPARATOR.length) };
}

export function modelOptionName(value: string) {
    return decodeChannelModel(value)?.model || value;
}

/**
 * 模型展示名：只显示模型名，不带渠道/网站名后缀（用户 2026-12-23 要求）。
 * 唯一例外：同名模型同时存在于多个渠道时保留渠道名作最小区分，
 * 否则下拉里会出现无法分辨的同名项。只影响显示，不改模型 ID 与请求组装。
 */
export function modelOptionLabel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    if (!decoded) return value;
    const owners = config.channels.filter((item) => item.models.some((model) => model.name === decoded.model));
    if (owners.length <= 1) return decoded.model;
    const channel = config.channels.find((item) => item.id === decoded.channelId);
    return channel ? `${decoded.model}（${channel.name}）` : decoded.model;
}

export function modelOptionsFromChannels(channels: ModelChannel[]) {
    // config.models 是「可用选项」口径：渠道未返回的缺失模型不进（选择器全集走 modelOptionsByCapability）。
    return uniqueModelOptions(channels.flatMap((channel) => channel.models.filter((model) => !model.missing).map((model) => encodeChannelModel(channel.id, model.name))));
}

/**
 * 渠道模型选择确认后的对账（纯函数）：selectedNames 为用户勾选保留的模型，
 * fetchedNames 为本次拉取返回的名单（null=本次没拉取，状态保持原样），
 * manualNames 为本次手动输入的模型（转自定义）。
 * - 拉取返回了的：清除 missing；此前自定义的转为普通渠道模型（渠道已认领）。
 * - 拉取未返回的已配置非自定义模型：标 missing 保留，不静默消失。
 * - 自定义模型（旧有或本次手动）：永不标 missing，生成走渠道请求路径。
 */
export function reconcileChannelModels(existing: ChannelModel[], selectedNames: string[], fetchedNames: string[] | null, manualNames: string[] = []): ChannelModel[] {
    const byName = new Map(existing.map((model) => [model.name, model]));
    const fetched = fetchedNames ? new Set(fetchedNames.map((name) => name.trim()).filter(Boolean)) : null;
    const manual = new Set(manualNames.map((name) => name.trim()).filter(Boolean));
    const seen = new Set<string>();
    const result: ChannelModel[] = [];
    for (const raw of selectedNames) {
        const name = raw.trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const prev = byName.get(name);
        const base: ChannelModel = prev ? { ...prev } : { name, capability: guessCapability(name) };
        if (manual.has(name)) {
            base.custom = true;
            base.missing = undefined;
        } else if (fetched) {
            if (fetched.has(name)) {
                base.custom = undefined;
                base.missing = undefined;
            } else if (!base.custom) {
                base.missing = true;
            } else {
                base.missing = undefined;
            }
        }
        result.push(base);
    }
    return normalizeChannelModels(result);
}

export type ChannelModelSyncMerge = { models: ChannelModel[]; addedNames: string[]; missingNames: string[]; recategorizedNames: string[] };

/**
 * 自动同步对账（纯函数）：把渠道本次拉取名单并入已配置模型，不需要用户手动勾选。
 * - 拉取新出现的模型自动加入（能力按名字猜），用户明确取消勾选过的（dismissedNames）不加回。
 * - 已配置但拉取未返回的非自定义模型标 missing 保留明示；自定义模型永不标缺失。
 * - 已有模型的人工标注（能力/视觉/脚本）全部保留；唯一种外：存量能力是默认桶 text、而名字
 *   现在能明确猜出非 text 且非人工指定时，按新猜测归类（修历史误判，如 nano-banana 曾进文本列表）。
 * 平台持续上新模型时靠这条自动跟上，不再要求用户去渠道设置手动拉取勾选。
 */
export function mergeSyncedChannelModels(existing: ChannelModel[], fetchedNames: string[], dismissedNames: string[] = []): ChannelModelSyncMerge {
    const fetched = [...new Set(fetchedNames.map((name) => name.trim()).filter(Boolean))];
    const fetchedSet = new Set(fetched);
    const dismissed = new Set(dismissedNames.map((name) => name.trim()).filter(Boolean));
    const addedNames: string[] = [];
    const missingNames: string[] = [];
    const recategorizedNames: string[] = [];
    const models = existing.map((model) => {
        const next = { ...model };
        if (fetchedSet.has(model.name)) {
            next.custom = undefined;
            next.missing = undefined;
            if (!next.capabilityManual && next.capability === "text") {
                const guessed = guessCapability(model.name);
                if (guessed !== "text") {
                    next.capability = guessed;
                    recategorizedNames.push(model.name);
                }
            }
        } else if (!next.custom) {
            next.missing = true;
            missingNames.push(model.name);
        }
        return next;
    });
    const known = new Set(existing.map((model) => model.name));
    for (const name of fetched) {
        if (known.has(name) || dismissed.has(name)) continue;
        models.push({ name, capability: guessCapability(name) });
        addedNames.push(name);
    }
    return { models: normalizeChannelModels(models), addedNames, missingNames, recategorizedNames };
}

export type AddCustomModelResult = { ok: true; models: ChannelModel[]; rescued: boolean } | { ok: false; error: "empty" | "invalid" | "duplicate" };

/**
 * 手动添加自定义模型 ID（指定能力类型）：加入后出现在选择器，生成走现有渠道请求路径。
 * 已有同名可用模型拒绝重复；同名缺失模型则转自定义救回可用（rescued）。
 * 自定义工作流（本地形态）不在此列：这里只登记模型 ID，不做本地工作流。
 */
export function addCustomChannelModel(models: ChannelModel[], rawName: string, capability: ModelCapability): AddCustomModelResult {
    const name = rawName.trim();
    if (!name) return { ok: false, error: "empty" };
    // 模型 ID 不含空白，且不能含渠道编码分隔符 ::（会与 channelId::model 编码冲突）。
    if (/\s/.test(name) || name.includes(CHANNEL_MODEL_SEPARATOR)) return { ok: false, error: "invalid" };
    const existing = models.find((model) => model.name === name);
    if (existing && !existing.missing) return { ok: false, error: "duplicate" };
    if (existing) {
        return { ok: true, rescued: true, models: normalizeChannelModels(models.map((model) => (model.name === name ? { ...model, capability, capabilityManual: true, custom: true, missing: undefined } : model))) };
    }
    return { ok: true, rescued: false, models: normalizeChannelModels([...models, { name, capability, capabilityManual: true, custom: true }]) };
}

export function normalizeModelOptionValue(value: string | undefined, channels: ModelChannel[]) {
    const model = (value || "").trim();
    if (!model) return "";
    const decoded = decodeChannelModel(model);
    if (decoded) {
        const channel = channels.find((item) => item.id === decoded.channelId);
        return channel && channel.models.some((item) => item.name === decoded.model) ? model : "";
    }
    const channel = channels.find((item) => item.models.some((entry) => entry.name === model)) || channels[0];
    return channel && channel.models.some((item) => item.name === model) ? encodeChannelModel(channel.id, model) : model;
}

export function resolveModelChannel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    const model = decoded?.model || value;
    const matched = decoded ? config.channels.find((channel) => channel.id === decoded.channelId) : config.channels.find((channel) => channel.models.some((item) => item.name === model));
    return matched || config.channels[0] || createModelChannel({ id: "default", name: XHCY_CHANNEL_NAME, baseUrl: XHCY_CHANNEL_BASE_URL, apiKey: config.apiKey, apiFormat: "openai", models: config.models.map(modelOptionName).map((name) => ({ name, capability: guessCapability(name) })) });
}

export function resolveModelRequestConfig(config: AiConfig, value: string) {
    const channel = resolveModelChannel(config, value);
    const model = modelOptionName(value || config.model);
    // 唯一渠道固定 OpenAI 兼容入口；speech-2.8 在平台走原生 /t2a_v2，按模型动态路由，
    // 不再要求用户把整个渠道协议切成 MiniMax。
    const apiFormat = isXhcyChannelBaseUrl(channel.baseUrl) && (model === "speech-2.8-hd" || model === "speech-2.8-turbo") ? "minimax" : channel.apiFormat;
    return {
        ...config,
        model,
        baseUrl: channel.baseUrl,
        apiKey: channel.apiKey,
        apiFormat,
    };
}

function normalizeChannels(config: AiConfig) {
    return normalizeSoleXhcyChannelConfig(config).channels;
}

export function defaultBaseUrlForApiFormat(apiFormat: ApiCallFormat) {
    if (apiFormat === "gemini") return GEMINI_BASE_URL;
    return OPENAI_BASE_URL;
}

function normalizeApiFormat(apiFormat: unknown): ApiCallFormat {
    if (apiFormat === "gemini") return "gemini";
    if (apiFormat === "openai-compat") return "openai-compat";
    if (apiFormat === "minimax") return "minimax";
    return "openai";
}

function uniqueModelOptions(models: string[]) {
    return Array.from(new Set((models || []).map((model) => model.trim()).filter(Boolean)));
}

export function buildApiUrl(baseUrl: string, path: string) {
    const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    const apiBaseUrl = lowerBaseUrl.endsWith("/v1") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1`;
    return withLocalProxy(`${apiBaseUrl}${path}`);
}

export function normalizeLocalProxyUrl(value: string) {
    const trimmed = value.trim().replace(/\/+$/, "");
    if (!trimmed) return "";
    return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

/** Prefix an outgoing request with the local forwarding proxy so the browser is not blocked by CORS. */
export function withLocalProxy(url: string) {
    const { proxyEnabled, proxyUrl } = useConfigStore.getState().config;
    if (!proxyEnabled || !/^https?:\/\//i.test(url)) return url;
    const base = normalizeLocalProxyUrl(proxyUrl);
    if (!base || url.startsWith(`${base}/`)) return url;
    return `${base}/${url}`;
}
