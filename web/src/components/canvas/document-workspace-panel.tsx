import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronRight, FileText, Lock, LockOpen, Plus, Send, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { DOCS_CHANGED_EVENT } from "@/lib/canvas/document-agent";
import {
    createDocument,
    findDocument,
    flattenDocuments,
    insertDocument,
    loadProjectDocuments,
    removeDocument,
    saveProjectDocuments,
    updateDocument,
    DOCUMENT_KINDS,
    type DocumentKind,
    type DocumentStoreFile,
    type ProjectDocument,
} from "@/lib/canvas/document-tree";
import { useThemeStore } from "@/stores/use-theme-store";

type DocumentWorkspacePanelProps = {
    /** 当前画布项目 id；文档树按项目独立存储，没有项目时面板只显示空态。 */
    projectId: string | null;
    /** 「落成文本节点」：把一篇文档的标题+正文交给挂载方落成画布文本节点（单向，不做双向同步）。缺省不渲染该按钮。 */
    onSendToCanvas?: (doc: { title: string; content: string }) => void;
    /** 可选：覆盖浮层定位（默认右上；同屏与其他面板共存时由挂载方错开）。 */
    style?: CSSProperties;
};

type Draft = { docId: string; baseRevision: number; title: string; kind: DocumentKind; content: string };

const draftOf = (doc: ProjectDocument): Draft => ({ docId: doc.id, baseRevision: doc.revision, title: doc.title, kind: doc.kind, content: doc.content });

/**
 * 文档工作区（M4）：当前项目的逻辑文档树 + 正文编辑。数据走 document-tree 的按项目
 * 独立存储键；存档信封损坏时面板转只读、绝不覆盖原文。Agent 经文档工具写入后会广播
 * 变更事件，面板重新 load 对齐（正在编辑的草稿是独立 state，不被对齐冲掉）。
 */
export function DocumentWorkspacePanel({ projectId, onSendToCanvas, style }: DocumentWorkspacePanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [collapsed, setCollapsed] = useState(false);
    const [file, setFile] = useState<DocumentStoreFile | null>(null);
    const [corrupt, setCorrupt] = useState(false);
    const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
    const [draft, setDraft] = useState<Draft | null>(null);
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [dragId, setDragId] = useState<string | null>(null);
    const [dropTargetId, setDropTargetId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const reload = useMemo(
        () => async () => {
            if (!projectId) {
                setFile(null);
                setCorrupt(false);
                return;
            }
            const loaded = await loadProjectDocuments(projectId);
            setFile(loaded.file);
            setCorrupt(loaded.corrupt);
            // 首次加载默认全展开，用户折叠过的状态在后续对齐时保留。
            setExpandedIds((prev) => (prev.size ? prev : new Set(flattenDocuments(loaded.file.documents).map((row) => row.doc.id))));
        },
        [projectId],
    );

    useEffect(() => {
        setDraft(null);
        setConfirmDeleteId(null);
        setError(null);
        void reload();
    }, [reload]);

    // Agent 写入文档后广播变更：重新 load 对齐本地状态，新文档不用刷新页面就出现。
    useEffect(() => {
        const onDocsChanged = () => void reload();
        window.addEventListener(DOCS_CHANGED_EVENT, onDocsChanged);
        return () => window.removeEventListener(DOCS_CHANGED_EVENT, onDocsChanged);
    }, [reload]);

    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };
    const flatButton = "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10";
    const inputStyle: CSSProperties = { background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text };
    const inputClass = "w-full rounded-md border px-2 py-1 text-xs outline-none";

    const mutate = (next: DocumentStoreFile) => {
        if (!projectId || corrupt) return;
        setFile(next);
        void saveProjectDocuments(projectId, next);
    };

    const documents = file?.documents ?? [];
    const totalCount = useMemo(() => flattenDocuments(documents).length, [documents]);
    const visibleRows = useMemo(() => {
        const rows: Array<{ doc: ProjectDocument; depth: number }> = [];
        const walk = (list: ProjectDocument[], depth: number) => {
            for (const doc of list) {
                rows.push({ doc, depth });
                if (expandedIds.has(doc.id)) walk(doc.children, depth + 1);
            }
        };
        walk(documents, 0);
        return rows;
    }, [documents, expandedIds]);

    const openDoc = (doc: ProjectDocument) => {
        setDraft(draftOf(doc));
        setConfirmDeleteId(null);
        setError(null);
    };

    const createDoc = () => {
        if (!file) return;
        const parentId = draft ? findDocument(documents, draft.docId)?.doc.id ?? null : null;
        const doc = createDocument({ title: t("documents.untitled"), kind: "note" });
        try {
            const next = insertDocument(documents, doc, parentId);
            mutate({ ...file, documents: next });
            if (parentId) setExpandedIds((prev) => new Set(prev).add(parentId));
            setDraft(draftOf(doc));
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        }
    };

    const saveDraft = () => {
        if (!file || !draft) return;
        try {
            const { documents: next, doc } = updateDocument(
                documents,
                draft.docId,
                { title: draft.title.trim() || t("documents.untitled"), kind: draft.kind, content: draft.content },
                { baseRevision: draft.baseRevision },
            );
            mutate({ ...file, documents: next });
            setDraft(draftOf(doc));
            setError(null);
        } catch (err) {
            // revision 冲突（多半是 Agent 刚改过这篇）：原文不覆盖，把冲突说明亮出来并对齐最新存储。
            setError(err instanceof Error ? err.message : String(err));
            void reload();
        }
    };

    const deleteDoc = (id: string) => {
        if (!file) return;
        mutate({ ...file, documents: removeDocument(documents, id) });
        if (draft?.docId === id) setDraft(null);
        setConfirmDeleteId(null);
    };

    const dropOn = (targetId: string | null) => {
        if (!file || !dragId || dragId === targetId) return;
        try {
            const { documents: next } = updateDocument(documents, dragId, { parentId: targetId });
            mutate({ ...file, documents: next });
            if (targetId) setExpandedIds((prev) => new Set(prev).add(targetId));
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        }
        setDragId(null);
        setDropTargetId(null);
    };

    const toggleReadOnly = () => {
        if (!file) return;
        mutate({ ...file, agentReadOnly: !file.agentReadOnly });
    };

    if (collapsed) {
        return (
            <div className="absolute right-4 top-[76px] z-40" style={style} {...stop}>
                <button
                    type="button"
                    className="flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs shadow-lg backdrop-blur transition hover:opacity-80"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={() => setCollapsed(false)}
                    aria-label={t("documents.expand")}
                >
                    <FileText className="size-3.5" />
                    {t("documents.title")}
                    <ChevronDown className="size-3.5" style={{ color: theme.node.muted }} />
                </button>
            </div>
        );
    }

    return (
        <div className="absolute right-4 top-[76px] z-40 flex max-h-[76vh] w-96 flex-col rounded-xl border shadow-xl backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, ...style }} {...stop}>
            <div className="flex items-center justify-between px-3 pb-1 pt-2.5">
                <span className="flex items-center gap-1.5 text-xs font-medium">
                    <FileText className="size-3.5" />
                    {t("documents.title")}
                    {file ? <span style={{ color: theme.node.muted }}>· {totalCount}</span> : null}
                </span>
                <span className="flex items-center gap-0.5">
                    <button type="button" className={flatButton} onClick={toggleReadOnly} disabled={!file || corrupt} title={t("documents.agentReadOnlyHint")}>
                        {file?.agentReadOnly ? <Lock className="size-3.5" /> : <LockOpen className="size-3.5" />}
                        {t("documents.agentReadOnly")}
                    </button>
                    <button type="button" className={flatButton} onClick={createDoc} disabled={!file || corrupt}>
                        <Plus className="size-3.5" />
                        {t("documents.add")}
                    </button>
                    <button type="button" className={flatButton} onClick={() => setCollapsed(true)} aria-label={t("documents.collapse")}>
                        <X className="size-3.5" />
                    </button>
                </span>
            </div>

            {corrupt ? (
                <p className="px-3 pb-3 text-[11px] leading-5" style={{ color: theme.error.text }}>
                    {t("documents.corrupt")}
                </p>
            ) : !projectId || !file ? (
                <p className="px-3 pb-3 text-[11px] leading-5" style={{ color: theme.node.muted }}>
                    {t("documents.noProject")}
                </p>
            ) : (
                <>
                    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-1">
                        {visibleRows.length === 0 ? (
                            <p className="px-1 py-2 text-[11px] leading-5" style={{ color: theme.node.muted }}>
                                {t("documents.empty")}
                            </p>
                        ) : (
                            visibleRows.map(({ doc, depth }) => {
                                const active = draft?.docId === doc.id;
                                const isDropTarget = dropTargetId === doc.id && dragId !== doc.id;
                                return (
                                    <div
                                        key={doc.id}
                                        draggable
                                        onDragStart={(event) => {
                                            setDragId(doc.id);
                                            event.dataTransfer.effectAllowed = "move";
                                        }}
                                        onDragEnd={() => {
                                            setDragId(null);
                                            setDropTargetId(null);
                                        }}
                                        onDragOver={(event) => {
                                            event.preventDefault();
                                            setDropTargetId(doc.id);
                                        }}
                                        onDrop={(event) => {
                                            event.preventDefault();
                                            dropOn(doc.id);
                                        }}
                                        className="flex cursor-pointer items-center gap-1 rounded-md px-1 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10"
                                        style={{
                                            marginLeft: depth * 14,
                                            ...(active ? { background: theme.toolbar.activeBg } : {}),
                                            ...(isDropTarget ? { outline: `1px solid ${theme.selection.stroke}` } : {}),
                                        }}
                                        onClick={() => openDoc(doc)}
                                    >
                                        {doc.children.length ? (
                                            <button
                                                type="button"
                                                className="shrink-0 rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10"
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    setExpandedIds((prev) => {
                                                        const next = new Set(prev);
                                                        if (next.has(doc.id)) next.delete(doc.id);
                                                        else next.add(doc.id);
                                                        return next;
                                                    });
                                                }}
                                                aria-label={t("documents.toggleChildren")}
                                            >
                                                {expandedIds.has(doc.id) ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                                            </button>
                                        ) : (
                                            <span className="w-4 shrink-0" />
                                        )}
                                        <span className="min-w-0 flex-1 truncate">{doc.title || t("documents.untitled")}</span>
                                        <span className="shrink-0 text-[10px]" style={{ color: theme.node.muted }}>
                                            {t(`documents.kind.${doc.kind}`)} · {doc.content.length}
                                        </span>
                                    </div>
                                );
                            })
                        )}
                        {dragId ? (
                            <div
                                className="mt-1 rounded-md border border-dashed px-2 py-1 text-center text-[10px]"
                                style={{ borderColor: theme.node.stroke, color: theme.node.muted, ...(dropTargetId === "__root" ? { outline: `1px solid ${theme.selection.stroke}` } : {}) }}
                                onDragOver={(event) => {
                                    event.preventDefault();
                                    setDropTargetId("__root");
                                }}
                                onDrop={(event) => {
                                    event.preventDefault();
                                    dropOn(null);
                                }}
                            >
                                {t("documents.dropToRoot")}
                            </div>
                        ) : null}
                    </div>

                    {draft ? (
                        <div className="border-t px-3 py-2" style={{ borderColor: theme.toolbar.border }}>
                            <div className="flex items-center gap-2">
                                <input className={inputClass} style={inputStyle} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder={t("documents.namePlaceholder")} />
                                <select className="shrink-0 rounded-md border px-1.5 py-1 text-xs outline-none" style={inputStyle} value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as DocumentKind })}>
                                    {DOCUMENT_KINDS.map((kind) => (
                                        <option key={kind} value={kind}>
                                            {t(`documents.kind.${kind}`)}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <textarea
                                className="mt-2 h-44 w-full resize-y rounded-md border px-2 py-1.5 font-mono text-xs leading-5 outline-none"
                                style={inputStyle}
                                value={draft.content}
                                onChange={(event) => setDraft({ ...draft, content: event.target.value })}
                                placeholder={t("documents.contentPlaceholder")}
                            />
                            {error ? (
                                <p className="mt-1 text-[11px] leading-4" style={{ color: theme.error.text }}>
                                    {error}
                                </p>
                            ) : null}
                            <div className="mt-1.5 flex items-center justify-between">
                                <span className="text-[10px]" style={{ color: theme.node.muted }}>
                                    {t("documents.meta", { count: draft.content.length, revision: draft.baseRevision })}
                                </span>
                                <span className="flex items-center gap-0.5">
                                    {onSendToCanvas ? (
                                        <button
                                            type="button"
                                            className={flatButton}
                                            onClick={() => onSendToCanvas({ title: draft.title.trim() || t("documents.untitled"), content: draft.content })}
                                        >
                                            <Send className="size-3.5" />
                                            {t("documents.sendToCanvas")}
                                        </button>
                                    ) : null}
                                    {confirmDeleteId === draft.docId ? (
                                        <button type="button" className={flatButton} style={{ color: theme.error.strong }} onClick={() => deleteDoc(draft.docId)}>
                                            {t("documents.confirmDelete")}
                                        </button>
                                    ) : (
                                        <button type="button" className={flatButton} onClick={() => setConfirmDeleteId(draft.docId)}>
                                            <Trash2 className="size-3.5" />
                                            {t("documents.delete")}
                                        </button>
                                    )}
                                    <button type="button" className={flatButton} onClick={saveDraft}>
                                        {t("documents.save")}
                                    </button>
                                </span>
                            </div>
                        </div>
                    ) : null}
                </>
            )}
        </div>
    );
}
