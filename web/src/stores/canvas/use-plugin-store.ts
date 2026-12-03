import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { localForageStorage } from "@/lib/localforage-storage";

export type InstalledPlugin = {
    id: string;
    name: string;
    version: string;
    description?: string;
    url: string; // Installation source used for updates.
    source: string; // Cached plugin source for offline use and pinned versions.
    enabled: boolean;
    local?: boolean; // Local plugin discovered in web/public/plugins; disabled by default and refetched from its URL when enabled.
    official?: boolean; // Installed from the official registry and grouped accordingly in the manager.
    /** G2 准入结果：插件自报的 permissions（已过校验）、推导出的能力面 key、准入警告。 */
    permissions?: string[];
    capabilities?: string[];
    admissionWarnings?: string[];
    /** 最近一次启动加载/启用的失败原因；成功后清除。让失败在管理面显形，不再只进控制台。 */
    loadError?: string;
    installedAt: string;
};

type PluginStore = {
    plugins: InstalledPlugin[];
    /** 本地插件发现阶段的失败（按来源 URL 记）：发现失败时连插件 id 都拿不到，只能挂在 URL 上。仅会话内，不落盘。 */
    loadIssues: Record<string, string>;
    upsert: (plugin: Omit<InstalledPlugin, "installedAt"> & { installedAt?: string }) => void;
    setEnabled: (id: string, enabled: boolean) => void;
    setLoadError: (id: string, error: string | null) => void;
    setLoadIssue: (url: string, error: string | null) => void;
    remove: (id: string) => void;
};

export const usePluginStore = create<PluginStore>()(
    persist(
        (set) => ({
            plugins: [],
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
            setLoadIssue: (url, error) =>
                set((state) => {
                    const next = { ...state.loadIssues };
                    if (error) next[url] = error;
                    else delete next[url];
                    return { loadIssues: next };
                }),
            remove: (id) => set((state) => ({ plugins: state.plugins.filter((item) => item.id !== id) })),
        }),
        {
            name: "xhcy-canvas:plugin_store",
            storage: createJSONStorage(() => localForageStorage),
            partialize: (state) => ({ plugins: state.plugins }),
        },
    ),
);
