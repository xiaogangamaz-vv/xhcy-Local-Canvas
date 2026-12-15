/**
 * 音色收藏（第五批泳道E）：MiniMax 音色 id 与本地音色预设 id 共用一套收藏存储。
 * 独立 localForage 键，不改音色库 schema（voice-library 版本信封不动）；
 * 解析严格：非字符串数组整份拒绝为空集并标记 corrupt，调用方只读不覆盖原文。
 * 筛选为纯函数：关键词匹配 id/label（大小写不敏感子串），收藏优先排序。
 */

import { localForageStorage } from "@/lib/localforage-storage";

export const VOICE_FAVORITES_STORAGE_KEY = "xhcy-canvas:voice_favorites";

export type VoiceFavoritesLoad = { ids: string[]; corrupt: boolean };

/** 解析落盘内容：JSON 字符串数组（去重、去空）；形态不对返回 null。 */
export function parseVoiceFavorites(raw: unknown): string[] | null {
    let value: unknown = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    if (!Array.isArray(value)) return null;
    const ids: string[] = [];
    for (const item of value) {
        if (typeof item !== "string") return null;
        const id = item.trim();
        if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
}

export function serializeVoiceFavorites(ids: string[]): string {
    return JSON.stringify(ids);
}

/** 切换收藏：已收藏移除、未收藏追加；返回新数组（不改入参）。 */
export function toggleVoiceFavorite(ids: string[], id: string): string[] {
    return ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
}

/**
 * 音色筛选：query 子串匹配 id/label；onlyFavorites 只留收藏；
 * 结果收藏在前、组内保持原序（稳定排序，不打乱上游/库内顺序）。
 */
export function filterVoices<T extends { id: string; label: string }>(items: T[], options: { query?: string; favorites?: string[]; onlyFavorites?: boolean }): T[] {
    const query = (options.query ?? "").trim().toLowerCase();
    const favorites = new Set(options.favorites ?? []);
    const matched = items.filter((item) => {
        if (options.onlyFavorites && !favorites.has(item.id)) return false;
        if (!query) return true;
        return item.id.toLowerCase().includes(query) || item.label.toLowerCase().includes(query);
    });
    return [...matched.filter((item) => favorites.has(item.id)), ...matched.filter((item) => !favorites.has(item.id))];
}

export async function loadVoiceFavorites(): Promise<VoiceFavoritesLoad> {
    const raw = await localForageStorage.getItem(VOICE_FAVORITES_STORAGE_KEY);
    if (!raw) return { ids: [], corrupt: false };
    const ids = parseVoiceFavorites(raw);
    return ids ? { ids, corrupt: false } : { ids: [], corrupt: true };
}

export async function saveVoiceFavorites(ids: string[]): Promise<void> {
    await localForageStorage.setItem(VOICE_FAVORITES_STORAGE_KEY, serializeVoiceFavorites(ids));
}
