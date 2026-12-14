/**
 * 剧本入口与导出（ComfyReel 第三批泳道 A）：剧本空状态入口规划、分镜表节点卡汇总、
 * 剧本 CSV 导出、剧本参数与预设、写作输入限额判定。
 *
 * 口径与边界：
 * - 空状态入口只建节点/填指令，绝不自动调用模型（付费生成必须由用户在节点面板
 * 明确点生成）；指令文本是模型侧文案（中文常量，与 image-presets 同性质），
 * UI 文案走 i18n（canvas.storyboardPanel.entry.*）。
 * - 写作输入限额图≤9/视频≤1 是 ComfyReel 的口径，本仓库没有写作模型附件能力的
 * 声明面（AiTextMessage 只有 text/image_url 两种内容，无视频附件类型），
 * 故只做提示判定、不硬拦生成；视频连入文本节点由连线准入拒绝并明示原因
 * （canvas-node-geometry），配置节点文本模式下视频参考按未用置灰
 * （reference-usage 的 videoWriting 原因）。
 * - 剧本参数挂分镜表节点 metadata.scriptParams（version 1，读出经
 * sanitizeScriptParams 消毒）；预设库走 localforage 独立键 + version 信封，
 * 损坏/未知版本整份拒绝并标记 corrupt，不静默裁剪、不覆盖原文。
 */

import { saveAs } from "file-saver";
import { nanoid } from "nanoid";

import { localForageStorage } from "@/lib/localforage-storage";
import { findStoryboardMirrorNodes, type StoryboardMirror } from "./storyboard-mirror";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

// ---------------------------------------------------------------- 剧本参数

export const SCRIPT_ASPECT_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4"] as const;
export type ScriptAspectRatio = (typeof SCRIPT_ASPECT_RATIOS)[number];

export type ScriptParams = {
    version: 1;
    aspectRatio: ScriptAspectRatio;
    /** 默认单镜时长（秒），与分镜镜像时长钳制口径一致：5–15 整数。 */
    shotDurationSec: number;
    /** 风格/题材指令（自由文本，入口指令与预设套用时带上）；可空。 */
    styleInstruction: string;
};

export const DEFAULT_SCRIPT_PARAMS: ScriptParams = { version: 1, aspectRatio: "16:9", shotDurationSec: 8, styleInstruction: "" };

/** 消毒未知数据为 ScriptParams；非法字段逐项回退默认值，永不抛错。 */
export function sanitizeScriptParams(value: unknown): ScriptParams {
    if (!value || typeof value !== "object" || Array.isArray(value)) return { ...DEFAULT_SCRIPT_PARAMS };
    const raw = value as Record<string, unknown>;
    const aspectRatio = SCRIPT_ASPECT_RATIOS.includes(raw.aspectRatio as ScriptAspectRatio) ? (raw.aspectRatio as ScriptAspectRatio) : DEFAULT_SCRIPT_PARAMS.aspectRatio;
    const duration = typeof raw.shotDurationSec === "number" && Number.isFinite(raw.shotDurationSec) ? Math.min(15, Math.max(5, Math.round(raw.shotDurationSec))) : DEFAULT_SCRIPT_PARAMS.shotDurationSec;
    const styleInstruction = typeof raw.styleInstruction === "string" ? raw.styleInstruction.slice(0, 500) : "";
    return { version: 1, aspectRatio, shotDurationSec: duration, styleInstruction };
}

// ---------------------------------------------------------------- 预设库

export const SCRIPT_PRESET_STORAGE_KEY = "xhcy-canvas:script_presets";
export const SCRIPT_PRESET_VERSION = 1;

export type ScriptPreset = {
    id: string;
    name: string;
    params: ScriptParams;
    createdAt: string;
    updatedAt: string;
};

type PresetStorage = Pick<typeof localForageStorage, "getItem" | "setItem" | "removeItem">;

export function serializeScriptPresets(presets: readonly ScriptPreset[]): string {
    return JSON.stringify({ version: SCRIPT_PRESET_VERSION, presets });
}

/** 严格解析预设库信封：版本不对/结构坏返回 null（调用方标记 corrupt，不覆盖原文）。 */
export function parseScriptPresets(raw: unknown): ScriptPreset[] | null {
    let value = raw;
    if (typeof raw === "string") {
        if (!raw.trim()) return [];
        try {
            value = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    if (value === null || value === undefined) return [];
    if (typeof value !== "object" || Array.isArray(value)) return null;
    const envelope = value as Record<string, unknown>;
    if (envelope.version !== SCRIPT_PRESET_VERSION || !Array.isArray(envelope.presets)) return null;
    const presets: ScriptPreset[] = [];
    for (const item of envelope.presets) {
        if (!item || typeof item !== "object" || Array.isArray(item)) return null;
        const record = item as Record<string, unknown>;
        if (typeof record.id !== "string" || !record.id || typeof record.name !== "string" || !record.name.trim()) return null;
        presets.push({
            id: record.id,
            name: record.name,
            params: sanitizeScriptParams(record.params),
            createdAt: typeof record.createdAt === "string" ? record.createdAt : "",
            updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
        });
    }
    return presets;
}

export async function loadScriptPresets(storage: PresetStorage = localForageStorage): Promise<{ presets: ScriptPreset[]; corrupt: boolean }> {
    const raw = await storage.getItem(SCRIPT_PRESET_STORAGE_KEY);
    const presets = parseScriptPresets(raw);
    return presets ? { presets, corrupt: false } : { presets: [], corrupt: true };
}

export async function saveScriptPresets(presets: readonly ScriptPreset[], storage: PresetStorage = localForageStorage): Promise<void> {
    await storage.setItem(SCRIPT_PRESET_STORAGE_KEY, serializeScriptPresets(presets));
}

/** 新增预设（同名覆盖旧预设的参数并保留 id/createdAt）；返回新数组，不改入参。 */
export function upsertScriptPreset(presets: readonly ScriptPreset[], name: string, params: ScriptParams, now = new Date().toISOString(), id = nanoid()): ScriptPreset[] {
    const trimmed = name.trim();
    if (!trimmed) return [...presets];
    const existing = presets.find((preset) => preset.name === trimmed);
    if (existing) {
        return presets.map((preset) => (preset.id === existing.id ? { ...preset, params: sanitizeScriptParams(params), updatedAt: now } : preset));
    }
    return [...presets, { id, name: trimmed, params: sanitizeScriptParams(params), createdAt: now, updatedAt: now }];
}

export function removeScriptPreset(presets: readonly ScriptPreset[], id: string): ScriptPreset[] {
    return presets.filter((preset) => preset.id !== id);
}

// ---------------------------------------------------------------- 节点卡汇总

export type StoryboardSummary = { shotCount: number; totalDurationSec: number; missingDurationCount: number };

/** 分镜表节点卡汇总：镜头数 + 总时长（缺时长的镜头不计入总时长并单独计数显形）。 */
export function summarizeStoryboard(mirror: StoryboardMirror | null | undefined): StoryboardSummary {
    const shots = Array.isArray(mirror?.shots) ? mirror.shots : [];
    let total = 0;
    let missing = 0;
    for (const shot of shots) {
        if (typeof shot?.duration === "number" && Number.isFinite(shot.duration)) total += shot.duration;
        else missing += 1;
    }
    return { shotCount: shots.length, totalDurationSec: total, missingDurationCount: missing };
}

// ---------------------------------------------------------------- 空状态入口

export type ScriptEntryKind = "characterStoryboard" | "writeOwn" | "longFormEpisodes";

export const SCRIPT_ENTRY_KINDS: readonly ScriptEntryKind[] = ["characterStoryboard", "writeOwn", "longFormEpisodes"];

function paramsLine(params: ScriptParams): string {
    const style = params.styleInstruction.trim();
    return `画幅 ${params.aspectRatio}，默认单镜时长 ${params.shotDurationSec} 秒${style ? `；风格要求：${style}` : ""}。`;
}

/** 入口指令文本：填进新建文本节点，用户核对/补全后在面板点生成才调用模型。 */
export function buildScriptEntryInstruction(kind: ScriptEntryKind, options: { characterNames?: readonly string[]; params?: ScriptParams } = {}): string {
    const params = sanitizeScriptParams(options.params);
    const tail = "输出分镜表：每镜一行，含镜号、景别、时长（秒）、场景、出场角色、台词与说话人、分镜图提示词、视频运动提示词。先只输出分镜表文本，不要直接生成图片或视频。";
    if (kind === "characterStoryboard") {
        const names = (options.characterNames ?? []).map((name) => name.trim()).filter(Boolean);
        const cast = names.length ? `出场角色：${names.join("、")}（角色设定与锁定图已连入本节点，生成时一并参考）。` : "请先在连入的角色节点里填好角色名、设定与锁定图。";
        return `请根据连入的角色，为下面这个故事生成分镜脚本。${cast}\n故事梗概：（在此填写故事梗概）\n${paramsLine(params)}\n${tail}`;
    }
    if (kind === "longFormEpisodes") {
        return `请把下面的长篇文本改编成短剧分集大纲，再逐集拆分镜。先输出分集大纲（每集一句话钩子 + 本集核心冲突），等我确认后再展开第一集分镜，不要一次写完全部集数。\n${paramsLine(params)}\n${tail}\n长篇原文：（在此粘贴长篇原文）`;
    }
    return `（在此编写剧本正文：场次标题、动作描写、台词行，格式为说话人加冒号加台词。写完后可在分镜进度面板点「从剧本生成草稿」，或选中本节点让模型拆分镜。）\n${paramsLine(params)}`;
}

export type ScriptEntryNodePlan = {
    type: CanvasNodeType;
    /** i18n key 后缀（canvas.storyboardPanel.entry.nodeTitle.<key>），标题由组件翻译。 */
    titleKey: ScriptEntryKind | "character";
    /** 填入节点正文的指令/占位文本；空字符串表示留空让用户自己写。 */
    content: string;
    /** 是否带空分镜镜像（新建分镜表节点）。 */
    storyboardEmpty?: boolean;
};

export type ScriptEntryPlan = {
    nodes: ScriptEntryNodePlan[];
    /** 需要连入指令节点的已有角色节点 id（角色生成分镜时）。 */
    connectCharacterIds: string[];
};

/**
 * 入口规划（纯函数）：决定建哪些节点、连哪些已有角色。
 * - characterStoryboard：指令文本节点；画布已有角色则全部连入，没有则先建一个空角色节点待填。
 * - writeOwn：还没有分镜表时建空分镜表节点（自己往里写/拆）；已有分镜表时建剧本正文文本节点。
 * - longFormEpisodes：指令文本节点（长篇原文粘贴位在指令里）。
 */
export function planScriptEntry(kind: ScriptEntryKind, nodes: readonly CanvasNodeData[], params?: ScriptParams): ScriptEntryPlan {
    const characters = (nodes || []).filter((node) => node.type === CanvasNodeType.Character);
    const hasBoard = findStoryboardMirrorNodes(nodes || []).length > 0;
    if (kind === "characterStoryboard") {
        const instruction: ScriptEntryNodePlan = {
            type: CanvasNodeType.Text,
            titleKey: kind,
            content: buildScriptEntryInstruction(kind, { characterNames: characters.map((node) => node.title), params }),
        };
        if (characters.length) return { nodes: [instruction], connectCharacterIds: characters.map((node) => node.id) };
        return { nodes: [{ type: CanvasNodeType.Character, titleKey: "character", content: "" }, instruction], connectCharacterIds: [] };
    }
    if (kind === "writeOwn") {
        if (!hasBoard) return { nodes: [{ type: CanvasNodeType.Text, titleKey: kind, content: "", storyboardEmpty: true }], connectCharacterIds: [] };
        return { nodes: [{ type: CanvasNodeType.Text, titleKey: kind, content: buildScriptEntryInstruction(kind, { params }) }], connectCharacterIds: [] };
    }
    return { nodes: [{ type: CanvasNodeType.Text, titleKey: kind, content: buildScriptEntryInstruction(kind, { params }) }], connectCharacterIds: [] };
}

// ---------------------------------------------------------------- 写作输入限额

/** ComfyReel 写作输入口径：图≤9、视频≤1。本仓库未核到写作模型附件上限声明，只提示不硬拦。 */
export const WRITING_IMAGE_LIMIT = 9;
export const WRITING_VIDEO_LIMIT = 1;

export type WritingInputEvaluation = {
    imageCount: number;
    videoCount: number;
    imageOver: boolean;
    videoOver: boolean;
    /** 视频附件当前不会发送给写作模型（无视频附件类型/能力声明），连入即明示。 */
    videoUnsupported: boolean;
};

export function evaluateWritingInput(input: { imageCount?: number; videoCount?: number }): WritingInputEvaluation {
    const count = (value: number | undefined) => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);
    const imageCount = count(input.imageCount);
    const videoCount = count(input.videoCount);
    return {
        imageCount,
        videoCount,
        imageOver: imageCount > WRITING_IMAGE_LIMIT,
        videoOver: videoCount > WRITING_VIDEO_LIMIT,
        videoUnsupported: videoCount > 0,
    };
}

// ---------------------------------------------------------------- CSV 导出

export type ScriptCsvRow = {
    no: number;
    title: string;
    shotSize: string;
    durationSec: string;
    scene: string;
    characters: string;
    characterDescriptions: string;
    characterImages: string;
    speaker: string;
    dialogue: string;
    imagePrompt: string;
    videoPrompt: string;
    state: string;
};

export const SCRIPT_CSV_HEADERS: readonly (keyof ScriptCsvRow)[] = ["no", "title", "shotSize", "durationSec", "scene", "characters", "characterDescriptions", "characterImages", "speaker", "dialogue", "imagePrompt", "videoPrompt", "state"];

/** 角色图列：只写可移植引用（http(s) 地址或本地存储键），不把 data:/blob: 大串塞进 CSV。 */
function characterImageRef(node: CanvasNodeData): string {
    const content = node.metadata?.content || "";
    if (/^https?:\/\//i.test(content)) return content;
    return node.metadata?.storageKey || "";
}

/** 提示词列：优先产物节点生成时记下的 prompt；没有产物时按镜头字段拼一条可改的草稿提示词。 */
function shotPrompt(kind: "image" | "video", product: CanvasNodeData | undefined, fallbackParts: string[]): string {
    const recorded = product?.metadata?.prompt?.trim();
    if (recorded) return recorded;
    const base = fallbackParts
        .map((part) => part.trim())
        .filter(Boolean)
        .join("，");
    if (!base) return "";
    return kind === "image" ? base : `${base}，镜头运动自然连贯`;
}

/** 从画布节点组装剧本 CSV 行；没有有效分镜镜像返回 null（与镜头表同一读取入口，只导出第一个分镜表）。 */
export function buildScriptCsvRows(nodes: CanvasNodeData[]): ScriptCsvRow[] | null {
    const found = findStoryboardMirrorNodes(nodes || []);
    if (!found.length) return null;
    const { mirror } = found[0];
    const byId = new Map((nodes || []).map((node) => [node.id, node]));
    return mirror.shots.map((shot) => {
        const characters = (shot.characterNodeIds ?? []).map((id) => byId.get(id)).filter((node): node is CanvasNodeData => Boolean(node));
        const imageNode = shot.imageNodeId ? byId.get(shot.imageNodeId) : undefined;
        const videoNode = shot.videoNodeId ? byId.get(shot.videoNodeId) : undefined;
        const fallback = [shot.title || "", shot.sceneRef || "", shot.shotSize || ""];
        return {
            no: shot.no,
            title: shot.title || "",
            shotSize: shot.shotSize || "",
            durationSec: typeof shot.duration === "number" && Number.isFinite(shot.duration) ? String(shot.duration) : "",
            scene: shot.sceneRef || "",
            characters: characters
                .map((node) => node.title)
                .filter(Boolean)
                .join("；"),
            characterDescriptions: characters
                .map((node) => (node.metadata?.prompt || "").trim())
                .filter(Boolean)
                .join("；"),
            characterImages: characters.map(characterImageRef).filter(Boolean).join("；"),
            speaker: shot.speaker || "",
            dialogue: shot.dialogue || "",
            imagePrompt: shotPrompt("image", imageNode, fallback),
            videoPrompt: shotPrompt("video", videoNode, fallback),
            state: shot.state || "draft",
        };
    });
}

/** CSV 单元格转义（RFC 4180）：含引号/逗号/换行时整体加引号，内部引号翻倍。 */
export function escapeCsvCell(value: string | number): string {
    const text = String(value ?? "");
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** 组装 CSV 文本（CRLF 行尾 + UTF-8 BOM，Excel 直接打开不乱码）；表头由调用方按语言传入。 */
export function buildScriptCsv(rows: readonly ScriptCsvRow[], headers: readonly string[]): string {
    const lines = [headers.map(escapeCsvCell).join(",")];
    for (const row of rows) lines.push(SCRIPT_CSV_HEADERS.map((key) => escapeCsvCell(row[key])).join(","));
    return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** 组装并下载剧本 CSV；无分镜镜像返回 null，不下载任何文件。 */
export function downloadScriptCsv(nodes: CanvasNodeData[], projectTitle: string, headers: readonly string[]): { shotCount: number } | null {
    const rows = buildScriptCsvRows(nodes);
    if (!rows) return null;
    const base = (projectTitle.trim() || "未命名项目").replace(/[\\/:*?"<>|]/g, "_");
    saveAs(new Blob([buildScriptCsv(rows, headers)], { type: "text/csv;charset=utf-8" }), `${base}-剧本.csv`);
    return { shotCount: rows.length };
}
