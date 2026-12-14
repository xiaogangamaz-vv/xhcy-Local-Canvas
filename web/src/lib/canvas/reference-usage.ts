/**
 * 参考条目「本次生成是否真被消费」的纯判定（ComfyReel 小项 #1：未用置灰）。
 * 口径与生成侧一致（canvas-node-generation.ts + use-generation-dispatch.ts）：
 * - 模式×类型矩阵：image/text 只消费图片+文本（文本内联进提示词、图片内联进消息），
 *   audio 只消费文本（媒体全丢），video 全消费。
 * - 空内容节点在生成输入解析时就被过滤（resourceKind 要求媒体有 content、文本有正文）。
 * - 重复连入同一节点时生成侧去重保首现，后出现的条目不消费。
 * - @ 提及只在配置节点 composer 路径生效：文本非空且至少一个 token 能解析到已连接资源时，
 *   未被提及的整批排除；无 token / token 全不可解析时回退「全部已连接资源」，不排除任何条目。
 * - previous 条目是结果节点面板展开的上游配置输入，本次从结果节点生成不消费
 *   （改顺序/标注写回归属配置，下次从配置生成才生效）。
 * 角色标注不排除任何条目；客户端无数量上限，这里也不自创上限。
 */
import type { CanvasGenerationMode } from "@/types/canvas";

/**
 * composer 里 @ 引用的唯一正则（原在 canvas-config-composer.tsx，下沉到 lib 避免循环依赖：
 * reference-usage、composer、生成侧共用同一份，不留副本）。
 */
export const CONFIG_REFERENCE_PATTERN = /@\[node:([^\]]+)\]/g;

export type ReferenceUsageKind = "image" | "video" | "audio" | "text";

export type ReferenceUnusedReason = "mode" | "mention" | "empty" | "duplicate" | "previous" | "videoWriting";

export type ReferenceUsageEntry = {
    id: string;
    kind: ReferenceUsageKind;
    /** 是否有可消费内容（媒体有 content/url，文本有正文）；空内容生成侧直接过滤。 */
    hasContent: boolean;
    /** 展开自上游配置节点的输入、本次生成不消费（结果节点面板）。 */
    previous?: boolean;
    /**
     * 能通过 @ 提及选中本条目的 token id：直连条目是自身 id；组展开条目只有组 id
     * （生成侧 inputByNodeId 只认顶层输入，子节点 id 的 token 解析不了）。缺省为 [id]。
     */
    mentionIds?: readonly string[];
};

export type ReferenceUsage = { used: true } | { used: false; reason: ReferenceUnusedReason };

/** 各生成模式实际消费的参考类型（见文件头口径）。 */
const MODE_KINDS: Record<CanvasGenerationMode, readonly ReferenceUsageKind[]> = {
    text: ["image", "text"],
    image: ["image", "text"],
    video: ["image", "video", "audio", "text"],
    audio: ["text"],
};

/** 解析 composer 文本里的 @ token id（出现顺序，含重复），与生成侧同一正则。 */
export function parseMentionedNodeIds(text: string): string[] {
    return [...text.matchAll(CONFIG_REFERENCE_PATTERN)].map((match) => match[1]);
}

/**
 * 逐条判定 used/unused+原因，返回与 entries 等长同序。
 * mode 缺省时不做模式排除（调用方不知道模式就不置灰）；mentionText 缺省/空白时不做 @ 排除。
 * 原因优先级：previous > empty > duplicate > mention > mode。
 */
export function evaluateReferenceUsage(entries: readonly ReferenceUsageEntry[], options: { mode?: CanvasGenerationMode; mentionText?: string } = {}): ReferenceUsage[] {
    const mentionText = options.mentionText?.trim() ? options.mentionText : undefined;
    const mentionedIds = mentionText ? parseMentionedNodeIds(mentionText) : [];
    // token 能否解析按生成侧口径：只认本次生成的真实输入——非 previous 且有内容的条目的 mentionIds。
    // 至少一个 token 解析成功才启用 @ 排除；全不可解析时回退全部资源（与 buildComposerGenerationContext 一致）。
    const resolvableIds = new Set(entries.filter((entry) => !entry.previous && entry.hasContent).flatMap((entry) => entry.mentionIds ?? [entry.id]));
    const mentionActive = mentionedIds.some((id) => resolvableIds.has(id));
    const mentioned = new Set(mentionedIds);
    const modeKinds = options.mode ? MODE_KINDS[options.mode] : undefined;
    const seenIds = new Set<string>();

    return entries.map((entry) => {
        // 去重只在本次生成的输入集合内：previous 条目不占首现名额，同 id 的直连条目仍算首现。
        const duplicate = !entry.previous && seenIds.has(entry.id);
        if (!entry.previous) seenIds.add(entry.id);
        if (entry.previous) return { used: false, reason: "previous" };
        if (!entry.hasContent) return { used: false, reason: "empty" };
        if (duplicate) return { used: false, reason: "duplicate" };
        if (mentionActive && !(entry.mentionIds ?? [entry.id]).some((id) => mentioned.has(id))) return { used: false, reason: "mention" };
        if (modeKinds && !modeKinds.includes(entry.kind)) {
            // 文本（写作）模式下的视频参考单独标因：写作模型无已声明的视频附件能力，
            // 与一般模式不匹配区分，UI 文案明示替代路径（拉片/截帧），不冒充已支持。
            if (options.mode === "text" && entry.kind === "video") return { used: false, reason: "videoWriting" };
            return { used: false, reason: "mode" };
        }
        return { used: true };
    });
}
