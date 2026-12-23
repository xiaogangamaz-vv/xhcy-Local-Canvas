import type { CSSProperties } from "react";
import { Compass, Focus, HelpCircle } from "lucide-react";
import { memo } from "react";
import { Button, Tooltip } from "antd";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useCanvasChromeStore } from "@/stores/use-canvas-chrome-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { SliderNumberInput } from "./slider-number-input";

type CanvasZoomControlsProps = {
    scale: number;
    onScaleChange: (scale: number) => void;
    onReset: () => void;
    isMiniMapOpen: boolean;
    onToggleMiniMap: () => void;
    /** 可选：覆盖根节点定位（挂载方用来避开左轨 / 时间线展开时上移）。 */
    style?: CSSProperties;
};

export const CanvasZoomControls = memo(function CanvasZoomControls({ scale, onScaleChange, onReset, isMiniMapOpen, onToggleMiniMap, style }: CanvasZoomControlsProps) {
    // 快捷键说明全画布一份（canvas-shortcuts-dialog），? 钮只负责召唤。
    const shortcutsOpen = useCanvasChromeStore((state) => state.shortcutsOpen);
    const openShortcuts = useCanvasChromeStore((state) => state.openShortcuts);
    const { t } = useTranslation();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const dockStyle = { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item, boxShadow: theme.toolbar.surfaceShadow };
    const activeStyle = { background: theme.toolbar.activeBg, color: theme.toolbar.activeText };

    return (
        <div className="absolute bottom-5 left-5 z-50" style={style} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <div className="flex h-10 items-center gap-0.5 rounded-full border px-1.5 shadow-lg backdrop-blur" style={dockStyle}>
                <Tooltip title={isMiniMapOpen ? t("canvas.miniMapClose") : t("canvas.miniMapOpen")}>
                    <Button
                        type="text"
                        className="!h-8 !w-8 !min-w-8 !p-0"
                        style={isMiniMapOpen ? activeStyle : { color: theme.toolbar.item }}
                        icon={<Compass className="size-4" />}
                        onClick={onToggleMiniMap}
                        aria-label={isMiniMapOpen ? t("canvas.miniMapClose") : t("canvas.miniMapOpen")}
                    />
                </Tooltip>
                <Tooltip title={t("canvas.resetView")}>
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !p-0" style={{ color: theme.toolbar.item }} icon={<Focus className="size-4" />} onClick={onReset} aria-label={t("canvas.resetView")} />
                </Tooltip>
                <Tooltip title={t("canvas.zoom")}>
                    <input
                        type="range"
                        min="5"
                        max="500"
                        step="1"
                        value={Math.round(scale * 100)}
                        className="w-24"
                        style={{ accentColor: theme.node.activeStroke }}
                        onChange={(event) => onScaleChange(Number(event.target.value) / 100)}
                        aria-label={t("canvas.zoom")}
                    />
                </Tooltip>
                <SliderNumberInput value={Math.round(scale * 100)} min={5} max={500} suffix="%" ariaLabel={t("canvas.zoom")} className="w-[68px]" onCommit={(percent) => onScaleChange(percent / 100)} />
                <Tooltip title={t("canvas.shortcuts")}>
                    <Button
                        type="text"
                        className="!h-8 !w-8 !min-w-8 !p-0"
                        style={shortcutsOpen ? activeStyle : { color: theme.toolbar.item }}
                        icon={<HelpCircle className="size-4" />}
                        onClick={openShortcuts}
                        aria-label={t("canvas.shortcuts")}
                    />
                </Tooltip>
            </div>
        </div>
    );
});

