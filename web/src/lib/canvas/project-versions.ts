import localforage from "localforage";
import { nanoid } from "nanoid";

// 复用 localforage-storage 的全局配置（数据库名/表名），保证与主存档同库不同键。
import "@/lib/localforage-storage";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";

/**
 * 项目版本历史 + 回收站（G1）：给整库单键持久化补上版本快照与误删恢复。
 * 本层只负责快照/回收站条目的纯逻辑与存储适配，不直接写画布 store——
 * 恢复语义是「取出数据交给调用方应用」，删除流程/保存流程的接线在集成层。
 *
 * 存储纪律（对齐 AGENTS.md 与主存档口径）：
 * - 每个键存一个带 version 的 JSON 信封 { version, entries }，版本不符视为损坏。
 * - 覆盖前先把旧值备份到 `<key>.bak`；旧值损坏/版本未知时拒绝覆盖并抛错，保住原始数据。
 * - 条目级损坏只跳过该条并计数，不整表丢弃；存储读写失败一律抛给调用方，不静默吞。
 */

/** 信封格式版本；与画布主存档、Agent 协议版本相互独立。 */
export const PROJECT_HISTORY_FORMAT_VERSION = 1;
/** 快照键前缀：每项目一键 `xhcy-canvas:project_versions:<projectId>`，单项目损坏不牵连其他项目。 */
export const PROJECT_SNAPSHOT_KEY_PREFIX = "xhcy-canvas:project_versions:";
/** 回收站键：全局一键，跨项目统一列表。 */
export const PROJECT_TRASH_STORAGE_KEY = "xhcy-canvas:project_trash";
/** 覆盖前备份键后缀（单份滚动备份）。 */
export const PROJECT_HISTORY_BACKUP_SUFFIX = ".bak";

/** 每项目自动快照上限：自动快照频率高（建议挂在打开/恢复等节点），15 个足够回溯近期状态。 */
export const PROJECT_SNAPSHOT_AUTO_MAX_PER_PROJECT = 15;
/** 每项目手动快照上限：与自动快照分池，手动快照不被自动快照挤掉；10 个足够钉住关键里程碑。 */
export const PROJECT_SNAPSHOT_MANUAL_MAX_PER_PROJECT = 10;
/** 回收站条数上限：超限删最旧并在返回值里计数上报，不静默丢弃。 */
export const PROJECT_TRASH_MAX_ENTRIES = 50;
/** 回收站保留天数：删除满 30 天自动清理（面板打开时触发 purge）。 */
export const PROJECT_TRASH_RETENTION_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export type ProjectSnapshotKind = "auto" | "manual";

export type ProjectSnapshotEntry = {
    id: string;
    projectId: string;
    /** epoch 毫秒。 */
    createdAt: number;
    label: string;
    kind: ProjectSnapshotKind;
    data: CanvasProject;
};

export type ProjectTrashEntry = {
    id: string;
    /** 原项目 id，恢复时据此还原身份。 */
    projectId: string;
    title: string;
    /** epoch 毫秒。 */
    deletedAt: number;
    data: CanvasProject;
};

export type ProjectSnapshotListResult = {
    entries: ProjectSnapshotEntry[];
    /** 条目级损坏被跳过的数量。 */
    corruptEntryCount: number;
    /** 信封级损坏（不可解析/版本未知）：entries 为空，写入会被拒绝。 */
    storageCorrupt: boolean;
};

export type ProjectTrashListResult = {
    entries: ProjectTrashEntry[];
    corruptEntryCount: number;
    storageCorrupt: boolean;
};

/** 存储适配接口：默认实现走 localforage；测试可注入内存实现。 */
export interface ProjectHistoryStorage {
    getItem: (key: string) => Promise<string | null>;
    setItem: (key: string, value: string) => Promise<void>;
    removeItem: (key: string) => Promise<void>;
}

/** 默认存储：直连 localforage，失败直接抛给调用方（不走主存档的回退+通知通道，本层语义是显式报错）。 */
export const localForageProjectHistoryStorage: ProjectHistoryStorage = {
    getItem: async (key) => (await localforage.getItem<string>(key)) || null,
    setItem: async (key, value) => {
        await localforage.setItem(key, value);
    },
    removeItem: async (key) => {
        await localforage.removeItem(key);
    },
};

/** 信封损坏/版本未知时拒绝覆盖原始数据。 */
export class ProjectHistoryStorageCorruptError extends Error {
    readonly key: string;
    constructor(key: string) {
        super(`项目历史存储已损坏或版本未知，拒绝覆盖：${key}`);
        this.name = "ProjectHistoryStorageCorruptError";
        this.key = key;
    }
}

export function projectSnapshotStorageKey(projectId: string) {
    return `${PROJECT_SNAPSHOT_KEY_PREFIX}${projectId}`;
}

type Envelope<T> = { version: number; entries: T[] };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidSnapshotEntry(value: unknown): value is ProjectSnapshotEntry {
    if (!isRecord(value)) return false;
    return (
        typeof value.id === "string" &&
        value.id !== "" &&
        typeof value.projectId === "string" &&
        value.projectId !== "" &&
        typeof value.createdAt === "number" &&
        Number.isFinite(value.createdAt) &&
        typeof value.label === "string" &&
        (value.kind === "auto" || value.kind === "manual") &&
        isRecord(value.data) &&
        typeof value.data.id === "string"
    );
}

function isValidTrashEntry(value: unknown): value is ProjectTrashEntry {
    if (!isRecord(value)) return false;
    return (
        typeof value.id === "string" &&
        value.id !== "" &&
        typeof value.projectId === "string" &&
        value.projectId !== "" &&
        typeof value.title === "string" &&
        typeof value.deletedAt === "number" &&
        Number.isFinite(value.deletedAt) &&
        isRecord(value.data) &&
        typeof value.data.id === "string"
    );
}

async function readEnvelope<T>(storage: ProjectHistoryStorage, key: string, isValidEntry: (value: unknown) => value is T): Promise<{ entries: T[]; corruptEntryCount: number; storageCorrupt: boolean }> {
    const raw = await storage.getItem(key);
    if (raw === null) return { entries: [], corruptEntryCount: 0, storageCorrupt: false };
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return { entries: [], corruptEntryCount: 0, storageCorrupt: true };
    }
    if (!isRecord(parsed) || parsed.version !== PROJECT_HISTORY_FORMAT_VERSION || !Array.isArray(parsed.entries)) {
        return { entries: [], corruptEntryCount: 0, storageCorrupt: true };
    }
    const entries: T[] = [];
    let corruptEntryCount = 0;
    for (const item of parsed.entries) {
        if (isValidEntry(item)) entries.push(item);
        else corruptEntryCount += 1;
    }
    return { entries, corruptEntryCount, storageCorrupt: false };
}

function isWritableRaw(raw: string): boolean {
    try {
        const parsed: unknown = JSON.parse(raw);
        return isRecord(parsed) && parsed.version === PROJECT_HISTORY_FORMAT_VERSION && Array.isArray(parsed.entries);
    } catch {
        return false;
    }
}

/** 覆盖前备份：旧值有效才先落 .bak 再写新值；旧值损坏/版本未知直接拒绝覆盖。备份写失败则整次写入中止。 */
async function writeEnvelope<T>(storage: ProjectHistoryStorage, key: string, entries: T[]) {
    const raw = await storage.getItem(key);
    if (raw !== null) {
        if (!isWritableRaw(raw)) throw new ProjectHistoryStorageCorruptError(key);
        await storage.setItem(`${key}${PROJECT_HISTORY_BACKUP_SUFFIX}`, raw);
    }
    const envelope: Envelope<T> = { version: PROJECT_HISTORY_FORMAT_VERSION, entries };
    await storage.setItem(key, JSON.stringify(envelope));
}

/** 同池内按 createdAt 倒序保留前 max 个，返回被裁掉的条目（调用方据此上报，不静默）。 */
function prunePool(entries: ProjectSnapshotEntry[], kind: ProjectSnapshotKind, max: number): ProjectSnapshotEntry[] {
    const pool = entries.filter((entry) => entry.kind === kind).sort((a, b) => b.createdAt - a.createdAt);
    return pool.slice(max);
}

export async function listProjectSnapshots(projectId: string, storage: ProjectHistoryStorage = localForageProjectHistoryStorage): Promise<ProjectSnapshotListResult> {
    const result = await readEnvelope(storage, projectSnapshotStorageKey(projectId), isValidSnapshotEntry);
    return { ...result, entries: [...result.entries].sort((a, b) => b.createdAt - a.createdAt) };
}

export async function createProjectSnapshot(
    project: CanvasProject,
    options: { label?: string; kind?: ProjectSnapshotKind; now?: number } = {},
    storage: ProjectHistoryStorage = localForageProjectHistoryStorage,
): Promise<{ entry: ProjectSnapshotEntry; created: boolean; pruned: ProjectSnapshotEntry[] }> {
    const kind = options.kind ?? "manual";
    const key = projectSnapshotStorageKey(project.id);
    const { entries, storageCorrupt } = await readEnvelope(storage, key, isValidSnapshotEntry);
    if (storageCorrupt) throw new ProjectHistoryStorageCorruptError(key);
    const sorted = [...entries].sort((a, b) => b.createdAt - a.createdAt);
    // 与最新快照数据逐字一致时不重复建档（自动快照挂在高频节点时避免空转占额）。
    const serialized = JSON.stringify(project);
    if (sorted[0] && JSON.stringify(sorted[0].data) === serialized) {
        return { entry: sorted[0], created: false, pruned: [] };
    }
    const entry: ProjectSnapshotEntry = {
        id: nanoid(),
        projectId: project.id,
        createdAt: options.now ?? Date.now(),
        label: options.label ?? "",
        kind,
        data: project,
    };
    const next = [entry, ...sorted];
    const pruned = [...prunePool(next, "auto", PROJECT_SNAPSHOT_AUTO_MAX_PER_PROJECT), ...prunePool(next, "manual", PROJECT_SNAPSHOT_MANUAL_MAX_PER_PROJECT)];
    const prunedIds = new Set(pruned.map((item) => item.id));
    await writeEnvelope(storage, key, next.filter((item) => !prunedIds.has(item.id)));
    return { entry, created: true, pruned };
}

export async function getProjectSnapshot(projectId: string, snapshotId: string, storage: ProjectHistoryStorage = localForageProjectHistoryStorage): Promise<ProjectSnapshotEntry | null> {
    const { entries } = await listProjectSnapshots(projectId, storage);
    return entries.find((entry) => entry.id === snapshotId) ?? null;
}

export async function deleteProjectSnapshot(projectId: string, snapshotId: string, storage: ProjectHistoryStorage = localForageProjectHistoryStorage): Promise<boolean> {
    const key = projectSnapshotStorageKey(projectId);
    const { entries, storageCorrupt } = await readEnvelope(storage, key, isValidSnapshotEntry);
    if (storageCorrupt) throw new ProjectHistoryStorageCorruptError(key);
    if (!entries.some((entry) => entry.id === snapshotId)) return false;
    await writeEnvelope(storage, key, entries.filter((entry) => entry.id !== snapshotId));
    return true;
}

export function trashEntryExpiresAt(entry: Pick<ProjectTrashEntry, "deletedAt">): number {
    return entry.deletedAt + PROJECT_TRASH_RETENTION_DAYS * DAY_MS;
}

export function isTrashEntryExpired(entry: Pick<ProjectTrashEntry, "deletedAt">, now: number): boolean {
    return now >= trashEntryExpiresAt(entry);
}

export async function listProjectTrash(storage: ProjectHistoryStorage = localForageProjectHistoryStorage): Promise<ProjectTrashListResult> {
    const result = await readEnvelope(storage, PROJECT_TRASH_STORAGE_KEY, isValidTrashEntry);
    return { ...result, entries: [...result.entries].sort((a, b) => b.deletedAt - a.deletedAt) };
}

export async function addProjectToTrash(
    project: CanvasProject,
    options: { now?: number } = {},
    storage: ProjectHistoryStorage = localForageProjectHistoryStorage,
): Promise<{ entry: ProjectTrashEntry; expired: ProjectTrashEntry[]; evicted: ProjectTrashEntry[] }> {
    const now = options.now ?? Date.now();
    const { entries, storageCorrupt } = await readEnvelope(storage, PROJECT_TRASH_STORAGE_KEY, isValidTrashEntry);
    if (storageCorrupt) throw new ProjectHistoryStorageCorruptError(PROJECT_TRASH_STORAGE_KEY);
    const entry: ProjectTrashEntry = { id: nanoid(), projectId: project.id, title: project.title, deletedAt: now, data: project };
    const sorted = [entry, ...entries].sort((a, b) => b.deletedAt - a.deletedAt);
    const expired = sorted.filter((item) => item.id !== entry.id && isTrashEntryExpired(item, now));
    const expiredIds = new Set(expired.map((item) => item.id));
    const kept = sorted.filter((item) => !expiredIds.has(item.id));
    const evicted = kept.slice(PROJECT_TRASH_MAX_ENTRIES);
    await writeEnvelope(storage, PROJECT_TRASH_STORAGE_KEY, kept.slice(0, PROJECT_TRASH_MAX_ENTRIES));
    return { entry, expired, evicted };
}

/** 恢复：取出条目并从回收站移除，数据交调用方写回项目列表；不存在返回 null。 */
export async function restoreProjectFromTrash(trashId: string, storage: ProjectHistoryStorage = localForageProjectHistoryStorage): Promise<ProjectTrashEntry | null> {
    const { entries, storageCorrupt } = await readEnvelope(storage, PROJECT_TRASH_STORAGE_KEY, isValidTrashEntry);
    if (storageCorrupt) throw new ProjectHistoryStorageCorruptError(PROJECT_TRASH_STORAGE_KEY);
    const target = entries.find((entry) => entry.id === trashId);
    if (!target) return null;
    await writeEnvelope(storage, PROJECT_TRASH_STORAGE_KEY, entries.filter((entry) => entry.id !== trashId));
    return target;
}

export async function deleteProjectFromTrash(trashId: string, storage: ProjectHistoryStorage = localForageProjectHistoryStorage): Promise<boolean> {
    const { entries, storageCorrupt } = await readEnvelope(storage, PROJECT_TRASH_STORAGE_KEY, isValidTrashEntry);
    if (storageCorrupt) throw new ProjectHistoryStorageCorruptError(PROJECT_TRASH_STORAGE_KEY);
    if (!entries.some((entry) => entry.id === trashId)) return false;
    await writeEnvelope(storage, PROJECT_TRASH_STORAGE_KEY, entries.filter((entry) => entry.id !== trashId));
    return true;
}

/** 到期自动清理：返回被清掉的条目（调用方据此提示，不静默）。 */
export async function purgeExpiredProjectTrash(options: { now?: number } = {}, storage: ProjectHistoryStorage = localForageProjectHistoryStorage): Promise<ProjectTrashEntry[]> {
    const now = options.now ?? Date.now();
    const { entries, storageCorrupt } = await readEnvelope(storage, PROJECT_TRASH_STORAGE_KEY, isValidTrashEntry);
    if (storageCorrupt) throw new ProjectHistoryStorageCorruptError(PROJECT_TRASH_STORAGE_KEY);
    const expired = entries.filter((entry) => isTrashEntryExpired(entry, now));
    if (!expired.length) return [];
    const expiredIds = new Set(expired.map((entry) => entry.id));
    await writeEnvelope(storage, PROJECT_TRASH_STORAGE_KEY, entries.filter((entry) => !expiredIds.has(entry.id)));
    return expired;
}
