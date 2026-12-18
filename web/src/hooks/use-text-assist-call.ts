import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { requestImageQuestion } from "@/services/api/image";
import { modelOptionLabel, resolveTextAssistModel, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";

/**
 * 文本模型通道统一注入（续批泳道 B）：此前音频智能切分（语义切分）等入口靠
 * 宿主逐处注入 callTextModel，四个渲染点都没注入，按钮永远禁用。统一口径与
 * 提示词优化一致：resolveTextAssistModel 只在渠道就绪的文本模型里选
 * （textModel 优先、失效回退并记回设置），调用走 requestImageQuestion。
 * 无可用文本模型时 callTextModel 为 undefined，调用方必须明示原因并给
 * 设置入口（openSettings），不静默失败、不拿失效模型撞请求。
 */

export type TextAssistCall = {
    /** 生效文本模型（渠道编码值）；空串 = 无可用文本模型。 */
    model: string;
    modelLabel: string;
    /** prompt 进、回复文本出；无可用模型时 undefined。失败以 Error 原文抛出。 */
    callTextModel?: (prompt: string) => Promise<string>;
    /** 打开渠道/模型设置（无可用模型时的下一步入口）。 */
    openSettings: () => void;
};

export function createTextAssistCall(
    config: AiConfig,
    deps: {
        request: (config: AiConfig, prompt: string) => Promise<string>;
        /** 回退选中时记回 textModel（与提示词优化同口径）。 */
        onFellBack?: (model: string) => void;
        /** 空回复/占位回复时抛出的显形文案。 */
        emptyResultError: string;
        /** requestImageQuestion 空返回的占位文案，命中即按空回复处理。 */
        emptyPlaceholder?: string;
    },
): { model: string; fellBack: boolean; callTextModel?: (prompt: string) => Promise<string> } {
    const { model, fellBack } = resolveTextAssistModel(config);
    if (!model) return { model: "", fellBack: false };
    const callTextModel = async (prompt: string) => {
        if (fellBack) deps.onFellBack?.(model);
        const answer = await deps.request({ ...config, model }, prompt);
        if (!answer.trim() || (deps.emptyPlaceholder && answer.trim() === deps.emptyPlaceholder)) throw new Error(deps.emptyResultError);
        return answer;
    };
    return { model, fellBack, callTextModel };
}

export function useTextAssistCall(): TextAssistCall {
    const { t } = useTranslation();
    const effectiveConfig = useEffectiveConfig();
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);

    const assist = useMemo(
        () =>
            createTextAssistCall(effectiveConfig, {
                request: (config, prompt) => requestImageQuestion(config, [{ role: "user", content: prompt }], () => undefined),
                onFellBack: (model) => updateConfig("textModel", model),
                emptyResultError: t("canvas.promptPanel.assistEmptyResult"),
                emptyPlaceholder: t("apiErrors.noContent"),
            }),
        [effectiveConfig, t, updateConfig],
    );
    const openSettings = useCallback(() => openConfigDialog(true), [openConfigDialog]);

    return {
        model: assist.model,
        modelLabel: assist.model ? modelOptionLabel(effectiveConfig, assist.model) : "",
        callTextModel: assist.callTextModel,
        openSettings,
    };
}
