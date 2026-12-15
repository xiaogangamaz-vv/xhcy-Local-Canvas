import { useState } from "react";
import { Check, MessageSquarePlus, Sparkles, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    applySceneProposals,
    requestSceneProposal,
    trimSceneChatHistory,
    SCENE_CHAT_HISTORY_LIMIT,
    type SceneChatMessage,
    type SceneProposal,
} from "@/lib/canvas/director3d/scene-proposal";
import type { DirectorSceneState } from "@/lib/canvas/director3d/scene";
import { useThemeStore } from "@/stores/use-theme-store";

export type SceneChatPanelProps = {
    /** 当前导演台场景（编辑器现算传入）。 */
    scene: DirectorSceneState;
    /** 场景唯一出口：用户确认提案后回写，宿主走既有历史/持久化（可撤销）。 */
    onSceneChange: (scene: DirectorSceneState) => void;
    /**
     * 文本模型调用（集成者注入宿主既有文本渠道，如提示词优化同路
     * requestImageQuestion + buildNodeConfig text 模型；prompt 进、回复文本出）。
     * 未注入时生成按钮禁用并明示。失败须以 Error 抛出，面板显形原文，不静默吞。
     */
    callTextModel?: (prompt: string) => Promise<string>;
};

/**
 * 对话搭建导演台场景面板（第五批泳道 D）：输入描述（可附参考图说明文本）→
 * 文本模型生成结构化场景操作提案 → 提案列表逐项预览勾选 → 用户确认才落场景
 * （确认位仅用户，提案不自动落）。历史对话保留在组件内 state，上限
 * SCENE_CHAT_HISTORY_LIMIT 条，超限丢最旧并披露；解析/调用失败显形原文。
 * i18n key 前缀 canvas.director3d.sceneChat.*，集成时补 locales（文案清单见交付说明）。
 */
export function SceneChatPanel({ scene, onSceneChange, callTextModel }: SceneChatPanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const tx = (key: string, defaultValue: string, options?: Record<string, unknown>) =>
        t(`canvas.director3d.sceneChat.${key}`, { defaultValue, ...options }) as string;

    const [description, setDescription] = useState("");
    const [referenceNote, setReferenceNote] = useState("");
    const [history, setHistory] = useState<SceneChatMessage[]>([]);
    const [historyTrimmed, setHistoryTrimmed] = useState(false);
    const [proposals, setProposals] = useState<SceneProposal[] | null>(null);
    const [proposalSummary, setProposalSummary] = useState("");
    const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [appliedNote, setAppliedNote] = useState("");

    const pushHistory = (messages: SceneChatMessage[]) => {
        const trimmed = trimSceneChatHistory([...history, ...messages]);
        setHistory(trimmed.messages);
        if (trimmed.trimmed) setHistoryTrimmed(true);
    };

    const generate = async () => {
        if (!callTextModel || busy || !description.trim()) return;
        setBusy(true);
        setError("");
        setAppliedNote("");
        const userText = referenceNote.trim() ? `${description.trim()}（参考图说明：${referenceNote.trim()}）` : description.trim();
        try {
            const result = await requestSceneProposal(callTextModel, scene, description, { referenceNote, history });
            setProposals(result.proposals);
            setProposalSummary(result.summary);
            setSelectedIds(new Set(result.proposals.map((proposal) => proposal.id)));
            pushHistory([
                { role: "user", text: userText },
                { role: "assistant", text: result.summary || tx("proposalCount", "已生成 {{count}} 条场景提案，待确认", { count: result.proposals.length }) },
            ]);
            setDescription("");
            setReferenceNote("");
        } catch (callError) {
            setProposals(null);
            setError(callError instanceof Error ? callError.message : String(callError));
            pushHistory([{ role: "user", text: userText }]);
        } finally {
            setBusy(false);
        }
    };

    const toggleProposal = (id: string) => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const applySelected = () => {
        if (!proposals?.length) return;
        const selected = proposals.filter((proposal) => selectedIds.has(proposal.id));
        if (!selected.length) return;
        const result = applySceneProposals(scene, selected);
        if ("errors" in result) {
            setError(result.errors.join("；"));
            return;
        }
        onSceneChange(result.scene);
        setError("");
        setAppliedNote(tx("applied", "已落场景 {{count}} 条：{{summary}}", { count: selected.length, summary: result.summary.join("；") }));
        setProposals(proposals.filter((proposal) => !selectedIds.has(proposal.id)));
        setSelectedIds(new Set());
    };

    const discardProposals = () => {
        setProposals(null);
        setProposalSummary("");
        setSelectedIds(new Set());
    };

    const actionClass = "h-7 shrink-0 rounded-lg px-2 text-xs font-medium transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-45 dark:hover:bg-white/10";
    const inputClass = "w-full rounded-xl border bg-transparent px-2.5 py-2 text-sm leading-snug outline-none";

    return (
        <section className="grid gap-3 px-4 py-3" style={{ color: theme.node.text }}>
            <div>
                <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                    <MessageSquarePlus className="size-4" />
                    {tx("title", "对话搭建场景")}
                </h3>
                <p className="mb-2 mt-1 text-xs" style={{ color: theme.node.muted }}>
                    {tx("hint", "描述想要的场景（物体/机位/姿势/灯光），AI 生成操作提案，逐项确认后才落场景，不会自动改。")}
                </p>
                <textarea
                    className={inputClass}
                    style={{ borderColor: theme.node.stroke }}
                    rows={3}
                    value={description}
                    placeholder={tx("descriptionPlaceholder", "例如：雨夜街头，男主站在路灯下抬头，女主在右侧三米外，机位从男主侧后方拍")}
                    onChange={(event) => setDescription(event.target.value)}
                />
                <input
                    className={`${inputClass} mt-1.5`}
                    style={{ borderColor: theme.node.stroke }}
                    value={referenceNote}
                    placeholder={tx("referencePlaceholder", "参考图说明（可选，文字描述参考图的构图/氛围）")}
                    onChange={(event) => setReferenceNote(event.target.value)}
                />
                <div className="mt-2 flex items-center gap-2">
                    <button type="button" className={actionClass} disabled={!callTextModel || busy || !description.trim()} onClick={() => void generate()}>
                        <span className="inline-flex items-center gap-1">
                            <Sparkles className="size-3.5" />
                            {busy ? tx("generating", "生成提案中…") : tx("generate", "生成提案")}
                        </span>
                    </button>
                    {!callTextModel ? (
                        <span className="text-xs" style={{ color: theme.node.muted }}>
                            {tx("noModel", "未接入文本模型通道，无法生成提案（集成接线后可用）")}
                        </span>
                    ) : null}
                </div>
            </div>

            {error ? (
                <p className="rounded-xl border px-2.5 py-2 text-sm leading-snug" style={{ borderColor: theme.node.stroke }}>
                    {tx("failed", "生成/应用失败")}: {error}
                </p>
            ) : null}
            {appliedNote ? <p className="text-sm leading-snug">{appliedNote}</p> : null}

            {proposals !== null ? (
                <div className="grid gap-1.5">
                    <p className="text-sm font-medium">
                        {tx("proposalsTitle", "场景提案（勾选要落的条目）")}
                        {proposalSummary ? <span style={{ color: theme.node.muted }}> — {proposalSummary}</span> : null}
                    </p>
                    {proposals.length ? (
                        proposals.map((proposal) => (
                            <label key={proposal.id} className="flex items-start gap-2 rounded-xl border px-2.5 py-2" style={{ borderColor: theme.node.stroke }}>
                                <input type="checkbox" className="mt-0.5" checked={selectedIds.has(proposal.id)} onChange={() => toggleProposal(proposal.id)} />
                                <span className="min-w-0 flex-1 text-sm leading-snug">{proposal.description}</span>
                            </label>
                        ))
                    ) : (
                        <p className="text-sm" style={{ color: theme.node.muted }}>
                            {tx("proposalsEmpty", "提案已全部处理")}
                        </p>
                    )}
                    {proposals.length ? (
                        <div className="flex items-center gap-2">
                            <button type="button" className={actionClass} disabled={!selectedIds.size} onClick={applySelected}>
                                <span className="inline-flex items-center gap-1">
                                    <Check className="size-3.5" />
                                    {tx("applySelected", "确认落场景（{{count}} 条）", { count: selectedIds.size })}
                                </span>
                            </button>
                            <button type="button" className={actionClass} style={{ color: theme.node.muted }} onClick={discardProposals}>
                                <span className="inline-flex items-center gap-1">
                                    <Trash2 className="size-3.5" />
                                    {tx("discard", "放弃提案")}
                                </span>
                            </button>
                        </div>
                    ) : null}
                </div>
            ) : null}

            {history.length ? (
                <div className="grid gap-1.5">
                    <p className="text-sm font-medium">{tx("historyTitle", "对话历史")}</p>
                    {history.map((message, index) => (
                        <p key={index} className="text-sm leading-snug" style={{ color: message.role === "user" ? theme.node.text : theme.node.muted }}>
                            <span className="font-medium">{message.role === "user" ? tx("historyUser", "你") : tx("historyAssistant", "助手")}：</span>
                            {message.text}
                        </p>
                    ))}
                    <p className="text-xs" style={{ color: theme.node.muted }}>
                        {historyTrimmed
                            ? tx("historyTrimmed", "历史只保留最近 {{limit}} 条，更早的已丢弃", { limit: SCENE_CHAT_HISTORY_LIMIT })
                            : tx("historyLimit", "历史保留上限 {{limit}} 条", { limit: SCENE_CHAT_HISTORY_LIMIT })}
                    </p>
                </div>
            ) : null}
        </section>
    );
}
