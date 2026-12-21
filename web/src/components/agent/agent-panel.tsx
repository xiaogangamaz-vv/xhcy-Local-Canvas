import { useEffect, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";

import { LocalAgentPanel } from "./local-agent-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { CANVAS_AGENT_PANEL_MOTION_MS, useAgentStore } from "@/stores/use-agent-store";
import { useThemeStore } from "@/stores/use-theme-store";

/**
 * Agent 面板双形态（UI 换新泳道 C，A Hercules 式定版）：
 * - 浮层（默认 panelPinned=false）：右上角胶囊唤起，fixed 浮在画布右上（顶栏下方），
 *   圆角大卡 + 阴影，不挤压画布；Esc 关闭（输入框内不抢 Esc，留给 @ 引用等弹层）。
 * - 停靠（panelPinned=true）：钉住后回到右侧占布局宽的侧栏（换新前形态），可拖宽。
 * 两种形态共用同一个 LocalAgentPanel 实例（同一棵子树只切 wrapper/aside 样式），
 * 钉住/取消钉住不重挂载，对话、技能选择、@ 引用、工具调用展示、连接状态全部保留。
 * 关闭时不卸载（连接与会话靠常驻实例维持），只做透明度/位移隐藏 + pointer-events 关闭。
 */
export function AgentPanel() {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const width = useAgentStore((state) => state.width);
    const [resizing, setResizing] = useState(false);
    const panelMounted = useAgentStore((state) => state.panelMounted);
    const panelOpen = useAgentStore((state) => state.panelOpen);
    const panelClosing = useAgentStore((state) => state.panelClosing);
    const panelPinned = useAgentStore((state) => state.panelPinned);
    const setAgentState = useAgentStore((state) => state.setAgentState);
    const closePanel = useAgentStore((state) => state.closePanel);

    // 浮层形态 Esc 关闭；停靠形态是常驻侧栏，Esc 不关（避免误关正在用的对话）。
    useEffect(() => {
        if (!panelOpen || panelPinned) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            const target = event.target as HTMLElement | null;
            // 输入中（提示词框/@ 引用弹层/技能搜索）Esc 先归输入控件本身，不关面板。
            if (target?.closest("input, textarea, [contenteditable='true']")) return;
            closePanel();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [closePanel, panelOpen, panelPinned]);

    const startResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = width;
        let nextWidth = startWidth;
        const onMove = (moveEvent: PointerEvent) => {
            nextWidth = Math.min(760, Math.max(360, startWidth + startX - moveEvent.clientX));
            setAgentState({ width: nextWidth });
        };
        const onUp = () => {
            localStorage.setItem("canvas-agent-panel-width", String(nextWidth));
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            setResizing(false);
        };
        setResizing(true);
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
    };

    if (!panelMounted) return null;

    const visible = panelOpen && !panelClosing;
    const transition = resizing
        ? "none"
        : `width ${CANVAS_AGENT_PANEL_MOTION_MS}ms cubic-bezier(0.22,1,0.36,1), opacity ${CANVAS_AGENT_PANEL_MOTION_MS}ms cubic-bezier(0.22,1,0.36,1), transform ${CANVAS_AGENT_PANEL_MOTION_MS}ms cubic-bezier(0.22,1,0.36,1)`;

    return (
        <div
            className={panelPinned ? "relative z-[70] flex h-full shrink-0" : "pointer-events-none fixed inset-0 z-[70]"}
            style={panelPinned ? { width: panelOpen ? width + 1 : 0, opacity: panelOpen ? 1 : 0, overflow: "clip", transition, pointerEvents: visible ? undefined : "none" } : undefined}
            aria-hidden={!visible}
        >
            <aside
                className={
                    panelPinned
                        ? "relative flex h-full shrink-0 flex-col border-l"
                        : // top 108px = 应用顶栏 56 + 画布顶栏 44 + 8 间距，与画布右上角胶囊行对齐（壳层改版时同步此值）。
                          "pointer-events-auto absolute bottom-4 right-4 top-[108px] flex shrink-0 flex-col overflow-hidden rounded-2xl border"
                }
                data-canvas-shortcuts-ignore
                data-agent-panel-mode={panelPinned ? "pinned" : "floating"}
                style={{
                    width,
                    maxWidth: panelPinned ? undefined : "calc(100vw - 32px)",
                    background: theme.node.panel,
                    borderColor: theme.node.stroke,
                    color: theme.node.text,
                    boxShadow: panelPinned ? undefined : theme.toolbar.surfaceShadow,
                    opacity: panelPinned ? undefined : visible ? 1 : 0,
                    transform: panelPinned ? `translateX(${panelClosing ? 28 : 0}px)` : visible ? "translateY(0)" : "translateY(-8px)",
                    pointerEvents: visible ? undefined : "none",
                    visibility: visible || panelClosing ? "visible" : "hidden",
                    transition,
                }}
            >
                <button type="button" className="absolute inset-y-0 left-0 z-40 w-4 -translate-x-1/2 cursor-col-resize" onPointerDown={startResize} aria-label={t("agent.panel.resize")} />
                <LocalAgentPanel embedded />
            </aside>
        </div>
    );
}
