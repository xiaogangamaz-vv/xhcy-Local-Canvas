// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    addProjectToTrash,
    createProjectSnapshot,
    deleteProjectFromTrash,
    deleteProjectSnapshot,
    getProjectSnapshot,
    isTrashEntryExpired,
    listProjectSnapshots,
    listProjectTrash,
    purgeExpiredProjectTrash,
    restoreProjectFromTrash,
    trashEntryExpiresAt,
    PROJECT_SNAPSHOT_AUTO_MAX_PER_PROJECT,
    PROJECT_SNAPSHOT_KEY_PREFIX,
    PROJECT_SNAPSHOT_MANUAL_MAX_PER_PROJECT,
    PROJECT_TRASH_MAX_ENTRIES,
    PROJECT_TRASH_RETENTION_DAYS,
    PROJECT_TRASH_STORAGE_KEY,
    ProjectHistoryStorageCorruptError,
    type ProjectHistoryStorage,
} from "./project-versions";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";

class MemoryStorage implements ProjectHistoryStorage {
    map = new Map<string, string>();
    failSet = false;
    async getItem(key: string) {
        return this.map.get(key) ?? null;
    }
    async setItem(key: string, value: string) {
        if (this.failSet) throw new Error("quota exceeded");
        this.map.set(key, value);
    }
    async removeItem(key: string) {
        this.map.delete(key);
    }
}

const project = (id: string, title = id): CanvasProject => ({
    id,
    title,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    nodes: [],
    connections: [],
    chatSessions: [],
    activeChatId: null,
    backgroundMode: "lines",
    showImageInfo: false,
    viewport: { x: 0, y: 0, k: 1 },
});

const DAY = 24 * 60 * 60 * 1000;
const keyOf = (projectId: string) => `${PROJECT_SNAPSHOT_KEY_PREFIX}${projectId}`;

describe("project snapshots", () => {
    test("create + list roundtrip, newest first, per-project isolation", async () => {
        const storage = new MemoryStorage();
        const p = project("p1");
        await createProjectSnapshot(p, { now: 1000, label: "第一版" }, storage);
        await createProjectSnapshot({ ...p, title: "改名" }, { now: 2000 }, storage);
        await createProjectSnapshot(project("p2"), { now: 3000 }, storage);
        const list = await listProjectSnapshots("p1", storage);
        expect(list.storageCorrupt).toBe(false);
        expect(list.corruptEntryCount).toBe(0);
        expect(list.entries.map((entry) => entry.createdAt)).toEqual([2000, 1000]);
        expect(list.entries[1].label).toBe("第一版");
        expect(list.entries[0].data.title).toBe("改名");
        expect((await listProjectSnapshots("p2", storage)).entries.length).toBe(1);
    });

    test("identical data to the newest snapshot is not duplicated", async () => {
        const storage = new MemoryStorage();
        const p = project("p1");
        const first = await createProjectSnapshot(p, { now: 1000 }, storage);
        const second = await createProjectSnapshot(p, { now: 2000 }, storage);
        expect(first.created).toBe(true);
        expect(second.created).toBe(false);
        expect(second.entry.id).toBe(first.entry.id);
        expect((await listProjectSnapshots("p1", storage)).entries.length).toBe(1);
    });

    test("auto and manual pools are capped separately and pruned entries are reported", async () => {
        const storage = new MemoryStorage();
        const base = project("p1");
        let prunedTotal = 0;
        for (let i = 0; i < PROJECT_SNAPSHOT_AUTO_MAX_PER_PROJECT + 2; i += 1) {
            const result = await createProjectSnapshot({ ...base, title: `auto-${i}` }, { kind: "auto", now: 1000 + i }, storage);
            prunedTotal += result.pruned.length;
        }
        for (let i = 0; i < PROJECT_SNAPSHOT_MANUAL_MAX_PER_PROJECT + 1; i += 1) {
            const result = await createProjectSnapshot({ ...base, title: `manual-${i}` }, { kind: "manual", now: 5000 + i }, storage);
            prunedTotal += result.pruned.length;
        }
        const list = await listProjectSnapshots("p1", storage);
        expect(list.entries.filter((entry) => entry.kind === "auto").length).toBe(PROJECT_SNAPSHOT_AUTO_MAX_PER_PROJECT);
        expect(list.entries.filter((entry) => entry.kind === "manual").length).toBe(PROJECT_SNAPSHOT_MANUAL_MAX_PER_PROJECT);
        expect(prunedTotal).toBe(3);
        // 手动池没被自动快照挤占，且各自保留的是最新的一批。
        expect(list.entries.find((entry) => entry.kind === "manual")?.data.title).toBe(`manual-${PROJECT_SNAPSHOT_MANUAL_MAX_PER_PROJECT}`);
        expect(list.entries.filter((entry) => entry.kind === "auto")[0].data.title).toBe(`auto-${PROJECT_SNAPSHOT_AUTO_MAX_PER_PROJECT + 1}`);
    });

    test("get + delete snapshot", async () => {
        const storage = new MemoryStorage();
        const { entry } = await createProjectSnapshot(project("p1"), { now: 1000 }, storage);
        expect((await getProjectSnapshot("p1", entry.id, storage))?.id).toBe(entry.id);
        expect(await getProjectSnapshot("p1", "missing", storage)).toBeNull();
        expect(await deleteProjectSnapshot("p1", entry.id, storage)).toBe(true);
        expect(await deleteProjectSnapshot("p1", entry.id, storage)).toBe(false);
        expect((await listProjectSnapshots("p1", storage)).entries.length).toBe(0);
    });

    test("corrupt entries are skipped and counted, the rest survive", async () => {
        const storage = new MemoryStorage();
        const { entry } = await createProjectSnapshot(project("p1"), { now: 1000 }, storage);
        const raw = JSON.parse(storage.map.get(keyOf("p1"))!) as { entries: unknown[] };
        raw.entries.push({ id: "broken" }, null, { ...entry, id: "bad-kind", kind: "weird" });
        storage.map.set(keyOf("p1"), JSON.stringify(raw));
        const list = await listProjectSnapshots("p1", storage);
        expect(list.entries.map((item) => item.id)).toEqual([entry.id]);
        expect(list.corruptEntryCount).toBe(3);
        expect(list.storageCorrupt).toBe(false);
    });

    test("corrupt envelope: reads flag it, writes refuse to overwrite and keep the raw bytes", async () => {
        const storage = new MemoryStorage();
        storage.map.set(keyOf("p1"), "{not json");
        const list = await listProjectSnapshots("p1", storage);
        expect(list.storageCorrupt).toBe(true);
        expect(list.entries).toEqual([]);
        await expect(createProjectSnapshot(project("p1"), {}, storage)).rejects.toBeInstanceOf(ProjectHistoryStorageCorruptError);
        expect(storage.map.get(keyOf("p1"))).toBe("{not json");
    });

    test("unknown envelope version is treated as corrupt too", async () => {
        const storage = new MemoryStorage();
        storage.map.set(keyOf("p1"), JSON.stringify({ version: 999, entries: [] }));
        expect((await listProjectSnapshots("p1", storage)).storageCorrupt).toBe(true);
        await expect(createProjectSnapshot(project("p1"), {}, storage)).rejects.toBeInstanceOf(ProjectHistoryStorageCorruptError);
    });

    test("overwrite keeps a .bak backup of the previous envelope", async () => {
        const storage = new MemoryStorage();
        await createProjectSnapshot(project("p1"), { now: 1000 }, storage);
        const firstRaw = storage.map.get(keyOf("p1"));
        await createProjectSnapshot({ ...project("p1"), title: "第二版" }, { now: 2000 }, storage);
        expect(storage.map.get(`${keyOf("p1")}.bak`)).toBe(firstRaw);
    });

    test("storage write failures propagate to the caller", async () => {
        const storage = new MemoryStorage();
        storage.failSet = true;
        await expect(createProjectSnapshot(project("p1"), {}, storage)).rejects.toThrow("quota exceeded");
    });
});

describe("project trash", () => {
    test("add + list + restore roundtrip; restore removes the entry", async () => {
        const storage = new MemoryStorage();
        const { entry } = await addProjectToTrash(project("p1", "项目一"), { now: 1000 }, storage);
        await addProjectToTrash(project("p2", "项目二"), { now: 2000 }, storage);
        const list = await listProjectTrash(storage);
        expect(list.entries.map((item) => item.projectId)).toEqual(["p2", "p1"]);
        expect(list.entries[1].title).toBe("项目一");
        const restored = await restoreProjectFromTrash(entry.id, storage);
        expect(restored?.projectId).toBe("p1");
        expect(restored?.data.title).toBe("项目一");
        expect((await listProjectTrash(storage)).entries.map((item) => item.projectId)).toEqual(["p2"]);
        expect(await restoreProjectFromTrash(entry.id, storage)).toBeNull();
    });

    test("delete forever removes only the target entry", async () => {
        const storage = new MemoryStorage();
        const a = await addProjectToTrash(project("p1"), { now: 1000 }, storage);
        await addProjectToTrash(project("p2"), { now: 2000 }, storage);
        expect(await deleteProjectFromTrash(a.entry.id, storage)).toBe(true);
        expect(await deleteProjectFromTrash(a.entry.id, storage)).toBe(false);
        expect((await listProjectTrash(storage)).entries.map((item) => item.projectId)).toEqual(["p2"]);
    });

    test("expiry helpers and purge: entries older than the retention window are removed and reported", async () => {
        const storage = new MemoryStorage();
        const t0 = 100 * DAY;
        const old = await addProjectToTrash(project("old"), { now: t0 }, storage);
        // 20 天后再加一条：此时 old 未满保留期，不会被 add 顺带清掉；fresh 的保留期从它自己的 deletedAt 算。
        await addProjectToTrash(project("fresh"), { now: t0 + 20 * DAY }, storage);
        const now = t0 + (PROJECT_TRASH_RETENTION_DAYS + 1) * DAY;
        expect(isTrashEntryExpired(old.entry, now)).toBe(true);
        expect(trashEntryExpiresAt(old.entry)).toBe(old.entry.deletedAt + PROJECT_TRASH_RETENTION_DAYS * DAY);
        const purged = await purgeExpiredProjectTrash({ now }, storage);
        expect(purged.map((item) => item.projectId)).toEqual(["old"]);
        expect((await listProjectTrash(storage)).entries.map((item) => item.projectId)).toEqual(["fresh"]);
        expect(await purgeExpiredProjectTrash({ now }, storage)).toEqual([]);
    });

    test("adding to a full trash evicts the oldest and reports it", async () => {
        const storage = new MemoryStorage();
        const now = 100 * DAY;
        for (let i = 0; i < PROJECT_TRASH_MAX_ENTRIES; i += 1) {
            await addProjectToTrash(project(`p${i}`), { now: now - 1000 + i }, storage);
        }
        const result = await addProjectToTrash(project("overflow"), { now }, storage);
        expect(result.expired).toEqual([]);
        expect(result.evicted.map((item) => item.projectId)).toEqual(["p0"]);
        const list = await listProjectTrash(storage);
        expect(list.entries.length).toBe(PROJECT_TRASH_MAX_ENTRIES);
        expect(list.entries[0].projectId).toBe("overflow");
        expect(storage.map.has(PROJECT_TRASH_STORAGE_KEY)).toBe(true);
    });

    test("adding a new entry also drops already-expired entries and reports them", async () => {
        const storage = new MemoryStorage();
        const now = 100 * DAY;
        await addProjectToTrash(project("stale"), { now: now - (PROJECT_TRASH_RETENTION_DAYS + 5) * DAY }, storage);
        const result = await addProjectToTrash(project("fresh"), { now }, storage);
        expect(result.expired.map((item) => item.projectId)).toEqual(["stale"]);
        expect((await listProjectTrash(storage)).entries.map((item) => item.projectId)).toEqual(["fresh"]);
    });

    test("corrupt trash envelope: writes refuse to overwrite", async () => {
        const storage = new MemoryStorage();
        storage.map.set(PROJECT_TRASH_STORAGE_KEY, "][");
        expect((await listProjectTrash(storage)).storageCorrupt).toBe(true);
        await expect(addProjectToTrash(project("p1"), {}, storage)).rejects.toBeInstanceOf(ProjectHistoryStorageCorruptError);
        expect(storage.map.get(PROJECT_TRASH_STORAGE_KEY)).toBe("][");
    });
});
