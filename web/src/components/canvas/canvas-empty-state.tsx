import { Image as ImageIcon, Keyboard, Lightbulb, Type, Video } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeTypeId } from "@/types/canvas";

/**
 * 空画布第一屏引导（差距表 E1）：此前空项目只有空白画布+全壳控件，
 * 新用户不知道从哪开始。卡片居中给出真实入口——新建图片/视频/文本节点、
 * 打开灵感、快捷键说明；有节点后宿主不再渲染本组件。
 * 容器 pointer-events-none，只让卡片本身可点，空白处拖动画布/双击新建不受影响。
 */
export function CanvasEmptyState({ onCreateNode, onOpenInspiration, onOpenShortcuts }: { onCreateNode: (type: CanvasNodeTypeId) => void; onOpenInspiration: () => void; onOpenShortcuts: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    const createButtons = [
        { type: CanvasNodeType.Image as CanvasNodeTypeId, icon: <ImageIcon className="size-4" />, label: t("canvas.emptyCanvas.createImage"), primary: true },
        { type: CanvasNodeType.Video as CanvasNodeTypeId, icon: <Video className="size-4" />, label: t("canvas.emptyCanvas.createVideo"), primary: false },
        { type: CanvasNodeType.Text as CanvasNodeTypeId, icon: <Type className="size-4" />, label: t("canvas.emptyCanvas.createText"), primary: false },
    ];

    return (
        <div className="pointer-events-none absolute inset-0 z-30 grid place-items-center px-4">
            <section
                aria-label={t("canvas.emptyCanvas.title")}
                data-canvas-no-zoom
                className="pointer-events-auto w-[min(440px,100%)] rounded-3xl border p-6 text-center shadow-2xl backdrop-blur"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, boxShadow: theme.toolbar.surfaceShadow }}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <h2 className="text-base font-semibold">{t("canvas.emptyCanvas.title")}</h2>
                <p className="mt-1.5 text-sm leading-6" style={{ color: theme.node.muted }}>
                    {t("canvas.emptyCanvas.description")}
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                    {createButtons.map((button) => (
                        <button
                            key={button.type}
                            type="button"
                            onClick={() => onCreateNode(button.type)}
                            className="flex h-10 items-center gap-1.5 rounded-full px-4 text-sm font-medium transition hover:opacity-85"
                            style={button.primary ? { background: theme.primary.bg, color: theme.primary.text } : { background: "transparent", color: theme.node.text, boxShadow: `inset 0 0 0 1px ${theme.toolbar.border}` }}
                        >
                            {button.icon}
                            {button.label}
                        </button>
                    ))}
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <button type="button" onClick={onOpenInspiration} className="flex h-9 items-center gap-1.5 rounded-full px-3.5 text-sm transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.text }}>
                        <Lightbulb className="size-4" style={{ color: theme.node.muted }} />
                        {t("canvas.emptyCanvas.openInspiration")}
                    </button>
                    <button type="button" onClick={onOpenShortcuts} className="flex h-9 items-center gap-1.5 rounded-full px-3.5 text-sm transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.text }}>
                        <Keyboard className="size-4" style={{ color: theme.node.muted }} />
                        {t("canvas.shortcuts")}
                    </button>
                </div>
                <p className="mt-4 text-xs leading-5" style={{ color: theme.node.muted }}>
                    {t("canvas.emptyCanvas.hint")}
                </p>
            </section>
        </div>
    );
}
