import type { ViewportTransform } from "@/types/canvas";

/** 已确认的边界值：截图成品最长边与整体超时。 */
export const SCREENSHOT_MAX_EDGE = 1280;
export const SCREENSHOT_TIMEOUT_MS = 10_000;
/** JPEG 编码质量与成品体积上限：照片型内容 PNG 压不动（1280px 可达数 MB），改 JPEG 后单轮附件体积可控。 */
export const SCREENSHOT_JPEG_QUALITY = 0.85;
export const SCREENSHOT_MAX_DATA_URL_LENGTH = 1_200_000;
/** 体积超限时的降档序列（最长边，px）：逐档重编取第一个达标的；全不达标用最后一档并标记 oversized。 */
export const SCREENSHOT_EDGE_LADDER: readonly number[] = [SCREENSHOT_MAX_EDGE, 896, 640];

export type ScreenshotEncodeDecision = "accept" | "step-down" | "accept-oversized";

/** 纯函数：第 rung 档编码出的 dataUrl 长度如何处置——达标接受；未达标且还有更低档则降档；已是最后一档则带 oversized 接受。 */
export function screenshotEncodeDecision(dataUrlLength: number, rung: number, maxLength = SCREENSHOT_MAX_DATA_URL_LENGTH, ladderLength = SCREENSHOT_EDGE_LADDER.length): ScreenshotEncodeDecision {
    if (dataUrlLength <= maxLength) return "accept";
    return rung < ladderLength - 1 ? "step-down" : "accept-oversized";
}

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
 * JPEG 无透明通道：取容器实际底色铺底，防止透明像素被压成黑色；容器底色透明/取不到时用 #111111 兜底。
 * 截图源是 html-to-image 渲染出的不透明 PNG，正常情况下没有透明像素，这只是兜底。
 */
function screenshotBackground(container: HTMLElement): string {
    try {
        const color = getComputedStyle(container).backgroundColor;
        if (color && color !== "transparent" && !/^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/.test(color)) return color;
    } catch {
        // 忽略，落到兜底色。
    }
    return "#111111";
}

/**
 * 对画布容器截图并裁到目标区域，返回 JPEG dataUrl；失败/超时不抛错，返回 { ok: false, reason } 由调用方明示降级。
 * 已知取舍：视频节点只能抓到当前帧；远程图片若无 CORS 头，html-to-image 内联失败时该图在成品里缺失（接受现状）。
 * 实现上先整容器渲染一次再裁剪，区域换算与 planCanvasCapture 共用同一套纯函数，方便单测；
 * 体积控制：裁剪后按 SCREENSHOT_EDGE_LADDER 逐档缩小重编 JPEG，第一个 dataUrl 长度达标的档位即采用，
 * 全不达标时用最小档并标记 oversized（避免照片型内容以 PNG 形态把每轮请求体撑到数 MB）。
 */
export async function captureCanvasView(container: HTMLElement, targetRect: ScreenRect | null): Promise<{ ok: true; dataUrl: string; oversized?: boolean } | { ok: false; reason: string }> {
    try {
        const bounds = container.getBoundingClientRect();
        const containerSize = { width: bounds.width, height: bounds.height };
        const topPlan = planCanvasCapture(containerSize, targetRect, SCREENSHOT_EDGE_LADDER[0]);
        if (!topPlan) return { ok: false, reason: "目标区域为空" };
        const { toPng } = await import("html-to-image");
        const full = await withTimeout(toPng(container, { pixelRatio: topPlan.pixelRatio }), SCREENSHOT_TIMEOUT_MS, `截图超时（${SCREENSHOT_TIMEOUT_MS / 1000} 秒）`);
        const image = await withTimeout(loadImage(full), SCREENSHOT_TIMEOUT_MS, "截图解码超时");
        const background = screenshotBackground(container);
        let fallback: string | null = null;
        for (let rung = 0; rung < SCREENSHOT_EDGE_LADDER.length; rung += 1) {
            const plan = planCanvasCapture(containerSize, targetRect, SCREENSHOT_EDGE_LADDER[rung]);
            if (!plan) break;
            const canvas = document.createElement("canvas");
            canvas.width = plan.outputWidth;
            canvas.height = plan.outputHeight;
            const context = canvas.getContext("2d");
            if (!context) return { ok: false, reason: "浏览器不支持 canvas 2d" };
            context.fillStyle = background;
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(image, topPlan.source.x * topPlan.pixelRatio, topPlan.source.y * topPlan.pixelRatio, topPlan.source.width * topPlan.pixelRatio, topPlan.source.height * topPlan.pixelRatio, 0, 0, plan.outputWidth, plan.outputHeight);
            const dataUrl = canvas.toDataURL("image/jpeg", SCREENSHOT_JPEG_QUALITY);
            fallback = dataUrl;
            const decision = screenshotEncodeDecision(dataUrl.length, rung);
            if (decision === "accept") return { ok: true, dataUrl };
            if (decision === "accept-oversized") return { ok: true, dataUrl, oversized: true };
        }
        return fallback ? { ok: true, dataUrl: fallback, oversized: true } : { ok: false, reason: "截图编码失败" };
    } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
}
