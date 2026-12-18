/**
 * Slash 快捷指令（LibTV 对照补齐）：生成面板提示词框输入 / 弹出指令菜单，
 * 挂已有预设（多机位九宫格/剧情四宫格/25 宫格连贯分镜/电影级光影矫正/
 * 角色三视图/画面推演 ±3·5 秒）。选中只预填提示词与参数，不自动发送生成。
 *
 * 与 Agent 输入框的 / 选 Skill 语义不同：那是 Agent 对话面，本模块只服务
 * 生成面板（节点提示词面板 + 配置节点 composer），两处输入框互不影响。
 * 预设提示词复用 image-presets / character-studio 既有组装，不另写一份。
 */

import { buildCharacterSheetPrompt } from "./character-studio";
import { buildImagePresetPrompt, imagePresetDefaultValues, type ImagePresetId } from "./image-presets";
import type { Subject } from "./subject-library";
import type { CanvasGenerationMode, CanvasNodeMetadata } from "@/types/canvas";

export type SlashCommandId = "multiAngleGrid" | "storyGrid" | "storyboardGrid25" | "lightingCorrection" | "characterTurnaround" | "scenePlus3" | "sceneMinus3" | "scenePlus5" | "sceneMinus5";

export type SlashCommand = {
    id: SlashCommandId;
    label: { zh: string; en: string };
    hint: { zh: string; en: string };
    /** 适用的生成模式；不在列的模式下菜单不出现该指令。 */
    modes: CanvasGenerationMode[];
    /** 过滤别名（中英/拼音首字母式简写），与 label 一起参与菜单过滤。 */
    aliases: string[];
};

export const SLASH_COMMANDS: SlashCommand[] = [
    {
        id: "multiAngleGrid",
        label: { zh: "多机位九宫格", en: "Multi-angle 3×3 grid" },
        hint: { zh: "同一主体九个机位一张图，预填提示词+1:1", en: "Nine camera angles in one image; fills prompt + 1:1" },
        modes: ["image"],
        aliases: ["九宫格", "多机位", "jiugongge", "grid9", "angles"],
    },
    {
        id: "storyGrid",
        label: { zh: "剧情推演四宫格", en: "Story 2×2 grid" },
        hint: { zh: "起承转合四格连环画，预填提示词+1:1", en: "Four-panel story arc; fills prompt + 1:1" },
        modes: ["image"],
        aliases: ["四宫格", "剧情", "sigongge", "grid4", "story"],
    },
    {
        id: "storyboardGrid25",
        label: { zh: "25宫格连贯分镜", en: "25-panel storyboard" },
        hint: { zh: "5×5 连贯分镜草稿，预填提示词+1:1", en: "5×5 continuous storyboard draft; fills prompt + 1:1" },
        modes: ["image"],
        aliases: ["25宫格", "分镜", "storyboard", "grid25"],
    },
    {
        id: "lightingCorrection",
        label: { zh: "电影级光影矫正", en: "Cinematic lighting fix" },
        hint: { zh: "修正曝光/色偏/死黑，不改内容，预填提示词", en: "Fix exposure/color/shadows without changing content" },
        modes: ["image"],
        aliases: ["光影", "矫正", "打光", "lighting", "relight"],
    },
    {
        id: "characterTurnaround",
        label: { zh: "角色三视图", en: "Character turnaround" },
        hint: { zh: "正面/侧面/背面全身设定表，预填提示词+16:9", en: "Front/side/back full-body sheet; fills prompt + 16:9" },
        modes: ["image"],
        aliases: ["三视图", "设定表", "turnaround", "character"],
    },
    { id: "scenePlus3", label: { zh: "画面推演 +3秒", en: "Scene +3s" }, hint: { zh: "推演到 3 秒后的画面状态，预填提示词", en: "Project the scene 3 seconds later" }, modes: ["image", "video"], aliases: ["推演", "+3", "3秒", "later3"] },
    { id: "sceneMinus3", label: { zh: "画面推演 -3秒", en: "Scene -3s" }, hint: { zh: "回推到 3 秒前的画面状态，预填提示词", en: "Project the scene 3 seconds earlier" }, modes: ["image", "video"], aliases: ["推演", "-3", "3秒前", "earlier3"] },
    { id: "scenePlus5", label: { zh: "画面推演 +5秒", en: "Scene +5s" }, hint: { zh: "推演到 5 秒后的画面状态，预填提示词", en: "Project the scene 5 seconds later" }, modes: ["image", "video"], aliases: ["推演", "+5", "5秒", "later5"] },
    { id: "sceneMinus5", label: { zh: "画面推演 -5秒", en: "Scene -5s" }, hint: { zh: "回推到 5 秒前的画面状态，预填提示词", en: "Project the scene 5 seconds earlier" }, modes: ["image", "video"], aliases: ["推演", "-5", "5秒前", "earlier5"] },
];

export function slashCommandsForMode(mode: CanvasGenerationMode): SlashCommand[] {
    return SLASH_COMMANDS.filter((command) => command.modes.includes(mode));
}

/** 菜单过滤：空查询全列；否则 label/别名子串命中（大小写不敏感）。 */
export function filterSlashCommands(query: string, mode: CanvasGenerationMode): SlashCommand[] {
    const commands = slashCommandsForMode(mode);
    const needle = query.trim().toLowerCase();
    if (!needle) return commands;
    return commands.filter((command) => [command.label.zh, command.label.en, ...command.aliases].some((text) => text.toLowerCase().includes(needle)));
}

const PRESET_FIELD: Partial<Record<SlashCommandId, { preset: ImagePresetId; field: string }>> = {
    multiAngleGrid: { preset: "multiAngleGrid", field: "subject" },
    storyGrid: { preset: "storyGrid", field: "story" },
    storyboardGrid25: { preset: "storyboardGrid25", field: "story" },
    lightingCorrection: { preset: "lightingCorrection", field: "extra" },
};

const SCENE_SECONDS: Partial<Record<SlashCommandId, number>> = { scenePlus3: 3, sceneMinus3: -3, scenePlus5: 5, sceneMinus5: -5 };

export type SlashApplyResult = {
    prompt: string;
    /** 预填的节点参数（画幅等）；无参数指令为空对象。 */
    configPatch: Partial<CanvasNodeMetadata>;
};

/**
 * 应用指令：currentPrompt 是去掉 /查询 后的现有提示词。
 * 宫格/光影/三视图把现有文本作主体/剧情并入预设提示词（替换为预设全文）；
 * 画面推演保留原文、尾部追加推演要求。永不触发生成。
 */
export function applySlashCommand(id: SlashCommandId, currentPrompt: string, lang: "zh" | "en" = "zh"): SlashApplyResult {
    const existing = (currentPrompt || "").trim();
    const preset = PRESET_FIELD[id];
    if (preset) {
        const values = { ...imagePresetDefaultValues(preset.preset), ...(existing ? { [preset.field]: existing } : {}) };
        const gridLike = id !== "lightingCorrection";
        return { prompt: buildImagePresetPrompt(preset.preset, values), configPatch: gridLike ? { size: "1:1" } : {} };
    }
    if (id === "characterTurnaround") {
        const subject: Subject = {
            id: "slash-turnaround",
            name: existing || (lang === "en" ? "the character" : "角色"),
            kind: "character",
            profile: { appearance: "", outfit: "", personality: "" },
            lockImages: [],
            tags: [],
            createdAt: "",
            updatedAt: "",
        };
        const sheet = buildCharacterSheetPrompt(subject, "turnaround", lang);
        return { prompt: existing ? `${sheet}\n${lang === "en" ? "Character" : "角色"}：${existing}` : sheet, configPatch: { size: "16:9" } };
    }
    const seconds = SCENE_SECONDS[id] ?? 3;
    const fragment =
        lang === "en"
            ? seconds > 0
                ? `Project this exact scene ${seconds} seconds later: same camera, composition, characters and lighting, only the action and state have naturally progressed by ${seconds} seconds.`
                : `Project this exact scene ${-seconds} seconds earlier: same camera, composition, characters and lighting, showing the state ${-seconds} seconds before this moment.`
            : seconds > 0
              ? `画面推演：保持同一机位、构图、人物与光线，推演到 ${seconds} 秒后的画面状态，动作与状态按 ${seconds} 秒的自然进程推进，不要跳切到别的场景。`
              : `画面推演：保持同一机位、构图、人物与光线，回推到 ${-seconds} 秒前的画面状态，呈现这一刻发生之前 ${-seconds} 秒的样子，不要跳切到别的场景。`;
    return { prompt: existing ? `${existing}\n${fragment}` : fragment, configPatch: {} };
}

/** 光标前文本里的 /查询 触发：/ 须在行首或空白后，查询不含空白与斜杠。 */
export function matchSlashQuery(textBeforeCaret: string): string | null {
    const match = /(?:^|[\s\n])\/([^\s/]*)$/.exec(textBeforeCaret);
    return match ? match[1] : null;
}
