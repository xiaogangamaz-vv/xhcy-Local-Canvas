import { useEffect, useMemo, useState, type ReactNode } from "react";
import { App, Button, Input, InputNumber, Modal, Popconfirm, Select } from "antd";
import { ArrowDown, ArrowUp, Play, Plus, Trash2, Zap } from "lucide-react";
import { nanoid } from "nanoid";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { ACTION_ALIGN_VALUES, ACTION_MODE_VALUES, executeCustomAction, sanitizeCustomAction, useCustomActionStore, type ActionEndpoint, type CustomAction, type CustomActionStep } from "@/lib/canvas/custom-actions";
import { listNodeDefinitions } from "@/lib/canvas/node-registry";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasPluginHost } from "@/types/canvas-plugin";

const STEP_TYPES: CustomActionStep["type"][] = ["add_node", "connect_nodes", "delete_node", "align_nodes", "distribute_nodes", "select_nodes", "run_generation"];

function defaultStep(type: CustomActionStep["type"]): CustomActionStep {
    switch (type) {
        case "add_node":
            return { type, nodeType: "text", offsetX: 0, offsetY: 0 };
        case "connect_nodes":
            return { type, from: { kind: "selection" }, to: { kind: "selection" } };
        case "delete_node":
            return { type, target: { kind: "selection" } };
        case "align_nodes":
            return { type, targets: [{ kind: "selection" }], align: "left" };
        case "distribute_nodes":
            return { type, targets: [{ kind: "selection" }], direction: "horizontal" };
        case "select_nodes":
            return { type, targets: [{ kind: "selection" }] };
        case "run_generation":
            return { type, target: { kind: "selection" } };
    }
}

export function CanvasCustomActionsModal({ open, onClose, host }: { open: boolean; onClose: () => void; host: CanvasPluginHost }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { message } = App.useApp();
    const actions = useCustomActionStore((state) => state.actions);
    const corrupt = useCustomActionStore((state) => state.corrupt);
    const upsert = useCustomActionStore((state) => state.upsert);
    const remove = useCustomActionStore((state) => state.remove);
    const [draft, setDraft] = useState<CustomAction | null>(null);

    useEffect(() => {
        if (open) void useCustomActionStore.getState().load();
    }, [open ]);

    const nodeTypeOptions = useMemo(() => listNodeDefinitions().map((definition) => ({ value: definition.type, label: `${definition.title} · ${definition.type}` })), [open ]);
    const canvasNodeOptions = useMemo(() => host.getNodes().map((node) => ({ value: node.id, label: `${node.title || node.id} · ${node.type}` })), [open, host ]);

    const runAction = (action: CustomAction) => {
        const result = executeCustomAction(host, action);
        if ("errors" in result) {
            message.error(`${t("canvas.customActions.runFailed")}：${result.errors.join("；")}`);
            return;
        }
        if (result.failures.length) message.warning(t("canvas.customActions.runPartial", { applied: result.applied, failed: result.failures.length, error: result.failures[0] }));
        else message.success(t("canvas.customActions.runDone", { name: action.name, applied: result.applied }));
    };

    const startNew = () => setDraft({ id: nanoid(), name: "", steps: [defaultStep("add_node")], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    const startEdit = (action: CustomAction) => setDraft(JSON.parse(JSON.stringify(action)) as CustomAction);

    const saveDraft = () => {
        if (!draft) return;
        const clean = sanitizeCustomAction({ ...draft, name: draft.name.trim() });
        if (!clean) {
            message.error(t("canvas.customActions.invalidDraft"));
            return;
        }
        upsert({ ...clean, updatedAt: new Date().toISOString() });
        setDraft(null);
        message.success(t("canvas.customActions.saved"));
    };

    const patchStep = (index: number, step: CustomActionStep) => setDraft((current) => (current ? { ...current, steps: current.steps.map((item, i) => (i === index ? step : item)) } : current));
    const moveStep = (index: number, delta: number) =>
        setDraft((current) => {
            if (!current) return current;
            const target = index + delta;
            if (target < 0 || target >= current.steps.length) return current;
            const steps = [...current.steps];
            [steps[index], steps[target]] = [steps[target], steps[index]];
            return { ...current, steps };
        });

    // Refs available to a step = refs declared by add_node steps before it in the same action.
    const refsBefore = (index: number): string[] => (draft ? draft.steps.slice(0, index).flatMap((step) => (step.type === "add_node" && step.ref ? [step.ref] : [])) : []);

    const endpointEditor = (value: ActionEndpoint, onChange: (next: ActionEndpoint) => void, refOptions: string[]) => (
        <span className="inline-flex flex-wrap items-center gap-1.5">
            <Select
                size="small"
                value={value.kind}
                style={{ width: 118 }}
                options={[
                    { value: "selection", label: t("canvas.customActions.endpoint.selection") },
                    { value: "node", label: t("canvas.customActions.endpoint.node") },
                    { value: "ref", label: t("canvas.customActions.endpoint.ref") },
                ]}
                onChange={(kind) => onChange(kind === "ref" ? { kind: "ref", ref: refOptions[0] || "" } : kind === "node" ? { kind: "node", nodeId: canvasNodeOptions[0]?.value || "" } : { kind: "selection" })}
            />
            {value.kind === "ref" ? (
                <Select size="small" value={value.ref || undefined} style={{ width: 150 }} placeholder={t("canvas.customActions.endpoint.refPlaceholder")} options={refOptions.map((ref) => ({ value: ref, label: ref }))} onChange={(ref) => onChange({ kind: "ref", ref })} />
            ) : null}
            {value.kind === "node" ? <Select size="small" value={value.nodeId || undefined} style={{ width: 220 }} placeholder={t("canvas.customActions.endpoint.nodePlaceholder")} options={canvasNodeOptions} onChange={(nodeId) => onChange({ kind: "node", nodeId })} /> : null}
        </span>
    );

    const endpointListEditor = (values: ActionEndpoint[], onChange: (next: ActionEndpoint[]) => void, refOptions: string[]) => (
        <span className="inline-flex flex-col gap-1.5">
            {values.map((endpoint, i) => (
                <span key={i} className="inline-flex items-center gap-1.5">
                    {endpointEditor(endpoint, (next) => onChange(values.map((item, j) => (j === i ? next : item))), refOptions)}
                    {values.length > 1 ? (
                        <Button type="text" size="small" danger icon={<Trash2 className="size-3.5" />} onClick={() => onChange(values.filter((_, j) => j !== i))} />
                    ) : null}
                </span>
            ))}
            <Button type="text" size="small" icon={<Plus className="size-3.5" />} onClick={() => onChange([...values, { kind: "selection" }])}>
                {t("canvas.customActions.addTarget")}
            </Button>
        </span>
    );

    const stepEditor = (step: CustomActionStep, index: number) => {
        const refOptions = refsBefore(index);
        const fieldLabel = (text: string) => <span className="w-14 shrink-0 text-xs" style={{ color: theme.node.muted }}>{text}</span>;
        const row = (label: string, control: ReactNode) => (
            <div className="flex items-center gap-2 py-0.5">
                {fieldLabel(label)}
                {control}
            </div>
        );
        switch (step.type) {
            case "add_node":
                return (
                    <>
                        {row(t("canvas.customActions.fields.nodeType"), <Select size="small" value={step.nodeType} style={{ width: 260 }} options={nodeTypeOptions} onChange={(nodeType) => patchStep(index, { ...step, nodeType })} />)}
                        {row(t("canvas.customActions.fields.title"), <Input size="small" value={step.title || ""} style={{ width: 260 }} onChange={(event) => patchStep(index, { ...step, title: event.target.value })} />)}
                        {row(t("canvas.customActions.fields.ref"), <Input size="small" value={step.ref || ""} style={{ width: 160 }} placeholder={t("canvas.customActions.fields.refHint")} onChange={(event) => patchStep(index, { ...step, ref: event.target.value })} />)}
                        {row(t("canvas.customActions.fields.prompt"), <Input size="small" value={step.prompt || ""} style={{ width: 360 }} onChange={(event) => patchStep(index, { ...step, prompt: event.target.value })} />)}
                        {row(
                            t("canvas.customActions.fields.offset"),
                            <span className="inline-flex items-center gap-1.5">
                                <InputNumber size="small" value={step.offsetX} onChange={(value) => patchStep(index, { ...step, offsetX: value ?? 0 })} />
                                <InputNumber size="small" value={step.offsetY} onChange={(value) => patchStep(index, { ...step, offsetY: value ?? 0 })} />
                            </span>,
                        )}
                    </>
                );
            case "connect_nodes":
                return (
                    <>
                        {row(t("canvas.customActions.fields.from"), endpointEditor(step.from, (from) => patchStep(index, { ...step, from }), refOptions))}
                        {row(t("canvas.customActions.fields.to"), endpointEditor(step.to, (to) => patchStep(index, { ...step, to }), refOptions))}
                    </>
                );
            case "delete_node":
                return row(t("canvas.customActions.fields.target"), endpointEditor(step.target, (target) => patchStep(index, { ...step, target }), refOptions));
            case "align_nodes":
                return (
                    <>
                        {row(t("canvas.customActions.fields.align"), <Select size="small" value={step.align} style={{ width: 140 }} options={ACTION_ALIGN_VALUES.map((value) => ({ value, label: t(`canvas.customActions.align.${value}`) }))} onChange={(align) => patchStep(index, { ...step, align })} />)}
                        {row(t("canvas.customActions.fields.targets"), endpointListEditor(step.targets, (targets) => patchStep(index, { ...step, targets }), refOptions))}
                    </>
                );
            case "distribute_nodes":
                return (
                    <>
                        {row(t("canvas.customActions.fields.direction"), <Select size="small" value={step.direction} style={{ width: 140 }} options={[{ value: "horizontal", label: t("canvas.customActions.direction.horizontal") }, { value: "vertical", label: t("canvas.customActions.direction.vertical") }]} onChange={(direction) => patchStep(index, { ...step, direction })} />)}
                        {row(t("canvas.customActions.fields.targets"), endpointListEditor(step.targets, (targets) => patchStep(index, { ...step, targets }), refOptions))}
                    </>
                );
            case "select_nodes":
                return row(t("canvas.customActions.fields.targets"), endpointListEditor(step.targets, (targets) => patchStep(index, { ...step, targets }), refOptions));
            case "run_generation":
                return (
                    <>
                        {row(t("canvas.customActions.fields.target"), endpointEditor(step.target, (target) => patchStep(index, { ...step, target }), refOptions))}
                        {row(t("canvas.customActions.fields.mode"), <Select size="small" value={step.mode} allowClear style={{ width: 140 }} options={ACTION_MODE_VALUES.map((value) => ({ value, label: t(`canvas.customActions.mode.${value}`) }))} onChange={(mode) => patchStep(index, { ...step, mode })} />)}
                        {row(t("canvas.customActions.fields.prompt"), <Input size="small" value={step.prompt || ""} style={{ width: 360 }} onChange={(event) => patchStep(index, { ...step, prompt: event.target.value })} />)}
                    </>
                );
        }
    };

    return (
        <Modal title={t("canvas.customActions.title")} open={open} onCancel={onClose} footer={null} centered width={880}>
            {corrupt ? (
                <div className="rounded-lg border px-3 py-2 text-xs leading-5" style={{ borderColor: `${theme.error.strong}55`, color: theme.error.strong }}>
                    {t("canvas.customActions.corrupt")}
                </div>
            ) : draft ? (
                <div className="space-y-3">
                    <div className="flex items-center gap-2">
                        <span className="text-xs" style={{ color: theme.node.muted }}>
                            {t("canvas.customActions.name")}
                        </span>
                        <Input value={draft.name} style={{ width: 280 }} maxLength={64} placeholder={t("canvas.customActions.namePlaceholder")} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                    </div>
                    <div className="thin-scrollbar max-h-[52vh] space-y-2 overflow-auto">
                        {draft.steps.map((step, index) => (
                            <div key={index} className="rounded-xl border px-3 py-2" style={{ borderColor: theme.node.stroke, background: theme.node.fill }}>
                                <div className="mb-1 flex items-center gap-2">
                                    <Select
                                        size="small"
                                        value={step.type}
                                        style={{ width: 150 }}
                                        options={STEP_TYPES.map((type) => ({ value: type, label: t(`canvas.customActions.stepTypes.${type}`) }))}
                                        onChange={(type) => patchStep(index, defaultStep(type))}
                                    />
                                    <span className="flex-1" />
                                    <Button type="text" size="small" icon={<ArrowUp className="size-3.5" />} disabled={index === 0} onClick={() => moveStep(index, -1)} />
                                    <Button type="text" size="small" icon={<ArrowDown className="size-3.5" />} disabled={index === draft.steps.length - 1} onClick={() => moveStep(index, 1)} />
                                    <Button type="text" size="small" danger icon={<Trash2 className="size-3.5" />} disabled={draft.steps.length <= 1} onClick={() => setDraft({ ...draft, steps: draft.steps.filter((_, i) => i !== index) })} />
                                </div>
                                {stepEditor(step, index)}
                            </div>
                        ))}
                    </div>
                    <div className="flex items-center gap-2">
                        <Button size="small" icon={<Plus className="size-3.5" />} onClick={() => setDraft({ ...draft, steps: [...draft.steps, defaultStep("connect_nodes")] })}>
                            {t("canvas.customActions.addStep")}
                        </Button>
                        <span className="flex-1" />
                        <Button size="small" onClick={() => setDraft(null)}>
                            {t("canvas.editors.cancel")}
                        </Button>
                        <Button size="small" type="primary" onClick={saveDraft}>
                            {t("canvas.customActions.save")}
                        </Button>
                    </div>
                    <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                        {t("canvas.customActions.anchorHint")}
                    </div>
                </div>
            ) : (
                <div className="space-y-2">
                    <div className="flex items-center justify-between">
                        <div className="text-xs" style={{ color: theme.node.muted }}>
                            {t("canvas.customActions.description")}
                        </div>
                        <Button type="primary" size="small" icon={<Plus className="size-4" />} onClick={startNew}>
                            {t("canvas.customActions.create")}
                        </Button>
                    </div>
                    <div className="thin-scrollbar max-h-[52vh] space-y-2 overflow-auto">
                        {actions.length === 0 ? (
                            <div className="py-10 text-center text-sm" style={{ color: theme.node.muted }}>
                                {t("canvas.customActions.empty")}
                            </div>
                        ) : (
                            actions.map((action) => (
                                <div key={action.id} className="flex items-center gap-3 rounded-xl border px-3 py-2.5" style={{ borderColor: theme.node.stroke, background: theme.node.fill }}>
                                    <span className="grid size-9 shrink-0 place-items-center rounded-lg text-base" style={{ background: theme.toolbar.activeBg, color: theme.node.muted }}>
                                        <Zap className="size-4" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="truncate text-sm font-medium" style={{ color: theme.node.text }}>
                                            {action.name}
                                        </div>
                                        <div className="mt-0.5 text-xs" style={{ color: theme.node.muted }}>
                                            {t("canvas.customActions.stepCount", { count: action.steps.length })}
                                        </div>
                                    </div>
                                    <Button type="text" size="small" icon={<Play className="size-4" />} title={t("canvas.customActions.run")} onClick={() => runAction(action)} />
                                    <Button type="text" size="small" onClick={() => startEdit(action)}>
                                        {t("canvas.customActions.edit")}
                                    </Button>
                                    <Popconfirm title={t("canvas.customActions.deleteTitle")} okText={t("canvas.customActions.delete")} cancelText={t("canvas.editors.cancel")} onConfirm={() => remove(action.id)}>
                                        <Button type="text" size="small" danger icon={<Trash2 className="size-4" />} title={t("canvas.customActions.delete")} />
                                    </Popconfirm>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            )}
        </Modal>
    );
}
