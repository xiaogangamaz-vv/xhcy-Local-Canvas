// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { filterVoices, parseVoiceFavorites, serializeVoiceFavorites, toggleVoiceFavorite } from "./voice-favorites";

describe("voice favorites storage", () => {
    test("round-trips and dedupes", () => {
        expect(parseVoiceFavorites(serializeVoiceFavorites(["a", "b"]))).toEqual(["a", "b"]);
        expect(parseVoiceFavorites('["a","a"," b ",""]')).toEqual(["a", "b"]);
        expect(parseVoiceFavorites([])).toEqual([]);
    });

    test("rejects corrupt shapes wholesale", () => {
        expect(parseVoiceFavorites("not json")).toBeNull();
        expect(parseVoiceFavorites('{"a":1}')).toBeNull();
        expect(parseVoiceFavorites('["a",3]')).toBeNull();
        expect(parseVoiceFavorites(null)).toBeNull();
    });

    test("toggle adds and removes immutably", () => {
        const ids = ["a"];
        expect(toggleVoiceFavorite(ids, "b")).toEqual(["a", "b"]);
        expect(toggleVoiceFavorite(ids, "a")).toEqual([]);
        expect(ids).toEqual(["a"]);
    });
});

describe("voice filter", () => {
    const items = [
        { id: "sys-1", label: "温柔女声" },
        { id: "sys-2", label: "磁性男声" },
        { id: "clone-1", label: "我的声音" },
    ];

    test("query matches id and label case-insensitively", () => {
        expect(filterVoices(items, { query: "SYS" }).map((item) => item.id)).toEqual(["sys-1", "sys-2"]);
        expect(filterVoices(items, { query: "男声" }).map((item) => item.id)).toEqual(["sys-2"]);
        expect(filterVoices(items, { query: "不存在" })).toEqual([]);
    });

    test("favorites sort first, onlyFavorites filters", () => {
        expect(filterVoices(items, { favorites: ["clone-1"] }).map((item) => item.id)).toEqual(["clone-1", "sys-1", "sys-2"]);
        expect(filterVoices(items, { favorites: ["clone-1"], onlyFavorites: true }).map((item) => item.id)).toEqual(["clone-1"]);
        expect(filterVoices(items, { onlyFavorites: true })).toEqual([]);
    });
});
