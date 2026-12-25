/**
 * 多结果堆叠纯逻辑（收尾批泳道 A 第 1/2 项）：视频/音频槽位与图片 images、文本 texts 同口径。
 * 节点 metadata.content 等字段始终镜像主槽位，既有消费方不感知堆叠；本模块只做
 * 槽位创建/回填/设主/删除/只留主结果/汇总与评分消毒，不建节点、不发请求。
 */

import { CanvasNodeType, type CanvasNodeAudio, type CanvasNodeData, type CanvasNodeMetadata, type CanvasNodeVideo } from "@/types/canvas";

export type ResultSlot = CanvasNodeVideo | CanvasNodeAudio;
export type StackKind = "video" | "audio";

export function stackKindOf(node: CanvasNodeData): StackKind | null {
    return node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : null;
}

export function stackSlots(node: CanvasNodeData): ResultSlot[] {
    if (node.type === CanvasNodeType.Video) return node.metadata?.videos || [];
    if (node.type === CanvasNodeType.Audio) return node.metadata?.audios || [];
    return [];
}

export function primarySlotId(node: CanvasNodeData): string | undefined {
    const slots = stackSlots(node);
    const declared = node.type === CanvasNodeType.Video ? node.metadata?.primaryVideoId : node.metadata?.primaryAudioId;
    return slots.some((slot) => slot.id === declared) ? declared : slots[0]?.id;
}

export function primarySlot(node: CanvasNodeData): ResultSlot | undefined {
    const id = primarySlotId(node);
    return stackSlots(node).find((slot) => slot.id === id);
}

/** 堆叠计数：视频/音频槽位数；图片/文本沿用既有 images/texts 口径，供节点骨架统一判定。 */
export function nodeStackCount(node: CanvasNodeData): number {
    if (node.type === CanvasNodeType.Image) return node.metadata?.images?.length || 0;
    if (node.type === CanvasNodeType.Text) return node.metadata?.texts?.length || 0;
    return stackSlots(node).length;
}

/** 生成中槽位骨架：count 个 loading 空槽，主槽位为首个。 */
export function createStackSlots(ids: readonly string[]): ResultSlot[] {
    return ids.map((id) => ({ id, status: "loading" as const, content: "" }));
}

function mirrorPatch(kind: StackKind, slot: ResultSlot | undefined): Partial<CanvasNodeMetadata> {
    const base: Partial<CanvasNodeMetadata> = {
        content: slot?.content || "",
        storageKey: slot?.storageKey,
        mimeType: slot?.mimeType,
        bytes: slot?.bytes,
        durationMs: slot?.durationMs,
    };
    if (kind === "video") {
        const video = slot as CanvasNodeVideo | undefined;
        return { ...base, naturalWidth: video?.naturalWidth, naturalHeight: video?.naturalHeight, videoTaskId: video?.videoTaskId, primaryVideoId: slot?.id };
    }
    return { ...base, primaryAudioId: slot?.id };
}

function slotsPatch(kind: StackKind, slots: ResultSlot[]): Partial<CanvasNodeMetadata> {
    return kind === "video" ? { videos: slots as CanvasNodeVideo[] } : { audios: slots as CanvasNodeAudio[] };
}

/**
 * 把一个槽位的最新状态写回节点：槽位数组更新；若该槽位是主槽位，同步镜像字段
 * （content/storageKey/...）；节点级 status 由全部槽位汇总（任一成功=success，
 * 全失败=error 并带首个失败原文，仍有生成中且无成功=loading）。
 * 槽位不存在（已被删）时原样返回节点，不复活。
 */
export function applyStackSlot(node: CanvasNodeData, slotId: string, patch: Partial<ResultSlot>): CanvasNodeData {
    const kind = stackKindOf(node);
    if (!kind) return node;
    const slots = stackSlots(node);
    if (!slots.some((slot) => slot.id === slotId)) return node;
    const nextSlots = slots.map((slot) => (slot.id === slotId ? { ...slot, ...patch } : slot));
    // 主槽位尚无内容（生成中/失败）而已有槽位成功时，首个成功槽位自动升主，节点面不空转。
    const declaredPrimary = nextSlots.find((slot) => slot.id === primarySlotId(node));
    const primary = declaredPrimary?.content ? declaredPrimary : nextSlots.find((slot) => slot.content) || declaredPrimary;
    const primaryId = primary?.id;
    const summary = summarizeStack(nextSlots);
    const status = summary.succeeded > 0 ? "success" : summary.generating > 0 ? "loading" : summary.failed > 0 ? "error" : node.metadata?.status;
    return {
        ...node,
        metadata: {
            ...node.metadata,
            ...slotsPatch(kind, nextSlots),
            ...mirrorPatch(kind, primary),
            status,
            errorDetails: status === "error" ? nextSlots.find((slot) => slot.status === "error")?.errorDetails : status === "success" ? undefined : node.metadata?.errorDetails,
        },
    };
}

/** 设主槽位：仅当槽位有内容时生效（与图片 setBatchPrimary 同口径），镜像字段随之切换。 */
export function setStackPrimary(node: CanvasNodeData, slotId: string): CanvasNodeData {
    const kind = stackKindOf(node);
    if (!kind) return node;
    const slot = stackSlots(node).find((item) => item.id === slotId);
    if (!slot?.content) return node;
    return { ...node, metadata: { ...node.metadata, ...mirrorPatch(kind, slot) } };
}

/** 删除一个槽位：删主槽位时主位顺延到首个有内容槽位（无则首个），镜像同步；删空后清堆叠字段。 */
export function deleteStackSlot(node: CanvasNodeData, slotId: string): CanvasNodeData {
    const kind = stackKindOf(node);
    if (!kind) return node;
    const slots = stackSlots(node).filter((slot) => slot.id !== slotId);
    if (slots.length === stackSlots(node).length) return node;
    if (!slots.length) {
        return { ...node, metadata: { ...node.metadata, ...slotsPatch(kind, []), ...mirrorPatch(kind, undefined), status: "idle", errorDetails: undefined } };
    }
    const keepPrimary = primarySlotId(node) !== slotId ? primarySlot(node) : slots.find((slot) => slot.content) || slots[0];
    const nextPrimary = slots.find((slot) => slot.id === keepPrimary?.id) || slots[0];
    return { ...node, metadata: { ...node.metadata, ...slotsPatch(kind, slots), ...mirrorPatch(kind, nextPrimary), count: slots.length } };
}

/**
 * 删除其他结果（右键菜单）：只留主结果。图片/文本/视频/音频四类统一口径；
 * 非堆叠（≤1 项）返回原节点。保留项的镜像字段不变，count 同步为 1。
 */
export function keepOnlyPrimaryResult(node: CanvasNodeData): CanvasNodeData {
    if (node.type === CanvasNodeType.Image) {
        const images = node.metadata?.images || [];
        if (images.length <= 1) return node;
        const primary = images.find((image) => image.id === node.metadata?.primaryImageId) || images[0];
        return { ...node, metadata: { ...node.metadata, images: [primary], primaryImageId: primary.id, count: 1 } };
    }
    if (node.type === CanvasNodeType.Text) {
        const texts = node.metadata?.texts || [];
        if (texts.length <= 1) return node;
        const primary = texts.find((text) => text.id === node.metadata?.primaryTextId) || texts[0];
        return { ...node, metadata: { ...node.metadata, texts: [primary], primaryTextId: primary.id, textCount: 1, content: primary.content || node.metadata?.content } };
    }
    const kind = stackKindOf(node);
    if (!kind) return node;
    const slots = stackSlots(node);
    if (slots.length <= 1) return node;
    const primary = primarySlot(node) || slots[0];
    return { ...node, metadata: { ...node.metadata, ...slotsPatch(kind, [primary]), ...mirrorPatch(kind, primary), count: 1 } };
}

export type StackSummary = { total: number; succeeded: number; failed: number; generating: number; settled: number };

export function summarizeStack(slots: readonly { status: string }[]): StackSummary {
    let succeeded = 0;
    let failed = 0;
    let generating = 0;
    for (const slot of slots) {
        if (slot.status === "success") succeeded += 1;
        else if (slot.status === "error") failed += 1;
        else if (slot.status === "loading") generating += 1;
    }
    return { total: slots.length, succeeded, failed, generating, settled: succeeded + failed };
}

/** 评分消毒：1–5 整数有效，其余（含 0/小数/越界/非数）视为未评分返回 undefined。 */
export function sanitizeRating(value: unknown): number | undefined {
    return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5 ? value : undefined;
}

/** 翻页目标槽位 id：按槽位序循环，当前主槽位不在列表时从首个起。 */
export function stackPageTarget(node: CanvasNodeData, direction: -1 | 1): string | undefined {
    const slots = stackSlots(node);
    if (slots.length < 2) return undefined;
    const index = slots.findIndex((slot) => slot.id === primarySlotId(node));
    const next = slots[(index + direction + slots.length) % slots.length];
    return next?.content ? next.id : slots.find((slot) => slot.content && slot.id !== primarySlotId(node))?.id;
}

/**
 * 重开恢复（A2）：把每个槽位按 storageKey 重新解析的结果写回。resolved 里
 * content=null 表示本地文件缺失：该槽置 error 并点名 storageKey，其余槽不受影响。
 * 主槽位 ID 保持不变（不因回读顺序改选）；顶层镜像同步主槽的 content/storageKey/时长/尺寸。
 * 未出现在 resolved 的槽位（外链/生成中无素材）原样保留。
 */
export function applyRehydratedSlots(node: CanvasNodeData, resolved: ReadonlyMap<string, string | null>): CanvasNodeData {
    const kind = stackKindOf(node);
    if (!kind || !resolved.size) return node;
    const slots = stackSlots(node).map((slot) => {
        if (!resolved.has(slot.id)) return slot;
        const url = resolved.get(slot.id);
        if (url) return { ...slot, content: url, status: slot.status === "loading" ? slot.status : ("success" as const), errorDetails: undefined };
        return { ...slot, content: "", status: "error" as const, errorDetails: `本地文件缺失（${slot.storageKey || slot.id}），该候选无法播放或导出，其余候选不受影响` };
    });
    const primary = slots.find((slot) => slot.id === primarySlotId(node)) || slots[0];
    const anyOk = slots.some((slot) => slot.content);
    return {
        ...node,
        metadata: {
            ...node.metadata,
            ...slotsPatch(kind, slots),
            ...mirrorPatch(kind, primary),
            status: anyOk ? "success" : slots.some((slot) => slot.status === "loading") ? "loading" : "error",
            errorDetails: primary && !primary.content && primary.status === "error" ? primary.errorDetails : undefined,
        },
    };
}
