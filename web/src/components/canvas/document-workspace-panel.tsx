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
    mutateProjectDocuments,
    removeDocument,
    saveProjectDocumentChecked,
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
    /** 是否打开（受控）：由挂载方（左轨）控制，关闭时面板不渲染。 */
    open: boolean;
    /** 关闭回调：头部关闭按钮触发，由挂载方置 open=false。 */
    onClose: () => void;
};

type Draft = { docId: string; baseRevision: number; title: string; kind: DocumentKind; content: string };

const draftOf = (doc: ProjectDocument): Draft => ({ docId: doc.id, baseRevision: doc.revision, title: doc.title, kind: doc.kind, content: doc.content });

/**
 * 文档工作区（M4）：当前项目的逻辑文档树 + 正文编辑。数据走 document-tree 的按项目
 * 独立存储键；存档信封损坏时面板转只读、绝不覆盖原文。Agent 经文档工具写入后会广播
 * 变更事件，面板重新 load 对齐（正在编辑的草稿是独立 state，不被对齐冲掉）。
 */
export function DocumentWorkspacePanel({ projectId, onSendToCanvas, open, onClose }: DocumentWorkspacePanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [file, setFile] = useState<DocumentStoreFile | null>(null);
    const [corrupt, setCorrupt] = useState(false);
    const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
    const [draft, setDraft] = useState<Draft | null>(null);
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [dragId, setDragId] = useState<string | null>(null);
    const [dropTargetId, setDropTargetId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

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

    /**
     * 一切写操作都走 mutateProjectDocuments：保存时回读最新存储、在最新内容上改再落盘。
     * 绝不能把面板打开时 load 的内存快照整份写回——双标签页时那会静默覆盖另一标签页
     * 刚保存的新内容（PT-014）。失败（冲突/损坏/不存在）原文显形并对齐最新存储，
     * 正在编辑的草稿是独立 state、不被冲掉，用户可对照后再决定。
     */
    const applyMutation = async <T,>(mutate: (latest: DocumentStoreFile) => { file: DocumentStoreFile; result: T }): Promise<T | undefined> => {
        if (!projectId || corrupt) return undefined;
        try {
            const { file: next, result } = await mutateProjectDocuments(projectId, mutate);
            setFile(next);
            setError(null);
            return result;
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
            void reload();
            return undefined;
        }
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

    const createDoc = async () => {
        if (!file) return;
        const parentId = draft ? draft.docId : null;
        const doc = createDocument({ title: t("documents.untitled"), kind: "note" });
        const created = await applyMutation((latest) => {
            // 父文档已被其他标签页删除时落到顶层，文档不丢、也不覆盖对方的删除。
            const parent = parentId && findDocument(latest.documents, parentId) ? parentId : null;
            return { file: { ...latest, documents: insertDocument(latest.documents, doc, parent) }, result: parent };
        });
        if (created === undefined) return;
        if (created) setExpandedIds((prev) => new Set(prev).add(created));
        setDraft(draftOf(doc));
    };

    const saveDraft = async () => {
        if (!file || !draft || saving || !projectId || corrupt) return;
        const snapshot = draft;
        setSaving(true);
        try {
            // 基线 revision 对保存时回读的最新 revision 对账：旧基线（其他标签页/Agent
            // 已改过）在此被拒且不落盘，不再拿内存旧快照自检后整份覆盖（PT-014）。
            const { file: next, doc } = await saveProjectDocumentChecked(
                projectId,
                snapshot.docId,
                { title: snapshot.title.trim() || t("documents.untitled"), kind: snapshot.kind, content: snapshot.content },
                snapshot.baseRevision,
            );
            setFile(next);
            // 保存往返期间用户又敲了字：保留新输入、只把基线推进到刚保存的 revision，
            // 否则整份草稿重置会吞掉这几键；没再改动则正常对齐到已保存版本。
            setDraft((prev) => {
                if (!prev || prev.docId !== snapshot.docId) return prev;
                const untouched = prev.title === snapshot.title && prev.kind === snapshot.kind && prev.content === snapshot.content;
                return untouched ? draftOf(doc) : { ...prev, baseRevision: doc.revision };
            });
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
            void reload();
        } finally {
            setSaving(false);
        }
    };

    const deleteDoc = async (id: string) => {
        if (!file) return;
        // 在最新存储上删：其他标签页对别的文档的改动不被旧快照整份写回抹掉；
        // 已被对方删掉则无变更、不落盘，只对齐本地视图。
        const done = await applyMutation((latest) => {
            const nextDocuments = removeDocument(latest.documents, id);
            return { file: nextDocuments === latest.documents ? latest : { ...latest, documents: nextDocuments }, result: true };
        });
        if (!done) return;
        if (draft?.docId === id) setDraft(null);
        setConfirmDeleteId(null);
    };

    const dropOn = async (targetId: string | null) => {
        if (!file || !dragId || dragId === targetId) return;
        const movingId = dragId;
        setDragId(null);
        setDropTargetId(null);
        // 在最新存储上移动：对方刚改的正文随最新内容保留，只改父级关系。
        const done = await applyMutation((latest) => {
            const { documents: next } = updateDocument(latest.documents, movingId, { parentId: targetId });
            return { file: { ...latest, documents: next }, result: true };
        });
        if (done && targetId) setExpandedIds((prev) => new Set(prev).add(targetId));
    };

    const toggleReadOnly = async () => {
        if (!file) return;
        const target = !file.agentReadOnly;
        await applyMutation((latest) => ({ file: { ...latest, agentReadOnly: target }, result: true }));
    };

    if (!open) return null;

    return (
        <div className="absolute left-[60px] top-[52px] z-40 flex max-h-[76vh] w-96 flex-col rounded-xl border shadow-xl backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} {...stop}>
            <div className="flex items-center justify-between px-3 pb-1 pt-2.5">
                <span className="flex items-center gap-1.5 text-xs font-medium">
                    <FileText className="size-3.5" />
                    {t("documents.title")}
                    {file ? <span style={{ color: theme.node.muted }}>· {totalCount}</span> : null}
                </span>
                <span className="flex items-center gap-0.5">
                    <button type="button" className={flatButton} onClick={() => void toggleReadOnly()} disabled={!file || corrupt} title={t("documents.agentReadOnlyHint")}>
                        {file?.agentReadOnly ? <Lock className="size-3.5" /> : <LockOpen className="size-3.5" />}
                        {t("documents.agentReadOnly")}
                    </button>
                    <button type="button" className={flatButton} onClick={() => void createDoc()} disabled={!file || corrupt}>
                        <Plus className="size-3.5" />
                        {t("documents.add")}
                    </button>
                    <button type="button" className={flatButton} onClick={onClose} aria-label={t("documents.collapse")}>
                        <X className="size-3.5" />
                    </button>
                </span>
            </div>

            {error ? (
                <p className="mx-3 mb-1 rounded-md border px-2 py-1.5 text-[11px] leading-4" style={{ color: theme.error.text, borderColor: theme.error.text }} role="alert">
                    {error}
                </p>
            ) : null}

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
                                            void dropOn(doc.id);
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
                                    void dropOn(null);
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
                                        <button type="button" className={flatButton} style={{ color: theme.error.strong }} onClick={() => void deleteDoc(draft.docId)}>
                                            {t("documents.confirmDelete")}
                                        </button>
                                    ) : (
                                        <button type="button" className={flatButton} onClick={() => setConfirmDeleteId(draft.docId)}>
                                            <Trash2 className="size-3.5" />
                                            {t("documents.delete")}
                                        </button>
                                    )}
                                    <button type="button" className={flatButton} onClick={() => void saveDraft()} disabled={saving}>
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
