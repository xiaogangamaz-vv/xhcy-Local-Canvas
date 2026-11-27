import { ChevronRight, Clapperboard, Film, Image as ImageIcon, Images, ListChecks, ScanSearch, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";

type AgentTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

const SHORTCUTS = [
    { key: "readCanvas", icon: ScanSearch },
    { key: "storyboard", icon: Clapperboard },
    { key: "adaptImage", icon: Images },
    { key: "optimizePrompts", icon: ListChecks },
] as const;

const ACTIONS = [
    { key: "actionImage", icon: ImageIcon },
    { key: "actionVideo", icon: Film },
] as const;

/**
 * 对话为空时的引导面板。
 * 只做一件事：把一句话模板塞进输入框，让用户自己确认再发送。
 * 不在这里直接替用户发请求，也不假装已经做了事。
 */
export function AgentEmptyState({ theme, connected, onPick }: { theme: AgentTheme; connected: boolean; onPick: (prompt: string) => void }) {
    const { t } = useTranslation();
    return (
        <div className="flex flex-col items-center justify-center px-1 py-2">
            <span className="grid size-14 shrink-0 place-items-center rounded-full border" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                <Sparkles className="size-5" />
            </span>
            <div className="mt-4 text-center text-[15px] font-medium leading-6" style={{ color: theme.node.text }}>
                {t("agent.empty.title")}
            </div>
            <div className="mt-1 text-center text-[11px] leading-5" style={{ color: theme.node.muted }}>
                {t("agent.empty.hint")}
            </div>
            <div className="mt-5 w-full space-y-0.5">
                {SHORTCUTS.map(({ key, icon: Icon }) => (
                    <button
                        key={key}
                        type="button"
                        className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 dark:hover:bg-white/6"
                        onClick={() => onPick(t(`agent.empty.${key}.prompt`))}
                    >
                        <Icon className="size-4 shrink-0" style={{ color: theme.node.muted }} />
                        <span className="min-w-0 flex-1 text-[12.5px] leading-5" style={{ color: theme.node.text }}>
                            {t(`agent.empty.${key}.label`)}
                        </span>
                        <ChevronRight className="size-3.5 shrink-0 opacity-40" style={{ color: theme.node.muted }} />
                    </button>
                ))}
            </div>
            <div className="mt-3 flex w-full flex-wrap justify-center gap-1.5">
                {ACTIONS.map(({ key, icon: Icon }) => (
                    <button
                        key={key}
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11.5px] transition-colors hover:bg-black/5 dark:hover:bg-white/6"
                        style={{ borderColor: theme.node.stroke, color: theme.node.muted }}
                        onClick={() => onPick(t(`agent.empty.${key}.prompt`))}
                    >
                        <Icon className="size-3.5" />
                        {t(`agent.empty.${key}.label`)}
                    </button>
                ))}
            </div>
            {connected ? null : (
                <div className="mt-3 text-center text-[10.5px] leading-4" style={{ color: theme.node.muted }}>
                    {t("agent.empty.offlineHint")}
                </div>
            )}
        </div>
    );
}
