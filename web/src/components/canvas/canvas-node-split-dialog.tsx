import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Button, Checkbox, InputNumber, Modal, Tooltip } from "antd";
import { Grid2x2, ListRestart, PanelTop, Redo2, Rows3, ScanSearch, Trash2, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslation } from "react-i18next";

import { readImageMeta } from "@/lib/image-utils";
import { UPSCALE_MULTIPLIERS, type ImageSplitCell, type ImageSplitParams } from "@/lib/canvas/canvas-image-data";
import { useImageEditorViewport } from "@/components/canvas/use-image-editor-viewport";
import { detectGridFromPixels } from "@/lib/canvas/grid-detect";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

/**
 * 切图确认参数：cell 给定时只送该格到画布（宫格格子送画布）；
 * hdMultiplier 给定时在该格旁组装 HD 超分配置节点入口（不自动生成，真生成由用户核对后触发）。
 */
export type CanvasImageSplitParams = ImageSplitParams & { cell?: ImageSplitCell; hdMultiplier?: number; /** 切分后直接创建分镜组（整图切分且总格数 ≤25 时可用）。 */ createStoryboardGroup?: boolean };

const defaultParams: CanvasImageSplitParams = { rows: 2, columns: 2, horizontalLines: [0.5], verticalLines: [0.5] };
const maxGridSize = 12;
/** N 宫格预设（行×列），一键等分；与自动识别共用 applyGrid 落点。 */
const gridPresets: { rows: number; columns: number }[] = [
    { rows: 2, columns: 2 },
    { rows: 3, columns: 3 },
    { rows: 2, columns: 3 },
    { rows: 3, columns: 2 },
    { rows: 4, columns: 4 },
    { rows: 1, columns: 3 },
    { rows: 3, columns: 1 },
];
type ActiveLine = { axis: "horizontal" | "vertical"; index: number } | null;

export function CanvasNodeSplitDialog({ dataUrl, open, onClose, onConfirm }: { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (params: CanvasImageSplitParams) => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [params, setParams] = useState(defaultParams);
    const [detectMessage, setDetectMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
    const [detecting, setDetecting] = useState(false);
    const [createStoryboardGroup, setCreateStoryboardGroup] = useState(false);
    const [image, setImage] = useState<{ width: number; height: number } | null>(null);
    const [active, setActive] = useState<ActiveLine>(null);
    const [selectedCell, setSelectedCell] = useState<ImageSplitCell | null>(null);
    const historyRef = useRef<CanvasImageSplitParams[]>([]);
    const redoRef = useRef<CanvasImageSplitParams[]>([]);
    const dragAbortRef = useRef<AbortController | null>(null);
    const [historySize, setHistorySize] = useState(0);
    const [redoSize, setRedoSize] = useState(0);
    const viewport = useImageEditorViewport(image, open);
    const previewRef = viewport.stageRef;
    const horizontalLines = params.horizontalLines || [];
    const verticalLines = params.verticalLines || [];
    const rows = horizontalLines.length + 1;
    const columns = verticalLines.length + 1;
    const total = rows * columns;
    const pieceSize = image ? { width: Math.max(1, Math.floor(image.width / columns)), height: Math.max(1, Math.floor(image.height / rows)) } : null;

    useEffect(() => {
        if (!open) return;
        setParams(defaultParams);
        setActive(null);
        setSelectedCell(null);
        setImage(null);
        historyRef.current = [];
        redoRef.current = [];
        setHistorySize(0);
        setRedoSize(0);
        setDetectMessage(null);
        setDetecting(false);
        setCreateStoryboardGroup(false);
    }, [dataUrl, open]);

    useEffect(() => {
        if (!open) return;
        void readImageMeta(dataUrl).then(setImage);
    }, [dataUrl, open]);

    useEffect(() => {
        if (!open) dragAbortRef.current?.abort();
        return () => dragAbortRef.current?.abort();
    }, [open]);

    const update = (key: "rows" | "columns", value: string | number | null) => {
        setDetectMessage(null);
        const count = clampGrid(value ?? params[key]);
        pushHistory(historyRef, redoRef, params, setHistorySize, setRedoSize);
        setActive(null);
        setParams((current) => ({ ...current, [key]: count, [key === "rows" ? "horizontalLines" : "verticalLines"]: buildGridLines(count) }));
    };
    const addLine = (axis: "horizontal" | "vertical") => {
        pushHistory(historyRef, redoRef, params, setHistorySize, setRedoSize);
        const key = axis === "horizontal" ? "horizontalLines" : "verticalLines";
        const spot = findLineSpot(params[key] || []);
        const lines = [...(params[key] || []), spot].sort((a, b) => a - b);
        setActive({ axis, index: lines.indexOf(spot) });
        setParams({ ...params, [key]: lines, rows: axis === "horizontal" ? lines.length + 1 : params.rows, columns: axis === "vertical" ? lines.length + 1 : params.columns });
    };
    const deleteLine = () => {
        if (!active) return;
        pushHistory(historyRef, redoRef, params, setHistorySize, setRedoSize);
        setParams((current) => {
            const key = active.axis === "horizontal" ? "horizontalLines" : "verticalLines";
            const lines = (current[key] || []).filter((_, index) => index !== active.index);
            return { ...current, [key]: lines, rows: active.axis === "horizontal" ? lines.length + 1 : current.rows, columns: active.axis === "vertical" ? lines.length + 1 : current.columns };
        });
        setActive(null);
    };
    const startDrag = (axis: "horizontal" | "vertical", index: number, event: ReactPointerEvent) => {
        event.preventDefault();
        event.stopPropagation();
        setActive({ axis, index });
        const box = previewRef.current?.getBoundingClientRect();
        if (!box) return;
        pushHistory(historyRef, redoRef, params, setHistorySize, setRedoSize);
        dragAbortRef.current?.abort();
        const controller = new AbortController();
        dragAbortRef.current = controller;
        const move = (moveEvent: PointerEvent) => setLine(axis, index, axis === "horizontal" ? (moveEvent.clientY - box.top) / box.height : (moveEvent.clientX - box.left) / box.width);
        const stop = () => controller.abort();
        window.addEventListener("pointermove", move, { signal: controller.signal });
        window.addEventListener("pointerup", stop, { signal: controller.signal });
        window.addEventListener("pointercancel", stop, { signal: controller.signal });
    };
    const setLine = (axis: "horizontal" | "vertical", index: number, value: number) => {
        setParams((current) => {
            const key = axis === "horizontal" ? "horizontalLines" : "verticalLines";
            const lines = [...(current[key] || [])];
            lines[index] = clampLine(value, lines[index - 1] ?? 0, lines[index + 1] ?? 1);
            return { ...current, [key]: lines };
        });
    };
    const resetLines = () => {
        pushHistory(historyRef, redoRef, params, setHistorySize, setRedoSize);
        setActive(null);
        setParams((current) => ({ ...current, horizontalLines: buildGridLines(current.rows), verticalLines: buildGridLines(current.columns) }));
    };
    const applyGrid = (nextRows: number, nextColumns: number, nextHorizontalLines: number[], nextVerticalLines: number[]) => {
        pushHistory(historyRef, redoRef, params, setHistorySize, setRedoSize);
        setActive(null);
        setSelectedCell(null);
        setParams({ rows: nextRows, columns: nextColumns, horizontalLines: nextHorizontalLines, verticalLines: nextVerticalLines });
    };
    const applyPreset = (preset: { rows: number; columns: number }) => {
        setDetectMessage(null);
        applyGrid(preset.rows, preset.columns, buildGridLines(preset.rows), buildGridLines(preset.columns));
    };
    const detectGrid = async () => {
        setDetecting(true);
        setDetectMessage(null);
        try {
            const source = await loadSplitImage(dataUrl);
            // 缩到最长边 1024 再投影检测（太小会把细分隔线缩放没）：分隔线判据与分辨率无关，避免大图逐像素卡顿。
            const scale = Math.min(1, 1024 / Math.max(source.naturalWidth, source.naturalHeight));
            const width = Math.max(1, Math.round(source.naturalWidth * scale));
            const height = Math.max(1, Math.round(source.naturalHeight * scale));
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext("2d", { willReadFrequently: true });
            if (!context) throw new Error(t("canvas.split.detectCanvasFailed"));
            context.drawImage(source, 0, 0, width, height);
            const pixels = context.getImageData(0, 0, width, height);
            const result = detectGridFromPixels(pixels.data, width, height);
            if (!result.ok) {
                // 识别失败必须显形并保留当前行列，禁止静默套默认值冒充识别成功。
                setDetectMessage({ kind: "error", text: t("canvas.split.detectFailed", { reason: t(`canvas.split.detectReason.${result.reason}`) }) });
                return;
            }
            applyGrid(result.rows, result.columns, result.horizontalLines, result.verticalLines);
            setDetectMessage({
                kind: "success",
                text: result.lowContrast
                    ? t("canvas.split.detectLowContrastSuccess", { defaultValue: "低对比分隔线识别成功：{{rows}} 行 × {{columns}} 列，请核对线位后切分", rows: result.rows, columns: result.columns })
                    : t("canvas.split.detectSuccess", { rows: result.rows, columns: result.columns }),
            });
        } catch (detectError) {
            setDetectMessage({
                kind: "error",
                text: t("canvas.split.detectError", { error: detectError instanceof Error ? detectError.message : String(detectError) }),
            });
        } finally {
            setDetecting(false);
        }
    };
    const undoSplit = useCallback(() => {
        const previous = historyRef.current.pop();
        if (!previous) return;
        redoRef.current.push(cloneSplitParams(params));
        setParams(previous);
        setActive(null);
        setHistorySize(historyRef.current.length);
        setRedoSize(redoRef.current.length);
    }, [params]);
    const redoSplit = useCallback(() => {
        const next = redoRef.current.pop();
        if (!next) return;
        historyRef.current.push(cloneSplitParams(params));
        setParams(next);
        setActive(null);
        setHistorySize(historyRef.current.length);
        setRedoSize(redoRef.current.length);
    }, [params]);

    useEffect(() => {
        if (!open) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("input,textarea,[contenteditable='true']")) return;
            const key = event.key.toLowerCase();
            const isUndo = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === "z";
            const isRedo = (event.metaKey || event.ctrlKey) && !event.altKey && ((event.shiftKey && key === "z") || (!event.shiftKey && key === "y"));
            const isDelete = event.key === "Delete" || event.key === "Backspace";
            if (!isUndo && !isRedo && !isDelete) return;
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if (isDelete) deleteLine();
            else if (isRedo) redoSplit();
            else undoSplit();
        };
        window.addEventListener("keydown", handleKeyDown, true);
        return () => window.removeEventListener("keydown", handleKeyDown, true);
    }, [active, open, params, redoSplit, undoSplit]);
    const confirmParams = { ...params, horizontalLines, verticalLines, rows, columns };
    const validCell = selectedCell && selectedCell.row < rows && selectedCell.column < columns ? selectedCell : null;

    return (
        <Modal title={null} open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={780} centered destroyOnHidden transitionName="" maskTransitionName="">
            <div className="space-y-5" data-canvas-no-zoom>
                <div>
                    <h2 className="text-xl font-semibold">{t("canvas.editors.splitTitle")}</h2>
                    <p className="mt-1 text-sm opacity-60">{t("canvas.editors.splitDescription", { count: total })}</p>
                    <p className="mt-2 text-xs leading-5 opacity-55">{t("canvas.editors.splitHint")}</p>
                </div>
                <div className="grid gap-6 md:grid-cols-[minmax(260px,1fr)_280px]">
                    <div className="rounded-xl border p-4">
                        <div
                            ref={viewport.viewportRef}
                            {...viewport.panHandlers}
                            className={`relative isolate h-[340px] min-h-[300px] rounded-lg bg-black/5 ${viewport.scrollClassName} ${viewport.isPanning ? "cursor-grabbing" : viewport.spacePressed ? "cursor-grab" : ""}`}
                        >
                            <div className="relative" style={viewport.contentStyle}>
                                <div ref={previewRef} className="absolute isolate overflow-hidden rounded-lg bg-black [backface-visibility:hidden] [contain:layout_paint] [transform:translateZ(0)]" style={viewport.stageStyle}>
                                    <div className="absolute left-0 top-0 [backface-visibility:hidden]" style={viewport.mediaStyle}>
                                        <img src={dataUrl} alt="" className="block h-full w-full object-contain" draggable={false} />
                                    </div>
                                    <SplitGrid horizontalLines={horizontalLines} verticalLines={verticalLines} active={active} selectedCell={validCell} onPointerDown={startDrag} onSelectCell={setSelectedCell} />
                                </div>
                            </div>
                        </div>
                        <div className="mt-3 flex items-center justify-between text-sm">
                            <div className="flex items-center gap-1">
                                <Tooltip title={t("canvas.editors.undoSplitTitle")}>
                                    <Button type="text" icon={<Undo2 className="size-4" />} disabled={!historySize} aria-label={t("canvas.editors.undoSplit")} onClick={undoSplit} />
                                </Tooltip>
                                <Tooltip title={t("canvas.editors.redoSplitTitle")}>
                                    <Button type="text" icon={<Redo2 className="size-4" />} disabled={!redoSize} aria-label={t("canvas.editors.redoSplit")} onClick={redoSplit} />
                                </Tooltip>
                                <Tooltip title={t("canvas.editors.zoomOut")}>
                                    <Button type="text" icon={<ZoomOut className="size-4" />} disabled={!viewport.canZoomOut} aria-label={t("canvas.editors.zoomOut")} onClick={viewport.zoomOut} />
                                </Tooltip>
                                <button type="button" className="min-w-14 text-center text-xs font-semibold tabular-nums opacity-70" onClick={viewport.resetZoom}>
                                    {Math.round(viewport.zoom * 100)}%
                                </button>
                                <Tooltip title={t("canvas.editors.zoomIn")}>
                                    <Button type="text" icon={<ZoomIn className="size-4" />} disabled={!viewport.canZoomIn} aria-label={t("canvas.editors.zoomIn")} onClick={viewport.zoomIn} />
                                </Tooltip>
                            </div>
                            <span className="font-semibold">{image ? `${image.width} x ${image.height} px` : t("canvas.editors.loading")}</span>
                        </div>
                    </div>
                    <div className="space-y-5 py-2">
                        <NumberField label={t("canvas.editors.rows")} value={rows} onChange={(value) => update("rows", value)} />
                        <NumberField label={t("canvas.editors.columns")} value={columns} onChange={(value) => update("columns", value)} />
                        <div className="space-y-2">
                            <div className="font-medium opacity-75">{t("canvas.split.presets")}</div>
                            <div className="grid grid-cols-4 gap-2">
                                {gridPresets.map((preset) => (
                                    <Button
                                        key={`${preset.rows}x${preset.columns}`}
                                        type={rows === preset.rows && columns === preset.columns ? "primary" : "default"}
                                        aria-label={t("canvas.split.presetLabel", { rows: preset.rows, columns: preset.columns })}
                                        onClick={() => applyPreset(preset)}
                                    >
                                        {preset.rows}×{preset.columns}
                                    </Button>
                                ))}
                            </div>
                            <div className="text-xs opacity-55">{t("canvas.split.presetHint")}</div>
                        </div>
                        <div className="space-y-2">
                            <Button className="w-full" icon={<ScanSearch className="size-4" />} loading={detecting} onClick={() => void detectGrid()}>
                                {t("canvas.split.autoDetect")}
                            </Button>
                            {detectMessage ? (
                                <div
                                    role={detectMessage.kind === "error" ? "alert" : "status"}
                                    className="text-xs font-medium leading-5"
                                    style={{ color: detectMessage.kind === "error" ? theme.error.strong : theme.selection.stroke }}
                                >
                                    {detectMessage.text}
                                </div>
                            ) : null}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <Button icon={<Rows3 className="size-4" />} onClick={() => addLine("horizontal")}>
                                {t("canvas.editors.horizontalLine")}
                            </Button>
                            <Button icon={<PanelTop className="size-4 rotate-90" />} onClick={() => addLine("vertical")}>
                                {t("canvas.editors.verticalLine")}
                            </Button>
                            <Button icon={<Trash2 className="size-4" />} disabled={!active} onClick={deleteLine}>
                                {t("canvas.editors.deleteLine")}
                            </Button>
                            <Button icon={<ListRestart className="size-4" />} onClick={resetLines}>
                                {t("canvas.editors.resetLines")}
                            </Button>
                        </div>
                        <div className="rounded-xl border px-4 py-3 text-sm">
                            <div className="flex items-center justify-between">
                                <span className="opacity-60">{t("canvas.editors.pieceCount")}</span>
                                <span className="font-semibold">{t("canvas.editors.pieces", { count: total })}</span>
                            </div>
                            <div className="mt-2 flex items-center justify-between">
                                <span className="opacity-60">{t("canvas.editors.averageSize")}</span>
                                <span className="font-semibold">{pieceSize ? `${pieceSize.width} x ${pieceSize.height}` : t("canvas.editors.unknown")}</span>
                            </div>
                        </div>
                        <div className="space-y-1">
                            <Checkbox checked={createStoryboardGroup} disabled={total > 25} onChange={(event) => setCreateStoryboardGroup(event.target.checked)}>
                                {t("canvas.storyboardGroup.splitCreate", { defaultValue: "切分后直接创建分镜组" })}
                            </Checkbox>
                            {total > 25 ? <div className="text-xs opacity-55">{t("canvas.storyboardGroup.splitTooMany", { count: total, defaultValue: "共 {{count}} 格，超过分镜组 25 格上限，不能直创分镜组" })}</div> : null}
                        </div>
                        <Button type="primary" size="large" className="w-full" icon={<Grid2x2 className="size-4" />} onClick={() => onConfirm({ ...confirmParams, createStoryboardGroup: createStoryboardGroup && total <= 25 })}>
                            {t("canvas.editors.generateChildren")}
                        </Button>
                        <div className="space-y-2 rounded-xl border px-4 py-3 text-sm">
                            <div className="opacity-60">{validCell ? t("canvas.editors.splitSelectedCell", { row: validCell.row + 1, column: validCell.column + 1 }) : t("canvas.editors.splitCellHint")}</div>
                            <Button className="w-full" disabled={!validCell} onClick={() => validCell && onConfirm({ ...confirmParams, cell: validCell })}>
                                {t("canvas.editors.sendSelectedCell")}
                            </Button>
                            <div className="pt-1">
                                <div className="font-medium opacity-75">{t("canvas.editors.hdMultiplier")}</div>
                                <div className="mt-1 flex gap-2">
                                    {UPSCALE_MULTIPLIERS.map((multiplier) => (
                                        <Button key={multiplier} className="flex-1" disabled={!validCell} onClick={() => validCell && onConfirm({ ...confirmParams, cell: validCell, hdMultiplier: multiplier })}>
                                            {t("canvas.editors.multiplierValue", { value: multiplier })}
                                        </Button>
                                    ))}
                                </div>
                                <div className="mt-1 text-xs opacity-55">{t("canvas.editors.hdAssembleHint")}</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </Modal>
    );
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (value: string | number | null) => void }) {
    return (
        <label className="block space-y-2">
            <span className="font-medium opacity-75">{label}</span>
            <InputNumber className="w-full" min={1} max={maxGridSize} precision={0} value={value} onChange={onChange} />
        </label>
    );
}

function SplitGrid({
    horizontalLines,
    verticalLines,
    active,
    selectedCell,
    onPointerDown,
    onSelectCell,
}: {
    horizontalLines: number[];
    verticalLines: number[];
    active: ActiveLine;
    selectedCell: ImageSplitCell | null;
    onPointerDown: (axis: "horizontal" | "vertical", index: number, event: ReactPointerEvent) => void;
    onSelectCell: (cell: ImageSplitCell) => void;
}) {
    const rowCuts = [0, ...horizontalLines, 1];
    const columnCuts = [0, ...verticalLines, 1];
    return (
        <div className="pointer-events-none absolute inset-0">
            {rowCuts.slice(0, -1).map((top, row) =>
                columnCuts.slice(0, -1).map((left, column) => (
                    <button
                        key={`cell-${row}-${column}`}
                        type="button"
                        aria-label={`${row + 1}-${column + 1}`}
                        className="pointer-events-auto absolute cursor-pointer"
                        style={{
                            left: `${left * 100}%`,
                            top: `${top * 100}%`,
                            width: `${(columnCuts[column + 1] - left) * 100}%`,
                            height: `${(rowCuts[row + 1] - top) * 100}%`,
                            boxShadow: selectedCell?.row === row && selectedCell?.column === column ? "inset 0 0 0 3px #f59e0b" : undefined,
                            background: selectedCell?.row === row && selectedCell?.column === column ? "rgba(245,158,11,.14)" : undefined,
                        }}
                        onClick={() => onSelectCell({ row, column })}
                    />
                )),
            )}
            {verticalLines.map((line, index) => (
                <div key={`column-${index}`} className="pointer-events-auto absolute inset-y-0 -ml-2 w-4 cursor-ew-resize" style={{ left: `${line * 100}%` }} onPointerDown={(event) => onPointerDown("vertical", index, event)}>
                    <div className={`absolute left-1/2 top-0 h-full border-l shadow-[0_0_0_1px_rgba(0,0,0,.35)] ${active?.axis === "vertical" && active.index === index ? "border-amber-300" : "border-white/90"}`} />
                </div>
            ))}
            {horizontalLines.map((line, index) => (
                <div key={`row-${index}`} className="pointer-events-auto absolute inset-x-0 -mt-2 h-4 cursor-ns-resize" style={{ top: `${line * 100}%` }} onPointerDown={(event) => onPointerDown("horizontal", index, event)}>
                    <div className={`absolute left-0 top-1/2 w-full border-t shadow-[0_0_0_1px_rgba(0,0,0,.35)] ${active?.axis === "horizontal" && active.index === index ? "border-amber-300" : "border-white/90"}`} />
                </div>
            ))}
        </div>
    );
}

function buildGridLines(count: number) {
    return Array.from({ length: Math.max(1, count) - 1 }, (_, index) => (index + 1) / count);
}

function findLineSpot(lines: number[]) {
    const cuts = [0, ...lines, 1].sort((a, b) => a - b);
    let spot = 0.5;
    let max = 0;
    for (let index = 0; index < cuts.length - 1; index += 1) {
        const gap = cuts[index + 1] - cuts[index];
        if (gap > max) {
            max = gap;
            spot = cuts[index] + gap / 2;
        }
    }
    return spot;
}

function clampLine(value: number, min: number, max: number) {
    return Math.min(max - 0.01, Math.max(min + 0.01, value));
}

function clampGrid(value: string | number) {
    const numberValue = Number(value);
    return Math.min(maxGridSize, Math.max(1, Math.round(Number.isFinite(numberValue) ? numberValue : 1)));
}

function cloneSplitParams(params: CanvasImageSplitParams) {
    return {
        ...params,
        horizontalLines: [...(params.horizontalLines || [])],
        verticalLines: [...(params.verticalLines || [])],
    };
}

function pushHistory(historyRef: { current: CanvasImageSplitParams[] }, redoRef: { current: CanvasImageSplitParams[] }, params: CanvasImageSplitParams, setHistorySize: (size: number) => void, setRedoSize: (size: number) => void) {
    historyRef.current.push(cloneSplitParams(params));
    if (historyRef.current.length > 50) historyRef.current.shift();
    redoRef.current = [];
    setHistorySize(historyRef.current.length);
    setRedoSize(0);
}

function loadSplitImage(dataUrl: string) {
    return new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("image load failed"));
        image.src = dataUrl;
    });
}
