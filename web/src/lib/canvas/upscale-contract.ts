import { MAX_UPSCALE_LONG_EDGE, UPSCALE_MULTIPLIERS } from "./canvas-image-data";

/**
 * 放大/图层分离平台契约核查结论（泳道 E，2026-12-18 只读公开面，零付费零真实调用）：
 * - GET /api/public-models（200）：47 个模型 ID 纯列表，无规格字段。图层分离两 ID
 *   （seedream-v5-flash/layer-decomposition、seedream-v5-pro/layer-decomposition）在册；
 *   图片 AI 超分模型不在册（无 upscale/super-resolution 类 ID）。
 * - 图片规格接口不存在：/api/image/models、/api/images/models 均 404；/api/models 需登录。
 *   故图层分离参数登记（size 档位/n/response_format/image 字段/响应 data[] 形态）无公开
 *   契约可核，画布按上游公开规格组装（见 image-platform-compat.ts），付费实测未做。
 * - GET /api/video/models（200）：pixverse-video-upscale 契约完整——resolutions 仅 ["4K"]、
 *   modes ["upscale"]、required [duration]、exactly_one_of [content.video_url, source_task_id]、
 *   defaults resolution=4K、notes 明示输出恒 4K 且 prompt/图片/音频/画幅被拒、
 *   limits 参考视频 1 个/源视频上限 100MB、时长 1–30 秒。无 2/4/6 倍倍率档、无 fps 档。
 *
 * 纪律：契约没有的档位不做选择器冒充；入口明示缺什么（文案见 locales 新增 key）。
 */
export const PLATFORM_CONTRACT_CHECKED_AT = "2026-12-18";

/** 图片放大现状：本地插值（非 AI 超分），倍率/模式以 canvas-image-data 为唯一出处。 */
export const IMAGE_UPSCALE_CONTRACT = {
    kind: "local-interpolation",
    /** 平台公开目录无图片 AI 超分模型登记，6 倍与 AI 模式档（LibTV 5 模式）门控。 */
    aiSuperResolutionRegistered: false,
    multipliers: UPSCALE_MULTIPLIERS,
    maxLongEdge: MAX_UPSCALE_LONG_EDGE,
    algorithms: ["high", "bilinear", "nearest"] as const,
} as const;

/** 视频高清现状：平台契约固定输出 4K，无倍率选择、无 fps 提升档。 */
export const VIDEO_UPSCALE_CONTRACT = {
    modelId: "pixverse-video-upscale",
    resolutions: ["4K"] as const,
    multiplierTiers: [] as const,
    fpsTiers: [] as const,
    minDuration: 1,
    maxDuration: 30,
    sourceVideoMaxMb: 100,
} as const;

/** 图层分离现状：模型 ID 已登记公开目录，参数规格未公开，画布可发送组装、付费未验。 */
export const LAYER_DECOMPOSITION_CONTRACT = {
    modelIdsRegistered: true,
    publicSpecPublished: false,
    canvasAssemblyReady: true,
    paidVerified: false,
} as const;
