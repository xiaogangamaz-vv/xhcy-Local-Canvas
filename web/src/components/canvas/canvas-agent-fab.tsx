import { Tooltip } from "antd";
import { Bot } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useAgentStore } from "@/stores/use-agent-store";
import { useThemeStore } from "@/stores/use-theme-store";

export function CanvasAgentFab() {
    const { t } = useTranslation();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const panelOpen = useAgentStore((state) => state.panelOpen);
    const connected = useAgentStore((state) => state.connected);
    const pendingCount = useAgentStore((state) => state.pendingAsks.length);
    const openPanel = useAgentStore((state) => state.openPanel);

    if (panelOpen) return null;

    return (
        <Tooltip title={t("canvas.openAgent")}>
            <button
                type="button"
                aria-label={t("canvas.openAgent")}
                onClick={openPanel}
                className="absolute bottom-5 right-5 z-50 grid size-[54px] place-items-center rounded-full border shadow-lg transition hover:opacity-90"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            >
                <Bot className="size-6" />
                <span
                    className="absolute bottom-[3px] right-[3px] size-2.5 rounded-full"
                    style={{ background: connected ? "#22c55e" : theme.node.faint, border: `2px solid ${theme.toolbar.panel}` }}
                />
                {pendingCount > 0 ? (
                    <span
                        className="absolute -right-1 -top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full px-1 text-[10px] font-bold text-white"
                        style={{ background: theme.error.strong }}
                    >
                        {pendingCount}
                    </span>
                ) : null}
            </button>
        </Tooltip>
    );
}
