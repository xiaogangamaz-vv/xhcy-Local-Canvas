import { useEffect, useState } from "react";
import { App, Button, Input, InputNumber, Modal, Select, Switch } from "antd";
import { ChevronLeft, ChevronRight, CopyPlus, Play, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    defaultParamValues,
    executeCustomActionWithMaskFeed,
    needsRunDialog,
    pullOutOutputNode,
    useCustomActionStore,
    validateActionParams,
    validateSelectionSlots,
    type ActionParamValue,
    type CustomAction,
    type CustomActionRunResult,
} from "@/lib/canvas/custom-actions";
import { useEffectiveConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasPluginHost } from "@/types/canvas-plugin";

const OUTPUT_PAGE_SIZE = 5;

/**
 * 自定义动作运行对话框：有参数/槽位时先表单+校验（取消不执行），无参数动作打开即执行；
 * 执行后切结果面——多输出分页列表、主输出一键拉出独立节点、换动作对同一选区重跑。
 * 选区在打开时快照，重跑沿用快照（不被结果节点选中状态带偏）。
 */
export function CanvasCustomActionRunDialog({ action, host, initialSelectedIds, onClose }: { action: CustomAction | null; host: CanvasPluginHost; initialSelectedIds?: string[]; onClose: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { message } = App.useApp();
    const effectiveConfig = useEffectiveConfig();
    const allActions = useCustomActionStore((state) => state.actions);
    const [current, setCurrent] = useState<CustomAction | null>(null);
    const [selectionSnapshot, setSelectionSnapshot] = useState<string[]>([]);
    const [values, setValues] = useState<Record<string, ActionParamValue>>({});
    const [errors, setErrors] = useState<string[]>([]);
    const [result, setResult] = useState<CustomActionRunResult | null>(null);
    const [outputPage, setOutputPage] = useState(0);
    const [rerunId, setRerunId] = useState<string | undefined>(undefined);

    const run = async (target: CustomAction, selectedIds: string[], paramValues: Record<string, unknown>) => {
        const outcome = await executeCustomActionWithMaskFeed(host, target, { paramValues, selectedNodeIds: selectedIds, imageModel: effectiveConfig.imageModel || effectiveConfig.model });
        setResult(outcome);
        setOutputPage(0);
        if (!outcome.ok) setErrors(outcome.errors);
        else {
            setErrors([]);
            outcome.warnings.forEach((warning) => message.warning(warning));
        }
        return outcome;
    };

    useEffect(() => {
        if (!action) {
            setCurrent(null);
            setResult(null);
            return;
        }
        const snapshot = initialSelectedIds ?? host.getSelectedNodeIds();
        setCurrent(action);
        setSelectionSnapshot(snapshot);
        setValues(defaultParamValues(action));
        setErrors([]);
        setResult(null);
        setRerunId(undefined);
        // 无参数/槽位：保持一键直达，打开即执行并直接展示结果面。
        if (!needsRunDialog(action)) void run(action, snapshot, {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [action?.id]);

    // 不 memo：applyOps 后宿主 nodesRef 在重渲染时才更新，产出列表须读最新节点表。
    const slotCheck = current ? validateSelectionSlots(current, host.getNodes(), selectionSnapshot) : null;
    const nodesById = new Map(host.getNodes().map((node) => [node.id, node]));
    const outputs = result?.ok ? result.outputNodeIds : [];
    const pageCount = Math.max(1, Math.ceil(outputs.length / OUTPUT_PAGE_SIZE));
    const pageOutputs = outputs.slice(outputPage * OUTPUT_PAGE_SIZE, (outputPage + 1) * OUTPUT_PAGE_SIZE);

    if (!current) return null;

    const submit = () => {
        const check = validateActionParams(current, values);
        const slots = validateSelectionSlots(current, host.getNodes(), selectionSnapshot);
        const problems = [...(check.ok ? [] : check.errors), ...(slots.ok ? [] : slots.errors)];
        if (problems.length) {
            setErrors(problems);
            return;
        }
        void run(current, selectionSnapshot, values);
    };

    const startRerun = () => {
        const next = allActions.find((item) => item.id === rerunId);
        if (!next) {
            message.error(t("canvas.customActions.errors.actionGone", { defaultValue: "该自定义动作已被删除或未绑定，无法运行" }));
            return;
        }
        setCurrent(next);
        setValues(defaultParamValues(next));
        setErrors([]);
        setResult(null);
        setRerunId(undefined);
        if (!needsRunDialog(next)) void run(next, selectionSnapshot, {});
    };

    const pullOut = (nodeId: string) => {
        const outcome = pullOutOutputNode(host, nodeId);
        if (outcome.ok) message.success(t("canvas.customActions.pulledOut", { defaultValue: "已拉出独立节点并选中" }));
        else message.error(outcome.errors.join("；"));
    };

    const paramField = (param: CustomAction["params"][number]) => {
        const value = values[param.key];
        const set = (next: ActionParamValue | undefined) =>
            setValues((currentValues) => {
                const copy = { ...currentValues };
                if (next === undefined) delete copy[param.key];
                else copy[param.key] = next;
                return copy;
            });
        switch (param.type) {
            case "number":
                return <InputNumber size="small" style={{ width: 200 }} value={typeof value === "number" ? value : null} min={param.min} max={param.max} onChange={(next) => set(next ?? undefined)} />;
            case "boolean":
                return <Switch size="small" checked={value === true} onChange={(checked) => set(checked)} />;
            case "select":
                return <Select size="small" style={{ width: 220 }} value={typeof value === "string" ? value : undefined} options={(param.options || []).map((option) => ({ value: option, label: option }))} onChange={(next) => set(next)} />;
            default:
                return <Input size="small" style={{ width: 280 }} value={typeof value === "string" ? value : ""} onChange={(event) => set(event.target.value)} />;
        }
    };

    return (
        <Modal title={t("canvas.customActions.runTitle", { name: current.name, defaultValue: `运行动作「${current.name}」` })} open={Boolean(action)} onCancel={onClose} footer={null} centered width={640}>
            <div className="space-y-3">
                {!result ? (
                    <>
                        {current.slots.length ? (
                            <div className="space-y-1.5">
                                <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                    {t("canvas.customActions.slotInputTitle", { defaultValue: "选区输入（按槽位顺序依次匹配，每节点只归一个槽位）" })}
                                </div>
                                {current.slots.map((slot) => {
                                    const assigned = slotCheck?.assignments[slot.key] || [];
                                    const min = slot.minCount ?? 1;
                                    const ok = assigned.length >= min && assigned.length <= slot.maxCount;
                                    return (
                                        <div key={slot.key} className="flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
                                            <span className="font-medium">{slot.name}</span>
                                            <span style={{ color: theme.node.muted }}>
                                                {t(`canvas.customActions.slotAccept.${slot.accept}`, { defaultValue: slot.accept })} · {min}–{slot.maxCount}
                                            </span>
                                            <span className="min-w-0 flex-1 truncate" style={{ color: ok ? theme.node.muted : theme.error.strong }}>
                                                {assigned.length ? assigned.map((id) => nodesById.get(id)?.title || id).join("、") : t("canvas.customActions.slotUnmatched", { defaultValue: "未匹配到节点" })}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        ) : null}
                        {current.params.length ? (
                            <div className="space-y-2">
                                {current.params.map((param) => (
                                    <div key={param.key} className="flex items-center gap-2">
                                        <span className="w-28 shrink-0 truncate text-xs" style={{ color: theme.node.muted }} title={param.key}>
                                            {param.label}
                                            {param.required ? <span style={{ color: theme.error.strong }}> *</span> : null}
                                        </span>
                                        {paramField(param)}
                                        {param.type === "number" && (param.min !== undefined || param.max !== undefined) ? (
                                            <span className="text-xs" style={{ color: theme.node.muted }}>
                                                {param.min ?? "-∞"} – {param.max ?? "∞"}
                                            </span>
                                        ) : null}
                                    </div>
                                ))}
                            </div>
                        ) : null}
                        {errors.length ? (
                            <div className="space-y-1 rounded-lg border px-3 py-2 text-xs leading-5" role="alert" style={{ borderColor: `${theme.error.strong}55`, color: theme.error.strong }}>
                                {errors.map((error) => (
                                    <div key={error}>{error}</div>
                                ))}
                            </div>
                        ) : null}
                        <div className="flex items-center justify-end gap-2">
                            <Button size="small" onClick={onClose}>
                                {t("canvas.editors.cancel")}
                            </Button>
                            <Button size="small" type="primary" icon={<Play className="size-3.5" />} onClick={submit}>
                                {t("canvas.customActions.run")}
                            </Button>
                        </div>
                    </>
                ) : (
                    <>
                        <div className="text-sm" style={{ color: theme.node.text }}>
                            {result.ok
                                ? result.failures.length
                                    ? t("canvas.customActions.runPartial", { applied: result.applied, failed: result.failures.length, error: result.failures[0] })
                                    : t("canvas.customActions.runDone", { name: current.name, applied: result.applied })
                                : `${t("canvas.customActions.runFailed")}：${result.errors.join("；")}`}
                        </div>
                        {result.ok && result.warnings.length ? (
                            <div className="space-y-1 rounded-lg border px-3 py-2 text-xs leading-5" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                {result.warnings.map((warning) => (
                                    <div key={warning}>{warning}</div>
                                ))}
                            </div>
                        ) : null}
                        {result.ok && result.failures.length ? (
                            <div className="space-y-1 text-xs leading-5" style={{ color: theme.error.strong }}>
                                {result.failures.map((failure) => (
                                    <div key={failure}>{failure}</div>
                                ))}
                            </div>
                        ) : null}
                        <div className="space-y-1.5">
                            <div className="flex items-center gap-2">
                                <span className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                    {t("canvas.customActions.outputsTitle", { count: outputs.length, defaultValue: `产出节点（${outputs.length}）` })}
                                </span>
                                <span className="flex-1" />
                                {pageCount > 1 ? (
                                    <span className="inline-flex items-center gap-1 text-xs" style={{ color: theme.node.muted }}>
                                        <Button type="text" size="small" icon={<ChevronLeft className="size-3.5" />} disabled={outputPage === 0} onClick={() => setOutputPage(outputPage - 1)} />
                                        {outputPage + 1}/{pageCount}
                                        <Button type="text" size="small" icon={<ChevronRight className="size-3.5" />} disabled={outputPage >= pageCount - 1} onClick={() => setOutputPage(outputPage + 1)} />
                                    </span>
                                ) : null}
                            </div>
                            {outputs.length === 0 ? (
                                <div className="py-3 text-center text-xs" style={{ color: theme.node.muted }}>
                                    {t("canvas.customActions.outputsEmpty", { defaultValue: "本次运行没有新建节点" })}
                                </div>
                            ) : (
                                pageOutputs.map((nodeId, index) => {
                                    const node = nodesById.get(nodeId);
                                    const isPrimary = outputPage === 0 && index === 0;
                                    return (
                                        <div key={nodeId} className="flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
                                            <span className="min-w-0 flex-1 truncate">
                                                {node ? `${node.title || node.id} · ${node.type}` : t("canvas.customActions.outputGoneLabel", { id: nodeId, defaultValue: `节点已不存在（${nodeId}）` })}
                                                {isPrimary ? <span style={{ color: theme.node.muted }}> · {t("canvas.customActions.primaryOutput", { defaultValue: "主输出" })}</span> : null}
                                            </span>
                                            <Button type="text" size="small" icon={<CopyPlus className="size-3.5" />} disabled={!node} onClick={() => pullOut(nodeId)}>
                                                {t("canvas.customActions.pullOut", { defaultValue: "拉出独立节点" })}
                                            </Button>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <Select
                                size="small"
                                style={{ width: 220 }}
                                value={rerunId}
                                placeholder={t("canvas.customActions.rerunPlaceholder", { defaultValue: "换一个动作对同一选区重跑" })}
                                options={allActions.filter((item) => item.id !== current.id).map((item) => ({ value: item.id, label: item.name }))}
                                onChange={(value) => setRerunId(value)}
                            />
                            <Button size="small" icon={<RotateCcw className="size-3.5" />} disabled={!rerunId} onClick={startRerun}>
                                {t("canvas.customActions.rerun", { defaultValue: "重跑" })}
                            </Button>
                            <span className="flex-1" />
                            <Button size="small" type="primary" onClick={onClose}>
                                {t("canvas.customActions.done", { defaultValue: "完成" })}
                            </Button>
                        </div>
                    </>
                )}
            </div>
        </Modal>
    );
}
