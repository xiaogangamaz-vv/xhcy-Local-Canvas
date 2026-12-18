import { useEffect, useState } from "react";
import { App, Input, Modal } from "antd";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { VIDEO_EDIT_CHAIN_PRESETS, runVideoEditChain, type VideoEditChainPlan } from "@/lib/canvas/video-edit-chain";
import { useThemeStore } from "@/stores/use-theme-store";

/**
 * 两步视频编辑链弹窗（收尾批泳道 A 第 9 项）：预设或手写两步指令，一键顺序执行。
 * 明示两步独立计费、第一步失败不跑第二步；进度与失败原文在弹窗内显形。
 * 建节点/派发由 project 注入（createStep/runStep），与 lib 编排同源。
 */
export function CanvasVideoEditChainDialog({
    sourceNodeId,
    sourceTitle,
    open,
    onClose,
    createStep,
    runStep,
}: {
    sourceNodeId: string;
    sourceTitle: string;
    open: boolean;
    onClose: () => void;
    createStep: (stepIndex: 1 | 2, prompt: string, upstreamNodeId: string) => string;
    runStep: (configNodeId: string, prompt: string) => Promise<string | undefined>;
}) {
    const { t, i18n } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const en = i18n.language.toLowerCase().startsWith("en");
    const [plan, setPlan] = useState<VideoEditChainPlan>({ step1Prompt: "", step2Prompt: "" });
    const [runningStep, setRunningStep] = useState<1 | 2 | null>(null);
    const [failure, setFailure] = useState<string | null>(null);

    useEffect(() => {
        if (!open) return;
        setPlan({ step1Prompt: "", step2Prompt: "" });
        setRunningStep(null);
        setFailure(null);
    }, [open]);

    const start = async () => {
        if (!plan.step1Prompt.trim() || !plan.step2Prompt.trim()) {
            message.warning(t("canvas.videoEditChain.bothRequired", { defaultValue: "两步指令都不能为空" }));
            return;
        }
        setFailure(null);
        const outcome = await runVideoEditChain(sourceNodeId, plan, {
            createStep: (stepIndex, prompt, upstreamNodeId) => createStep(stepIndex, prompt, upstreamNodeId),
            runStep,
            onProgress: (stepIndex, phase) => setRunningStep(phase === "running" ? stepIndex : null),
        }).catch((error: unknown) => {
            // createStep 抛错（建节点失败）也要显形，不静默。
            return { status: "failed" as const, failedStep: (runningStep || 1) as 1 | 2, message: error instanceof Error ? error.message : String(error) };
        });
        setRunningStep(null);
        if (outcome.status === "succeeded") {
            message.success(t("canvas.videoEditChain.done", { defaultValue: "两步编辑链完成，成片已生成" }));
            onClose();
            return;
        }
        setFailure(t("canvas.videoEditChain.failed", { step: outcome.failedStep, message: outcome.message, defaultValue: "第 {{step}} 步失败：{{message}}" }));
    };

    return (
        <Modal
            title={t("canvas.videoEditChain.title", { name: sourceTitle, defaultValue: "两步视频编辑链 · {{name}}" })}
            open={open}
            onCancel={() => {
                if (!runningStep) onClose();
            }}
            okText={runningStep ? t("canvas.videoEditChain.running", { step: runningStep, defaultValue: "第 {{step}} 步执行中…" }) : t("canvas.videoEditChain.start", { defaultValue: "开始两步链" })}
            cancelText={t("common.cancel")}
            okButtonProps={{ disabled: Boolean(runningStep), loading: Boolean(runningStep) }}
            cancelButtonProps={{ disabled: Boolean(runningStep) }}
            onOk={() => void start()}
            destroyOnHidden
        >
            <div className="space-y-3">
                <div className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                    {t("canvas.videoEditChain.notice", { defaultValue: "源视频 → 第一步编辑 → 第二步精修，自动串联。两步独立计费；第一步失败或无产物将停止，不跑第二步。" })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                    {VIDEO_EDIT_CHAIN_PRESETS.map((preset) => (
                        <button
                            key={preset.id}
                            type="button"
                            className="rounded-full border px-2.5 py-1 text-xs transition hover:opacity-80"
                            style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                            onClick={() => setPlan({ step1Prompt: en ? preset.plan.step1.en : preset.plan.step1.zh, step2Prompt: en ? preset.plan.step2.en : preset.plan.step2.zh })}
                        >
                            {en ? preset.label.en : preset.label.zh}
                        </button>
                    ))}
                </div>
                <label className="block space-y-1">
                    <span className="text-xs font-medium">{t("canvas.videoEditChain.step1", { defaultValue: "第一步：编辑指令" })}</span>
                    <Input.TextArea rows={3} value={plan.step1Prompt} onChange={(event) => setPlan({ ...plan, step1Prompt: event.target.value })} placeholder={t("canvas.videoEditChain.step1Placeholder", { defaultValue: "例如：保持动作与构图，把画面换成水墨风格" })} />
                </label>
                <label className="block space-y-1">
                    <span className="text-xs font-medium">{t("canvas.videoEditChain.step2", { defaultValue: "第二步：精修指令（以上一步产物为源）" })}</span>
                    <Input.TextArea rows={3} value={plan.step2Prompt} onChange={(event) => setPlan({ ...plan, step2Prompt: event.target.value })} placeholder={t("canvas.videoEditChain.step2Placeholder", { defaultValue: "例如：修复闪烁与变形，提升清晰度，不改变内容" })} />
                </label>
                {failure ? (
                    <div role="alert" className="rounded-xl border px-3 py-2 text-xs leading-5" style={{ borderColor: theme.error.border, color: theme.error.strong, background: theme.node.panel }}>
                        {failure}
                    </div>
                ) : null}
            </div>
        </Modal>
    );
}
