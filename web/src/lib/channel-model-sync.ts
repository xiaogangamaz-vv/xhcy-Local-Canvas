import { create } from "zustand";

import i18n from "@/i18n";
import { probeChannelConnection } from "@/lib/channel-probe";
import { useAgentStore } from "@/stores/use-agent-store";
import { mergeSyncedChannelModels, modelOptionsFromChannels, selectableModelsByCapability, useConfigStore, type ModelCapability, type ModelChannel } from "@/stores/use-config-store";

/**
 * 渠道模型自动同步：打开画布时把各渠道「令牌可见的模型名单」拉回来并入配置，
 * 平台新上架的模型自动出现在节点/Agent 选择器里，不再要求用户去渠道设置手动拉取勾选。
 * 拉取口径与「选择模型」弹窗一致（直连失败改走本地 Agent 代拉）；失败不静默：
 * 错误记进同步状态，由模型选择器底部明示并可重试。
 */

/** 同一渠道两次自动同步的最小间隔；手动刷新不受此限。 */
export const CHANNEL_MODEL_SYNC_INTERVAL_MS = 30 * 60 * 1000;

export type ChannelModelSyncState = {
    syncing: boolean;
    /** 最近一次同步失败的原文（任一渠道失败即记录，全部成功后清空）。 */
    lastError: string;
    /** 最近一次同步完成时间（ms，含部分失败）；0 表示本会话还没同步过。 */
    lastFinishedAt: number;
    /** 本会话最近一次同步新加入的模型总数（选择器明示用）。 */
    lastAddedCount: number;
};

export const useChannelModelSyncStore = create<ChannelModelSyncState>(() => ({
    syncing: false,
    lastError: "",
    lastFinishedAt: 0,
    lastAddedCount: 0,
}));

let syncPromise: Promise<void> | null = null;
let initialized = false;

function channelReady(channel: ModelChannel) {
    return Boolean(channel.baseUrl.trim() && channel.apiKey.trim());
}

function channelDue(channel: ModelChannel, now: number) {
    return !channel.modelsSyncedAt || now - channel.modelsSyncedAt >= CHANNEL_MODEL_SYNC_INTERVAL_MS;
}

/**
 * 同步全部已配置渠道。force=false 时只同步到期的渠道（打开画布自动触发）；
 * force=true 为用户在选择器里点刷新，全部重拉。并发调用合并为同一次。
 */
export function syncChannelModels(options: { force?: boolean } = {}): Promise<void> {
    if (syncPromise) return syncPromise;
    syncPromise = (async () => {
        const now = Date.now();
        const targets = useConfigStore.getState().config.channels.filter((channel) => channelReady(channel) && (options.force || channelDue(channel, now)));
        if (!targets.length) return;
        useChannelModelSyncStore.setState({ syncing: true });
        let addedCount = 0;
        let lastError = "";
        try {
            for (const target of targets) {
                const result = await probeChannelConnection(target, { timeoutMessage: i18n.t("config.modelSync.timeout", { defaultValue: "拉取模型列表超时" }) });
                if (!result.ok) {
                    lastError = result.message;
                    continue;
                }
                // 合并时以最新配置为准，避免覆盖同步期间用户在渠道设置里的改动。
                const config = useConfigStore.getState().config;
                const current = config.channels.find((channel) => channel.id === target.id);
                if (!current) continue;
                const merged = mergeSyncedChannelModels(current.models, result.models, current.dismissedModelNames);
                addedCount += merged.addedNames.length;
                const channels = config.channels.map((channel) =>
                    channel.id === target.id ? { ...channel, models: merged.models, modelsSyncedAt: Date.now() } : channel,
                );
                useConfigStore.setState((state) => {
                    const nextConfig = { ...state.config, channels, models: modelOptionsFromChannels(channels) };
                    // 新用户只填 Key 后，空缺/失效的默认模型自动落到同步到的首个可用模型；已有有效选择不改。
                    const pick = (capability: ModelCapability, current: string) => {
                        const options = selectableModelsByCapability(nextConfig, capability);
                        return options.includes(current) ? current : options[0] || "";
                    };
                    const imageModel = pick("image", nextConfig.imageModel);
                    const textModel = pick("text", nextConfig.textModel);
                    return {
                        config: {
                            ...nextConfig,
                            imageModel,
                            videoModel: pick("video", nextConfig.videoModel),
                            textModel,
                            audioModel: pick("audio", nextConfig.audioModel),
                            model: nextConfig.models.includes(nextConfig.model) ? nextConfig.model : imageModel || textModel,
                        },
                    };
                });
            }
        } finally {
            useChannelModelSyncStore.setState({ syncing: false, lastError, lastFinishedAt: Date.now(), lastAddedCount: addedCount });
        }
    })().finally(() => {
        syncPromise = null;
    });
    return syncPromise;
}

/**
 * 应用启动时调用一次：立即同步到期渠道；本地 Agent 后连上时，
 * 若此前同步失败（多半是浏览器直连被跨域挡、等 Agent 代拉），自动重试一次。
 */
export function initChannelModelSync() {
    if (initialized || typeof window === "undefined") return;
    initialized = true;
    void syncChannelModels();
    let wasConnected = useAgentStore.getState().connected;
    useAgentStore.subscribe((state) => {
        const connected = state.connected;
        if (connected && !wasConnected && useChannelModelSyncStore.getState().lastError) void syncChannelModels({ force: true });
        wasConnected = connected;
    });
}
