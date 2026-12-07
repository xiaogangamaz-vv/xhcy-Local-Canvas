import { CircleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useConfigStore, type AiConfig } from "@/stores/use-config-store";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

/**
 * 生成面板的渠道缺失引导：当前模型没有可用渠道（接口地址或 API Key 缺失）时常驻显示，
 * 判定与分发层的发送前拦截共用 useConfigStore.isAiConfigReady 同一口径，不另写一份。
 * 已就绪时不渲染；点「打开设置」走既有配置弹窗。
 */
export function GenerationConfigHint({ config, className }: { config: AiConfig; className?: string }) {
    const { t } = useTranslation();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    if (isAiConfigReady(config, config.model)) return null;
    return (
        <div className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs leading-5 ${className || ""}`} style={{ borderColor: theme.error.border, color: theme.node.text }}>
            <CircleAlert className="size-4 shrink-0" style={{ color: theme.error.text }} />
            <span className="min-w-0 flex-1">{t("canvas.generationConfigHint.message")}</span>
            <button type="button" className="shrink-0 cursor-pointer font-medium underline underline-offset-2" onClick={() => openConfigDialog(true)}>
                {t("canvas.generationConfigHint.action")}
            </button>
        </div>
    );
}
