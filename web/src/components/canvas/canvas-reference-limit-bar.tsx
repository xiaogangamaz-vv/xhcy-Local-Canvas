import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export type CanvasReferenceLimitSwitchCandidate = {
    /** 候选模型值（可能是渠道编码形态），切换时原样写入节点 model。 */
    model: string;
    /** 展示名（调用方按 modelOptionLabel 组装）。 */
    label: string;
    limit: number;
};

type CanvasReferenceLimitBarProps = {
    /** 当前模型展示名。 */
    modelLabel: string;
    limit: number;
    /** 本次真正会发送的参考图数（与 dispatch 合并去重后的 referenceImages 同口径，含源图）。 */
    referenceCount: number;
    excess: number;
    /** referenceCount 是否含本节点原图（图片节点编辑自身时源图也占一个参考位）。 */
    includesSourceReference?: boolean;
    switchCandidates: CanvasReferenceLimitSwitchCandidate[];
    disabled?: boolean;
    /** 「只用前 N 个」单独禁用（如提示词为空时点了也不会生成）；切模型不受影响。 */
    useFirstDisabled?: boolean;
    /** 只用前 limit 张生成（调用方经 onGenerate options.referenceLimit 显式截断，不静默丢图）。 */
    onUseFirst: () => void;
    onSwitchModel: (model: string) => void;
};

/**
 * 参考图超限警告条：点名模型/上限/当前数/超出数，给「只用前 N 个生成」与
 * 逐个「切换到 X（支持 N 张）」出口；无可切换模型时明说，不留死路。
 * 颜色只走画布主题变量（error 边框/图标 + node 文本），按钮扁平无底色。
 */
export function CanvasReferenceLimitBar({ modelLabel, limit, referenceCount, excess, includesSourceReference = false, switchCandidates, disabled = false, useFirstDisabled = false, onUseFirst, onSwitchModel }: CanvasReferenceLimitBarProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonClassName = "rounded-full border bg-transparent px-2.5 py-1 text-xs transition enabled:hover:bg-black/5 enabled:dark:hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-45";
    return (
        <div role="alert" className="mt-2 rounded-xl border px-3 py-2" style={{ background: theme.node.panel, borderColor: theme.error.border, color: theme.node.text }}>
            <div className="flex items-start gap-2 text-xs leading-5">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" style={{ color: theme.error.strong }} />
                <span>
                    {t("canvas.referenceLimit.overLimit", { model: modelLabel, limit, count: referenceCount, excess })}
                    {includesSourceReference ? <span style={{ color: theme.node.muted }}> {t("canvas.referenceLimit.includesSource")}</span> : null}
                </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-5">
                <button type="button" className={buttonClassName} style={{ borderColor: theme.toolbar.border, color: theme.node.text }} disabled={disabled || useFirstDisabled} onClick={onUseFirst}>
                    {t("canvas.referenceLimit.useFirst", { count: limit })}
                </button>
                {switchCandidates.map((candidate) => (
                    <button key={candidate.model} type="button" className={buttonClassName} style={{ borderColor: theme.toolbar.border, color: theme.node.text }} disabled={disabled} onClick={() => onSwitchModel(candidate.model)}>
                        {t("canvas.referenceLimit.switchTo", { model: candidate.label, limit: candidate.limit })}
                    </button>
                ))}
                {!switchCandidates.length ? (
                    <span className="text-xs" style={{ color: theme.node.muted }}>
                        {t("canvas.referenceLimit.noSwitchCandidate")}
                    </span>
                ) : null}
            </div>
        </div>
    );
}
