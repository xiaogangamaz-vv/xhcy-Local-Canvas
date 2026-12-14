import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Button, Input, Modal, Slider, Tooltip } from "antd";
import { ArrowUpRight, Brush, Check, Square, Trash2, Type, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslation } from "react-i18next";

import { readImageMeta } from "@/lib/image-utils";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { useImageEditorViewport } from "@/components/canvas/use-image-editor-viewport";
import { SliderNumberInput } from "@/components/canvas/slider-number-input";
import {
    annotateFontSize,
    appendAnnotateElement,
    clampAnnotatePoint,
    drawAnnotateElements,
    normalizeAnnotateRect,
    undoAnnotateElement,
    type AnnotateElement,
    type AnnotatePoint,
    type AnnotateTool,
} from "@/lib/canvas/image-annotate";

// 标注墨色是用户选的作画颜色（非界面主题色），预设 + 自定义取色。
const inkColors = ["#ef4444", "#f59e0b", "#22c55e", "#2563eb", "#111827", "#ffffff"];
const tools: { tool: AnnotateTool; icon: typeof Brush; labelKey: string }[] = [
    { tool: "brush", icon: Brush, labelKey: "canvas.annotate.brush" },
    { tool: "arrow", icon: ArrowUpRight, labelKey: "canvas.annotate.arrow" },
    { tool: "rect", icon: Square, labelKey: "canvas.annotate.rect" },
    { tool: "text", icon: Type, labelKey: "canvas.annotate.text" },
];

export function CanvasNodeAnnotateDialog({ dataUrl, open, onClose, onConfirm }: { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (dataUrl: string) => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const overlayRef = useRef<HTMLCanvasElement>(null);
    const draftRef = useRef<AnnotateElement | null>(null);
    const dragStartRef = useRef<AnnotatePoint | null>(null);
    const [image, setImage] = useState<{ width: number; height: number } | null>(null);
    const [tool, setTool] = useState<AnnotateTool>("brush");
    const [color, setColor] = useState(inkColors[0]);
    const [width, setWidth] = useState(8);
    const [elements, setElements] = useState<AnnotateElement[]>([]);
    const [textValue, setTextValue] = useState("");
    const [textPoint, setTextPoint] = useState<AnnotatePoint | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const viewport = useImageEditorViewport(image, open);

    useEffect(() => {
        if (!open) return;
        setTool("brush");
        setColor(inkColors[0]);
        setWidth(8);
        setElements([]);
        setTextValue("");
        setTextPoint(null);
        setError("");
        setBusy(false);
        draftRef.current = null;
        dragStartRef.current = null;
        void readImageMeta(dataUrl).then((meta) => {
            setImage(meta);
            setWidth(Math.min(24, Math.max(4, Math.round(Math.min(meta.width, meta.height) / 120))));
        });
    }, [dataUrl, open]);

    useEffect(() => {
        const canvas = overlayRef.current;
        const context = canvas?.getContext("2d");
        if (!canvas || !context) return;
        context.clearRect(0, 0, canvas.width, canvas.height);
        drawAnnotateElements(context, draftRef.current ? [...elements, draftRef.current] : elements);
        if (textPoint) {
            context.strokeStyle = theme.selection.stroke;
            context.lineWidth = Math.max(2, width / 2);
            context.beginPath();
            context.arc(textPoint.x, textPoint.y, Math.max(8, width * 1.5), 0, Math.PI * 2);
            context.stroke();
        }
    }, [elements, image, textPoint, theme.selection.stroke, width]);

    const redrawWithDraft = () => {
        const canvas = overlayRef.current;
        const context = canvas?.getContext("2d");
        if (!canvas || !context) return;
        context.clearRect(0, 0, canvas.width, canvas.height);
        drawAnnotateElements(context, draftRef.current ? [...elements, draftRef.current] : elements);
    };

    const pointFromEvent = (event: ReactPointerEvent<HTMLCanvasElement>): AnnotatePoint => {
        const rect = event.currentTarget.getBoundingClientRect();
        const point = {
            x: ((event.clientX - rect.left) / Math.max(1, rect.width)) * event.currentTarget.width,
            y: ((event.clientY - rect.top) / Math.max(1, rect.height)) * event.currentTarget.height,
        };
        return image ? clampAnnotatePoint(point, image) : point;
    };

    const placeText = (point: AnnotatePoint) => {
        if (!textValue.trim()) {
            setTextPoint(point);
            setError(t("canvas.annotate.textRequired"));
            return;
        }
        setElements((current) =>
            appendAnnotateElement(current, { kind: "text", color, fontSize: annotateFontSize(width), x: point.x, y: point.y, text: textValue.trim() }),
        );
        setTextPoint(null);
        setError("");
    };

    const startDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (event.button !== 0 || !image) return;
        event.preventDefault();
        event.stopPropagation();
        const point = pointFromEvent(event);
        if (tool === "text") {
            placeText(point);
            return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        dragStartRef.current = point;
        draftRef.current =
            tool === "brush"
                ? { kind: "brush", color, width, points: [point] }
                : tool === "arrow"
                  ? { kind: "arrow", color, width, from: point, to: point }
                  : { kind: "rect", color, width, ...normalizeAnnotateRect(point, point) };
        setError("");
        redrawWithDraft();
    };

    const moveDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const draft = draftRef.current;
        const start = dragStartRef.current;
        if (!draft || !start) return;
        event.preventDefault();
        const point = pointFromEvent(event);
        if (draft.kind === "brush") {
            const last = draft.points.at(-1);
            if (!last || Math.hypot(point.x - last.x, point.y - last.y) >= 2) draft.points.push(point);
        } else if (draft.kind === "arrow") {
            draft.to = point;
        } else if (draft.kind === "rect") {
            Object.assign(draft, normalizeAnnotateRect(start, point));
        }
        redrawWithDraft();
    };

    const stopDraw = () => {
        const draft = draftRef.current;
        draftRef.current = null;
        dragStartRef.current = null;
        if (draft) setElements((current) => appendAnnotateElement(current, draft));
        else redrawWithDraft();
    };

    const addTextAtPoint = () => {
        if (!image) return;
        placeText(textPoint ?? { x: image.width / 2, y: image.height / 2 });
    };

    const submit = async () => {
        if (!image) return;
        if (!elements.length) return setError(t("canvas.annotate.empty"));
        setBusy(true);
        setError("");
        try {
            const source = await loadImage(dataUrl);
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext("2d");
            if (!context) throw new Error(t("canvas.annotate.exportFailed"));
            context.drawImage(source, 0, 0, image.width, image.height);
            drawAnnotateElements(context, elements);
            onConfirm(canvas.toDataURL("image/png"));
        } catch (submitError) {
            setError(submitError instanceof Error ? submitError.message : String(submitError));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal title={null} open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={980} centered destroyOnHidden transitionName="" maskTransitionName="">
            <div className="grid gap-5 lg:grid-cols-[minmax(360px,1fr)_300px]" data-canvas-no-zoom>
                <div
                    ref={viewport.viewportRef}
                    {...viewport.panHandlers}
                    className={`relative h-[min(68vh,720px)] min-h-[360px] rounded-xl border border-black/10 bg-transparent dark:border-white/10 ${viewport.scrollClassName} ${viewport.isPanning ? "cursor-grabbing" : viewport.spacePressed ? "cursor-grab" : ""}`}
                >
                    <div className="relative" style={viewport.contentStyle}>
                        <div ref={viewport.stageRef} className="absolute isolate overflow-hidden rounded-lg bg-transparent select-none [backface-visibility:hidden] [contain:layout_paint] [transform:translateZ(0)]" style={viewport.stageStyle}>
                            {image ? (
                                <div className="absolute left-0 top-0 [backface-visibility:hidden]" style={viewport.mediaStyle}>
                                    <img src={dataUrl} alt="" className="absolute inset-0 block h-full w-full bg-transparent object-contain" draggable={false} />
                                    <canvas
                                        ref={overlayRef}
                                        width={image.width}
                                        height={image.height}
                                        className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
                                        onPointerDown={startDraw}
                                        onPointerMove={moveDraw}
                                        onPointerUp={stopDraw}
                                        onPointerCancel={stopDraw}
                                        onContextMenu={(event) => event.preventDefault()}
                                    />
                                </div>
                            ) : null}
                        </div>
                    </div>
                </div>

                <div className="flex min-h-[360px] flex-col gap-5">
                    <div>
                        <h2 className="text-xl font-semibold">{t("canvas.annotate.title")}</h2>
                        <div className="mt-2 text-sm opacity-60">{image ? `${image.width} x ${image.height}px` : t("canvas.annotate.loading")}</div>
                        <div className="mt-2 text-xs leading-5 opacity-55">{t("canvas.annotate.hint")}</div>
                    </div>

                    <div className="grid grid-cols-4 gap-2">
                        {tools.map(({ tool: item, icon: Icon, labelKey }) => (
                            <Button key={item} type={tool === item ? "primary" : "default"} icon={<Icon className="size-4" />} aria-pressed={tool === item} onClick={() => setTool(item)}>
                                {t(labelKey)}
                            </Button>
                        ))}
                    </div>

                    <div className="space-y-2">
                        <div className="text-sm font-medium opacity-75">{t("canvas.annotate.color")}</div>
                        <div className="flex items-center gap-2">
                            {inkColors.map((ink) => (
                                <button
                                    key={ink}
                                    type="button"
                                    aria-label={ink}
                                    aria-pressed={color === ink}
                                    className="size-7 rounded-full border"
                                    style={{ background: ink, borderColor: theme.node.stroke, boxShadow: color === ink ? `0 0 0 2px ${theme.selection.stroke}` : undefined }}
                                    onClick={() => setColor(ink)}
                                />
                            ))}
                            <input type="color" aria-label={t("canvas.annotate.customColor")} className="h-7 w-9 cursor-pointer rounded border bg-transparent" style={{ borderColor: theme.node.stroke }} value={color} onChange={(event) => setColor(event.target.value)} />
                        </div>
                    </div>

                    <div className="space-y-2">
                        <div className="flex items-center justify-between text-sm">
                            <span className="font-medium opacity-75">{t("canvas.annotate.width")}</span>
                            <SliderNumberInput value={width} min={2} max={60} step={1} suffix="px" ariaLabel={t("canvas.annotate.width")} onCommit={setWidth} />
                        </div>
                        <Slider min={2} max={60} step={1} value={width} onChange={setWidth} />
                    </div>

                    {tool === "text" ? (
                        <div className="space-y-2">
                            <div className="text-sm font-medium opacity-75">{t("canvas.annotate.textLabel")}</div>
                            <Input
                                value={textValue}
                                placeholder={t("canvas.annotate.textPlaceholder")}
                                onChange={(event) => {
                                    setTextValue(event.target.value);
                                    setError("");
                                }}
                                onPressEnter={addTextAtPoint}
                            />
                            <Button className="w-full" onClick={addTextAtPoint}>
                                {t("canvas.annotate.addText")}
                            </Button>
                            <div className="text-xs leading-5 opacity-55">{t("canvas.annotate.textHint")}</div>
                        </div>
                    ) : null}

                    <div className="flex items-center justify-between rounded-lg border border-black/10 px-2 py-1 dark:border-white/10">
                        <div className="flex items-center gap-1">
                            <Tooltip title={t("canvas.annotate.undo")}>
                                <Button type="text" icon={<Undo2 className="size-4" />} disabled={!elements.length} aria-label={t("canvas.annotate.undo")} onClick={() => setElements((current) => undoAnnotateElement(current))} />
                            </Tooltip>
                            <Tooltip title={t("canvas.annotate.clear")}>
                                <Button
                                    type="text"
                                    icon={<Trash2 className="size-4" />}
                                    disabled={!elements.length}
                                    aria-label={t("canvas.annotate.clear")}
                                    onClick={() => {
                                        setElements([]);
                                        setTextPoint(null);
                                    }}
                                />
                            </Tooltip>
                        </div>
                        <div className="flex items-center gap-1">
                            <Tooltip title={t("canvas.annotate.zoomOut")}>
                                <Button type="text" icon={<ZoomOut className="size-4" />} disabled={!viewport.canZoomOut} aria-label={t("canvas.annotate.zoomOut")} onClick={viewport.zoomOut} />
                            </Tooltip>
                            <button type="button" className="min-w-14 text-center text-xs font-semibold tabular-nums opacity-70" onClick={viewport.resetZoom}>
                                {Math.round(viewport.zoom * 100)}%
                            </button>
                            <Tooltip title={t("canvas.annotate.zoomIn")}>
                                <Button type="text" icon={<ZoomIn className="size-4" />} disabled={!viewport.canZoomIn} aria-label={t("canvas.annotate.zoomIn")} onClick={viewport.zoomIn} />
                            </Tooltip>
                        </div>
                    </div>

                    {error ? (
                        <div className="text-xs font-medium" style={{ color: theme.error.strong }}>
                            {error}
                        </div>
                    ) : null}

                    <div className="mt-auto flex items-center justify-between gap-2">
                        <span className="text-xs opacity-55">{t("canvas.annotate.count", { count: elements.length })}</span>
                        <div className="flex items-center gap-2">
                            <Button onClick={onClose}>{t("canvas.annotate.cancel")}</Button>
                            <Button type="primary" icon={<Check className="size-4" />} loading={busy} onClick={() => void submit()}>
                                {t("canvas.annotate.confirm")}
                            </Button>
                        </div>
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
