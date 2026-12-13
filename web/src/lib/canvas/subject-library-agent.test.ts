// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    executeSubjectSave,
    executeSubjectSaveOps,
    listSubjectSummaries,
    notifySubjectsChanged,
    validateSubjectSaveInput,
    SUBJECTS_CHANGED_EVENT,
    type SubjectSaveDeps,
} from "./subject-library-agent";
import { createSubject, type Subject, type SubjectLibraryLoad } from "./subject-library";

const NOW = "2026-12-03T00:00:00.000Z";
const LATER = "2026-12-03T01:00:00.000Z";

/** 内存版主体库：load 读当前数组、save 整体替换，并记录 save 调用次数（断言拒写时一次都不许落盘）。 */
function memoryStore(initial: Subject[] = []) {
    let current = initial;
    let saves = 0;
    const deps: SubjectSaveDeps = {
        loadLibrary: async (): Promise<SubjectLibraryLoad> => ({ subjects: current, corrupt: false }),
        saveLibrary: async (subjects: Subject[]) => {
            saves += 1;
            current = subjects;
        },
    };
    return { deps, current: () => current, saves: () => saves };
}

describe("validateSubjectSaveInput", () => {
    test("accepts a minimal and a full input", () => {
        expect(validateSubjectSaveInput({ name: "林小满" })).toBeNull();
        expect(
            validateSubjectSaveInput({
                name: "江南古镇 · 雨夜",
                kind: "scene",
                themeId: "jiangnan-town",
                profile: { appearance: "临水主街", outfit: "青瓦木构", personality: "雨夜" },
                lockImages: [{ assetId: "a1", storageKey: "k1", url: "https://example.com/x.png", role: "主全景" }],
                tags: ["江南古镇"],
            }),
        ).toBeNull();
    });

    test("rejects missing name, bad kind and malformed fields", () => {
        expect(validateSubjectSaveInput({})).toContain("name");
        expect(validateSubjectSaveInput({ name: "  " })).toContain("name");
        expect(validateSubjectSaveInput({ name: "x", kind: "robot" })).toContain("kind");
        expect(validateSubjectSaveInput({ name: "x", tags: [1] })).toContain("tags");
        expect(validateSubjectSaveInput({ name: "x", profile: { appearance: 3 } })).toContain("profile.appearance");
    });

    test("rejects data: image bytes in any reference field", () => {
        expect(validateSubjectSaveInput({ name: "x", lockImages: [{ url: "data:image/png;base64,AAAA" }] })).toContain("data:");
        expect(validateSubjectSaveInput({ name: "x", lockImages: [{ storageKey: "data:image/png;base64,AAAA" }] })).toContain("data:");
        expect(validateSubjectSaveInput({ name: "x", lockImages: [{ assetId: "data:text/plain;base64,AAAA" }] })).toContain("data:");
    });

    test("rejects lock images without any reference", () => {
        expect(validateSubjectSaveInput({ name: "x", lockImages: [{ role: "正面" }] })).toContain("缺少引用");
        expect(validateSubjectSaveInput({ name: "x", lockImages: [{}] })).toContain("缺少引用");
    });
});

describe("executeSubjectSave", () => {
    test("creates a new subject and persists it at the head of the library", async () => {
        const store = memoryStore();
        const outcome = await executeSubjectSave(
            { name: "江南古镇 · 雨夜", kind: "scene", themeId: "jiangnan-town", lockImages: [{ storageKey: "img-1", role: "主全景" }], tags: ["江南古镇"] },
            { ...store.deps, id: "subj-1", now: NOW },
        );
        expect(outcome.action).toBe("created");
        expect(outcome.subject.id).toBe("subj-1");
        expect(outcome.subject.kind).toBe("scene");
        expect(outcome.subject.themeId).toBe("jiangnan-town");
        expect(outcome.subject.lockImages).toHaveLength(1);
        expect(store.current().map((subject) => subject.id)).toEqual(["subj-1"]);
        expect(store.saves()).toBe(1);
    });

    test("updates the same name+kind subject instead of duplicating it", async () => {
        const existing = createSubject(
            { name: "林小满", profile: { appearance: "黑色长发", outfit: "米白开衫", personality: "安静" }, lockImages: [{ assetId: "a1", role: "正面" }] },
            { id: "s1", now: NOW },
        );
        const store = memoryStore([existing]);
        const outcome = await executeSubjectSave({ name: "林小满", profile: { personality: "外向" } }, { ...store.deps, now: LATER });
        expect(outcome.action).toBe("updated");
        expect(outcome.subject.id).toBe("s1");
        expect(store.current()).toHaveLength(1);
        // profile 按段合并：没传的段保留原值；没传 lockImages 时锁定图不动。
        expect(outcome.subject.profile).toEqual({ appearance: "黑色长发", outfit: "米白开衫", personality: "外向" });
        expect(outcome.subject.lockImages).toHaveLength(1);
        expect(outcome.subject.updatedAt).toBe(LATER);
        expect(outcome.subject.createdAt).toBe(NOW);
    });

    test("replaces lock images and tags only when they are provided", async () => {
        const existing = createSubject({ name: "老宅", kind: "scene", lockImages: [{ assetId: "a1", role: "全景" }], tags: ["旧"] }, { id: "s2", now: NOW });
        const store = memoryStore([existing]);
        const outcome = await executeSubjectSave({ name: "老宅", kind: "scene", lockImages: [{ storageKey: "k9", role: "主全景" }], tags: ["新"] }, { ...store.deps, now: LATER });
        expect(outcome.subject.lockImages.map((image) => image.storageKey)).toEqual(["k9"]);
        expect(outcome.subject.tags).toEqual(["新"]);
    });

    test("same name with a different kind creates a separate subject", async () => {
        const existing = createSubject({ name: "阿珍", kind: "character" }, { id: "s3", now: NOW });
        const store = memoryStore([existing]);
        const outcome = await executeSubjectSave({ name: "阿珍", kind: "prop" }, { ...store.deps, id: "s4", now: LATER });
        expect(outcome.action).toBe("created");
        expect(store.current()).toHaveLength(2);
    });

    test("refuses to write when the stored library is corrupt, leaving the original untouched", async () => {
        let saves = 0;
        await expect(
            executeSubjectSave(
                { name: "x" },
                {
                    loadLibrary: async () => ({ subjects: [], corrupt: true }),
                    saveLibrary: async () => {
                        saves += 1;
                    },
                },
            ),
        ).rejects.toThrow("损坏");
        expect(saves).toBe(0);
    });

    test("rejects data: bytes before touching storage", async () => {
        const store = memoryStore();
        await expect(executeSubjectSave({ name: "x", lockImages: [{ url: "data:image/png;base64,AAAA" }] }, store.deps)).rejects.toThrow("data:");
        expect(store.saves()).toBe(0);
    });
});

describe("executeSubjectSaveOps", () => {
    test("accounts applied and failed per original index", async () => {
        const store = memoryStore();
        const outcome = await executeSubjectSaveOps(
            [
                { index: 0, input: { name: "场景一", kind: "scene" } },
                { index: 2, input: { name: "坏条目", lockImages: [{ url: "data:image/png;base64,AAAA" }] } },
                { index: 5, input: { name: "场景一", kind: "scene", tags: ["补存"] } },
            ],
            { ...store.deps, id: "batch-1", now: NOW },
        );
        expect(outcome.applied).toBe(2);
        expect(outcome.failed).toEqual([{ index: 2, type: "subjects_save", error: expect.stringContaining("data:") }]);
        // 批内同名同 kind 的第二条更新第一条，不产生重复条目。
        expect(outcome.subjects.map((subject) => subject.action)).toEqual(["created", "updated"]);
        expect(store.current()).toHaveLength(1);
        expect(store.current()[0].tags).toEqual(["补存"]);
    });
});

describe("listSubjectSummaries", () => {
    test("returns metadata and lock image counts without any image bytes", async () => {
        const subject = createSubject(
            { name: "江南古镇 · 雨夜", kind: "scene", themeId: "jiangnan-town", lockImages: [{ assetId: "a1", role: "主全景" }, { storageKey: "k2", role: "临水主街" }] },
            { id: "s9", now: NOW },
        );
        const result = await listSubjectSummaries({ loadLibrary: async () => ({ subjects: [subject], corrupt: false }) });
        expect(result.subjects).toEqual([{ id: "s9", name: "江南古镇 · 雨夜", kind: "scene", themeId: "jiangnan-town", lockImageCount: 2 }]);
        expect(JSON.stringify(result)).not.toContain("data:");
    });

    test("throws on a corrupt library instead of answering from an empty one", async () => {
        await expect(listSubjectSummaries({ loadLibrary: async () => ({ subjects: [], corrupt: true }) })).rejects.toThrow("损坏");
    });
});

describe("notifySubjectsChanged", () => {
    test("dispatches the canvas-subjects-changed event on the given target", () => {
        const target = new EventTarget();
        const seen: string[] = [];
        target.addEventListener(SUBJECTS_CHANGED_EVENT, (event) => seen.push(event.type));
        expect(notifySubjectsChanged(target)).toBe(true);
        expect(seen).toEqual(["canvas-subjects-changed"]);
    });
});

describe("subject folder via subjects_save (#4)", () => {
    test("validate rejects a non-string folder", () => {
        expect(validateSubjectSaveInput({ name: "x", folder: 42 })).toContain("folder");
        expect(validateSubjectSaveInput({ name: "x", folder: "电商/模特" })).toBeNull();
    });

    test("create lands in the folder; update without folder keeps it; empty string moves back to uncategorized", async () => {
        const store = memoryStore();
        const created = await executeSubjectSave({ name: "林小满", folder: " 电商 / 模特 " }, { ...store.deps, id: "s1", now: NOW });
        expect(created.subject.folder).toBe("电商/模特");
        const kept = await executeSubjectSave({ name: "林小满", tags: ["主角"] }, { ...store.deps, now: LATER });
        expect(kept.action).toBe("updated");
        expect(kept.subject.folder).toBe("电商/模特");
        const cleared = await executeSubjectSave({ name: "林小满", folder: "" }, { ...store.deps, now: LATER });
        expect(cleared.subject.folder).toBeUndefined();
    });
});
