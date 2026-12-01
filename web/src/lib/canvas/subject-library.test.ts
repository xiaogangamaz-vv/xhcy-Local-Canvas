// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    createSubject,
    findSubject,
    loadSubjectLibrary,
    parseSubjectLibrary,
    removeSubject,
    serializeSubjectLibrary,
    subjectReferenceList,
    updateSubject,
    type Subject,
} from "./subject-library";

const NOW = "2026-12-01T00:00:00.000Z";
const LATER = "2026-12-02T00:00:00.000Z";

const sample = (id: string, name = "林小满"): Subject =>
    createSubject(
        {
            name,
            profile: { appearance: "黑色长发，杏眼", outfit: "米白针织开衫", personality: "安静克制" },
            lockImages: [
                { assetId: "a1", storageKey: "img-1", role: "正面" },
                { assetId: "a2", storageKey: "img-2", role: "背面" },
            ],
            tags: ["主角", " 现代 "],
        },
        { id, now: NOW },
    );

describe("createSubject", () => {
    test("fills defaults, cleans tags, stamps both times", () => {
        const subject = sample("s1");
        expect(subject.kind).toBe("character");
        expect(subject.tags).toEqual(["主角", "现代"]);
        expect(subject.createdAt).toBe(NOW);
        expect(subject.updatedAt).toBe(NOW);
        expect(subject.profile.personality).toBe("安静克制");
    });

    test("drops lock images without any reference", () => {
        const subject = createSubject({ name: "x", lockImages: [{ role: "正面" }, { storageKey: "k" }] }, { id: "s2", now: NOW });
        expect(subject.lockImages).toEqual([{ assetId: undefined, storageKey: "k", url: undefined, role: undefined, note: undefined }]);
    });
});

describe("updateSubject / removeSubject / findSubject", () => {
    test("update is immutable, bumps updatedAt, keeps id/createdAt", () => {
        const before = [sample("s1")];
        const after = updateSubject(before, "s1", { name: "林小满（青年）" }, LATER);
        expect(after).not.toBe(before);
        expect(after[0].name).toBe("林小满（青年）");
        expect(after[0].updatedAt).toBe(LATER);
        expect(after[0].createdAt).toBe(NOW);
        expect(before[0].name).toBe("林小满");
    });

    test("update/remove of a missing id returns the same reference", () => {
        const before = [sample("s1")];
        expect(updateSubject(before, "nope", { name: "x" })).toBe(before);
        expect(removeSubject(before, "nope")).toBe(before);
    });

    test("remove drops only the target; find locates by id", () => {
        const before = [sample("s1"), sample("s2", "陈默")];
        const after = removeSubject(before, "s1");
        expect(after.map((s) => s.id)).toEqual(["s2"]);
        expect(findSubject(before, "s2")?.name).toBe("陈默");
        expect(findSubject(before, "nope")).toBeUndefined();
    });
});

describe("subjectReferenceList", () => {
    test("keeps order, dedupes same image+role, labels by role or fallback", () => {
        const subject = createSubject(
            {
                name: "陈默",
                lockImages: [
                    { assetId: "a1", storageKey: "img-1", role: "正面" },
                    { assetId: "a1", storageKey: "img-1", role: "正面" },
                    { storageKey: "img-9" },
                ],
            },
            { id: "s3", now: NOW },
        );
        const refs = subjectReferenceList(subject);
        expect(refs).toHaveLength(2);
        expect(refs[0]).toMatchObject({ assetId: "a1", storageKey: "img-1", role: "正面", label: "正面" });
        expect(refs[1].label).toBe("陈默 参考图 2");
    });

    test("same image under different roles is kept twice", () => {
        const subject = createSubject(
            { name: "合图", lockImages: [{ storageKey: "sheet", role: "正面" }, { storageKey: "sheet", role: "背面" }] },
            { id: "s4", now: NOW },
        );
        expect(subjectReferenceList(subject)).toHaveLength(2);
    });
});

describe("serialize / parse", () => {
    test("round-trips through JSON with the version field", () => {
        const subjects = [sample("s1"), sample("s2", "陈默")];
        const text = serializeSubjectLibrary(subjects);
        expect(JSON.parse(text).version).toBe(1);
        expect(parseSubjectLibrary(text)).toEqual(subjects);
    });

    test("rejects corrupt payloads wholesale", () => {
        expect(parseSubjectLibrary("not json")).toBeNull();
        expect(parseSubjectLibrary(JSON.stringify({ version: 2, subjects: [] }))).toBeNull();
        expect(parseSubjectLibrary(JSON.stringify({ version: 1, subjects: "x" }))).toBeNull();
        expect(parseSubjectLibrary(JSON.stringify({ version: 1, subjects: [{ id: "s", name: "x", kind: "alien", createdAt: NOW, updatedAt: NOW }] }))).toBeNull();
        expect(parseSubjectLibrary(JSON.stringify({ version: 1, subjects: [{ id: "s", name: "x", kind: "character", createdAt: NOW, updatedAt: NOW, lockImages: [{ role: "无引用" }] }] }))).toBeNull();
        expect(parseSubjectLibrary(null)).toBeNull();
    });

    test("accepts an empty library and an already-parsed object", () => {
        expect(parseSubjectLibrary({ version: 1, subjects: [] })).toEqual([]);
    });
});

describe("loadSubjectLibrary", () => {
    test("absent storage reads as an empty, non-corrupt library", async () => {
        // bun test 环境无 window，localForageStorage.getItem 返回 null，即「无存档」分支。
        expect(await loadSubjectLibrary()).toEqual({ subjects: [], corrupt: false });
    });
});
