import { NODE_STATUS_ERROR, NODE_STATUS_LOADING, NODE_STATUS_SUCCESS } from "@/lib/canvas/canvas-generation-helpers";
import type { CanvasNodeImage } from "@/types/canvas";

export type BatchImageSummary = {
    total: number;
    succeeded: number;
    failed: number;
    generating: number;
    /** 已定稿（成功 + 失败）的数量，进度文案的分子。 */
    settled: number;
};

// 批量图组的状态聚合（N5）：收起态胶囊据此显示进度/结果计数，不必展开图组才知道生成到哪了。
export function summarizeBatchImages(images: readonly CanvasNodeImage[]): BatchImageSummary {
    let succeeded = 0;
    let failed = 0;
    let generating = 0;
    for (const image of images) {
        if (image.status === NODE_STATUS_SUCCESS) succeeded += 1;
        else if (image.status === NODE_STATUS_ERROR) failed += 1;
        else if (image.status === NODE_STATUS_LOADING) generating += 1;
    }
    return { total: images.length, succeeded, failed, generating, settled: succeeded + failed };
}
