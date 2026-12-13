import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

/**
 * 成片画幅的唯一口径（ComfyReel 小项 #5）：AI 剪辑时间线、剪映导出、Premiere 导出共用，
 * 不许各算一份。此前导出侧四处各写「宽取各片段最大值、高取各片段最大值」，横竖混排时会
 * 拼出任何素材都不存在的画幅（如竖屏 1080×1920 + 横屏 1920×1080 → 1920×1920 方图）；
 * 时间线则根本没有画幅概念。
 *
 * 口径：画幅整对跟随「主素材」——主序列里像素面积最大的那个素材的原始宽高。
 * 选主素材而非首个素材：首镜常是小图/定格图，跟随首个会把整片压成小图画幅；
 * 面积最大者在同画幅不同分辨率时与旧口径结果一致（取最高分辨率那对），
 * 只在混排不同画幅时纠正拼凑结果。面积相同取靠前者，保证确定性。
 * 没有可用素材尺寸时回退既有默认 { width: 0, height: 0 }（未知），不新造 1920×1080 之类
 * 的假定值；调用方据此如实显示「画幅未知」，导出侧空工程本就被「没有可导出片段」拦下。
 */

export type SequenceFrame = { width: number; height: number };

export type FrameSizeInput = { width?: number; height?: number } | undefined | null;

/** 单个尺寸是否可用：宽高都必须是有限正数（音频 0×0、缺边、NaN/Infinity 一律不可用）。 */
function usableSize(size: FrameSizeInput): SequenceFrame | undefined {
    if (!size) return undefined;
    const { width, height } = size;
    if (typeof width !== "number" || typeof height !== "number") return undefined;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
    const rounded = { width: Math.round(width), height: Math.round(height) };
    return rounded.width > 0 && rounded.height > 0 ? rounded : undefined;
}

/**
 * 由主序列素材尺寸（按序列顺序）定成片画幅：取面积最大素材的整对宽高。
 * 异常尺寸逐个跳过、不整份拒绝；全部不可用（含空序列）回退 { width: 0, height: 0 }。
 */
export function resolveSequenceFrame(sizes: readonly FrameSizeInput[]): SequenceFrame {
    let best: SequenceFrame | undefined;
    for (const size of sizes || []) {
        const usable = usableSize(size);
        if (!usable) continue;
        if (!best || usable.width * usable.height > best.width * best.height) best = usable;
    }
    return best ?? { width: 0, height: 0 };
}

/**
 * 节点素材的原始尺寸（时间线产物与导出组装共用同一提取口径）：
 * 图片节点取主图（images 里被选中的那张）尺寸、节点自身字段兜底；其余节点取节点字段。
 * 只读已落盘的 naturalWidth/naturalHeight，不做 DOM 探测——探测是导出组装的异步补齐，
 * 时间线同步组装测不到时如实报未知，不猜。
 */
export function nodeMediaSize(node: Pick<CanvasNodeData, "type" | "metadata">): { width?: number; height?: number } {
    const metadata = node.metadata;
    if (node.type === CanvasNodeType.Image) {
        const images = metadata?.images || [];
        const primary = images.find((image) => image.id === (metadata?.primaryImageId || images[0]?.id));
        return {
            width: primary?.naturalWidth || metadata?.naturalWidth || undefined,
            height: primary?.naturalHeight || metadata?.naturalHeight || undefined,
        };
    }
    return { width: metadata?.naturalWidth || undefined, height: metadata?.naturalHeight || undefined };
}
