import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

/**
 * 全屏图片查看器的步进序列与定位（2026-12-24 用户实测「点击图片预览跳转出其他画布图片」）。
 *
 * 根因：批量图节点双击打开预览时不带 imageId，旧定位按纯节点 id 在
 * 「nodeId:imageId」序列里查不到项，findIndex=-1 被 Math.max(0, …) 钳成 0，
 * 于是打开画布第一张图。定位必须按节点 ID（+ 批量图的主图 ID）精确命中，
 * 查不到就返回 -1 由上层不打开，绝不回退到第一张。
 */
export type ImageViewerItem = {
    /** 序列内唯一键：单图为 nodeId，批量图为 `${nodeId}:${imageId}`。 */
    id: string;
    nodeId: string;
    imageId?: string;
    title: string;
    content: string;
};

/** 画布上全部有内容图片节点（批量图展开逐张），顺序即节点顺序、组内即图片顺序。 */
export function buildImageViewerItems(nodes: readonly CanvasNodeData[]): ImageViewerItem[] {
    return nodes.flatMap((node) => {
        if (node.type !== CanvasNodeType.Image) return [];
        if (node.metadata?.images?.length) {
            return node.metadata.images
                .filter((image) => image.content)
                .map((image) => ({ id: `${node.id}:${image.id}`, nodeId: node.id, imageId: image.id, title: node.title, content: image.content }));
        }
        return node.metadata?.content ? [{ id: node.id, nodeId: node.id, title: node.title, content: node.metadata.content }] : [];
    });
}

/**
 * 按点击的节点定位起始项：
 * - 带 imageId（展开卡双击）→ 精确那张；
 * - 不带 imageId（节点面双击/侧栏预览）→ 该节点主图（primaryImageId），主图无内容时该节点第一张有内容的图；
 * - 节点不在序列（非图片/无内容/已删除）→ -1，上层不打开查看器。
 */
export function resolveImageViewerIndex(items: readonly ImageViewerItem[], nodeId: string | null, imageId: string | null, primaryImageId?: string): number {
    if (!nodeId) return -1;
    if (imageId) return items.findIndex((item) => item.nodeId === nodeId && item.imageId === imageId);
    if (primaryImageId) {
        const primary = items.findIndex((item) => item.nodeId === nodeId && item.imageId === primaryImageId);
        if (primary >= 0) return primary;
    }
    return items.findIndex((item) => item.nodeId === nodeId);
}
