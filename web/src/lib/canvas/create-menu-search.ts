import { CanvasNodeType, type CanvasNodeMetadata } from "@/types/canvas";

import type { UnifiedGenerationHistoryEntry } from "./generation-history";

/**
 * 添加菜单搜索与「从生成历史添加」的纯逻辑（ComfyReel 第二批泳道B）。
 * 数据来源复用 generation-history 的统一读模型（任务记录 + 生图/视频工作台日志），
 * 本模块只做过滤与「历史条目 → 节点草稿」映射，不另造历史存储。
 */

export type CreateMenuSearchItem = { type: string; title: string; description?: string; keywords?: string };

/** 菜单内搜索：标题/描述/类型/关键词任一包含查询词（大小写不敏感、多词 AND）；空查询返回全部。 */
export function filterCreateMenuItems<T extends CreateMenuSearchItem>(items: readonly T[], query: string): T[] {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [...items];
    return items.filter((item) => {
        const haystack = `${item.title} ${item.description ?? ""} ${item.type} ${item.keywords ?? ""}`.toLowerCase();
        return terms.every((term) => haystack.includes(term));
    });
}

export type HistoryNodeDraft = {
    type: CanvasNodeType.Image | CanvasNodeType.Video | CanvasNodeType.Text;
    title: string;
    metadata: CanvasNodeMetadata;
};

/**
 * 历史条目 → 可落画布的节点草稿：
 * - 有预览媒体（工作台日志首个产出）→ 图片/视频节点，content/storageKey 原样带上；
 * - 无预览但有提示词（任务记录不存媒体）→ 文本节点装提示词，不冒充媒体已找回；
 * - 失败条目或既无预览又无提示词 → null（菜单里禁用并说明，不落空节点）。
 */
export function historyEntryToNodeDraft(entry: UnifiedGenerationHistoryEntry): HistoryNodeDraft | null {
    if (entry.status === "failed") return null;
    const title = (entry.title || entry.promptSummary || "").trim().slice(0, 60);
    if (entry.preview && (entry.preview.url || entry.preview.storageKey)) {
        return {
            type: entry.preview.kind === "video" ? CanvasNodeType.Video : CanvasNodeType.Image,
            title,
            metadata: { content: entry.preview.url ?? "", storageKey: entry.preview.storageKey, status: "success", prompt: entry.promptSummary },
        };
    }
    const prompt = (entry.promptSummary || "").trim();
    if (prompt) return { type: CanvasNodeType.Text, title, metadata: { content: prompt, status: "idle", fontSize: 14 } };
    return null;
}

/** 历史列表在添加菜单里的可添加性与禁用原因键（文案由 UI 按 key 取 i18n）。 */
export function historyEntryAddState(entry: UnifiedGenerationHistoryEntry): { addable: boolean; reasonKey?: "failed" | "noPreview" } {
    if (entry.status === "failed") return { addable: false, reasonKey: "failed" };
    if (!historyEntryToNodeDraft(entry)) return { addable: false, reasonKey: "noPreview" };
    return { addable: true };
}
