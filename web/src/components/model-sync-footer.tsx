import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { syncChannelModels, useChannelModelSyncStore } from "@/lib/channel-model-sync";
import { cn } from "@/lib/utils";

/**
 * 模型选择器底部同步状态行：同步中/已同步时间/失败原文 + 手动刷新 + 令牌范围明示。
 * 平台新模型靠自动同步进列表；同步失败或令牌未包含时在这里说清，不静默缺席。
 */
export function ModelSyncFooter() {
    const { t } = useTranslation();
    const syncing = useChannelModelSyncStore((state) => state.syncing);
    const lastError = useChannelModelSyncStore((state) => state.lastError);
    const lastFinishedAt = useChannelModelSyncStore((state) => state.lastFinishedAt);
    const lastAddedCount = useChannelModelSyncStore((state) => state.lastAddedCount);
    const status = syncing
        ? t("config.modelSync.syncing")
        : lastError
          ? t("config.modelSync.failed", { error: lastError })
          : lastFinishedAt
            ? `${t("config.modelSync.synced", { time: new Date(lastFinishedAt).toLocaleTimeString() })}${lastAddedCount ? ` · ${t("config.modelSync.added", { count: lastAddedCount })}` : ""}`
            : "";
    return (
        <div className="border-t border-border/60 px-2 py-1.5 text-xs opacity-80" data-model-sync-footer>
            <div className="flex items-center gap-2">
                <span className={cn("min-w-0 flex-1", lastError && !syncing ? "text-red-600 dark:text-red-400" : undefined)}>{status}</span>
                <button
                    type="button"
                    disabled={syncing}
                    className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 transition hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10"
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        void syncChannelModels({ force: true });
                    }}
                >
                    <RefreshCw className={cn("size-3", syncing && "animate-spin")} />
                    {t("config.modelSync.refresh")}
                </button>
            </div>
            <div className="mt-0.5 opacity-70">{t("config.modelSync.scopeHint")}</div>
        </div>
    );
}
