import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";

import { applyAnimationAt } from "@/lib/canvas/director3d/animation";
import { findExternalGltfReferences, loadModelAsset, modelPlaceholderColor, parsePlyPointCloud } from "@/lib/canvas/director3d/import-model";
import { getDirectorProp, type DirectorPropPart } from "@/lib/canvas/director3d/props";
import { renderDirectorPass, type DirectorRenderPass } from "@/lib/canvas/director3d/render-passes";
import { createDirectorRenderScheduler, directorPixelRatio, type DirectorRenderScheduler } from "@/lib/canvas/director3d/render-scheduler";
import { getActiveCamera, type DirectorSceneObject, type DirectorSceneState, type DirectorVec3 } from "@/lib/canvas/director3d/scene";
import { moveDirectorObject, resolveDirectorCamera } from "@/lib/canvas/director3d/scene-ops";

export type DirectorTransformMode = "translate" | "rotate" | "scale";

export type DirectorEditorView = { position: DirectorVec3; target: DirectorVec3; fov: number };

export type DirectorViewportHandle = {
    /** 以指定像素尺寸渲染机位（cameraId 缺省为当前机位，无机位时自由视角）并导出 PNG。编辑标记（灯光/空对象/手柄）不入图。 */
    capture: (width: number, height: number, cameraId?: string | null) => Promise<Blob | null>;
    /** 读自由视角相机的当前位置/目标/视场角，供「从当前视角更新/新建机位」。 */
    getEditorView: () => DirectorEditorView | null;
    /** 自由视角重置到默认机位。 */
    resetView: () => void;
    /**
     * 渲染动画 timeSec 时刻一帧到视口 canvas 并返回它（导出视频逐帧用）。
     * 会改变 renderer 尺寸与物体变换，导出结束后须调 finishOffscreen 恢复。
     * 无机位/视口未就绪返回 null。编辑标记不入图。
     */
    drawAnimationFrame: (timeSec: number, width: number, height: number) => HTMLCanvasElement | null;
    /** 离屏渲染（导出/通道）后恢复视口尺寸并按当前场景重同步。 */
    finishOffscreen: () => void;
    /** 渲染深度/法线/近似线稿通道 PNG（timeSec 给定时先应用该时刻动画）。 */
    capturePass: (pass: DirectorRenderPass, width: number, height: number, timeSec?: number) => Promise<Blob | null>;
    /** 在视口画机位轨迹线（点列来自 cameraTrajectoryPoints）；null 清除。 */
    setTrajectory: (points: DirectorVec3[] | null) => void;
};

type DirectorViewportProps = {
    scene: DirectorSceneState;
    /** true 时可点选物体并显示变换手柄（编辑器内）；节点面预览传 false。 */
    editable: boolean;
    /** true 时从当前机位出图（摆位预览）；false 为自由轨道视角。 */
    followCamera: boolean;
    transformMode: DirectorTransformMode;
    selectedObjectIds: readonly string[];
    /**
     * 暂停按需渲染（编辑器打开时的节点卡片视口传 true，避免与编辑器双循环同画）。
     * 暂停期间场景变化只记 dirty，恢复时自动补画一帧；截图 handle 显式渲染不受影响。
     */
    suspended?: boolean;
    /** 像素比上限：编辑器缺省 2，节点卡片预览传 1.5 降缓冲。 */
    maxPixelRatio?: number;
    /** additive=true 为 Shift 多选切换。锁定/隐藏物体在视口不可选。 */
    onSelectObject: (id: string | null, additive: boolean) => void;
    /** 变换手柄松手时提交一次（不在拖动中逐帧写状态）。 */
    onCommitScene: (scene: DirectorSceneState) => void;
    /** 三分法参考线叠加层（仅预览，不入截图）。 */
    showThirds?: boolean;
    /** 导入模型加载失败时回调（视口已显形红色占位盒），集成方 toast 原文。 */
    onModelLoadError?: (objectId: string, message: string) => void;
};

type Runtime = {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    editorCamera: THREE.PerspectiveCamera;
    shotCamera: THREE.PerspectiveCamera;
    orbit: OrbitControls;
    transform: TransformControls;
    meshes: Map<string, THREE.Object3D>;
    signatures: Map<string, string>;
    panoMesh: THREE.Mesh | null;
    panoUrl: string | null;
    /** 按需渲染调度：失效点 invalidate，静态零帧（见 render-scheduler）。 */
    scheduler: DirectorRenderScheduler;
    /** 离屏渲染中（capture/capturePass/动画导出）：期间调度暂停，防普通帧串进导出画布。 */
    offscreen: boolean;
    pixelRatioCap: number;
    /** model 物体已加载/加载中的资产键（assetName），防重复加载。 */
    modelAssets: Map<string, string>;
    trajectory: THREE.Line | null;
    containerSize: { width: number; height: number };
};

/** 调度暂停 = 外部 suspended（编辑器打开时卡片）或离屏渲染中，任一成立即暂停、dirty 保留。 */
function applySchedulerSuspended(runtime: Runtime, propSuspended: boolean) {
    runtime.scheduler.setSuspended(propSuspended || runtime.offscreen);
}

const VIEWPORT_BACKGROUND = "#171512";
const EDITOR_VIEW_HOME: DirectorEditorView = { position: [5, 3.5, 7], target: [0, 1, 0], fov: 50 };

function standardMaterial(color: string, emissive = 0): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.05 });
    if (emissive > 0) {
        material.emissive = new THREE.Color(color);
        material.emissiveIntensity = emissive;
    }
    return material;
}

function propPartMesh(part: DirectorPropPart): THREE.Mesh {
    const [a, b, c] = part.size;
    let geometry: THREE.BufferGeometry;
    switch (part.shape) {
        case "cylinder":
            geometry = new THREE.CylinderGeometry(a, c, b, 20);
            break;
        case "sphere":
            geometry = new THREE.SphereGeometry(0.5, 20, 14);
            break;
        case "cone":
            geometry = new THREE.ConeGeometry(a, b, 20);
            break;
        case "capsule":
            geometry = new THREE.CapsuleGeometry(a, b, 6, 12);
            break;
        case "torus":
            geometry = new THREE.TorusGeometry(a, b, 10, 28);
            break;
        default:
            geometry = new THREE.BoxGeometry(a, b, c);
    }
    const mesh = new THREE.Mesh(geometry, standardMaterial(part.color, part.emissive ?? 0));
    if (part.shape === "sphere") mesh.scale.set(a, b, c);
    mesh.position.set(...part.position);
    if (part.rotation) mesh.rotation.set(...part.rotation);
    return mesh;
}

/** 关节化角色：头/躯干/双臂/双腿分段，pose 在 applyDynamic 里逐帧对齐（滑杆拖动不重建几何）。 */
function buildCharacter(object: DirectorSceneObject): THREE.Group {
    const H = object.bodyHeight;
    const build = object.bodyBuild;
    const hipY = 0.52 * H;
    const legLen = 0.52 * H;
    const torsoLen = 0.3 * H;
    const headR = 0.075 * H;
    const root = new THREE.Group();
    const limb = (radius: number, length: number, tint: number) => {
        const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, Math.max(0.02, length - radius * 2), 6, 12), standardMaterial(object.color));
        mesh.position.y = -length / 2;
        mesh.userData.tint = tint;
        return mesh;
    };

    const torsoGroup = new THREE.Group();
    torsoGroup.position.y = hipY;
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.088 * H * build, torsoLen - 0.1 * H, 6, 14), standardMaterial(object.color));
    torso.position.y = torsoLen / 2;
    torso.scale.z = 0.72;
    torso.userData.tint = 1;
    torsoGroup.add(torso);

    const headGroup = new THREE.Group();
    headGroup.position.y = torsoLen + 0.02 * H;
    const head = new THREE.Mesh(new THREE.SphereGeometry(headR, 20, 14), standardMaterial(object.color));
    head.position.y = headR * 0.95;
    head.userData.tint = 1.25;
    const nose = new THREE.Mesh(new THREE.BoxGeometry(headR * 0.36, headR * 0.36, headR * 0.5), standardMaterial("#333333"));
    nose.position.set(0, headR * 0.9, headR * 0.95);
    nose.userData.tint = 0; // 0 = 不随物体颜色染色
    headGroup.add(head, nose);
    torsoGroup.add(headGroup);

    const armLength = 0.4 * H;
    const makeArm = (side: 1 | -1) => {
        const group = new THREE.Group();
        group.position.set(side * 0.118 * H * build, torsoLen - 0.03 * H, 0);
        group.add(limb(0.033 * H * build, armLength, 0.82));
        torsoGroup.add(group);
        return group;
    };
    const armLeft = makeArm(1);
    const armRight = makeArm(-1);

    const makeLeg = (side: 1 | -1) => {
        const group = new THREE.Group();
        group.position.set(side * 0.056 * H * build, hipY, 0);
        group.add(limb(0.047 * H * build, legLen, 0.62));
        root.add(group);
        return group;
    };
    const legLeft = makeLeg(1);
    const legRight = makeLeg(-1);
    root.add(torsoGroup);
    root.userData.joints = { headGroup, torsoGroup, armLeft, armRight, legLeft, legRight };
    return root;
}

/** 群众阵列：身体/头各一个 InstancedMesh，行列上限 20×20 也只有 2 个 draw call。 */
function buildCrowd(object: DirectorSceneObject): THREE.Group {
    const group = new THREE.Group();
    const count = object.crowdRows * object.crowdCols;
    const body = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.21, 0.72, 5, 10), standardMaterial("#ffffff"), count);
    const head = new THREE.InstancedMesh(new THREE.SphereGeometry(0.14, 12, 9), standardMaterial("#ffffff"), count);
    const matrix = new THREE.Matrix4();
    let index = 0;
    for (let row = 0; row < object.crowdRows; row++) {
        for (let col = 0; col < object.crowdCols; col++) {
            const x = (col - (object.crowdCols - 1) / 2) * object.crowdSpacing;
            const z = (row - (object.crowdRows - 1) / 2) * object.crowdSpacing;
            matrix.makeTranslation(x, 0.78, z);
            body.setMatrixAt(index, matrix);
            matrix.makeTranslation(x, 1.52, z);
            head.setMatrixAt(index, matrix);
            index++;
        }
    }
    body.userData.crowdPart = "body";
    head.userData.crowdPart = "head";
    group.add(body, head);
    return group;
}

function buildLight(object: DirectorSceneObject): THREE.Group {
    const group = new THREE.Group();
    const type = object.lightType ?? "point";
    let light: THREE.Light;
    if (type === "spot") {
        const spot = new THREE.SpotLight(object.color, 0, 0, 0.62, 0.45, 1.6);
        spot.target.position.set(0, -1, 0.35); // 斜向下打向场景中心方向（相对灯位）
        group.add(spot.target);
        light = spot;
    } else if (type === "directional") {
        const directional = new THREE.DirectionalLight(object.color, 0);
        directional.target.position.set(0, -1, 0);
        group.add(directional.target);
        light = directional;
    } else {
        light = new THREE.PointLight(object.color, 0, 0, 1.8);
    }
    light.userData.isLightSource = true;
    group.add(light);
    // 编辑标记：发光球 + 线框八面体，截图时隐藏。
    const marker = new THREE.Group();
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 14, 10), new THREE.MeshBasicMaterial({ color: object.color }));
    bulb.userData.isLightMarker = true;
    const cage = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.OctahedronGeometry(0.2)), new THREE.LineBasicMaterial({ color: object.color, transparent: true, opacity: 0.75 }));
    cage.userData.isLightMarker = true;
    marker.add(bulb, cage);
    marker.userData.editorOnly = true;
    group.add(marker);
    return group;
}

function buildEmpty(object: DirectorSceneObject): THREE.Group {
    const group = new THREE.Group();
    const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.5, 0.5, 0.5)), new THREE.LineBasicMaterial({ color: object.color, transparent: true, opacity: 0.9 }));
    box.position.y = 0.25;
    box.userData.isEmptyMarker = true;
    const axes = new THREE.AxesHelper(0.45);
    axes.position.y = 0.25;
    group.add(box, axes);
    group.userData.editorOnly = true; // 空对象是定位标记，不入截图
    return group;
}

function buildObject3D(object: DirectorSceneObject): THREE.Object3D {
    let root: THREE.Object3D;
    switch (object.kind) {
        case "character":
            root = buildCharacter(object);
            break;
        case "prop": {
            const group = new THREE.Group();
            const def = getDirectorProp(object.propId);
            if (def) for (const part of def.parts) group.add(propPartMesh(part));
            else group.add(new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6).translate(0, 0.3, 0), standardMaterial(object.color)));
            root = group;
            break;
        }
        case "light":
            root = buildLight(object);
            break;
        case "empty":
            root = buildEmpty(object);
            break;
        case "crowd":
            root = buildCrowd(object);
            break;
        case "model": {
            // 导入模型由模型泳道接管加载；此处占位盒（线框叠加）保证场景可见可摆位。
            const group = new THREE.Group();
            const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.2, 0.8).translate(0, 0.6, 0), standardMaterial(object.color));
            mesh.name = "model-placeholder";
            mesh.userData.tint = 1;
            const wire = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.82, 1.22, 0.82)), new THREE.LineBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.35 }));
            wire.position.y = 0.61;
            group.add(mesh, wire);
            root = group;
            break;
        }
        default: {
            const geometry =
                object.kind === "box" ? new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0) : object.kind === "cylinder" ? new THREE.CylinderGeometry(0.5, 0.5, 1, 24).translate(0, 0.5, 0) : new THREE.SphereGeometry(0.5, 24, 16).translate(0, 0.5, 0);
            const mesh = new THREE.Mesh(geometry, standardMaterial(object.color));
            mesh.userData.tint = 1;
            root = mesh;
        }
    }
    root.traverse((child) => {
        child.userData.objectId = object.id;
        const mesh = child as THREE.Mesh;
        if (mesh.isMesh && (mesh.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
            const material = mesh.material as THREE.MeshStandardMaterial;
            mesh.userData.baseEmissive = material.emissive.getHexString();
            mesh.userData.baseEmissiveIntensity = material.emissiveIntensity;
        }
    });
    return root;
}

/** 结构签名：变化才重建几何；位置/旋转/缩放/颜色/姿势/光强走动态对齐。 */
function objectSignature(object: DirectorSceneObject): string {
    return [object.kind, object.propId ?? "", object.lightType ?? "", object.crowdRows, object.crowdCols, object.crowdSpacing, object.bodyHeight, object.bodyBuild, object.modelAssetName ?? ""].join("|");
}

function disposeObject3D(root: THREE.Object3D) {
    root.traverse((child) => {
        const item = child as THREE.Mesh;
        if ((item as THREE.InstancedMesh).isInstancedMesh) (item as THREE.InstancedMesh).dispose();
        if (item.isMesh || (child as THREE.LineSegments).isLineSegments) {
            item.geometry?.dispose();
            const material = item.material as THREE.Material | THREE.Material[] | undefined;
            if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
            else material?.dispose();
        }
    });
}

const scratchColor = new THREE.Color();

/** 动态对齐：变换、显隐、染色、关节姿势、光源参数、群众实例色。 */
function applyDynamic(root: THREE.Object3D, object: DirectorSceneObject, selected: boolean) {
    root.position.set(...object.position);
    root.rotation.set(0, object.rotationY, 0);
    root.scale.set(...object.scale);
    root.visible = object.visible;

    const joints = root.userData.joints as Record<string, THREE.Group> | undefined;
    if (joints && object.kind === "character") {
        const pose = object.pose;
        joints.torsoGroup.rotation.set(pose.torsoPitch, 0, 0);
        joints.headGroup.rotation.set(pose.headPitch, pose.headYaw, 0);
        joints.armLeft.rotation.set(-pose.armLeftPitch, 0, pose.armLeftSpread);
        joints.armRight.rotation.set(-pose.armRightPitch, 0, -pose.armRightSpread);
        joints.legLeft.rotation.set(-pose.legLeftPitch, 0, 0);
        joints.legRight.rotation.set(-pose.legRightPitch, 0, 0);
    }

    root.traverse((child) => {
        if (child.userData.isLightSource) {
            const light = child as THREE.Light;
            light.color.set(object.color);
            // three 物理光照口径：点/聚光用坎德拉量级，方向光用无量纲强度。
            light.intensity = object.lightType === "directional" ? object.lightIntensity * 1.6 : object.lightIntensity * 26;
            // 聚光/方向光恒朝场景原点打（舞台口径）：target 是 root 子节点，换算回局部坐标。
            const targeted = light as THREE.SpotLight | THREE.DirectionalLight;
            if (targeted.target) {
                const cos = Math.cos(-object.rotationY);
                const sin = Math.sin(-object.rotationY);
                const dx = -object.position[0];
                const dz = -object.position[2];
                targeted.target.position.set((dx * cos - dz * sin) / (object.scale[0] || 1), -object.position[1] / (object.scale[1] || 1), (dx * sin + dz * cos) / (object.scale[2] || 1));
            }
        }
        if (child.userData.isLightMarker || child.userData.isEmptyMarker) {
            ((child as THREE.Mesh).material as THREE.Material & { color: THREE.Color }).color.set(object.color);
        }
        const mesh = child as THREE.Mesh;
        if (mesh.isMesh && typeof mesh.userData.tint === "number" && mesh.userData.tint > 0) {
            // 加载失败的模型占位盒保持红色，场景同步不得按物体颜色重染覆盖失败态。
            const loadFailed = mesh.name === "model-placeholder" && mesh.userData.modelLoadFailed === true;
            scratchColor.set(modelPlaceholderColor(object.color, loadFailed)).multiplyScalar(loadFailed ? 1 : mesh.userData.tint);
            (mesh.material as THREE.MeshStandardMaterial).color.copy(scratchColor);
        }
        if (mesh.isMesh && (mesh.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
            const material = mesh.material as THREE.MeshStandardMaterial;
            if (selected) {
                material.emissive.set("#444444");
                material.emissiveIntensity = 1;
            } else {
                // 恢复部件原始自发光（灯罩/屏幕等），无记录时归零。
                material.emissive.set(`#${(mesh.userData.baseEmissive as string | undefined) ?? "000000"}`);
                material.emissiveIntensity = (mesh.userData.baseEmissiveIntensity as number | undefined) ?? 0;
            }
        }
        if ((child as THREE.InstancedMesh).isInstancedMesh && root.userData.crowdColor !== object.color) {
            const instanced = child as THREE.InstancedMesh;
            const base = new THREE.Color(object.color);
            const isHead = child.userData.crowdPart === "head";
            for (let i = 0; i < instanced.count; i++) {
                // 确定性伪随机明暗变化，避免整片同色。
                const variation = 0.72 + ((i * 37) % 10) / 22;
                instanced.setColorAt(i, scratchColor.copy(base).multiplyScalar(isHead ? variation + 0.35 : variation));
            }
            if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
        }
    });
    if (object.kind === "crowd") root.userData.crowdColor = object.color;
}


/** 隐藏编辑标记（灯光/空对象/手柄/轨迹线），返回恢复函数。离屏出图共用。 */
function hideEditorOnly(runtime: Runtime): () => void {
    const hidden: THREE.Object3D[] = [];
    runtime.scene.traverse((child) => {
        if (child.userData.editorOnly && child.visible) {
            child.visible = false;
            hidden.push(child);
        }
    });
    const helper = runtime.transform.getHelper();
    const helperWasVisible = helper.visible;
    helper.visible = false;
    const trajectoryWasVisible = runtime.trajectory?.visible ?? false;
    if (runtime.trajectory) runtime.trajectory.visible = false;
    return () => {
        helper.visible = helperWasVisible;
        if (runtime.trajectory) runtime.trajectory.visible = trajectoryWasVisible;
        for (const child of hidden) child.visible = true;
    };
}

/** 异步加载导入模型资产进占位组；失败保留占位并染红 + 回调显形，不静默。 */
async function loadModelInto(runtime: Runtime, object: DirectorSceneObject, onError?: (objectId: string, message: string) => void) {
    const assetName = object.modelAssetName;
    if (!assetName || runtime.modelAssets.get(object.id) === assetName) return;
    runtime.modelAssets.set(object.id, assetName);
    const fail = (message: string) => {
        const root = runtime.meshes.get(object.id);
        root?.traverse((child) => {
            const mesh = child as THREE.Mesh;
            if (mesh.isMesh && mesh.name === "model-placeholder") {
                // 标记失败态：后续 applyDynamic 同步据此保持红色，不被物体颜色覆盖。
                mesh.userData.modelLoadFailed = true;
                (mesh.material as THREE.MeshStandardMaterial).color.set(modelPlaceholderColor(object.color, true));
            }
        });
        // 红占位是异步加载完成后的画面变化，按需渲染须补画（暂停/不可见时 dirty 保留）。
        runtime.scheduler.invalidate();
        onError?.(object.id, message);
    };
    try {
        const asset = await loadModelAsset(assetName);
        if (!asset) return fail(`模型资产不存在或已损坏：${object.name}（${assetName}），请重新导入`);
        let loaded: THREE.Object3D;
        if (asset.format === "glb" || asset.format === "gltf") {
            // 外链资源先拦下显形：直接交给 GLTFLoader 时，SPA fallback 会回 index.html
            // 被当 buffer 解析「成功」，物体不可见且永不报错（静默失败）。
            const externalRefs = findExternalGltfReferences(asset.data, asset.format);
            if (externalRefs.length) {
                return fail(`模型加载失败：${object.name}（引用了外部资源 ${externalRefs.join("、")}，本视口只支持自包含单文件 gltf/glb，请改用 glb 或把外部 .bin/贴图内嵌后重新导入）`);
            }
            const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
            loaded = (await new GLTFLoader().parseAsync(asset.data, "")).scene;
        } else if (asset.format === "obj") {
            const { OBJLoader } = await import("three/addons/loaders/OBJLoader.js");
            loaded = new OBJLoader().parse(new TextDecoder().decode(asset.data));
            loaded.traverse((child) => {
                const mesh = child as THREE.Mesh;
                if (mesh.isMesh && !(mesh.material as THREE.Material)?.type?.includes("Standard")) {
                    mesh.material = new THREE.MeshStandardMaterial({ color: object.color, roughness: 0.75, metalness: 0.05 });
                }
            });
        } else {
            // ply-splat 降级点云（three 0.186 真泼溅需 WebGPU，本视口 WebGL）。
            const cloud = parsePlyPointCloud(asset.data);
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute("position", new THREE.BufferAttribute(cloud.positions, 3));
            geometry.setAttribute("color", new THREE.BufferAttribute(cloud.colors, 3));
            loaded = new THREE.Points(geometry, new THREE.PointsMaterial({ size: 0.02, vertexColors: true }));
        }
        const root = runtime.meshes.get(object.id);
        if (!root || runtime.modelAssets.get(object.id) !== assetName) return;
        root.clear();
        loaded.traverse((child) => {
            child.userData.objectId = object.id;
            const mesh = child as THREE.Mesh;
            if (mesh.isMesh && (mesh.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
                const material = mesh.material as THREE.MeshStandardMaterial;
                mesh.userData.baseEmissive = material.emissive.getHexString();
                mesh.userData.baseEmissiveIntensity = material.emissiveIntensity;
            }
        });
        root.add(loaded);
        // 模型异步加载完成：静态卡片也要出现真模型，补画一帧。
        runtime.scheduler.invalidate();
    } catch (error) {
        fail(`模型加载失败：${object.name}（${error instanceof Error ? error.message : String(error)}）`);
    }
}

/** 把场景物体集合与变换同步进 three 场景（编辑同步与离屏帧渲染共用，含 A 的签名重建/动态对齐）。 */
function syncSceneObjects(runtime: Runtime, scene: DirectorSceneState, editable: boolean, selectedObjectIds: readonly string[], onModelLoadError?: (objectId: string, message: string) => void) {
    const alive = new Set(scene.objects.map((object) => object.id));
    for (const [id, mesh] of runtime.meshes) {
        if (!alive.has(id)) {
            runtime.scene.remove(mesh);
            disposeObject3D(mesh);
            runtime.meshes.delete(id);
            runtime.signatures.delete(id);
            runtime.modelAssets.delete(id);
        }
    }
    const selected = new Set(selectedObjectIds);
    for (const object of scene.objects) {
        const signature = objectSignature(object);
        let mesh = runtime.meshes.get(object.id);
        if (!mesh || runtime.signatures.get(object.id) !== signature) {
            if (mesh) {
                runtime.scene.remove(mesh);
                disposeObject3D(mesh);
                runtime.modelAssets.delete(object.id);
            }
            mesh = buildObject3D(object);
            runtime.meshes.set(object.id, mesh);
            runtime.signatures.set(object.id, signature);
            runtime.scene.add(mesh);
        }
        if (object.kind === "model") void loadModelInto(runtime, object, onModelLoadError);
        if (!(runtime.transform.dragging && runtime.transform.object === mesh)) {
            applyDynamic(mesh, object, editable && selected.has(object.id));
        }
    }
    // 失效收口：scene/selection/editable 变化与离屏恢复都经此同步，统一补画一帧。
    runtime.scheduler.invalidate();
}

export const DirectorViewport = forwardRef<DirectorViewportHandle, DirectorViewportProps>(function DirectorViewport({ scene, editable, followCamera, transformMode, selectedObjectIds, onSelectObject, onCommitScene, showThirds = false, onModelLoadError, suspended = false, maxPixelRatio = 2 }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const runtimeRef = useRef<Runtime | null>(null);
    const latestRef = useRef({ scene, editable, followCamera, selectedObjectIds, onSelectObject, onCommitScene, onModelLoadError, suspended, maxPixelRatio });
    latestRef.current = { scene, editable, followCamera, selectedObjectIds, onSelectObject, onCommitScene, onModelLoadError, suspended, maxPixelRatio };

    useImperativeHandle(ref, () => ({
        capture: async (width, height, cameraId) => {
            const runtime = runtimeRef.current;
            if (!runtime) return null;
            const { renderer, scene: glScene, editorCamera, shotCamera } = runtime;
            const current = latestRef.current.scene;
            const shot = (cameraId ? current.cameras.find((camera) => camera.id === cameraId) : null) ?? getActiveCamera(current);
            const camera = shot ? shotCamera : editorCamera;
            if (shot) {
                const resolved = resolveDirectorCamera(current, shot);
                shotCamera.position.set(...resolved.position);
                shotCamera.lookAt(...resolved.target);
                shotCamera.fov = resolved.fov;
            }
            // 编辑标记与变换手柄不入图。截图显式 render 后 toBlob，不依赖按需渲染循环；
            // 期间挂起调度，防普通帧在 await 期间改掉画布尺寸/内容。
            const restoreEditorOnly = hideEditorOnly(runtime);
            const previous = new THREE.Vector2();
            renderer.getSize(previous);
            const previousAspect = camera.aspect;
            runtime.offscreen = true;
            applySchedulerSuspended(runtime, latestRef.current.suspended);
            try {
                renderer.setSize(width, height, false);
                camera.aspect = width / height;
                camera.updateProjectionMatrix();
                renderer.render(glScene, camera);
                return await new Promise<Blob | null>((resolve) => renderer.domElement.toBlob(resolve, "image/png"));
            } finally {
                renderer.setSize(previous.x, previous.y, false);
                camera.aspect = previousAspect;
                camera.updateProjectionMatrix();
                restoreEditorOnly();
                runtime.offscreen = false;
                applySchedulerSuspended(runtime, latestRef.current.suspended);
                // 恢复尺寸后画布内容已失效，补画一帧（卡片暂停中则 dirty 保留、恢复时补）。
                runtime.scheduler.invalidate();
            }
        },
        getEditorView: () => {
            const runtime = runtimeRef.current;
            if (!runtime) return null;
            const { editorCamera, orbit } = runtime;
            return {
                position: [editorCamera.position.x, editorCamera.position.y, editorCamera.position.z],
                target: [orbit.target.x, orbit.target.y, orbit.target.z],
                fov: editorCamera.fov,
            };
        },
        resetView: () => {
            const runtime = runtimeRef.current;
            if (!runtime) return;
            runtime.editorCamera.position.set(...EDITOR_VIEW_HOME.position);
            runtime.editorCamera.fov = EDITOR_VIEW_HOME.fov;
            runtime.editorCamera.updateProjectionMatrix();
            runtime.orbit.target.set(...EDITOR_VIEW_HOME.target);
            runtime.orbit.update();
            runtime.scheduler.invalidate();
        },
        drawAnimationFrame: (timeSec, width, height) => {
            const runtime = runtimeRef.current;
            if (!runtime) return null;
            const animated = applyAnimationAt(latestRef.current.scene, timeSec);
            const shot = getActiveCamera(animated);
            if (!shot) return null;
            // 导出期间挂起按需渲染：captureStream 按 fps 采样画布，普通帧（未动画场景）
            // 串进去会污染成片；finishOffscreen 恢复并补画。
            runtime.offscreen = true;
            applySchedulerSuspended(runtime, latestRef.current.suspended);
            syncSceneObjects(runtime, animated, false, [], latestRef.current.onModelLoadError);
            hideEditorOnly(runtime);
            const { renderer, scene: glScene, shotCamera } = runtime;
            const resolved = resolveDirectorCamera(animated, shot);
            renderer.setSize(width, height, false);
            shotCamera.aspect = width / height;
            shotCamera.position.set(...resolved.position);
            shotCamera.lookAt(...resolved.target);
            shotCamera.fov = resolved.fov;
            shotCamera.updateProjectionMatrix();
            renderer.render(glScene, shotCamera);
            return renderer.domElement;
        },
        finishOffscreen: () => {
            const runtime = runtimeRef.current;
            if (!runtime) return;
            const { width, height } = runtime.containerSize;
            runtime.renderer.setSize(width, height, false);
            runtime.editorCamera.aspect = width / height;
            runtime.editorCamera.updateProjectionMatrix();
            runtime.shotCamera.aspect = width / height;
            runtime.shotCamera.updateProjectionMatrix();
            runtime.transform.getHelper().visible = true;
            if (runtime.trajectory) runtime.trajectory.visible = true;
            const latest = latestRef.current;
            syncSceneObjects(runtime, latest.scene, latest.editable, latest.selectedObjectIds, latest.onModelLoadError);
            runtime.offscreen = false;
            applySchedulerSuspended(runtime, latest.suspended);
            // 恢复视口尺寸 + 当前场景后补画一帧，画面回到导出前状态。
            runtime.scheduler.invalidate();
        },
        capturePass: async (pass, width, height, timeSec) => {
            const runtime = runtimeRef.current;
            if (!runtime) return null;
            const state = timeSec === undefined ? latestRef.current.scene : applyAnimationAt(latestRef.current.scene, timeSec);
            const shot = getActiveCamera(state);
            runtime.offscreen = true;
            applySchedulerSuspended(runtime, latestRef.current.suspended);
            let restoreEditorOnly: (() => void) | null = null;
            try {
                syncSceneObjects(runtime, state, false, [], latestRef.current.onModelLoadError);
                const camera = shot ? runtime.shotCamera : runtime.editorCamera;
                if (shot) {
                    const resolved = resolveDirectorCamera(state, shot);
                    runtime.shotCamera.position.set(...resolved.position);
                    runtime.shotCamera.lookAt(...resolved.target);
                    runtime.shotCamera.fov = resolved.fov;
                }
                restoreEditorOnly = hideEditorOnly(runtime);
                return await renderDirectorPass({ renderer: runtime.renderer, scene: runtime.scene, camera }, pass, width, height);
            } finally {
                restoreEditorOnly?.();
                const latest = latestRef.current;
                syncSceneObjects(runtime, latest.scene, latest.editable, latest.selectedObjectIds, latest.onModelLoadError);
                runtime.offscreen = false;
                applySchedulerSuspended(runtime, latest.suspended);
                // 通道渲染改过尺寸/材质，恢复后补画一帧。
                runtime.scheduler.invalidate();
            }
        },
        setTrajectory: (points) => {
            const runtime = runtimeRef.current;
            if (!runtime) return;
            if (runtime.trajectory) {
                runtime.scene.remove(runtime.trajectory);
                runtime.trajectory.geometry.dispose();
                (runtime.trajectory.material as THREE.Material).dispose();
                runtime.trajectory = null;
            }
            if (points && points.length >= 2) {
                const geometry = new THREE.BufferGeometry().setFromPoints(points.map((point) => new THREE.Vector3(...point)));
                runtime.trajectory = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: "#22d3ee" }));
                runtime.scene.add(runtime.trajectory);
            }
            runtime.scheduler.invalidate();
        },
    }));

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        // preserveDrawingBuffer 保持不动：截图路径显式 render 后同任务 toBlob，关它属另一批 A/B。
        const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(directorPixelRatio(window.devicePixelRatio, latestRef.current.maxPixelRatio));
        container.appendChild(renderer.domElement);

        const glScene = new THREE.Scene();
        glScene.background = new THREE.Color(VIEWPORT_BACKGROUND);
        glScene.add(new THREE.HemisphereLight("#fff6e8", "#3a352f", 1.05));
        const keyLight = new THREE.DirectionalLight("#ffffff", 1.5);
        keyLight.position.set(6, 10, 4);
        glScene.add(keyLight);
        const ground = new THREE.Mesh(new THREE.CircleGeometry(24, 48), new THREE.MeshStandardMaterial({ color: "#262019", roughness: 1 }));
        ground.rotation.x = -Math.PI / 2;
        glScene.add(ground);
        glScene.add(new THREE.GridHelper(48, 48, "#57534e", "#33302b"));

        const editorCamera = new THREE.PerspectiveCamera(EDITOR_VIEW_HOME.fov, 1, 0.1, 300);
        editorCamera.position.set(...EDITOR_VIEW_HOME.position);
        const shotCamera = new THREE.PerspectiveCamera(40, 1, 0.1, 300);
        const orbit = new OrbitControls(editorCamera, renderer.domElement);
        orbit.target.set(...EDITOR_VIEW_HOME.target);
        orbit.enabled = !latestRef.current.followCamera;

        const transform = new TransformControls(editorCamera, renderer.domElement);
        glScene.add(transform.getHelper());

        // 按需渲染：无常驻 rAF 循环，失效点（syncSceneObjects/resize/controls change/
        // 异步加载回调/离屏恢复）invalidate 后才画一帧，静态场景 WebGL 开销 ≈0。
        const scheduler = createDirectorRenderScheduler({
            requestFrame: (callback) => requestAnimationFrame(callback),
            cancelFrame: (id) => cancelAnimationFrame(id),
            render: () => {
                const latest = latestRef.current;
                const shot = getActiveCamera(latest.scene);
                if (shot) {
                    const resolved = resolveDirectorCamera(latest.scene, shot);
                    shotCamera.position.set(...resolved.position);
                    shotCamera.lookAt(...resolved.target);
                    if (shotCamera.fov !== resolved.fov) {
                        shotCamera.fov = resolved.fov;
                        shotCamera.updateProjectionMatrix();
                    }
                }
                renderer.render(glScene, latest.followCamera && shot ? shotCamera : editorCamera);
            },
        });
        const onControlsChange = () => scheduler.invalidate();
        orbit.addEventListener("change", onControlsChange);
        transform.addEventListener("change", onControlsChange);
        transform.addEventListener("dragging-changed", (event) => {
            orbit.enabled = !(event as unknown as { value: boolean }).value && !latestRef.current.followCamera;
            scheduler.invalidate();
        });
        transform.addEventListener("mouseUp", () => {
            const runtime = runtimeRef.current;
            // 松手提交走 scene 变化再同步补画；锁定等不提交分支也要恢复手柄态画面。
            scheduler.invalidate();
            const target = transform.object;
            if (!runtime || !target) return;
            const id = target.userData.objectId as string | undefined;
            if (!id) return;
            const current = latestRef.current.scene;
            const object = current.objects.find((item) => item.id === id);
            if (!object || object.locked) return;
            const euler = new THREE.Euler().setFromQuaternion(target.quaternion, "YXZ");
            // 位置经 moveDirectorObject 落账（地面吸附钳制 + 跟随机位同步平移）。
            let next = moveDirectorObject(current, id, [target.position.x, target.position.y, target.position.z]);
            next = {
                ...next,
                objects: next.objects.map((item) => (item.id === id ? { ...item, rotationY: euler.y, scale: [Math.abs(target.scale.x) || 1, Math.abs(target.scale.y) || 1, Math.abs(target.scale.z) || 1] as DirectorVec3 } : item)),
            };
            latestRef.current.onCommitScene(next);
        });

        const runtime: Runtime = { renderer, scene: glScene, editorCamera, shotCamera, orbit, transform, meshes: new Map(), signatures: new Map(), panoMesh: null, panoUrl: null, scheduler, offscreen: false, pixelRatioCap: latestRef.current.maxPixelRatio, modelAssets: new Map(), trajectory: null, containerSize: { width: 1, height: 1 } };
        runtimeRef.current = runtime;
        applySchedulerSuspended(runtime, latestRef.current.suspended);

        const resize = () => {
            const width = container.clientWidth || 1;
            const height = container.clientHeight || 1;
            // 尺寸未变不 setSize（同值赋值也会清画布缓冲）也不补画；离屏改尺寸由离屏路径自恢复。
            if (runtime.containerSize.width === width && runtime.containerSize.height === height) return;
            runtime.containerSize = { width, height };
            if (!runtime.offscreen) renderer.setSize(width, height, false);
            editorCamera.aspect = width / height;
            editorCamera.updateProjectionMatrix();
            shotCamera.aspect = width / height;
            shotCamera.updateProjectionMatrix();
            scheduler.invalidate();
        };
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(container);

        // 不可见暂停兜底：节点移出屏幕（仍在画布剔除边距内未卸载）或标签页隐藏时
        // 不排帧，dirty 保留；重新可见补画一帧（移回视口/切回标签画面即恢复）。
        let intersecting = true;
        let visibleNow = true;
        const applyVisible = () => {
            const next = intersecting && !document.hidden;
            if (next === visibleNow) return;
            visibleNow = next;
            scheduler.setVisible(next);
            if (next) scheduler.invalidate();
        };
        const intersectionObserver =
            typeof IntersectionObserver !== "undefined"
                ? new IntersectionObserver((entries) => {
                      intersecting = entries[entries.length - 1]?.isIntersecting ?? true;
                      applyVisible();
                  })
                : null;
        intersectionObserver?.observe(container);
        document.addEventListener("visibilitychange", applyVisible);
        applyVisible();

        let downAt: { x: number; y: number } | null = null;
        const onPointerDown = (event: PointerEvent) => {
            downAt = { x: event.clientX, y: event.clientY };
        };
        const onPointerUp = (event: PointerEvent) => {
            const latest = latestRef.current;
            if (!downAt || !latest.editable || latest.followCamera) return;
            const moved = Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y);
            downAt = null;
            if (moved > 5) return;
            const rect = renderer.domElement.getBoundingClientRect();
            const pointer = new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
            const raycaster = new THREE.Raycaster();
            raycaster.setFromCamera(pointer, editorCamera);
            // 锁定/隐藏物体视口不可选：命中后逐个过滤，取第一个可选者。
            const byId = new Map(latest.scene.objects.map((object) => [object.id, object]));
            const hits = raycaster.intersectObjects([...runtime.meshes.values()], true);
            const hit = hits.find((entry) => {
                const object = byId.get(entry.object.userData.objectId as string);
                return object && object.visible && !object.locked;
            });
            latest.onSelectObject((hit?.object.userData.objectId as string | undefined) ?? null, event.shiftKey);
        };
        renderer.domElement.addEventListener("pointerdown", onPointerDown);
        renderer.domElement.addEventListener("pointerup", onPointerUp);

        return () => {
            scheduler.dispose();
            observer.disconnect();
            intersectionObserver?.disconnect();
            document.removeEventListener("visibilitychange", applyVisible);
            orbit.removeEventListener("change", onControlsChange);
            transform.removeEventListener("change", onControlsChange);
            renderer.domElement.removeEventListener("pointerdown", onPointerDown);
            renderer.domElement.removeEventListener("pointerup", onPointerUp);
            transform.detach();
            transform.dispose();
            orbit.dispose();
            if (runtime.trajectory) {
                runtime.scene.remove(runtime.trajectory);
                runtime.trajectory.geometry.dispose();
                (runtime.trajectory.material as THREE.Material).dispose();
            }
            for (const mesh of runtime.meshes.values()) disposeObject3D(mesh);
            if (runtime.panoMesh) disposeObject3D(runtime.panoMesh);
            renderer.dispose();
            container.removeChild(renderer.domElement);
            runtimeRef.current = null;
        };
    }, []);

    // 物体集合同步：签名变化重建，其余动态对齐（与离屏帧共用 syncSceneObjects）。
    useEffect(() => {
        const runtime = runtimeRef.current;
        if (!runtime) return;
        syncSceneObjects(runtime, scene, editable, selectedObjectIds, onModelLoadError);
    }, [scene, editable, selectedObjectIds, onModelLoadError]);

    // 全景背景：BackSide 球体贴图 + 天空色。远程图需源站允许 CORS，否则只显示天空色。
    useEffect(() => {
        const runtime = runtimeRef.current;
        if (!runtime) return;
        const panorama = scene.panorama;
        runtime.scene.background = new THREE.Color(panorama?.skyColor ?? VIEWPORT_BACKGROUND);
        if (!panorama) {
            if (runtime.panoMesh) runtime.panoMesh.visible = false;
            runtime.scheduler.invalidate();
            return;
        }
        if (!runtime.panoMesh) {
            const material = new THREE.MeshBasicMaterial({ side: THREE.BackSide, depthWrite: false });
            runtime.panoMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24), material);
            runtime.panoMesh.renderOrder = -1;
            runtime.scene.add(runtime.panoMesh);
        }
        const mesh = runtime.panoMesh;
        mesh.visible = true;
        mesh.scale.set(-panorama.radius, panorama.radius, panorama.radius);
        mesh.rotation.y = panorama.rotationY;
        const material = mesh.material as THREE.MeshBasicMaterial;
        material.color.set(panorama.skyColor);
        if (runtime.panoUrl !== panorama.imageUrl) {
            runtime.panoUrl = panorama.imageUrl;
            if (material.map) {
                material.map.dispose();
                material.map = null;
                material.needsUpdate = true;
            }
            if (panorama.imageUrl) {
                const url = panorama.imageUrl;
                new THREE.TextureLoader().load(
                    url,
                    (texture) => {
                        if (runtime.panoUrl !== url || !runtime.panoMesh) {
                            texture.dispose();
                            return;
                        }
                        texture.colorSpace = THREE.SRGBColorSpace;
                        const current = runtime.panoMesh.material as THREE.MeshBasicMaterial;
                        current.map = texture;
                        current.color.set("#ffffff");
                        current.needsUpdate = true;
                        // 全景贴图异步加载完成：静态卡片也要出现全景，补画一帧。
                        runtime.scheduler.invalidate();
                    },
                    undefined,
                    () => {
                        // 加载失败（CORS/404）保留天空色，不静默假装成功：编辑器侧有图源提示。
                        runtime.scheduler.invalidate();
                    },
                );
            }
        }
        runtime.scheduler.invalidate();
    }, [scene.panorama]);

    // 变换手柄挂主选物体；锁定/隐藏不挂。
    useEffect(() => {
        const runtime = runtimeRef.current;
        if (!runtime) return;
        const primaryId = selectedObjectIds[selectedObjectIds.length - 1];
        const object = scene.objects.find((item) => item.id === primaryId);
        const mesh = editable && !followCamera && object && !object.locked && object.visible ? runtime.meshes.get(object.id) : undefined;
        if (mesh) {
            runtime.transform.attach(mesh);
            runtime.transform.setMode(transformMode);
        } else {
            runtime.transform.detach();
        }
        runtime.scheduler.invalidate();
    }, [editable, followCamera, selectedObjectIds, transformMode, scene.objects]);

    // 机位模式切换（自由/机位/动画预览）：轨道开关跟随 + 补画切换后的机位画面。
    useEffect(() => {
        const runtime = runtimeRef.current;
        if (!runtime) return;
        runtime.orbit.enabled = !followCamera && !(runtime.transform.dragging ?? false);
        runtime.scheduler.invalidate();
    }, [followCamera]);

    // 外部暂停（编辑器打开时卡片视口）：暂停期间 dirty 保留，关闭编辑器恢复并补画。
    useEffect(() => {
        const runtime = runtimeRef.current;
        if (!runtime) return;
        applySchedulerSuspended(runtime, suspended);
        if (!suspended) runtime.scheduler.invalidate();
    }, [suspended]);

    // 像素比上限变化（卡片 1.5 / 编辑器 2）：setPixelRatio 后须 setSize 才重分配缓冲。
    useEffect(() => {
        const runtime = runtimeRef.current;
        if (!runtime || runtime.pixelRatioCap === maxPixelRatio) return;
        runtime.pixelRatioCap = maxPixelRatio;
        runtime.renderer.setPixelRatio(directorPixelRatio(window.devicePixelRatio, maxPixelRatio));
        if (!runtime.offscreen) runtime.renderer.setSize(runtime.containerSize.width, runtime.containerSize.height, false);
        runtime.scheduler.invalidate();
    }, [maxPixelRatio]);

    return (
        <div className="relative h-full w-full">
            <div ref={containerRef} className="h-full w-full overflow-hidden [&>canvas]:block [&>canvas]:h-full [&>canvas]:w-full" />
            {showThirds ? (
                <div className="pointer-events-none absolute inset-0" aria-hidden>
                    <div className="absolute top-0 bottom-0 w-px bg-white/35" style={{ left: "33.333%" }} />
                    <div className="absolute top-0 bottom-0 w-px bg-white/35" style={{ left: "66.666%" }} />
                    <div className="absolute right-0 left-0 h-px bg-white/35" style={{ top: "33.333%" }} />
                    <div className="absolute right-0 left-0 h-px bg-white/35" style={{ top: "66.666%" }} />
                </div>
            ) : null}
        </div>
    );
});
