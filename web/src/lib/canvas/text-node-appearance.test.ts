// @ts-ignore bun:test 仅在 bun test 运行时可用。
import { describe, expect, test } from "bun:test";

import { appendTextVersion, readTextBackground, resolveTextBackground, sanitizeTextBackground, textBackgroundPatch, textVersionPager } from "./text-node-appearance";

describe("文本背景色", () => {
    test("消毒未知值回落 none；浅/深主题解析不同色；patch 可持久化往返", () => {
        expect(sanitizeTextBackground("yellow")).toBe("yellow");
        expect(sanitizeTextBackground("#fff")).toBe("none");
        expect(sanitizeTextBackground(undefined)).toBe("none");
        expect(resolveTextBackground("yellow", "light")).not.toBe(resolveTextBackground("yellow", "dark"));
        expect(resolveTextBackground("none", "light")).toBeUndefined();
        expect(readTextBackground(textBackgroundPatch("sky") as never)).toBe("sky");
    });
});

describe("文本版本翻页", () => {
    const texts = [
        { id: "a", status: "success" as const, content: "一" },
        { id: "b", status: "success" as const, content: "二" },
        { id: "c", status: "success" as const, content: "三" },
    ];
    test("i/N 与前后 id；首尾无前/后；primary 缺失回落第一版", () => {
        expect(textVersionPager(texts, "b")).toEqual({ index: 1, total: 3, currentId: "b", prevId: "a", nextId: "c" });
        expect(textVersionPager(texts, "a").prevId).toBeUndefined();
        expect(textVersionPager(texts, "c").nextId).toBeUndefined();
        expect(textVersionPager(texts, "missing").index).toBe(0);
        expect(textVersionPager(undefined, undefined).total).toBe(0);
    });
    test("改写追加新版本并设当前，原文留版；同稿不追加；无版本表先立旧稿为第一版", () => {
        let n = 0;
        const makeId = () => `v${++n}`;
        const patch = appendTextVersion({ texts, primaryTextId: "b", content: "二" }, "二改", makeId);
        expect(patch.texts?.map((t) => t.content)).toEqual(["一", "二", "三", "二改"]);
        expect(patch.primaryTextId).toBe(patch.texts?.[3].id);
        expect(appendTextVersion({ texts, primaryTextId: "b" }, "二", makeId)).toEqual({});
        const first = appendTextVersion({ content: "旧稿" }, "新稿", makeId);
        expect(first.texts?.map((t) => t.content)).toEqual(["旧稿", "新稿"]);
    });
});
