import type { CanvasNodeData } from "@/types/canvas";

/**
 * SVG 结果的位图工具禁用判定（ComfyReel 第二批泳道B）。
 * 图片节点结果为 SVG（矢量）时，依赖位图像素的工具（蒙版/切分/放大/超分/去背景/
 * 扩图/擦除/标注/旋转镜像/预设编辑）禁用并提示先裁剪得位图副本；裁剪本身保留
 * （裁剪产出位图副本正是提示的出路），查看/反推/复制提示词/替换不受影响。
 * 工具栏渲染在 canvas-image-toolbar-tools.tsx（共享文件），本模块只出判定，
 * 集成补丁说明见交付汇报。
 */

export const SVG_DISABLED_BITMAP_TOOL_IDS: readonly string[] = ["maskEdit", "split", "upscale", "superResolve", "removeBackground", "outpaint", "erase", "annotate", "transform", "imagePresets", "angle", "resize", "layerDecompose", "vectorize", "focusEdit", "lensFocus"];

/** 主图是否为 SVG：优先 mimeType，其次 data URL 前缀 / .svg 后缀（忽略查询串）。 */
export function isSvgImageResult(node: Pick<CanvasNodeData, "metadata">): boolean {
    const metadata = node.metadata;
    if (!metadata) return false;
    const primary = metadata.images?.find((image) => image.id === metadata.primaryImageId) ?? metadata.images?.[0];
    const mime = primary?.mimeType || metadata.mimeType || "";
    if (mime.toLowerCase().includes("image/svg")) return true;
    const content = primary?.content || metadata.content || "";
    if (/^data:image\/svg\+xml[;,]/i.test(content)) return true;
    return /\.svg(?:[?#]|$)/i.test(content);
}

export function isBitmapToolDisabledForSvg(toolId: string, node: Pick<CanvasNodeData, "metadata">): boolean {
    return isSvgImageResult(node) && SVG_DISABLED_BITMAP_TOOL_IDS.includes(toolId);
}
