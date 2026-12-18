import { useEffect, useState } from "react";
import { Button, InputNumber, Modal, Segmented, Slider } from "antd";
import { Expand } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { OutpaintPads } from "@/lib/canvas/image-tools";
import { OUTPAINT_RATIOS, type OutpaintDirection } from "@/lib/canvas/lane-a-image-tools";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

/**
 * 扩图弹窗（泳道 A 扩充）：6 种画幅比（含 21:9 超宽横幅）/ 单方向扩 /
 * 自定义四边像素边距，三档都走宿主 runOutpaint（几何层 pads 已支持）。
 * 本组件只收参数；自定义全零由宿主 validateCustomOutpaintPads 抛错显形。
 */
export type OutpaintDialogConfirm = { kind: "ratio"; ratio: string } | { kind: "direction"; direction: OutpaintDirection; percent: number } | { kind: "custom"; pads: OutpaintPads };

const DIRECTIONS: OutpaintDirection[] = ["left", "right", "top", "bottom"];

export function CanvasNodeOutpaintDialog({ dataUrl, open, onClose, onConfirm }: { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (payload: OutpaintDialogConfirm) => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [tab, setTab] = useState<"ratio" | "direction" | "custom">("ratio");
    const [ratio, setRatio] = useState<string>("16:9");
    const [direction, setDirection] = useState<OutpaintDirection>("right");
    const [percent, setPercent] = useState(50);
    const [pads, setPads] = useState<OutpaintPads>({ left: 0, top: 0, right: 256, bottom: 0 });

    useEffect(() => {
        if (!open) return;
        setTab("ratio");
        setRatio("16:9");
        setDirection("right");
        setPercent(50);
        setPads({ left: 0, top: 0, right: 256, bottom: 0 });
    }, [dataUrl, open]);

    const confirm = () => {
        if (tab === "ratio") onConfirm({ kind: "ratio", ratio });
        else if (tab === "direction") onConfirm({ kind: "direction", direction, percent });
        else onConfirm({ kind: "custom", pads });
    };

    const chip = (active: boolean) => ({
        background: active ? theme.toolbar.activeBg : "transparent",
        borderColor: active ? theme.node.text : theme.node.stroke,
        color: theme.node.text,
    });

    return (
        <Modal title={t("canvas.imageTools.outpaintDialogTitle")} open={open && Boolean(dataUrl)} centered footer={null} width={560} onCancel={onClose} destroyOnHidden>
            <div className="space-y-4 pt-2">
                <Segmented
                    block
                    value={tab}
                    options={[
                        { label: t("canvas.laneA.outpaintRatio"), value: "ratio" },
                        { label: t("canvas.laneA.outpaintDirection"), value: "direction" },
                        { label: t("canvas.laneA.outpaintCustom"), value: "custom" },
                    ]}
                    onChange={(value) => setTab(value as typeof tab)}
                />
                {tab === "ratio" ? (
                    <div className="space-y-3">
                        <div className="flex flex-wrap gap-2">
                            {OUTPAINT_RATIOS.map((item) => (
                                <button key={item} type="button" className="h-10 cursor-pointer rounded-full border px-4 text-sm transition hover:opacity-80" style={chip(ratio === item)} onClick={() => setRatio(item)}>
                                    {item}
                                </button>
                            ))}
                        </div>
                        <p className="text-xs" style={{ color: theme.node.muted }}>
                            {t("canvas.laneA.outpaintRatioHint")}
                        </p>
                    </div>
                ) : null}
                {tab === "direction" ? (
                    <div className="space-y-3">
                        <div className="flex flex-wrap gap-2">
                            {DIRECTIONS.map((item) => (
                                <button key={item} type="button" className="h-10 cursor-pointer rounded-full border px-4 text-sm transition hover:opacity-80" style={chip(direction === item)} onClick={() => setDirection(item)}>
                                    {t(`canvas.laneA.direction${item[0].toUpperCase()}${item.slice(1)}`)}
                                </button>
                            ))}
                        </div>
                        <div className="grid grid-cols-[160px_1fr_56px] items-center gap-3">
                            <span className="text-sm opacity-75">{t("canvas.laneA.directionPercent")}</span>
                            <Slider min={5} max={200} step={5} value={percent} onChange={setPercent} />
                            <span className="text-sm">{percent}%</span>
                        </div>
                        <p className="text-xs" style={{ color: theme.node.muted }}>
                            {t("canvas.laneA.directionHint")}
                        </p>
                    </div>
                ) : null}
                {tab === "custom" ? (
                    <div className="space-y-3">
                        <div className="grid grid-cols-4 gap-2">
                            {(["left", "top", "right", "bottom"] as const).map((side) => (
                                <label key={side} className="space-y-1 text-xs" style={{ color: theme.node.muted }}>
                                    {t(`canvas.laneA.pad${side[0].toUpperCase()}${side.slice(1)}`)}
                                    <InputNumber
                                        className="w-full"
                                        min={0}
                                        max={4096}
                                        step={16}
                                        value={pads[side]}
                                        onChange={(value) => setPads((current) => ({ ...current, [side]: typeof value === "number" ? value : 0 }))}
                                    />
                                </label>
                            ))}
                        </div>
                        <p className="text-xs" style={{ color: theme.node.muted }}>
                            {t("canvas.laneA.customHint")}
                        </p>
                    </div>
                ) : null}
                <div className="flex justify-end gap-2">
                    <Button onClick={onClose}>{t("common.cancel")}</Button>
                    <Button type="primary" icon={<Expand className="size-4" />} onClick={confirm}>
                        {t("canvas.laneA.outpaintConfirm")}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}
