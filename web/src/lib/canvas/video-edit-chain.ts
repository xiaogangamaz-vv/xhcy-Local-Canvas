/**
 * 两步视频编辑链自动化（收尾批泳道 A 第 9 项；与泳道 B 同名项协调口径：
 * 本泳道做节点 UI 入口与链路触发面，编排逻辑在此一并完整实现，集成时去重）。
 * 链路：源视频 → 第一步配置（按指令编辑，源视频作参考）→ 中间视频 →
 * 第二步配置（以中间视频为参考精修）→ 成片。两步独立计费、顺序执行；
 * 第一步失败或无产物即停并点名，不拿坏输入跑第二步白扣费。
 * 建节点/生成由接线方注入（生产走既有配置节点 + handleGenerateNodeChecked），
 * 本模块只管顺序、进度与失败显形，便于假端点单测。
 */

export type VideoEditChainPlan = {
    step1Prompt: string;
    step2Prompt: string;
};

export type VideoEditChainPreset = {
    id: string;
    label: { zh: string; en: string };
    plan: { step1: { zh: string; en: string }; step2: { zh: string; en: string } };
};

export const VIDEO_EDIT_CHAIN_PRESETS: readonly VideoEditChainPreset[] = [
    {
        id: "restyle-polish",
        label: { zh: "换风格 + 精修", en: "Restyle + polish" },
        plan: {
            step1: { zh: "保持原视频的动作、构图与时长，把画面风格换成：", en: "Keep the motion, composition and duration; restyle the video to: " },
            step2: { zh: "在上一步结果基础上精修画质：修复闪烁与变形，提升清晰度与色彩一致性，不改变内容", en: "Polish the previous result: fix flicker and warping, improve sharpness and colour consistency without changing content" },
        },
    },
    {
        id: "subject-swap-polish",
        label: { zh: "换主体 + 融合", en: "Swap subject + blend" },
        plan: {
            step1: { zh: "保持原视频的动作与镜头，把主体替换为：", en: "Keep the motion and camera; replace the subject with: " },
            step2: { zh: "在上一步结果基础上让新主体与场景光影、透视自然融合，修复边缘与遮挡错误", en: "Blend the new subject into the scene lighting and perspective; fix edges and occlusion errors" },
        },
    },
    {
        id: "extend-polish",
        label: { zh: "续写 + 收尾", en: "Extend + finish" },
        plan: {
            step1: { zh: "从原视频结尾自然续写，延续动作与场景：", en: "Continue seamlessly from the end of the video, keeping motion and scene: " },
            step2: { zh: "在上一步结果基础上做收尾：节奏放缓、画面稳定，结尾自然停住", en: "Finish the previous result: ease the pace, stabilise the shot, and settle to a natural ending" },
        },
    },
];

export type VideoEditChainDeps = {
    /** 建一步的配置节点并连入上游，返回配置节点 id。 */
    createStep: (stepIndex: 1 | 2, prompt: string, upstreamNodeId: string) => string;
    /** 派发一步生成，返回产物节点 id；失败抛原文，无产物返回 undefined。 */
    runStep: (configNodeId: string, prompt: string) => Promise<string | undefined>;
    onProgress?: (stepIndex: 1 | 2, phase: "running" | "done") => void;
};

export type VideoEditChainOutcome =
    | { status: "succeeded"; step1ConfigId: string; step1ProductId: string; step2ConfigId: string; step2ProductId: string }
    | { status: "failed"; failedStep: 1 | 2; message: string; step1ConfigId?: string; step1ProductId?: string; step2ConfigId?: string };

export async function runVideoEditChain(sourceNodeId: string, plan: VideoEditChainPlan, deps: VideoEditChainDeps): Promise<VideoEditChainOutcome> {
    const step1Prompt = plan.step1Prompt.trim();
    const step2Prompt = plan.step2Prompt.trim();
    if (!step1Prompt || !step2Prompt) {
        return { status: "failed", failedStep: step1Prompt ? 2 : 1, message: "两步提示词都不能为空" };
    }
    const step1ConfigId = deps.createStep(1, step1Prompt, sourceNodeId);
    deps.onProgress?.(1, "running");
    let step1ProductId: string | undefined;
    try {
        step1ProductId = await deps.runStep(step1ConfigId, step1Prompt);
    } catch (error) {
        return { status: "failed", failedStep: 1, message: error instanceof Error ? error.message : String(error), step1ConfigId };
    }
    if (!step1ProductId) return { status: "failed", failedStep: 1, message: "第一步未产出视频，已停止（未跑第二步）", step1ConfigId };
    deps.onProgress?.(1, "done");

    const step2ConfigId = deps.createStep(2, step2Prompt, step1ProductId);
    deps.onProgress?.(2, "running");
    let step2ProductId: string | undefined;
    try {
        step2ProductId = await deps.runStep(step2ConfigId, step2Prompt);
    } catch (error) {
        return { status: "failed", failedStep: 2, message: error instanceof Error ? error.message : String(error), step1ConfigId, step1ProductId, step2ConfigId };
    }
    if (!step2ProductId) return { status: "failed", failedStep: 2, message: "第二步未产出视频", step1ConfigId, step1ProductId, step2ConfigId };
    deps.onProgress?.(2, "done");
    return { status: "succeeded", step1ConfigId, step1ProductId, step2ConfigId, step2ProductId };
}
