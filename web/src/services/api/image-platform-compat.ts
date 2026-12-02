import axios from "axios";

/**
 * 平台自有渠道（ai.xhcyai.org）的生图兼容规则，与通用 OpenAI 渠道分开维护：
 * - 该平台拒绝一切跨域预检，浏览器直连必然网络层失败，只能回退本地 Agent 代理；
 * - 该平台对在售生图模型收紧参数登记：只接受 response_format="url"，未登记的
 *   参数（output_format / quality / background）会在计费前被 400 拒绝，n 只登记了 1；
 * - 该平台的 /images/edits 有硬闸门：除 gpt-image-2.6-flare / gpt-image-2.6-sunburst 外，
 *   一切模型调用 edits 无条件 501，所以带参考图也统一走 /images/generations + image 字段，
 *   由平台服务端翻译成上游协议（2.6 两模型在 generations 带参考图时平台会内部改道 edits）。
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

export type PlatformGenerationBodyInput = { model: string; prompt: string; size?: string; images?: string[] };

/**
 * 平台渠道的生图请求体：只发已登记参数，n 恒 1（多张由调用方拆成多次顺序请求），response_format 只要 url。
 * 带参考图时加 image 字段：平台 ImageRequest 的 image 收 data URL 字符串或字符串数组，这里统一用数组
 * （单张也用数组，契约两者皆收）；无参考图不带该字段，纯文生图行为不变。参考图照调用方给的原样放入——
 * 正常经 imageToDataUrl 已是 data URL；个别非 data URL 不在画布侧丢弃或伪造转换，平台按模型策略决定收不收，
 * 不收时错误原文会回到节点上。
 */
export function buildPlatformGenerationBody(input: PlatformGenerationBodyInput) {
    return {
        model: input.model,
        prompt: input.prompt,
        n: 1,
        ...(input.size ? { size: input.size } : {}),
        response_format: "url",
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
