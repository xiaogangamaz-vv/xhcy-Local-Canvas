// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { historyEntryToReference, subjectToReference, swapFirstLastFrame, swapReferenceRoles } from "./reference-sources";
import type { UnifiedGenerationHistoryEntry } from "./generation-history";
import type { Subject } from "./subject-library";

describe("reference-sources 参考来源与交换", () => {
    test("历史条目：成功且有预览媒体才可直加", () => {
        const base: UnifiedGenerationHistoryEntry = { id: "h1", source: "image-workbench", kind: "image", status: "succeeded", title: "红裙", createdAt: "2026-12-18T00:00:00Z", preview: { kind: "image", url: "a.png", storageKey: "ka" } };
        expect(historyEntryToReference(base)).toEqual({ kind: "image", title: "红裙", content: "a.png", storageKey: "ka" });
        expect(historyEntryToReference({ ...base, status: "failed" })).toBeNull();
        expect(historyEntryToReference({ ...base, preview: undefined })).toBeNull();
        expect(historyEntryToReference({ ...base, preview: { kind: "video", storageKey: "kv" } })?.content).toBe("");
    });

    test("主体库：取首张锁定图，无锁定图不可加", () => {
        const subject = { id: "s1", name: "阿星", lockImages: [{ storageKey: "k1" }, { url: "b.png" }] } as Subject;
        expect(subjectToReference(subject)).toEqual({ kind: "image", title: "阿星", content: "", storageKey: "k1" });
        expect(subjectToReference({ ...subject, lockImages: [] })).toBeNull();
    });

    test("首尾帧交换：顺序互换、未入列先补列、不足两张返回 null", () => {
        expect(swapFirstLastFrame(["a", "b", "c"], ["a", "b", "c"])).toEqual(["b", "a", "c"]);
        expect(swapFirstLastFrame([], ["a", "b"])).toEqual(["b", "a"]);
        expect(swapFirstLastFrame(["c", "a", "b"], ["a", "b"])).toEqual(["c", "b", "a"]);
        expect(swapFirstLastFrame(["a"], ["a"])).toBeNull();
    });

    test("角色互换：双向交换与单方挪移", () => {
        expect(swapReferenceRoles({ a: "product", b: "scene" }, "a", "b")).toEqual({ a: "scene", b: "product" });
        expect(swapReferenceRoles({ a: "product" }, "a", "b")).toEqual({ b: "product" });
        expect(swapReferenceRoles({ a: "product" }, "a", "a")).toEqual({ a: "product" });
    });
});
