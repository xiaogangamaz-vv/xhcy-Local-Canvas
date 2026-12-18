// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildAutoLinkCandidates, isUsableKeyword, matchAutoLink, titleKeywords } from "./autolink";
import type { Subject } from "./subject-library";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(id: string, type: CanvasNodeType, title: string, metadata: CanvasNodeData["metadata"] = { content: "x.png" }): CanvasNodeData {
    return { id, type, title, position: { x: 0, y: 0 }, width: 340, height: 240, metadata };
}

function subject(partial: Partial<Subject>): Subject {
    return { id: "s1", name: "小明", kind: "character", profile: { appearance: "", outfit: "", personality: "" }, lockImages: [], tags: [], createdAt: "", updatedAt: "", ...partial };
}

describe("isUsableKeyword / titleKeywords", () => {
    test("泛称、过短、纯数字、参考图N 不作关键词", () => {
        expect(isUsableKeyword("图片")).toBe(false);
        expect(isUsableKeyword("参考图1")).toBe(false);
        expect(isUsableKeyword("图")).toBe(false);
        expect(isUsableKeyword("123")).toBe(false);
        expect(isUsableKeyword("ab")).toBe(false);
        expect(isUsableKeyword("小明")).toBe(true);
        expect(isUsableKeyword("hero")).toBe(true);
    });

    test("标题去扩展名分词，整标题保留", () => {
        const words = titleKeywords("小明_正面照.png");
        expect(words).toContain("小明_正面照");
        expect(words).toContain("小明");
        expect(titleKeywords("图片")).toEqual([]);
    });

    test("无分隔符中文标题补 n-gram：只写名字也能命中，描述词不作关键词", () => {
        const words = titleKeywords("小明正面照");
        expect(words).toContain("小明");
        expect(words).not.toContain("正面");
        expect(words).not.toContain("正面照");
        const candidates = buildAutoLinkCandidates([node("a", CanvasNodeType.Image, "小明正面照")], [], new Set());
        expect(matchAutoLink("让小明站在海边看日落", candidates).map((item) => item.nodeId)).toEqual(["a"]);
        expect(matchAutoLink("换一个正面机位", candidates)).toEqual([]);
    });
});

describe("buildAutoLinkCandidates", () => {
    test("只收有内容的资源节点，排除自身与已连入", () => {
        const nodes = [node("a", CanvasNodeType.Image, "小明正面照"), node("b", CanvasNodeType.Image, "空图", { content: "" }), node("c", CanvasNodeType.Config, "配置节点"), node("d", CanvasNodeType.Text, "品牌文案", { content: "正文" })];
        const candidates = buildAutoLinkCandidates(nodes, [], new Set(["d"]));
        expect(candidates.map((item) => item.nodeId)).toEqual(["a"]);
    });

    test("主体名与标签经锁定图归属并入关键词", () => {
        const nodes = [node("a", CanvasNodeType.Image, "IMG_2041", { content: "blob:x", storageKey: "k1" })];
        const subjects = [subject({ lockImages: [{ storageKey: "k1" }], tags: ["男主角", "图"] })];
        const [candidate] = buildAutoLinkCandidates(nodes, subjects, new Set());
        expect(candidate.keywords).toContain("小明");
        expect(candidate.keywords).toContain("男主角");
        expect(candidate.keywords).not.toContain("图");
    });

    test("主体名与标题互含也归属", () => {
        const nodes = [node("a", CanvasNodeType.Image, "小明-侧面")];
        const [candidate] = buildAutoLinkCandidates(nodes, [subject({ tags: ["红外套"] })], new Set());
        expect(candidate.keywords).toContain("红外套");
    });
});

describe("matchAutoLink", () => {
    const candidates = buildAutoLinkCandidates([node("a", CanvasNodeType.Image, "小明正面照"), node("b", CanvasNodeType.Image, "海边日落"), node("c", CanvasNodeType.Image, "hero-cat")], [], new Set());

    test("中文关键词子串命中，取最长命中词", () => {
        const matches = matchAutoLink("让小明正面照里的人站在海边日落前", candidates);
        expect(matches.map((item) => item.nodeId)).toEqual(["a", "b"]);
        expect(matches[0].keyword).toBe("小明正面照");
    });

    test("英文按词边界命中，不误伤 category", () => {
        expect(matchAutoLink("a category page", candidates)).toEqual([]);
        expect(matchAutoLink("the hero-cat runs", candidates).map((item) => item.nodeId)).toEqual(["c"]);
    });

    test("匹配不到不硬塞；dismissed 不再引用；max 截断", () => {
        expect(matchAutoLink("完全无关的提示词", candidates)).toEqual([]);
        expect(matchAutoLink("小明正面照", candidates, { dismissed: new Set(["a"]) })).toEqual([]);
        expect(matchAutoLink("小明正面照 海边日落", candidates, { max: 1 })).toHaveLength(1);
        expect(matchAutoLink("", candidates)).toEqual([]);
    });
});
