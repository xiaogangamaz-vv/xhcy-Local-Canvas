import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Settings2 } from "lucide-react";
import { Button, Segmented } from "antd";
import { useTranslation } from "react-i18next";

import { ImageSettingsPanel, imageQualityLabel, imageSizeLabel } from "@/components/image-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { imageBackgroundConfigValue, imageBackgroundMode, type ImageBackgroundMode } from "@/lib/media-size";
import { useThemeStore } from "@/stores/use-theme-store";
import type { AiConfig } from "@/stores/use-config-store";

type CanvasImageSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onMissingConfig?: () => void;
    onOpenChange?: (open: boolean) => void;
    buttonClassName?: string;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    placement?: "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
    autoAdjustOverflow?: boolean;
    /** UI 换新（泳道 B，图2/图3）：胶囊入口文案（如「模型 · 16:9 · 1K」），传入时按钮改胶囊形态。 */
    capsuleLabel?: string;
    /** 弹层顶部附加区（图3「模型与分辨率」行由面板注入 ModelPicker），缺省不渲染、原行为不变。 */
    header?: ReactNode;
};

export function CanvasImageSettingsPopover({ config, onConfigChange, onOpenChange, buttonClassName, placement = "topLeft", capsuleLabel, header }: CanvasImageSettingsPopoverProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);
    const quality = config.quality || "auto";
    const count = Math.max(1, Math.min(15, Math.floor(Math.abs(Number(config.count)) || 1)));
    const activeSize = config.size || "auto";
    const updateOpen = (nextOpen: boolean) => {
        setOpen(nextOpen);
        onOpenChange?.(nextOpen);
    };

    useEffect(() => {
        if (!open) return;
        const syncPosition = () => setButtonRect(buttonRef.current?.getBoundingClientRect() || null);
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            if (document.activeElement instanceof HTMLElement && panelRef.current?.contains(document.activeElement)) document.activeElement.blur();
            setOpen(false);
            onOpenChange?.(false);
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
    }, [onOpenChange, open]);

    const panel = open && buttonRect ? <ImageSettingsPortal buttonRect={buttonRect} panelRef={panelRef} placement={placement} theme={theme} config={config} onConfigChange={onConfigChange} header={header} /> : null;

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
                        onClick={() => updateOpen(!open)}
                    >
                        <Settings2 className="size-3.5 shrink-0 opacity-70" />
                        <span className="truncate">{capsuleLabel}</span>
                    </button>
                ) : (
                    <Button size="small" type="text" className={buttonClassName || "!h-8 !max-w-[180px] !justify-start !rounded-full !px-2.5"} style={{ background: theme.node.fill, color: theme.node.text }} icon={<Settings2 className="size-3.5" />} onClick={() => updateOpen(!open)}>
                        <span className="truncate">
                            {imageQualityLabel(quality)} · {imageSizeLabel(activeSize)} · {t("canvas.controls.images", { count })}
                        </span>
                    </Button>
                )}
            </span>
            {panel}
        </>
    );
}

function ImageSettingsPortal({
    buttonRect,
    panelRef,
    placement,
    theme,
    config,
    onConfigChange,
    header,
}: {
    buttonRect: DOMRect;
    panelRef: RefObject<HTMLDivElement | null>;
    placement: CanvasImageSettingsPopoverProps["placement"];
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    header?: ReactNode;
}) {
    // 图3 形态：带模型行的弹层更宽（模型/分辨率双列的呼吸感）；无 header 维持原宽。
    const width = header ? 420 : 356;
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
        borderRadius: 18,
        boxShadow: "0 18px 54px rgba(28, 25, 23, 0.16)",
        padding: 18,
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
            {header ? <div className="mb-4">{header}</div> : null}
            <ImageSettingsPanel config={config} onConfigChange={(key, value) => onConfigChange(key, value)} theme={theme} className="space-y-4" hideBackgroundSwitch />
            <BackgroundModeRow theme={theme} config={config} onConfigChange={onConfigChange} />
        </div>,
        document.body,
    );
}

/**
 * 背景语义档：保留原背景 / 透明（对标 ComfyReel 自动·保留·透明）。
 * 「保留」等价于既有 auto 语义——写回空串、请求不带 background 字段，模型默认处理
 * （编辑保留原背景），不新造发往上游的值（见 media-size.ts 的 ImageBackgroundMode）。
 * 集成已给 ImageSettingsPanel 加 hideBackgroundSwitch，本行是画布侧唯一背景控件。
 */
function BackgroundModeRow({ theme, config, onConfigChange }: { theme: (typeof canvasThemes)[keyof typeof canvasThemes]; config: AiConfig; onConfigChange: (key: keyof AiConfig, value: string) => void }) {
    const { t } = useTranslation();
    return (
        <div className="mt-4 space-y-2">
            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                {t("canvas.imageSettings.background")}
            </div>
            <Segmented
                block
                value={imageBackgroundMode(config.background)}
                options={[
                    { label: t("canvas.imageSettings.backgroundKeep"), value: "keep" },
                    { label: t("canvas.imageSettings.backgroundTransparent"), value: "transparent" },
                ]}
                onChange={(value) => onConfigChange("background", imageBackgroundConfigValue(value as ImageBackgroundMode))}
            />
            <div className="text-xs" style={{ color: theme.node.muted, opacity: 0.75 }}>
                {t("canvas.imageSettings.backgroundKeepHint")}
            </div>
        </div>
    );
}
