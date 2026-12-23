import { useEffect, useRef, useState } from "react";
import { App } from "antd";
import { useTranslation } from "react-i18next";

import { modelOptionLabel, resolveTextAssistModel, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { requestImageQuestion } from "@/services/api/image";
import { buildPromptAssistMessages, cleanPromptAssistResult, type PromptAssistAction } from "@/lib/canvas/prompt-assist";
import type { CanvasGenerationMode, CanvasNodeData } from "@/types/canvas";
import { buildConfigNodeConfig } from "./canvas-config-node-panel";

/**
 * 提示词优化/翻译（提示词面板与 config composer 共用一份，批2 CF14）：
 * 走既有文本渠道（requestImageQuestion），结果回填提示词框供核对，不自动生成。
 * 文本模型用 resolveTextAssistModel 在渠道就绪的文本模型里选，失效时回退并记回设置。
 * 切节点/卸载中止在途请求，结果不回填到别的节点；期间提示词被改则不覆盖。
 */
export function usePromptAssist({ node, mode, prompt, onApply }: { node: CanvasNodeData; mode: CanvasGenerationMode; prompt: string; onApply: (value: string) => void }) {
    const { t } = useTranslation();
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const { message } = App.useApp();
    const [assistAction, setAssistAction] = useState<PromptAssistAction | null>(null);
    const assistAbortRef = useRef<AbortController | null>(null);
    const promptRef = useRef(prompt);
    promptRef.current = prompt;
    useEffect(() => {
        return () => assistAbortRef.current?.abort();
    }, [node.id]);

    const runPromptAssist = async (action: PromptAssistAction) => {
        const snapshot = prompt.trim();
        if (!snapshot || assistAction || mode === "audio") return;
        const { model: chosen, fellBack } = resolveTextAssistModel(globalConfig, node.metadata?.model);
        if (!chosen) {
            message.warning(t("canvas.promptPanel.assistNoTextModel"));
            openConfigDialog(true);
            return;
        }
        if (fellBack) updateConfig("textModel", chosen);
        const textConfig = { ...buildConfigNodeConfig(globalConfig, node, "text"), model: chosen };
        const controller = new AbortController();
        assistAbortRef.current = controller;
        setAssistAction(action);
        try {
            const answer = await requestImageQuestion(textConfig, buildPromptAssistMessages({ action, mode, prompt: snapshot }), () => undefined, { signal: controller.signal });
            if (controller.signal.aborted) return;
            const cleaned = cleanPromptAssistResult(answer);
            // requestImageQuestion 空返回时回的是 apiErrors.noContent 占位文案，不能当结果回填覆盖提示词。
            if (!cleaned || cleaned === t("apiErrors.noContent")) throw new Error(t("canvas.promptPanel.assistEmptyResult"));
            if (promptRef.current.trim() !== snapshot) {
                message.warning(t("canvas.promptPanel.assistPromptChanged"));
                return;
            }
            onApply(cleaned);
            message.success(t("canvas.promptPanel.assistDone"));
        } catch (error) {
            if (controller.signal.aborted) return;
            message.error(t("canvas.promptPanel.assistFailed", { model: modelOptionLabel(globalConfig, chosen), error: error instanceof Error ? error.message : String(error) }));
        } finally {
            if (assistAbortRef.current === controller) {
                assistAbortRef.current = null;
                setAssistAction(null);
            }
        }
    };

    return { assistAction, runPromptAssist };
}
