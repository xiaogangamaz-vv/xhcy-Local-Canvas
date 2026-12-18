/**
 * 平台渠道（ai.xhcyai.org）PixVerse / Kling 视频模型能力声明与请求体组装（ComfyReel 收尾泳道 D）。
 *
 * 契约出处（2026-12-18 只读核查，零付费）：
 * - GET /api/video/models：PixVerse 11 模型全带 contract 字段（required/optional/exactly_one_of/
 *   enums/defaults/lookup/notes），resolutions/min_duration/max_duration/ratios/prompt_max/limits
 *   与下表逐项对齐；catalog_only 只表示平台 Studio 无卡片，规格公开给 API/节点使用。
 * - lookup 接口实测 200：GET /v1/video/pixverse/tts-speakers（33 个说话人）、
 *   GET /v1/video/pixverse/restyle-list（8 个预设风格）。
 * - Kling 三模型（kling-4.5-preview / kling-video-4.0 / kling-video-4.0-flash）规格已在
 *   /api/video/models 登记（2026-12-18 集成泳道按登记口径更新）：preview 3–45 秒、480P/1080P、
 *   text/first_last_frame、参考图≤2；4.0 3–30 秒、720P/1080P/4K、含 reference、参考图≤10；
 *   flash 3–20 秒、720P、text/reference（参考图上限登记未给，暂沿用 2）。参数面按登记规格出
 *   时长/分辨率档，音频/水印开关仍无契约字段不下发；组装字段契约未随规格给出，contractVerified
 *   保持 false、请求仍走通用组装，真调用验收未做，不凭登记文案发明字段名。
 *
 * 纪律：契约明确的才接线；契约拒绝的字段（prompt/ratio/size/seed 等）一律不发；
 * 输入组合不满足契约时发送前抛错（带模型名与缺什么），不发出去撞 400、不静默丢弃用户输入
 * （提示词被契约拒绝的模型由参数面明示，组装层不发送）。
 * 本模块为纯函数（不 import axios/i18n），错误以 key + 中文兜底 + 参数返回，服务层本地化。
 */

export type VideoModelFamily = "pixverse" | "kling";

export type VideoModelCapability = {
    id: string;
    family: VideoModelFamily;
    /** 组装契约是否已核实并按契约组装（Kling 规格已登记、参数面按登记规格，但组装字段契约未给，为 false 走通用组装）。 */
    contractVerified: boolean;
    /** 画布入口是否已接线（false = 明示门控，发送前拦截说明缺什么）。 */
    entryWired: boolean;
    /** 合法分辨率档（大写 P 口径）；空数组 = 契约未登记，不限制。 */
    resolutions: string[];
    minDuration: number;
    maxDuration: number;
    /** 合法画幅；空数组 = 该模型不收画幅（契约拒绝 ratio）或未登记。 */
    ratios: string[];
    promptMax: number;
    /** 提示词口径：required 必填 / optional 可选 / rejected 契约拒绝（不发送，参数面明示）。 */
    prompt: "required" | "optional" | "rejected";
    imageInput: { min: number; max: number };
    videoInput: { min: number; max: number };
    audioInput: { min: number; max: number };
    /** 源视频上限（契约 limits 登记值；0 = 未登记不校验）。 */
    sourceVideoMaxMb: number;
    sourceVideoMaxLongEdgePx: number;
    seed: boolean;
    generateAudio: boolean;
    watermark: boolean;
    /** 模型版本枚举（pixverse-video / multi-transition）；空 = 无版本参数。 */
    modelVersions: string[];
    defaultModelVersion?: string;
    /** 参数面明示文案 key（settingsPanels.video.contractHints.*），集成泳道补 locales。 */
    hintKey: string;
    hintDefault: string;
};

const PIXVERSE_TIERS = ["360P", "540P", "720P", "1080P"];
const PIXVERSE_VIDEO_RATIOS = ["16:9", "9:16", "4:3", "3:4", "1:1", "2:3", "3:2", "21:9"];

export const VIDEO_MODEL_CAPABILITIES: Record<string, VideoModelCapability> = {
    "pixverse-video": {
        id: "pixverse-video", family: "pixverse", contractVerified: true, entryWired: true,
        resolutions: PIXVERSE_TIERS, minDuration: 1, maxDuration: 15, ratios: PIXVERSE_VIDEO_RATIOS,
        promptMax: 5000, prompt: "required",
        imageInput: { min: 0, max: 10 }, videoInput: { min: 0, max: 2 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: true, generateAudio: true, watermark: false,
        modelVersions: ["v6-max", "c1", "v6", "v5.6", "v5.5", "v5", "v5-fast", "v4.5", "v4", "v3.5"],
        defaultModelVersion: "v6",
        hintKey: "pixverseVideo",
        hintDefault: "文生/图生/首尾帧/融合/延长/扩图按输入自动判定（也可在下方手动选模式）；画幅只在文生与扩图时下发；音频开关仅 v5.5/v5.6/v6/c1 的文生/图生/首尾帧/融合模式支持，老版本时长只有固定档。",
    },
    "pixverse-image-avatar": {
        id: "pixverse-image-avatar", family: "pixverse", contractVerified: true, entryWired: true,
        resolutions: PIXVERSE_TIERS, minDuration: 1, maxDuration: 30, ratios: [],
        promptMax: 5000, prompt: "optional",
        imageInput: { min: 1, max: 1 }, videoInput: { min: 0, max: 0 }, audioInput: { min: 0, max: 1 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "pixverseAvatar",
        hintDefault: "数字人：连 1 张肖像图 + 1 条音频驱动口型；不连音频时改用下方 TTS 说话人 + 台词（30–200 字）二选一。时长请按音频长度设置；不收画幅/视频输入。",
    },
    "pixverse-lipsync": {
        id: "pixverse-lipsync", family: "pixverse", contractVerified: true, entryWired: true,
        resolutions: ["720P"], minDuration: 1, maxDuration: 30, ratios: [],
        promptMax: 7000, prompt: "rejected",
        imageInput: { min: 0, max: 0 }, videoInput: { min: 1, max: 1 }, audioInput: { min: 0, max: 1 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "pixverseLipsync",
        hintDefault: "对口型：连 1 个视频 + 1 条音频；不连音频时改用下方 TTS 说话人 + 台词（至少 30 字）二选一。仅 720P；提示词/图片/画幅不参与，填了也不会发送。",
    },
    "pixverse-motion-control": {
        id: "pixverse-motion-control", family: "pixverse", contractVerified: true, entryWired: true,
        resolutions: ["360P", "540P", "720P"], minDuration: 1, maxDuration: 30, ratios: [],
        promptMax: 7000, prompt: "rejected",
        imageInput: { min: 1, max: 1 }, videoInput: { min: 1, max: 1 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 100, sourceVideoMaxLongEdgePx: 1920,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "pixverseMotionControl",
        hintDefault: "运动控制：连 1 张目标图 + 1 个参考视频，参考视频的动作驱动目标图。契约没有强度参数，也没有骨骼/深度输出；提示词/音频/画幅不参与。源视频上限 100MB、长边 1920px。",
    },
    "pixverse-multi-transition": {
        id: "pixverse-multi-transition", family: "pixverse", contractVerified: true, entryWired: true,
        resolutions: PIXVERSE_TIERS, minDuration: 1, maxDuration: 30, ratios: [],
        promptMax: 2048, prompt: "optional",
        imageInput: { min: 2, max: 10 }, videoInput: { min: 0, max: 0 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: ["v3.5", "v4", "v4.5", "v5"],
        defaultModelVersion: "v5",
        hintKey: "pixverseMultiTransition",
        hintDefault: "多帧关键帧：按顺序连 2–10 张关键帧图，总时长在各段间均分；提示词作为第一段的段提示（≤2048 字）。不收画幅/视频/音频输入。",
    },
    "pixverse-sound-effect": {
        id: "pixverse-sound-effect", family: "pixverse", contractVerified: true, entryWired: true,
        resolutions: ["720P"], minDuration: 1, maxDuration: 30, ratios: [],
        promptMax: 2048, prompt: "optional",
        imageInput: { min: 0, max: 0 }, videoInput: { min: 1, max: 1 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "pixverseSoundEffect",
        hintDefault: "视频音效：连 1 个视频生成带音效的视频；提示词可描述想要的音效，留空则自动推断。仅 720P；图片/音频/画幅不参与。",
    },
    "pixverse-subject-swap": {
        id: "pixverse-subject-swap", family: "pixverse", contractVerified: true, entryWired: true,
        resolutions: ["360P", "540P", "720P"], minDuration: 1, maxDuration: 30, ratios: [],
        promptMax: 7000, prompt: "rejected",
        imageInput: { min: 1, max: 1 }, videoInput: { min: 1, max: 1 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 100, sourceVideoMaxLongEdgePx: 1920,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "pixverseSubjectSwap",
        hintDefault: "主体替换：连 1 个视频 + 1 张替换图，平台自动检测可替换主体。当前只接自动检测，不支持手动指定区域/蒙版（不是区域编辑）；提示词/音频/画幅不参与。源视频上限 100MB、长边 1920px。",
    },
    "pixverse-video-restyle": {
        id: "pixverse-video-restyle", family: "pixverse", contractVerified: true, entryWired: true,
        resolutions: ["720P"], minDuration: 1, maxDuration: 16, ratios: [],
        promptMax: 2048, prompt: "optional",
        imageInput: { min: 0, max: 0 }, videoInput: { min: 1, max: 1 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 50, sourceVideoMaxLongEdgePx: 1920,
        seed: true, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "pixverseRestyle",
        hintDefault: "视频转绘：连 1 个视频，预设风格与文字提示二选一（选了预设就不再发送提示词）。仅 720P、1–16 秒；源视频上限 50MB、长边 1920px。契约没有强度参数。",
    },
    "pixverse-video-upscale": {
        id: "pixverse-video-upscale", family: "pixverse", contractVerified: true, entryWired: true,
        resolutions: ["4K"], minDuration: 1, maxDuration: 30, ratios: [],
        promptMax: 7000, prompt: "rejected",
        imageInput: { min: 0, max: 0 }, videoInput: { min: 1, max: 1 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 100, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "pixverseUpscale",
        hintDefault: "视频高清放大：连 1 个视频放大至 4K（输出固定 4K）。提示词/图片/音频/画幅不参与；源视频上限 100MB。",
    },
    "pixverse-vibemv-agent": {
        id: "pixverse-vibemv-agent", family: "pixverse", contractVerified: true, entryWired: false,
        resolutions: ["720P", "1080P"], minDuration: 10, maxDuration: 360, ratios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
        promptMax: 5000, prompt: "optional",
        imageInput: { min: 0, max: 2 }, videoInput: { min: 0, max: 0 }, audioInput: { min: 1, max: 1 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "pixverseVibemvGated",
        hintDefault: "音乐 MV Agent：契约已登记（1 段音频生成 MV），但画布入口未接线（归音频泳道评估），当前选中会在发送前拦截，不会提交生成。",
    },
    "pixverse-real-estate-agent": {
        id: "pixverse-real-estate-agent", family: "pixverse", contractVerified: true, entryWired: false,
        resolutions: ["480P", "720P", "1080P"], minDuration: 1, maxDuration: 300, ratios: ["9:16", "16:9", "1:1", "4:3", "3:4", "21:9"],
        promptMax: 5000, prompt: "optional",
        imageInput: { min: 5, max: 60 }, videoInput: { min: 0, max: 0 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: ["pro", "fast"],
        defaultModelVersion: "pro",
        hintKey: "pixverseRealEstateGated",
        hintDefault: "物业营销 Agent：契约已登记（5–60 张物业照片或房源链接），但画布入口未接线（专用表单未建），当前选中会在发送前拦截，不会提交生成。",
    },
};

const KLING_HINT = "Kling 三模型规格已在平台公开规格接口登记，参数面按登记规格：kling-4.5-preview 3–45 秒、480P/1080P、文生/首尾帧、参考图≤2；kling-video-4.0 3–30 秒、720P/1080P/4K、含参考图模式、参考图≤10；kling-video-4.0-flash 3–20 秒、720P、文生/参考图。音频/水印开关仍无契约字段，不下发；请求走通用组装，真调用验收未做，不承诺参数全对齐。";
const KLING_SPECS: Record<string, { resolutions: string[]; maxDuration: number; imageMax: number }> = {
    "kling-4.5-preview": { resolutions: ["480P", "1080P"], maxDuration: 45, imageMax: 2 },
    "kling-video-4.0": { resolutions: ["720P", "1080P", "4K"], maxDuration: 30, imageMax: 10 },
    "kling-video-4.0-flash": { resolutions: ["720P"], maxDuration: 20, imageMax: 2 },
};
for (const [id, spec] of Object.entries(KLING_SPECS)) {
    VIDEO_MODEL_CAPABILITIES[id] = {
        id, family: "kling", contractVerified: false, entryWired: true,
        resolutions: spec.resolutions, minDuration: 3, maxDuration: spec.maxDuration,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        promptMax: 0, prompt: "required",
        imageInput: { min: 0, max: spec.imageMax }, videoInput: { min: 0, max: 0 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "klingUnverified",
        hintDefault: KLING_HINT,
    };
}

/** 按模型 id 查能力声明（大小写不敏感、去空白）；未登记返回 undefined，走通用组装。 */
export function videoModelCapability(model: string): VideoModelCapability | undefined {
    return VIDEO_MODEL_CAPABILITIES[model.trim().toLowerCase()];
}

export type VideoContractError = {
    /** apiErrors.* 文案 key（集成泳道补 locales，default 为中文兜底）。 */
    key: string;
    default: string;
    params: Record<string, string | number>;
};

export type VideoContractInput = {
    model: string;
    prompt: string;
    imageUrls: string[];
    videoUrls: string[];
    audioUrls: string[];
    /** 源视频元数据（与 videoUrls 同序；未知项留空不校验）。 */
    sourceVideos?: Array<{ bytes?: number; width?: number; height?: number }>;
    duration: number;
    /** 画布分辨率配置原值（480/720/1080/360P 等），组装层换算到契约档位。 */
    vquality: string;
    /** 画布画幅（16:9 等；auto/空 = 未选）。 */
    ratio: string;
    /** 画布视频模式（frames/reference），只影响 pixverse-video 自动判定。 */
    videoMode: string;
    seed?: number;
    generateAudio: boolean;
    /** pixverse-video 子模式手动选择：空/auto = 按输入判定。 */
    subMode?: string;
    modelVersion?: string;
    motionMode?: string;
    ttsSpeakerId?: string;
    ttsContent?: string;
    restyleId?: string;
    originalSound?: boolean;
};

export type VideoContractResult =
    | { ok: true; body: Record<string, unknown>; mode: string }
    | { ok: false; error: VideoContractError };

function fail(key: string, fallback: string, params: Record<string, string | number> = {}): VideoContractResult {
    return { ok: false, error: { key, default: fallback, params } };
}

/**
 * 把画布分辨率配置换算到契约档位：精确命中直接用；否则取不高于所选值的最高档
 * （不静默升档多收费），低于最低档时取最低档。4K 固定档模型恒为 4K。
 */
export function resolveContractResolution(capability: VideoModelCapability, vquality: string): string | undefined {
    const tiers = capability.resolutions;
    if (!tiers.length) return undefined;
    if (tiers.length === 1) return tiers[0];
    const raw = String(vquality || "").trim().toLowerCase();
    const named: Record<string, number> = { low: 480, auto: 720, medium: 720, high: 720 };
    const numeric = raw === "2k" || raw === "4k" ? 2160 : named[raw] ?? Number(raw.replace(/p$/, ""));
    const tierValue = (tier: string) => (tier === "4K" ? 2160 : Number(tier.replace(/P$/, "")));
    if (!Number.isFinite(numeric) || numeric <= 0) return tiers.includes("720P") ? "720P" : tiers[0];
    const exact = tiers.find((tier) => tierValue(tier) === numeric);
    if (exact) return exact;
    const below = tiers.filter((tier) => tierValue(tier) < numeric).sort((a, b) => tierValue(b) - tierValue(a))[0];
    return below ?? tiers[0];
}

/** pixverse-video 支持音频开关的版本与模式（契约 notes）。 */
const PIXVERSE_AUDIO_VERSIONS = new Set(["v5.5", "v5.6", "v6", "c1"]);
const PIXVERSE_AUDIO_MODES = new Set(["text", "img", "transition", "fusion"]);
/** pixverse-video 老版本固定时长档（契约 notes：5/8s，v5.5/v5.6 为 5/8/10s；其余版本 1–15 任意）。 */
export function pixverseVideoFixedDurations(modelVersion: string): number[] | null {
    if (modelVersion === "v5.5" || modelVersion === "v5.6") return [5, 8, 10];
    if (["v5", "v5-fast", "v4.5", "v4", "v3.5"].includes(modelVersion)) return [5, 8];
    return null;
}

function textItem(text: string) {
    return { type: "text", text };
}
function imageItem(url: string) {
    return { type: "image_url", image_url: { url } };
}
function videoItem(url: string) {
    return { type: "video_url", video_url: { url } };
}
function audioItem(url: string) {
    return { type: "audio_url", audio_url: { url } };
}

function checkCount(capability: VideoModelCapability, kind: "image" | "video" | "audio", count: number): VideoContractResult | null {
    const range = kind === "image" ? capability.imageInput : kind === "video" ? capability.videoInput : capability.audioInput;
    if (count >= range.min && count <= range.max) return null;
    const kindLabel = kind === "image" ? "图片" : kind === "video" ? "视频" : "音频";
    const need = range.min === range.max ? `恰好 ${range.min} 个` : range.min > 0 ? `${range.min}–${range.max} 个` : `最多 ${range.max} 个`;
    return fail("videoContractInputCount", "模型 {{model}} 需要{{need}}{{kind}}输入，当前连了 {{count}} 个；请调整连线后再生成（未提交、未计费）。", {
        model: capability.id, need, kind: kindLabel, count,
    });
}

function checkSourceVideoLimits(capability: VideoModelCapability, input: VideoContractInput): VideoContractResult | null {
    for (const source of input.sourceVideos || []) {
        if (capability.sourceVideoMaxMb > 0 && source.bytes && source.bytes > capability.sourceVideoMaxMb * 1024 * 1024) {
            return fail("videoContractSourceTooLarge", "模型 {{model}} 的源视频上限 {{maxMb}}MB，当前约 {{sizeMb}}MB；请压缩或换一段再生成（未提交、未计费）。", {
                model: capability.id, maxMb: capability.sourceVideoMaxMb, sizeMb: Math.round(source.bytes / 1024 / 1024),
            });
        }
        const longEdge = Math.max(source.width || 0, source.height || 0);
        if (capability.sourceVideoMaxLongEdgePx > 0 && longEdge > capability.sourceVideoMaxLongEdgePx) {
            return fail("videoContractSourceTooWide", "模型 {{model}} 的源视频长边上限 {{maxPx}}px，当前 {{px}}px；请缩小后再生成（未提交、未计费）。", {
                model: capability.id, maxPx: capability.sourceVideoMaxLongEdgePx, px: longEdge,
            });
        }
    }
    return null;
}

function checkDuration(capability: VideoModelCapability, duration: number): VideoContractResult | null {
    if (Number.isInteger(duration) && duration >= capability.minDuration && duration <= capability.maxDuration) return null;
    return fail("videoContractDuration", "模型 {{model}} 的时长须为 {{min}}–{{max}} 秒整数，当前 {{duration}} 秒；请在视频参数里调整后再生成（未提交、未计费）。", {
        model: capability.id, min: capability.minDuration, max: capability.maxDuration, duration,
    });
}

function checkPromptLength(capability: VideoModelCapability, prompt: string): VideoContractResult | null {
    if (!capability.promptMax || prompt.length <= capability.promptMax) return null;
    return fail("videoContractPromptTooLong", "模型 {{model}} 的提示词上限 {{max}} 字，当前 {{count}} 字；请删减后再生成（未提交、未计费）。", {
        model: capability.id, max: capability.promptMax, count: prompt.length,
    });
}

/**
 * 按契约组装平台视频创建请求体。只对 contractVerified 的 PixVerse 模型调用；
 * Kling（规格已登记、组装字段契约未给）与未登记模型由服务层走通用组装，不进这里。
 */
export function buildContractVideoBody(input: VideoContractInput): VideoContractResult {
    const capability = videoModelCapability(input.model);
    if (!capability || !capability.contractVerified) {
        return fail("videoContractUnknownModel", "模型 {{model}} 没有已核实的平台契约，不能按契约组装请求（未提交、未计费）。", { model: input.model });
    }
    if (!capability.entryWired) {
        return fail("videoContractEntryGated", "模型 {{model}} 的平台契约已登记，但画布入口尚未接线：{{hint}}（未提交、未计费。）", {
            model: capability.id, hint: capability.hintDefault,
        });
    }
    const prompt = input.prompt.trim();
    const resolution = resolveContractResolution(capability, input.vquality);
    const base: Record<string, unknown> = { model: capability.id };
    if (resolution) base.resolution = resolution;

    if (capability.id === "pixverse-video") return buildPixverseVideoBody(capability, input, base, prompt);
    if (capability.id === "pixverse-multi-transition") return buildMultiTransitionBody(capability, input, base, prompt);

    // 其余已接线模型共用：时长必填 + 输入计数 + 源视频上限，差异在 content 组装与专属字段。
    const durationError = checkDuration(capability, input.duration);
    if (durationError) return durationError;
    for (const [kind, count] of [["image", input.imageUrls.length], ["video", input.videoUrls.length], ["audio", input.audioUrls.length]] as const) {
        const countError = checkCount(capability, kind, count);
        if (countError) return countError;
    }
    const sourceError = checkSourceVideoLimits(capability, input);
    if (sourceError) return sourceError;
    base.duration = input.duration;

    const content: Array<Record<string, unknown>> = [];
    const tts = () => {
        const speakerId = (input.ttsSpeakerId || "").trim();
        const ttsContent = (input.ttsContent || "").trim();
        return { speakerId, ttsContent };
    };

    switch (capability.id) {
        case "pixverse-image-avatar":
        case "pixverse-lipsync": {
            const isAvatar = capability.id === "pixverse-image-avatar";
            if (isAvatar) {
                const lengthError = checkPromptLength(capability, prompt);
                if (lengthError) return lengthError;
                if (prompt) content.push(textItem(prompt));
                content.push(imageItem(input.imageUrls[0]));
            } else {
                content.push(videoItem(input.videoUrls[0]));
            }
            if (input.audioUrls.length === 1) {
                content.push(audioItem(input.audioUrls[0]));
            } else {
                const { speakerId, ttsContent } = tts();
                const min = 30;
                const max = isAvatar ? 200 : 0;
                if (!speakerId || ttsContent.length < min || (max > 0 && ttsContent.length > max)) {
                    return fail("videoContractTtsRequired", "模型 {{model}} 需要二选一：连 1 条音频，或在视频参数里选 TTS 说话人并填台词（{{range}}字，当前 {{count}} 字）；请补齐后再生成（未提交、未计费）。", {
                        model: capability.id, range: max > 0 ? `${min}–${max}` : `至少 ${min}`, count: ttsContent.length,
                    });
                }
                base.lip_sync_tts_speaker_id = speakerId;
                base.lip_sync_tts_content = ttsContent;
            }
            break;
        }
        case "pixverse-motion-control":
        case "pixverse-subject-swap": {
            content.push(imageItem(input.imageUrls[0]), videoItem(input.videoUrls[0]));
            break;
        }
        case "pixverse-sound-effect": {
            const lengthError = checkPromptLength(capability, prompt);
            if (lengthError) return lengthError;
            if (prompt) content.push(textItem(prompt));
            content.push(videoItem(input.videoUrls[0]));
            if (input.originalSound) base.original_sound_switch = true;
            break;
        }
        case "pixverse-video-restyle": {
            const restyleId = Number((input.restyleId || "").trim());
            if (Number.isInteger(restyleId) && restyleId >= 1) {
                base.restyle_id = restyleId;
            } else if (prompt) {
                const lengthError = checkPromptLength(capability, prompt);
                if (lengthError) return lengthError;
                content.push(textItem(prompt));
            } else {
                return fail("videoContractRestyleRequired", "模型 {{model}} 需要二选一：在视频参数里选预设风格，或填写文字提示描述目标风格；请补齐后再生成（未提交、未计费）。", { model: capability.id });
            }
            content.push(videoItem(input.videoUrls[0]));
            if (input.seed !== undefined) {
                if (input.seed < 0 || input.seed > 2147483647) {
                    return fail("videoContractSeedRange", "模型 {{model}} 的 seed 须在 0–2147483647 之间，当前 {{seed}}；请调整后再生成（未提交、未计费）。", { model: capability.id, seed: input.seed });
                }
                base.seed = input.seed;
            }
            break;
        }
        case "pixverse-video-upscale": {
            content.push(videoItem(input.videoUrls[0]));
            break;
        }
        default:
            return fail("videoContractUnknownModel", "模型 {{model}} 没有已核实的平台契约，不能按契约组装请求（未提交、未计费）。", { model: input.model });
    }
    base.content = content;
    return { ok: true, body: base, mode: capability.id.replace(/^pixverse-/, "") };
}

function buildPixverseVideoBody(capability: VideoModelCapability, input: VideoContractInput, base: Record<string, unknown>, prompt: string): VideoContractResult {
    const version = (input.modelVersion || "").trim() || capability.defaultModelVersion || "v6";
    if (!capability.modelVersions.includes(version)) {
        return fail("videoContractModelVersion", "模型 {{model}} 的版本 {{version}} 不在契约枚举内（{{versions}}）；请在视频参数里重选（未提交、未计费）。", {
            model: capability.id, version, versions: capability.modelVersions.join(" / "),
        });
    }
    const durationError = checkDuration(capability, input.duration);
    if (durationError) return durationError;
    const fixed = pixverseVideoFixedDurations(version);
    if (fixed && !fixed.includes(input.duration)) {
        return fail("videoContractFixedDuration", "模型 {{model}} 的 {{version}} 版时长只有固定档 {{durations}} 秒，当前 {{duration}} 秒；请调整时长或换版本后再生成（未提交、未计费）。", {
            model: capability.id, version, durations: fixed.join(" / "), duration: input.duration,
        });
    }
    const images = input.imageUrls.length;
    const videos = input.videoUrls.length;
    const audios = input.audioUrls.length;
    if (audios > 0) {
        return fail("videoContractAudioRejected", "模型 {{model}} 不收音频输入（当前连了 {{count}} 条）；音频开关请用视频参数里的生成音频，参考音频请断开后再生成（未提交、未计费）。", {
            model: capability.id, count: audios,
        });
    }
    let mode = (input.subMode || "").trim();
    if (!mode || mode === "auto") {
        if (videos > 0 && images === 0) mode = "extend";
        else if (images === 0) mode = "text";
        else if (images === 1 && videos === 0) mode = "img";
        else if (images === 2 && videos === 0 && input.videoMode !== "reference") mode = "transition";
        else mode = "fusion";
    }
    const modeImages: Record<string, { min: number; max: number }> = {
        text: { min: 0, max: 0 }, img: { min: 1, max: 1 }, transition: { min: 2, max: 2 },
        fusion: { min: 1, max: 10 }, extend: { min: 0, max: 0 }, expand: { min: 1, max: 1 },
    };
    const range = modeImages[mode];
    if (!range) {
        return fail("videoContractSubMode", "模型 {{model}} 的模式 {{mode}} 不在契约枚举内（text / img / transition / fusion / extend / expand）；请在视频参数里重选（未提交、未计费）。", {
            model: capability.id, mode,
        });
    }
    if (images < range.min || images > range.max) {
        return fail("videoContractModeImages", "模型 {{model}} 的 {{mode}} 模式需要 {{need}} 张图片输入，当前连了 {{count}} 张；请调整连线或模式后再生成（未提交、未计费）。", {
            model: capability.id, mode, need: range.min === range.max ? String(range.min) : `${range.min}–${range.max}`, count: images,
        });
    }
    if (mode === "extend" && videos !== 1) {
        return fail("videoContractExtendVideo", "模型 {{model}} 的延长模式需要恰好 1 个源视频，当前连了 {{count}} 个；请调整连线后再生成（未提交、未计费）。", {
            model: capability.id, count: videos,
        });
    }
    if (mode !== "extend" && mode !== "fusion" && videos > 0) {
        return fail("videoContractModeVideoRejected", "模型 {{model}} 的 {{mode}} 模式不收视频输入（当前连了 {{count}} 个）；请断开视频或改用延长/融合模式（未提交、未计费）。", {
            model: capability.id, mode, count: videos,
        });
    }
    if (videos > 2) {
        return fail("videoContractInputCount", "模型 {{model}} 需要{{need}}{{kind}}输入，当前连了 {{count}} 个；请调整连线后再生成（未提交、未计费）。", {
            model: capability.id, need: "最多 2 个", kind: "视频", count: videos,
        });
    }
    if (mode === "expand") {
        // 契约：expand 拒绝提示词、必须带画幅。提示词不发送由参数面明示，这里不拦截已有提示词。
    } else {
        if (!prompt) {
            return fail("videoContractPromptRequired", "模型 {{model}} 的 {{mode}} 模式需要填写提示词；请补齐后再生成（未提交、未计费）。", { model: capability.id, mode });
        }
        const lengthError = checkPromptLength(capability, prompt);
        if (lengthError) return lengthError;
    }
    const ratio = input.ratio.trim();
    if (mode === "text" || mode === "expand") {
        if (!capability.ratios.includes(ratio)) {
            return fail("videoContractRatio", "模型 {{model}} 的 {{mode}} 模式必须选画幅（{{ratios}}），当前为 {{ratio}}；请在视频参数里选画幅后再生成（未提交、未计费）。", {
                model: capability.id, mode, ratios: capability.ratios.join(" / "), ratio: ratio || "未选",
            });
        }
        base.ratio = ratio;
    }
    // img / transition / extend 契约拒绝 ratio，fusion 未登记 ratio 语义：一律不发。
    base.duration = input.duration;
    base.mode = mode;
    base.model_version = version;
    if (input.generateAudio && PIXVERSE_AUDIO_VERSIONS.has(version) && PIXVERSE_AUDIO_MODES.has(mode)) {
        base.generate_audio = true;
    }
    if (input.seed !== undefined) base.seed = input.seed;
    const content: Array<Record<string, unknown>> = [];
    if (mode !== "expand" && prompt) content.push(textItem(prompt));
    input.imageUrls.forEach((url) => content.push(imageItem(url)));
    input.videoUrls.forEach((url) => content.push(videoItem(url)));
    base.content = content;
    return { ok: true, body: base, mode };
}

function buildMultiTransitionBody(capability: VideoModelCapability, input: VideoContractInput, base: Record<string, unknown>, prompt: string): VideoContractResult {
    const version = (input.modelVersion || "").trim() || capability.defaultModelVersion || "v5";
    if (!capability.modelVersions.includes(version)) {
        return fail("videoContractModelVersion", "模型 {{model}} 的版本 {{version}} 不在契约枚举内（{{versions}}）；请在视频参数里重选（未提交、未计费）。", {
            model: capability.id, version, versions: capability.modelVersions.join(" / "),
        });
    }
    const motionMode = (input.motionMode || "").trim() || "normal";
    if (motionMode !== "normal" && motionMode !== "fast") {
        return fail("videoContractMotionMode", "模型 {{model}} 的运动模式 {{mode}} 不在契约枚举内（normal / fast）；请在视频参数里重选（未提交、未计费）。", {
            model: capability.id, mode: motionMode,
        });
    }
    const countError = checkCount(capability, "image", input.imageUrls.length);
    if (countError) return countError;
    if (input.videoUrls.length > 0 || input.audioUrls.length > 0) {
        return fail("videoContractMediaRejected", "模型 {{model}} 只收有序关键帧图片，不收视频/音频输入；请断开后再生成（未提交、未计费）。", { model: capability.id });
    }
    const durationError = checkDuration(capability, input.duration);
    if (durationError) return durationError;
    const lengthError = checkPromptLength(capability, prompt);
    if (lengthError) return lengthError;
    // 总时长在各段间均分（整数秒，余数给前面的段）；顶层 duration 按契约由段时长之和推断，不重复下发。
    const segments = input.imageUrls.length;
    const each = Math.floor(input.duration / segments);
    if (each < 1) {
        return fail("videoContractSegmentDuration", "模型 {{model}} 共 {{segments}} 段关键帧，总时长 {{duration}} 秒不够每段至少 1 秒；请加长总时长或减少关键帧（未提交、未计费）。", {
            model: capability.id, segments, duration: input.duration,
        });
    }
    const remainder = input.duration - each * segments;
    base.model_version = version;
    base.motion_mode = motionMode;
    base.multi_transition = input.imageUrls.map((url, index) => ({
        image_url: url,
        duration: each + (index < remainder ? 1 : 0),
        ...(index === 0 && prompt ? { prompt } : {}),
    }));
    return { ok: true, body: base, mode: "multi_transition" };
}
