// @ts-ignore bun:test 仅在 bun test 运行时可用。
import { describe, expect, test } from "bun:test";

import { filterCreateMenuItems, historyEntryAddState, historyEntryToNodeDraft } from "./create-menu-search";
import type { UnifiedGenerationHistoryEntry } from "./generation-history";

const items = [
    { type: "text", title: "文本", description: "脚本、广告词", keywords: "text wenben" },
    { type: "image", title: "图片", description: "生图", keywords: "image tupian" },
    { type: "sticky-note:note", title: "便利贴", description: "备注 memo", keywords: "memo" },
];
const entry = (patch: Partial<UnifiedGenerationHistoryEntry>): UnifiedGenerationHistoryEntry => ({ id: "1", source: "task", kind: "image", status: "succeeded", title: "海报", createdAt: "2026-12-14T00:00:00.000Z", ...patch });

describe("filterCreateMenuItems", () => {
    test("空查询返回全部；标题/描述/关键词/类型均可搜，多词 AND", () => {
        expect(filterCreateMenuItems(items, "  ")).toHaveLength(3);
        expect(filterCreateMenuItems(items, "广告").map((i) => i.type)).toEqual(["text"]);
        expect(filterCreateMenuItems(items, "MEMO").map((i) => i.type)).toEqual(["sticky-note:note"]);
        expect(filterCreateMenuItems(items, "image 生图").map((i) => i.type)).toEqual(["image"]);
        expect(filterCreateMenuItems(items, "不存在")).toEqual([]);
    });
});

describe("historyEntryToNodeDraft", () => {
    test("有预览媒体落图片/视频节点并带 storageKey 与提示词", () => {
        const draft = historyEntryToNodeDraft(entry({ preview: { kind: "image", storageKey: "image:abc" }, promptSummary: "一只猫" }));
        expect(draft?.type).toBe("image");
        expect(draft?.metadata.storageKey).toBe("image:abc");
        expect(draft?.metadata.prompt).toBe("一只猫");
        expect(historyEntryToNodeDraft(entry({ kind: "video", preview: { kind: "video", url: "https://x/v.mp4" } }))?.type).toBe("video");
    });
    test("无预览有提示词落文本节点；失败/无内容不可添加并给出原因", () => {
        expect(historyEntryToNodeDraft(entry({ promptSummary: "提示词" }))?.type).toBe("text");
        expect(historyEntryToNodeDraft(entry({ status: "failed", promptSummary: "x" }))).toBeNull();
        expect(historyEntryAddState(entry({ status: "failed" }))).toEqual({ addable: false, reasonKey: "failed" });
        expect(historyEntryAddState(entry({}))).toEqual({ addable: false, reasonKey: "noPreview" });
        expect(historyEntryAddState(entry({ promptSummary: "x" })).addable).toBe(true);
    });
});
