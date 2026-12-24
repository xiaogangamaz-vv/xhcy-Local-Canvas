import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import { Button, Modal, Tooltip } from "antd";
import { Check, ChevronLeft, ChevronRight, Crop, Maximize, X, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslation } from "react-i18next";

import { CanvasCropOverlay } from "@/components/canvas/canvas-crop-overlay";
import { DEFAULT_CROP, clampCropValue, type CropRect } from "@/lib/canvas/crop-rect";

export type CanvasViewerItem = { id: string; nodeId: string; imageId?: string; title: string; content: string };

/**
 * 全屏查看（ComfyReel 中项 #15）：缩放（按钮/滚轮/双击）/平移（拖拽）/步进（上/下一张、方向键），
 * 查看器内直接裁剪（手柄层与裁剪弹窗共用）。裁剪确认回调给上层落新节点，口径同节点裁剪。
 */
export function CanvasImageViewerDialog({
    items,
    index,
    onIndexChange,
    onClose,
    onCrop,
}: {
    items: CanvasViewerItem[];
    index: number;
    onIndexChange: (index: number) => void;
    onClose: () => void;
    onCrop?: (item: CanvasViewerItem, crop: CropRect) => void;
}) {
    const { t } = useTranslation();
    const [zoom, setZoom] = useState(1);
    const [pan, setPan] = useState({ x: 0, y: 0 });
    const [cropMode, setCropMode] = useState(false);
    const [crop, setCrop] = useState<CropRect>(DEFAULT_CROP);
    const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const panRef = useRef<{ startX: number; startY: number; pan: { x: number; y: number } } | null>(null);
    const item = items[index] || null;

    const resetView = () => {
        setZoom(1);
        setPan({ x: 0, y: 0 });
        setCropMode(false);
        setCrop(DEFAULT_CROP);
    };
    useEffect(resetView, [item?.id]);

    const step = (direction: -1 | 1) => {
        if (items.length < 2) return;
        onIndexChange((index + direction + items.length) % items.length);
    };

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "ArrowLeft") step(-1);
            else if (event.key === "ArrowRight") step(1);
            else if (event.key === "+" || event.key === "=") setZoom((value) => clampCropValue(value * 1.25, 0.25, 8));
            else if (event.key === "-") setZoom((value) => clampCropValue(value / 1.25, 0.25, 8));
            else if (event.key === "0") resetView();
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [index, items.length]);

    if (!item) return null;

    const onWheel = (event: ReactWheelEvent) => {
        event.stopPropagation();
        if (cropMode) return;
        setZoom((value) => clampCropValue(value * (event.deltaY < 0 ? 1.12 : 1 / 1.12), 0.25, 8));
    };
    const startPan = (event: ReactPointerEvent) => {
        if (cropMode || event.button !== 0) return;
        panRef.current = { startX: event.clientX, startY: event.clientY, pan };
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    };
    const movePan = (event: ReactPointerEvent) => {
        const start = panRef.current;
        if (!start) return;
        setPan({ x: start.pan.x + event.clientX - start.startX, y: start.pan.y + event.clientY - start.startY });
    };

    // 裁剪舞台须与图片显示区同尺寸：按自然比例在舞台内 contain 计算。
    const stageSize = stageRef.current ? { width: stageRef.current.clientWidth, height: stageRef.current.clientHeight } : null;
    const mediaBox = natural && stageSize ? containBox(natural, stageSize) : null;

    return (
        <Modal
            title={item.title || t("canvas.projectPage.imageDetails")}
            open
            centered
            width="min(96vw, 1200px)"
            footer={null}
            onCancel={onClose}
            destroyOnHidden
            styles={{ body: { padding: 12 } }}
        >
            <div className="space-y-3" data-canvas-no-zoom onWheel={(event) => event.stopPropagation()}>
                <div
                    ref={stageRef}
                    data-viewer-stage="true"
                    className={`relative h-[min(74vh,820px)] select-none overflow-hidden rounded-lg bg-black ${cropMode ? "" : zoom > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`}
                    onWheel={onWheel}
                    onPointerDown={startPan}
                    onPointerMove={movePan}
                    onPointerUp={() => (panRef.current = null)}
                    onDoubleClick={() => !cropMode && (zoom > 1 ? resetView() : setZoom(2))}
                >
                    <div
                        className="absolute inset-0 grid place-items-center"
                        style={cropMode ? undefined : { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
                    >
                        <div data-crop-stage="true" className="relative" style={mediaBox ? { width: mediaBox.width, height: mediaBox.height } : { maxWidth: "100%", maxHeight: "100%" }}>
                            <img
                                src={item.content}
                                alt={item.title}
                                draggable={false}
                                className="block h-full w-full object-contain"
                                onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
                            />
                            {cropMode ? <CanvasCropOverlay crop={crop} onChange={setCrop} /> : null}
                        </div>
                    </div>
                    {items.length > 1 && !cropMode ? (
                        <>
                            <button type="button" aria-label={t("canvas.viewer.previous")} onPointerDown={(event) => event.stopPropagation()} className="absolute left-2 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full bg-black/45 text-white transition hover:bg-black/65" onClick={() => step(-1)}>
                                <ChevronLeft className="size-5" />
                            </button>
                            <button type="button" aria-label={t("canvas.viewer.next")} onPointerDown={(event) => event.stopPropagation()} className="absolute right-2 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full bg-black/45 text-white transition hover:bg-black/65" onClick={() => step(1)}>
                                <ChevronRight className="size-5" />
                            </button>
                        </>
                    ) : null}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs opacity-60">
                        {items.length > 1 ? t("canvas.viewer.position", { index: index + 1, total: items.length }) : ""}
                        {natural ? ` ${natural.width} x ${natural.height}` : ""}
                    </span>
                    <div className="flex items-center gap-1">
                        <Tooltip title={t("canvas.editors.zoomOut")}>
                            <Button type="text" icon={<ZoomOut className="size-4" />} aria-label={t("canvas.editors.zoomOut")} disabled={cropMode || zoom <= 0.25} onClick={() => setZoom((value) => clampCropValue(value / 1.25, 0.25, 8))} />
                        </Tooltip>
                        <button type="button" className="min-w-14 text-center text-xs font-semibold tabular-nums opacity-70" onClick={resetView}>
                            {Math.round(zoom * 100)}%
                        </button>
                        <Tooltip title={t("canvas.editors.zoomIn")}>
                            <Button type="text" icon={<ZoomIn className="size-4" />} aria-label={t("canvas.editors.zoomIn")} disabled={cropMode || zoom >= 8} onClick={() => setZoom((value) => clampCropValue(value * 1.25, 0.25, 8))} />
                        </Tooltip>
                        <Tooltip title={t("canvas.viewer.reset")}>
                            <Button type="text" icon={<Maximize className="size-4" />} aria-label={t("canvas.viewer.reset")} onClick={resetView} />
                        </Tooltip>
                        {onCrop ? (
                            cropMode ? (
                                <>
                                    <Button icon={<X className="size-4" />} onClick={() => setCropMode(false)}>
                                        {t("canvas.editors.cancel")}
                                    </Button>
                                    <Button
                                        type="primary"
                                        icon={<Check className="size-4" />}
                                        onClick={() => {
                                            onCrop(item, crop);
                                            setCropMode(false);
                                        }}
                                    >
                                        {t("canvas.editors.confirmCrop")}
                                    </Button>
                                </>
                            ) : (
                                <Button icon={<Crop className="size-4" />} onClick={() => (setZoom(1), setPan({ x: 0, y: 0 }), setCrop(DEFAULT_CROP), setCropMode(true))}>
                                    {t("canvas.viewer.crop")}
                                </Button>
                            )
                        ) : null}
                    </div>
                </div>
                <p className="text-xs opacity-50">{t(cropMode ? "canvas.viewer.cropHint" : "canvas.viewer.hint")}</p>
            </div>
        </Modal>
    );
}

function containBox(natural: { width: number; height: number }, stage: { width: number; height: number }) {
    const scale = Math.min(stage.width / natural.width, stage.height / natural.height);
    return { width: Math.max(1, Math.floor(natural.width * scale)), height: Math.max(1, Math.floor(natural.height * scale)) };
}
