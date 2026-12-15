import * as THREE from "three";

// 导演台渲染通道（第五批泳道 B）：深度图 / 法线图 / 轮廓线稿三通道离屏渲染出
// PNG Blob，供「渲染成画面」链作图片生成的结构参考。
//
// 口径披露：
// - 深度/法线是前端 three 通道（overrideMaterial），不等任何上游模型能力。
// - 线稿是近似：深度图经 Sobel 边缘检测得到的轮廓线，不是真线稿/描边渲染，
//   内部结构线（同深度面交界）可能缺失，文案须如实标注「近似线稿」。
// - 通道渲染会临时改 renderer 尺寸与 scene.overrideMaterial/background，
//   结束后恢复原尺寸与状态（调用方无需善后）。

export type DirectorRenderPass = "depth" | "normal" | "line";
export const DIRECTOR_RENDER_PASSES: DirectorRenderPass[] = ["depth", "normal", "line"];

/** 视口提供的渲染上下文（handle.getPassContext 返回）。 */
export type DirectorPassContext = {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
};

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("通道图导出失败：canvas.toBlob 返回空"))), "image/png");
    });
}

/**
 * 深度图灰度 → 线稿 RGBA（纯函数可单测）：Sobel 边缘强度超阈值为黑线，
 * 其余白底。threshold 为灰度梯度阈值（0–255 量级，缺省 24）。
 */
export function depthToLineArt(pixels: Uint8ClampedArray, width: number, height: number, threshold = 24): Uint8ClampedArray<ArrayBuffer> {
    const gray = new Float32Array(width * height);
    for (let i = 0; i < width * height; i++) gray[i] = pixels[i * 4];
    const out = new Uint8ClampedArray(width * height * 4);
    const at = (x: number, y: number) => gray[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))];
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
            const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
            const edge = Math.hypot(gx, gy) / 4 > threshold;
            const index = (y * width + x) * 4;
            const value = edge ? 0 : 255;
            out[index] = value;
            out[index + 1] = value;
            out[index + 2] = value;
            out[index + 3] = 255;
        }
    }
    return out;
}

/** 渲染单个通道为 PNG Blob。line 通道内部先渲深度再做边缘检测。 */
export async function renderDirectorPass(context: DirectorPassContext, pass: DirectorRenderPass, width: number, height: number): Promise<Blob> {
    const { renderer, scene, camera } = context;
    const previousSize = new THREE.Vector2();
    renderer.getSize(previousSize);
    const previousAspect = camera.aspect;
    const previousOverride = scene.overrideMaterial;
    const previousBackground = scene.background;
    const material =
        pass === "normal"
            ? new THREE.MeshNormalMaterial()
            : new THREE.MeshDepthMaterial({ depthPacking: THREE.BasicDepthPacking });
    try {
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        scene.overrideMaterial = material;
        // three 深度口径近白远黑（1-fragCoordZ），背景置黑与远处一致；法线背景亦黑。
        scene.background = new THREE.Color("#000000");
        renderer.render(scene, camera);
        if (pass !== "line") return await canvasToPngBlob(renderer.domElement);
        // 线稿：读深度像素做边缘检测（preserveDrawingBuffer 已开，见视口）。
        const source = document.createElement("canvas");
        source.width = width;
        source.height = height;
        const sourceCtx = source.getContext("2d");
        if (!sourceCtx) throw new Error("线稿生成失败：2d canvas 上下文不可用");
        sourceCtx.drawImage(renderer.domElement, 0, 0, width, height);
        const imageData = sourceCtx.getImageData(0, 0, width, height);
        const linePixels = depthToLineArt(imageData.data, width, height);
        const lineCanvas = document.createElement("canvas");
        lineCanvas.width = width;
        lineCanvas.height = height;
        const lineCtx = lineCanvas.getContext("2d");
        if (!lineCtx) throw new Error("线稿生成失败：2d canvas 上下文不可用");
        lineCtx.putImageData(new ImageData(linePixels, width, height), 0, 0);
        return await canvasToPngBlob(lineCanvas);
    } finally {
        scene.overrideMaterial = previousOverride;
        scene.background = previousBackground;
        material.dispose();
        renderer.setSize(previousSize.x, previousSize.y, false);
        camera.aspect = previousAspect;
        camera.updateProjectionMatrix();
    }
}
