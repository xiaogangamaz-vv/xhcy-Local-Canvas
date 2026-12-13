import { useEffect, useState } from "react";
import { Button, Modal, Segmented, Tooltip } from "antd";
import { Check, X, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslation } from "react-i18next";

import { CanvasCropOverlay } from "@/components/canvas/canvas-crop-overlay";
import { useImageEditorViewport } from "@/components/canvas/use-image-editor-viewport";
import { DEFAULT_CROP, fitCropToRatio, type CropRect } from "@/lib/canvas/crop-rect";
import { readImageMeta } from "@/lib/image-utils";

export type CanvasImageCropRect = CropRect;

const defaultCrop = DEFAULT_CROP;
export function CanvasNodeCropDialog({ dataUrl, open, onClose, onConfirm }: { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (crop: CanvasImageCropRect) => void }) {
    const { t } = useTranslation();
    const [crop, setCrop] = useState<CanvasImageCropRect>(defaultCrop);
    const [ratioPreset, setRatioPreset] = useState("free");
    const [fixedRatio, setFixedRatio] = useState<number | null>(null);
    const [image, setImage] = useState<{ width: number; height: number } | null>(null);
    const viewport = useImageEditorViewport(image, open);
    const boxRef = viewport.stageRef;
    const cropSize = image ? { width: Math.max(1, Math.round(crop.width * image.width)), height: Math.max(1, Math.round(crop.height * image.height)) } : null;

    useEffect(() => {
        if (open) {
            setCrop(defaultCrop);
            setRatioPreset("free");
            setFixedRatio(null);
        }
    }, [dataUrl, open]);

    useEffect(() => {
        if (!open) return;
        void readImageMeta(dataUrl).then(setImage);
    }, [dataUrl, open]);


    return (
        <Modal title={t("canvas.editors.cropTitle")} open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={780} centered destroyOnHidden transitionName="" maskTransitionName="">
            <div className="space-y-4">
                <div
                    ref={viewport.viewportRef}
                    {...viewport.panHandlers}
                    className={`relative h-[min(62vh,620px)] min-h-[340px] rounded-lg bg-black/5 ${viewport.scrollClassName} ${viewport.isPanning ? "cursor-grabbing" : viewport.spacePressed ? "cursor-grab" : ""}`}
                >
                    <div className="relative" style={viewport.contentStyle}>
                        <div ref={boxRef} data-crop-stage="true" className="absolute isolate overflow-hidden rounded-lg bg-black select-none [backface-visibility:hidden] [contain:layout_paint] [transform:translateZ(0)]" style={viewport.stageStyle}>
                            <div className="absolute left-0 top-0 [backface-visibility:hidden]" style={viewport.mediaStyle}>
                                <img src={dataUrl} alt="" className="block h-full w-full object-contain opacity-90" draggable={false} />
                            </div>
                            <CanvasCropOverlay crop={crop} onChange={setCrop} aspectRatio={resolveRatio(ratioPreset, image, fixedRatio)} />
                        </div>
                    </div>
                </div>

                <div className="flex items-center justify-center gap-1">
                    <Tooltip title={t("canvas.editors.zoomOut")}>
                        <Button type="text" icon={<ZoomOut className="size-4" />} disabled={!viewport.canZoomOut} aria-label={t("canvas.editors.zoomOut")} onClick={viewport.zoomOut} />
                    </Tooltip>
                    <button type="button" className="min-w-14 text-center text-xs font-semibold tabular-nums opacity-70" onClick={viewport.resetZoom}>
                        {Math.round(viewport.zoom * 100)}%
                    </button>
                    <Tooltip title={t("canvas.editors.zoomIn")}>
                        <Button type="text" icon={<ZoomIn className="size-4" />} disabled={!viewport.canZoomIn} aria-label={t("canvas.editors.zoomIn")} onClick={viewport.zoomIn} />
                    </Tooltip>
                    <span className="ml-2 text-xs opacity-55">{t("canvas.editors.cropHint")}</span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2">
                    <div className="flex flex-wrap items-center gap-3 text-sm opacity-80">
                        <span>{t("canvas.editors.cropSize", { size: cropSize ? `${cropSize.width} x ${cropSize.height}` : t("canvas.editors.unknown") })}</span>
                        <span>{t("canvas.editors.ratio", { ratio: cropSize ? formatRatio(cropSize.width, cropSize.height) : t("canvas.editors.unknown") })}</span>
                        {image ? (
                            <span>{t("canvas.editors.original", { width: image.width, height: image.height })}</span>
                        ) : null}
                    </div>
                    <Segmented
                        size="small"
                        options={[
                            { label: t("canvas.editors.free"), value: "free" },
                            { label: t("canvas.editors.fixed"), value: "fixed" },
                            { label: t("canvas.editors.originalMode"), value: "original" },
                            ...["1:1", "4:3", "16:9", "9:16"],
                        ]}
                        value={ratioPreset}
                        onChange={(value) => {
                            const preset = String(value);
                            setRatioPreset(preset);
                            const currentRatio = image ? (crop.width * image.width) / Math.max(1, crop.height * image.height) : null;
                            const nextFixedRatio = preset === "fixed" ? currentRatio : null;
                            setFixedRatio(nextFixedRatio);
                            const ratio = resolveRatio(preset, image, nextFixedRatio);
                            if (ratio && image) setCrop((current) => fitCropToRatio(current, ratio, image));
                        }}
                    />
                </div>

                <div className="flex items-center justify-end gap-2">
                    <Button onClick={() => setCrop(defaultCrop)}>{t("canvas.editors.reset")}</Button>
                    <Button icon={<X className="size-4" />} onClick={onClose}>
                        {t("canvas.editors.cancel")}
                    </Button>
                    <Button type="primary" icon={<Check className="size-4" />} onClick={() => onConfirm(crop)}>
                        {t("canvas.editors.confirmCrop")}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}

function resolveRatio(preset: string, image: { width: number; height: number } | null, fixedRatio: number | null) {
    if (preset === "free" || !image) return null;
    if (preset === "fixed") return fixedRatio;
    if (preset === "original") return image.width / image.height;
    const [width, height] = preset.split(":").map(Number);
    return width > 0 && height > 0 ? width / height : null;
}

function formatRatio(width: number, height: number) {
    const divisor = gcd(width, height);
    return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
}

function gcd(a: number, b: number): number {
    return b ? gcd(b, a % b) : Math.max(1, a);
}
