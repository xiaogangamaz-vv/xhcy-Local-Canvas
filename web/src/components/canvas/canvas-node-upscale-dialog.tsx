import { useEffect, useMemo, useState } from "react";
import { Button, Modal, Segmented } from "antd";
import { ImagePlus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { readImageMeta } from "@/lib/image-utils";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { MAX_UPSCALE_LONG_EDGE, resolveUpscaleSize, upscaleDataUrl, UPSCALE_MULTIPLIERS, upscaleMultiplierTarget, type ImageUpscaleAlgorithm, type ImageUpscaleParams } from "@/lib/canvas/canvas-image-data";

export type CanvasImageUpscaleParams = ImageUpscaleParams;

const algorithms: ImageUpscaleAlgorithm[] = ["high", "bilinear", "nearest"];

const targetOptions = [
    { label: "1K", value: 1024 },
    { label: "2K", value: 2048 },
    { label: "4K", value: MAX_UPSCALE_LONG_EDGE },
];

const defaultParams: CanvasImageUpscaleParams = {
    targetLongEdge: 2048,
    algorithm: "high",
};

export function CanvasNodeUpscaleDialog({ dataUrl, open, onClose, onConfirm }: { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (params: CanvasImageUpscaleParams) => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [params, setParams] = useState<CanvasImageUpscaleParams>(defaultParams);
    const [image, setImage] = useState<{ width: number; height: number } | null>(null);
    const [comparePos, setComparePos] = useState(50);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const sourceLongEdge = image ? Math.max(image.width, image.height) : 0;
    const outputSize = useMemo(() => (image ? resolveUpscaleSize(image.width, image.height, params.targetLongEdge) : null), [image, params.targetLongEdge]);
    const canUpscale = Boolean(image && sourceLongEdge < params.targetLongEdge && params.targetLongEdge <= MAX_UPSCALE_LONG_EDGE);
    const reachedMax = Boolean(image && sourceLongEdge >= MAX_UPSCALE_LONG_EDGE);

    useEffect(() => {
        if (!open) return;
        setParams(defaultParams);
        setImage(null);
    }, [dataUrl, open]);

    useEffect(() => {
        if (!open) return;
        void readImageMeta(dataUrl).then(setImage);
    }, [dataUrl, open]);

    // 放大结果对比预览：本地插值现算（零模型调用），参数变化防抖重算；失败显形为无预览不假装。
    useEffect(() => {
        if (!open || !image || !canUpscale) {
            setPreviewUrl(null);
            return;
        }
        let cancelled = false;
        const timer = setTimeout(() => {
            void upscaleDataUrl(dataUrl, params)
                .then((url) => {
                    if (!cancelled) setPreviewUrl(url);
                })
                .catch(() => {
                    if (!cancelled) setPreviewUrl(null);
                });
        }, 250);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [open, image, canUpscale, dataUrl, params]);

    useEffect(() => {
        if (!image) return;
        const nextTarget = targetOptions.find((option) => sourceLongEdge < option.value)?.value || MAX_UPSCALE_LONG_EDGE;
        setParams((current) => ({ ...current, targetLongEdge: nextTarget }));
    }, [image, sourceLongEdge]);

    return (
        <Modal title={null} open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={820} centered destroyOnHidden>
            <div className="space-y-5">
                <div>
                    <h2 className="text-xl font-semibold">{t("canvas.editors.upscaleTitle")}</h2>
                    <p className="mt-1 text-xs opacity-60">{t("canvas.editors.upscaleContractHint", { defaultValue: "本地插值放大（2/3/4 倍、3 种插值、长边封顶 4K），不是 AI 超分：平台公开目录未登记图片 AI 超分模型，6 倍与 AI 模式档暂无契约。" })}</p>
                </div>
                <div className="grid gap-6 md:grid-cols-[minmax(260px,1fr)_360px]">
                    <div className="rounded-xl border p-4">
                        <div className="grid min-h-[280px] place-items-center rounded-lg bg-black/5">
                            <img src={dataUrl} alt="" className="max-h-[320px] max-w-full rounded-lg object-contain shadow-xl" draggable={false} />
                        </div>
                        {previewUrl ? (
                            <div className="mt-3 space-y-1.5">
                                <div className="flex items-center justify-between text-xs">
                                    <span className="font-medium opacity-75">{t("canvas.editors.compare")}</span>
                                    <span className="opacity-55">{t("canvas.editors.compareHint")}</span>
                                </div>
                                <div className="relative overflow-hidden rounded-lg bg-black/5">
                                    <img src={previewUrl} alt={t("canvas.editors.compareUpscaled")} className="block max-h-[220px] w-full object-contain" draggable={false} />
                                    <img
                                        src={dataUrl}
                                        alt={t("canvas.editors.compareOriginal")}
                                        className="absolute inset-0 size-full object-contain"
                                        style={{ clipPath: `inset(0 ${100 - comparePos}% 0 0)` }}
                                        draggable={false}
                                    />
                                    <span className="absolute left-1.5 top-1.5 rounded bg-black/45 px-1.5 py-px text-[10px] text-white">{t("canvas.editors.compareOriginal")}</span>
                                    <span className="absolute right-1.5 top-1.5 rounded bg-black/45 px-1.5 py-px text-[10px] text-white">{t("canvas.editors.compareUpscaled")}</span>
                                </div>
                                <input type="range" min={0} max={100} value={comparePos} onChange={(event) => setComparePos(Number(event.target.value))} className="w-full" aria-label={t("canvas.editors.compare")} />
                            </div>
                        ) : null}
                        <div className="mt-3 flex items-center justify-between text-sm">
                            <span className="opacity-60">{t("canvas.editors.source")}</span>
                            <span className="font-semibold">{image ? `${image.width} x ${image.height} px` : t("canvas.editors.loading")}</span>
                        </div>
                    </div>
                    <div className="space-y-6 py-2">
                        <div className="space-y-2">
                            <div className="font-medium opacity-75">{t("canvas.editors.targetPixels")}</div>
                            <Segmented
                                block
                                value={params.targetLongEdge}
                                options={targetOptions.map((option) => ({ label: `${option.label} · ${option.value}px`, value: option.value, disabled: Boolean(image && sourceLongEdge >= option.value) }))}
                                onChange={(value) => setParams((current) => ({ ...current, targetLongEdge: Number(value) }))}
                            />
                            {image && !canUpscale ? <div className="text-xs font-medium" style={{ color: theme.error.strong }}>{reachedMax ? t("canvas.editors.maxReached") : t("canvas.editors.targetReached")}</div> : null}
                        </div>
                        <div className="space-y-2">
                            <div className="font-medium opacity-75">{t("canvas.editors.multiplier")}</div>
                            <Segmented
                                block
                                value={UPSCALE_MULTIPLIERS.find((multiplier) => upscaleMultiplierTarget(sourceLongEdge, multiplier) === params.targetLongEdge) ?? 0}
                                options={UPSCALE_MULTIPLIERS.map((multiplier) => ({
                                    value: multiplier,
                                    label: t("canvas.editors.multiplierValue", { value: multiplier }),
                                    disabled: !image || upscaleMultiplierTarget(sourceLongEdge, multiplier) <= sourceLongEdge,
                                }))}
                                onChange={(value) => setParams((current) => ({ ...current, targetLongEdge: upscaleMultiplierTarget(sourceLongEdge, Number(value)) }))}
                            />
                        </div>
                        <div className="space-y-2">
                            <div className="font-medium opacity-75">{t("canvas.editors.algorithm")}</div>
                            <Segmented
                                block
                                value={params.algorithm}
                                options={algorithms.map((algorithm) => ({
                                    value: algorithm,
                                    label: (
                                        <span className="flex min-h-12 flex-col justify-center text-left leading-5">
                                            <span className="font-medium">{t(`canvas.editors.${algorithm}`)}</span>
                                            <span className="text-xs opacity-55">{t(`canvas.editors.${algorithm}Description`)}</span>
                                        </span>
                                    ),
                                }))}
                                onChange={(value) => setParams((current) => ({ ...current, algorithm: value as ImageUpscaleAlgorithm }))}
                            />
                        </div>
                        <div className="rounded-xl border px-4 py-3 text-sm">
                            <div className="flex items-center justify-between">
                                <span className="opacity-60">{t("canvas.editors.outputSize")}</span>
                                <span className="font-semibold">{outputSize ? `${outputSize.width} x ${outputSize.height} px` : t("canvas.editors.unknown")}</span>
                            </div>
                        </div>
                    </div>
                </div>
                <div className="flex justify-end">
                    <Button type="primary" size="large" icon={<ImagePlus className="size-4" />} disabled={!canUpscale} onClick={() => onConfirm(params)}>
                        {t("canvas.editors.upscale")}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}
