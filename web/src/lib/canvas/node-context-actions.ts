/**
 * 节点右键电商高频子集的纯逻辑（ComfyReel 第一批泳道4）。
 * 菜单 UI 在 canvas-context-menu.tsx，实际建节点/下载/复制/提示在 project.tsx 接线；
 * 本模块只给可测的提取、导出形状、展开计划与主体保存（走 subject-library 同一写路径）。
 */

import { CanvasNodeType, type CanvasNodeData, type CanvasNodeImage, type CanvasNodeMetadata } from "@/types/canvas";
import { nodeStackCount, primarySlotId, sanitizeRating, stackSlots } from "./result-stack";
import { createSubject, loadSubjectLibrary, saveSubjectLibrary, type NewSubject, type Subject, type SubjectLibraryLoad } from "./subject-library";

export type NodeContextActionAvailability = {
    createSubject: boolean;
    expandAll: boolean;
    copyText: boolean;
    download: boolean;
    copyJson: boolean;
    copyTaskId: boolean;
    /** 评分星级：有内容的结果类节点（图片/视频/音频/文本）。 */
    rate: boolean;
    rating?: number;
    /** 删除其他结果：堆叠 >1（四类统一）。 */
    deleteOthers: boolean;
    /** 全景查看：有内容的图片节点（建全景节点承接）。 */
    panorama: boolean;
    videoEditChain: boolean;
};

/** 批次主图（primaryImageId 命中优先，否则首张）；非批次返回 undefined。 */
export function primaryBatchImage(node: CanvasNodeData): CanvasNodeImage | undefined {
    const images = node.metadata?.images || [];
    return images.find((image) => image.id === node.metadata?.primaryImageId) || images[0];
}

function nodeImageContent(node: CanvasNodeData): string {
    return primaryBatchImage(node)?.content || node.metadata?.content || "";
}

/**
 * 复制文本提取：文本节点取主文本/正文；其余节点取提示词（prompt 优先，配置节点 composerContent 兜底）。
 * 无可复制文本返回空串，菜单据此隐藏。
 */
export function extractNodeCopyText(node: CanvasNodeData): string {
    if (node.type === CanvasNodeType.Text) {
        const texts = node.metadata?.texts || [];
        const primary = texts.find((text) => text.id === node.metadata?.primaryTextId) || texts[0];
        const content = primary?.content || node.metadata?.content || "";
        if (content.trim()) return content;
    }
    return node.metadata?.prompt || node.metadata?.composerContent || "";
}

/** 任务 ID 提取：上游视频任务 ID 优先（信息弹窗同口径），否则本地生成任务绑定 ID。 */
export function extractNodeTaskId(node: CanvasNodeData): string {
    return node.metadata?.videoTaskId || node.metadata?.taskId || "";
}

/**
 * 复制 JSON 的导出形状：与节点信息弹窗 JSON 页同一口径——完整节点序列化，
 * data:image 内容（含批次图 content）脱敏为 "[base64 image]"，不把图片字节塞进剪贴板。
 */
export function nodeJsonForCopy(node: CanvasNodeData): string {
    return JSON.stringify(
        node,
        (key, value) => {
            if (key === "content" && typeof value === "string" && value.startsWith("data:image/")) return "[base64 image]";
            return value;
        },
        2,
    );
}

/** 可下载媒体：图片/视频/音频节点有内容（批次图任一张有内容即可）；文本走复制文本/工具栏下载文本，不在此列。 */
export function hasDownloadableMedia(node: CanvasNodeData): boolean {
    if (node.type === CanvasNodeType.Image) return Boolean(nodeImageContent(node));
    if (node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) return Boolean(node.metadata?.content);
    return false;
}

export type ExpandedNodeDescriptor = {
    /** 来源批次项 id（images/texts 的条目 id），接线方据此可回查原项。 */
    sourceItemId: string;
    kind: "image" | "text" | "video" | "audio";
    /** 是否原批次主项。 */
    primary: boolean;
    title: string;
    position: { x: number; y: number };
    width: number;
    height: number;
    metadata: Partial<CanvasNodeMetadata>;
};

/**
 * 展开全部计划：多结果/批次节点（images 或 texts >1）拆成独立节点描述数组。
 * 纯计划不建节点、不生成 id：接线方按描述建节点并连线（原节点 -> 每个子节点）。
 * 布局：原节点右侧起 4 列网格（间距 18，与展开卡片同口径）；失败/生成中条目也拆，
 * 状态与 errorDetails 原样带过去，不静默丢结果。非批次节点返回空数组。
 */
export function expandBatchPlan(node: CanvasNodeData): ExpandedNodeDescriptor[] {
    const images = node.type === CanvasNodeType.Image ? node.metadata?.images || [] : [];
    const texts = node.type === CanvasNodeType.Text ? node.metadata?.texts || [] : [];
    const slots = stackSlots(node);
    const items = images.length > 1 ? images : texts.length > 1 ? texts : slots.length > 1 ? slots : [];
    if (!items.length) return [];
    const columns = Math.min(items.length, 4);
    const gap = 18;
    const startX = node.position.x + node.width + 96;
    const kind = images.length > 1 ? "image" : texts.length > 1 ? "text" : node.type === CanvasNodeType.Video ? "video" : "audio";
    const baseTitle = node.title?.trim() || kind;
    return items.map((item, index) => {
        const position = {
            x: startX + (index % columns) * (node.width + gap),
            y: node.position.y + Math.floor(index / columns) * (node.height + gap),
        };
        if (kind === "image") {
            const image = item as CanvasNodeImage;
            return {
                sourceItemId: image.id,
                kind,
                primary: image.id === (node.metadata?.primaryImageId || images[0]?.id),
                title: `${baseTitle} ${index + 1}`,
                position,
                width: node.width,
                height: node.height,
                metadata: {
                    content: image.content,
                    storageKey: image.storageKey,
                    naturalWidth: image.naturalWidth,
                    naturalHeight: image.naturalHeight,
                    bytes: image.bytes,
                    mimeType: image.mimeType,
                    prompt: node.metadata?.prompt,
                    status: image.status,
                    errorDetails: image.errorDetails,
                },
            };
        }
        if (kind === "video" || kind === "audio") {
            const slot = item as (typeof slots)[number];
            return {
                sourceItemId: slot.id,
                kind,
                primary: slot.id === primarySlotId(node),
                title: `${baseTitle} ${index + 1}`,
                position,
                width: node.width,
                height: node.height,
                metadata: {
                    content: slot.content,
                    storageKey: slot.storageKey,
                    bytes: slot.bytes,
                    mimeType: slot.mimeType,
                    durationMs: slot.durationMs,
                    prompt: node.metadata?.prompt,
                    model: node.metadata?.model,
                    status: slot.status,
                    errorDetails: slot.errorDetails,
                },
            };
        }
        const text = item as { id: string; status: CanvasNodeMetadata["status"]; errorDetails?: string; content: string };
        return {
            sourceItemId: text.id,
            kind: "text" as const,
            primary: text.id === (node.metadata?.primaryTextId || texts[0]?.id),
            title: `${baseTitle} ${index + 1}`,
            position,
            width: node.width,
            height: node.height,
            metadata: {
                content: text.content,
                prompt: node.metadata?.prompt,
                fontSize: node.metadata?.fontSize,
                status: text.status,
                errorDetails: text.errorDetails,
            },
        };
    });
}

export function nodeContextActionAvailability(node: CanvasNodeData): NodeContextActionAvailability {
    const hasResultContent = Boolean(node.metadata?.content) || Boolean(nodeImageContent(node)) || Boolean(node.metadata?.texts?.some((text) => text.content));
    return {
        createSubject: node.type === CanvasNodeType.Image && Boolean(nodeImageContent(node)),
        expandAll: expandBatchPlan(node).length > 0,
        copyText: Boolean(extractNodeCopyText(node).trim()),
        download: hasDownloadableMedia(node),
        copyJson: true,
        copyTaskId: Boolean(extractNodeTaskId(node)),
        rate: hasResultContent && (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio || node.type === CanvasNodeType.Text),
        rating: sanitizeRating(node.metadata?.rating),
        deleteOthers: nodeStackCount(node) > 1,
        panorama: node.type === CanvasNodeType.Image && Boolean(nodeImageContent(node)),
        videoEditChain: node.type === CanvasNodeType.Video && Boolean(node.metadata?.content),
    };
}

export type SubjectDraftFromNode = {
    draft: NewSubject;
    /** 主图内容（dataUrl 或远程地址）；无 storageKey 时接线方先落存储再保存。 */
    content: string;
    storageKey?: string;
};

/**
 * 图片节点 -> 主体草稿：名称取标题（提示词兜底截断），kind 先记 other（来源不明不冒充角色，
 * 用户在主体库面板改）。锁定图只存引用：有 storageKey 才写 lockImages；dataUrl 不进主体库
 * （字节归媒体存储管），远程 http 地址作展示快照保留。无图返回 null。
 */
export function subjectDraftFromImageNode(node: CanvasNodeData): SubjectDraftFromNode | null {
    if (node.type !== CanvasNodeType.Image) return null;
    const primary = primaryBatchImage(node);
    const content = primary?.content || node.metadata?.content || "";
    if (!content) return null;
    const storageKey = primary?.storageKey || node.metadata?.storageKey;
    const name = node.title?.trim() || node.metadata?.prompt?.trim().slice(0, 24) || "未命名主体";
    return {
        draft: {
            name,
            kind: "other",
            lockImages: storageKey ? [{ storageKey, url: content.startsWith("data:") ? undefined : content }] : [],
        },
        content,
        storageKey,
    };
}

export type SaveImageNodeAsSubjectDeps = {
    loadLibrary?: () => Promise<SubjectLibraryLoad>;
    saveLibrary?: (subjects: Subject[]) => Promise<void>;
    /** 节点图尚无 storageKey 时把 content 落媒体存储并返回 storageKey（接线方注入 uploadImage 口径）。 */
    ensureStorageKey?: (content: string) => Promise<string | undefined>;
    id?: string;
    now?: string;
};

/**
 * 创建主体存主体库：走 createSubject + saveSubjectLibrary 同一写路径，插到库首。
 * 失败一律抛错显形（接线方 toast 原文）：无图、主体库存储损坏（只读保护，绝不覆盖原文）、
 * 图片无存储引用且无法落存储（不建无锁定图的空主体冒充成功）。
 */
export async function saveImageNodeAsSubject(node: CanvasNodeData, deps: SaveImageNodeAsSubjectDeps = {}): Promise<Subject> {
    const fromNode = subjectDraftFromImageNode(node);
    if (!fromNode) throw new Error("图片节点为空，无法创建主体");
    const loaded = await (deps.loadLibrary ?? loadSubjectLibrary)();
    if (loaded.corrupt) throw new Error("主体库存储已损坏，已拒绝保存（未覆盖原文）");
    let storageKey = fromNode.storageKey;
    if (!storageKey && deps.ensureStorageKey) storageKey = await deps.ensureStorageKey(fromNode.content);
    if (!storageKey) throw new Error("图片尚无本地存储引用，无法存入主体库");
    const subject = createSubject(
        {
            ...fromNode.draft,
            lockImages: [{ storageKey, url: fromNode.content.startsWith("data:") ? undefined : fromNode.content }],
        },
        { id: deps.id, now: deps.now },
    );
    await (deps.saveLibrary ?? saveSubjectLibrary)([subject, ...loaded.subjects]);
    return subject;
}
