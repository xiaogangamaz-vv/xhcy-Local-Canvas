import type { ViewportTransform } from "@/types/canvas";

/** 已确认的边界值：截图成品最长边与整体超时。 */
export const SCREENSHOT_MAX_EDGE = 1280;
export const SCREENSHOT_TIMEOUT_MS = 10_000;

export type ScreenRect = { x: number; y: number; width: number; height: number };

type SizedNode = { id: string; position: { x: number; y: number }; width: number; height: number };

/**
 * 选中集的世界包围盒 → 容器内屏幕矩形（世界→屏幕与画布渲染同一套数学：screen = world * k + viewport 平移）。
 * 没有选中节点时返回 null，调用方按整个容器处理。
 */
export function selectionScreenRect(nodes: SizedNode[], selectedIds: string[], viewport: ViewportTransform): ScreenRect | null {
    const selected = nodes.filter((node) => selectedIds.includes(node.id));
    if (!selected.length) return null;
    const minX = Math.min(...selected.map((node) => node.position.x));
    const minY = Math.min(...selected.map((node) => node.position.y));
    const maxX = Math.max(...selected.map((node) => node.position.x + node.width));
    const maxY = Math.max(...selected.map((node) => node.position.y + node.height));
    return { x: minX * viewport.k + viewport.x, y: minY * viewport.k + viewport.y, width: (maxX - minX) * viewport.k, height: (maxY - minY) * viewport.k };
}

export type CanvasCapturePlan = { source: ScreenRect; pixelRatio: number; outputWidth: number; outputHeight: number };

/** 截图计划（纯函数）：源矩形裁进容器范围，缩放比使成品最长边 ≤ maxEdge（小图最多放大 2 倍保清晰）。 */
export function planCanvasCapture(containerSize: { width: number; height: number }, target: ScreenRect | null, maxEdge = SCREENSHOT_MAX_EDGE): CanvasCapturePlan | null {
    const raw = target ?? { x: 0, y: 0, width: containerSize.width, height: containerSize.height };
    const x = Math.max(0, Math.min(raw.x, containerSize.width));
    const y = Math.max(0, Math.min(raw.y, containerSize.height));
    const width = Math.min(raw.width, containerSize.width - x);
    const height = Math.min(raw.height, containerSize.height - y);
    if (width < 8 || height < 8) return null;
    const pixelRatio = Math.min(2, maxEdge / Math.max(width, height));
    return { source: { x, y, width, height }, pixelRatio, outputWidth: Math.max(1, Math.round(width * pixelRatio)), outputHeight: Math.max(1, Math.round(height * pixelRatio)) };
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    return Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(message)), ms))]);
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("截图解码失败"));
        image.src = dataUrl;
    });
}

/**
 * 对画布容器截图并裁到目标区域，返回 PNG dataUrl；失败/超时不抛错，返回 { ok: false, reason } 由调用方明示降级。
 * 已知取舍：视频节点只能抓到当前帧；远程图片若无 CORS 头，html-to-image 内联失败时该图在成品里缺失（接受现状）。
 * 实现上先整容器渲染再裁剪，区域换算与 planCanvasCapture 共用同一套纯函数，方便单测。
 */
export async function captureCanvasView(container: HTMLElement, targetRect: ScreenRect | null): Promise<{ ok: true; dataUrl: string } | { ok: false; reason: string }> {
    try {
        const bounds = container.getBoundingClientRect();
        const plan = planCanvasCapture({ width: bounds.width, height: bounds.height }, targetRect);
        if (!plan) return { ok: false, reason: "目标区域为空" };
        const { toPng } = await import("html-to-image");
        const full = await withTimeout(toPng(container, { pixelRatio: plan.pixelRatio }), SCREENSHOT_TIMEOUT_MS, `截图超时（${SCREENSHOT_TIMEOUT_MS / 1000} 秒）`);
        const image = await withTimeout(loadImage(full), SCREENSHOT_TIMEOUT_MS, "截图解码超时");
        const canvas = document.createElement("canvas");
        canvas.width = plan.outputWidth;
        canvas.height = plan.outputHeight;
        const context = canvas.getContext("2d");
        if (!context) return { ok: false, reason: "浏览器不支持 canvas 2d" };
        context.drawImage(image, plan.source.x * plan.pixelRatio, plan.source.y * plan.pixelRatio, plan.source.width * plan.pixelRatio, plan.source.height * plan.pixelRatio, 0, 0, plan.outputWidth, plan.outputHeight);
        return { ok: true, dataUrl: canvas.toDataURL("image/png") };
    } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
}
