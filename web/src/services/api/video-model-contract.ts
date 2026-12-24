/**
 * 平台渠道（ai.xhcyai.org）视频模型能力声明与请求体组装（ComfyReel 收尾泳道 D + 参数漂移修复批）。
 *
 * 契约出处（只读核查，零付费）：
 * - GET /api/video/models：PixVerse 11 模型全带 contract 字段（required/optional/exactly_one_of/
 *   enums/defaults/lookup/notes），resolutions/min_duration/max_duration/ratios/prompt_max/limits
 *   与下表逐项对齐；catalog_only 只表示平台 Studio 无卡片，规格公开给 API/节点使用。
 * - lookup 接口实测 200：GET /v1/video/pixverse/tts-speakers（33 个说话人）、
 *   GET /v1/video/pixverse/restyle-list（8 个预设风格）。
 * - Kling 三模型 / HappyWan 两模型 / Wan 3.0 两模型（2026-12-21 复查现网规格 + contract 字段）：
 *   规格已登记，组装按登记字段对齐（content.text/image_url/video_url/audio_url + role、
 *   resolution/duration/ratio/watermark/generate_audio/seed 等 optional 字段），contractVerified
 *   表示「规格已登记且组装按登记字段」，不表示付费真调用验证过——付费实测未做，参数面文案明示。
 *   登记口径：preview 3–45 秒、480P/1080P、文生/首尾帧、图≤2、画幅含 adaptive、prompt≤2500、
 *   不收参考图/参考视频；4.0 3–30 秒、720P/1080P/4K、参考图≤10、参考视频≤5；flash 3–20 秒、
 *   720P、文生/首帧/参考、参考图≤10（旧写死 2 已修正）、参考视频≤5、不收尾帧；
 *   happywan(/prime) 2–45 秒（可智能时长 -1）、480P/720P/1080P、画幅含 adaptive、prompt≤25000、
 *   参考图≤50/视频≤10/音频≤10；wan3.0-video(/prime) 2–30 秒（可智能时长 -1）、480P/720P/1080P、
 *   画幅含 adaptive 且无 21:9、prompt≤20000、参考图≤10/视频≤5/音频≤5。
 *   未接的登记字段（元素/音色/HDR/prompt_mode/draft_id、参考任务类型/输出格式/返回尾帧、
 *   文件/链接/prompt_extend）一律不下发，参数面明示，不发明字段值。
 * - magi-2 / MiniMax-H3 / H3-Lite / H3-Manju（2026-12-21 现网 /api/video/models 实查）：
 *   规格已登记（resolutions/时长/ratios/prompt_max/modes/limits）但**无 contract 字段**。
 *   参数面按登记规格收窄，发送前按规格校验拦截；组装走既有通用路径（顶层 prompt + content），
 *   不下发未登记字段（seed/音频开关/水印/像素 size），付费实测未做，hint 明示。
 *   verification 字段机器可读地区分三档：contract（PixVerse contract 对齐）/
 *   registered-unpaid（Kling/HappyWan/Wan 登记字段对齐、付费未验）/
 *   spec-generic-unpaid（magi-2/H3 家族规格登记、通用组装、付费未验）。
 *
 * 纪律：契约明确的才接线；契约拒绝的字段（prompt/ratio/size/seed 等）一律不发；
 * 输入组合不满足契约时发送前抛错（带模型名与缺什么），不发出去撞 400、不静默丢弃用户输入
 * （提示词被契约拒绝的模型由参数面明示，组装层不发送）。
 * 本模块为纯函数（不 import axios/i18n），错误以 key + 中文兜底 + 参数返回，服务层本地化。
 */

export type VideoModelFamily = "pixverse" | "kling" | "happywan" | "wan" | "magi" | "minimax";

/** 对齐档位（机器可读）：contract 对齐 / 登记字段对齐付费未验 / 规格登记通用组装付费未验。 */
export type VideoModelVerification = "contract" | "registered-unpaid" | "spec-generic-unpaid";

export type VideoModelCapability = {
    id: string;
    family: VideoModelFamily;
    /**
     * 规格是否已在公开规格接口登记且组装按登记 contract 字段对齐（true 走契约组装）。
     * 注意：规格已登记 ≠ 付费真调用验证；Kling/HappyWan/Wan 付费实测未做，文案须区分明示。
     */
    contractVerified: boolean;
    /** 对齐档位：contract / registered-unpaid / spec-generic-unpaid（见文件头）。 */
    verification: VideoModelVerification;
    /** 登记模式枚举（规格 modes 原文）；空/缺省 = 未登记模式面。 */
    modes?: string[];
    /** 混合素材总数上限（limits.mixed_media）；缺省 = 未登记不校验。 */
    mixedMediaMax?: number;
    /** 参考音频须带参考图（limits.audio_requires_image=1）。 */
    audioRequiresImage?: boolean;
    /** 原生带音频但无音频开关参数（规格说明口径；开关不下发）。 */
    nativeAudio?: boolean;
    /**
     * 参考视频/音频只收公网 http(s) URL（平台校验器拒绝 dataURL/blob，必 400
     * invalid_video_request）：画布本地素材是 dataURL，发送前拦截明示，不漏到平台。
     * 覆盖 13 模型：PixVerse 已接线 8（video/avatar/lipsync/motion/sound/subject/
     * restyle/upscale）+ Kling 4.0/flash + Wan 3.0 两模型 + magi-2。MiniMax 家族
     * 平台自动托管 dataURL、HappyWan 未在该校验名单，均不设此标记。图片 dataURL 不受影响。
     */
    publicMediaUrlOnly?: boolean;
    /** 提示词上限按 UTF-8 字节计（MiniMax H3 家族：7000 字节，中文约 2333 字）。 */
    promptMaxBytes?: number;
    /** 画幅必填（auto/未选发送前拦截，不静默补默认）。 */
    ratioRequired?: boolean;
    /** 提示词必填（空提示词发送前拦截）。 */
    promptRequired?: boolean;
    /** 登记模式中无 contract 入口、画布不提供控件的模式（参数面明示，不做假控件）。 */
    unavailableModes?: string[];
    /** 是否支持智能时长（duration=-1，仅 HappyWan 登记；wan3.0 defaults duration=5、规格未登记 -1，不提供，-1 发送前按时长范围拦截）。 */
    smartDuration?: boolean;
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
        id: "pixverse-video", family: "pixverse", contractVerified: true, verification: "contract", entryWired: true, publicMediaUrlOnly: true,
        resolutions: PIXVERSE_TIERS, minDuration: 1, maxDuration: 15, ratios: PIXVERSE_VIDEO_RATIOS,
        promptMax: 5000, prompt: "required",
        imageInput: { min: 0, max: 10 }, videoInput: { min: 0, max: 2 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: true, generateAudio: true, watermark: false,
        modelVersions: ["v6-max", "c1", "v6", "v5.6", "v5.5", "v5", "v5-fast", "v4.5", "v4", "v3.5"],
        defaultModelVersion: "v6",
        hintKey: "pixverseVideo",
        hintDefault: "文生/图生/首尾帧/融合/延长/扩画幅按输入自动判定（也可在下方手动选模式；扩画幅要连 1 个源视频+选目标画幅，不收图片/提示词）；画幅只在文生与扩画幅时下发；图生提示词≤2048 字；音频开关仅 v5.5/v5.6/v6/c1 的文生/图生/首尾帧/融合模式支持，不支持的版本×模式组合发送前拦截明示；老版本时长只有固定档。参考视频只收公网 URL，本地视频发送前拦截（画布暂无上传托管）。",
    },
    "pixverse-image-avatar": {
        id: "pixverse-image-avatar", family: "pixverse", contractVerified: true, verification: "contract", entryWired: true, publicMediaUrlOnly: true,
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
        id: "pixverse-lipsync", family: "pixverse", contractVerified: true, verification: "contract", entryWired: true, publicMediaUrlOnly: true,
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
        id: "pixverse-motion-control", family: "pixverse", contractVerified: true, verification: "contract", entryWired: true, publicMediaUrlOnly: true,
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
        id: "pixverse-multi-transition", family: "pixverse", contractVerified: true, verification: "contract", entryWired: true,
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
        id: "pixverse-sound-effect", family: "pixverse", contractVerified: true, verification: "contract", entryWired: true, publicMediaUrlOnly: true,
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
        id: "pixverse-subject-swap", family: "pixverse", contractVerified: true, verification: "contract", entryWired: true, publicMediaUrlOnly: true,
        resolutions: ["360P", "540P", "720P"], minDuration: 1, maxDuration: 30, ratios: [],
        promptMax: 7000, prompt: "rejected",
        imageInput: { min: 1, max: 1 }, videoInput: { min: 1, max: 1 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 100, sourceVideoMaxLongEdgePx: 1920,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "pixverseSubjectSwap",
        hintDefault: "主体替换：连 1 个视频 + 1 张替换图。遮罩 ID 留空时平台自动检测可替换主体；填 keyframe_id + mask_id 则指定遮罩（mask_id 必须与同一次遮罩选择流程的 keyframe_id 成对，画布内遮罩选择流程未接，ID 需先经平台 mask-selection 接口取得）。提示词/音频/画幅不参与。源视频上限 100MB、长边 1920px。",
    },
    "pixverse-video-restyle": {
        id: "pixverse-video-restyle", family: "pixverse", contractVerified: true, verification: "contract", entryWired: true, publicMediaUrlOnly: true,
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
        id: "pixverse-video-upscale", family: "pixverse", contractVerified: true, verification: "contract", entryWired: true, publicMediaUrlOnly: true,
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
        id: "pixverse-vibemv-agent", family: "pixverse", contractVerified: true, verification: "contract", entryWired: false,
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
        id: "pixverse-real-estate-agent", family: "pixverse", contractVerified: true, verification: "contract", entryWired: false,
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

// Kling / HappyWan / Wan 3.0 能力声明（2026-12-21 现网 /api/video/models 实查登记值）。
// 组装按登记 contract 字段（见 buildContentContractBody）；付费真调用未做，hint 明示区分。
const KLING_RATIOS = ["21:9", "16:9", "9:16", "1:1", "4:3", "3:4", "adaptive"];
Object.assign(VIDEO_MODEL_CAPABILITIES, {
    "kling-4.5-preview": {
        id: "kling-4.5-preview", family: "kling", contractVerified: true, verification: "registered-unpaid", entryWired: true,
        resolutions: ["480P", "1080P"], minDuration: 3, maxDuration: 45,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"],
        promptMax: 2500, prompt: "optional",
        imageInput: { min: 0, max: 2 }, videoInput: { min: 0, max: 0 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: true,
        modelVersions: [],
        hintKey: "klingPreview",
        hintDefault: "规格已登记、组装按登记字段（付费实测未做）：文生/首尾帧，480P/1080P，3–45 秒，画幅含 adaptive，提示词≤2500 字，首尾帧图≤2；不收参考图/参考视频/音频/seed，草稿转正片与 prompt_mode 未接。文生必填提示词，连首尾帧时可省略。",
    },
    "kling-video-4.0": {
        id: "kling-video-4.0", family: "kling", contractVerified: true, verification: "registered-unpaid", entryWired: true, publicMediaUrlOnly: true,
        resolutions: ["720P", "1080P", "4K"], minDuration: 3, maxDuration: 30,
        ratios: KLING_RATIOS,
        promptMax: 2500, prompt: "optional",
        imageInput: { min: 0, max: 10 }, videoInput: { min: 0, max: 5 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: true,
        modelVersions: [],
        hintKey: "kling40",
        hintDefault: "规格已登记、组装按登记字段（付费实测未做）：文生/首尾帧/全能参考，720P/1080P/4K，3–30 秒，画幅含 adaptive，提示词≤2500 字，参考图≤10、参考视频≤5；首尾帧模式只连首尾 2 张，参考素材请切全能参考模式；adaptive 画幅仅全能参考合法，文生/首尾帧选 adaptive 发送前拦截。元素/音色/HDR/原生音频开关未接，seed 不收。文生与全能参考必填提示词。参考视频只收公网 URL，本地视频发送前拦截（画布暂无上传托管）。",
    },
    "kling-video-4.0-flash": {
        id: "kling-video-4.0-flash", family: "kling", contractVerified: true, verification: "registered-unpaid", entryWired: true, publicMediaUrlOnly: true,
        resolutions: ["720P"], minDuration: 3, maxDuration: 20,
        ratios: KLING_RATIOS,
        promptMax: 2500, prompt: "optional",
        imageInput: { min: 0, max: 10 }, videoInput: { min: 0, max: 5 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: true,
        modelVersions: [],
        hintKey: "klingFlash",
        hintDefault: "规格已登记、组装按登记字段（付费实测未做）：文生/首帧/全能参考，仅 720P，3–20 秒，画幅含 adaptive，提示词≤2500 字，参考图≤10、参考视频≤5；不收尾帧/中间帧/音色/HDR，元素与原生音频开关未接，seed 不收；adaptive 画幅仅全能参考合法，文生/首帧选 adaptive 发送前拦截。文生与全能参考必填提示词。参考视频只收公网 URL，本地视频发送前拦截（画布暂无上传托管）。",
    },
    happywan: {
        id: "happywan", family: "happywan", contractVerified: true, verification: "registered-unpaid", entryWired: true, smartDuration: true,
        resolutions: ["480P", "720P", "1080P"], minDuration: 2, maxDuration: 45,
        ratios: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        promptMax: 25000, prompt: "optional",
        imageInput: { min: 0, max: 50 }, videoInput: { min: 0, max: 10 }, audioInput: { min: 0, max: 10 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: true, watermark: true,
        modelVersions: [],
        hintKey: "happywan",
        hintDefault: "规格已登记、组装按登记字段（付费实测未做）：文生/首尾帧/全能参考，480P/720P/1080P，2–45 秒或智能时长，画幅含 adaptive（默认），提示词≤25000 字，参考图≤50、参考视频≤10、参考音频≤10；首尾帧不能与参考素材混连。参考任务类型/输出格式/返回尾帧开关未接（走平台默认），seed 不收。",
    },
    "happywan-prime": {
        id: "happywan-prime", family: "happywan", contractVerified: true, verification: "registered-unpaid", entryWired: true, smartDuration: true,
        resolutions: ["480P", "720P", "1080P"], minDuration: 2, maxDuration: 45,
        ratios: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        promptMax: 25000, prompt: "optional",
        imageInput: { min: 0, max: 50 }, videoInput: { min: 0, max: 10 }, audioInput: { min: 0, max: 10 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: true, watermark: true,
        modelVersions: [],
        hintKey: "happywanPrime",
        hintDefault: "规格已登记、组装按登记字段（付费实测未做）：文生/首尾帧/全能参考，480P/720P/1080P，2–45 秒或智能时长，画幅含 adaptive（默认），提示词≤25000 字，参考图≤50、参考视频≤10、参考音频≤10；首尾帧不能与参考素材混连，参考视频另行计费。参考任务类型/输出格式/返回尾帧开关未接（走平台默认），seed 不收。",
    },
    "wan3.0-video": {
        id: "wan3.0-video", family: "wan", contractVerified: true, verification: "registered-unpaid", entryWired: true, publicMediaUrlOnly: true,
        resolutions: ["480P", "720P", "1080P"], minDuration: 2, maxDuration: 30,
        ratios: ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"],
        promptMax: 20000, prompt: "optional",
        imageInput: { min: 0, max: 10 }, videoInput: { min: 0, max: 5 }, audioInput: { min: 0, max: 5 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: true, generateAudio: true, watermark: true,
        modelVersions: [],
        hintKey: "wan30",
        hintDefault: "规格已登记、组装按登记字段（付费实测未做）：文生/首尾帧/全能参考，480P/720P/1080P，2–30 秒（智能时长 -1 未登记，不提供），画幅含 adaptive（默认，无 21:9），提示词≤20000 字，参考图≤10、参考视频≤5、参考音频≤5；首尾帧不能与参考素材混连。参考视频/音频只收公网 URL，本地素材发送前拦截（画布暂无上传托管）。文件/链接输入与 prompt_extend 开关未接。",
    },
    "wan3.0-video-prime": {
        id: "wan3.0-video-prime", family: "wan", contractVerified: true, verification: "registered-unpaid", entryWired: true, publicMediaUrlOnly: true,
        resolutions: ["480P", "720P", "1080P"], minDuration: 2, maxDuration: 30,
        ratios: ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"],
        promptMax: 20000, prompt: "optional",
        imageInput: { min: 0, max: 10 }, videoInput: { min: 0, max: 5 }, audioInput: { min: 0, max: 5 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: true, generateAudio: true, watermark: true,
        modelVersions: [],
        hintKey: "wan30Prime",
        hintDefault: "规格已登记、组装按登记字段（付费实测未做）：文生/首尾帧/全能参考，480P/720P/1080P，2–30 秒（智能时长 -1 未登记，不提供），画幅含 adaptive（默认，无 21:9），提示词≤20000 字，参考图≤10、参考视频≤5、参考音频≤5；首尾帧不能与参考素材混连。参考视频/音频只收公网 URL，本地素材发送前拦截（画布暂无上传托管）。文件/链接输入与 prompt_extend 开关未接。",
    },
} satisfies Record<string, VideoModelCapability>);

// magi-2 / MiniMax H3 家族能力声明（2026-12-21 现网 /api/video/models 实查登记值；
// 四模型均无 contract 字段）：参数面按规格收窄、发送前校验，组装走通用路径且不下发
// 未登记字段（seed/音频开关/水印/像素 size），付费实测未做。键为小写 id，id 保留现网原名。
const MINIMAX_H3_TIERS = ["480P", "768P", "1080P", "2K"];
Object.assign(VIDEO_MODEL_CAPABILITIES, {
    "magi-2": {
        id: "magi-2", family: "magi", contractVerified: false, verification: "spec-generic-unpaid", entryWired: true, publicMediaUrlOnly: true, ratioRequired: true,
        modes: ["text", "first_last_frame", "reference"], nativeAudio: true,
        resolutions: ["1080P"], minDuration: 4, maxDuration: 30,
        ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        promptMax: 15000, prompt: "optional",
        imageInput: { min: 0, max: 10 }, videoInput: { min: 0, max: 5 }, audioInput: { min: 0, max: 5 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "magi2",
        hintDefault: "规格已登记、组装通用口径、付费未验：文生/首尾帧/全能参考，仅 1080P，4–30 秒，画幅 21:9/16:9/4:3/1:1/3:4/9:16，提示词≤15000 字，画幅必填（auto/未选发送前拦截，不静默补默认），参考图≤10、参考视频≤5、参考音频≤5（参考视频/音频只收公网 URL，本地素材发送前拦截，画布暂无上传托管），原生带音频（无音频开关参数）；平台未登记 contract，请求按通用口径组装，不下发未登记字段（seed/水印/像素尺寸），超规格输入发送前拦截。",
    },
    "minimax-h3": {
        id: "MiniMax-H3", family: "minimax", contractVerified: false, verification: "spec-generic-unpaid", entryWired: true, promptMaxBytes: 7000, promptRequired: true,
        modes: ["text", "first_last_frame", "reference", "regeneration_768p_to_2k", "context_ir"],
        unavailableModes: ["regeneration_768p_to_2k", "context_ir"], mixedMediaMax: 12,
        resolutions: MINIMAX_H3_TIERS, minDuration: 4, maxDuration: 30,
        ratios: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        promptMax: 7000, prompt: "optional",
        imageInput: { min: 0, max: 9 }, videoInput: { min: 0, max: 3 }, audioInput: { min: 0, max: 3 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "minimaxH3",
        hintDefault: "规格已登记、组装通用口径、付费未验：文生/首尾帧/全能参考，480P/768P/1080P/2K（720 按 768P 发送），4–30 秒，画幅 adaptive/21:9/16:9/4:3/1:1/3:4/9:16，提示词必填且≤7000 字节（中文约 2333 字，超限发送前按字节拦截），参考图≤9、参考视频≤3、参考音频≤3、混合素材≤12；768P→2K 再生成（regeneration_768p_to_2k）与 Context-IR（context_ir）无 contract 入口，画布不提供该控件；不下发未登记字段（seed/音频开关/水印/像素尺寸），超规格输入发送前拦截。",
    },
    "minimax-h3-lite": {
        id: "MiniMax-H3-Lite", family: "minimax", contractVerified: false, verification: "spec-generic-unpaid", entryWired: true, promptMaxBytes: 7000, promptRequired: true,
        modes: ["text", "reference"], audioRequiresImage: true,
        resolutions: MINIMAX_H3_TIERS, minDuration: 1, maxDuration: 15,
        ratios: ["adaptive", "16:9", "9:16", "1:1"],
        promptMax: 7000, prompt: "optional",
        imageInput: { min: 0, max: 9 }, videoInput: { min: 0, max: 0 }, audioInput: { min: 0, max: 3 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "minimaxH3Lite",
        hintDefault: "规格已登记、组装通用口径、付费未验：文生/全能参考，480P/768P/1080P/2K（720 按 768P 发送），1–15 秒，画幅 adaptive/16:9/9:16/1:1，提示词必填且≤7000 字节（中文约 2333 字，超限发送前按字节拦截），参考图≤9、参考音频≤3（音频须带参考图），不收参考视频；不下发未登记字段（seed/音频开关/水印/像素尺寸），超规格输入发送前拦截。",
    },
    "minimax-h3-manju": {
        id: "MiniMax-H3-Manju", family: "minimax", contractVerified: false, verification: "spec-generic-unpaid", entryWired: true, promptMaxBytes: 7000, promptRequired: true,
        modes: ["reference"],
        resolutions: MINIMAX_H3_TIERS, minDuration: 1, maxDuration: 15,
        ratios: ["9:16", "16:9"],
        promptMax: 7000, prompt: "optional",
        imageInput: { min: 1, max: 9 }, videoInput: { min: 0, max: 0 }, audioInput: { min: 0, max: 0 },
        sourceVideoMaxMb: 0, sourceVideoMaxLongEdgePx: 0,
        seed: false, generateAudio: false, watermark: false,
        modelVersions: [],
        hintKey: "minimaxH3Manju",
        hintDefault: "规格已登记、组装通用口径、付费未验：仅全能参考，480P/768P/1080P/2K（720 按 768P 发送），1–15 秒，仅 9:16/16:9，参考图必填且≤9，提示词必填且≤7000 字节（中文约 2333 字，超限发送前按字节拦截），不收参考视频；风格（style）/语速（speed）参数画布未接、走平台默认（默认风格为真人武打戏·真实质感，做文戏/漫剧需改风格时当前画布改不了，请改用其他模型或知悉默认效果）；音频口径冲突：规格 limits 登记参考音频 0、规格说明称不接受角色音频，广场文案却称最多 3 段角色音频——画布按保守口径 0 拦截，口径统一前不下发音频；不下发未登记字段（seed/音频开关/水印/像素尺寸），超规格输入发送前拦截。",
    },
} satisfies Record<string, VideoModelCapability>);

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
    /** 水印开关（契约登记 watermark 的模型才下发 true；关/未登记不下发）。 */
    watermark?: boolean;
    /** pixverse-subject-swap 指定遮罩（contract optional keyframe_id/mask_id，成对语义见组装校验）。 */
    keyframeId?: string;
    maskId?: string;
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

/** UTF-8 字节数（MiniMax H3 提示词上限按字节计，中文 3 字节/字）。 */
export function promptByteLength(prompt: string): number {
    return new TextEncoder().encode(prompt).length;
}

function checkPromptBytes(capability: VideoModelCapability, prompt: string): VideoContractResult | null {
    if (!capability.promptMaxBytes) return null;
    const bytes = promptByteLength(prompt);
    if (bytes <= capability.promptMaxBytes) return null;
    return fail("videoContractPromptTooLongBytes", "模型 {{model}} 的提示词上限 {{max}} 字节（中文约 {{approxChars}} 字），当前 {{bytes}} 字节（{{count}} 字）；请删减后再生成（未提交、未计费）。", {
        model: capability.id, max: capability.promptMaxBytes, approxChars: Math.floor(capability.promptMaxBytes / 3), bytes, count: prompt.length,
    });
}

export function isPublicMediaUrl(url: string): boolean {
    return /^https?:\/\//i.test((url || "").trim());
}

/**
 * 参考视频/音频公网 URL 门禁（P0）：publicMediaUrlOnly 的 13 模型平台校验器只收
 * 公网 http(s) URL，画布本地素材是 dataURL/blob，连上必 400 invalid_video_request。
 * 画布/Agent 现无上传托管能力（本地存储仅浏览器 IndexedDB、Agent 仅转发请求），
 * 故发送前拦截明示原因与替代路径，绝不漏到平台 400。图片 dataURL 不受影响。
 */
function checkPublicMediaUrls(capability: VideoModelCapability, input: VideoContractInput): VideoContractResult | null {
    if (!capability.publicMediaUrlOnly) return null;
    const badVideo = input.videoUrls.findIndex((url) => url && !isPublicMediaUrl(url));
    const badAudio = input.audioUrls.findIndex((url) => url && !isPublicMediaUrl(url));
    if (badVideo < 0 && badAudio < 0) return null;
    const kind = badVideo >= 0 ? "参考视频" : "参考音频";
    return fail("videoContractPublicMediaUrlOnly", "模型 {{model}} 的{{kind}}只收公网 http(s) URL，当前连的是画布本地素材（dataURL），平台校验器会直接拒绝（400 invalid_video_request）；画布暂无上传托管，无法把本地素材换成公网 URL。请改连公网 URL 素材、断开本地{{kind}}，或改用支持本地素材托管的 MiniMax H3 家族模型（未提交、未计费）。", {
        model: capability.id, kind,
    });
}

/** Seedance 2.0 三模型画布未补声明：平台渠道发送前明示拦截，不走通用组装撞平台校验。 */
export function isSeedance20Model(model: string): boolean {
    return /seedance[-_ ]?2(\.0)?(?![0-9]|\.\d)/i.test((model || "").trim());
}

/**
 * 无 contract 的规格登记模型（magi-2 / MiniMax H3 家族）发送前校验：时长/画幅/
 * 参考数（含混合上限、音频须带图、首尾帧图数）/prompt 长度按登记规格拦截明示，
 * 不静默钳制、不静默丢素材。校验通过后由服务层走通用组装（不下发未登记字段）。
 * 返回 null = 通过；非规格模型（contract 模型/未登记）不在此校验，返回 null。
 */
export function validateSpecVideoInput(input: VideoContractInput): VideoContractError | null {
    const capability = videoModelCapability(input.model);
    if (!capability || capability.verification !== "spec-generic-unpaid") return null;
    const durationError = checkDuration(capability, input.duration);
    if (durationError && !durationError.ok) return durationError.error;
    const ratio = input.ratio.trim();
    if (capability.ratioRequired && (!ratio || ratio === "auto")) {
        const result = fail("videoContractRatioRequired", "模型 {{model}} 的画幅必填（登记画幅：{{ratios}}），当前未选/auto，平台不接受省略；请在视频参数里选定画幅后再生成（未提交、未计费）。", {
            model: capability.id, ratios: capability.ratios.join(" / "),
        });
        if (!result.ok) return result.error;
    }
    if (ratio && ratio !== "auto" && capability.ratios.length && !capability.ratios.includes(ratio)) {
        const result = fail("videoContractRatioUnsupported", "模型 {{model}} 不支持 {{ratio}} 画幅（登记画幅：{{ratios}}）；请在视频参数里改选后再生成（未提交、未计费）。", {
            model: capability.id, ratio, ratios: capability.ratios.join(" / "),
        });
        if (!result.ok) return result.error;
    }
    for (const [kind, count] of [["image", input.imageUrls.length], ["video", input.videoUrls.length], ["audio", input.audioUrls.length]] as const) {
        const countError = checkCount(capability, kind, count);
        if (countError && !countError.ok) return countError.error;
    }
    const mixed = input.imageUrls.length + input.videoUrls.length + input.audioUrls.length;
    if (capability.mixedMediaMax !== undefined && mixed > capability.mixedMediaMax) {
        const result = fail("videoSpecMixedMediaTooMany", "模型 {{model}} 的混合参考素材上限 {{max}} 个，当前共 {{count}} 个（图/视频/音频合计）；请断开多余素材后再生成（未提交、未计费）。", {
            model: capability.id, max: capability.mixedMediaMax, count: mixed,
        });
        if (!result.ok) return result.error;
    }
    if (capability.audioRequiresImage && input.audioUrls.length > 0 && input.imageUrls.length === 0) {
        const result = fail("videoSpecAudioRequiresImage", "模型 {{model}} 的参考音频须带参考图一起连，当前只连了音频；请补连参考图或断开音频后再生成（未提交、未计费）。", {
            model: capability.id,
        });
        if (!result.ok) return result.error;
    }
    // 首尾帧模式通用组装只发首/尾 2 张：登记了首尾帧模式的模型连更多图时拦截，
    // 引导切全能参考，不静默丢图（无首尾帧模式的 Lite/Manju 由服务层强制参考角色）。
    if (input.videoMode !== "reference" && capability.modes?.includes("first_last_frame") && input.imageUrls.length > 2) {
        const result = fail("videoContractFrameImagesTooMany", "模型 {{model}} 首尾帧模式只收首/尾 2 张图，当前连了 {{count}} 张；请切全能参考模式作参考图，或断开多余图片（未提交、未计费）。", {
            model: capability.id, count: input.imageUrls.length,
        });
        if (!result.ok) return result.error;
    }
    const prompt = input.prompt.trim();
    if (capability.promptRequired && !prompt) {
        const result = fail("videoContractPromptRequiredSpec", "模型 {{model}} 的提示词必填，当前为空；请填写提示词后再生成（未提交、未计费）。", { model: capability.id });
        if (!result.ok) return result.error;
    }
    const lengthError = checkPromptLength(capability, prompt);
    if (lengthError && !lengthError.ok) return lengthError.error;
    const bytesError = checkPromptBytes(capability, prompt);
    if (bytesError && !bytesError.ok) return bytesError.error;
    const mediaError = checkPublicMediaUrls(capability, input);
    if (mediaError && !mediaError.ok) return mediaError.error;
    return null;
}

/**
 * 按契约组装平台视频创建请求体。只对 contractVerified 模型调用（PixVerse 11 contract 对齐 +
 * Kling/HappyWan/Wan 7 登记字段对齐、付费实测未做）；magi-2/H3 家族无 contract，
 * 经 validateSpecVideoInput 校验后由服务层走通用组装，未登记模型同样走通用组装。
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
    const mediaError = checkPublicMediaUrls(capability, input);
    if (mediaError) return mediaError;
    const prompt = input.prompt.trim();
    const resolution = resolveContractResolution(capability, input.vquality);
    const base: Record<string, unknown> = { model: capability.id };
    if (resolution) base.resolution = resolution;

    if (capability.family !== "pixverse") return buildContentContractBody(capability, input, base, prompt);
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
            if (capability.id === "pixverse-subject-swap") {
                // contract optional keyframe_id/mask_id：留空 = 自动检测；mask_id 必须带同一次
                // mask-selection 流程的 keyframe_id，单独填 mask_id 发送前拦截明示，不发出去撞错。
                const keyframeId = (input.keyframeId || "").trim();
                const maskId = (input.maskId || "").trim();
                if (maskId && !keyframeId) {
                    return fail("videoContractMaskRequiresKeyframe", "模型 {{model}} 指定遮罩时 mask_id 必须与同一次遮罩选择流程的 keyframe_id 成对填写；当前只填了 mask_id，请补 keyframe_id 或清空两者改自动检测（未提交、未计费）。", { model: capability.id });
                }
                if (keyframeId) base.keyframe_id = keyframeId;
                if (maskId) base.mask_id = maskId;
            }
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
        fusion: { min: 1, max: 10 }, extend: { min: 0, max: 0 }, expand: { min: 0, max: 0 },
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
    // expand（扩画幅）平台要源视频不是图片：恰好 1 个源视频 + 目标画幅，图片/提示词被拒。
    if (mode === "expand" && videos !== 1) {
        return fail("videoContractExpandVideo", "模型 {{model}} 的扩画幅（expand）模式需要恰好 1 个源视频（不是图片），当前连了 {{count}} 个视频、{{images}} 张图；请连源视频并选目标画幅，或改用图生/文生模式（未提交、未计费）。", {
            model: capability.id, count: videos, images,
        });
    }
    if (mode !== "extend" && mode !== "expand" && mode !== "fusion" && videos > 0) {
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
        // img 模式提示词上限 2048 字（严于模型级 5000），发送前按模式拦截。
        if (mode === "img" && prompt.length > 2048) {
            return fail("videoContractImgPromptTooLong", "模型 {{model}} 的 img（图生）模式提示词上限 2048 字，当前 {{count}} 字；请删减提示词，或改用文生/融合模式（上限 5000 字）后再生成（未提交、未计费）。", {
                model: capability.id, count: prompt.length,
            });
        }
        const lengthError = checkPromptLength(capability, prompt);
        if (lengthError) return lengthError;
    }
    // 版本×模式音频门禁明示：generate_audio 仅 v5.5/v5.6/v6/c1 的
    // text/img/transition/fusion 支持；不支持组合不再静默丢弃开关，发送前拦截。
    if (input.generateAudio && !(PIXVERSE_AUDIO_VERSIONS.has(version) && PIXVERSE_AUDIO_MODES.has(mode))) {
        return fail("videoContractAudioVersionMode", "模型 {{model}} 的 {{version}} 版 {{mode}} 模式不支持生成音频（仅 v5.5/v5.6/v6/c1 的文生/图生/首尾帧/融合支持）；请换版本/模式，或在视频参数里关闭生成音频后再生成（未提交、未计费）。", {
            model: capability.id, version, mode,
        });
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

/**
 * Kling / HappyWan / Wan 3.0 组装（2026-12-21 现网 contract 登记字段）：
 * - 路由由 content 推断（登记 notes）：只有提示词 = 文生，帧图 = 图生，参考素材 = 全能参考；
 *   画布 videoMode 决定图片角色（frames → first_frame/last_frame，reference → reference_image），
 *   角色显式下发（Kling 默认 first_frame、HappyWan/Wan 默认 reference_image，不靠默认值猜）。
 * - 参考视频/音频按登记上限拦截；视频不带 role（Kling 登记默认 reference_video，base_video 未接）。
 * - 画幅只下发登记枚举内取值（含 adaptive）；auto/未选不下发走平台默认（Kling 16:9、HappyWan/Wan adaptive）；
 *   枚举外画幅（如 Wan 的 21:9）发送前拦截明示，不静默换画幅。
 * - generate_audio 只对登记该字段的 HappyWan/Wan 下发布尔值（平台默认 true，关时必须显式 false）；
 *   watermark 登记为 optional，开时下发 true、关时不下发；seed 只对 Wan 下发并校验登记值域。
 * - 未接登记字段（元素/音色/HDR/prompt_mode/draft_id、参考任务类型/输出格式/返回尾帧、
 *   文件/链接/prompt_extend）不下发，参数面 hint 明示。付费真调用未做。
 */
function buildContentContractBody(capability: VideoModelCapability, input: VideoContractInput, base: Record<string, unknown>, prompt: string): VideoContractResult {
    const smartDuration = Boolean(capability.smartDuration) && input.duration === -1;
    if (!smartDuration) {
        const durationError = checkDuration(capability, input.duration);
        if (durationError) return durationError;
    }
    for (const [kind, count] of [["image", input.imageUrls.length], ["video", input.videoUrls.length], ["audio", input.audioUrls.length]] as const) {
        const countError = checkCount(capability, kind, count);
        if (countError) return countError;
    }
    const lengthError = checkPromptLength(capability, prompt);
    if (lengthError) return lengthError;

    const ratio = input.ratio.trim();
    if (ratio && ratio !== "auto") {
        if (!capability.ratios.includes(ratio)) {
            return fail("videoContractRatioUnsupported", "模型 {{model}} 不支持 {{ratio}} 画幅（登记画幅：{{ratios}}）；请在视频参数里改选后再生成（未提交、未计费）。", {
                model: capability.id, ratio, ratios: capability.ratios.join(" / "),
            });
        }
        base.ratio = ratio;
    }

    const mode = input.videoMode === "reference" ? "reference" : "frames";
    // Kling 4.0/flash 的 adaptive 画幅仅全能参考合法，文生/首尾帧发送前拦截。
    if ((capability.id === "kling-video-4.0" || capability.id === "kling-video-4.0-flash") && ratio === "adaptive" && mode !== "reference") {
        return fail("videoContractKlingAdaptiveReferenceOnly", "模型 {{model}} 的 adaptive 画幅仅全能参考模式合法，当前是{{modeLabel}}；请切全能参考模式，或改选具体画幅（{{ratios}}）后再生成（未提交、未计费）。", {
            model: capability.id, modeLabel: input.imageUrls.length > 0 ? "首尾帧模式" : "文生模式", ratios: capability.ratios.filter((item) => item !== "adaptive").join(" / "),
        });
    }
    const images = input.imageUrls.length;
    const videos = input.videoUrls.length;
    const audios = input.audioUrls.length;
    let imageRoles: string[];
    let promptRequired: boolean;

    if (capability.id === "kling-4.5-preview") {
        // 登记：reference_image / video_url / element / voice / audio 均被拒，只收文生与首尾帧。
        if (mode === "reference" && images > 0) {
            return fail("videoContractReferenceImagesRejected", "模型 {{model}} 不收参考图（当前全能参考模式连了 {{count}} 张）；请切首尾帧模式连首/尾帧图，或断开图片走文生（未提交、未计费）。", {
                model: capability.id, count: images,
            });
        }
        imageRoles = images === 0 ? [] : images === 1 ? ["first_frame"] : ["first_frame", "last_frame"];
        promptRequired = images === 0;
    } else if (capability.id === "kling-video-4.0-flash") {
        // 登记：单张首帧可收，last_frame / middle_frame 被拒；参考素材走全能参考。
        if (mode === "frames" && images > 1) {
            return fail("videoContractLastFrameRejected", "模型 {{model}} 不收尾帧（首尾帧模式当前连了 {{count}} 张图）；只连 1 张首帧，或切全能参考模式把图片作参考图（未提交、未计费）。", {
                model: capability.id, count: images,
            });
        }
        imageRoles = mode === "reference" ? input.imageUrls.map(() => "reference_image") : images === 1 ? ["first_frame"] : [];
        promptRequired = mode === "reference" || images === 0;
    } else if (capability.family === "kling") {
        // kling-video-4.0：首尾帧模式只收首/尾 2 张，更多图片必须切全能参考，不静默丢图。
        if (mode === "frames" && images > 2) {
            return fail("videoContractFrameImagesTooMany", "模型 {{model}} 首尾帧模式只收首/尾 2 张图，当前连了 {{count}} 张；请切全能参考模式作参考图，或断开多余图片（未提交、未计费）。", {
                model: capability.id, count: images,
            });
        }
        imageRoles = mode === "reference" ? input.imageUrls.map(() => "reference_image") : images === 0 ? [] : images === 1 ? ["first_frame"] : ["first_frame", "last_frame"];
        promptRequired = mode === "reference" || images === 0;
    } else {
        // HappyWan / Wan：首尾帧不能与参考素材混连（登记 notes）；提示词与素材至少给一样。
        if (mode === "frames" && images > 2) {
            return fail("videoContractFrameImagesTooMany", "模型 {{model}} 首尾帧模式只收首/尾 2 张图，当前连了 {{count}} 张；请切全能参考模式作参考图，或断开多余图片（未提交、未计费）。", {
                model: capability.id, count: images,
            });
        }
        if (mode === "frames" && images > 0 && (videos > 0 || audios > 0)) {
            return fail("videoContractFramesMixedReference", "模型 {{model}} 首尾帧不能与参考视频/音频混连；请切全能参考模式，或断开参考素材只留首尾帧（未提交、未计费）。", { model: capability.id });
        }
        imageRoles = mode === "reference" ? input.imageUrls.map(() => "reference_image") : images === 0 ? [] : images === 1 ? ["first_frame"] : ["first_frame", "last_frame"];
        promptRequired = false;
        if (!prompt && images + videos + audios === 0) {
            return fail("videoContractPromptOrMediaRequired", "模型 {{model}} 需要提示词或参考素材至少一样，当前两者都没有；请填写提示词或连接参考图/视频/音频后再生成（未提交、未计费）。", { model: capability.id });
        }
    }
    if (promptRequired && !prompt) {
        return fail("videoContractPromptRequired", "模型 {{model}} 的 {{mode}} 模式需要填写提示词；请补齐后再生成（未提交、未计费）。", {
            model: capability.id, mode: mode === "reference" ? "reference" : "text",
        });
    }

    base.duration = input.duration;
    if (capability.generateAudio) base.generate_audio = input.generateAudio;
    if (capability.watermark && input.watermark) base.watermark = true;
    if (capability.family === "wan" && input.seed !== undefined) {
        if (input.seed !== -1 && (input.seed < 0 || input.seed > 2147483647)) {
            return fail("videoContractWanSeedRange", "模型 {{model}} 的 seed 须为 -1 或 0–2147483647 之间，当前 {{seed}}；请调整后再生成（未提交、未计费）。", { model: capability.id, seed: input.seed });
        }
        base.seed = input.seed;
    }
    const content: Array<Record<string, unknown>> = [];
    if (prompt) content.push(textItem(prompt));
    input.imageUrls.forEach((url, index) => content.push({ type: "image_url", image_url: { url }, role: imageRoles[index] }));
    input.videoUrls.forEach((url) => content.push(videoItem(url)));
    input.audioUrls.forEach((url) => content.push(audioItem(url)));
    base.content = content;
    return { ok: true, body: base, mode: mode === "reference" ? "reference" : images > 0 ? "frames" : "text" };
}
