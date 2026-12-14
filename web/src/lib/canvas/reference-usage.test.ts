// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { evaluateReferenceUsage, parseMentionedNodeIds, type ReferenceUsageEntry } from "./reference-usage";

const entry = (partial: Partial<ReferenceUsageEntry> & { id: string }): ReferenceUsageEntry => ({ kind: "image", hasContent: true, ...partial });
const img = entry({ id: "img-1" });
const vid = entry({ id: "vid-1", kind: "video" });
const aud = entry({ id: "aud-1", kind: "audio" });
const txt = entry({ id: "txt-1", kind: "text" });
const all = [img, vid, aud, txt];

describe("evaluateReferenceUsage · 模式×类型矩阵", () => {
    test("image 模式消费图片+文本，视频/音频 unusedMode", () => {
        expect(evaluateReferenceUsage(all, { mode: "image" })).toEqual([{ used: true }, { used: false, reason: "mode" }, { used: false, reason: "mode" }, { used: true }]);
    });

    test("text 模式只内联图片+文本；视频标 videoWriting（写作模型无视频附件能力），音频 unusedMode", () => {
        expect(evaluateReferenceUsage(all, { mode: "text" })).toEqual([{ used: true }, { used: false, reason: "videoWriting" }, { used: false, reason: "mode" }, { used: true }]);
    });

    test("audio 模式丢全部媒体，只消费文本", () => {
        expect(evaluateReferenceUsage(all, { mode: "audio" })).toEqual([{ used: false, reason: "mode" }, { used: false, reason: "mode" }, { used: false, reason: "mode" }, { used: true }]);
    });

    test("video 模式全消费", () => {
        expect(evaluateReferenceUsage(all, { mode: "video" })).toEqual([{ used: true }, { used: true }, { used: true }, { used: true }]);
    });

    test("mode 缺省时不做模式排除", () => {
        expect(evaluateReferenceUsage(all)).toEqual([{ used: true }, { used: true }, { used: true }, { used: true }]);
    });
});

describe("evaluateReferenceUsage · 空内容/重复/previous", () => {
    test("空内容 unusedEmpty，优先于模式原因", () => {
        expect(evaluateReferenceUsage([entry({ id: "img-empty", hasContent: false }), entry({ id: "vid-empty", kind: "video", hasContent: false })], { mode: "image" })).toEqual([
            { used: false, reason: "empty" },
            { used: false, reason: "empty" },
        ]);
    });

    test("重复连入保首现，后出现 unusedDuplicate", () => {
        expect(evaluateReferenceUsage([img, vid, entry({ id: "img-1" })], { mode: "video" })).toEqual([{ used: true }, { used: true }, { used: false, reason: "duplicate" }]);
    });

    test("previous 条目 unusedPrevious，且不占去重首现名额", () => {
        expect(evaluateReferenceUsage([entry({ id: "img-1", previous: true }), img], { mode: "image" })).toEqual([{ used: false, reason: "previous" }, { used: true }]);
    });

    test("previous 优先于空内容与模式（整批上次输入统一置灰）", () => {
        expect(evaluateReferenceUsage([entry({ id: "vid-1", kind: "video", hasContent: false, previous: true })], { mode: "image" })).toEqual([{ used: false, reason: "previous" }]);
    });
});

describe("evaluateReferenceUsage · @ 提及", () => {
    test("提及一个时未提及整批 unusedMention，被提及者 used", () => {
        expect(evaluateReferenceUsage(all, { mode: "video", mentionText: "@[node:img-1] 照着这张" })).toEqual([
            { used: true },
            { used: false, reason: "mention" },
            { used: false, reason: "mention" },
            { used: false, reason: "mention" },
        ]);
    });

    test("无 token 时不排除任何条目", () => {
        expect(evaluateReferenceUsage(all, { mode: "video", mentionText: "生成一张主图" })).toEqual([{ used: true }, { used: true }, { used: true }, { used: true }]);
    });

    test("mentionText 缺省/空白时不排除", () => {
        expect(evaluateReferenceUsage([img, vid], { mode: "video" })).toEqual([{ used: true }, { used: true }]);
        expect(evaluateReferenceUsage([img, vid], { mode: "video", mentionText: "   " })).toEqual([{ used: true }, { used: true }]);
    });

    test("token 全不可解析（节点已删）时回退全部资源，不排除", () => {
        expect(evaluateReferenceUsage(all, { mode: "video", mentionText: "@[node:gone-1] 生成主图" })).toEqual([{ used: true }, { used: true }, { used: true }, { used: true }]);
    });

    test("token 指向空内容节点不算解析成功（生成侧它不是输入），不排除其余", () => {
        const empty = entry({ id: "img-empty", hasContent: false });
        expect(evaluateReferenceUsage([empty, vid], { mode: "video", mentionText: "@[node:img-empty]" })).toEqual([{ used: false, reason: "empty" }, { used: true }]);
    });

    test("token 指向 previous 条目不算解析成功，不排除直连条目", () => {
        const prev = entry({ id: "img-prev", previous: true });
        expect(evaluateReferenceUsage([prev, vid], { mode: "video", mentionText: "@[node:img-prev]" })).toEqual([{ used: false, reason: "previous" }, { used: true }]);
    });

    test("组展开条目靠组 id 被提及选中；子节点 id 的 token 解析不了", () => {
        const childA = entry({ id: "img-a", mentionIds: ["group-1"] });
        const childB = entry({ id: "img-b", mentionIds: ["group-1"] });
        expect(evaluateReferenceUsage([childA, childB, vid], { mode: "video", mentionText: "@[node:group-1]" })).toEqual([{ used: true }, { used: true }, { used: false, reason: "mention" }]);
        expect(evaluateReferenceUsage([childA, childB, vid], { mode: "video", mentionText: "@[node:img-a]" })).toEqual([{ used: true }, { used: true }, { used: true }]);
    });

    test("被提及但模式不消费时仍 unusedMode；未提及优先报 mention", () => {
        expect(evaluateReferenceUsage([img, vid], { mode: "image", mentionText: "@[node:vid-1]" })).toEqual([{ used: false, reason: "mention" }, { used: false, reason: "mode" }]);
    });

    test("重复提及同一节点不影响判定", () => {
        expect(evaluateReferenceUsage([img, vid], { mode: "video", mentionText: "@[node:img-1] 和 @[node:img-1]" })).toEqual([{ used: true }, { used: false, reason: "mention" }]);
    });
});

describe("parseMentionedNodeIds", () => {
    test("按出现顺序解析 token id，普通 @ 文本不算 token", () => {
        expect(parseMentionedNodeIds("@[node:a] 中间 @某人 @[node:b-c] 尾")).toEqual(["a", "b-c"]);
        expect(parseMentionedNodeIds("没有引用")).toEqual([]);
    });
});
