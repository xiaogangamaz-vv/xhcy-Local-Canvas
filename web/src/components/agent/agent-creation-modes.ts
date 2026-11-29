import type { AgentCreationMode } from "@/stores/use-agent-store";

// 创作模式沿用 xhcy-canvas 助手侧栏（assistant-rail）的模式定义与文案：
// free 自由对话、script-original 剧本原创、script-adapt 剧本改编、direct 导演执导、prompt-optimize 批量优化提示词。
// 发送时把 promptPrefix 作为简短指令前缀拼到 prompt 最前面，内置与 Codex 通道共用。
export const AGENT_CREATION_MODES: Array<{ value: AgentCreationMode; labelKey: string; promptPrefix: string }> = [
    { value: "free", labelKey: "agent.modes.free", promptPrefix: "" },
    {
        value: "script-original",
        labelKey: "agent.modes.scriptOriginal",
        promptPrefix: "当前模式：剧本原创。请根据我的想法创作原创剧本：先给出故事梗概、人物设定和分场大纲，再逐场写出完整剧本（场景、动作与对白）。",
    },
    {
        value: "script-adapt",
        labelKey: "agent.modes.scriptAdapt",
        promptPrefix: "当前模式：剧本改编。请基于我提供的故事内容进行改编：保留核心人物与情节，按我的改编要求调整结构、节奏与对白，输出完整剧本。",
    },
    {
        value: "direct",
        labelKey: "agent.modes.direct",
        promptPrefix: "当前模式：导演执导。请以导演视角直接产出可执行成品：给出分镜表（镜头号、景别、运镜、画面内容、时长与台词），不要只停留在大纲。",
    },
    {
        value: "prompt-optimize",
        labelKey: "agent.modes.promptOptimize",
        promptPrefix: "当前模式：批量优化提示词。请逐条优化我给出的提示词：保留原意，补全主体、场景、镜头、光线与材质细节；每条先输出优化后的版本，再用一句话说明改动。",
    },
];

export function withCreationModePrefix(prompt: string, mode: AgentCreationMode) {
    const prefix = AGENT_CREATION_MODES.find((item) => item.value === mode)?.promptPrefix || "";
    return prefix && prompt ? `${prefix}\n\n${prompt}` : prompt;
}
