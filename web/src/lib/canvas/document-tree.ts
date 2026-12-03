/**
 * 逻辑文档树（M4）：每个画布项目一棵文档树（剧本 / 大纲 / 设定 / 笔记），是长文本资产的
 * 正式住所，不再全塞画布文本节点。文档做编辑面；分镜的结构化事实源仍是分镜镜像，两者不互写。
 *
 * 存储选择：独立存储键 `xhcy-canvas:documents:<projectId>`，不进 CanvasProject——
 * 画布主存储（xhcy-canvas:canvas_store）是全项目单 payload 持久化，文档正文又大，
 * 塞进项目数据会让每次文档编辑重写整份主存储，还会混进给 Agent 的画布快照。
 * 独立键沿用主体库/音色库同一套落盘纪律：localForage + version 信封 + 损坏保护。
 *
 * 损坏口径分两层：信封层损坏（不是对象、版本不对、documents 不是数组）→ 整份 corrupt，
 * 调用方只读、绝不覆盖原文；节点层逐个消毒（非法节点连同子树丢弃、字段缺省补默认、
 * 重复 id 只留第一棵），与 reference-roles / sequence-edits 的字段级消毒同口径——
 * 文档是用户手写资产，一棵坏节点不该锁死整棵树。
 *
 * 并发口径：每篇文档带 revision（从 1 起，每次内容/标题/类型变更 +1），
 * 写入可带 baseRevision 做乐观并发校验，对不上明确报冲突，不静默覆盖（计划定的 revision 口径）。
 */

import { nanoid } from "nanoid";

import { localForageStorage } from "@/lib/localforage-storage";

export const DOCUMENTS_STORAGE_KEY_PREFIX = "xhcy-canvas:documents:";
export const DOCUMENT_STORE_VERSION = 1;

/**
 * Agent 单次写入的正文字符上限：与 canvas-agent 读节点的单字段口径 CANVAS_NODE_FIELD_MAX_CHARS（32,000）对齐——
 * 超过这个长度的长文本在仓里的一贯处理就是分段/截断，文档写入不另立更大的数。
 * 只约束 Agent 工具写入；用户在工作区里手写不受此限（读给 Agent 时按同阈值截断并注明原长）。
 */
export const DOC_CONTENT_MAX_CHARS = 32_000;
/** 文档标题字符上限（Agent 写入与工作区共用）。 */
export const DOC_TITLE_MAX_CHARS = 200;

export const DOCUMENT_KINDS = ["script", "outline", "setting", "note"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export type ProjectDocument = {
    id: string;
    title: string;
    kind: DocumentKind;
    content: string;
    /** 乐观并发版本：从 1 起，每次标题/类型/正文变更 +1（移动父级不涨）。 */
    revision: number;
    createdAt: string;
    updatedAt: string;
    children: ProjectDocument[];
};

export type DocumentStoreFile = {
    version: number;
    /** Agent 文档工具只读开关：打开时 Agent 的写/删工具一律被拒，用户在工作区里照常编辑。 */
    agentReadOnly: boolean;
    documents: ProjectDocument[];
};

export const emptyDocumentStore = (): DocumentStoreFile => ({ version: DOCUMENT_STORE_VERSION, agentReadOnly: false, documents: [] });

export const documentsStorageKey = (projectId: string) => `${DOCUMENTS_STORAGE_KEY_PREFIX}${projectId}`;

export function createDocument(
    input: { title: string; kind?: DocumentKind; content?: string },
    options?: { id?: string; now?: string },
): ProjectDocument {
    const now = options?.now ?? new Date().toISOString();
    return {
        id: options?.id ?? nanoid(),
        title: input.title,
        kind: input.kind && DOCUMENT_KINDS.includes(input.kind) ? input.kind : "note",
        content: typeof input.content === "string" ? input.content : "",
        revision: 1,
        createdAt: now,
        updatedAt: now,
        children: [],
    };
}

export type DocumentLocation = { doc: ProjectDocument; parentId: string | null; index: number };

/** 按 id 定位文档（深度优先），返回它与所在兄弟数组的位置；找不到返回 null。 */
export function findDocument(documents: ProjectDocument[], id: string): DocumentLocation | null {
    const walk = (list: ProjectDocument[], parentId: string | null): DocumentLocation | null => {
        for (let index = 0; index < list.length; index++) {
            const doc = list[index];
            if (doc.id === id) return { doc, parentId, index };
            const found = walk(doc.children, doc.id);
            if (found) return found;
        }
        return null;
    };
    return walk(documents, null);
}

/** 扁平展开（深度优先，带深度与父 id），树形列表渲染与 Agent 树摘要共用。 */
export function flattenDocuments(documents: ProjectDocument[]): Array<{ doc: ProjectDocument; depth: number; parentId: string | null }> {
    const rows: Array<{ doc: ProjectDocument; depth: number; parentId: string | null }> = [];
    const walk = (list: ProjectDocument[], depth: number, parentId: string | null) => {
        for (const doc of list) {
            rows.push({ doc, depth, parentId });
            walk(doc.children, depth + 1, doc.id);
        }
    };
    walk(documents, 0, null);
    return rows;
}

/** 统计一棵子树（含自身）的文档数，删除回执与界面计数用。 */
export function countDocuments(doc: ProjectDocument): number {
    return 1 + doc.children.reduce((sum, child) => sum + countDocuments(child), 0);
}

const isDescendantOf = (root: ProjectDocument, id: string): boolean => root.children.some((child) => child.id === id || isDescendantOf(child, id));

/**
 * 不可变更新一篇文档：patch 可含 title / kind / content / parentId（移动到新父级，null = 顶层）。
 * baseRevision 给定时与当前 revision 不符 → 抛冲突错误（消息带当前 revision，调用方原样回执）。
 * 移动进自己或自己的子树 → 抛错。未命中 id → 抛错。
 */
export function updateDocument(
    documents: ProjectDocument[],
    id: string,
    patch: { title?: string; kind?: DocumentKind; content?: string; parentId?: string | null },
    options?: { baseRevision?: number; now?: string },
): { documents: ProjectDocument[]; doc: ProjectDocument } {
    const location = findDocument(documents, id);
    if (!location) throw new Error(`文档不存在：${id}`);
    const current = location.doc;
    if (options?.baseRevision !== undefined && options.baseRevision !== current.revision) {
        throw new Error(`文档「${current.title}」已被更新（当前 revision ${current.revision}，本次基于 ${options.baseRevision}），请先用 canvas_docs_read 读回最新内容再改`);
    }
    const contentChanged =
        (patch.title !== undefined && patch.title !== current.title) ||
        (patch.kind !== undefined && patch.kind !== current.kind) ||
        (patch.content !== undefined && patch.content !== current.content);
    const now = options?.now ?? new Date().toISOString();
    const updated: ProjectDocument = {
        ...current,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        revision: contentChanged ? current.revision + 1 : current.revision,
        updatedAt: contentChanged ? now : current.updatedAt,
        children: current.children,
    };
    const moving = patch.parentId !== undefined && patch.parentId !== location.parentId;
    if (!moving) {
        const replaceIn = (list: ProjectDocument[]): ProjectDocument[] => list.map((doc) => (doc.id === id ? updated : { ...doc, children: replaceIn(doc.children) }));
        const next = replaceIn(documents);
        return { documents: next, doc: updated };
    }
    if (patch.parentId === id || (patch.parentId !== null && patch.parentId !== undefined && isDescendantOf(current, patch.parentId))) {
        throw new Error(`不能把文档「${current.title}」移动到它自己或它的子文档下面`);
    }
    if (patch.parentId && !findDocument(documents, patch.parentId)) throw new Error(`目标父文档不存在：${patch.parentId}`);
    const detached = removeFromTree(documents, id);
    const insertInto = (list: ProjectDocument[], parentId: string | null): ProjectDocument[] => {
        if (parentId === null) return [...list, updated];
        return list.map((doc) => (doc.id === parentId ? { ...doc, children: [...doc.children, updated] } : { ...doc, children: insertInto(doc.children, parentId) }));
    };
    return { documents: insertInto(detached, patch.parentId ?? null), doc: updated };
}

function removeFromTree(documents: ProjectDocument[], id: string): ProjectDocument[] {
    return documents.filter((doc) => doc.id !== id).map((doc) => ({ ...doc, children: removeFromTree(doc.children, id) }));
}

/** 不可变删除一篇文档（连同其整棵子树）。未命中原样返回（同引用），调用方据此判断是否落盘。 */
export function removeDocument(documents: ProjectDocument[], id: string): ProjectDocument[] {
    if (!findDocument(documents, id)) return documents;
    return removeFromTree(documents, id);
}

/** 在指定父级下（null = 顶层）末尾插入一篇新文档；父级不存在抛错。 */
export function insertDocument(documents: ProjectDocument[], doc: ProjectDocument, parentId: string | null): ProjectDocument[] {
    if (parentId === null) return [...documents, doc];
    if (!findDocument(documents, parentId)) throw new Error(`目标父文档不存在：${parentId}`);
    const insertInto = (list: ProjectDocument[]): ProjectDocument[] =>
        list.map((item) => (item.id === parentId ? { ...item, children: [...item.children, doc] } : { ...item, children: insertInto(item.children) }));
    return insertInto(documents);
}

function sanitizeDocumentNode(value: unknown, seenIds: Set<string>): ProjectDocument | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    if (typeof raw.id !== "string" || !raw.id || seenIds.has(raw.id)) return null;
    seenIds.add(raw.id);
    const children: ProjectDocument[] = [];
    if (Array.isArray(raw.children)) {
        for (const child of raw.children) {
            const clean = sanitizeDocumentNode(child, seenIds);
            if (clean) children.push(clean);
        }
    }
    return {
        id: raw.id,
        title: typeof raw.title === "string" ? raw.title : "",
        kind: DOCUMENT_KINDS.includes(raw.kind as DocumentKind) ? (raw.kind as DocumentKind) : "note",
        content: typeof raw.content === "string" ? raw.content : "",
        revision: typeof raw.revision === "number" && Number.isFinite(raw.revision) && raw.revision >= 1 ? Math.floor(raw.revision) : 1,
        createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
        updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
        children,
    };
}

/** 解析落盘内容：信封层损坏返回 null（整份拒绝）；节点层逐棵消毒。 */
export function parseDocumentStore(raw: unknown): DocumentStoreFile | null {
    let value: unknown = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const file = value as Record<string, unknown>;
    if (file.version !== DOCUMENT_STORE_VERSION) return null;
    if (!Array.isArray(file.documents)) return null;
    if (file.agentReadOnly !== undefined && typeof file.agentReadOnly !== "boolean") return null;
    const seenIds = new Set<string>();
    const documents: ProjectDocument[] = [];
    for (const item of file.documents) {
        const clean = sanitizeDocumentNode(item, seenIds);
        if (clean) documents.push(clean);
    }
    return { version: DOCUMENT_STORE_VERSION, agentReadOnly: file.agentReadOnly === true, documents };
}

export function serializeDocumentStore(file: DocumentStoreFile): string {
    return JSON.stringify({ version: DOCUMENT_STORE_VERSION, agentReadOnly: file.agentReadOnly, documents: file.documents });
}

export type DocumentStoreLoad = {
    file: DocumentStoreFile;
    /** true = 存储里有内容但信封解析不过（损坏/未知版本）；此时调用方应只读展示、禁止落盘覆盖原文。 */
    corrupt: boolean;
};

export async function loadProjectDocuments(projectId: string): Promise<DocumentStoreLoad> {
    const raw = await localForageStorage.getItem(documentsStorageKey(projectId));
    if (!raw) return { file: emptyDocumentStore(), corrupt: false };
    const file = parseDocumentStore(raw);
    return file ? { file, corrupt: false } : { file: emptyDocumentStore(), corrupt: true };
}

export async function saveProjectDocuments(projectId: string, file: DocumentStoreFile): Promise<void> {
    await localForageStorage.setItem(documentsStorageKey(projectId), serializeDocumentStore(file));
}
