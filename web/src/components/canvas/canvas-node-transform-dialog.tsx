import { useEffect, useState } from "react";
import { Button, Modal, Slider } from "antd";
import { Check, FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { readImageMeta } from "@/lib/image-utils";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { SliderNumberInput } from "@/components/canvas/slider-number-input";
import {
    IDENTITY_TRANSFORM,
    normalizeTransform,
    rotateTransformBy,
    rotatedBounds,
    transformDrawParams,
    transformPreviewCss,
    type ImageTransformParams,
} from "@/lib/canvas/image-transform";

export type CanvasImageTransformResult = { width: number; height: number };

export function CanvasNodeTransformDialog({
    dataUrl,
    open,
    onClose,
    onConfirm,
}: {
    dataUrl: string;
    open: boolean;
    onClose: () => void;
    onConfirm: (dataUrl: string, size: CanvasImageTransformResult) => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [image, setImage] = useState<{ width: number; height: number } | null>(null);
    const [params, setParams] = useState<ImageTransformParams>(IDENTITY_TRANSFORM);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const output = image ? rotatedBounds(image.width, image.height, params.angle) : null;

    useEffect(() => {
        if (!open) return;
        setParams(IDENTITY_TRANSFORM);
        setError("");
        setBusy(false);
        void readImageMeta(dataUrl).then(setImage);
    }, [dataUrl, open]);

    const submit = async () => {
        if (!image) return;
        setBusy(true);
        setError("");
        try {
            const source = await loadImage(dataUrl);
            const draw = transformDrawParams(image.width, image.height, params);
            const canvas = document.createElement("canvas");
            canvas.width = draw.outputWidth;
            canvas.height = draw.outputHeight;
            const context = canvas.getContext("2d");
            if (!context) throw new Error(t("canvas.transform.exportFailed"));
            // 透明底：不填背景，任意角度旋转的四角留空；与预览同序 rotate→scale。
            context.translate(draw.translateX, draw.translateY);
            context.rotate(draw.rotationRad);
            context.scale(draw.scaleX, draw.scaleY);
            context.drawImage(source, draw.drawX, draw.drawY, image.width, image.height);
            onConfirm(canvas.toDataURL("image/png"), { width: draw.outputWidth, height: draw.outputHeight });
        } catch (submitError) {
            setError(submitError instanceof Error ? submitError.message : String(submitError));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal title={null} open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={860} centered destroyOnHidden transitionName="" maskTransitionName="">
            <div className="grid gap-5 lg:grid-cols-[minmax(320px,1fr)_300px]" data-canvas-no-zoom>
                <div className="flex min-h-[380px] items-center justify-center rounded-xl border border-black/10 p-4 dark:border-white/10" >
                    {image && output ? (
                        <div
                            className="relative overflow-hidden rounded-lg border border-dashed"
                            style={{
                                borderColor: theme.node.stroke,
                                aspectRatio: `${output.width} / ${output.height}`,
                                width: `min(100%, ${Math.round(420 * (output.width / output.height))}px)`,
                                maxHeight: 420,
                                background: `repeating-conic-gradient(${theme.node.fill} 0% 25%, ${theme.node.panel} 0% 50%) 0 0 / 20px 20px`,
                            }}
                        >
                            <img
                                src={dataUrl}
                                alt=""
                                draggable={false}
                                className="absolute left-1/2 top-1/2 block max-w-none object-contain"
                                style={{
                                    width: `${(image.width / output.width) * 100}%`,
                                    height: `${(image.height / output.height) * 100}%`,
                                    transform: `translate(-50%, -50%) ${transformPreviewCss(params)}`,
                                }}
                            />
                        </div>
                    ) : (
                        <span className="text-sm opacity-60">{t("canvas.transform.loading")}</span>
                    )}
                </div>

                <div className="flex min-h-[380px] flex-col gap-5">
                    <div>
                        <h2 className="text-xl font-semibold">{t("canvas.transform.title")}</h2>
                        <div className="mt-2 text-sm opacity-60">
                            {image && output
                                ? t("canvas.transform.size", { width: image.width, height: image.height, outputWidth: output.width, outputHeight: output.height })
                                : t("canvas.transform.loading")}
                        </div>
                        <div className="mt-2 text-xs leading-5 opacity-55">{t("canvas.transform.hint")}</div>
                    </div>

                    <div className="space-y-2">
                        <div className="flex items-center justify-between text-sm">
                            <span className="font-medium opacity-75">{t("canvas.transform.angle")}</span>
                            <SliderNumberInput
                                value={params.angle}
                                min={-180}
                                max={180}
                                step={1}
                                suffix="°"
                                ariaLabel={t("canvas.transform.angle")}
                                onCommit={(angle) => setParams((current) => normalizeTransform({ ...current, angle }))}
                            />
                        </div>
                        <Slider min={-180} max={180} step={1} value={params.angle} onChange={(angle) => setParams((current) => normalizeTransform({ ...current, angle }))} />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                        <Button icon={<RotateCcw className="size-4" />} onClick={() => setParams((current) => rotateTransformBy(current, -90))}>
                            {t("canvas.transform.rotateLeft")}
                        </Button>
                        <Button icon={<RotateCw className="size-4" />} onClick={() => setParams((current) => rotateTransformBy(current, 90))}>
                            {t("canvas.transform.rotateRight")}
                        </Button>
                        <Button
                            type={params.flipX ? "primary" : "default"}
                            icon={<FlipHorizontal2 className="size-4" />}
                            aria-pressed={params.flipX}
                            onClick={() => setParams((current) => ({ ...current, flipX: !current.flipX }))}
                        >
                            {t("canvas.transform.flipX")}
                        </Button>
                        <Button
                            type={params.flipY ? "primary" : "default"}
                            icon={<FlipVertical2 className="size-4" />}
                            aria-pressed={params.flipY}
                            onClick={() => setParams((current) => ({ ...current, flipY: !current.flipY }))}
                        >
                            {t("canvas.transform.flipY")}
                        </Button>
                    </div>

                    <Button className="w-fit" onClick={() => setParams(IDENTITY_TRANSFORM)}>
                        {t("canvas.transform.reset")}
                    </Button>

                    {error ? (
                        <div className="text-xs font-medium" style={{ color: theme.error.strong }}>
                            {error}
                        </div>
                    ) : null}

                    <div className="mt-auto flex items-center justify-end gap-2">
                        <Button onClick={onClose}>{t("canvas.transform.cancel")}</Button>
                        <Button type="primary" icon={<Check className="size-4" />} loading={busy} disabled={!image} onClick={() => void submit()}>
                            {t("canvas.transform.confirm")}
                        </Button>
                    </div>
                </div>
            </div>
        </Modal>
    );
}

function loadImage(dataUrl: string) {
    return new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("image load failed"));
        image.src = dataUrl;
    });
}
