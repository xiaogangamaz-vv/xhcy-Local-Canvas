import * as THREE from "three";

// 导演台渲染通道（第五批泳道 B，收尾批泳道 F 质量改进）：深度图 / 法线图 /
// 轮廓线稿三通道离屏渲染出 PNG Blob，供「渲染成画面」链作图片生成的结构参考。
//
// 口径披露：
// - 深度/法线是前端 three 通道，不等任何上游模型能力。
// - 深度为线性深度（按场景包围盒沿相机前向的距离范围归一，近白远黑、背景黑），
//   不是 three BasicDepthPacking 的非线性 fragCoordZ——后者在 near=0.1/far=300
//   时把 3–15 米处物体全压到灰度 250 附近，深度图近乎全白、线稿只剩剪影。
// - 线稿仍是近似：深度边缘 + 法线边缘（Sobel）合成的轮廓/结构线，不是真线稿
//   描边渲染；同深度同法线面交界仍可能缺失，文案须如实标注「近似线稿」。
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
 * 线性深度归一范围（纯函数可单测）：把包围盒 8 角投影到相机前向轴，
 * near/far 取角点距离的 min/max 并留边距；盒在相机后方或退化时回退固定范围。
 * 返回 [near, far]（米，far > near ≥ 0.05）。
 */
export function depthRangeForBounds(
    cameraPosition: readonly [number, number, number],
    cameraForward: readonly [number, number, number],
    boundsMin: readonly [number, number, number],
    boundsMax: readonly [number, number, number],
): [number, number] {
    const forwardLength = Math.hypot(cameraForward[0], cameraForward[1], cameraForward[2]);
    if (!forwardLength || ![...boundsMin, ...boundsMax].every(Number.isFinite)) return [0.1, 60];
    const forward = cameraForward.map((value) => value / forwardLength);
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const x of [boundsMin[0], boundsMax[0]]) {
        for (const y of [boundsMin[1], boundsMax[1]]) {
            for (const z of [boundsMin[2], boundsMax[2]]) {
                const distance =
                    (x - cameraPosition[0]) * forward[0] + (y - cameraPosition[1]) * forward[1] + (z - cameraPosition[2]) * forward[2];
                min = Math.min(min, distance);
                max = Math.max(max, distance);
            }
        }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= 0) return [0.1, 60];
    const near = Math.max(0.05, min - 0.5);
    const far = Math.max(near + 1, max + 1);
    return [near, far];
}

/** 线性深度灰度（纯函数可单测）：距离 near 处为 255（白），far 处为 0（黑），区间外钳制。 */
export function linearDepthGray(distance: number, near: number, far: number): number {
    if (far <= near) return 0;
    const t = Math.min(1, Math.max(0, (distance - near) / (far - near)));
    return Math.round(255 * (1 - t));
}

const LINEAR_DEPTH_VERTEX = /* glsl */ `
varying float vViewZ;
void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    vViewZ = -mvPosition.z;
    gl_Position = projectionMatrix * mvPosition;
}
`;

const LINEAR_DEPTH_FRAGMENT = /* glsl */ `
uniform float uNear;
uniform float uFar;
varying float vViewZ;
void main() {
    float t = clamp((vViewZ - uNear) / max(uFar - uNear, 0.001), 0.0, 1.0);
    float gray = 1.0 - t;
    gl_FragColor = vec4(vec3(gray), 1.0);
}
`;

/** 场景内容包围盒：跳过编辑标记（editorOnly）与全景球（renderOrder<0 的背景），避免深度范围被背景撑爆。 */
function sceneContentBounds(scene: THREE.Scene): THREE.Box3 | null {
    const bounds = new THREE.Box3();
    let hasContent = false;
    scene.traverse((object) => {
        if (object.userData.editorOnly || object.renderOrder < 0) return;
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh && !(object as THREE.Points).isPoints) return;
        // 祖先是编辑标记时整棵跳过（空对象定位标记等）。
        let ancestor: THREE.Object3D | null = object.parent;
        while (ancestor) {
            if (ancestor.userData.editorOnly) return;
            ancestor = ancestor.parent;
        }
        bounds.expandByObject(object);
        hasContent = true;
    });
    return hasContent && !bounds.isEmpty() ? bounds : null;
}

function linearDepthMaterial(scene: THREE.Scene, camera: THREE.PerspectiveCamera): THREE.ShaderMaterial {
    const bounds = sceneContentBounds(scene);
    const forward = new THREE.Vector3();
    camera.getWorldDirection(forward);
    const [near, far] = bounds
        ? depthRangeForBounds(
              [camera.position.x, camera.position.y, camera.position.z],
              [forward.x, forward.y, forward.z],
              [bounds.min.x, bounds.min.y, bounds.min.z],
              [bounds.max.x, bounds.max.y, bounds.max.z],
          )
        : [0.1, 60];
    return new THREE.ShaderMaterial({
        vertexShader: LINEAR_DEPTH_VERTEX,
        fragmentShader: LINEAR_DEPTH_FRAGMENT,
        uniforms: { uNear: { value: near }, uFar: { value: far } },
    });
}

/**
 * 深度图（+可选法线图）→ 线稿 RGBA（纯函数可单测）：Sobel 边缘强度超阈值为黑线，
 * 其余白底。只给深度时与旧口径一致；同时给法线时，法线任一通道的梯度也计入
 * 边缘——同深度但朝向不同的面交界（墙角、桌面边缘、角色肢体轮廓内线）也能出线。
 * threshold 为灰度梯度阈值（0–255 量级，缺省 24）；法线梯度同量级共用阈值。
 */
export function depthToLineArt(
    pixels: Uint8ClampedArray,
    width: number,
    height: number,
    threshold = 24,
    normalPixels?: Uint8ClampedArray,
): Uint8ClampedArray<ArrayBuffer> {
    const channels = normalPixels ? 4 : 1;
    const fields: Float32Array[] = [];
    for (let channel = 0; channel < channels; channel++) {
        const source = channel === 0 ? pixels : normalPixels!;
        const offset = channel === 0 ? 0 : channel - 1;
        const field = new Float32Array(width * height);
        for (let i = 0; i < width * height; i++) field[i] = source[i * 4 + offset];
        fields.push(field);
    }
    const out = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let edge = false;
            for (const field of fields) {
                const at = (px: number, py: number) => field[Math.min(height - 1, Math.max(0, py)) * width + Math.min(width - 1, Math.max(0, px))];
                const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
                const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
                if (Math.hypot(gx, gy) / 4 > threshold) {
                    edge = true;
                    break;
                }
            }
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

function readPixels(renderer: THREE.WebGLRenderer, width: number, height: number): Uint8ClampedArray {
    const source = document.createElement("canvas");
    source.width = width;
    source.height = height;
    const sourceCtx = source.getContext("2d");
    if (!sourceCtx) throw new Error("线稿生成失败：2d canvas 上下文不可用");
    sourceCtx.drawImage(renderer.domElement, 0, 0, width, height);
    return sourceCtx.getImageData(0, 0, width, height).data;
}

/** 渲染单个通道为 PNG Blob。line 通道内部先渲线性深度与法线再合成边缘检测。 */
export async function renderDirectorPass(context: DirectorPassContext, pass: DirectorRenderPass, width: number, height: number): Promise<Blob> {
    const { renderer, scene, camera } = context;
    const previousSize = new THREE.Vector2();
    renderer.getSize(previousSize);
    const previousAspect = camera.aspect;
    const previousOverride = scene.overrideMaterial;
    const previousBackground = scene.background;
    const materials: THREE.Material[] = [];
    try {
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        // 背景置黑与远处一致（近白远黑）；法线背景亦黑。
        scene.background = new THREE.Color("#000000");
        if (pass === "normal") {
            const material = new THREE.MeshNormalMaterial();
            materials.push(material);
            scene.overrideMaterial = material;
            renderer.render(scene, camera);
            return await canvasToPngBlob(renderer.domElement);
        }
        const depthMaterial = linearDepthMaterial(scene, camera);
        materials.push(depthMaterial);
        scene.overrideMaterial = depthMaterial;
        renderer.render(scene, camera);
        if (pass === "depth") return await canvasToPngBlob(renderer.domElement);
        // 线稿：读线性深度像素 + 法线像素做双边缘检测（preserveDrawingBuffer 已开，见视口）。
        const depthPixels = readPixels(renderer, width, height);
        const normalMaterial = new THREE.MeshNormalMaterial();
        materials.push(normalMaterial);
        scene.overrideMaterial = normalMaterial;
        renderer.render(scene, camera);
        const normalPixels = readPixels(renderer, width, height);
        const linePixels = depthToLineArt(depthPixels, width, height, 24, normalPixels);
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
        for (const material of materials) material.dispose();
        renderer.setSize(previousSize.x, previousSize.y, false);
        camera.aspect = previousAspect;
        camera.updateProjectionMatrix();
    }
}
