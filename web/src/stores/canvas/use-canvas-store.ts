import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { localForageStorage, onStorageWriteResult } from "@/lib/localforage-storage";
import { detectProjectSaveConflicts, readPersistedRevisions } from "@/lib/canvas/project-save-conflict";
import { sanitizeProjectData } from "@/lib/canvas/canvas-project-sanitize";
import { sanitizeSequenceEdits, type SequenceEdits } from "@/lib/canvas/sequence-model";
import { collectKnownSecrets, sanitizeSecretsInData, scrubErrorText } from "@/lib/secret-scrub";
import { useConfigStore } from "@/stores/use-config-store";
import type { CanvasBackgroundMode } from "@/lib/canvas-theme";
import type { CanvasAssistantSession, CanvasConnection, CanvasNodeData, CanvasNodeMetadata, ViewportTransform } from "@/types/canvas";

export type CanvasProject = {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    /** 节点标题常显开关（N5）：与 showImageInfo 同口径按项目持久化，缺省/旧数据为 false（维持悬停显示）。 */
    showNodeTitles?: boolean;
    /** 成片序列的时间线编辑（B1）：只有顺序/时长覆盖/停用/转场，镜头成员与产物引用不落盘、由 sequence-model 按分镜镜像现算；缺省/旧数据为未编辑。 */
    sequence?: SequenceEdits;
    viewport: ViewportTransform;
};

export type CanvasDeletedProject = {
    id: string;
    deletedAt: string;
};

type CanvasStore = {
    hydrated: boolean;
    /** 最近一次持久化写入失败的原文摘要；下一次写入成功后清除。null 表示保存正常。 */
    saveError: string | null;
    /**
     * 多标签页互覆警告：落盘前检出其他标签页已改动同批项目时置位，写入被拦下（held），
     * 由 resolveSaveConflict 决定覆盖还是放弃本页修改重新加载。null 表示无冲突。
     */
    saveConflict: { projectIds: string[]; titles: string[] } | null;
    resolveSaveConflict: (choice: "overwrite" | "reload") => void;
    projects: CanvasProject[];
    deletedProjects: CanvasDeletedProject[];
    createProject: (title?: string) => string;
    importProject: (project: Partial<CanvasProject>) => string;
    openProject: (id: string) => CanvasProject | null;
    renameProject: (id: string, title: string) => void;
    deleteProjects: (ids: string[]) => void;
    replaceProjects: (projects: CanvasProject[], deletedProjects?: CanvasDeletedProject[]) => void;
    updateProject: (id: string, patch: Partial<Pick<CanvasProject, "nodes" | "connections" | "chatSessions" | "activeChatId" | "backgroundMode" | "showImageInfo" | "showNodeTitles" | "sequence" | "viewport">>) => void;
};

const initialViewport: ViewportTransform = { x: 0, y: 0, k: 1 };
const CANVAS_STORE_KEY = "xhcy-canvas:canvas_store";
/** 保存失败后的节流重试口径：最多重试 1 次，间隔 2000ms；再失败则保留 saveError 等下一次编辑触发写入。 */
const SAVE_RETRY_MAX = 1;
const SAVE_RETRY_DELAY_MS = 2000;
type PersistedCanvasState = Pick<CanvasStore, "projects" | "deletedProjects">;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let queuedPersistState: PersistedCanvasState | null = null;
let lastPersistPayload: string | null = null;
let saveRetryCount = 0;
let saveRetryTimer: ReturnType<typeof setTimeout> | null = null;
/** 多标签页乐观检查的同步基线：projectId -> 本页加载/上次成功落盘时的 updatedAt。 */
let baseProjectRevisions = new Map<string, string>();
/** 检出冲突被拦下的最新 payload；冲突未决期间的新编辑只更新它、不落盘，等用户裁决。 */
let heldConflictPayload: string | null = null;
let flushChain: Promise<void> = Promise.resolve();

/**
 * 节点错误净化（密钥净化层接入点，补接画布面）：节点 metadata.errorDetails 与 images/texts
 * （生成当下的本地 nodes 呈现态由 use-generation-dispatch 在入内存前先 scrub，本层是汇入 store 的第二道）
 * 条目的 errorDetails 会随项目数据落盘，上游错误文本常裹挟回显的请求头/URL，其中的渠道
 * key 必须先脱敏。收口点选在 store 层：画布页的本地 nodes 状态经 updateProject 单点汇入
 * 本 store，生成分发、Agent ops、配音、插件宿主等一切节点改动都先落到该本地状态再汇入；
 * 导入与同步替换走 importProject / replaceProjects，同样在此净化。错误原文显形纪律不变——
 * 显形的是脱敏后的文本，命中时末尾带注记（见 scrubErrorText）。无 errorDetails 的节点
 * 原样返回（不产生新对象），不拖慢无错误节点的常规更新。
 */
export function scrubCanvasNodeErrors(node: CanvasNodeData, secrets: readonly string[]): CanvasNodeData {
    const metadata = node.metadata;
    if (!metadata) return node;
    const hasErrorDetails = Boolean(metadata.errorDetails || metadata.images?.some((image) => image.errorDetails) || metadata.texts?.some((text) => text.errorDetails));
    if (!hasErrorDetails) return node;
    let nextMetadata: CanvasNodeMetadata = { ...metadata };
    if (metadata.errorDetails) nextMetadata.errorDetails = scrubErrorText(metadata.errorDetails, secrets);
    if (metadata.images) nextMetadata.images = metadata.images.map((image) => (image.errorDetails ? { ...image, errorDetails: scrubErrorText(image.errorDetails, secrets) } : image));
    if (metadata.texts) nextMetadata.texts = metadata.texts.map((text) => (text.errorDetails ? { ...text, errorDetails: scrubErrorText(text.errorDetails, secrets) } : text));
    // 结构级兜底：秘密若混在 errorDetails 以外的元数据字符串里（如上游回显的请求头），再过一遍结构净化。
    nextMetadata = sanitizeSecretsInData(nextMetadata, secrets).value;
    return { ...node, metadata: nextMetadata };
}

function scrubProjectNodes(nodes: CanvasNodeData[]): CanvasNodeData[] {
    const secrets = collectKnownSecrets(useConfigStore.getState().config);
    return nodes.map((node) => scrubCanvasNodeErrors(node, secrets));
}

function syncBaseRevisions(projects: { id: string; updatedAt: string }[]) {
    baseProjectRevisions = new Map(projects.map((project) => [project.id, project.updatedAt]));
}

/**
 * 落盘前的多标签页乐观检查：回读存储现状，与本页基线和即将写出的版本三方对账
 * （detectProjectSaveConflicts）。有冲突则拦下写入、置 saveConflict 等用户裁决；
 * 无冲突才真正写出并推进基线。检查与写入串行化，避免两次防抖落盘交错。
 */
function flushCanvasPersist(name: string) {
    flushChain = flushChain
        .then(async () => {
            const payload = lastPersistPayload;
            if (!payload) return;
            if (heldConflictPayload !== null) {
                // 冲突未决：只把 held 更新为最新状态，仍不落盘。
                heldConflictPayload = payload;
                return;
            }
            const outgoing = readPersistedRevisions(payload);
            const stored = readPersistedRevisions(await localForageStorage.getItem(name));
            const conflictIds = detectProjectSaveConflicts({ stored: stored.projects, storedDeletedIds: stored.deletedIds, outgoing: outgoing.projects, base: baseProjectRevisions });
            if (conflictIds.length) {
                heldConflictPayload = payload;
                const titles = conflictIds.map((id) => stored.titles.get(id) || outgoing.titles.get(id) || id.slice(0, 8));
                useCanvasStore.setState({ saveConflict: { projectIds: conflictIds, titles } });
                return;
            }
            syncBaseRevisions(outgoing.projects);
            await localForageStorage.setItem(name, payload);
        })
        .catch(() => undefined);
    return flushChain;
}

const canvasStorage: PersistStorage<CanvasStore> = {
    getItem: async (name) => {
        const value = await localForageStorage.getItem(name);
        if (!value) return null;
        let parsed: StorageValue<CanvasStore>;
        try {
            parsed = JSON.parse(value) as StorageValue<CanvasStore>;
        } catch {
            // 存档整体损坏时拒绝用坏数据启动，避免坏状态被回写覆盖；项目列表按空库打开，原始值仍留在存储里。
            return null;
        }
        const state = parsed.state as PersistedCanvasState | undefined;
        if (state && Array.isArray(state.projects)) {
            // rehydrate 消毒：坏节点/悬空连线在进渲染层之前先修复或丢弃，避免白屏。
            parsed.state = { ...state, projects: state.projects.map((project) => sanitizeProjectData(project).project as CanvasProject) } as StorageValue<CanvasStore>["state"];
            // 本页的多标签页同步基线以加载到的存储版本为准。
            syncBaseRevisions(state.projects);
        }
        queuedPersistState = parsed.state as PersistedCanvasState;
        return parsed;
    },
    setItem: (name, value) => {
        const nextState = value.state as PersistedCanvasState;
        if (queuedPersistState && queuedPersistState.projects === nextState.projects && queuedPersistState.deletedProjects === nextState.deletedProjects) return;
        queuedPersistState = nextState;
        lastPersistPayload = JSON.stringify(value);
        saveRetryCount = 0;
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            saveTimer = null;
            if (lastPersistPayload) void flushCanvasPersist(name);
        }, 400);
    },
    removeItem: (name) => localForageStorage.removeItem(name),
};

// 保存失败显形：写入结果通道报告本 store 的键失败时置位 saveError 并节流重试一次；成功时清除。
onStorageWriteResult((name, error) => {
    if (name !== CANVAS_STORE_KEY) return;
    if (!error) {
        saveRetryCount = 0;
        if (saveRetryTimer) {
            clearTimeout(saveRetryTimer);
            saveRetryTimer = null;
        }
        if (useCanvasStore.getState().saveError) useCanvasStore.setState({ saveError: null });
        return;
    }
    useCanvasStore.setState({ saveError: error.message || String(error) });
    if (saveRetryCount < SAVE_RETRY_MAX && lastPersistPayload && !saveRetryTimer) {
        saveRetryCount += 1;
        const payload = lastPersistPayload;
        saveRetryTimer = setTimeout(() => {
            saveRetryTimer = null;
            void localForageStorage.setItem(CANVAS_STORE_KEY, payload);
        }, SAVE_RETRY_DELAY_MS);
    }
});

export const useCanvasStore = create<CanvasStore>()(
    persist(
        (set, get) => ({
            hydrated: false,
            saveError: null,
            saveConflict: null,
            resolveSaveConflict: (choice) => {
                if (choice === "reload") {
                    window.location.reload();
                    return;
                }
                const payload = heldConflictPayload;
                heldConflictPayload = null;
                set({ saveConflict: null });
                if (payload) {
                    // 用户明确裁决覆盖：直接写出 held 的最新状态并以它推进基线，后续编辑恢复正常落盘。
                    lastPersistPayload = payload;
                    syncBaseRevisions(readPersistedRevisions(payload).projects);
                    void localForageStorage.setItem(CANVAS_STORE_KEY, payload);
                }
            },
            projects: [],
            deletedProjects: [],
            createProject: (title = i18n.t("canvas.project.untitled")) => {
                const now = new Date().toISOString();
                const id = nanoid();
                const project: CanvasProject = {
                    id,
                    title,
                    createdAt: now,
                    updatedAt: now,
                    nodes: [],
                    connections: [],
                    chatSessions: [],
                    activeChatId: null,
                    backgroundMode: "lines",
                    showImageInfo: false,
                    showNodeTitles: false,
                    viewport: initialViewport,
                };
                set((state) => ({ projects: [project, ...state.projects] }));
                return id;
            },
            importProject: (source) => {
                const now = new Date().toISOString();
                const clean = sanitizeProjectData(source).project;
                const project: CanvasProject = {
                    id: nanoid(),
                    title: typeof clean.title === "string" && clean.title ? clean.title : i18n.t("canvas.project.imported"),
                    createdAt: typeof clean.createdAt === "string" && clean.createdAt ? clean.createdAt : now,
                    updatedAt: now,
                    nodes: scrubProjectNodes(clean.nodes || []),
                    connections: clean.connections || [],
                    chatSessions: clean.chatSessions || [],
                    activeChatId: clean.activeChatId || null,
                    backgroundMode: clean.backgroundMode || "lines",
                    showImageInfo: clean.showImageInfo || false,
                    showNodeTitles: clean.showNodeTitles || false,
                    sequence: sanitizeSequenceEdits(clean.sequence),
                    viewport: clean.viewport || initialViewport,
                };
                set((state) => ({ projects: [project, ...state.projects] }));
                return project.id;
            },
            openProject: (id) => {
                return get().projects.find((item) => item.id === id) || null;
            },
            renameProject: (id, title) =>
                set((state) => ({
                    projects: state.projects.map((project) => (project.id === id ? { ...project, title: title.trim() || project.title, updatedAt: new Date().toISOString() } : project)),
                })),
            deleteProjects: (ids) =>
                set((state) => {
                    const now = new Date().toISOString();
                    const removing = new Set(ids);
                    const projects = state.projects.filter((project) => !removing.has(project.id));
                    const deletedProjects = [...state.deletedProjects.filter((item) => !removing.has(item.id)), ...ids.map((id) => ({ id, deletedAt: now }))];
                    return { projects, deletedProjects };
                }),
            replaceProjects: (projects, deletedProjects = []) =>
                set({
                    projects: projects.map((project) => {
                        const clean = sanitizeProjectData(project).project as CanvasProject;
                        return { ...clean, nodes: scrubProjectNodes(clean.nodes || []) };
                    }),
                    deletedProjects,
                }),
            updateProject: (id, patch) =>
                set((state) => {
                    const safePatch = patch.nodes ? { ...patch, nodes: scrubProjectNodes(patch.nodes) } : patch;
                    return {
                        projects: state.projects.map((project) => (project.id === id ? { ...project, ...safePatch, updatedAt: new Date().toISOString() } : project)),
                    };
                }),
        }),
        {
            name: CANVAS_STORE_KEY,
            storage: canvasStorage,
            partialize: (state) =>
                ({
                    projects: state.projects,
                    deletedProjects: state.deletedProjects,
                }) as StorageValue<CanvasStore>["state"],
            onRehydrateStorage: () => () => {
                useCanvasStore.setState({ hydrated: true });
            },
        },
    ),
);
