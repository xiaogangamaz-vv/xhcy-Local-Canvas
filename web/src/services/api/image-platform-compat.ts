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
// gemini-nano-banana-3 于 2026-12-21 按广场文案口径加入 aspect 家族；2026-12-24 对平台仓
// 登记代码（relay/billing/ratio/image.go + image_nano_banana_3.go）复核：后端已声明
// background/output_format（png/jpeg）/thinking（minimal/medium/high）、8K 档、自定义比例、
// 自定义像素框与二进制 mask。画布跟上 background/output_format 声明（透明开关真下发）与
// 自定义比例放行；8K 档位、mask、thinking、task（upscale/svg_layering 分层）入口未接，
// 面板明示、不下发对应参数。透明/分层真调用未验（付费挂账），明示保留。
// 参考图上限登记未给，reference-limit 不收录不拦截。
const PLATFORM_ASPECT_MODEL_IDS = new Set(["nano-banana-2", "nano-banana-pro", "gemini-nano-banana-2.1", "gemini-2.5-flash-image", "gemini-nano-banana-3"]);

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
    if (ratio && model === "gemini-nano-banana-3") {
        // NB3 后端声明自定义比例（ModelAcceptsCustomAspectRatio）：任意正整数 W:H 放行，
        // 只做写法归一（去前导零），不套家族枚举；极端比例同理放行。
        const parsed = parseAspectRatio(ratio);
        if (!parsed || !Number.isInteger(parsed.width) || !Number.isInteger(parsed.height)) {
            throw new Error(`平台 ${model} 模型不支持 ${ratio} 比例（自定义比例须为正整数 W:H），请改用其他比例或模型`);
        }
        ratio = `${parsed.width}:${parsed.height}`;
    } else if (ratio) {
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
 * 平台 ImageExtraParams 声明表（relay/billing/ratio/image.go 的 ImageExtraParams map，
 * 2026-12-24 逐行复核）：只有表中模型声明了对应参数；声明外发送即 400 param_not_supported
 * （四个 Gemini 原生 banana 模型的 quality 是唯一例外——平台静默清零，但画布不发为净）。
 * 值域：quality 标准枚举 {auto, low, medium, high}，ExtendedQuality 另加 {xhigh, max}
 * （下放到标准枚举模型会吃 param_value_not_supported；后端 gpt-image-2.5-flare 亦声明
 * ExtendedQuality，画布按 2026-12-21 文案口径收窄为标准值域、只少发不多发，不吃 400）；
 * background 共享 {auto, opaque, transparent}；output_format 共享 {png, jpeg, webp}，
 * seedream-v5.5 与 gemini-nano-banana-3 被 OutputFormats 收窄为 {png, jpeg} 且未声明 quality。
 * gpt-image-2-vip 不在后端登记表内（2026-12-21 按家族文案误加、已移除）：三项全不发，
 * 否则恒发 output_format=png 每请求必吃 param_not_supported。运营 overlay 可为个别 id
 * 补声明（生产配置代码查不到），本表按代码登记口径，overlay 补了也不多发、不会吃 400。
 */
const PLATFORM_QUALITY_STANDARD = ["auto", "low", "medium", "high"];
const PLATFORM_QUALITY_EXTENDED = [...PLATFORM_QUALITY_STANDARD, "xhigh", "max"];
const PLATFORM_BACKGROUND_VALUES = ["auto", "opaque", "transparent"];
const PLATFORM_OUTPUT_FORMAT_VALUES = ["png", "jpeg", "webp"];

const PLATFORM_EXTRA_PARAM_DECLARATIONS: Record<string, { quality?: string[]; background?: string[]; outputFormats?: string[] }> = {
    "gpt-image-2": { quality: PLATFORM_QUALITY_STANDARD, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.5": { quality: PLATFORM_QUALITY_STANDARD, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.5-flare": { quality: PLATFORM_QUALITY_STANDARD, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "grok-imagine-image-2.0": { quality: PLATFORM_QUALITY_STANDARD },
    "gpt-image-2.5-sunburst": { quality: PLATFORM_QUALITY_EXTENDED, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.6-flare": { quality: PLATFORM_QUALITY_EXTENDED, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "gpt-image-2.6-sunburst": { quality: PLATFORM_QUALITY_EXTENDED, background: PLATFORM_BACKGROUND_VALUES, outputFormats: PLATFORM_OUTPUT_FORMAT_VALUES },
    "seedream-v5.5": { background: PLATFORM_BACKGROUND_VALUES, outputFormats: ["png", "jpeg"] },
    "gemini-nano-banana-3": { background: PLATFORM_BACKGROUND_VALUES, outputFormats: ["png", "jpeg"] },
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

/**
 * grok-imagine-image-2.0 精确分辨率（2026-12-21 广场文案原文五组，文案口径未核实）：
 * 平台渠道 size 只接受这五组像素串；面板只出这五档，组装发送前再校验一次，
 * 越界抛明确错误列出五组，不静默换尺寸。无 size（auto）不拦截、由平台默认。
 */
export const GROK_IMAGINE_IMAGE_MODEL_ID = "grok-imagine-image-2.0";
export const GROK_IMAGINE_EXACT_SIZES = ["1024x1024", "1536x1024", "1024x1536", "1280x720", "720x1280"] as const;

/**
 * seedream-v5-flash 分辨率档位声明（2026-12-21 广场文案口径未核实：1K/1.5K/2K）：
 * 画布尺寸仍以像素框下发（保比例信息，不编造档位字段拼法）；面板隐藏 4K 档、
 * 1.5K 无像素预设入口未接并明示，组装对 4K 预设框发送前拦截。
 * seedream-v5-pro 不在此列：平台登记 seedreamProPixelRange 长边 ≤4096、总像素 ≤4096²
 * （后端实测 4096x4096 可用），画布 4K 预设框（长边 ≤3840）全在范围内、放行；
 * 手动 4096x4096 受画布通用尺寸闸门（长边 ≤3840）限制、入口未接，面板明示。
 */
export const SEEDREAM_V5_SIZE_TIER_MODEL_IDS = ["seedream-v5-flash"] as const;
export const SEEDREAM_V5_PRO_MODEL_ID = "seedream-v5-pro";
export const SEEDREAM_V5_PRO_MAX_LONG_SIDE = 4096;
export const SEEDREAM_V5_PRO_MAX_PIXELS = 4096 * 4096;
export const SEEDREAM_V5_SIZE_TIERS = ["1K", "1.5K", "2K"] as const;

export function isSeedreamV5SizeTierModel(model: string | undefined | null): boolean {
    return Boolean(model) && (SEEDREAM_V5_SIZE_TIER_MODEL_IDS as readonly string[]).includes(model!.trim());
}

/**
 * seedream 像素框门禁（平台 relay/billing/ratio/image.go 代码登记，2026-12-24 核对）：
 * - seedream-v5.5：像素框总像素 921,600–8,294,400。画布 1K 档 3:4（768x1024）与
 *   4:3（1024x768）只有 786,432 像素，低于下限必被平台 400 size_not_supported；
 * - seedream-v5-flash：长边 ≤2048 且总像素 ≤4,194,304（2048x2048）。画布 2K 档
 *   21:9 / 9:21 预设框长边 2688，越界必被拒绝（此前只拦 4K 预设、漏了这两格）。
 * 手动 W/H 与预设框同口径拦截，报错点名模型、当前框与改选建议，不静默换尺寸。
 */
export const SEEDREAM_V55_MODEL_ID = "seedream-v5.5";
export const SEEDREAM_V55_MIN_PIXELS = 921_600;
export const SEEDREAM_V55_MAX_PIXELS = 8_294_400;
export const SEEDREAM_V5_FLASH_MODEL_ID = "seedream-v5-flash";
export const SEEDREAM_V5_FLASH_MAX_LONG_SIDE = 2048;
export const SEEDREAM_V5_FLASH_MAX_PIXELS = 4_194_304;

/**
 * 固定框四模型（平台登记 ImageSizeRatios 固定枚举 + SizesKnown，2026-12-24 核对）：
 * 画布 33 个预设框仅 1–2 个命中，其余必吃 size_not_supported。面板改尺寸直选
 * （只出合法框 + auto，auto 由平台填 1024x1024、恰在四表内），发送前预检兜底
 * 旧存档/手动 W/H。提示词上限同批登记 ImagePromptLengthLimitations 四模型均为
 * 4000，且平台按 Go len(prompt) 即 UTF-8 字节数计（中文一字 3 字节），预检同口径。
 */
export const PLATFORM_FIXED_SIZE_MODELS: Record<string, readonly string[]> = {
    "ali-stable-diffusion-xl": ["512x1024", "1024x768", "1024x1024", "576x1024", "1024x576"],
    "ali-stable-diffusion-v1.5": ["512x1024", "1024x768", "1024x1024", "576x1024", "1024x576"],
    "wanx-v1": ["1024x1024", "720x1280", "1280x720"],
    "step-1x-medium": ["256x256", "512x512", "768x768", "1024x1024", "1280x800", "800x1280"],
};
export const PLATFORM_FIXED_PROMPT_BYTE_LIMIT = 4000;

export function platformFixedImageSizes(model: string | undefined | null): readonly string[] | undefined {
    return model ? PLATFORM_FIXED_SIZE_MODELS[model.trim()] : undefined;
}

export function platformImagePromptByteLimit(model: string | undefined | null): number | undefined {
    return platformFixedImageSizes(model) ? PLATFORM_FIXED_PROMPT_BYTE_LIMIT : undefined;
}

/** 提示词字节预检：超限抛中文原因（当前字节数/上限/中文计法），不静默截断。 */
export function assertPlatformImagePrompt(model: string, prompt: string): void {
    const limit = platformImagePromptByteLimit(model);
    if (!limit) return;
    const bytes = new TextEncoder().encode(prompt).length;
    if (bytes > limit) {
        throw new Error(`平台 ${model} 模型提示词过长：当前 ${formatPixels(bytes)} 字节，超过上限 ${formatPixels(limit)} 字节（平台按 UTF-8 字节计，中文一字 3 字节），请缩短提示词后再生成`);
    }
}

function formatPixels(value: number): string {
    return value.toLocaleString("en-US");
}

/**
 * 平台渠道尺寸约束检查：返回中文问题说明（面板禁用/提示与发送前预检共用同一口径），
 * 无约束或无 size 时返回 undefined。比例串 / 档位 token 不是像素框，不在此拦截。
 */
export function platformImageSizeIssue(model: string, size?: string): string | undefined {
    const value = (size || "").trim();
    if (!value || value.toLowerCase() === "auto") return undefined;
    if (model === GROK_IMAGINE_IMAGE_MODEL_ID && !(GROK_IMAGINE_EXACT_SIZES as readonly string[]).includes(value)) {
        return `平台 ${model} 模型只支持精确分辨率 ${GROK_IMAGINE_EXACT_SIZES.join(" / ")}（广场文案口径，未核实），当前 size=${value}，请改选其中一组`;
    }
    const fixedSizes = platformFixedImageSizes(model);
    if (fixedSizes && !fixedSizes.includes(value)) {
        return `平台 ${model} 模型只支持固定尺寸 ${fixedSizes.join(" / ")}，当前 size=${value} 不在合法框内，请在尺寸里改选其中一组（或自动）`;
    }
    if (isSeedreamV5SizeTierModel(model)) {
        const preset = presetForPixelBox(value);
        if (preset?.scale === "4k") {
            return `平台 ${model} 模型分辨率档位为 ${SEEDREAM_V5_SIZE_TIERS.join(" / ")}（广场文案口径，未核实），当前选了 4K 档（${value}），请改选 2K 或以下`;
        }
    }
    const pixels = parsePixelSize(value);
    if (!pixels) return undefined;
    const total = pixels.width * pixels.height;
    if (model === SEEDREAM_V55_MODEL_ID) {
        if (total < SEEDREAM_V55_MIN_PIXELS) {
            return `平台 ${model} 模型当前尺寸 ${value}（${formatPixels(total)} 像素）低于总像素下限 ${formatPixels(SEEDREAM_V55_MIN_PIXELS)}，请改选 2K 档或换比例（1K 的 3:4 / 4:3 不可用）`;
        }
        if (total > SEEDREAM_V55_MAX_PIXELS) {
            return `平台 ${model} 模型当前尺寸 ${value}（${formatPixels(total)} 像素）超过总像素上限 ${formatPixels(SEEDREAM_V55_MAX_PIXELS)}，请改选更低档位或缩小尺寸`;
        }
    }
    if (model === SEEDREAM_V5_FLASH_MODEL_ID) {
        const longSide = Math.max(pixels.width, pixels.height);
        if (longSide > SEEDREAM_V5_FLASH_MAX_LONG_SIDE || total > SEEDREAM_V5_FLASH_MAX_PIXELS) {
            return `平台 ${model} 模型当前尺寸 ${value} 超出上限（长边 ≤${SEEDREAM_V5_FLASH_MAX_LONG_SIDE}、总像素 ≤${formatPixels(SEEDREAM_V5_FLASH_MAX_PIXELS)}），请改选 1K 档或换比例（2K 的 21:9 / 9:21 不可用）`;
        }
    }
    if (model === SEEDREAM_V5_PRO_MODEL_ID) {
        const longSide = Math.max(pixels.width, pixels.height);
        if (longSide > SEEDREAM_V5_PRO_MAX_LONG_SIDE || total > SEEDREAM_V5_PRO_MAX_PIXELS) {
            return `平台 ${model} 模型当前尺寸 ${value} 超出上限（长边 ≤${SEEDREAM_V5_PRO_MAX_LONG_SIDE}、总像素 ≤${formatPixels(SEEDREAM_V5_PRO_MAX_PIXELS)}），请改选 4K 档或以下`;
        }
    }
    return undefined;
}

/** 平台渠道尺寸约束预检（grok 精确分辨率 / seedream 像素门禁）；无约束或无 size 时放行。 */
export function assertPlatformImageSize(model: string, size?: string): void {
    const issue = platformImageSizeIssue(model, size);
    if (issue) throw new Error(issue);
}

/**
 * 面板模型明示（文案口径、入口未接/付费未验，不做假控件）：key 为待补 i18n key，
 * defaultText 为中文兜底（locales 由集成统一补齐前先显示中文）。
 */
export type PlatformImageModelNote = { key: string; defaultText: string };

const PLATFORM_IMAGE_MODEL_NOTES: Record<string, PlatformImageModelNote> = {
    "gemini-nano-banana-3": {
        key: "settingsPanels.image.modelNotes.geminiNanoBanana3",
        defaultText: "平台后端已声明（2026-12-24 登记核对）：透明底（background）与输出格式（png/jpeg）画布已接，透明开关开启会真下发 background=transparent；自定义比例已放行。后端另声明 8K 档、二进制遮罩、思考等级（minimal/medium/high）与分层任务，画布入口未接，不会下发对应参数。透明/分层真调用未验（付费挂账），真透明以结果 alpha 检查为准。参考图上限登记未给，不拦截。",
    },
    "grok-imagine-image-2.0": {
        key: "settingsPanels.image.modelNotes.grokImagineImage20",
        defaultText: "文案口径（未核实、付费未验）：只支持五组精确分辨率与画质档位 auto/low/medium/high，单次批量 1–10 张（画布按 n=1 拆分顺序请求）。参考图上限文案未给，不拦截；background / output_format 未声明，不下发。",
    },
    "seedream-v5-flash": {
        key: "settingsPanels.image.modelNotes.seedreamV5Flash",
        defaultText: "文案口径（未核实、付费未验）：参考图最多 10 张，分辨率档位 1K/1.5K/2K。画布按像素框下发，1.5K 档位入口未接，4K 已隐藏；长边超过 2048 的尺寸（如 2K 的 21:9 / 9:21）面板禁用且发送前拦截；quality 文案未提，未声明不下发。",
    },
    "seedream-v5-pro": {
        key: "settingsPanels.image.modelNotes.seedreamV5Pro",
        defaultText: "参考图最多 10 张（文案口径，未核实、付费未验）。平台登记长边 ≤4096、总像素 ≤4096²（后端实测 4096x4096 可用），画布 4K 档已放行；手动 4096x4096 受画布通用尺寸闸门（长边 ≤3840）限制、入口未接。文案另称分层透明素材导出、入口未接；quality 未声明不下发。",
    },
    "gpt-image-2-vip": {
        key: "settingsPanels.image.modelNotes.gptImage2Vip",
        defaultText: "文案口径（未核实、付费未验）：支持 1K/2K/4K 与任意 size 比例。平台登记表未声明 quality/background/output_format，画布三项全不下发（透明开关开启也不会生效，请换已声明模型）；参考图上限按家族 16 张拦截。",
    },
    "seedream-v5-flash/layer-decomposition": {
        key: "settingsPanels.image.modelNotes.layerDecomposition",
        defaultText: "图层分离走图片工具「拆图层」入口；size 档位（auto/1K/1.5K/2K）在下方选择，默认 auto，生成时按所选档位下发。文案口径，付费未验。",
    },
    "seedream-v5-pro/layer-decomposition": {
        key: "settingsPanels.image.modelNotes.layerDecomposition",
        defaultText: "图层分离走图片工具「拆图层」入口；size 档位（auto/1K/1.5K/2K）在下方选择，默认 auto，生成时按所选档位下发。文案口径，付费未验。",
    },
};

export function platformImageModelNote(model: string | undefined | null): PlatformImageModelNote | undefined {
    if (!model) return undefined;
    const note = PLATFORM_IMAGE_MODEL_NOTES[model.trim()];
    if (note) return note;
    const fixedSizes = platformFixedImageSizes(model);
    if (fixedSizes) {
        return {
            key: "settingsPanels.image.modelNotes.fixedFrame",
            defaultText: `平台登记固定尺寸模型：只支持 ${fixedSizes.join(" / ")}（或自动），尺寸区已改直选、只出合法框；提示词上限 ${PLATFORM_FIXED_PROMPT_BYTE_LIMIT} 字节（平台按 UTF-8 字节计，中文一字 3 字节），超限发送前拦截。`,
        };
    }
    return undefined;
}

export type PlatformGenerationBodyInput = { model: string; prompt: string; size?: string; configSize?: string; images?: string[]; n?: number } & PlatformExtraParamInput;

/**
 * 平台渠道的生图请求体：只发已登记参数，n 为调用方拆分后的单次张数（默认 1、不得超过
 * 该模型 n 上限，超限抛错），response_format 只要 url；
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
    // grok 精确分辨率 / seedream 档位上限 / 固定框发送前预检：直连整形抛错即显形，
    // 不走代理回退；代理侧只透传已校验的 size（双份表只同步 extra 声明，见 image-proxy）。
    assertPlatformImageSize(input.model, input.size ?? (parsePixelSize((input.configSize || "").trim()) ? input.configSize : undefined));
    assertPlatformImagePrompt(input.model, input.prompt);
    const n = Math.max(1, Math.floor(input.n ?? 1) || 1);
    if (n > platformImageNMax(input.model)) {
        throw new Error(`平台 ${input.model} 模型单次 n 上限为 ${platformImageNMax(input.model)}，收到 n=${n}；多张须按上限拆分多次请求（platformImageNChunks），不整单硬发`);
    }
    const aspect = platformAspectParams(input.model, input.configSize ?? input.size);
    return {
        model: input.model,
        prompt: input.prompt,
        n,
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

/**
 * 平台各模型单次 n 上限（登记 ImageGenerationAmounts，2026-12-24 核对）：只登记 >1 的，
 * 其余（含未登记 id，平台对未登记 id 不做 n 范围校验、overlay 可补）一律按 1 拆——
 * n=1 在任何登记范围内都合法，拆分不改变总张数与总价（平台按张/按次计费口径不变）。
 * 真实流量走 Agent 代理，代理原样转发 n 时 count 2–15 对 n 上限 1 的主力模型
 * （gpt 全系、banana 全系、NB3、seedream-v5.5 等）必吃 400 n_not_within_range，
 * 上限 4/10 的超段同理；直连、web 代理回退、Agent 代理三处同口径按此表拆分。
 */
const PLATFORM_IMAGE_N_MAX: Record<string, number> = {
    "grok-imagine-image-2.0": 10,
    "seedream-v5-pro": 10,
    "seedream-v5-flash": 10,
    "ali-stable-diffusion-xl": 4,
    "ali-stable-diffusion-v1.5": 4,
    "wanx-v1": 4,
};

export function platformImageNMax(model: string | undefined | null): number {
    return (model && PLATFORM_IMAGE_N_MAX[model.trim()]) || 1;
}

/** 把总张数拆成单次请求序列：如上限 10、共 15 张 → [10, 5]；上限 1 → n 个 1。 */
export function platformImageNChunks(model: string, n: number): number[] {
    const total = Math.max(1, Math.floor(n) || 1);
    const max = platformImageNMax(model);
    const chunks: number[] = [];
    for (let remaining = total; remaining > 0; remaining -= max) chunks.push(Math.min(max, remaining));
    return chunks;
}

/** 平台渠道要把一次 n 张的请求拆成几次 n=1 的顺序请求（旧口径，保留兼容）。 */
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

/**
 * 极端比例逐模型放行矩阵（泳道 E）：1:4 / 4:1 / 1:8 / 8:1 只对有契约证据的模型放行，
 * 其余在选择前拦截并说明，不再全渠道一刀切、也不选了必报错：
 * - 平台渠道：只有 nano-banana-2 / gemini-nano-banana-2.1 在平台 aspect 枚举里另多这四档
 *   （PLATFORM_ASPECT_EXTRA_RATIOS）；平台其余模型（aspect 家族其余两档、像素框家族）枚举/
 *   闸门都不收极端比例，拦截；
 * - Gemini 直连渠道（apiFormat=gemini）：Gemini imageConfig aspectRatio 枚举含这四档，放行；
 * - 其余 OpenAI 兼容渠道：无契约证据（gpt-image 家族公开上限长宽比 3:1），拦截并建议换模型。
 * 非极端比例一律 supported（既有口径不变，9:21 等仍由 platformAspectParams 显形报错）。
 */
export const EXTREME_IMAGE_RATIOS = ["1:4", "4:1", "1:8", "8:1"] as const;

export function isExtremeImageRatio(ratio: string | undefined | null): boolean {
    if (!ratio) return false;
    const parsed = parseAspectRatio(ratio.trim());
    if (!parsed) return false;
    const longShort = Math.max(parsed.width, parsed.height) / Math.min(parsed.width, parsed.height);
    return longShort >= 4;
}

export type ImageRatioSupport = { supported: true } | { supported: false; reason: "platform-model" | "channel-unverified"; message: string };

export function imageRatioSupport(input: { model: string; baseUrl: string; apiFormat?: string; ratio: string }): ImageRatioSupport {
    if (!isExtremeImageRatio(input.ratio)) return { supported: true };
    if (isPlatformImageChannel(input.baseUrl)) {
        // NB3 后端声明自定义比例，极端四档同属正整数 W:H、放行。
        if (PLATFORM_ASPECT_EXTRA_MODEL_IDS.has(input.model) || input.model === "gemini-nano-banana-3") return { supported: true };
        return {
            supported: false,
            reason: "platform-model",
            message: `平台 ${input.model} 模型不支持 ${input.ratio} 极端比例（平台仅 nano-banana-2 / gemini-nano-banana-2.1 / gemini-nano-banana-3（自定义比例）放行 1:4、4:1、1:8、8:1），请换模型或改用其他比例`,
        };
    }
    if (input.apiFormat === "gemini") return { supported: true };
    return {
        supported: false,
        reason: "channel-unverified",
        message: `当前渠道的 ${input.model} 模型没有 ${input.ratio} 极端比例的契约证据（公开上限多为长宽比 3:1），已在发送前拦截；请换 nano-banana-2 / gemini-nano-banana-2.1（平台）或 Gemini 直连渠道，或改用其他比例`,
    };
}

/** 面板门控用：当前模型/渠道是否放行极端比例（与 imageRatioSupport 同一矩阵）。 */
export function supportsExtremeImageRatio(input: { model: string; baseUrl: string; apiFormat?: string }): boolean {
    return imageRatioSupport({ ...input, ratio: "1:4" }).supported;
}

/**
 * 图层分离契约（泳道 E 核查，2026-12-18）：
 * - 平台目录只读查询确认 seedream-v5-flash/layer-decomposition、
 *   seedream-v5-pro/layer-decomposition 两 ID 可发现（模型 ID 后缀即平台侧模式编码，
 *   画布不另发 layer_decomposition 字段——平台未声明参数发送即 400，见文件头纪律）；
 * - 上游公开规格（Seedream 5.0 Flash/Pro 图层拆分，多源一致）：恰 1 张输入图
 *   （png/jpeg、总像素 512x512–6000x6000、宽高比 1/16–16、≤30MB），prompt 可选，
 *   size 仅 1K/1.5K/2K/auto（默认 auto，不收像素框），不收 background（传了报错），
 *   output_format 只控制底图、各图层恒为透明 PNG；输出 1 张底图（z_index=0）+
 *   最多 16 张透明图层（z_index≥1，带 name/description/bounding_box）。
 *   5.5 的 layer_decomposition_options.max_images/text_recognition 在 5.0 两档不支持，不发。
 * - 平台侧参数登记无公开图像规格接口（/api/image/models 实查 404）：size 档位
 *   auto/1K/1.5K/2K 与最多 16 层出处为广场文案登记（2026-12-21 复核，与上游公开规格一致），
 *   平台是否照收无机器可读契约、真调用未做：请求体只发
 *   model/prompt/image/response_format/n=1 与用户显式选的 size 档位，失败原文显形。
 */
export const LAYER_DECOMPOSITION_MODEL_IDS = ["seedream-v5-flash/layer-decomposition", "seedream-v5-pro/layer-decomposition"] as const;
export const LAYER_DECOMPOSITION_MAX_LAYERS = 16;
export const LAYER_DECOMPOSITION_SIZE_TIERS = ["auto", "1K", "1.5K", "2K"] as const;
export type LayerDecompositionSizeTier = (typeof LAYER_DECOMPOSITION_SIZE_TIERS)[number];

/** 存档/配置里的档位值归一：合法档原样，空/非法回 auto（不把脏值发上游）。 */
export function normalizeLayerSizeTier(value: string | undefined | null): LayerDecompositionSizeTier {
    const tier = (value || "").trim();
    return (LAYER_DECOMPOSITION_SIZE_TIERS as readonly string[]).includes(tier) ? (tier as LayerDecompositionSizeTier) : "auto";
}

export function isLayerDecompositionModel(model: string | undefined | null): boolean {
    return Boolean(model) && (LAYER_DECOMPOSITION_MODEL_IDS as readonly string[]).includes(model!.trim());
}

export function buildLayerDecompositionBody(input: { model: string; image: string; prompt?: string; sizeTier?: LayerDecompositionSizeTier }) {
    if (!isLayerDecompositionModel(input.model)) throw new Error(`图层分离只支持 ${LAYER_DECOMPOSITION_MODEL_IDS.join(" / ")}，当前模型 ${input.model} 不在契约内`);
    if (!input.image?.trim()) throw new Error("图层分离需要恰好 1 张输入图，当前没有可用源图");
    const sizeTier = input.sizeTier ?? "auto";
    if (!(LAYER_DECOMPOSITION_SIZE_TIERS as readonly string[]).includes(sizeTier)) throw new Error(`图层分离 size 只支持 ${LAYER_DECOMPOSITION_SIZE_TIERS.join(" / ")}，收到 ${sizeTier}`);
    return {
        model: input.model,
        // prompt 上游可选，但本地 Agent 代理要求非空提示词；缺省给自动拆分指令，两条路径同形。
        prompt: input.prompt?.trim() || "把这张图片拆分为底图与各自独立的透明图层：主体、文字与主要元素各成一层，其余内容保留在底图。",
        n: 1,
        ...(sizeTier !== "auto" ? { size: sizeTier } : {}),
        response_format: "url",
        image: [input.image],
    };
}

export type LayerDecompositionLayer = {
    /** data URL 或远程 URL（直连保留 url，代理路径已转 dataUrl）。 */
    source: string;
    zIndex: number;
    isBase: boolean;
    name?: string;
    description?: string;
    boundingBox?: { absolute?: number[]; normalized?: number[] };
    background?: string;
};

/**
 * 解析图层分离响应 data[]：按 z_index 升序（缺失时按返回顺序，首项为底图）。
 * 少于 2 项（只有底图/无图层）或字段全空时抛明确错误，不把单图冒充分离成功。
 */
export function parseLayerDecompositionPayload(payload: unknown): LayerDecompositionLayer[] {
    const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    if (typeof record.code === "number" && record.code !== 0) throw new Error(typeof record.msg === "string" && record.msg ? record.msg : "图层分离请求失败");
    const data = Array.isArray(record.data) ? record.data : [];
    const layers: LayerDecompositionLayer[] = [];
    data.forEach((item, index) => {
        if (!item || typeof item !== "object") return;
        const entry = item as Record<string, unknown>;
        const source =
            typeof entry.b64_json === "string" && entry.b64_json
                ? `data:image/png;base64,${entry.b64_json}`
                : typeof entry.url === "string" && entry.url
                  ? entry.url
                  : "";
        if (!source) return;
        const zIndex = typeof entry.z_index === "number" && Number.isFinite(entry.z_index) ? entry.z_index : index;
        const box = entry.bounding_box && typeof entry.bounding_box === "object" ? (entry.bounding_box as Record<string, unknown>) : undefined;
        layers.push({
            source,
            zIndex,
            isBase: zIndex === 0,
            ...(typeof entry.name === "string" && entry.name ? { name: entry.name } : {}),
            ...(typeof entry.description === "string" && entry.description ? { description: entry.description } : {}),
            ...(box
                ? {
                      boundingBox: {
                          ...(Array.isArray(box.absolute) ? { absolute: box.absolute.filter((value): value is number => typeof value === "number") } : {}),
                          ...(Array.isArray(box.normalized) ? { normalized: box.normalized.filter((value): value is number => typeof value === "number") } : {}),
                      },
                  }
                : {}),
            ...(typeof entry.background === "string" && entry.background ? { background: entry.background } : {}),
        });
    });
    layers.sort((a, b) => a.zIndex - b.zIndex);
    if (layers.length < 2) throw new Error(`图层分离只返回了 ${layers.length} 张图（契约应为底图 + 透明图层），未做分离落点；请换图重试或检查平台该模型登记`);
    if (!layers.some((layer) => layer.isBase)) layers[0] = { ...layers[0], isBase: true };
    return layers;
}
