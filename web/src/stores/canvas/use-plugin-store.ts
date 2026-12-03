import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { localForageStorage } from "@/lib/localforage-storage";
import { emptyPluginTrustRegistry, grantPluginTrust, revokePluginTrust, type PluginTrustRegistry } from "@/lib/canvas/plugin-trust";

export type InstalledPlugin = {
    id: string;
    name: string;
    version: string;
    description?: string;
    url: string; // Installation source used for updates.
    source: string; // Cached plugin source for offline use and pinned versions.
    /** 当前缓存源码的指纹（B1 信任门）：与信任注册表里的哈希比对决定信任态。 */
    sourceHash?: string;
    enabled: boolean;
    local?: boolean; // Local plugin discovered in web/public/plugins; disabled by default and refetched from its URL when enabled.
    official?: boolean; // Installed from the official registry and grouped accordingly in the manager.
    /** G2 准入结果：插件自报的 permissions（已过校验）、推导出的能力面 key、准入警告。 */
    permissions?: string[];
    capabilities?: string[];
    admissionWarnings?: string[];
    /** 最近一次信任求值被准入硬拒绝的原因（B1）：非空即「已拒绝」态，源码变化时清除。 */
    admissionErrors?: string[];
    /** 最近一次启动加载/启用的失败原因；成功后清除。让失败在管理面显形，不再只进控制台。 */
    loadError?: string;
    installedAt: string;
};

/** 注册表/索引里声明的元数据（未求值前唯一能展示的插件信息，来自官方注册表条目）。 */
export type DeclaredPluginMeta = { id?: string; name?: string; version?: string; description?: string };

/**
 * 未信任登记（B1）：插件源码已下载/发现但从未求值，按来源 URL 记账。
 * 只有用户点「信任并启用」触发求值并拿到真实 id 后，才转成 InstalledPlugin 并记信任。
 */
export type PendingPlugin = {
    url: string;
    source: string;
    sourceHash: string;
    official?: boolean;
    local?: boolean;
    declared?: DeclaredPluginMeta;
    /** 信任尝试时被准入硬拒绝的原因；源码变化时清除，回到可重新信任的未信任态。 */
    admissionErrors?: string[];
    stagedAt: string;
};

type PluginStore = {
    plugins: InstalledPlugin[];
    pending: PendingPlugin[];
    /** B1 信任注册表（version 信封）：插件 id → 被信任的源码哈希。 */
    trust: PluginTrustRegistry;
    /** 本地插件发现阶段的失败（按来源 URL 记）：发现失败时连插件 id 都拿不到，只能挂在 URL 上。仅会话内，不落盘。 */
    loadIssues: Record<string, string>;
    upsert: (plugin: Omit<InstalledPlugin, "installedAt"> & { installedAt?: string }) => void;
    setEnabled: (id: string, enabled: boolean) => void;
    setLoadError: (id: string, error: string | null) => void;
    setAdmissionErrors: (id: string, errors: string[] | null) => void;
    setLoadIssue: (url: string, error: string | null) => void;
    remove: (id: string) => void;
    upsertPending: (pending: Omit<PendingPlugin, "stagedAt"> & { stagedAt?: string }) => void;
    removePending: (url: string) => void;
    setPendingAdmissionErrors: (url: string, errors: string[] | null) => void;
    grantTrust: (id: string, sourceHash: string) => void;
    revokeTrust: (id: string) => void;
};

export const usePluginStore = create<PluginStore>()(
    persist(
        (set) => ({
            plugins: [],
            pending: [],
            trust: emptyPluginTrustRegistry(),
            loadIssues: {},
            upsert: (plugin) =>
                set((state) => {
                    const installedAt = plugin.installedAt || new Date().toISOString();
                    const exists = state.plugins.some((item) => item.id === plugin.id);
                    const next = { ...plugin, installedAt };
                    return { plugins: exists ? state.plugins.map((item) => (item.id === plugin.id ? next : item)) : [next, ...state.plugins] };
                }),
            setEnabled: (id, enabled) => set((state) => ({ plugins: state.plugins.map((item) => (item.id === id ? { ...item, enabled } : item)) })),
            setLoadError: (id, error) =>
                set((state) => ({
                    plugins: state.plugins.map((item) => {
                        if (item.id !== id) return item;
                        if (error) return { ...item, loadError: error };
                        const { loadError: _dropped, ...rest } = item;
                        return rest;
                    }),
                })),
            setAdmissionErrors: (id, errors) =>
                set((state) => ({
                    plugins: state.plugins.map((item) => {
                        if (item.id !== id) return item;
                        if (errors?.length) return { ...item, admissionErrors: errors };
                        const { admissionErrors: _dropped, ...rest } = item;
                        return rest;
                    }),
                })),
            setLoadIssue: (url, error) =>
                set((state) => {
                    const next = { ...state.loadIssues };
                    if (error) next[url] = error;
                    else delete next[url];
                    return { loadIssues: next };
                }),
            remove: (id) => set((state) => ({ plugins: state.plugins.filter((item) => item.id !== id), trust: revokePluginTrust(state.trust, id) })),
            upsertPending: (pending) =>
                set((state) => {
                    const stagedAt = pending.stagedAt || new Date().toISOString();
                    const exists = state.pending.some((item) => item.url === pending.url);
                    const next = { ...pending, stagedAt };
                    return { pending: exists ? state.pending.map((item) => (item.url === pending.url ? next : item)) : [next, ...state.pending] };
                }),
            removePending: (url) => set((state) => ({ pending: state.pending.filter((item) => item.url !== url) })),
            setPendingAdmissionErrors: (url, errors) =>
                set((state) => ({
                    pending: state.pending.map((item) => {
                        if (item.url !== url) return item;
                        if (errors?.length) return { ...item, admissionErrors: errors };
                        const { admissionErrors: _dropped, ...rest } = item;
                        return rest;
                    }),
                })),
            grantTrust: (id, sourceHash) => set((state) => ({ trust: grantPluginTrust(state.trust, id, sourceHash, new Date().toISOString()) })),
            revokeTrust: (id) => set((state) => ({ trust: revokePluginTrust(state.trust, id) })),
        }),
        {
            name: "xhcy-canvas:plugin_store",
            storage: createJSONStorage(() => localForageStorage),
            partialize: (state) => ({ plugins: state.plugins, pending: state.pending, trust: state.trust }),
        },
    ),
);
