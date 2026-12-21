/**
 * 平台渠道（ai.xhcyai.org）的 MiniMax 视频模型分辨率兼容规则。
 *
 * 合同出处（平台 master，relay/adaptor/minimax/video.go）：
 * - VideoResolutions（L343-361）：MiniMax-H3-Lite / H3 / H3-Manju 与默认分支都只接受
 *   四档大写值 "480P" / "768P" / "1080P" / "2K"；上游是 AutoDL ComfyUI 工作流，
 *   与 MiniMax 官方 Hailuo 接口无关（官方的 512P 在这条链路上不存在）。
 * - ValidateVideoRequest（L520-527）：白名单是大小写敏感的 map 精确匹配，不做任何归一化；
 *   校验在方言选择之前执行，所以小写 "480p" 在入口即被 400 拒绝，请求根本不到上游、不扣费。
 * - 720p 没有独立档位：翻译层虽接受 720P→768p，但校验层先执行且白名单不含它，
 *   所以 720p 只能按最接近的合法档 768P 发送（按 768P 计费，¥0.07/秒）。
 * - 只对平台渠道 + MiniMax 视频模型生效；其他渠道/模型、Gemini 路径、脚本路径一律不动。
 * - MiniMax-H3/H3-Lite/H3-Manju 的完整规格声明（时长/画幅/参考上限/prompt）在
 *   video-model-contract 注册表（无 contract、通用组装）；本文件只保留分辨率四档换算，
 *   参数面与组装共用同一换算（720→768P），不另设第二份档位表。
 */

/** 平台 MiniMax 视频模型唯一合法的 resolution 取值（大写，大小写敏感）。 */
export const MINIMAX_VIDEO_RESOLUTIONS = ["480P", "768P", "1080P", "2K"] as const;

/** 判定是否为 MiniMax 视频模型：按模型 id 前缀匹配（MiniMax-H3-Lite / H3 / Hailuo 等均以 minimax 开头）。 */
export function isMinimaxVideoModel(model: string): boolean {
    return /^minimax/i.test(model.trim());
}

/**
 * 把画布的分辨率配置换算成平台合法档位；无法换算时返回 undefined（调用方报发送前中文错）。
 * 换算口径：480→480P，720→768P（无 720p 档，最接近的合法档），768→768P，
 * 1080→1080P，1440/2K→2K；low→480P，auto/medium/high→768P（与 720p 同口径）。
 */
export function resolveMinimaxVideoResolution(value: string | undefined): string | undefined {
    const raw = String(value || "").trim().toLowerCase();
    if (raw === "low") return "480P";
    if (raw === "auto" || raw === "medium" || raw === "high") return "768P";
    if (raw === "2k") return "2K";
    const digits = raw.replace(/p$/, "");
    switch (digits) {
        case "480":
            return "480P";
        case "720":
            return "768P";
        case "768":
            return "768P";
        case "1080":
            return "1080P";
        case "1440":
            return "2K";
        default:
            return undefined;
    }
}
