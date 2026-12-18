import { useEffect, useMemo, useState } from "react";
import { Button, Input, Modal, Segmented } from "antd";
import { WandSparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { buildImagePresetPrompt, getImagePreset, IMAGE_PRESETS, imagePresetDefaultValues, missingImagePresetFields, type ImagePresetField, type ImagePresetId, type ImagePresetValues } from "@/lib/canvas/image-presets";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

/**
 * 图片预设弹窗（人像 / 情绪 / 打光 / 补齐画面 / 改文字 / 元素编辑）：
 * 选预设 → 填字段 → 预览组装好的提示词 → 确认才回调 onConfirm(presetId, prompt)。
 * 本组件不自动生成、不发请求；集成方拿到 prompt 后沿 image-tools.ts 的 requestEdit
 * 编排把原图作参考图发出。元素编辑若要带标记定位，集成方需把蒙版弹窗产出的
 * 蓝色半透明标注图作第二张参考图（约定见 lib/canvas/image-presets.ts），
 * 不带标注时提示词已含按文字描述定位的降级句。
 */
export type CanvasImagePresetDialogProps = {
    dataUrl: string;
    open: boolean;
    onClose: () => void;
    onConfirm: (presetId: ImagePresetId, prompt: string, values: ImagePresetValues) => void;
    initialPresetId?: ImagePresetId;
};

export function CanvasImagePresetDialog({ dataUrl, open, onClose, onConfirm, initialPresetId }: CanvasImagePresetDialogProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [presetId, setPresetId] = useState<ImagePresetId>(initialPresetId || "portrait");
    const [values, setValues] = useState<ImagePresetValues>({});

    useEffect(() => {
        if (!open) return;
        const initial = initialPresetId || "portrait";
        setPresetId(initial);
        setValues(imagePresetDefaultValues(initial));
    }, [dataUrl, initialPresetId, open]);

    const preset = getImagePreset(presetId);
    const prompt = useMemo(() => buildImagePresetPrompt(presetId, values), [presetId, values]);
    const missing = missingImagePresetFields(presetId, values);

    const selectPreset = (id: ImagePresetId) => {
        setPresetId(id);
        setValues(imagePresetDefaultValues(id));
    };

    return (
        <Modal title={null} open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={860} centered destroyOnHidden>
            <div className="space-y-5">
                <div>
                    <h2 className="text-xl font-semibold">{t("canvas.imagePresets.title")}</h2>
                    <p className="mt-1 text-sm opacity-60">{t("canvas.imagePresets.description")}</p>
                </div>
                <div className="grid gap-6 md:grid-cols-[minmax(240px,1fr)_400px]">
                    <div className="space-y-3">
                        <div className="grid place-items-center rounded-xl border p-4" style={{ borderColor: theme.node.stroke }}>
                            <img src={dataUrl} alt="" className="max-h-64 rounded-xl object-contain" draggable={false} />
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                            {IMAGE_PRESETS.map((item) => {
                                const active = item.id === presetId;
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        className="h-10 cursor-pointer rounded-full border px-2 text-sm transition hover:opacity-80"
                                        style={{
                                            background: active ? theme.toolbar.activeBg : "transparent",
                                            borderColor: active ? theme.node.text : theme.node.stroke,
                                            color: theme.node.text,
                                        }}
                                        onClick={() => selectPreset(item.id)}
                                    >
                                        {t(`canvas.imagePresets.preset.${item.id}.name`)}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                    <div className="space-y-4">
                        <div className="space-y-1">
                            <div className="font-medium">{t(`canvas.imagePresets.preset.${presetId}.name`)}</div>
                            <p className="text-sm" style={{ color: theme.node.muted }}>
                                {t(`canvas.imagePresets.preset.${presetId}.description`)}
                            </p>
                            <p className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                                {t(`canvas.imagePresets.preset.${presetId}.boundary`)}
                            </p>
                            {presetId === "relight" ? (
                                <p className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                                    {t("canvas.laneA.relightNote")}
                                </p>
                            ) : null}
                        </div>
                        {preset.fields.map((field) => (
                            <PresetFieldInput key={field.key} field={field} value={values[field.key] || ""} theme={theme} onChange={(value) => setValues((current) => ({ ...current, [field.key]: value }))} />
                        ))}
                        <div className="space-y-1.5">
                            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                {t("canvas.imagePresets.promptPreview")}
                            </div>
                            <div className="max-h-32 overflow-y-auto rounded-xl border p-3 text-xs leading-relaxed" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                {prompt}
                            </div>
                        </div>
                        {missing.length ? (
                            <p className="text-xs" style={{ color: theme.node.muted }}>
                                {t("canvas.imagePresets.missingRequired", { fields: missing.map((key) => t(`canvas.imagePresets.field.${key}`)).join("、") })}
                            </p>
                        ) : null}
                    </div>
                </div>
                <div className="flex justify-end gap-2">
                    <Button size="large" onClick={onClose}>
                        {t("common.cancel")}
                    </Button>
                    {presetId === "elementEdit" ? (
                        <div className="text-xs" style={{ color: theme.node.muted }}>
                            {t("canvas.imagePresets.elementChainHint", { defaultValue: "确认后先尝试图层分离候选链（额外一次计费调用）定位目标图层；失败或未命中将回退提示词预设，并明示非真分割。" })}
                        </div>
                    ) : null}
                    <Button type="primary" size="large" icon={<WandSparkles className="size-4" />} disabled={missing.length > 0} onClick={() => onConfirm(presetId, prompt, values)}>
                        {t("canvas.imagePresets.confirm")}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}

function PresetFieldInput({ field, value, theme, onChange }: { field: ImagePresetField; value: string; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; onChange: (value: string) => void }) {
    const { t } = useTranslation();
    return (
        <div className="space-y-1.5">
            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                {t(`canvas.imagePresets.field.${field.key}`)}
                {field.required ? " *" : ""}
            </div>
            {field.kind === "select" ? (
                <Segmented block value={value || field.options?.[0]} options={(field.options || []).map((option) => ({ label: t(`canvas.imagePresets.option.${option}`), value: option }))} onChange={(next) => onChange(String(next))} />
            ) : (
                <Input value={value} placeholder={t(`canvas.imagePresets.placeholder.${field.key}`)} onChange={(event) => onChange(event.target.value)} />
            )}
        </div>
    );
}
