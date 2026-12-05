import { useEffect, useState } from "react";
import { Button, Input } from "antd";
import { CheckCircle2, ChevronDown, ChevronUp, Circle, History, ListChecks, LoaderCircle, Pencil, RefreshCw, RotateCcw, Trash2, X, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { fetchAgentPlan, retryAgentPlan, reviseAgentPlan } from "@/services/api/canvas-agent";
import { useAgentStore } from "@/stores/use-agent-store";

import {
    failedPlanStep,
    normalizePlanDetail,
    planProgress,
    revisionForMove,
    revisionForRemove,
    revisionForUpdate,
    summarizePlanVersions,
    type AgentPlanRevision,
    type AgentPlanStepStatusView,
    type AgentPlanStepView,
    type AgentPlanVersionSummary,
    type AgentPlanView,
} from "./plan-detail";

export type AgentPlanCardActions = {
    /** 草稿态「按计划执行」：面板优先用待确认的 ask 卡作答，没有待确认时再发一轮消息。 */
    onConfirm?: (plan: AgentPlanView) => void;
    /** 失败态「重新规划」：把意图回抛给 Agent 重新出计划（面板发一轮新消息）。 */
    onReplan?: (plan: AgentPlanView) => void;
};

const INTENT_LABELS: Record<string, string> = { create: "创作任务", operate: "即时操作", pipeline: "流水线", edit: "迭代修改", ask: "咨询" };

function statusTone(status: AgentPlanView["status"]): "ok" | "run" | "err" | "muted" {
    if (status === "failed") return "err";
    if (status === "completed") return "ok";
    if (status === "executing" || status === "confirmed") return "run";
    return "muted";
}

function stepTone(status: AgentPlanStepStatusView): "ok" | "run" | "err" | "muted" {
    if (status === "completed") return "ok";
    if (status === "inProgress") return "run";
    if (status === "failed") return "err";
    return "muted";
}

/**
 * AG-1 批 2：plan.detail 的计划卡（面板内嵌卡片，复用既有消息流样式，不另开浮窗）。
 * 呈现：标题/意图/版本号/绑定画布版本/进度条/每步状态与预期产物/预计付费调用；
 * 修订：删步、改步描述、改序（上移/下移），调 agent 侧修订接口出新版，旧版进历史；
 * 联动：草稿态等确认、执行中按步刷新、执行中修订提示步边界切换、失败步标红并给重试/重规划入口。
 * 缺字段的旧事件降级渲染已给字段；无 id 的计划只读（调不了修订接口的按钮不出现）。
 */
export function AgentPlanDetailCard({ plan, theme, actions }: { plan: AgentPlanView; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; actions?: AgentPlanCardActions }) {
    const { t } = useTranslation();
    const endpoint = useAgentStore((state) => state.url);
    const token = useAgentStore((state) => state.token);
    // 修订成功后先以接口回包本地刷新（SSE 的 plan.detail 随后到、与之一致时收敛，不闪烁）。
    const [override, setOverride] = useState<AgentPlanView | null>(null);
    const [editingIndex, setEditingIndex] = useState<number | null>(null);
    const [draftAction, setDraftAction] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [historyOpen, setHistoryOpen] = useState(false);
    const [history, setHistory] = useState<AgentPlanVersionSummary[] | null>(null);
    const [historyLoading, setHistoryLoading] = useState(false);
    // 执行中修订的步边界切换提示：记下修订出的版本号，执行态且仍是该版本时展示。
    const [switchNoticeVersion, setSwitchNoticeVersion] = useState<number | null>(null);

    const shown = override && !isNewerPlanSafe(override, plan) ? override : plan;
    useEffect(() => {
        if (override && isNewerPlanSafe(override, plan)) setOverride(null);
    }, [override, plan]);
    useEffect(() => {
        if (switchNoticeVersion !== null && (shown.version !== switchNoticeVersion || shown.status !== "executing")) setSwitchNoticeVersion(null);
    }, [switchNoticeVersion, shown.version, shown.status]);

    const progress = planProgress(shown);
    const failed = failedPlanStep(shown);
    const tone = statusTone(shown.status);
    const editable = ["draft", "confirmed", "executing", "failed"].includes(shown.status) && Boolean(shown.id);
    const stateColor = tone === "err" ? "#dc2626" : tone === "ok" ? theme.node.text : tone === "run" ? theme.node.muted : theme.node.faint;
    const stateLabel = t(`agent.message.planCard.${shown.status === "unknown" ? "unknown" : shown.status}`);

    const applyRevision = async (revision: AgentPlanRevision | null) => {
        if (!revision || busy || !shown.id) return;
        setBusy(true);
        setError("");
        try {
            const wasExecuting = shown.status === "executing";
            const res = await reviseAgentPlan(endpoint, token, shown.id, revision);
            const next = normalizePlanDetail(res.plan);
            if (!next) throw new Error(t("agent.message.planCard.reviseFailed", { error: t("agent.message.planCard.noSteps") }));
            setOverride(next);
            if (wasExecuting) setSwitchNoticeVersion(next.version);
            setEditingIndex(null);
        } catch (caught) {
            setError(t("agent.message.planCard.reviseFailed", { error: caught instanceof Error ? caught.message : String(caught) }));
        } finally {
            setBusy(false);
        }
    };

    const loadHistory = async () => {
        if (historyOpen) {
            setHistoryOpen(false);
            return;
        }
        setHistoryOpen(true);
        if (history || !shown.id) return;
        setHistoryLoading(true);
        setError("");
        try {
            const res = await fetchAgentPlan(endpoint, token, shown.id);
            setHistory(summarizePlanVersions(res.versions));
        } catch (caught) {
            setError(t("agent.message.planCard.historyFailed", { error: caught instanceof Error ? caught.message : String(caught) }));
        } finally {
            setHistoryLoading(false);
        }
    };

    const retry = async () => {
        if (busy || !shown.id) return;
        setBusy(true);
        setError("");
        try {
            const res = await retryAgentPlan(endpoint, token, shown.id);
            const next = normalizePlanDetail(res.plan);
            if (!next) throw new Error(t("agent.message.planCard.noSteps"));
            setOverride(next);
        } catch (caught) {
            setError(t("agent.message.planCard.retryFailed", { error: caught instanceof Error ? caught.message : String(caught) }));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="min-w-0 flex-1 rounded-xl border px-3 py-2.5 text-left" style={{ borderColor: shown.status === "failed" ? "#dc2626" : theme.node.stroke, background: "transparent", color: theme.node.text }}>
            <div className="flex min-w-0 items-center gap-2.5">
                <ListChecks className="size-4 shrink-0" style={{ color: stateColor }} />
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{shown.title}</span>
                <span className="shrink-0 rounded border px-1.5 py-px text-[11px] tabular-nums" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                    v{shown.version}
                </span>
                <span className="shrink-0 text-[11px]" style={{ color: stateColor }}>
                    {stateLabel}
                </span>
                <span aria-live="polite" className="shrink-0 text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                    {progress.done}/{progress.total}
                </span>
            </div>
            <div className="mt-2 h-1 overflow-hidden rounded-full" style={{ background: theme.toolbar.panel }} role="progressbar" aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100} aria-label={t("agent.message.planCard.plan")}>
                <div className="h-full rounded-full transition-[width]" style={{ width: `${progress.percent}%`, background: shown.status === "failed" ? "#dc2626" : theme.node.text }} />
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]" style={{ color: theme.node.muted }}>
                {shown.intent ? <span>{INTENT_LABELS[shown.intent] || shown.intent}</span> : null}
                {shown.estimatedPaidCalls > 0 ? <span>{t("agent.message.planCard.paidCalls", { count: shown.estimatedPaidCalls })}</span> : null}
                {shown.canvasVersion ? <span>{t("agent.message.planCard.canvasVersion", { version: shown.canvasVersion })}</span> : null}
                {shown.rawStatus ? <span>{shown.rawStatus}</span> : null}
            </div>
            {shown.status === "draft" ? (
                <div className="mt-1.5 text-xs leading-5" style={{ color: theme.node.muted }}>
                    {t("agent.message.planCard.confirmHint")}
                </div>
            ) : null}
            {switchNoticeVersion !== null && shown.status === "executing" ? (
                <div className="mt-1.5 flex items-start gap-1.5 text-xs leading-5" style={{ color: theme.node.muted }}>
                    <span className="min-w-0 flex-1">{t("agent.message.planCard.switchNotice", { version: switchNoticeVersion })}</span>
                    <button type="button" aria-label={t("agent.message.planCard.cancel")} className="shrink-0 rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10" onClick={() => setSwitchNoticeVersion(null)}>
                        <X className="size-3.5" />
                    </button>
                </div>
            ) : null}
            {shown.steps.length ? (
                <div className="mt-2.5 space-y-2 border-t pt-2.5" style={{ borderColor: theme.node.stroke }}>
                    {shown.steps.map((step, position) => (
                        <AgentPlanStepRow
                            key={`${step.index}-${step.action}`}
                            step={step}
                            position={position}
                            total={shown.steps.length}
                            theme={theme}
                            editable={editable && !busy}
                            editing={editingIndex === step.index}
                            draftAction={draftAction}
                            onEditStart={() => {
                                setEditingIndex(step.index);
                                setDraftAction(step.action);
                                setError("");
                            }}
                            onEditChange={setDraftAction}
                            onEditSave={() => void applyRevision(revisionForUpdate(shown, step.index, { action: draftAction }))}
                            onEditCancel={() => setEditingIndex(null)}
                            onRemove={() => void applyRevision(revisionForRemove(shown, step.index))}
                            onMoveUp={() => void applyRevision(revisionForMove(shown, step.index, step.index - 1))}
                            onMoveDown={() => void applyRevision(revisionForMove(shown, step.index, step.index + 1))}
                        />
                    ))}
                </div>
            ) : (
                <div className="mt-2.5 border-t pt-2.5 text-xs" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                    {t("agent.message.planCard.noSteps")}
                </div>
            )}
            {error ? (
                <div className="mt-2 text-xs leading-5" style={{ color: "#dc2626" }}>
                    {error}
                </div>
            ) : null}
            <div className="mt-2.5 flex flex-wrap items-center gap-1 border-t pt-2.5" style={{ borderColor: theme.node.stroke }}>
                {shown.id ? (
                    <Button type="text" size="small" className="!h-6 !px-1.5 !text-[11px]" style={{ color: theme.node.muted }} loading={historyLoading} icon={<History className="size-3" />} onClick={() => void loadHistory()}>
                        {t(historyOpen ? "agent.message.planCard.hideHistory" : "agent.message.planCard.history")}
                    </Button>
                ) : null}
                <span className="flex-1" />
                {shown.status === "draft" && actions?.onConfirm ? (
                    <Button type="text" size="small" className="!h-6 !px-1.5 !text-[11px] !font-medium" style={{ color: theme.node.text }} disabled={busy} onClick={() => actions.onConfirm!(shown)}>
                        {t("agent.message.planCard.confirm")}
                    </Button>
                ) : null}
                {shown.status === "failed" ? (
                    <>
                        {failed && shown.id ? (
                            <Button type="text" size="small" className="!h-6 !px-1.5 !text-[11px]" style={{ color: "#dc2626" }} loading={busy} icon={<RefreshCw className="size-3" />} onClick={() => void retry()}>
                                {t("agent.message.planCard.retry")}
                            </Button>
                        ) : null}
                        {actions?.onReplan ? (
                            <Button
                                type="text"
                                size="small"
                                className="!h-6 !px-1.5 !text-[11px]"
                                style={{ color: theme.node.muted }}
                                icon={<RotateCcw className="size-3" />}
                                onClick={() => actions.onReplan!(shown)}
                                title={t("agent.message.planCard.replanHint")}
                            >
                                {t("agent.message.planCard.replan")}
                            </Button>
                        ) : null}
                    </>
                ) : null}
            </div>
            {historyOpen ? (
                <div className="mt-2 space-y-2 border-t pt-2.5" style={{ borderColor: theme.node.stroke }}>
                    {history === null ? (
                        <div className="text-xs" style={{ color: theme.node.muted }}>
                            {historyLoading ? t("agent.message.running") : t("agent.message.planCard.historyEmpty")}
                        </div>
                    ) : history.length ? (
                        history.map((version) => (
                            <div key={version.version} className="text-xs leading-5">
                                <div className="flex items-center gap-2">
                                    <span className="shrink-0 rounded border px-1.5 py-px text-[11px] tabular-nums" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                        v{version.version}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate font-medium">{version.title}</span>
                                    <span className="shrink-0" style={{ color: theme.node.muted }}>
                                        {t(`agent.message.planCard.${version.status === "unknown" ? "unknown" : version.status}`)}
                                    </span>
                                </div>
                                <div className="mt-0.5 space-y-0.5 pl-1" style={{ color: theme.node.muted }}>
                                    {version.steps.map((step) => (
                                        <div key={`${version.version}-${step.index}`} className="truncate">
                                            {step.index}. {step.action}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ))
                    ) : (
                        <div className="text-xs" style={{ color: theme.node.muted }}>
                            {t("agent.message.planCard.historyEmpty")}
                        </div>
                    )}
                </div>
            ) : null}
        </div>
    );
}

/** 旧版留痕比较：本地 override 被同版本或更新的 SSE 计划追上时收敛（isNewerPlan 的同族比较）。 */
function isNewerPlanSafe(current: AgentPlanView, incoming: AgentPlanView): boolean {
    if (current.id !== incoming.id) return true;
    if (incoming.version !== current.version) return incoming.version > current.version;
    if (incoming.updatedAt !== undefined && current.updatedAt !== undefined) return incoming.updatedAt >= current.updatedAt;
    return true;
}

function AgentPlanStepRow({
    step,
    position,
    total,
    theme,
    editable,
    editing,
    draftAction,
    onEditStart,
    onEditChange,
    onEditSave,
    onEditCancel,
    onRemove,
    onMoveUp,
    onMoveDown,
}: {
    step: AgentPlanStepView;
    position: number;
    total: number;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    editable: boolean;
    editing: boolean;
    draftAction: string;
    onEditStart: () => void;
    onEditChange: (value: string) => void;
    onEditSave: () => void;
    onEditCancel: () => void;
    onRemove: () => void;
    onMoveUp: () => void;
    onMoveDown: () => void;
}) {
    const { t } = useTranslation();
    const tone = stepTone(step.status);
    const color = tone === "err" ? "#dc2626" : tone === "ok" ? theme.node.text : tone === "run" ? theme.node.muted : theme.node.faint;
    const icon =
        step.status === "completed" ? (
            <CheckCircle2 className="size-3.5" />
        ) : step.status === "inProgress" ? (
            <LoaderCircle className="size-3.5 animate-spin" />
        ) : step.status === "failed" ? (
            <XCircle className="size-3.5" />
        ) : (
            <Circle className="size-3.5" />
        );
    const statusLabel = t(`agent.message.planCard.${step.status === "inProgress" ? "inProgress" : step.status}`);
    if (editing) {
        return (
            <div className="flex items-start gap-2 text-sm leading-5">
                <span className="mt-0.5 shrink-0" style={{ color }}>
                    {icon}
                </span>
                <div className="min-w-0 flex-1">
                    <Input
                        value={draftAction}
                        autoFocus
                        size="small"
                        placeholder={t("agent.message.planCard.editPlaceholder")}
                        style={{ borderColor: theme.node.stroke, background: "transparent", color: theme.node.text }}
                        onChange={(event) => onEditChange(event.target.value)}
                        onPressEnter={onEditSave}
                        onKeyDown={(event) => {
                            if (event.key === "Escape") onEditCancel();
                        }}
                    />
                    <div className="mt-1 flex gap-1">
                        <Button type="text" size="small" className="!h-6 !px-1.5 !text-[11px]" style={{ color: theme.node.text }} disabled={!draftAction.trim() || draftAction.trim() === step.action} onClick={onEditSave}>
                            {t("agent.message.planCard.save")}
                        </Button>
                        <Button type="text" size="small" className="!h-6 !px-1.5 !text-[11px]" style={{ color: theme.node.muted }} onClick={onEditCancel}>
                            {t("agent.message.planCard.cancel")}
                        </Button>
                    </div>
                </div>
            </div>
        );
    }
    return (
        <div className="flex items-start gap-2 text-sm leading-5">
            <span className="mt-0.5 shrink-0" style={{ color }}>
                {icon}
            </span>
            <div className="min-w-0 flex-1">
                <div className={step.status === "completed" ? "opacity-55" : step.status === "inProgress" ? "font-medium" : ""} style={{ color: step.status === "failed" ? "#dc2626" : step.status === "inProgress" ? theme.node.text : theme.node.muted }}>
                    <span className="mr-1.5 tabular-nums">{step.index}.</span>
                    {step.action}
                </div>
                {step.expectedOutput || step.estimatedPaidCalls > 0 || step.note ? (
                    <div className="mt-0.5 text-[11px] leading-4" style={{ color: theme.node.faint }}>
                        {step.expectedOutput ? <span>{t("agent.message.planCard.output", { output: step.expectedOutput })}</span> : null}
                        {step.expectedOutput && step.estimatedPaidCalls > 0 ? <span> · </span> : null}
                        {step.estimatedPaidCalls > 0 ? <span>{t("agent.message.planCard.paidCallsStep", { count: step.estimatedPaidCalls })}</span> : null}
                        {step.note ? (
                            <span className="block" style={{ color: step.status === "failed" ? "#dc2626" : undefined }}>
                                {step.note}
                            </span>
                        ) : null}
                    </div>
                ) : null}
            </div>
            <span className="mt-0.5 shrink-0 text-[11px]" style={{ color }}>
                {statusLabel}
            </span>
            {editable ? (
                <span className="mt-0.5 flex shrink-0 items-center">
                    <button
                        type="button"
                        title={t("agent.message.planCard.moveUp")}
                        aria-label={t("agent.message.planCard.moveUp")}
                        disabled={position === 0}
                        className="rounded p-0.5 hover:bg-black/5 disabled:opacity-30 dark:hover:bg-white/10"
                        style={{ color: theme.node.muted }}
                        onClick={onMoveUp}
                    >
                        <ChevronUp className="size-3.5" />
                    </button>
                    <button
                        type="button"
                        title={t("agent.message.planCard.moveDown")}
                        aria-label={t("agent.message.planCard.moveDown")}
                        disabled={position === total - 1}
                        className="rounded p-0.5 hover:bg-black/5 disabled:opacity-30 dark:hover:bg-white/10"
                        style={{ color: theme.node.muted }}
                        onClick={onMoveDown}
                    >
                        <ChevronDown className="size-3.5" />
                    </button>
                    <button
                        type="button"
                        title={t("agent.message.planCard.editStep")}
                        aria-label={t("agent.message.planCard.editStep")}
                        className="rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.muted }}
                        onClick={onEditStart}
                    >
                        <Pencil className="size-3.5" />
                    </button>
                    <button
                        type="button"
                        title={t("agent.message.planCard.deleteStep")}
                        aria-label={t("agent.message.planCard.deleteStep")}
                        className="rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.muted }}
                        onClick={onRemove}
                    >
                        <Trash2 className="size-3.5" />
                    </button>
                </span>
            ) : null}
        </div>
    );
}
