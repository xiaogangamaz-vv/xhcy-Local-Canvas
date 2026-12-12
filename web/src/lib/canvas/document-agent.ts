/**
 * Agent 文档工具的网页侧执行层（M4）：文档树的事实源在网页本地存储（document-tree 的
 * 按项目独立键 + 信封 v1 + 损坏整份拒写），画布节点分发管不到它，所以与 subjects_save
 * 同路：读类工具（canvas_docs_tree / canvas_docs_read）由面板直接读库回答；写类 op
 * （docs_write / docs_delete）由面板在 applyOps 那一层从 ops 里摘出来走这里执行，
 * 结果再按下标并回这批回执。
 *
 * 执行纪律：存储损坏 → 抛错拒写、原文不动；项目开了 Agent 只读开关 → 写/删一律拒绝；
 * 正文超 DOC_CONTENT_MAX_CHARS（与读节点单字段同口径的 32,000）→ 拒绝并说明；
 * 带 baseRevision 的更新与当前 revision 对不上 → 冲突报错，不静默覆盖。
 */

import {
    countDocuments,
    createDocument,
    findDocument,
    flattenDocuments,
    insertDocument,
    loadProjectDocuments,
    mutateProjectDocuments,
    removeDocument,
    updateDocument,
    DOC_CONTENT_MAX_CHARS,
    DOC_TITLE_MAX_CHARS,
    DOCUMENT_KINDS,
    type DocumentKind,
    type DocumentStoreFile,
    type DocumentStoreLoad,
    type ProjectDocument,
} from "./document-tree";

/** 文档树被 Agent 写入后广播的事件名：文档工作区面板监听它重新 load 对齐本地状态。 */
export const DOCS_CHANGED_EVENT = "canvas-documents-changed";

/** docs_write 的入参（与 canvas-agent op / canvas_docs_write 工具同形状）。 */
export type DocsWriteInput = {
    docId?: string;
    parentId?: string | null;
    title?: string;
    kind?: DocumentKind;
    content?: string;
    baseRevision?: number;
};

export type DocsDeleteInput = { docId: string };

export type DocsWriteOutcome = { doc: ProjectDocument; action: "created" | "updated" };
export type DocsDeleteOutcome = { doc: ProjectDocument; removedCount: number };

export type DocsAgentDeps = {
    loadStore?: (projectId: string) => Promise<DocumentStoreLoad>;
    saveStore?: (projectId: string, file: DocumentStoreFile) => Promise<void>;
    /** 测试注入：固定新建文档的 id 与时间戳。 */
    id?: string;
    now?: string;
};

const READ_ONLY_MESSAGE = "本项目的文档树已开启「Agent 只读」，拒绝写入；请让用户在文档工作区里关掉只读开关后再试";

/** 纯校验（docs_write）：合法返回 null，违规返回一句可读原因。 */
export function validateDocsWriteInput(input: unknown): string | null {
    if (!input || typeof input !== "object" || Array.isArray(input)) return "docs_write 参数不是对象";
    const data = input as Record<string, unknown>;
    if (data.docId !== undefined && (typeof data.docId !== "string" || !data.docId)) return "docs_write 的 docId 必须是文档 id 字符串";
    if (data.parentId !== undefined && data.parentId !== null && typeof data.parentId !== "string") return "docs_write 的 parentId 必须是文档 id 或 null（顶层）";
    if (data.title !== undefined) {
        if (typeof data.title !== "string" || !data.title.trim()) return "docs_write 的 title 不能为空";
        if (data.title.length > DOC_TITLE_MAX_CHARS) return `docs_write 的 title 超长：${data.title.length} 字，上限 ${DOC_TITLE_MAX_CHARS} 字`;
    }
    if (data.kind !== undefined && !DOCUMENT_KINDS.includes(data.kind as DocumentKind)) return `docs_write 的 kind 不合法：${String(data.kind)}（仅 script / outline / setting / note）`;
    if (data.content !== undefined) {
        if (typeof data.content !== "string") return "docs_write 的 content 必须是字符串";
        if (data.content.length > DOC_CONTENT_MAX_CHARS) return `docs_write 的 content 超长：${data.content.length} 字，单次上限 ${DOC_CONTENT_MAX_CHARS} 字，请拆成多篇文档或分段写入`;
    }
    if (data.baseRevision !== undefined && (typeof data.baseRevision !== "number" || !Number.isInteger(data.baseRevision) || data.baseRevision < 1)) return "docs_write 的 baseRevision 必须是正整数";
    if (!data.docId) {
        // 新建：标题必填，parentId 给了就必须是字符串（上面已查类型）。
        if (typeof data.title !== "string" || !data.title.trim()) return "docs_write 新建文档需要 title";
    } else if (data.title === undefined && data.kind === undefined && data.content === undefined && data.parentId === undefined) {
        return "docs_write 更新文档时 title / kind / content / parentId 至少要给一项";
    }
    return null;
}

/** 纯校验（docs_delete）。 */
export function validateDocsDeleteInput(input: unknown): string | null {
    if (!input || typeof input !== "object" || Array.isArray(input)) return "docs_delete 参数不是对象";
    const data = input as Record<string, unknown>;
    if (typeof data.docId !== "string" || !data.docId) return "docs_delete 缺少 docId";
    return null;
}

function assertAgentWritable(file: DocumentStoreFile): void {
    if (file.agentReadOnly) throw new Error(READ_ONLY_MESSAGE);
}

/** 执行一次文档写入：无 docId = 在 parentId 下新建；有 docId = 更新（字段缺省保留，parentId 出现即移动）。 */
export async function executeDocsWrite(projectId: string, input: DocsWriteInput, deps: DocsAgentDeps = {}): Promise<DocsWriteOutcome> {
    const invalid = validateDocsWriteInput(input);
    if (invalid) throw new Error(invalid);
    const patch: { title?: string; kind?: DocumentKind; content?: string; parentId?: string | null } = {};
    if (input.title !== undefined) patch.title = input.title.trim();
    if (input.kind !== undefined) patch.kind = input.kind;
    if (input.content !== undefined) patch.content = input.content;
    if (input.parentId !== undefined) patch.parentId = input.parentId;
    // 回读最新存储再校验/写入（与 GUI 保存同一写入口、同一把锁）：只读开关与 baseRevision
    // 都对最新内容判定，Agent 与双标签页 GUI 互不静默覆盖。
    const { result } = await mutateProjectDocuments<DocsWriteOutcome>(
        projectId,
        (file) => {
            assertAgentWritable(file);
            if (!input.docId) {
                const doc = createDocument({ title: input.title!.trim(), kind: input.kind, content: input.content }, { id: deps.id, now: deps.now });
                return { file: { ...file, documents: insertDocument(file.documents, doc, input.parentId ?? null) }, result: { doc, action: "created" as const } };
            }
            const { documents, doc } = updateDocument(file.documents, input.docId, patch, { baseRevision: input.baseRevision, now: deps.now });
            return { file: { ...file, documents }, result: { doc, action: "updated" as const } };
        },
        deps,
    );
    return result;
}

/** 执行一次文档删除：连同整棵子树删除，回执带被删根文档与连带删除数。 */
export async function executeDocsDelete(projectId: string, input: DocsDeleteInput, deps: DocsAgentDeps = {}): Promise<DocsDeleteOutcome> {
    const invalid = validateDocsDeleteInput(input);
    if (invalid) throw new Error(invalid);
    const { result } = await mutateProjectDocuments(
        projectId,
        (file) => {
            assertAgentWritable(file);
            const location = findDocument(file.documents, input.docId);
            if (!location) throw new Error(`文档不存在：${input.docId}`);
            return {
                file: { ...file, documents: removeDocument(file.documents, input.docId) },
                result: { doc: location.doc, removedCount: countDocuments(location.doc) },
            };
        },
        deps,
    );
    return result;
}

/** 批量条目：docs_delete 的入参只有 docId，是 DocsWriteInput 的子集，两种 op 共用一个入参形状。 */
export type DocsOpEntry = { index: number; type: "docs_write" | "docs_delete"; input: DocsWriteInput };

export type DocsOpsOutcome = {
    applied: number;
    failed: Array<{ index: number; type: string; error: string }>;
    docs: Array<{ id: string; title: string; action: "created" | "updated" | "deleted" }>;
};

/** 批量执行文档写/删 op（逐条串行、每条重新 load，批内后一条能看见前一条的结果）。单条失败不拖垮整批，逐条如实记账。 */
export async function executeDocsOps(projectId: string, entries: DocsOpEntry[], deps: DocsAgentDeps = {}): Promise<DocsOpsOutcome> {
    const outcome: DocsOpsOutcome = { applied: 0, failed: [], docs: [] };
    for (const entry of entries) {
        try {
            if (entry.type === "docs_write") {
                const { doc, action } = await executeDocsWrite(projectId, entry.input, deps);
                outcome.applied += 1;
                outcome.docs.push({ id: doc.id, title: doc.title, action });
            } else {
                const { doc } = await executeDocsDelete(projectId, { docId: entry.input.docId ?? "" }, deps);
                outcome.applied += 1;
                outcome.docs.push({ id: doc.id, title: doc.title, action: "deleted" });
            }
        } catch (error) {
            outcome.failed.push({ index: entry.index, type: entry.type, error: error instanceof Error ? error.message : String(error) });
        }
    }
    return outcome;
}

export type DocumentTreeSummaryNode = {
    id: string;
    title: string;
    kind: DocumentKind;
    revision: number;
    charCount: number;
    updatedAt: string;
    children: DocumentTreeSummaryNode[];
};

/** canvas_docs_tree 的回答：只给结构与元信息（标题/类型/revision/字数），不含正文，正文走 canvas_docs_read 逐篇读。 */
export async function getDocumentTreeForAgent(
    projectId: string,
    deps: { loadStore?: (projectId: string) => Promise<DocumentStoreLoad> } = {},
): Promise<{ projectId: string; agentReadOnly: boolean; totalDocuments: number; documents: DocumentTreeSummaryNode[] }> {
    const loaded = await (deps.loadStore ?? loadProjectDocuments)(projectId);
    if (loaded.corrupt) throw new Error("文档存储已损坏或版本不受支持，无法读取，原文未做任何修改");
    const summarize = (doc: ProjectDocument): DocumentTreeSummaryNode => ({
        id: doc.id,
        title: doc.title,
        kind: doc.kind,
        revision: doc.revision,
        charCount: doc.content.length,
        updatedAt: doc.updatedAt,
        children: doc.children.map(summarize),
    });
    return {
        projectId,
        agentReadOnly: loaded.file.agentReadOnly,
        totalDocuments: flattenDocuments(loaded.file.documents).length,
        documents: loaded.file.documents.map(summarize),
    };
}

export type DocumentReadResult = {
    id: string;
    title: string;
    kind: DocumentKind;
    revision: number;
    content: string;
    charCount: number;
    /** 正文超过读取阈值被截断时出现：注明原长，content 只含前 DOC_CONTENT_MAX_CHARS 字。 */
    truncated?: { originalChars: number };
};

/** canvas_docs_read 的回答：单篇全文；超 32,000 字按仓内长文本读口径截断并注明原长（原文在存储里完好）。 */
export async function readDocumentForAgent(
    projectId: string,
    docId: string,
    deps: { loadStore?: (projectId: string) => Promise<DocumentStoreLoad> } = {},
): Promise<DocumentReadResult> {
    const loaded = await (deps.loadStore ?? loadProjectDocuments)(projectId);
    if (loaded.corrupt) throw new Error("文档存储已损坏或版本不受支持，无法读取，原文未做任何修改");
    const location = findDocument(loaded.file.documents, docId);
    if (!location) throw new Error(`文档不存在：${docId}`);
    const doc = location.doc;
    const truncated = doc.content.length > DOC_CONTENT_MAX_CHARS;
    return {
        id: doc.id,
        title: doc.title,
        kind: doc.kind,
        revision: doc.revision,
        content: truncated ? doc.content.slice(0, DOC_CONTENT_MAX_CHARS) : doc.content,
        charCount: doc.content.length,
        ...(truncated ? { truncated: { originalChars: doc.content.length } } : {}),
    };
}

/** 广播文档树已变更（Agent 写入后调用）：文档工作区面板监听后重新 load 对齐。无 window 环境（如测试）返回 false 不报错。 */
export function notifyDocsChanged(target?: { dispatchEvent: (event: Event) => boolean }): boolean {
    const resolved = target ?? (typeof window !== "undefined" ? window : undefined);
    if (!resolved) return false;
    resolved.dispatchEvent(new CustomEvent(DOCS_CHANGED_EVENT));
    return true;
}
