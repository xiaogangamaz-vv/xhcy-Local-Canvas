import { useCallback, useEffect, useState } from "react";
import { App, Button, Input, Tooltip } from "antd";
import dayjs from "dayjs";
import { Brain, Pencil, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { fetchProjectMemory, invalidateProjectMemoryEntry, saveProjectMemoryEntry, type AgentProjectMemoryEntry } from "@/services/api/canvas-agent";
import { useAgentStore } from "@/stores/use-agent-store";

/**
 * 项目记忆页签：按当前画布 projectId 展示服务端保存的结构化项目状态（label 唯一键）。
 * 条目由 Agent 在工作中确认关键信息后写入，新会话开局自动注入；这里供用户查看、改、删、补。
 * 删除走「标记失效」而非物理删除，数据文件里仍可找回，所以按钮文案用「删除」、确认框里把这一点写明。
 */
export function AgentProjectMemoryView({
    theme,
    endpoint,
    token,
    connected,
}: {
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    endpoint: string;
    token: string;
    connected: boolean;
}) {
    const { t } = useTranslation();
    const { message, modal } = App.useApp();
    // 只订阅 projectId 字符串本身：画布拖拽时 snapshot 对象每帧在变，但 id 不变就不会触发本组件重渲染。
    const projectId = useAgentStore((state) => state.canvasContext?.snapshot.projectId || "");
    const [entries, setEntries] = useState<AgentProjectMemoryEntry[]>([]);
    const [loading, setLoading] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);
    const [degraded, setDegraded] = useState(false);
    const [editingLabel, setEditingLabel] = useState("");
    const [editContent, setEditContent] = useState("");
    const [savingLabel, setSavingLabel] = useState("");
    const [newLabel, setNewLabel] = useState("");
    const [newContent, setNewContent] = useState("");
    const [adding, setAdding] = useState(false);

    const load = useCallback(async () => {
        if (!connected || !projectId) return;
        setLoading(true);
        try {
            const data = await fetchProjectMemory(endpoint, token, projectId);
            setEntries(data.entries || []);
            setDegraded(Boolean(data.degraded));
            setLoadFailed(false);
        } catch {
            setLoadFailed(true);
        } finally {
            setLoading(false);
        }
    }, [connected, endpoint, projectId, token]);

    useEffect(() => {
        setEntries([]);
        setEditingLabel("");
        void load();
    }, [load]);

    const saveEdit = async (label: string) => {
        const content = editContent.trim();
        if (!content) return;
        setSavingLabel(label);
        try {
            const data = await saveProjectMemoryEntry(endpoint, token, projectId, label, content);
            setEntries(data.entries || []);
            setEditingLabel("");
            message.success(t("agent.memory.saved"));
        } catch {
            message.error(t("agent.memory.saveFailed"));
        } finally {
            setSavingLabel("");
        }
    };

    const confirmDelete = (entry: AgentProjectMemoryEntry) => {
        modal.confirm({
            title: t("agent.memory.deleteTitle", { label: entry.label }),
            content: t("agent.memory.deleteNote"),
            okText: t("common.delete"),
            okType: "danger",
            cancelText: t("common.cancel"),
            onOk: async () => {
                try {
                    const data = await invalidateProjectMemoryEntry(endpoint, token, projectId, entry.label);
                    setEntries(data.entries || []);
                    if (editingLabel === entry.label) setEditingLabel("");
                } catch {
                    message.error(t("agent.memory.deleteFailed"));
                }
            },
        });
    };

    const addEntry = async () => {
        const label = newLabel.trim();
        const content = newContent.trim();
        if (!label || !content) return;
        setAdding(true);
        try {
            const data = await saveProjectMemoryEntry(endpoint, token, projectId, label, content);
            setEntries(data.entries || []);
            setNewLabel("");
            setNewContent("");
            message.success(t("agent.memory.saved"));
        } catch {
            message.error(t("agent.memory.saveFailed"));
        } finally {
            setAdding(false);
        }
    };

    if (!projectId) {
        return (
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto p-3">
                <div className="flex items-start gap-2 text-xs leading-5" style={{ color: theme.node.muted }}>
                    <Brain className="mt-0.5 size-3.5 shrink-0" />
                    <span>{t("agent.memory.noProject")}</span>
                </div>
            </div>
        );
    }

    return (
        <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto p-3">
            <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                    <div className="text-xs leading-4" style={{ color: theme.node.muted }}>
                        {connected ? (entries.length ? t("agent.memory.count", { count: entries.length }) : t("agent.memory.empty")) : t("agent.status.disconnected")}
                    </div>
                    <Button size="small" type="text" icon={<RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />} disabled={!connected || loading} onClick={() => void load()}>
                        {t("agent.memory.refresh")}
                    </Button>
                </div>
                {degraded ? (
                    <div className="rounded-lg border px-2.5 py-2 text-[11px] leading-4" style={{ borderColor: theme.node.stroke, color: "#dc2626" }}>
                        {t("agent.memory.degraded")}
                    </div>
                ) : null}
                {loadFailed ? (
                    <div className="rounded-lg border px-2.5 py-2 text-[11px] leading-4" style={{ borderColor: theme.node.stroke, color: "#dc2626" }}>
                        {t("agent.memory.loadFailed")}
                    </div>
                ) : null}
                {!entries.length && connected && !loading && !loadFailed ? (
                    <div className="rounded-lg border px-2.5 py-2 text-[11px] leading-4" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                        {t("agent.memory.emptyHint")}
                    </div>
                ) : null}
                <div className="space-y-2">
                    {entries.map((entry) => {
                        const editing = editingLabel === entry.label;
                        return (
                            <div key={entry.label} className="rounded-lg border px-2.5 py-2" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
                                <div className="flex items-center gap-2">
                                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium leading-5">{entry.label}</span>
                                    <span className="shrink-0 text-[10px] tabular-nums" style={{ color: theme.node.muted }}>
                                        {entry.updatedAt ? dayjs(entry.updatedAt).format("MM-DD HH:mm") : ""}
                                    </span>
                                    {!editing ? (
                                        <>
                                            <Tooltip title={t("agent.memory.edit")}>
                                                <Button size="small" type="text" className="!h-6 !w-6 !min-w-6 !px-0" aria-label={t("agent.memory.edit")} icon={<Pencil className="size-3" />} disabled={!connected || Boolean(savingLabel)} onClick={() => { setEditingLabel(entry.label); setEditContent(entry.content); }} />
                                            </Tooltip>
                                            <Tooltip title={t("common.delete")}>
                                                <Button size="small" type="text" className="!h-6 !w-6 !min-w-6 !px-0" aria-label={t("common.delete")} icon={<Trash2 className="size-3" />} disabled={!connected || Boolean(savingLabel)} onClick={() => confirmDelete(entry)} />
                                            </Tooltip>
                                        </>
                                    ) : null}
                                </div>
                                {editing ? (
                                    <div className="mt-1.5 space-y-1.5">
                                        <Input.TextArea value={editContent} rows={4} onChange={(event) => setEditContent(event.target.value)} />
                                        <div className="flex items-center gap-1.5">
                                            <Button size="small" type="primary" loading={savingLabel === entry.label} disabled={!editContent.trim()} onClick={() => void saveEdit(entry.label)}>
                                                {t("common.save")}
                                            </Button>
                                            <Button size="small" type="text" icon={<X className="size-3.5" />} onClick={() => setEditingLabel("")}>
                                                {t("common.cancel")}
                                            </Button>
                                        </div>
                                    </div>
                                ) : (
                                    <div className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-5 line-clamp-4" style={{ color: theme.node.muted }} title={entry.content}>
                                        {entry.content}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
                <div className="space-y-1.5 rounded-lg border px-2.5 py-2" style={{ borderColor: theme.node.stroke }}>
                    <div className="text-xs font-medium" style={{ color: theme.node.text }}>{t("agent.memory.addTitle")}</div>
                    <Input value={newLabel} placeholder={t("agent.memory.labelPlaceholder")} onChange={(event) => setNewLabel(event.target.value)} />
                    <Input.TextArea value={newContent} rows={3} placeholder={t("agent.memory.contentPlaceholder")} onChange={(event) => setNewContent(event.target.value)} />
                    <Button size="small" type="primary" icon={<Plus className="size-3.5" />} loading={adding} disabled={!connected || !newLabel.trim() || !newContent.trim()} onClick={() => void addEntry()}>
                        {t("agent.memory.add")}
                    </Button>
                </div>
            </div>
        </div>
    );
}
