import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, InputNumber, Modal, Segmented } from "antd";
import { Box, Camera, Circle, Cylinder, ImageDown, Move3d, Rotate3d, Scale3d, Trash2, User } from "lucide-react";

import {
    createDirectorCamera,
    createDirectorObject,
    getActiveCamera,
    type DirectorCameraShot,
    type DirectorObjectKind,
    type DirectorSceneObject,
    type DirectorSceneState,
    type DirectorVec3,
} from "@/lib/canvas/director3d/scene";
import { DirectorViewport, type DirectorTransformMode, type DirectorViewportHandle } from "./director3d-viewport";

type DirectorEditorProps = {
    open: boolean;
    scene: DirectorSceneState;
    onSceneChange: (scene: DirectorSceneState) => void;
    onClose: () => void;
    /** 截图按钮：把当前机位视角的 PNG 交给上层落画布。 */
    onCaptureBlob: (blob: Blob) => Promise<void>;
};

const KIND_ICONS: Record<DirectorObjectKind, typeof Box> = { box: Box, cylinder: Cylinder, sphere: Circle, character: User };

function Vec3Fields({ label, value, step = 0.1, onChange }: { label: string; value: DirectorVec3; step?: number; onChange: (value: DirectorVec3) => void }) {
    return (
        <div>
            <div className="mb-1 text-[11px] opacity-60">{label}</div>
            <div className="flex gap-1">
                {(["X", "Y", "Z"] as const).map((axis, index) => (
                    <InputNumber
                        key={axis}
                        size="small"
                        value={value[index]}
                        step={step}
                        precision={2}
                        onChange={(next) => {
                            const copy: DirectorVec3 = [...value];
                            copy[index] = typeof next === "number" ? next : 0;
                            onChange(copy);
                        }}
                        addonBefore={axis}
                        className="w-full"
                    />
                ))}
            </div>
        </div>
    );
}

export function DirectorEditor({ open, scene, onSceneChange, onClose, onCaptureBlob }: DirectorEditorProps) {
    const { t } = useTranslation();
    const viewportRef = useRef<DirectorViewportHandle | null>(null);
    const [viewMode, setViewMode] = useState<"free" | "camera">("free");
    const [transformMode, setTransformMode] = useState<DirectorTransformMode>("translate");
    const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
    const [editingCameraId, setEditingCameraId] = useState<string | null>(null);
    const [capturing, setCapturing] = useState(false);

    const selectedObject = scene.objects.find((object) => object.id === selectedObjectId) ?? null;
    const editingCamera = scene.cameras.find((camera) => camera.id === editingCameraId) ?? null;
    const activeCamera = getActiveCamera(scene);

    const patchObject = (id: string, patch: Partial<DirectorSceneObject>) =>
        onSceneChange({ ...scene, objects: scene.objects.map((object) => (object.id === id ? { ...object, ...patch } : object)) });
    const patchCamera = (id: string, patch: Partial<DirectorCameraShot>) =>
        onSceneChange({ ...scene, cameras: scene.cameras.map((camera) => (camera.id === id ? { ...camera, ...patch } : camera)) });

    const addObject = (kind: DirectorObjectKind) => {
        const count = scene.objects.filter((object) => object.kind === kind).length;
        const object = createDirectorObject(kind, `${t(`canvas.director3d.kinds.${kind}`)}${count + 1}`, [scene.objects.length * 0.4, 0, 0]);
        onSceneChange({ ...scene, objects: [...scene.objects, object] });
        setSelectedObjectId(object.id);
    };

    const addCamera = () => {
        const view = viewportRef.current?.getEditorView();
        const camera = createDirectorCamera(
            `${t("canvas.director3d.cameraName")}${scene.cameras.length + 1}`,
            view?.position ?? [4, 2.5, 6],
            view?.target ?? [0, 1, 0],
            view?.fov ?? 40,
        );
        onSceneChange({ ...scene, cameras: [...scene.cameras, camera], activeCameraId: camera.id });
        setEditingCameraId(camera.id);
    };

    const capture = async () => {
        setCapturing(true);
        try {
            const blob = await viewportRef.current?.capture(1280, 720);
            if (blob) await onCaptureBlob(blob);
        } finally {
            setCapturing(false);
        }
    };

    return (
        <Modal open={open} onCancel={onClose} footer={null} width={1160} title={t("canvas.director3d.editorTitle")} destroyOnHidden>
            <div className="mb-3 flex flex-wrap items-center gap-2">
                <Segmented
                    value={viewMode}
                    onChange={(value) => setViewMode(value as "free" | "camera")}
                    options={[
                        { value: "free", label: t("canvas.director3d.freeView") },
                        { value: "camera", label: t("canvas.director3d.cameraView") },
                    ]}
                />
                <Segmented
                    value={transformMode}
                    onChange={(value) => setTransformMode(value as DirectorTransformMode)}
                    disabled={viewMode === "camera"}
                    options={[
                        { value: "translate", icon: <Move3d className="size-3.5" />, label: t("canvas.director3d.move") },
                        { value: "rotate", icon: <Rotate3d className="size-3.5" />, label: t("canvas.director3d.rotate") },
                        { value: "scale", icon: <Scale3d className="size-3.5" />, label: t("canvas.director3d.scale") },
                    ]}
                />
                <span className="mx-1 h-4 w-px bg-black/10 dark:bg-white/10" />
                {(Object.keys(KIND_ICONS) as DirectorObjectKind[]).map((kind) => {
                    const Icon = KIND_ICONS[kind];
                    return (
                        <Button key={kind} size="small" icon={<Icon className="size-3.5" />} onClick={() => addObject(kind)}>
                            {t(`canvas.director3d.kinds.${kind}`)}
                        </Button>
                    );
                })}
                <Button size="small" icon={<Camera className="size-3.5" />} onClick={addCamera}>
                    {t("canvas.director3d.addCamera")}
                </Button>
                <span className="flex-1" />
                <Button size="small" type="primary" icon={<ImageDown className="size-3.5" />} loading={capturing} onClick={() => void capture()}>
                    {t("canvas.director3d.captureToCanvas")}
                </Button>
            </div>
            <div className="flex gap-3">
                <div className="flex w-44 shrink-0 flex-col gap-3 overflow-y-auto" style={{ maxHeight: 520 }}>
                    <div>
                        <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.objects")}</div>
                        <div className="flex flex-col gap-1">
                            {scene.objects.map((object) => {
                                const Icon = KIND_ICONS[object.kind];
                                return (
                                    <div
                                        key={object.id}
                                        className={`flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10 ${object.id === selectedObjectId ? "bg-black/5 dark:bg-white/10" : ""}`}
                                        onClick={() => setSelectedObjectId(object.id)}
                                    >
                                        <span className="size-2.5 shrink-0 rounded-sm" style={{ background: object.color }} />
                                        <span className="min-w-0 flex-1 truncate">{object.name}</span>
                                        <Icon className="size-3.5 shrink-0 opacity-50" />
                                        <button
                                            type="button"
                                            className="shrink-0 opacity-50 transition hover:opacity-100"
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                onSceneChange({ ...scene, objects: scene.objects.filter((item) => item.id !== object.id) });
                                                if (selectedObjectId === object.id) setSelectedObjectId(null);
                                            }}
                                        >
                                            <Trash2 className="size-3.5" />
                                        </button>
                                    </div>
                                );
                            })}
                            {scene.objects.length === 0 ? <div className="px-2 py-1 text-xs opacity-50">{t("canvas.director3d.noObjects")}</div> : null}
                        </div>
                    </div>
                    <div>
                        <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.cameras")}</div>
                        <div className="flex flex-col gap-1">
                            {scene.cameras.map((camera) => (
                                <div
                                    key={camera.id}
                                    className={`flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10 ${camera.id === editingCameraId ? "bg-black/5 dark:bg-white/10" : ""}`}
                                    onClick={() => setEditingCameraId(camera.id)}
                                >
                                    <Camera className="size-3.5 shrink-0 opacity-50" />
                                    <span className="min-w-0 flex-1 truncate">{camera.name}</span>
                                    {camera.id === activeCamera?.id ? <span className="shrink-0 text-[10px] opacity-60">{t("canvas.director3d.active")}</span> : null}
                                </div>
                            ))}
                            {scene.cameras.length === 0 ? <div className="px-2 py-1 text-xs opacity-50">{t("canvas.director3d.noCameras")}</div> : null}
                        </div>
                    </div>
                </div>
                <div className="min-w-0 flex-1 overflow-hidden rounded-lg" style={{ height: 520 }}>
                    <DirectorViewport
                        ref={viewportRef}
                        scene={scene}
                        editable={viewMode === "free"}
                        followCamera={viewMode === "camera"}
                        transformMode={transformMode}
                        selectedObjectId={selectedObjectId}
                        onSelectObject={setSelectedObjectId}
                        onCommitScene={onSceneChange}
                    />
                </div>
                <div className="flex w-60 shrink-0 flex-col gap-3 overflow-y-auto" style={{ maxHeight: 520 }}>
                    {selectedObject ? (
                        <>
                            <div className="text-xs font-medium">{t("canvas.director3d.objectProps")}</div>
                            <Input size="small" value={selectedObject.name} onChange={(event) => patchObject(selectedObject.id, { name: event.target.value })} />
                            <Vec3Fields label={t("canvas.director3d.position")} value={selectedObject.position} onChange={(value) => patchObject(selectedObject.id, { position: value })} />
                            <div>
                                <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.rotationY")}</div>
                                <InputNumber
                                    size="small"
                                    className="w-full"
                                    value={Math.round(((selectedObject.rotationY * 180) / Math.PI) * 10) / 10}
                                    step={5}
                                    onChange={(next) => patchObject(selectedObject.id, { rotationY: ((typeof next === "number" ? next : 0) * Math.PI) / 180 })}
                                />
                            </div>
                            <Vec3Fields label={t("canvas.director3d.scale")} value={selectedObject.scale} step={0.05} onChange={(value) => patchObject(selectedObject.id, { scale: value })} />
                            <div>
                                <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.color")}</div>
                                <input type="color" value={selectedObject.color} onChange={(event) => patchObject(selectedObject.id, { color: event.target.value })} className="h-7 w-full cursor-pointer rounded border border-black/10 bg-transparent dark:border-white/15" />
                            </div>
                        </>
                    ) : (
                        <div className="text-xs opacity-50">{t("canvas.director3d.selectObjectHint")}</div>
                    )}
                    {editingCamera ? (
                        <>
                            <div className="mt-2 text-xs font-medium">{t("canvas.director3d.cameraProps")}</div>
                            <Input size="small" value={editingCamera.name} onChange={(event) => patchCamera(editingCamera.id, { name: event.target.value })} />
                            <Vec3Fields label={t("canvas.director3d.position")} value={editingCamera.position} onChange={(value) => patchCamera(editingCamera.id, { position: value })} />
                            <Vec3Fields label={t("canvas.director3d.target")} value={editingCamera.target} onChange={(value) => patchCamera(editingCamera.id, { target: value })} />
                            <div>
                                <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.fov")}</div>
                                <InputNumber size="small" className="w-full" value={editingCamera.fov} min={10} max={120} step={1} onChange={(next) => patchCamera(editingCamera.id, { fov: typeof next === "number" ? next : 40 })} />
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                <Button size="small" onClick={() => onSceneChange({ ...scene, activeCameraId: editingCamera.id })}>
                                    {t("canvas.director3d.setActive")}
                                </Button>
                                <Button
                                    size="small"
                                    onClick={() => {
                                        const view = viewportRef.current?.getEditorView();
                                        if (view) patchCamera(editingCamera.id, { position: view.position, target: view.target, fov: view.fov });
                                    }}
                                >
                                    {t("canvas.director3d.fromCurrentView")}
                                </Button>
                                <Button
                                    size="small"
                                    danger
                                    onClick={() => {
                                        const cameras = scene.cameras.filter((camera) => camera.id !== editingCamera.id);
                                        onSceneChange({ ...scene, cameras, activeCameraId: scene.activeCameraId === editingCamera.id ? (cameras[0]?.id ?? null) : scene.activeCameraId });
                                        setEditingCameraId(null);
                                    }}
                                >
                                    {t("canvas.director3d.deleteCamera")}
                                </Button>
                            </div>
                        </>
                    ) : null}
                </div>
            </div>
        </Modal>
    );
}
