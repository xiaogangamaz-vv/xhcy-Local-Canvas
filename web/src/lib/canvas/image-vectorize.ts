/**
 * 快速描摹矢量化（泳道 E 可行性结论落地）：
 * - 选型：imagetracerjs 1.2.6，Unlicense（公有领域），主文件 47KB 未压缩、纯 JS
 *   非模型算法，动态 import 分包，不进主包、不塞本地模型。potrace 系 GPL-2.0
 *   与本仓许可证冲突不用；VTracer 浏览器包许可证/打包形态未核清，不冒用。
 * - 质量边界（明示）：色块海报化描摹，适合 logo/图标/扁平插画；照片会色块化、
 *   SVG 体积大，不是 AI 矢量化。界面文案必须标「快速描摹（非 AI 矢量）」。
 * - 输入先降采样到长边 ≤512 再描摹，压 SVG 路径数与耗时；输出 SVG dataUrl。
 */

export const VECTORIZE_MAX_EDGE = 512;

export type VectorizeResult = { svg: string; dataUrl: string; pathCount: number; byteSize: number };

type ImageTracerLike = {
    imagedataToSVG: (imageData: { width: number; height: number; data: Uint8ClampedArray }, options?: Record<string, unknown> | string) => string;
};

/** 纯函数：RGBA 像素 → SVG 字符串（单测与浏览器共用同一入口）。 */
export async function tracePixelsToSvg(data: Uint8ClampedArray, width: number, height: number): Promise<VectorizeResult> {
    if (!width || !height || data.length < width * height * 4) throw new Error(`快速描摹读不到有效像素（${width}x${height}），请换一张图片再试`);
    const module = (await import("imagetracerjs")) as unknown as { default?: ImageTracerLike } & ImageTracerLike;
    const tracer = module.default || module;
    // posterized2 预设：色块量化+曲线拟合，扁平图质量/体积平衡档。
    const svg = tracer.imagedataToSVG({ width, height, data }, "posterized2");
    if (!svg || !svg.includes("<svg")) throw new Error("快速描摹没有产出 SVG，请换一张对比更明确的图（logo/图标/扁平插画更适合）");
    const pathCount = (svg.match(/<path/g) || []).length;
    return {
        svg,
        dataUrl: `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`,
        pathCount,
        byteSize: new Blob([svg]).size,
    };
}

/** 浏览器侧：dataUrl 降采样后描摹。加载失败抛错显形。 */
export async function vectorizeDataUrl(dataUrl: string): Promise<VectorizeResult> {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const element = new Image();
        element.onload = () => resolve(element);
        element.onerror = () => reject(new Error("源图加载失败，无法快速描摹"));
        element.src = dataUrl;
    });
    const scale = Math.min(1, VECTORIZE_MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("浏览器不支持 Canvas 2D，无法快速描摹");
    context.drawImage(image, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
    return tracePixelsToSvg(pixels.data, width, height);
}
