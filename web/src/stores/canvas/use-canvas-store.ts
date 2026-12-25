import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { localForageStorage, onStorageWriteResult, readCanvasPrimary, writeCanvasPrimary } from "@/lib/localforage-storage";
import { detectProjectSaveConflicts, readPersistedRevisions } from "@/lib/canvas/project-save-conflict";
import { sanitizeProjectData } from "@/lib/canvas/canvas-project-sanitize";
import { sanitizeSequenceEdits, type SequenceEdits } from "@/lib/canvas/sequence-model";
import type { DeliveryManifest } from "@/lib/canvas/delivery-manifest";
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
    /** C3 已确认交接的交付基线（按分镜表 boardNodeId 索引）；生成包不写，只有用户确认已交接才推进，随项目归档/导入。 */
    deliveryBaselines?: Record<string, DeliveryManifest>;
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
    updateProject: (id: string, patch: Partial<Pick<CanvasProject, "nodes" | "connections" | "chatSessions" | "activeChatId" | "backgroundMode" | "showImageInfo" | "showNodeTitles" | "sequence" | "deliveryBaselines" | "viewport">>) => void;
};

const initialViewport: ViewportTransform = { x: 0, y: 0, k: 1 };
const CANVAS_STORE_KEY = "xhcy-canvas:canvas_store";
/** 保存失败后的节流重试口径：最多重试 1 次，间隔 2000ms；再失败则保留 saveError 等下一次编辑触发写入。 */
const SAVE_RETRY_MAX = 1;
const SAVE_RETRY_DELAY_MS = 2000;
type PersistedCanvasState = Pick<CanvasStore, "projects" | "deletedProjects">;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let queuedPersistState: PersistedCanvasState | null = null;
/** 待写状态（引用）：setItem 只存引用、不做序列化，400ms 防抖到期才 JSON.stringify，连续编辑只序列化一次。 */
let pendingPersistValue: StorageValue<CanvasStore> | null = null;
/** 已序列化 payload：最近一次真正序列化出的字符串（落盘/失败重试/冲突 held 的口径），与待写状态分开。 */
let lastPersistPayload: string | null = null;
let saveRetryCount = 0;
let saveRetryTimer: ReturnType<typeof setTimeout> | null = null;
/** 多标签页乐观检查的同步基线：projectId -> 本页加载/上次成功落盘时的 updatedAt。 */
let baseProjectRevisions = new Map<string, string>();
/** 检出冲突被拦下的最新 payload；冲突未决期间的新编辑只更新它、不落盘，等用户裁决。 */
let heldConflictPayload: string | null = null;
let flushChain: Promise<void> = Promise.resolve();
/**
 * 读档阻断（A1）：主库读取异常或存档 JSON 损坏时置位。此时内存里是空/残缺列表，
 * 任何自动回写都会覆盖原键里可能可恢复的数据，故阻断一切落盘（含冲突覆盖），
 * 只保留内存稿供救援导出；用户导出后刷新重试读取。
 */
let persistBlockedReason: string | null = null;
export function canvasPersistBlockedReason(): string | null {
    return persistBlockedReason;
}
/** 测试隔离：清除读档阻断（生产不调用）。 */
export function resetCanvasPersistBlockedForTest() {
    persistBlockedReason = null;
}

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
function flushCanvasPersist(name: string, forceOverwrite = false) {
    flushChain = flushChain.then(async () => {
        // 只在有待写状态时序列化+落盘：无待写（如已落盘后 beforeunload 误触）直接跳过，
        // 绝不把旧 payload 重写一遍覆盖其他标签页的新版本。
        const pending = pendingPersistValue;
        if (!pending) return;
        if (persistBlockedReason) {
            // 读损坏阻断：保留待写与内存稿，显形未保存，绝不回写原键。
            useCanvasStore.setState({ saveError: persistBlockedReason });
            return;
        }
        const payload = JSON.stringify(pending);
        lastPersistPayload = payload;
        if (pendingPersistValue === pending) pendingPersistValue = null;
        if (heldConflictPayload !== null && !forceOverwrite) {
            // 冲突未决：只把 held 更新为最新状态，仍不落盘。
            heldConflictPayload = payload;
            return;
        }
        try {
            const outgoing = readPersistedRevisions(payload);
            if (!forceOverwrite) {
                const stored = readPersistedRevisions(await readCanvasPrimary(name));
                const conflictIds = detectProjectSaveConflicts({ stored: stored.projects, storedDeletedIds: stored.deletedIds, outgoing: outgoing.projects, base: baseProjectRevisions });
                if (conflictIds.length) {
                    heldConflictPayload = payload;
                    const titles = conflictIds.map((id) => stored.titles.get(id) || outgoing.titles.get(id) || id.slice(0, 8));
                    useCanvasStore.setState({ saveConflict: { projectIds: conflictIds, titles } });
                    return;
                }
            }
            // 主库专用写入：失败 reject（A1）。只有写成功才推进版本基线并清错（清错由写入结果通道）。
            await writeCanvasPrimary(name, payload);
            syncBaseRevisions(outgoing.projects);
        } catch (error) {
            // 失败保留最新待写：期间有更新的编辑则以新编辑为准，旧 payload 不回滚覆盖。
            if (!pendingPersistValue) pendingPersistValue = pending;
            useCanvasStore.setState({ saveError: error instanceof Error ? error.message : String(error) });
        }
    });
    return flushChain;
}

const canvasStorage: PersistStorage<CanvasStore> = {
    getItem: async (name) => {
        let value: string | null;
        try {
            value = await readCanvasPrimary(name);
        } catch (error) {
            // 主库读取异常（A1）：不用空列表冒充无项目并阻断回写，原始存档保留待恢复/救援。
            persistBlockedReason = `项目存档读取失败，已停止自动保存以防覆盖原存档（${error instanceof Error ? error.message : String(error)}）。请先导出救援副本，再刷新重试。`;
            queueMicrotask(() => useCanvasStore.setState({ saveError: persistBlockedReason }));
            return null;
        }
        if (!value) return null;
        let parsed: StorageValue<CanvasStore>;
        try {
            parsed = JSON.parse(value) as StorageValue<CanvasStore>;
            const st = parsed.state as PersistedCanvasState | undefined;
            if (!st || !Array.isArray(st.projects)) throw new Error("存档结构缺少 projects 数组");
        } catch (error) {
            // 存档损坏（A1）：禁止空项目列表自动回写原键；原始值保留，内存稿可救援导出。
            persistBlockedReason = `项目存档已损坏，已停止自动保存以防覆盖原存档（${error instanceof Error ? error.message : String(error)}）。请先导出救援副本，再刷新重试。`;
            queueMicrotask(() => useCanvasStore.setState({ saveError: persistBlockedReason }));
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
        // 只存待写引用：序列化推迟到防抖回调，编辑/resize/打字帧不再全量 stringify 全部项目。
        pendingPersistValue = value;
        saveRetryCount = 0;
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            saveTimer = null;
            void flushCanvasPersist(name);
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
    if (saveRetryCount < SAVE_RETRY_MAX && pendingPersistValue && !saveRetryTimer) {
        saveRetryCount += 1;
        saveRetryTimer = setTimeout(() => {
            saveRetryTimer = null;
            // 重试写最新状态而非失败当刻的旧 payload（期间的新编辑可能已落盘，旧 payload 回写会回滚）；
            // 冲突 held 未决时不直写绕过裁决，等用户 resolveSaveConflict。
            if (heldConflictPayload !== null) return;
            // 重试复用串行写与冲突检查（A1）：失败的待写已保留在 pendingPersistValue，
            // 期间编辑为更新版本时写最新稿；绝不把旧 payload 直接写回绕过冲突检查。
            if (pendingPersistValue) void flushCanvasPersist(CANVAS_STORE_KEY);
        }, SAVE_RETRY_DELAY_MS);
    }
});

/**
 * 立即落盘待写状态（取消防抖等待）：页面隐藏/关闭前调用，缩短防抖窗口的丢失面；
 * 无待写状态时为空操作。返回串行 flush 链，测试与调用方可 await 落盘完成。
 */
export function flushPendingCanvasPersist(): Promise<void> {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    return flushCanvasPersist(CANVAS_STORE_KEY);
}

// 防抖窗口内关页面/切后台会丢最后 400ms 编辑：隐藏与卸载前主动 flush（IndexedDB 写入
// 在 beforeunload 不保证完成，visibilitychange hidden 是主要防线，pagehide/beforeunload 兜底）。
if (typeof window !== "undefined") {
    const flushOnHide = () => void flushPendingCanvasPersist();
    window.addEventListener("beforeunload", flushOnHide);
    window.addEventListener("pagehide", flushOnHide);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flushOnHide();
    });
}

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
                // 裁决当刻若还有未到防抖的待写编辑，它比 held 更新：以待写状态为准覆盖，不丢最后 400ms。
                // 走串行 flush 的强制覆盖路径：主库写成功后才推进基线；写失败保留待写并显形（A1）。
                if (!pendingPersistValue && heldConflictPayload) {
                    try {
                        pendingPersistValue = JSON.parse(heldConflictPayload) as StorageValue<CanvasStore>;
                    } catch {
                        pendingPersistValue = null;
                    }
                }
                heldConflictPayload = null;
                set({ saveConflict: null });
                void flushCanvasPersist(CANVAS_STORE_KEY, true);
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
