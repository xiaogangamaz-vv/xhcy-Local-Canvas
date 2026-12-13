// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { sortByCreatedAt } from "./asset-sort";

const items = [
    { id: "mid", createdAt: "2026-12-02T00:00:00.000Z" },
    { id: "new", createdAt: "2026-12-03T00:00:00.000Z" },
    { id: "old", createdAt: "2026-12-01T00:00:00.000Z" },
];

describe("sortByCreatedAt", () => {
    test("newest first and oldest first are exact reverses for distinct times", () => {
        expect(sortByCreatedAt(items, "newest").map((item) => item.id)).toEqual(["new", "mid", "old"]);
        expect(sortByCreatedAt(items, "oldest").map((item) => item.id)).toEqual(["old", "mid", "new"]);
    });

    test("does not mutate the input array", () => {
        const input = [...items];
        sortByCreatedAt(input, "oldest");
        expect(input.map((item) => item.id)).toEqual(["mid", "new", "old"]);
    });

    test("equal timestamps keep the original order in both directions", () => {
        const same = [
            { id: "a", createdAt: "2026-12-01T00:00:00.000Z" },
            { id: "b", createdAt: "2026-12-01T00:00:00.000Z" },
            { id: "c", createdAt: "2026-12-02T00:00:00.000Z" },
        ];
        expect(sortByCreatedAt(same, "newest").map((item) => item.id)).toEqual(["c", "a", "b"]);
        expect(sortByCreatedAt(same, "oldest").map((item) => item.id)).toEqual(["a", "b", "c"]);
    });

    test("missing or broken createdAt counts as oldest", () => {
        const broken = [{ id: "none" }, { id: "bad", createdAt: "not-a-date" }, { id: "real", createdAt: "2026-12-01T00:00:00.000Z" }];
        expect(sortByCreatedAt(broken, "newest").map((item) => item.id)).toEqual(["real", "none", "bad"]);
        expect(sortByCreatedAt(broken, "oldest").map((item) => item.id)).toEqual(["none", "bad", "real"]);
    });

    test("empty input stays empty", () => {
        expect(sortByCreatedAt([], "newest")).toEqual([]);
    });
});
