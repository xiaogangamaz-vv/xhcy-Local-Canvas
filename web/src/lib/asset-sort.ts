/**
 * 资产库排序（ComfyReel 小项 #4）：新→旧 / 旧→新切换的唯一口径。
 * 资产页、画布侧栏资产 tab、资产选择弹窗三处列表共用这一份，不各写一份 sort。
 * 按 createdAt（ISO 字符串）排；时间缺失/损坏的条目按最旧处理（新→旧时沉底、
 * 旧→新时居首），同时间保持入参原序（稳定排序），不改入参数组。
 */

export type AssetSortOrder = "newest" | "oldest";

export const ASSET_SORT_ORDERS: readonly AssetSortOrder[] = ["newest", "oldest"];

function createdAtMs(value: string | undefined): number {
    const ms = value ? Date.parse(value) : NaN;
    return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

export function sortByCreatedAt<T extends { createdAt?: string }>(items: readonly T[], order: AssetSortOrder): T[] {
    const direction = order === "oldest" ? 1 : -1;
    return items
        .map((item, index) => ({ item, index, ms: createdAtMs(item.createdAt) }))
        .sort((a, b) => {
            if (a.ms !== b.ms) return (a.ms < b.ms ? -1 : 1) * direction;
            return a.index - b.index;
        })
        .map(({ item }) => item);
}
