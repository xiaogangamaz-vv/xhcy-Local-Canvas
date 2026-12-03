// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { detectProjectSaveConflicts, readPersistedRevisions } from "./project-save-conflict";

const rev = (id: string, updatedAt: string) => ({ id, updatedAt });

describe("detectProjectSaveConflicts", () => {
    test("no conflict when only this tab changed projects since base", () => {
        const conflicts = detectProjectSaveConflicts({
            stored: [rev("a", "t1")],
            storedDeletedIds: new Set(),
            outgoing: [rev("a", "t2")],
            base: new Map([["a", "t1"]]),
        });
        expect(conflicts).toEqual([]);
    });

    test("conflict when another tab saved a newer version of a project this tab also edited", () => {
        const conflicts = detectProjectSaveConflicts({
            stored: [rev("a", "t3")],
            storedDeletedIds: new Set(),
            outgoing: [rev("a", "t2")],
            base: new Map([["a", "t1"]]),
        });
        expect(conflicts).toEqual(["a"]);
    });

    test("conflict when another tab created a project this tab never saw (write would erase it)", () => {
        const conflicts = detectProjectSaveConflicts({
            stored: [rev("a", "t1"), rev("b", "t1")],
            storedDeletedIds: new Set(),
            outgoing: [rev("a", "t2")],
            base: new Map([["a", "t1"]]),
        });
        expect(conflicts).toEqual(["b"]);
    });

    test("conflict when another tab deleted a project this tab still holds (write would resurrect it)", () => {
        const conflicts = detectProjectSaveConflicts({
            stored: [],
            storedDeletedIds: new Set(["a"]),
            outgoing: [rev("a", "t2")],
            base: new Map([["a", "t1"]]),
        });
        expect(conflicts).toEqual(["a"]);
    });

    test("no conflict when this tab itself deleted the project", () => {
        const conflicts = detectProjectSaveConflicts({
            stored: [rev("a", "t1")],
            storedDeletedIds: new Set(),
            outgoing: [],
            base: new Map([["a", "t1"]]),
        });
        expect(conflicts).toEqual([]);
    });

    test("no conflict when stored version still equals base (other tab only read)", () => {
        const conflicts = detectProjectSaveConflicts({
            stored: [rev("a", "t1")],
            storedDeletedIds: new Set(),
            outgoing: [rev("a", "t1")],
            base: new Map([["a", "t1"]]),
        });
        expect(conflicts).toEqual([]);
    });
});

describe("readPersistedRevisions", () => {
    test("extracts project revisions, tombstones and titles, tolerates junk", () => {
        const payload = JSON.stringify({ state: { projects: [{ id: "a", updatedAt: "t1", title: "项目甲" }, { id: "b" }, null], deletedProjects: [{ id: "c", deletedAt: "t2" }] } });
        const { projects, deletedIds, titles } = readPersistedRevisions(payload);
        expect(projects).toEqual([{ id: "a", updatedAt: "t1", title: "项目甲" }]);
        expect([...deletedIds]).toEqual(["c"]);
        expect(titles.get("a")).toBe("项目甲");
        const junk = readPersistedRevisions("not json");
        expect(junk.projects).toEqual([]);
        expect(junk.deletedIds.size).toBe(0);
        expect(readPersistedRevisions(null).projects).toEqual([]);
    });
});
