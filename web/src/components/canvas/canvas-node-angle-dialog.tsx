import { useEffect, useState } from "react";
import { Button, Modal, Segmented, Slider } from "antd";
import { RotateCcw, WandSparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ANGLE_PARAM_LIMITS, ANGLE_PRESETS, clampAngleParams, DEFAULT_ANGLE_PARAMS, isAnglePresetActive, type CanvasImageAngleParams } from "@/lib/canvas/angle-presets";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

import { SliderNumberInput } from "./slider-number-input";

// 类型定义已迁到 lib/canvas/angle-presets.ts（预设纯数据同处）；此处 re-export 保持既有 import 路径不变。
export type { CanvasImageAngleParams };

export function CanvasNodeAngleDialog({ dataUrl, open, onClose, onConfirm }: { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (params: CanvasImageAngleParams) => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [params, setParams] = useState(DEFAULT_ANGLE_PARAMS);

    useEffect(() => {
        if (open) setParams(DEFAULT_ANGLE_PARAMS);
    }, [dataUrl, open]);

    const update = <Key extends keyof CanvasImageAngleParams>(key: Key, value: CanvasImageAngleParams[Key]) => setParams((current) => clampAngleParams({ ...current, [key]: value }));

    return (
        <Modal title={null} open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={860} centered destroyOnHidden>
            <div className="space-y-5">
                <div>
                    <h2 className="text-xl font-semibold">{t("canvas.editors.angleTitle")}</h2>
                    <p className="mt-1 text-sm opacity-60">{t("canvas.editors.angleDescription")}</p>
                </div>
                <div className="space-y-2">
                    <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                        {t("canvas.angle.presets")}
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {ANGLE_PRESETS.map((preset) => {
                            const active = isAnglePresetActive(params, preset);
                            return (
                                <button
                                    key={preset.id}
                                    type="button"
                                    className="h-9 cursor-pointer rounded-full border px-3.5 text-sm transition hover:opacity-80"
                                    style={{
                                        background: active ? theme.toolbar.activeBg : "transparent",
                                        borderColor: active ? theme.node.text : theme.node.stroke,
                                        color: theme.node.text,
                                    }}
                                    onClick={() => setParams(clampAngleParams({ ...preset.params }))}
                                >
                                    {t(`canvas.angle.preset.${preset.id}`)}
                                </button>
                            );
                        })}
                    </div>
                    <p className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                        {t("canvas.angle.presetHint")}
                    </p>
                </div>
                <div className="grid gap-6 md:grid-cols-[minmax(260px,1fr)_360px]">
                    <div className="flex min-h-[300px] flex-col justify-between rounded-xl border p-4">
                        <div className="grid flex-1 place-items-center">
                            <div className="relative">
                                <img src={dataUrl} alt="" className="size-48 rounded-2xl object-cover shadow-2xl" draggable={false} style={{ transform: previewTransform(params) }} />
                                <div className="absolute -bottom-6 left-1/2 h-10 w-24 -translate-x-1/2 rounded-full border bg-black/20 backdrop-blur" />
                            </div>
                        </div>
                        <Button className="w-fit" icon={<RotateCcw className="size-4" />} onClick={() => setParams(DEFAULT_ANGLE_PARAMS)}>
                            {t("canvas.editors.reset")}
                        </Button>
                    </div>
                    <div className="space-y-6 py-2">
                        <AngleSlider
                            label={t("canvas.editors.horizontal")}
                            value={params.horizontalAngle}
                            min={ANGLE_PARAM_LIMITS.horizontalAngle.min}
                            max={ANGLE_PARAM_LIMITS.horizontalAngle.max}
                            step={1}
                            suffix="deg"
                            onChange={(value) => update("horizontalAngle", value)}
                        />
                        <AngleSlider label={t("canvas.editors.pitch")} value={params.pitchAngle} min={ANGLE_PARAM_LIMITS.pitchAngle.min} max={ANGLE_PARAM_LIMITS.pitchAngle.max} step={1} suffix="deg" onChange={(value) => update("pitchAngle", value)} />
                        <AngleSlider
                            label={t("canvas.editors.distance")}
                            value={params.cameraDistance}
                            min={ANGLE_PARAM_LIMITS.cameraDistance.min}
                            max={ANGLE_PARAM_LIMITS.cameraDistance.max}
                            step={0.1}
                            onChange={(value) => update("cameraDistance", value)}
                        />
                        <div className="grid grid-cols-[88px_1fr_72px] items-center gap-4">
                            <span className="font-medium opacity-75">{t("canvas.editors.lens")}</span>
                            <Segmented
                                className="w-fit"
                                value={params.wideAngle ? "wide" : "standard"}
                                options={[
                                    { label: t("canvas.editors.standard"), value: "standard" },
                                    { label: t("canvas.editors.wide"), value: "wide" },
                                ]}
                                onChange={(value) => update("wideAngle", value === "wide")}
                            />
                        </div>
                    </div>
                </div>
                <div className="flex justify-end">
                    <Button type="primary" size="large" icon={<WandSparkles className="size-4" />} onClick={() => onConfirm(clampAngleParams(params))}>
                        {t("canvas.editors.aiGenerate")}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}

function AngleSlider({ label, value, min, max, step, suffix = "", onChange }: { label: string; value: number; min: number; max: number; step: number; suffix?: string; onChange: (value: number) => void }) {
    return (
        <div className="grid grid-cols-[88px_1fr_72px] items-center gap-4">
            <span className="font-medium opacity-75">{label}</span>
            <Slider min={min} max={max} step={step} value={value} onChange={onChange} />
            <SliderNumberInput value={value} min={min} max={max} step={step} suffix={suffix || undefined} ariaLabel={label} className="w-[72px]" onCommit={onChange} />
        </div>
    );
}

function previewTransform(params: CanvasImageAngleParams) {
    const scale = 1.08 - params.cameraDistance * 0.035 + (params.wideAngle ? -0.08 : 0);
    // 预览只示意方向：环绕角折算系数沿用旧值，大角度（侧面/背面）时 rotateY 封顶避免图片翻面不可读。
    const rotateY = Math.max(-72, Math.min(72, params.horizontalAngle * -0.45));
    const rotateX = Math.max(-40, Math.min(40, params.pitchAngle * 0.35));
    return `perspective(520px) rotateY(${rotateY}deg) rotateX(${rotateX}deg) scale(${Math.max(0.72, Math.min(1.08, scale))})`;
}
