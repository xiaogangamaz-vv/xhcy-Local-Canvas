import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Clapperboard, Settings2 } from "lucide-react";
import { Button } from "antd";
import { useTranslation } from "react-i18next";

import { VideoSettingsPanel, videoModeLabel, videoResolutionLabel, videoSecondsLabel, videoSizeLabel } from "@/components/video-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { VIDEO_COUNT_MAX, VIDEO_COUNT_MIN, VIDEO_QUALITY_TIER_OPTIONS, clampVideoCount, planParallelVideoGeneration } from "@/lib/canvas/video-generation-params";
import { CanvasVideoPresetDialog, type VideoPresetInsertMode } from "./canvas-video-preset-dialog";
import { useThemeStore } from "@/stores/use-theme-store";
import type { AiConfig } from "@/stores/use-config-store";
import { isFloatingLayerTarget } from "@/lib/canvas/floating-layer";

type CanvasVideoSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    /**
     * 预设片段插入提示词（协调员在提示词面板/配置面板接线：用 insertVideoPresetPrompt
     * 组装后 setPrompt + onPromptChange，返回是否真插入）。未接线时预设弹窗降级为复制片段并明示。
     */
    onInsertPrompt?: (fragment: string, mode: VideoPresetInsertMode) => boolean;
    buttonClassName?: string;
    /** 参考图形态：胶囊入口文案「模型 · 比例 · 分辨率 · 时长」，传入时按钮改胶囊形态。 */
    capsuleLabel?: string;
    /** 弹层第一行左列模型选择器（宿主注入），与模式下拉并排。 */
    header?: ReactNode;
    placement?: "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
};

export function CanvasVideoSettingsPopover({ config, onConfigChange, onInsertPrompt, buttonClassName, capsuleLabel, header, placement = "topLeft" }: CanvasVideoSettingsPopoverProps) {
    const [presetOpen, setPresetOpen] = useState(false);
    const videoCount = clampVideoCount(config.count);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);

    useEffect(() => {
        if (!open) return;
        const syncPosition = () => setButtonRect(buttonRef.current?.getBoundingClientRect() || null);
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            if (isFloatingLayerTarget(target)) return;
            setOpen(false);
        };

        syncPosition();
        window.addEventListener("resize", syncPosition);
        window.addEventListener("scroll", syncPosition, true);
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        return () => {
            window.removeEventListener("resize", syncPosition);
            window.removeEventListener("scroll", syncPosition, true);
            window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
        };
    }, [open]);

    const panel = open && buttonRect ? <VideoSettingsPortal buttonRect={buttonRect} panelRef={panelRef} placement={placement} theme={theme} config={config} onConfigChange={onConfigChange} header={header} onOpenPresets={() => setPresetOpen(true)} /> : null;

    return (
        <>
            <span ref={buttonRef} className="inline-flex min-w-0">
                {capsuleLabel ? (
                    <button
                        type="button"
                        aria-haspopup="dialog"
                        aria-expanded={open}
                        className="flex h-10 min-w-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition hover:opacity-85"
                        style={{ background: theme.toolbar.activeBg, color: theme.node.text }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={() => setOpen((current) => !current)}
                    >
                        <Settings2 className="size-3.5 shrink-0 opacity-70" />
                        <span className="truncate">{capsuleLabel}</span>
                    </button>
                ) : (
                    <Button size="small" type="text" className={buttonClassName || "!h-8 !max-w-[220px] !justify-start !rounded-full !px-2.5"} style={{ background: theme.node.fill, color: theme.node.text }} icon={<Settings2 className="size-3.5" />} onClick={() => setOpen((current) => !current)}>
                        <span className="truncate">
                            {videoResolutionLabel(config.vquality)} · {videoSizeLabel(config.size)} · {videoSecondsLabel(config.videoSeconds)} · {videoModeLabel(config.videoMode)}
                            {videoCount > 1 ? ` · ×${videoCount}` : ""}
                        </span>
                    </Button>
                )}
            </span>
            {panel}
            <CanvasVideoPresetDialog open={presetOpen} onClose={() => setPresetOpen(false)} onInsertPrompt={onInsertPrompt} />
        </>
    );
}

function VideoSettingsPortal({
    buttonRect,
    panelRef,
    placement,
    theme,
    config,
    onConfigChange,
    header,
    onOpenPresets,
}: {
    buttonRect: DOMRect;
    panelRef: RefObject<HTMLDivElement | null>;
    placement: CanvasVideoSettingsPopoverProps["placement"];
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    header?: ReactNode;
    onOpenPresets: () => void;
}) {
    const { t } = useTranslation();
    const videoCount = clampVideoCount(config.count);
    const plan = planParallelVideoGeneration(videoCount, config.seed);
    const width = Math.min(header ? 640 : 560, window.innerWidth - 24);
    const gap = 8;
    const margin = 12;
    const alignRight = placement?.endsWith("Right");
    const alignCenter = placement === "top" || placement === "bottom";
    const left = alignCenter ? buttonRect.left + buttonRect.width / 2 - width / 2 : alignRight ? buttonRect.right - width : buttonRect.left;
    const topPlacement = placement?.startsWith("top");
    const style = {
        position: "fixed",
        zIndex: 1200,
        width,
        left: Math.max(margin, Math.min(window.innerWidth - width - margin, left)),
        ...(topPlacement ? { bottom: window.innerHeight - buttonRect.top + gap, maxHeight: Math.max(260, buttonRect.top - margin * 2) } : { top: buttonRect.bottom + gap, maxHeight: Math.max(260, window.innerHeight - buttonRect.bottom - margin * 2) }),
        background: theme.toolbar.panel,
        borderRadius: 16,
        boxShadow: "0 18px 54px rgba(28, 25, 23, 0.16)",
        padding: 24,
        overflowY: "auto",
        color: theme.node.text,
    } as const;

    return createPortal(
        <div
            ref={panelRef}
            className="canvas-image-settings-popover"
            style={style}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            <VideoSettingsPanel config={config} onConfigChange={(key, value) => onConfigChange(key, value)} theme={theme} className="space-y-5" showTitle={false} layout="reference" modelPicker={header} moreExtra={<div className="space-y-4">
                <div className="space-y-2.5">
                    <div className="text-[13px] font-semibold" style={{ color: theme.node.muted }}>
                        {t("canvas.videoParams.count")}
                    </div>
                    <div className="grid grid-cols-4 gap-2.5">
                        {Array.from({ length: VIDEO_COUNT_MAX - VIDEO_COUNT_MIN + 1 }, (_, index) => VIDEO_COUNT_MIN + index).map((count) => (
                            <button
                                key={count}
                                type="button"
                                className="h-9 cursor-pointer rounded-full border px-2 text-sm transition hover:opacity-80"
                                style={{ background: "transparent", borderColor: videoCount === count ? theme.node.text : theme.node.stroke, color: theme.node.text }}
                                onMouseDown={(event) => event.stopPropagation()}
                                onClick={() => onConfigChange("count", String(count))}
                            >
                                {count}
                            </button>
                        ))}
                    </div>
                    <p className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                        {videoCount > 1 ? t("canvas.videoParams.countParallelHint", { count: videoCount, concurrent: plan.maxConcurrent, queued: plan.queuedCount }) : t("canvas.videoParams.countHint")}
                    </p>
                </div>
                <div className="space-y-2.5">
                    <div className="text-[13px] font-semibold" style={{ color: theme.node.muted }}>
                        {t("canvas.videoParams.qualityTier")}
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                        {VIDEO_QUALITY_TIER_OPTIONS.map((tier) => (
                            <button key={tier} type="button" disabled title={t("canvas.videoParams.qualityTierUnsupported")} className="h-9 cursor-not-allowed rounded-full border px-2 text-sm opacity-35" style={{ background: "transparent", borderColor: theme.node.stroke, color: theme.node.text }}>
                                {t(`canvas.videoParams.qualityTier_${tier}`)}
                            </button>
                        ))}
                    </div>
                    <p className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                        {t("canvas.videoParams.qualityTierUnsupported")}
                    </p>
                </div>
                <button
                    type="button"
                    className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border px-2 text-sm transition hover:opacity-80"
                    style={{ background: "transparent", borderColor: theme.node.stroke, color: theme.node.text }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={onOpenPresets}
                >
                    <Clapperboard className="size-3.5" />
                    {t("canvas.videoPresets.open")}
                </button>
            </div>} />
        </div>,
        document.body,
    );
}
