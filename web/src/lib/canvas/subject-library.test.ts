// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    createSubject,
    createSubjectFromTheme,
    findSubject,
    loadAvailableSceneThemes,
    listSubjectFolders,
    loadSubjectLibrary,
    normalizeSubjectFolder,
    parseSubjectLibrary,
    removeSubject,
    serializeSubjectLibrary,
    subjectInFolder,
    subjectReferenceList,
    updateSubject,
    type CreateSubjectFromThemeDeps,
    type SceneThemeLike,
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

describe("createSubjectFromTheme", () => {
    const JIANGNAN: SceneThemeLike = { id: "jiangnan-ancient-town", name: "江南古镇" };

    // 内存版契约 + 存储注入：主题解析与落库都走 deps，不依赖 scene-themes.ts 与真实存储。
    const themeDeps = (initial: Subject[] = [], fixed?: { id: string }) => {
        let stored = initial;
        let saves = 0;
        const deps: CreateSubjectFromThemeDeps = {
            getSceneTheme: (id) => (id === JIANGNAN.id ? JIANGNAN : undefined),
            listSceneThemes: () => [JIANGNAN],
            buildSceneSubjectDraft: (theme) => ({
                name: theme.name,
                kind: "scene",
                profile: { appearance: "粉墙黛瓦，临水而建", outfit: "", personality: "" },
                tags: ["江南", "古镇"],
            }),
            loadLibrary: async () => ({ subjects: stored, corrupt: false }),
            saveLibrary: async (subjects) => {
                saves += 1;
                stored = subjects;
            },
            id: fixed?.id,
            now: NOW,
        };
        return { deps, stored: () => stored, saves: () => saves };
    };

    test("creates a scene subject from the draft, stamps themeId, and persists it", async () => {
        const fake = themeDeps([], { id: "from-theme-1" });
        const created = await createSubjectFromTheme(JIANGNAN.id, fake.deps);
        expect(created.kind).toBe("scene");
        expect(created.themeId).toBe(JIANGNAN.id);
        expect(created.name).toBe("江南古镇");
        expect(created.profile.appearance).toContain("粉墙黛瓦");
        expect(created.tags).toEqual(["江南", "古镇"]);
        expect(fake.saves()).toBe(1);
        // 落库后能 list 出，且序列化往返后 themeId 还在。
        const listed = parseSubjectLibrary(serializeSubjectLibrary(fake.stored()));
        expect(listed?.map((subject) => subject.id)).toEqual(["from-theme-1"]);
        expect(listed?.[0].themeId).toBe(JIANGNAN.id);
    });

    test("unknown theme id throws and writes nothing", async () => {
        const fake = themeDeps();
        let thrown: unknown = null;
        try {
            await createSubjectFromTheme("no-such-theme", fake.deps);
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toContain("no-such-theme");
        expect(fake.saves()).toBe(0);
        expect(fake.stored()).toEqual([]);
    });

    test("refuses to write when the stored library is corrupt", async () => {
        const fake = themeDeps();
        fake.deps.loadLibrary = async () => ({ subjects: [], corrupt: true });
        let thrown: unknown = null;
        try {
            await createSubjectFromTheme(JIANGNAN.id, fake.deps);
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBeInstanceOf(Error);
        expect(fake.saves()).toBe(0);
    });

    test("same theme twice creates two subjects (createSubject has no name dedupe)", async () => {
        const fake = themeDeps();
        const first = await createSubjectFromTheme(JIANGNAN.id, fake.deps);
        const second = await createSubjectFromTheme(JIANGNAN.id, fake.deps);
        expect(first.id).not.toBe(second.id);
        expect(fake.stored().map((subject) => subject.name)).toEqual(["江南古镇", "江南古镇"]);
        expect(fake.stored().every((subject) => subject.themeId === JIANGNAN.id)).toBe(true);
    });

    test("loadAvailableSceneThemes uses the injected lister", async () => {
        const fake = themeDeps();
        expect(await loadAvailableSceneThemes(fake.deps)).toEqual([JIANGNAN]);
    });

    test("legacy payloads without themeId still parse; themeId reads as undefined", () => {
        const legacy = JSON.stringify({
            version: 1,
            subjects: [{ id: "s", name: "旧场景", kind: "scene", createdAt: NOW, updatedAt: NOW, profile: { appearance: "a", outfit: "", personality: "" }, lockImages: [], tags: [] }],
        });
        const parsed = parseSubjectLibrary(legacy);
        expect(parsed).toHaveLength(1);
        expect(parsed?.[0].themeId).toBeUndefined();
    });

    test("a non-string themeId in storage is rejected as corrupt", () => {
        const bad = JSON.stringify({ version: 1, subjects: [{ id: "s", name: "x", kind: "scene", themeId: 42, createdAt: NOW, updatedAt: NOW }] });
        expect(parseSubjectLibrary(bad)).toBeNull();
    });
});

describe("subject folders (#4)", () => {
    const inFolder = (id: string, folder?: string) => createSubject({ name: id, folder }, { id, now: NOW });

    test("normalizeSubjectFolder trims segments and drops empties; blank means uncategorized", () => {
        expect(normalizeSubjectFolder(" 电商 / 模特 ")).toBe("电商/模特");
        expect(normalizeSubjectFolder("/电商//模特/")).toBe("电商/模特");
        expect(normalizeSubjectFolder("")).toBeUndefined();
        expect(normalizeSubjectFolder("  /  ")).toBeUndefined();
        expect(normalizeSubjectFolder(undefined)).toBeUndefined();
        expect(normalizeSubjectFolder(42)).toBeUndefined();
    });

    test("createSubject stores the normalized folder; update can move or clear it", () => {
        const created = inFolder("s1", " 电商/模特 ");
        expect(created.folder).toBe("电商/模特");
        const moved = updateSubject([created], "s1", { folder: "短剧" }, LATER);
        expect(moved[0].folder).toBe("短剧");
        const cleared = updateSubject(moved, "s1", { folder: "" }, LATER);
        expect(cleared[0].folder).toBeUndefined();
        const untouched = updateSubject([created], "s1", { name: "改名" }, LATER);
        expect(untouched[0].folder).toBe("电商/模特");
    });

    test("listSubjectFolders derives intermediate folders and badge counts include nested subjects", () => {
        const subjects = [inFolder("a", "电商/模特"), inFolder("b", "电商/模特/夏装"), inFolder("c", "电商"), inFolder("d", "短剧"), inFolder("e")];
        expect(listSubjectFolders(subjects)).toEqual([
            { path: "电商", name: "电商", depth: 0, count: 3, directCount: 1 },
            { path: "电商/模特", name: "模特", depth: 1, count: 2, directCount: 1 },
            { path: "电商/模特/夏装", name: "夏装", depth: 2, count: 1, directCount: 1 },
            { path: "短剧", name: "短剧", depth: 0, count: 1, directCount: 1 },
        ]);
        expect(listSubjectFolders([])).toEqual([]);
        expect(listSubjectFolders([inFolder("x")])).toEqual([]);
    });

    test("a folder with only nested subjects still appears with the nested count", () => {
        expect(listSubjectFolders([inFolder("a", "电商/模特")])).toEqual([
            { path: "电商", name: "电商", depth: 0, count: 1, directCount: 0 },
            { path: "电商/模特", name: "模特", depth: 1, count: 1, directCount: 1 },
        ]);
    });

    test("subjectInFolder matches the folder itself and descendants, not prefix lookalikes", () => {
        expect(subjectInFolder(inFolder("a", "电商/模特"), "电商")).toBe(true);
        expect(subjectInFolder(inFolder("a", "电商/模特"), "电商/模特")).toBe(true);
        expect(subjectInFolder(inFolder("a", "电商城"), "电商")).toBe(false);
        expect(subjectInFolder(inFolder("a"), undefined)).toBe(true);
        expect(subjectInFolder(inFolder("a", "电商"), undefined)).toBe(false);
    });

    test("folder survives a serialize/parse round trip; legacy payloads without it parse as uncategorized", () => {
        const parsed = parseSubjectLibrary(serializeSubjectLibrary([inFolder("a", "电商/模特"), inFolder("b")]));
        expect(parsed?.map((subject) => subject.folder)).toEqual(["电商/模特", undefined]);
        const bad = JSON.stringify({ version: 1, subjects: [{ id: "s", name: "x", kind: "scene", folder: 42, createdAt: NOW, updatedAt: NOW }] });
        expect(parseSubjectLibrary(bad)).toBeNull();
    });
});
