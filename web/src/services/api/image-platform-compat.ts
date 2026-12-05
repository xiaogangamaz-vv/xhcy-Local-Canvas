import axios from "axios";

import { imageSizePresets, parseAspectRatio, parsePixelSize } from "@/lib/media-size";

/**
 * 平台自有渠道（ai.xhcyai.org）的生图兼容规则，与通用 OpenAI 渠道分开维护：
 * - 该平台拒绝一切跨域预检，浏览器直连必然网络层失败，只能回退本地 Agent 代理；
 * - 该平台对在售生图模型收紧参数登记：只接受 response_format="url"，n 只登记了 1；
 *   quality / background / output_format 按模型逐个声明（ImageExtraParams 声明表，见
 *   platformExtraParamFields），声明了的按值域放行、没声明的发送即被参数门 400 拒绝；
 * - 该平台的 /images/edits 有硬闸门：除 gpt-image-2.6-flare / gpt-image-2.6-sunburst 外，
 *   一切模型调用 edits 无条件 501，所以带参考图也统一走 /images/generations + image 字段，
 *   由平台服务端翻译成上游协议（2.6 两模型在 generations 带参考图时平台会内部改道 edits）。
 * - 尺寸校验分家族：gpt-image 家族是范围型校验，画布的像素框都能过；nano-banana 家族是
 *   固定枚举框校验，画布预设框不在枚举内必被 size_not_supported 拒绝，只能走 aspect 形式
 *   （见 platformAspectParams）。
 */

/** 平台渠道的固定域名；子域名与仿冒域名都不算。 */
export const PLATFORM_IMAGE_HOST = "ai.xhcyai.org";

/** 判定是否为平台渠道：baseUrl 的 hostname 恰为 ai.xhcyai.org。 */
export function isPlatformImageChannel(baseUrl: string): boolean {
    try {
        return new URL(baseUrl.trim()).hostname === PLATFORM_IMAGE_HOST;
    } catch {
        return false;
    }
}

/**
 * 平台 aspect 参数家族：平台能力表（relay/billing/ratio/image.go）里声明 AcceptsAspectParams 的模型 id。
 * 这些模型的像素 size 走固定枚举框校验，画布的预设框（如 2:3 的 1024x1536）不在枚举内、必被
 * size_not_supported 拒绝；正道是发 aspect_ratio + image_size——平台校验见到 aspect 形式会整体跳过
 * 像素闸门（relay/controller/image.go validateImageRequest），再由服务端翻译成 Gemini imageConfig，
 * 文生图与带参考图走同一条翻译、两种路径都消费。
 * 只能用精确 id 集合，不能按 nano-banana 前缀匹配：同前缀的 nano-banana-fast / nano-banana 在能力表里是
 * UnvalidatedPassThrough、未声明 aspect 参数，平台对未声明模型收到 aspect 字段会直接 400
 * （同文件 validateAspectParams），且透传模型本就没有像素闸门、不需要 aspect 形式。
 */
const PLATFORM_ASPECT_MODEL_IDS = new Set(["nano-banana-2", "nano-banana-pro", "gemini-nano-banana-2.1", "gemini-2.5-flash-image"]);

/** 平台发布的家族比例枚举（relay/billing/ratio/image.go ImageAspectRatios）；画布的 9:21 不在其中。 */
const PLATFORM_ASPECT_RATIOS = ["1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];

/** 只有 nano-banana-2 与 gemini-nano-banana-2.1 另多四档比例（同文件 extraImageAspectRatios）。 */
const PLATFORM_ASPECT_EXTRA_RATIOS = ["1:4", "4:1", "1:8", "8:1"];
const PLATFORM_ASPECT_EXTRA_MODEL_IDS = new Set(["nano-banana-2", "gemini-nano-banana-2.1"]);

function gcd(a: number, b: number): number {
    return b ? gcd(b, a % b) : a;
}

function reduceRatio(width: number, height: number): string {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return `${width}:${height}`;
    const divisor = gcd(width, height) || 1;
    return `${width / divisor}:${height / divisor}`;
}

/** 在画布尺寸预设表里按像素框精确反查（档位, 比例）；27 个框互不重复，查到即唯一。 */
function presetForPixelBox(size: string): { scale: string; ratio: string } | undefined {
    for (const [scale, ratios] of Object.entries(imageSizePresets)) {
        for (const [ratio, box] of Object.entries(ratios)) {
            if (box === size) return { scale, ratio };
        }
    }
    return undefined;
}

/**
 * 把原始尺寸（节点 config 的 size 原值：像素串 / 比例串 / "auto"）整形成平台 aspect 参数。
 * 非 aspect 家族模型返回 undefined（调用方走像素 size 老路）；家族模型返回要发的字段（可为空对象，
 * 表示尺寸不设、由平台默认）。比例来源：比例串直接用（它来自「分辨率自动」，没有档位，只发
 * aspect_ratio）；像素串先在预设表精确反查（档位, 比例），查不到（用户手动 W/H）时用最大公约数
 * 约分得比例、档位无从得知、同样只发 aspect_ratio。比例不在该模型发布的枚举内（如 9:21）时抛
 * 明确错误让原文显形在节点上——不静默换比例、不静默降级。
 */
export function platformAspectParams(model: string, rawSize?: string): { aspectRatio?: string; imageSize?: string } | undefined {
    if (!PLATFORM_ASPECT_MODEL_IDS.has(model)) return undefined;
    const value = (rawSize || "").trim();
    if (!value || value.toLowerCase() === "auto") return {};
    let ratio: string | undefined;
    let tier: string | undefined;
    const parsedRatio = parseAspectRatio(value);
    if (parsedRatio) {
        // 比例串保留用户所选的原始写法（如 9:21、21:9 都不是最简分数），不约分，报错时报的也是它。
        ratio = `${parsedRatio.width}:${parsedRatio.height}`;
    } else {
        const pixels = parsePixelSize(value);
        if (!pixels) return {};
        const preset = presetForPixelBox(`${pixels.width}x${pixels.height}`);
        if (preset) {
            ratio = preset.ratio;
            tier = preset.scale.toUpperCase();
        } else {
            ratio = reduceRatio(pixels.width, pixels.height);
        }
    }
    if (ratio) {
        // 按数值匹配该模型发布的枚举并换成枚举写法（如约分出的 7:3 换成枚举里的 21:9）；
        // 数值都对不上的比例平台不收，抛明确错误，不静默换比例或降级。
        const allowed = PLATFORM_ASPECT_EXTRA_MODEL_IDS.has(model) ? [...PLATFORM_ASPECT_RATIOS, ...PLATFORM_ASPECT_EXTRA_RATIOS] : PLATFORM_ASPECT_RATIOS;
        const parsed = parseAspectRatio(ratio);
        const canonical = parsed ? allowed.find((item) => { const candidate = parseAspectRatio(item); return candidate ? candidate.width * parsed.height === parsed.width * candidate.height : false; }) : undefined;
        if (!canonical) {
            throw new Error(`平台 ${model} 模型不支持 ${ratio} 比例，请改用其他比例或模型`);
        }
        ratio = canonical;
    }
    return { ...(ratio ? { aspectRatio: ratio } : {}), ...(tier ? { imageSize: tier } : {}) };
}

/**
 * 平台 ImageExtraParams 声明表（relay/billing/ratio/image.go 的 ImageExtraParams map，2026-12-05 逐行核对）：
 * 只有表中模型声明了对应参数；声明外发送即 400 param_not_supported（四个 Gemini 原生 banana 模型的
 * quality 是唯一例外——平台静默清零，但画布不发为净）。值域：quality 标准枚举 {auto, low, medium, high}，
 * ExtendedQuality 的四个 flare/sunburst 另加 {xhigh, max}（下放到标准枚举模型会吃 param_value_not_supported）；
 * background 共享 {auto, opaque, transparent}；output_format 共享 {png, jpeg, webp}，seedream-v5.5 被
 * OutputFormats 收窄为 {png, jpeg} 且未声明 quality（只放行 background / output_format）。
 * 运营 overlay 可为个别 id 补声明（代码查不到生产配置），本表是代码侧完整口径。
 */
const PLATFORM_QUALITY_STANDARD = ["auto", "low", "medium", "high"];
const PLATFORM_QUALITY_EXTENDED = [...PLATFORM_QUALITY_STANDARD, "xhigh", "max"];
const PLATFORM_BACKGROUND_VALUES = ["auto", "opaque", "transparent"];
const PLATFORM_OUTPUT_FORMAT_VALUES = ["png", "jpeg", "webp"];

const PLATFORM_EXTRA_PARAM_DECLARATIONS: Record<string, { quality?: string[]; background?: string[]; outputFormats?: string[] }> = {
    "gpt-image-2": { quality: PLATFORM_QUALITY_STANDARD, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.5": { quality: PLATFORM_QUALITY_STANDARD, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.5-flare": { quality: PLATFORM_QUALITY_EXTENDED, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.5-sunburst": { quality: PLATFORM_QUALITY_EXTENDED, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.6-flare": { quality: PLATFORM_QUALITY_EXTENDED, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.6-sunburst": { quality: PLATFORM_QUALITY_EXTENDED, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "seedream-v5.5": { background: PLATFORM_BACKGROUND_VALUES, outputFormats: ["png", "jpeg"] },
};

export type PlatformExtraParamInput = { quality?: string; background?: string; outputFormat?: string };

/**
 * 平台渠道按声明放行的 quality / background / output_format 字段：
 * - 模型不在声明表里（banana 家族、nano-banana-fast 等）：三项全剥，返回空对象，与此前口径一致；
 * - 参数未对此模型声明（如 seedream-v5.5 的 quality）：不发，静默剥离；
 * - 参数已声明但取值不在值域内：抛明确错误点名模型与字段取值——不静默改值、不硬发等平台 400，
 *   与比例越界预检（platformAspectParams）同一口径。
 */
export function platformExtraParamFields(model: string, input: PlatformExtraParamInput): Record<string, string> {
    const declared = PLATFORM_EXTRA_PARAM_DECLARATIONS[model];
    if (!declared) return {};
    const fields: Record<string, string> = {};
    const apply = (field: "quality" | "background" | "output_format", value: string | undefined, allowed: string[] | undefined) => {
        if (!value) return;
        if (!allowed) return;
        if (!allowed.includes(value)) throw new Error(`平台 ${model} 模型不支持 ${field}=${value}，请改用其他取值或模型`);
        fields[field] = value;
    };
    apply("quality", input.quality, declared.quality);
    apply("background", input.background, declared.background);
    apply("output_format", input.outputFormat, declared.outputFormats);
    return fields;
}

/** 面板门控用：该模型在平台声明的 quality 值域（不含 auto——画布的 auto 是「不设置」语义、从不下发）；未声明 quality 返回空数组。 */
export function platformDeclaredQualityValues(model: string): string[] {
    return (PLATFORM_EXTRA_PARAM_DECLARATIONS[model]?.quality || []).filter((value) => value !== "auto");
}

/** 工具门控用：该模型是否在平台声明了 background（声明了，background=transparent 才会被整形层真正转发、可期待透明底）。 */
export function platformDeclaresBackground(model: string): boolean {
    return Boolean(PLATFORM_EXTRA_PARAM_DECLARATIONS[model]?.background);
}

export type PlatformGenerationBodyInput = { model: string; prompt: string; size?: string; configSize?: string; images?: string[] } & PlatformExtraParamInput;

/**
 * 平台渠道的生图请求体：只发已登记参数，n 恒 1（多张由调用方拆成多次顺序请求），response_format 只要 url；
 * quality / background / output_format 由 platformExtraParamFields 按模型声明放行（未传即不发）。
 * 尺寸分家族：aspect 家族模型按 platformAspectParams 发 aspect_ratio / image_size、不发像素 size
 * （推导来源优先用 configSize 原值——它还保留着比例串与档位信息；缺省时退回已解析的 size 像素串）；
 * 其余模型像素 size 透传，与此前一致。
 * 带参考图时加 image 字段：平台 ImageRequest 的 image 收 data URL 字符串或字符串数组，这里统一用数组
 * （单张也用数组，契约两者皆收）；无参考图不带该字段，纯文生图行为不变。参考图照调用方给的原样放入——
 * 正常经 imageToDataUrl 已是 data URL；个别非 data URL 不在画布侧丢弃或伪造转换，平台按模型策略决定收不收，
 * 不收时错误原文会回到节点上。
 */
export function buildPlatformGenerationBody(input: PlatformGenerationBodyInput) {
    const aspect = platformAspectParams(input.model, input.configSize ?? input.size);
    return {
        model: input.model,
        prompt: input.prompt,
        n: 1,
        ...(aspect
            ? { ...(aspect.aspectRatio ? { aspect_ratio: aspect.aspectRatio } : {}), ...(aspect.imageSize ? { image_size: aspect.imageSize } : {}) }
            : input.size
              ? { size: input.size }
              : {}),
        response_format: "url",
        ...platformExtraParamFields(input.model, input),
        ...(input.images?.length ? { image: input.images } : {}),
    };
}

/** 平台渠道要把一次 n 张的请求拆成几次 n=1 的顺序请求。 */
export function platformRequestRuns(n: number): number {
    return Math.max(1, Math.floor(n) || 1);
}

/**
 * 是否属于网络层失败：请求没有拿到任何响应（跨域预检被拒、断网、DNS 失败等）。
 * 超时不算（ECONNABORTED / ETIMEDOUT / TimeoutError）——请求可能已经送达并计费，不许自动重试；
 * 用户主动取消也不算（axios cancel / AbortError）。
 */
export function isNetworkLayerFailure(error: unknown): boolean {
    if (axios.isCancel(error)) return false;
    if (axios.isAxiosError(error)) {
        if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") return false;
        return !error.response;
    }
    if (error instanceof DOMException) return false;
    // fetch 的网络失败统一是 TypeError（Failed to fetch / Load failed）。
    return error instanceof TypeError;
}
