/**
 * 提示词优化/翻译与 AI 改写预设的指令组装（ComfyReel 电商批）。
 * 纯函数：只拼发给文本模型的指令与填入提示词框的改写要求，不发请求、不读配置。
 * 调用方（生成面板）经既有文本渠道 requestImageQuestion 发送，结果回填提示词框
 * 供用户核对，不自动生成。指令正文是发给模型的内容（中文），界面文案走 i18n。
 */

export type PromptAssistAction = "optimize" | "translate";
export type PromptAssistMode = "image" | "text" | "video";
export type PromptAssistMessage = { role: "user"; content: string };

const PRESERVE_MARKERS = "提示词中的 @ 引用、/图片N 等参考标记、品牌名、数字与专有名词必须原样保留，不得改写或删除。";
const OUTPUT_ONLY = "只输出改写后的提示词正文，不要解释、不要加标题、不要用代码块包裹。";

const OPTIMIZE_INSTRUCTIONS: Record<PromptAssistMode, string> = {
    image: `请把下面这段生图提示词改写成更完整、更适合 AI 生图模型的提示词：保留原意与主体不变，补齐主体细节、构图与视角、风格、光线、色彩、材质、背景与画面氛围；原文已明确的约束（如产品外观、文字内容）不得改动，不要编造原文没有的品牌、文字或人物。保持与原文相同的语言。${PRESERVE_MARKERS}${OUTPUT_ONLY}`,
    video: `请把下面这段生视频提示词改写成更完整、更适合 AI 生视频模型的提示词：保留原意与主体不变，补齐主体与动作过程、景别与镜头运动、节奏、光线、色彩与风格；原文已明确的约束不得改动，不要编造原文没有的品牌、文字或人物。保持与原文相同的语言。${PRESERVE_MARKERS}${OUTPUT_ONLY}`,
    text: `请把下面这段文本生成要求改写得更清晰完整：保留原意与全部已有要求，补齐目标、受众、结构、语气、篇幅与输出格式等缺失要素，不要编造原文没有的事实、数字或承诺。保持与原文相同的语言。${PRESERVE_MARKERS}${OUTPUT_ONLY}`,
};

export type TranslateDirection = "zh-to-en" | "en-to-zh";

/**
 * 中英互译自动判向：汉字占比足够高判为中文→英文，否则英文→中文。
 * 混合文本（如中文提示词夹英文术语）以汉字与拉丁字母数量对比为准。
 */
export function detectTranslateDirection(prompt: string): TranslateDirection {
    const cjk = (prompt.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length;
    const latin = (prompt.match(/[A-Za-z]/g) || []).length;
    return cjk > 0 && cjk * 2 >= latin ? "zh-to-en" : "en-to-zh";
}

/** 组装优化/翻译请求消息（单条 user 消息，与反推提示词预设同口径）。 */
export function buildPromptAssistMessages(input: { action: PromptAssistAction; mode: PromptAssistMode; prompt: string }): PromptAssistMessage[] {
    const prompt = input.prompt.trim();
    if (input.action === "translate") {
        const direction = detectTranslateDirection(prompt);
        const target = direction === "zh-to-en" ? "英文" : "中文";
        return [
            {
                role: "user",
                content: `请把下面这段提示词翻译成${target}：忠实原意，保留原有分行与结构。${PRESERVE_MARKERS}只输出译文正文，不要解释、不要加标题、不要用代码块包裹。\n\n原文：\n${prompt}`,
            },
        ];
    }
    return [{ role: "user", content: `${OPTIMIZE_INSTRUCTIONS[input.mode]}\n\n原提示词：\n${prompt}` }];
}

/**
 * 清理模型回填结果：去掉整体包裹的代码块围栏与首尾空白。
 * 只处理「整段被围栏包裹」的情况，正文内部的代码块不动。
 */
export function cleanPromptAssistResult(text: string): string {
    const trimmed = text.trim();
    const fenced = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(trimmed);
    return (fenced ? fenced[1] : trimmed).trim();
}

export type RewritePresetId = "polish" | "condenseHalf" | "expand" | "storyboard" | "translate";

/**
 * AI 改写预设指令（文本模式菜单点选后填入提示词框，用户核对后自行生成）。
 * 与文本模式生成拼输入的口径一致：节点已有正文时生成侧会把正文作为「原文」
 * 与提示词框内容一起发给模型（editTextPrompt），连线文本则拼在提示词之后；
 * 因此指令只写改写要求本身，不内嵌原文（提示词框里已有草稿时见下）。
 */
export const REWRITE_PRESET_INSTRUCTIONS: Record<RewritePresetId, string> = {
    polish: "请润色所给文本：保持原意与信息完整，优化措辞、句式与流畅度，修正语病，只输出润色后的全文，不要解释。",
    condenseHalf: "请把所给文本精简到约一半篇幅：保留关键信息、数字与专有名词，删去重复与次要修饰，只输出精简后的全文，不要解释。",
    expand: "请扩写所给文本：补充细节、例子与过渡，使内容更完整充实，但不要编造原文没有的事实、数字或承诺，只输出扩写后的全文，不要解释。",
    storyboard: "请把所给文本拆成分镜：逐镜列出镜号、景别、画面内容、人物动作、台词（如有）与时长建议，保持剧情顺序与原意，只输出分镜表，不要解释。",
    translate: "请翻译所给文本：原文是中文就译成英文，原文是英文就译成中文；忠实原意，保留分行结构、数字与专有名词，只输出译文，不要解释。",
};

export const REWRITE_PRESET_IDS = Object.keys(REWRITE_PRESET_INSTRUCTIONS) as RewritePresetId[];

/**
 * 点选改写预设时填入提示词框的文本。
 * - 提示词框为空：只填改写指令（原文来自节点正文/连线文本，生成侧自动拼入）。
 * - 框里已有草稿且无既有原文（hasSourceText=false）：指令 + 草稿作「原文」，不丢用户输入。
 * - 框里已有内容且已有原文：指令 + 原内容作「补充要求」。
 * - 框里已是某个预设指令（可带原文/补充要求）：先剥掉旧指令再套新预设，避免指令叠指令。
 */
export function buildRewritePresetPrompt(presetId: RewritePresetId, currentPrompt: string, options: { hasSourceText?: boolean } = {}): string {
    const instruction = REWRITE_PRESET_INSTRUCTIONS[presetId];
    let draft = currentPrompt.trim();
    for (const known of Object.values(REWRITE_PRESET_INSTRUCTIONS)) {
        if (draft === known) {
            draft = "";
            break;
        }
        if (draft.startsWith(`${known}\n`)) {
            draft = draft.slice(known.length).trim();
            break;
        }
    }
    draft = draft.replace(/^(原文|补充要求)：\n?/, "").trim();
    if (!draft) return instruction;
    return options.hasSourceText ? `${instruction}\n\n补充要求：\n${draft}` : `${instruction}\n\n原文：\n${draft}`;
}
