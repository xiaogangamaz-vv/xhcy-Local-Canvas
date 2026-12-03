import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";

import { getActiveCamera, type DirectorSceneObject, type DirectorSceneState, type DirectorVec3 } from "@/lib/canvas/director3d/scene";

export type DirectorTransformMode = "translate" | "rotate" | "scale";

export type DirectorEditorView = { position: DirectorVec3; target: DirectorVec3; fov: number };

export type DirectorViewportHandle = {
    /** 以指定像素尺寸渲染当前机位（无机位时为自由视角）并导出 PNG。 */
    capture: (width: number, height: number) => Promise<Blob | null>;
    /** 读自由视角相机的当前位置/目标/视场角，供「从当前视角更新机位」。 */
    getEditorView: () => DirectorEditorView | null;
};

type DirectorViewportProps = {
    scene: DirectorSceneState;
    /** true 时可点选物体并显示变换手柄（编辑器内）；节点面预览传 false。 */
    editable: boolean;
    /** true 时从当前机位出图（摆位预览）；false 为自由轨道视角。 */
    followCamera: boolean;
    transformMode: DirectorTransformMode;
    selectedObjectId: string | null;
    onSelectObject: (id: string | null) => void;
    /** 变换手柄松手时提交一次（不在拖动中逐帧写状态）。 */
    onCommitScene: (scene: DirectorSceneState) => void;
};

type Runtime = {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    editorCamera: THREE.PerspectiveCamera;
    shotCamera: THREE.PerspectiveCamera;
    orbit: OrbitControls;
    transform: TransformControls;
    meshes: Map<string, THREE.Object3D>;
    raf: number;
};

const VIEWPORT_BACKGROUND = "#171512";

function buildObject3D(object: DirectorSceneObject): THREE.Object3D {
    const material = new THREE.MeshStandardMaterial({ color: object.color, roughness: 0.75, metalness: 0.05 });
    let root: THREE.Object3D;
    if (object.kind === "character") {
        // 站位替身：胶囊身体 + 球形头，总高约 1.8m，原点在脚底。
        const group = new THREE.Group();
        const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.8, 6, 14), material);
        body.position.y = 0.82;
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.21, 20, 14), material);
        head.position.y = 1.62;
        group.add(body, head);
        root = group;
    } else {
        const geometry =
            object.kind === "box"
                ? new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
                : object.kind === "cylinder"
                  ? new THREE.CylinderGeometry(0.5, 0.5, 1, 24).translate(0, 0.5, 0)
                  : new THREE.SphereGeometry(0.5, 24, 16).translate(0, 0.5, 0);
        root = new THREE.Mesh(geometry, material);
    }
    root.traverse((child) => (child.userData.objectId = object.id));
    return root;
}

function applyObjectTransform(target: THREE.Object3D, object: DirectorSceneObject) {
    target.position.set(...object.position);
    target.rotation.set(0, object.rotationY, 0);
    target.scale.set(...object.scale);
}

function setSelectedHighlight(root: THREE.Object3D, selected: boolean) {
    root.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (mesh.isMesh) (mesh.material as THREE.MeshStandardMaterial).emissive.set(selected ? "#333333" : "#000000");
    });
}

export const DirectorViewport = forwardRef<DirectorViewportHandle, DirectorViewportProps>(function DirectorViewport(
    { scene, editable, followCamera, transformMode, selectedObjectId, onSelectObject, onCommitScene },
    ref,
) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const runtimeRef = useRef<Runtime | null>(null);
    // 渲染循环/事件回调读最新 props，用 ref 镜像避免反复重建 WebGL 运行时。
    const latestRef = useRef({ scene, editable, followCamera, selectedObjectId, onSelectObject, onCommitScene });
    latestRef.current = { scene, editable, followCamera, selectedObjectId, onSelectObject, onCommitScene };

    useImperativeHandle(ref, () => ({
        capture: async (width, height) => {
            const runtime = runtimeRef.current;
            if (!runtime) return null;
            const { renderer, scene: glScene, editorCamera, shotCamera } = runtime;
            // 截图恒从当前机位出图（导演台的构图口径）；没有机位时退回自由视角。
            const shot = getActiveCamera(latestRef.current.scene);
            const camera = shot ? shotCamera : editorCamera;
            const previous = new THREE.Vector2();
            renderer.getSize(previous);
            const previousAspect = camera.aspect;
            renderer.setSize(width, height, false);
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
            renderer.render(glScene, camera);
            const blob = await new Promise<Blob | null>((resolve) => renderer.domElement.toBlob(resolve, "image/png"));
            renderer.setSize(previous.x, previous.y, false);
            camera.aspect = previousAspect;
            camera.updateProjectionMatrix();
            return blob;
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
    }));

    // 运行时初始化（只建一次）。
    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        container.appendChild(renderer.domElement);

        const glScene = new THREE.Scene();
        glScene.background = new THREE.Color(VIEWPORT_BACKGROUND);
        glScene.add(new THREE.HemisphereLight("#fff6e8", "#3a352f", 1.15));
        const keyLight = new THREE.DirectionalLight("#ffffff", 1.6);
        keyLight.position.set(6, 10, 4);
        glScene.add(keyLight);
        const ground = new THREE.Mesh(new THREE.CircleGeometry(24, 48), new THREE.MeshStandardMaterial({ color: "#262019", roughness: 1 }));
        ground.rotation.x = -Math.PI / 2;
        glScene.add(ground);
        glScene.add(new THREE.GridHelper(48, 48, "#57534e", "#33302b"));

        const editorCamera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
        editorCamera.position.set(5, 3.5, 7);
        const shotCamera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
        const orbit = new OrbitControls(editorCamera, renderer.domElement);
        orbit.target.set(0, 1, 0);

        const transform = new TransformControls(editorCamera, renderer.domElement);
        glScene.add(transform.getHelper());
        transform.addEventListener("dragging-changed", (event) => {
            orbit.enabled = !(event as unknown as { value: boolean }).value;
        });
        transform.addEventListener("mouseUp", () => {
            const runtime = runtimeRef.current;
            const target = transform.object;
            if (!runtime || !target) return;
            const id = target.userData.objectId as string | undefined;
            if (!id) return;
            const euler = new THREE.Euler().setFromQuaternion(target.quaternion, "YXZ");
            const current = latestRef.current.scene;
            const objects = current.objects.map((object) =>
                object.id === id
                    ? {
                          ...object,
                          position: [target.position.x, target.position.y, target.position.z] as DirectorVec3,
                          rotationY: euler.y,
                          scale: [target.scale.x, target.scale.y, target.scale.z] as DirectorVec3,
                      }
                    : object,
            );
            latestRef.current.onCommitScene({ ...current, objects });
        });

        const runtime: Runtime = { renderer, scene: glScene, editorCamera, shotCamera, orbit, transform, meshes: new Map(), raf: 0 };
        runtimeRef.current = runtime;

        const resize = () => {
            const width = container.clientWidth || 1;
            const height = container.clientHeight || 1;
            renderer.setSize(width, height, false);
            editorCamera.aspect = width / height;
            editorCamera.updateProjectionMatrix();
            shotCamera.aspect = width / height;
            shotCamera.updateProjectionMatrix();
        };
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(container);

        // 点选：按下/抬起位移很小才算点击，避免与轨道拖动混淆。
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
            const hits = raycaster.intersectObjects([...runtime.meshes.values()], true);
            latest.onSelectObject((hits[0]?.object.userData.objectId as string | undefined) ?? null);
        };
        renderer.domElement.addEventListener("pointerdown", onPointerDown);
        renderer.domElement.addEventListener("pointerup", onPointerUp);

        const loop = () => {
            runtime.raf = requestAnimationFrame(loop);
            const latest = latestRef.current;
            const shot = getActiveCamera(latest.scene);
            if (shot) {
                shotCamera.position.set(...shot.position);
                shotCamera.lookAt(...shot.target);
                if (shotCamera.fov !== shot.fov) {
                    shotCamera.fov = shot.fov;
                    shotCamera.updateProjectionMatrix();
                }
            }
            orbit.enabled = !latest.followCamera && !(transform.dragging ?? false);
            renderer.render(glScene, latest.followCamera && shot ? shotCamera : editorCamera);
        };
        loop();

        return () => {
            cancelAnimationFrame(runtime.raf);
            observer.disconnect();
            renderer.domElement.removeEventListener("pointerdown", onPointerDown);
            renderer.domElement.removeEventListener("pointerup", onPointerUp);
            transform.detach();
            transform.dispose();
            orbit.dispose();
            for (const mesh of runtime.meshes.values()) {
                mesh.traverse((child) => {
                    const item = child as THREE.Mesh;
                    if (item.isMesh) {
                        item.geometry.dispose();
                        (item.material as THREE.Material).dispose();
                    }
                });
            }
            renderer.dispose();
            container.removeChild(renderer.domElement);
            runtimeRef.current = null;
        };
    }, []);

    // 物体集合与变换同步进 three 场景。
    useEffect(() => {
        const runtime = runtimeRef.current;
        if (!runtime) return;
        const alive = new Set(scene.objects.map((object) => object.id));
        for (const [id, mesh] of runtime.meshes) {
            if (!alive.has(id)) {
                runtime.scene.remove(mesh);
                runtime.meshes.delete(id);
            }
        }
        for (const object of scene.objects) {
            let mesh = runtime.meshes.get(object.id);
            if (!mesh) {
                mesh = buildObject3D(object);
                runtime.meshes.set(object.id, mesh);
                runtime.scene.add(mesh);
            }
            if (!(runtime.transform.dragging && runtime.transform.object === mesh)) applyObjectTransform(mesh, object);
            mesh.traverse((child) => {
                const item = child as THREE.Mesh;
                if (item.isMesh) (item.material as THREE.MeshStandardMaterial).color.set(object.color);
            });
            setSelectedHighlight(mesh, editable && object.id === selectedObjectId);
        }
    }, [scene.objects, editable, selectedObjectId]);

    // 变换手柄的挂载与模式。
    useEffect(() => {
        const runtime = runtimeRef.current;
        if (!runtime) return;
        const mesh = editable && !followCamera && selectedObjectId ? runtime.meshes.get(selectedObjectId) : undefined;
        if (mesh) {
            runtime.transform.attach(mesh);
            runtime.transform.setMode(transformMode);
        } else {
            runtime.transform.detach();
        }
    }, [editable, followCamera, selectedObjectId, transformMode, scene.objects]);

    return <div ref={containerRef} className="h-full w-full overflow-hidden [&>canvas]:block [&>canvas]:h-full [&>canvas]:w-full" />;
});
