import type { StoryboardMirror } from "@/lib/canvas/storyboard-mirror";
import type { DirectorSelection } from "@/lib/canvas/director-presets";
import type { ReferenceRole } from "@/lib/canvas/reference-roles";
import type { DirectorSceneState } from "@/lib/canvas/director3d/scene";
import type { ScriptParams } from "@/lib/canvas/script-entry";
import type { TextRichFormat } from "@/lib/canvas/text-rich-format";
import type { StoryboardGridState } from "@/lib/canvas/group-grid";

export type Position = {
    x: number;
    y: number;
};

export type ViewportTransform = {
    x: number;
    y: number;
    k: number;
};

export enum CanvasNodeType {
    Image = "image",
    Text = "text",
    Config = "config",
    Video = "video",
    Audio = "audio",
    Group = "group",
    Character = "character",
    Director3d = "director3d",
    Style = "style",
    Sequence = "sequence",
}

// Node types are open strings: built-ins use CanvasNodeType and plugins use "<pluginId>:<name>".
export type CanvasNodeTypeId = CanvasNodeType | (string & {});

export type CanvasNodeStatus = "idle" | "success" | "loading" | "error";
export type CanvasGenerationMode = "text" | "image" | "video" | "audio";
export type CanvasImageGenerationType = "generation" | "edit";

export type CanvasNodeImage = {
    id: string;
    status: CanvasNodeStatus;
    errorDetails?: string;
    content: string;
    storageKey?: string;
    naturalWidth: number;
    naturalHeight: number;
    bytes: number;
    mimeType: string;
};

export type CanvasNodeText = {
    id: string;
    status: CanvasNodeStatus;
    errorDetails?: string;
    content: string;
};

// 多结果堆叠（收尾批泳道 A）：视频/音频与图片 images、文本 texts 同口径的槽位数组。
// 节点 metadata.content/storageKey 始终镜像主槽位（primaryVideoId/primaryAudioId），
// 既有消费方（参考、下载、截帧、播放记录）不感知堆叠；槽位各自带状态与失败原文。
export type CanvasNodeVideo = {
    id: string;
    status: CanvasNodeStatus;
    errorDetails?: string;
    content: string;
    storageKey?: string;
    mimeType?: string;
    bytes?: number;
    durationMs?: number;
    naturalWidth?: number;
    naturalHeight?: number;
    videoTaskId?: string;
};

export type CanvasNodeAudio = {
    id: string;
    status: CanvasNodeStatus;
    errorDetails?: string;
    content: string;
    storageKey?: string;
    mimeType?: string;
    bytes?: number;
    durationMs?: number;
};

// 对比标记点选（收尾批泳道 A）：相对节点图面 0–1 坐标，生成时拼标记清单随提示词发送。
export type CanvasMarkPoint = { x: number; y: number };

// 图片标注（mask 编辑）笔触：持久化在节点 metadata，重开标注弹窗恢复为可撤销/续画的笔触（不压平）。
// 坐标为源图像素坐标；读出时经 lib/canvas/mask-strokes 消毒。
export type CanvasMaskStroke = { mode: "paint" | "erase"; size: number; points: { x: number; y: number }[] };

// 角色节点音色（角色卡形态批）：样本音频存本地媒体库（storageKey 供重开解析，url 为当次
// blob 地址）；克隆/设计成功后另记 voiceId（平台音色，可合成发声）。只增字段，老角色节点无此字段即未设置。
export type CharacterVoice = {
    source: "upload" | "canvas" | "clone" | "design";
    url?: string;
    storageKey?: string;
    mimeType?: string;
    durationMs?: number;
    name?: string;
    voiceId?: string;
};

export type CanvasNodeMetadata = {
    content?: string;
    composerContent?: string;
    prompt?: string;
    status?: CanvasNodeStatus;
    errorDetails?: string;
    // 上传占位（ComfyReel #8）：文件选定即落节点 status=loading，uploading 区分「上传中」与「生成中」文案；上传完成/失败后清除。
    uploading?: boolean;
    fontSize?: number;
    // 文本节点尺寸自适应开关（见 lib/canvas/text-node-size）：缺省/true = 按标题+正文派生宽高；
    // 用户手动拖拽改尺寸后写 false 并尊重该尺寸，悬停工具栏「恢复自适应」写回 true。
    textAutoSize?: boolean;
    generationMode?: CanvasGenerationMode;
    generationType?: CanvasImageGenerationType;
    model?: string;
    reasoningEffort?: "auto" | "low" | "medium" | "high" | "xhigh";
    // 文本生成参数（节点级覆盖）：未设置（undefined）即回退全局配置，全局也未设置则不发送。
    temperature?: number;
    topP?: number;
    maxTokens?: number;
    size?: string;
    quality?: string;
    background?: string;
    // 图片生成的 seed（字符串存整数，空/缺省 = 随机）与负面提示词：只对真支持的渠道下发
    // （平台渠道与 Gemini 渠道的口径见 services/api/image.ts 的渠道矩阵），结果节点同名字段是当次留痕。
    seed?: string;
    negativePrompt?: string;
    count?: number;
    // 第二批：文本节点背景色板 id（text-node-appearance）与预装节点（便利贴等）颜色。
    textBackground?: string;
    // 文本节点富文本标记层（v1，见 lib/canvas/text-rich-format）：content/prompt 永远纯文本，
    // 格式单独存这里并以 baseHash 锁定对应文本；对不上或缺失即回落纯文本展示。
    richText?: TextRichFormat;
    pluginColor?: string;
    textCount?: number;
    texts?: CanvasNodeText[];
    primaryTextId?: string;
    seconds?: string;
    vquality?: string;
    generateAudio?: string;
    watermark?: string;
    videoMode?: string;
    // 平台契约视频模型专属参数（PixVerse 子模式/版本/TTS/转绘风格等，口径见 services/api/video-model-contract）：空/缺省 = 不发送。
    videoSubMode?: string;
    videoModelVersion?: string;
    videoMotionMode?: string;
    videoTtsSpeakerId?: string;
    videoTtsContent?: string;
    videoRestyleId?: string;
    videoOriginalSound?: string;
    videoKeyframeId?: string;
    videoMaskId?: string;
    // 图层分离 size 档位（auto/1K/1.5K/2K）：空/缺省 = auto。
    layerSizeTier?: string;
    audioVoice?: string;
    audioFormat?: string;
    audioSpeed?: string;
    audioInstructions?: string;
    // MiniMax 原生语音可选参数（口径见 lib/audio-generation）：空/缺省 = 不发送。
    audioEmotion?: string;
    audioPitch?: string;
    audioVol?: string;
    audioModifyPitch?: string;
    audioModifyIntensity?: string;
    audioModifyTimbre?: string;
    audioSoundEffect?: string;
    references?: string[];
    naturalWidth?: number;
    naturalHeight?: number;
    freeResize?: boolean;
    images?: CanvasNodeImage[];
    primaryImageId?: string;
    videos?: CanvasNodeVideo[];
    primaryVideoId?: string;
    audios?: CanvasNodeAudio[];
    primaryAudioId?: string;
    // 节点评分星级（右键菜单，1–5；缺省/0 = 未评分）。读出经 result-stack sanitizeRating 消毒。
    rating?: number;
    // 对比原图标记点（相对坐标）；读出经 compare-marks sanitizeMarkPoints 消毒。
    markPoints?: CanvasMarkPoint[];
    storageKey?: string;
    mimeType?: string;
    bytes?: number;
    durationMs?: number;
    videoTaskId?: string;
    videoTaskProvider?: "openai" | "gemini";
    // Bound generation task record in use-generation-task-store (local record id + client operation id).
    taskId?: string;
    taskClientOperationId?: string;
    // Structured storyboard progress mirror on storyboard table nodes; see storyboard-mirror.ts.
    storyboard?: StoryboardMirror;
    // 分镜表节点的剧本参数（画幅/默认单镜时长/风格指令，version 1）；读出时经 sanitizeScriptParams 消毒，见 lib/canvas/script-entry。
    scriptParams?: ScriptParams;
    // 导演风格勾选（结构化数据；生成定稿时才拼成提示词后缀，不写进提示词文本）。配置节点与独立风格节点共用同一字段与数据结构；读出时经 sanitizeDirectorSelections 消毒。
    directorSelections?: DirectorSelection[];
    // 自建配色（hex 色组）与调色分级预设 id：与导演勾选同路，定稿时拼后缀；读出经 style-palette 消毒。配置/风格节点共用。
    stylePalette?: string[];
    styleGrading?: string;
    // 生成配置节点的参考图角色标注与顺序（结构化数据，键为参考图来源节点 id；生成定稿时才按顺序重排参考图并拼角色清单，不写进提示词文本）。读出时经 reference-roles 消毒。
    referenceRoles?: Record<string, ReferenceRole>;
    referenceOrder?: string[];
    // 结果节点的生成来源：由哪个生成配置节点生成、该次生成实际带上的导演风格短标签（无风格时不记 directorStyle）。
    configNodeId?: string;
    directorStyle?: string;
    // 生成结果的输入指纹（N5）：派发时按当次有效输入（参考 id+存储键集、参考角色、提示词、关键生成参数）
    // 算出的稳定哈希，inputOwnerId 是产出该结果的源节点（生成入口节点）。源节点当前输入与指纹不一致时，
    // 结果节点面上出「输入已变」徽标。老节点没有这两个字段，不显示徽标（不误报）。见 lib/canvas/input-fingerprint。
    inputFingerprint?: string;
    inputOwnerId?: string;
    // 配音留痕（E1）：逐句配音生成的音频节点记下它对应的分镜镜头——shotId 是分镜镜像里
    // 镜头的稳定 id（storyboard-mirror 的 shot.id），shotNo 是镜号（镜像缺 id 时的兜底定位），
    // speaker 是该句说话人。B1 序列模型的音轨按 shotId 反查音频节点认领配音；镜像侧暂不
    // 回写 audioNodeId（镜像类型未声明该字段），关联方向只有音频 → 镜头这一条。
    shotId?: string;
    /** B4 产物/配音所属分镜表节点 id（同名 shotId 跨表时靠它归属）。 */
    boardNodeId?: string;
    shotNo?: number;
    speaker?: string;
    // 产出该音频时用的音色预设（voice-library 的预设 id 与名称快照）；手工参数生成时不记。
    voicePresetId?: string;
    voicePresetName?: string;
    groupId?: string;
    // 分组节点自身的颜色（调色板色值，读出时经 sanitizeGroupColor 消毒）；成员节点不记。
    groupColor?: string;
    // 组内成员顺序（第三批泳道 C）：整数越小越靠前，调序/整理布局/转宫格写实；
    // 缺省的老成员按节点列表序兜底（见 group-grid orderedGroupMembers）。
    groupOrder?: number;
    // 分镜组/宫格状态（只记在分组节点上，读出时经 sanitizeStoryboardGrid 消毒）。
    storyboardGrid?: StoryboardGridState;
    // 宫格序号徽标（成员节点，1 起；序号隐藏或转回普通组时清除）。
    gridBadge?: number;
    // 3D 导演台节点的场景状态（物体/机位/当前机位）；读出时经 sanitizeDirectorScene 消毒，见 lib/canvas/director3d/scene。
    directorScene?: DirectorSceneState;
    interactive?: boolean; // Plugin node interaction/move state; see CanvasNodeDefinition.interactionToggle.
    // 用户手动标记：locked 后 Agent 的写改类操作会被拒绝（用户本人仍可编辑）；finalized 表示已定稿，Agent 删除/覆盖前需强确认。
    locked?: boolean;
    finalized?: boolean;
    maskStrokes?: CanvasMaskStroke[];
    // 编排链留痕（泳道 B）：chainKind=链类型（mockup/finalFilm/continueVideo），
    // chainSourceId=链的源节点，chainStep=链内步名。重开链对话框据此定位已有配置/产物，
    // 已有产物不重复派发（见 lib/canvas/orchestration-chains）。
    chainKind?: string;
    chainSourceId?: string;
    chainStep?: string;
    /** 智能续写任意时间点起续的截帧秒数（源视频时间轴）；尾帧续写无此字段。 */
    chainStartAtSec?: number;
    // 角色节点（角色卡形态批，只增不删）：音色见 CharacterVoice；角色图重新生成的
    // 生成中/失败态单独记在这里，不写 status——status=loading/error 会让骨架整面替换
    // 内容（canvas-node NodeContent），角色卡的提示词/图/音色会整面消失且重试无入口。
    characterVoice?: CharacterVoice;
    characterImageStatus?: "generating" | "error";
    characterImageError?: string;
};

export type CanvasNodeData = {
    id: string;
    type: CanvasNodeTypeId;
    title: string;
    position: Position;
    width: number;
    height: number;
    metadata?: CanvasNodeMetadata;
};

export type CanvasConnection = {
    id: string;
    fromNodeId: string;
    toNodeId: string;
};

export type CanvasAssistantReference = {
    id: string;
    type: CanvasNodeTypeId;
    title: string;
    dataUrl?: string;
    storageKey?: string;
    text?: string;
};

export type CanvasAssistantImage = {
    id: string;
    dataUrl: string;
    storageKey?: string;
    prompt: string;
};

export type CanvasAssistantMessage = {
    id: string;
    role: "user" | "assistant" | "system" | "tool" | "error";
    title?: string;
    text: string;
    meta?: string;
    detail?: unknown;
    references?: CanvasAssistantReference[];
};

export type CanvasAssistantSession = {
    id: string;
    title: string;
    messages: CanvasAssistantMessage[];
    createdAt: string;
    updatedAt: string;
};

export type ConnectionHandle = {
    nodeId: string;
    handleType: "source" | "target";
};

export type SelectionBox = {
    startWorldX: number;
    startWorldY: number;
    currentWorldX: number;
    currentWorldY: number;
    additive: boolean;
    initialSelectedNodeIds: string[];
};

export type ContextMenuState =
    | {
          type: "node";
          x: number;
          y: number;
          nodeId: string;
      }
    | {
          type: "connection";
          x: number;
          y: number;
          connectionId: string;
      };
