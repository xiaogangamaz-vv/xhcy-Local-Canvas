import { Button, Input, InputNumber, Select, Switch } from "antd";
import { Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { ACTION_PARAM_TYPES, ACTION_SLOT_ACCEPTS, type CustomAction, type CustomActionParam, type CustomActionSlot } from "@/lib/canvas/custom-actions";

type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];

/** 动作编辑器里的参数槽位与选区槽位定义区（泳道 C，从管理弹窗拆出保持弹窗体积）。 */
export function CustomActionParamsSlotsEditor({ draft, setDraft, theme }: { draft: CustomAction; setDraft: (next: CustomAction) => void; theme: Theme }) {
    const { t } = useTranslation();
    const patchParam = (index: number, param: CustomActionParam) => setDraft({ ...draft, params: draft.params.map((item, i) => (i === index ? param : item)) });
    const patchSlot = (index: number, slot: CustomActionSlot) => setDraft({ ...draft, slots: draft.slots.map((item, i) => (i === index ? slot : item)) });
    const sectionTitle = (text: string) => (
        <span className="text-xs font-medium" style={{ color: theme.node.text }}>
            {text}
        </span>
    );
    return (
        <>
            <div className="rounded-xl border px-3 py-2" style={{ borderColor: theme.node.stroke }}>
                <div className="mb-1.5 flex items-center gap-2">
                    {sectionTitle(t("canvas.customActions.paramsTitle", { defaultValue: "参数（步骤标题/提示词里用 {{key}} 占位）" }))}
                    <span className="flex-1" />
                    <Button type="text" size="small" icon={<Plus className="size-3.5" />} onClick={() => setDraft({ ...draft, params: [...draft.params, { key: `param${draft.params.length + 1}`, label: "", type: "text" }] })}>
                        {t("canvas.customActions.addParam", { defaultValue: "添加参数" })}
                    </Button>
                </div>
                {draft.params.map((param, index) => (
                    <div key={index} className="flex flex-wrap items-center gap-1.5 py-1">
                        <Input size="small" style={{ width: 110 }} value={param.key} placeholder="key" onChange={(event) => patchParam(index, { ...param, key: event.target.value })} />
                        <Input size="small" style={{ width: 120 }} value={param.label} placeholder={t("canvas.customActions.paramLabel", { defaultValue: "标签" })} onChange={(event) => patchParam(index, { ...param, label: event.target.value })} />
                        <Select
                            size="small"
                            style={{ width: 100 }}
                            value={param.type}
                            options={ACTION_PARAM_TYPES.map((type) => ({ value: type, label: t(`canvas.customActions.paramType.${type}`, { defaultValue: type }) }))}
                            onChange={(type) => patchParam(index, { ...param, type, options: type === "select" ? param.options || [] : undefined, defaultValue: undefined })}
                        />
                        {param.type === "select" ? (
                            <Input
                                size="small"
                                style={{ width: 220 }}
                                value={(param.options || []).join(",")}
                                placeholder={t("canvas.customActions.paramOptionsHint", { defaultValue: "选项，逗号分隔" })}
                                onChange={(event) => patchParam(index, { ...param, options: event.target.value.split(",").map((item) => item.trim()).filter(Boolean) })}
                            />
                        ) : null}
                        {param.type === "number" ? (
                            <span className="inline-flex items-center gap-1">
                                <InputNumber size="small" style={{ width: 84 }} value={param.min ?? null} placeholder={t("canvas.customActions.paramMin", { defaultValue: "最小" })} onChange={(value) => patchParam(index, { ...param, min: value ?? undefined })} />
                                <InputNumber size="small" style={{ width: 84 }} value={param.max ?? null} placeholder={t("canvas.customActions.paramMax", { defaultValue: "最大" })} onChange={(value) => patchParam(index, { ...param, max: value ?? undefined })} />
                            </span>
                        ) : null}
                        {param.type === "boolean" ? (
                            <Switch size="small" checked={param.defaultValue === true} onChange={(checked) => patchParam(index, { ...param, defaultValue: checked })} />
                        ) : param.type === "number" ? (
                            <InputNumber size="small" style={{ width: 100 }} value={typeof param.defaultValue === "number" ? param.defaultValue : null} placeholder={t("canvas.customActions.paramDefault", { defaultValue: "默认值" })} onChange={(value) => patchParam(index, { ...param, defaultValue: value ?? undefined })} />
                        ) : (
                            <Input size="small" style={{ width: 150 }} value={typeof param.defaultValue === "string" ? param.defaultValue : ""} placeholder={t("canvas.customActions.paramDefault", { defaultValue: "默认值" })} onChange={(event) => patchParam(index, { ...param, defaultValue: event.target.value || undefined })} />
                        )}
                        <span className="inline-flex items-center gap-1 text-xs" style={{ color: theme.node.muted }}>
                            <Switch size="small" checked={Boolean(param.required)} onChange={(checked) => patchParam(index, { ...param, required: checked || undefined })} />
                            {t("canvas.customActions.paramRequired", { defaultValue: "必填" })}
                        </span>
                        <Button type="text" size="small" danger icon={<Trash2 className="size-3.5" />} onClick={() => setDraft({ ...draft, params: draft.params.filter((_, i) => i !== index) })} />
                    </div>
                ))}
            </div>
            <div className="rounded-xl border px-3 py-2" style={{ borderColor: theme.node.stroke }}>
                <div className="mb-1.5 flex items-center gap-2">
                    {sectionTitle(t("canvas.customActions.slotsTitle", { defaultValue: "选区输入槽位（运行时按顺序匹配选区，超槽/类型不符拦截）" }))}
                    <span className="flex-1" />
                    <Button type="text" size="small" icon={<Plus className="size-3.5" />} onClick={() => setDraft({ ...draft, slots: [...draft.slots, { key: `slot${draft.slots.length + 1}`, name: "", accept: "image", maxCount: 1 }] })}>
                        {t("canvas.customActions.addSlot", { defaultValue: "添加槽位" })}
                    </Button>
                </div>
                {draft.slots.map((slot, index) => (
                    <div key={index} className="flex flex-wrap items-center gap-1.5 py-1">
                        <Input size="small" style={{ width: 110 }} value={slot.key} placeholder="key" onChange={(event) => patchSlot(index, { ...slot, key: event.target.value })} />
                        <Input size="small" style={{ width: 130 }} value={slot.name} placeholder={t("canvas.customActions.slotName", { defaultValue: "槽位名称" })} onChange={(event) => patchSlot(index, { ...slot, name: event.target.value })} />
                        <Select size="small" style={{ width: 100 }} value={slot.accept} options={ACTION_SLOT_ACCEPTS.map((accept) => ({ value: accept, label: t(`canvas.customActions.slotAccept.${accept}`, { defaultValue: accept }) }))} onChange={(accept) => patchSlot(index, { ...slot, accept })} />
                        <span className="inline-flex items-center gap-1 text-xs" style={{ color: theme.node.muted }}>
                            {t("canvas.customActions.slotMin", { defaultValue: "下限" })}
                            <InputNumber size="small" style={{ width: 64 }} min={0} value={slot.minCount ?? 1} onChange={(value) => patchSlot(index, { ...slot, minCount: value ?? undefined })} />
                            {t("canvas.customActions.slotMax", { defaultValue: "上限" })}
                            <InputNumber size="small" style={{ width: 64 }} min={1} value={slot.maxCount} onChange={(value) => patchSlot(index, { ...slot, maxCount: value ?? 1 })} />
                        </span>
                        <Button type="text" size="small" danger icon={<Trash2 className="size-3.5" />} onClick={() => setDraft({ ...draft, slots: draft.slots.filter((_, i) => i !== index) })} />
                    </div>
                ))}
            </div>
        </>
    );
}
