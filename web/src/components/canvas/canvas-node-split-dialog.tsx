import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Button, Checkbox, InputNumber, Modal, Tooltip } from "antd";
import { Grid2x2, Hand, ListRestart, PanelTop, Redo2, Rows3, ScanSearch, Trash2, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslation } from "react-i18next";

import { readImageMeta } from "@/lib/image-utils";
import { UPSCALE_MULTIPLIERS, type ImageSplitCell, type ImageSplitParams } from "@/lib/canvas/canvas-image-data";
import { useImageEditorViewport } from "@/components/canvas/use-image-editor-viewport";
import { detectGridFromPixels } from "@/lib/canvas/grid-detect";
import { addGridLine, buildEqualGridLines, gridCellRects, gridLinePixelPosition, moveGridLine, removeGridLine } from "@/lib/canvas/grid-manual";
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
    // 手动辅助模式：识别失败自动进入，用户也可主动切换；标尺加线/格子标注/线位读数只在此模式显示。
    const [manualMode, setManualMode] = useState(false);
    const [lineMessage, setLineMessage] = useState<string | null>(null);
    const nudgeRef = useRef<{ key: string; at: number }>({ key: "", at: 0 });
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
        setManualMode(false);
        setLineMessage(null);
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
        setParams((current) => ({ ...current, [key]: count, [key === "rows" ? "horizontalLines" : "verticalLines"]: buildEqualGridLines(count) }));
    };
    const addLine = (axis: "horizontal" | "vertical", position?: number) => {
        const key = axis === "horizontal" ? "horizontalLines" : "verticalLines";
        const result = addGridLine(params[key] || [], position);
        if (!result.ok) {
            // 加线被拒必须显形（达上限/太靠近），不静默挪位或吞掉点击。
            setLineMessage(
                result.reason === "max-cells"
                    ? t("canvas.split.lineMax", { defaultValue: "已达单轴 12 格上限，不能再加分隔线" })
                    : t("canvas.split.lineTooClose", { defaultValue: "分隔线太靠近已有线或边缘，未添加" }),
            );
            return;
        }
        setLineMessage(null);
        pushHistory(historyRef, redoRef, params, setHistorySize, setRedoSize);
        setActive({ axis, index: result.index });
        setParams({ ...params, [key]: result.lines, rows: axis === "horizontal" ? result.lines.length + 1 : params.rows, columns: axis === "vertical" ? result.lines.length + 1 : params.columns });
    };
    const deleteLineAt = (axis: "horizontal" | "vertical", index: number) => {
        pushHistory(historyRef, redoRef, params, setHistorySize, setRedoSize);
        setParams((current) => {
            const key = axis === "horizontal" ? "horizontalLines" : "verticalLines";
            const lines = removeGridLine(current[key] || [], index);
            return { ...current, [key]: lines, rows: axis === "horizontal" ? lines.length + 1 : current.rows, columns: axis === "vertical" ? lines.length + 1 : current.columns };
        });
        setActive(null);
    };
    const deleteLine = () => {
        if (active) deleteLineAt(active.axis, active.index);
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
        const move = (moveEvent: PointerEvent) =>
            setLine(axis, index, axis === "horizontal" ? (moveEvent.clientY - box.top) / box.height : (moveEvent.clientX - box.left) / box.width, !moveEvent.shiftKey);
        const stop = () => controller.abort();
        window.addEventListener("pointermove", move, { signal: controller.signal });
        window.addEventListener("pointerup", stop, { signal: controller.signal });
        window.addEventListener("pointercancel", stop, { signal: controller.signal });
    };
    const setLine = (axis: "horizontal" | "vertical", index: number, value: number, snap = true) => {
        setParams((current) => {
            const key = axis === "horizontal" ? "horizontalLines" : "verticalLines";
            return { ...current, [key]: moveGridLine(current[key] || [], index, value, { snap }) };
        });
    };
    const resetLines = () => {
        pushHistory(historyRef, redoRef, params, setHistorySize, setRedoSize);
        setActive(null);
        setParams((current) => ({ ...current, horizontalLines: buildEqualGridLines(current.rows), verticalLines: buildEqualGridLines(current.columns) }));
    };
    const applyGrid = (nextRows: number, nextColumns: number, nextHorizontalLines: number[], nextVerticalLines: number[]) => {
        pushHistory(historyRef, redoRef, params, setHistorySize, setRedoSize);
        setActive(null);
        setSelectedCell(null);
        setParams({ rows: nextRows, columns: nextColumns, horizontalLines: nextHorizontalLines, verticalLines: nextVerticalLines });
    };
    const applyPreset = (preset: { rows: number; columns: number }) => {
        setDetectMessage(null);
        applyGrid(preset.rows, preset.columns, buildEqualGridLines(preset.rows), buildEqualGridLines(preset.columns));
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
                // 识别失败必须显形并保留当前行列，禁止静默套默认值冒充识别成功；自动进入手动辅助。
                setManualMode(true);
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
            setManualMode(true);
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
            // 手动模式方向键微调选中线：横线上下、竖线左右，Shift 加速 10 倍。
            const nudgeAxis = active?.axis;
            const nudgeDelta =
                nudgeAxis === "horizontal" && (event.key === "ArrowUp" || event.key === "ArrowDown")
                    ? (event.key === "ArrowUp" ? -1 : 1) * (event.shiftKey ? 0.01 : 0.001)
                    : nudgeAxis === "vertical" && (event.key === "ArrowLeft" || event.key === "ArrowRight")
                      ? (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 0.01 : 0.001)
                      : 0;
            if (manualMode && active && nudgeDelta !== 0) {
                event.preventDefault();
                event.stopPropagation();
                event.stopImmediatePropagation();
                const key = active.axis === "horizontal" ? "horizontalLines" : "verticalLines";
                const current = (params[key] || [])[active.index];
                if (current === undefined) return;
                // 连续微调合并为一条历史（800ms 内同线不重复入栈）。
                const nudgeKey = `${active.axis}-${active.index}`;
                if (nudgeRef.current.key !== nudgeKey || Date.now() - nudgeRef.current.at > 800) {
                    pushHistory(historyRef, redoRef, params, setHistorySize, setRedoSize);
                }
                nudgeRef.current = { key: nudgeKey, at: Date.now() };
                setLine(active.axis, active.index, current + nudgeDelta, false);
                return;
            }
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
    }, [active, manualMode, open, params, redoSplit, undoSplit]);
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
                                    <SplitGrid horizontalLines={horizontalLines} verticalLines={verticalLines} active={active} selectedCell={validCell} manual={manualMode} imageSize={image} onPointerDown={startDrag} onSelectCell={setSelectedCell} onAddLine={addLine} onDeleteLine={deleteLineAt} />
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
                            <Button className="w-full" type={manualMode ? "primary" : "default"} icon={<Hand className="size-4" />} aria-pressed={manualMode} onClick={() => setManualMode((value) => !value)}>
                                {t("canvas.split.manualMode", { defaultValue: "手动调整分隔线" })}
                            </Button>
                            {manualMode ? (
                                <div className="text-xs leading-5 opacity-70">
                                    {t("canvas.split.manualHint", {
                                        defaultValue: "拖动分隔线微调（自动吸附等分位，按住 Shift 取消吸附）；点击顶部/左侧标尺在该位置加线；双击分隔线删除；选中线后方向键微调（Shift 加速）。格子标注为实时像素尺寸。",
                                    })}
                                </div>
                            ) : null}
                            {lineMessage ? (
                                <div role="alert" className="text-xs font-medium leading-5" style={{ color: theme.error.strong }}>
                                    {lineMessage}
                                </div>
                            ) : null}
                            {manualMode && active ? (
                                <div className="text-xs tabular-nums opacity-70">
                                    {t(active.axis === "horizontal" ? "canvas.split.activeLineHorizontal" : "canvas.split.activeLineVertical", {
                                        defaultValue: active.axis === "horizontal" ? "横线 {{index}}：{{percent}}%（y={{pixel}}px）" : "竖线 {{index}}：{{percent}}%（x={{pixel}}px）",
                                        index: active.index + 1,
                                        percent: Math.round(((active.axis === "horizontal" ? horizontalLines : verticalLines)[active.index] ?? 0) * 1000) / 10,
                                        pixel: image ? gridLinePixelPosition((active.axis === "horizontal" ? horizontalLines : verticalLines)[active.index] ?? 0, active.axis === "horizontal" ? image.height : image.width) : "-",
                                    })}
                                </div>
                            ) : null}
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
    manual,
    imageSize,
    onPointerDown,
    onSelectCell,
    onAddLine,
    onDeleteLine,
}: {
    horizontalLines: number[];
    verticalLines: number[];
    active: ActiveLine;
    selectedCell: ImageSplitCell | null;
    /** 手动辅助模式：显示标尺（点击加线）与每格实时像素尺寸标注。 */
    manual: boolean;
    imageSize: { width: number; height: number } | null;
    onPointerDown: (axis: "horizontal" | "vertical", index: number, event: ReactPointerEvent) => void;
    onSelectCell: (cell: ImageSplitCell) => void;
    onAddLine: (axis: "horizontal" | "vertical", position: number) => void;
    onDeleteLine: (axis: "horizontal" | "vertical", index: number) => void;
}) {
    const { t } = useTranslation();
    const cells = gridCellRects(horizontalLines, verticalLines, imageSize ?? undefined);
    const rulerTicks = Array.from({ length: 9 }, (_, index) => (index + 1) / 10);
    return (
        <div className="pointer-events-none absolute inset-0">
            {cells.map((cell) => (
                <button
                    key={`cell-${cell.row}-${cell.column}`}
                    type="button"
                    aria-label={`${cell.row + 1}-${cell.column + 1}`}
                    className="pointer-events-auto absolute cursor-pointer"
                    style={{
                        left: `${cell.left * 100}%`,
                        top: `${cell.top * 100}%`,
                        width: `${cell.width * 100}%`,
                        height: `${cell.height * 100}%`,
                        boxShadow: selectedCell?.row === cell.row && selectedCell?.column === cell.column ? "inset 0 0 0 3px #f59e0b" : undefined,
                        background: selectedCell?.row === cell.row && selectedCell?.column === cell.column ? "rgba(245,158,11,.14)" : undefined,
                    }}
                    onClick={() => onSelectCell({ row: cell.row, column: cell.column })}
                >
                    {manual ? (
                        <span className="pointer-events-none absolute left-0.5 top-0.5 max-w-full truncate rounded bg-black/55 px-1 text-[10px] leading-4 tabular-nums text-white">
                            {cell.row + 1}-{cell.column + 1}
                            {cell.pixel ? ` · ${cell.pixel.width}×${cell.pixel.height}` : ""}
                        </span>
                    ) : null}
                </button>
            ))}
            {manual ? (
                <>
                    {/* 顶部标尺：点击在该 x 位置加竖线；左侧标尺：点击在该 y 位置加横线。 */}
                    <div
                        role="button"
                        aria-label={t("canvas.split.rulerAddVertical", { defaultValue: "点击标尺在该位置添加竖线" })}
                        title={t("canvas.split.rulerAddVertical", { defaultValue: "点击标尺在该位置添加竖线" })}
                        className="pointer-events-auto absolute inset-x-0 top-0 z-10 h-4 cursor-crosshair bg-black/35"
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            const box = event.currentTarget.getBoundingClientRect();
                            onAddLine("vertical", (event.clientX - box.left) / box.width);
                        }}
                    >
                        {rulerTicks.map((tick) => (
                            <span key={tick} className="absolute top-0 h-1.5 w-px bg-white/70" style={{ left: `${tick * 100}%` }} />
                        ))}
                    </div>
                    <div
                        role="button"
                        aria-label={t("canvas.split.rulerAddHorizontal", { defaultValue: "点击标尺在该位置添加横线" })}
                        title={t("canvas.split.rulerAddHorizontal", { defaultValue: "点击标尺在该位置添加横线" })}
                        className="pointer-events-auto absolute inset-y-0 left-0 z-10 w-4 cursor-crosshair bg-black/35"
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            const box = event.currentTarget.getBoundingClientRect();
                            onAddLine("horizontal", (event.clientY - box.top) / box.height);
                        }}
                    >
                        {rulerTicks.map((tick) => (
                            <span key={tick} className="absolute left-0 h-px w-1.5 bg-white/70" style={{ top: `${tick * 100}%` }} />
                        ))}
                    </div>
                </>
            ) : null}
            {verticalLines.map((line, index) => (
                <div
                    key={`column-${index}`}
                    className="pointer-events-auto absolute inset-y-0 -ml-2 w-4 cursor-ew-resize"
                    style={{ left: `${line * 100}%` }}
                    onPointerDown={(event) => onPointerDown("vertical", index, event)}
                    onDoubleClick={() => onDeleteLine("vertical", index)}
                >
                    <div className={`absolute left-1/2 top-0 h-full border-l shadow-[0_0_0_1px_rgba(0,0,0,.35)] ${active?.axis === "vertical" && active.index === index ? "border-amber-300" : "border-white/90"}`} />
                </div>
            ))}
            {horizontalLines.map((line, index) => (
                <div
                    key={`row-${index}`}
                    className="pointer-events-auto absolute inset-x-0 -mt-2 h-4 cursor-ns-resize"
                    style={{ top: `${line * 100}%` }}
                    onPointerDown={(event) => onPointerDown("horizontal", index, event)}
                    onDoubleClick={() => onDeleteLine("horizontal", index)}
                >
                    <div className={`absolute left-0 top-1/2 w-full border-t shadow-[0_0_0_1px_rgba(0,0,0,.35)] ${active?.axis === "horizontal" && active.index === index ? "border-amber-300" : "border-white/90"}`} />
                </div>
            ))}
        </div>
    );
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
