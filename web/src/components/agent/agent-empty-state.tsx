import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useAgentStore } from "@/stores/use-agent-store";
import { AgentBotFace, type AgentBotExpression } from "./agent-bot-face";

type AgentTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

const SLEEP_AFTER_MS = 5 * 60 * 1000;

/**
 * 对话为空时的初始页：机器人脸 + 大标题 + 纯文字行列表。
 * 行点击只把模板塞进输入框（或触发面板已有的工作流/技能入口），不直接替用户发送。
 * 脸的表情由全局 store 状态驱动：报错 X 眼、发送中思考、输入中光标眼、久置打盹。
 */
export function AgentEmptyState({
    theme,
    connected,
    onPick,
    onWorkflow,
    onOpenSkills,
}: {
    theme: AgentTheme;
    connected: boolean;
    onPick: (prompt: string) => void;
    onWorkflow?: (id: "ecommerce" | "storyboard") => void;
    onOpenSkills?: () => void;
}) {
    const { t } = useTranslation();
    const prompt = useAgentStore((state) => state.prompt);
    const sending = useAgentStore((state) => state.sending);
    const waiting = useAgentStore((state) => state.waiting);
    const connectError = useAgentStore((state) => state.connectError);
    const [idleLong, setIdleLong] = useState(false);
    useEffect(() => {
        let timer = window.setTimeout(() => setIdleLong(true), SLEEP_AFTER_MS);
        const reset = () => {
            setIdleLong(false);
            window.clearTimeout(timer);
            timer = window.setTimeout(() => setIdleLong(true), SLEEP_AFTER_MS);
        };
        window.addEventListener("pointermove", reset);
        window.addEventListener("keydown", reset);
        return () => {
            window.clearTimeout(timer);
            window.removeEventListener("pointermove", reset);
            window.removeEventListener("keydown", reset);
        };
    }, []);

    const expression: AgentBotExpression = connectError ? "error" : sending || waiting ? "thinking" : prompt.trim() ? "typing" : idleLong ? "sleep" : "idle";
    const rows: { label: string; onClick: () => void }[] = [
        { label: t("agent.empty.ecommerceRow.label"), onClick: () => (onWorkflow ? onWorkflow("ecommerce") : onPick(t("agent.workflows.ecommercePrompt"))) },
        { label: t("agent.empty.skillsRow.label"), onClick: () => (onOpenSkills ? onOpenSkills() : onPick(t("agent.empty.skillsRow.label"))) },
        { label: t("agent.empty.storyboard.label"), onClick: () => (onWorkflow ? onWorkflow("storyboard") : onPick(t("agent.empty.storyboard.prompt"))) },
        { label: t("agent.empty.readCanvas.label"), onClick: () => onPick(t("agent.empty.readCanvas.prompt")) },
        { label: t("agent.empty.optimizePrompts.label"), onClick: () => onPick(t("agent.empty.optimizePrompts.prompt")) },
    ];

    return (
        <div className="flex w-full flex-col items-center">
            <AgentBotFace size={56} expression={expression} theme={theme} />
            <div className="mt-5 text-center text-[22px] font-bold leading-8 tracking-wide" style={{ color: theme.node.text }}>
                {t("agent.empty.title")}
            </div>
            <div className="mt-7 w-full divide-y">
                {rows.map((row) => (
                    <button
                        key={row.label}
                        type="button"
                        className="flex w-full items-center justify-between py-[11px] text-left text-[14px] font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                        style={{ color: theme.node.text, borderColor: theme.node.stroke }}
                        onClick={row.onClick}
                    >
                        <span className="min-w-0">{row.label}</span>
                        <ChevronRight className="size-3.5 shrink-0 opacity-35" style={{ color: theme.node.muted }} />
                    </button>
                ))}
            </div>
            {connected ? null : (
                <div className="mt-4 text-center text-[11px] leading-4" style={{ color: theme.node.muted }}>
                    {t("agent.empty.offlineHint")}
                </div>
            )}
        </div>
    );
}
