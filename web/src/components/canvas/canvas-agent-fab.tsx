import { Tooltip } from "antd";
import { Bot } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useAgentStore } from "@/stores/use-agent-store";
import { useThemeStore } from "@/stores/use-theme-store";

/**
 * Agent 胶囊触发按钮（UI 换新泳道 C）：右上角胶囊唤起浮层 / 再点关闭，
 * 打开即对话界面（openPanel 落 chat 页签），钉住形态下同样开关停靠侧栏。
 *
 * 触发接口约定（供泳道 A 壳层顶栏集成）：
 * - 本组件是内联元素（不自带 absolute 定位），父级决定放哪：顶栏右侧或画布右上角浮行均可。
 * - 状态全部走 useAgentStore：panelOpen / panelPinned / connected / pendingAsks，
 *   点击调 togglePanel()；顶栏若自绘按钮，只需 onClick={togglePanel} 并读 panelOpen 做选中态，
 *   不要另建开关状态。钉住切换在面板头部（togglePanelPinned），触发按钮不承担钉住。
 */
export function CanvasAgentCapsule() {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const panelOpen = useAgentStore((state) => state.panelOpen);
    const connected = useAgentStore((state) => state.connected);
    const pendingCount = useAgentStore((state) => state.pendingAsks.length);
    const togglePanel = useAgentStore((state) => state.togglePanel);

    return (
        <Tooltip title={t("canvas.openAgent")}>
            <button
                type="button"
                aria-label={t("canvas.openAgent")}
                aria-pressed={panelOpen}
                onClick={togglePanel}
                className="relative flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium shadow-sm transition hover:opacity-90"
                style={{
                    background: panelOpen ? theme.toolbar.activeBg : theme.toolbar.panel,
                    borderColor: theme.toolbar.border,
                    color: theme.node.text,
                }}
            >
                <Bot className="size-4" />
                <span>Agent</span>
                <span className="size-2 rounded-full" style={{ background: connected ? "#22c55e" : theme.node.faint }} />
                {pendingCount > 0 ? (
                    <span className="absolute -right-1 -top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full px-1 text-[10px] font-bold text-white" style={{ background: theme.error.strong }}>
                        {pendingCount}
                    </span>
                ) : null}
            </button>
        </Tooltip>
    );
}

/** 兼容旧引用名：换新前是右下角圆形 FAB，现统一为胶囊（内联定位，父级摆放）。 */
export const CanvasAgentFab = CanvasAgentCapsule;
