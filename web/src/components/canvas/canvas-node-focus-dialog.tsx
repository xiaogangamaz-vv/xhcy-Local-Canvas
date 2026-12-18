import { useEffect, useRef, useState } from "react";
import { Button, Input, Modal, Segmented, Slider } from "antd";
import { Crosshair, Focus, WandSparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
    clampFocusEditParams,
    clampLensFocusParams,
    DEFAULT_FOCUS_EDIT_PARAMS,
    DEFAULT_LENS_FOCUS_PARAMS,
    type FocusEditParams,
    type LensFocusParams,
} from "@/lib/canvas/lane-a-image-tools";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

import { SliderNumberInput } from "./slider-number-input";

/**
 * 焦点编辑 / 镜头聚焦弹窗（泳道 A）：同一弹窗两种语义、两套参数——
 * 焦点编辑点选焦平面位置+清晰半径；镜头聚焦设主体椭圆宽高+背景虚化/暗角/主体提升。
 * 本地档零调用（宿主走 applyLocalFocusEdit/applyLocalLensFocus 落新节点），
 * AI 档走编辑渠道提示词重绘（计费，宿主编排）。本组件只收参数、不发请求。
 */
export type FocusDialogMode = "focus" | "lens";
export type FocusDialogConfirm =
    | { kind: "focus"; execution: "local" | "ai"; params: FocusEditParams }
    | { kind: "lens"; execution: "local" | "ai"; params: LensFocusParams; subject: string };

export function CanvasNodeFocusDialog({
    dataUrl,
    mode,
    open,
    onClose,
    onConfirm,
}: {
    dataUrl: string;
    mode: FocusDialogMode;
    open: boolean;
    onClose: () => void;
    onConfirm: (payload: FocusDialogConfirm) => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [execution, setExecution] = useState<"local" | "ai">("local");
    const [focus, setFocus] = useState<FocusEditParams>(DEFAULT_FOCUS_EDIT_PARAMS);
    const [lens, setLens] = useState<LensFocusParams>(DEFAULT_LENS_FOCUS_PARAMS);
    const [subject, setSubject] = useState("");
    const imageWrapRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        setExecution("local");
        setFocus(DEFAULT_FOCUS_EDIT_PARAMS);
        setLens(DEFAULT_LENS_FOCUS_PARAMS);
        setSubject("");
    }, [dataUrl, mode, open]);

    const pickPoint = (event: React.MouseEvent) => {
        const rect = imageWrapRef.current?.getBoundingClientRect();
        if (!rect || !rect.width || !rect.height) return;
        const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
        const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
        if (mode === "focus") setFocus((current) => clampFocusEditParams({ ...current, x, y }));
        else setLens((current) => clampLensFocusParams({ ...current, x, y }));
    };

    const point = mode === "focus" ? focus : lens;
    const confirm = () => {
        if (mode === "focus") onConfirm({ kind: "focus", execution, params: clampFocusEditParams(focus) });
        else onConfirm({ kind: "lens", execution, params: clampLensFocusParams(lens), subject: subject.trim() });
    };

    return (
        <Modal title={null} open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={860} centered destroyOnHidden>
            <div className="space-y-5">
                <div>
                    <h2 className="text-xl font-semibold">{t(mode === "focus" ? "canvas.laneA.focusTitle" : "canvas.laneA.lensTitle")}</h2>
                    <p className="mt-1 text-sm opacity-60">{t(mode === "focus" ? "canvas.laneA.focusDescription" : "canvas.laneA.lensDescription")}</p>
                </div>
                <div className="grid gap-6 md:grid-cols-[minmax(260px,1fr)_360px]">
                    <div className="space-y-2">
                        <div ref={imageWrapRef} className="relative cursor-crosshair overflow-hidden rounded-xl border" style={{ borderColor: theme.node.stroke }} onClick={pickPoint}>
                            <img src={dataUrl} alt="" className="block max-h-[420px] w-full object-contain" draggable={false} />
                            {mode === "focus" ? (
                                <div
                                    className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-dashed"
                                    style={{
                                        left: `${focus.x * 100}%`,
                                        top: `${focus.y * 100}%`,
                                        width: `${focus.radius * 200}%`,
                                        aspectRatio: "1",
                                        borderColor: theme.selection.stroke,
                                    }}
                                />
                            ) : (
                                <div
                                    className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-[50%] border-2 border-dashed"
                                    style={{
                                        left: `${lens.x * 100}%`,
                                        top: `${lens.y * 100}%`,
                                        width: `${lens.subjectWidth * 100}%`,
                                        height: `${lens.subjectHeight * 100}%`,
                                        borderColor: theme.selection.stroke,
                                    }}
                                />
                            )}
                            <div className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%`, color: theme.selection.stroke }}>
                                {mode === "focus" ? <Crosshair className="size-5" /> : <Focus className="size-5" />}
                            </div>
                        </div>
                        <p className="text-xs" style={{ color: theme.node.muted }}>
                            {t("canvas.laneA.clickToPick")}
                        </p>
                    </div>
                    <div className="space-y-5 py-1">
                        <Segmented
                            block
                            value={execution}
                            options={[
                                { label: t("canvas.laneA.modeLocal"), value: "local" },
                                { label: t("canvas.laneA.modeAi"), value: "ai" },
                            ]}
                            onChange={(value) => setExecution(value as "local" | "ai")}
                        />
                        {mode === "focus" ? (
                            <>
                                <FocusSlider label={t("canvas.laneA.radius")} value={Math.round(focus.radius * 100)} min={5} max={90} suffix="%" onChange={(value) => setFocus((c) => clampFocusEditParams({ ...c, radius: value / 100 }))} />
                                <FocusSlider label={t("canvas.laneA.blur")} value={focus.blur} min={0} max={40} suffix="px" onChange={(value) => setFocus((c) => clampFocusEditParams({ ...c, blur: value }))} />
                                <FocusSlider label={t("canvas.laneA.feather")} value={Math.round(focus.feather * 100)} min={0} max={100} suffix="%" onChange={(value) => setFocus((c) => clampFocusEditParams({ ...c, feather: value / 100 }))} />
                            </>
                        ) : (
                            <>
                                <FocusSlider label={t("canvas.laneA.subjectWidth")} value={Math.round(lens.subjectWidth * 100)} min={10} max={100} suffix="%" onChange={(value) => setLens((c) => clampLensFocusParams({ ...c, subjectWidth: value / 100 }))} />
                                <FocusSlider label={t("canvas.laneA.subjectHeight")} value={Math.round(lens.subjectHeight * 100)} min={10} max={100} suffix="%" onChange={(value) => setLens((c) => clampLensFocusParams({ ...c, subjectHeight: value / 100 }))} />
                                <FocusSlider label={t("canvas.laneA.backgroundBlur")} value={lens.backgroundBlur} min={0} max={40} suffix="px" onChange={(value) => setLens((c) => clampLensFocusParams({ ...c, backgroundBlur: value }))} />
                                <FocusSlider label={t("canvas.laneA.vignette")} value={Math.round(lens.vignette * 100)} min={0} max={100} suffix="%" onChange={(value) => setLens((c) => clampLensFocusParams({ ...c, vignette: value / 100 }))} />
                                <FocusSlider label={t("canvas.laneA.subjectPop")} value={Math.round(lens.subjectPop * 100)} min={0} max={100} suffix="%" onChange={(value) => setLens((c) => clampLensFocusParams({ ...c, subjectPop: value / 100 }))} />
                                {execution === "ai" ? (
                                    <div className="space-y-1.5">
                                        <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                            {t("canvas.laneA.subjectName")}
                                        </div>
                                        <Input value={subject} placeholder={t("canvas.laneA.subjectNamePlaceholder")} onChange={(event) => setSubject(event.target.value)} />
                                    </div>
                                ) : null}
                            </>
                        )}
                        {execution === "local" ? (
                            <p className="text-xs" style={{ color: theme.node.muted, opacity: 0.85 }}>
                                {t("canvas.laneA.localBoundary")}
                            </p>
                        ) : null}
                    </div>
                </div>
                <div className="flex justify-end gap-2">
                    <Button size="large" onClick={onClose}>
                        {t("common.cancel")}
                    </Button>
                    <Button type="primary" size="large" icon={<WandSparkles className="size-4" />} onClick={confirm}>
                        {t(execution === "local" ? "canvas.laneA.applyLocal" : "canvas.laneA.applyAi")}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}

function FocusSlider({ label, value, min, max, suffix, onChange }: { label: string; value: number; min: number; max: number; suffix: string; onChange: (value: number) => void }) {
    return (
        <div className="grid grid-cols-[88px_1fr_72px] items-center gap-4">
            <span className="font-medium opacity-75">{label}</span>
            <Slider min={min} max={max} step={1} value={value} onChange={onChange} />
            <SliderNumberInput value={value} min={min} max={max} step={1} suffix={suffix} ariaLabel={label} className="w-[72px]" onCommit={onChange} />
        </div>
    );
}
