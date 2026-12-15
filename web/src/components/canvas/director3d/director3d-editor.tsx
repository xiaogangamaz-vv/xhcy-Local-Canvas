import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { App, Button, Input, InputNumber, Modal, Segmented, Select, Slider, Switch } from "antd";
import {
    Box,
    Camera,
    Clapperboard,
    Film,
    Layers,
    MessagesSquare,
    Video,
    Circle,
    CircleHelp,
    CopyPlus,
    Cylinder,
    Eye,
    EyeOff,
    FolderPlus,
    Globe,
    Grid3x3,
    ImageDown,
    LayoutGrid,
    LayoutTemplate,
    Lightbulb,
    Lock,
    LockOpen,
    Move3d,
    Package,
    Pencil,
    Rotate3d,
    RotateCcw,
    Scale3d,
    Search,
    Send,
    SquareDashed,
    Trash2,
    Upload,
    User,
    Users,
} from "lucide-react";

import { DIRECTOR_JOINTS, DIRECTOR_POSE_PRESETS } from "@/lib/canvas/director3d/poses";
import { DIRECTOR_PROP_CATEGORIES, filterDirectorProps, getDirectorProp, type DirectorPropCategory, type DirectorPropDef } from "@/lib/canvas/director3d/props";
import {
    DIRECTOR_LIMITS,
    createDirectorCamera,
    createDirectorObject,
    focalMmToFov,
    fovToFocalMm,
    getActiveCamera,
    type DirectorCameraShot,
    type DirectorObjectKind,
    type DirectorSceneObject,
    type DirectorSceneState,
    type DirectorVec3,
} from "@/lib/canvas/director3d/scene";
import { addClonedObjects, cloneDirectorObjects, createDirectorGroup, filterDirectorObjects, moveDirectorObject, patchDirectorGroup, patchDirectorObjects, removeDirectorGroup, renameDirectorGroup } from "@/lib/canvas/director3d/scene-ops";
import { DIRECTOR_BUILTIN_TEMPLATES, DIRECTOR_TEMPLATE_LIMIT, DIRECTOR_TEMPLATE_STORAGE_KEY, createDirectorTemplate, parseDirectorTemplates, serializeDirectorTemplates, type DirectorSceneTemplate } from "@/lib/canvas/director3d/templates";
import localforage from "localforage";

// 副作用导入：localforage 全局配置（name/storeName）在此模块统一设置，模板用独立键存同一库。
import "@/lib/localforage-storage";
import { applyAnimationAt, upsertKeyframe } from "@/lib/canvas/director3d/animation";
import type { ImportedModel } from "@/lib/canvas/director3d/import-model";
import { requestImageQuestion } from "@/services/api/image";
import { resolveModelForCapability, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { DirectorAnimationPanel } from "./animation-panel";
import { DirectorViewport, type DirectorTransformMode, type DirectorViewportHandle } from "./director3d-viewport";
import { DirectorRenderChainPanel, type DirectorImageNodeRequest, type DirectorVideoChainRequest } from "./render-chain-panel";
import { SceneChatPanel } from "./scene-chat-panel";
import { DirectorVirtualCameraPanel } from "./virtual-camera-panel";

type DirectorEditorProps = {
    open: boolean;
    scene: DirectorSceneState;
    onSceneChange: (scene: DirectorSceneState) => void;
    onClose: () => void;
    /** 截图按钮：把机位视角 PNG 交给上层落画布；cameraId 为出图机位（上层据此记截图列表）。 */
    onCaptureBlob: (blob: Blob, cameraId: string | null) => Promise<void>;
    /** 渲染链建图片生成配置节点（上层经 pluginContext 落画布连参考图，不自动生成）。 */
    onCreateImageNode?: (request: DirectorImageNodeRequest) => Promise<void>;
    /** 渲染链建视频节点链（首帧图 + 动画视频 + 视频生成配置，不自动生成）。 */
    onCreateVideoChain?: (request: DirectorVideoChainRequest) => Promise<void>;
};

/** 全景上传上限（边界值披露）：2MB 原图 → dataUrl 约 2.7MB 存进节点 metadata。 */
export const DIRECTOR_PANORAMA_UPLOAD_LIMIT_BYTES = 2 * 1024 * 1024;

const KIND_ICONS: Record<DirectorObjectKind, typeof Box> = {
    box: Box,
    cylinder: Cylinder,
    sphere: Circle,
    character: User,
    prop: Package,
    light: Lightbulb,
    empty: SquareDashed,
    crowd: Users,
    model: Box,
};
const ADDABLE_KINDS: DirectorObjectKind[] = ["box", "cylinder", "sphere", "character", "light", "empty", "crowd"];

type RightPanel = "inspector" | "library" | "templates" | "panorama" | "help";
type BottomPanel = "animation" | "render" | "virtual" | "chat";
/** 视口预览态（只喂视口，不持久化）：动画播放头采样 / 虚拟相机实时机位。 */
type PreviewState = { kind: "animation"; timeSec: number } | { kind: "virtual"; position: DirectorVec3; target: DirectorVec3 } | null;

function Vec3Fields({ label, value, step = 0.1, disabled, onChange }: { label: string; value: DirectorVec3; step?: number; disabled?: boolean; onChange: (value: DirectorVec3) => void }) {
    return (
        <div>
            <div className="mb-1 text-[11px] opacity-60">{label}</div>
            <div className="flex gap-1">
                {(["X", "Y", "Z"] as const).map((axis, index) => (
                    <InputNumber
                        key={axis}
                        size="small"
                        value={Math.round(value[index] * 100) / 100}
                        step={step}
                        precision={2}
                        disabled={disabled}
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

function LabeledSlider({ label, value, min, max, step, format, onChange }: { label: string; value: number; min: number; max: number; step: number; format: (value: number) => string; onChange: (value: number) => void }) {
    return (
        <div className="flex items-center gap-2">
            <span className="w-20 shrink-0 text-[11px] opacity-70">{label}</span>
            <Slider className="min-w-0 flex-1" value={value} min={min} max={max} step={step} tooltip={{ formatter: (next) => format(next ?? value) }} onChange={onChange} />
            <span className="w-12 shrink-0 text-right text-[11px] tabular-nums opacity-70">{format(value)}</span>
        </div>
    );
}

const flatButtonClass = "flex items-center gap-1 rounded-md px-2 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50";
const flatButtonActiveClass = "bg-black/5 dark:bg-white/10";

export function DirectorEditor({ open, scene, onSceneChange, onClose, onCaptureBlob, onCreateImageNode, onCreateVideoChain }: DirectorEditorProps) {
    const { t, i18n } = useTranslation();
    const { message } = App.useApp();
    const zh = i18n.language?.startsWith("zh");
    const viewportRef = useRef<DirectorViewportHandle | null>(null);
    const [viewMode, setViewMode] = useState<"free" | "camera">("free");
    const [transformMode, setTransformMode] = useState<DirectorTransformMode>("translate");
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [editingCameraId, setEditingCameraId] = useState<string | null>(null);
    const [capturing, setCapturing] = useState(false);
    const [panel, setPanel] = useState<RightPanel>("inspector");
    const [objectQuery, setObjectQuery] = useState("");
    const [propCategory, setPropCategory] = useState<DirectorPropCategory | null>(null);
    const [propQuery, setPropQuery] = useState("");
    const [showThirds, setShowThirds] = useState(false);
    const [templates, setTemplates] = useState<DirectorSceneTemplate[]>([]);
    const [templateName, setTemplateName] = useState("");
    const [panoUrlInput, setPanoUrlInput] = useState("");
    const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
    const [groupNameDraft, setGroupNameDraft] = useState("");
    const [bottomPanel, setBottomPanel] = useState<BottomPanel | null>(null);
    const [preview, setPreview] = useState<PreviewState>(null);
    // 模型加载失败原文按物体持久持有，传渲染链面板红字常驻（toast 会消失，不能只靠它）。
    const [modelLoadErrors, setModelLoadErrors] = useState<Record<string, string>>({});
    const autoKeyRef = useRef<{ autoKey: boolean; timeSec: number }>({ autoKey: false, timeSec: 0 });
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const clipboardRef = useRef<DirectorSceneObject[]>([]);
    const pasteCountRef = useRef(0);
    const panoFileRef = useRef<HTMLInputElement | null>(null);

    const selectedObjects = useMemo(() => selectedIds.map((id) => scene.objects.find((object) => object.id === id)).filter((object): object is DirectorSceneObject => Boolean(object)), [selectedIds, scene.objects]);
    const primaryObject = selectedObjects[selectedObjects.length - 1] ?? null;
    const editingCamera = scene.cameras.find((camera) => camera.id === editingCameraId) ?? null;
    const activeCamera = getActiveCamera(scene);

    // 预览场景现算：动画按播放头采样当前 scene（编辑轨道后预览自动跟随），
    // 虚拟相机覆盖当前机位 position/target。两者都不回写 onSceneChange。
    const viewportScene = useMemo<DirectorSceneState>(() => {
        if (!preview) return scene;
        if (preview.kind === "animation") return applyAnimationAt(scene, preview.timeSec);
        const active = getActiveCamera(scene);
        if (!active) return scene;
        return { ...scene, cameras: scene.cameras.map((camera) => (camera.id === active.id ? { ...camera, position: preview.position, target: preview.target, followObjectId: null, lookAtObjectId: null } : camera)) };
    }, [preview, scene]);

    // 文本模型通道（AI 运镜/对话搭建共用）：与提示词优化/序列 AI 同路，
    // requestImageQuestion + text 能力模型解析；未配置显形抛错，不静默。
    const callTextModel = useCallback(
        async (prompt: string) => {
            const textConfig = { ...effectiveConfig, model: resolveModelForCapability(effectiveConfig, undefined, "text") };
            if (!isAiConfigReady(textConfig, textConfig.model)) throw new Error(t("canvas.promptPanel.assistTextModelNotReady"));
            const answer = await requestImageQuestion(textConfig, [{ role: "user", content: prompt }], () => undefined);
            if (!answer.trim() || answer.trim() === t("apiErrors.noContent")) throw new Error(t("canvas.promptPanel.assistEmptyResult"));
            return answer;
        },
        [effectiveConfig, isAiConfigReady, t],
    );

    // autoKey：改机位/物体位置/旋转时在同一次 onSceneChange 内对播放头 upsert 关键帧，
    // 只产生一条历史；打帧失败（轨道/帧上限）显形 toast，编辑本身仍落。
    const withAutoKey = useCallback(
        (next: DirectorSceneState, targetKind: "camera" | "object", targetId: string, property: "position" | "target" | "fov" | "rotationY", value: DirectorVec3 | number): DirectorSceneState => {
            const { autoKey, timeSec } = autoKeyRef.current;
            if (!autoKey) return next;
            try {
                return { ...next, animation: upsertKeyframe(next.animation, { targetKind, targetId, property }, timeSec, value) };
            } catch (error) {
                message.error(error instanceof Error ? error.message : String(error));
                return next;
            }
        },
        [message],
    );

    // 未存模板脏标记：场景实时落节点（不丢），圆点只表示「与打开/上次存模板时不同，
    // 有未存为模板的改动」。截图记录不计入。
    const sceneFingerprint = useMemo(() => JSON.stringify({ ...scene, shots: [] }), [scene]);
    const [savedFingerprint, setSavedFingerprint] = useState<string | null>(null);
    const dirty = savedFingerprint !== null && savedFingerprint !== sceneFingerprint;

    useEffect(() => {
        if (!open) return;
        setSavedFingerprint(JSON.stringify({ ...scene, shots: [] }));
        let cancelled = false;
        void localforage
            .getItem<string>(DIRECTOR_TEMPLATE_STORAGE_KEY)
            .then((raw) => {
                if (!cancelled) setTemplates(parseDirectorTemplates(raw));
            })
            .catch((error: unknown) => message.error(error instanceof Error ? error.message : String(error)));
        return () => {
            cancelled = true;
        };
        // 只在打开时取快照/读模板，scene 变化不重跑。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const patchObject = useCallback(
        (id: string, patch: Partial<DirectorSceneObject>) => {
            let next: DirectorSceneState;
            if (patch.position) {
                const { position, ...rest } = patch;
                const moved = moveDirectorObject(scene, id, position);
                next = { ...moved, objects: moved.objects.map((object) => (object.id === id ? { ...object, ...rest } : object)) };
                const landed = next.objects.find((object) => object.id === id);
                if (landed) next = withAutoKey(next, "object", id, "position", [...landed.position]);
            } else {
                next = { ...scene, objects: scene.objects.map((object) => (object.id === id ? { ...object, ...patch } : object)) };
                if (typeof patch.rotationY === "number") next = withAutoKey(next, "object", id, "rotationY", patch.rotationY);
            }
            onSceneChange(next);
        },
        [scene, onSceneChange, withAutoKey],
    );
    const patchCamera = useCallback(
        (id: string, patch: Partial<DirectorCameraShot>) => {
            let next: DirectorSceneState = { ...scene, cameras: scene.cameras.map((camera) => (camera.id === id ? { ...camera, ...patch } : camera)) };
            if (patch.position) next = withAutoKey(next, "camera", id, "position", [...patch.position]);
            if (patch.target) next = withAutoKey(next, "camera", id, "target", [...patch.target]);
            if (typeof patch.fov === "number") next = withAutoKey(next, "camera", id, "fov", patch.fov);
            onSceneChange(next);
        },
        [scene, onSceneChange, withAutoKey],
    );

    const selectObject = useCallback((id: string | null, additive: boolean) => {
        if (id === null) {
            if (!additive) setSelectedIds([]);
            return;
        }
        setSelectedIds((current) => {
            if (!additive) return [id];
            return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
        });
    }, []);

    const addObject = useCallback(
        (kind: DirectorObjectKind, extra: Partial<DirectorSceneObject> = {}, baseName?: string) => {
            if (scene.objects.length >= DIRECTOR_LIMITS.objects) {
                message.warning(t("canvas.director3d.objectLimit", { limit: DIRECTOR_LIMITS.objects }));
                return;
            }
            const name = baseName ?? t(`canvas.director3d.kinds.${kind}`);
            const count = scene.objects.filter((object) => object.name.startsWith(name)).length;
            const position: DirectorVec3 = kind === "light" ? [2.2, 2.6, 2.2] : [(scene.objects.length % 6) * 0.7 - 1.4, 0, (scene.objects.length % 3) * 0.6];
            const object = createDirectorObject(kind, `${name}${count + 1}`, position, extra);
            onSceneChange({ ...scene, objects: [...scene.objects, object] });
            setSelectedIds([object.id]);
        },
        [scene, onSceneChange, message, t],
    );

    const addProp = (prop: DirectorPropDef) => addObject("prop", { propId: prop.id }, zh ? prop.nameZh : prop.nameEn);

    const addCameraFromView = useCallback(() => {
        if (scene.cameras.length >= DIRECTOR_LIMITS.cameras) {
            message.warning(t("canvas.director3d.cameraLimit", { limit: DIRECTOR_LIMITS.cameras }));
            return;
        }
        const view = viewportRef.current?.getEditorView();
        const camera = createDirectorCamera(`${t("canvas.director3d.cameraName")}${scene.cameras.length + 1}`, view?.position ?? [4, 2.5, 6], view?.target ?? [0, 1, 0], view?.fov ?? 40);
        onSceneChange({ ...scene, cameras: [...scene.cameras, camera], activeCameraId: camera.id });
        setEditingCameraId(camera.id);
    }, [scene, onSceneChange, message, t]);

    const capture = useCallback(
        async (cameraId?: string | null) => {
            setCapturing(true);
            try {
                const blob = await viewportRef.current?.capture(1280, 720, cameraId ?? undefined);
                if (blob) await onCaptureBlob(blob, cameraId ?? activeCamera?.id ?? null);
                else message.error(t("canvas.director3d.captureFailed"));
            } catch (error) {
                message.error(error instanceof Error ? error.message : String(error));
            } finally {
                setCapturing(false);
            }
        },
        [onCaptureBlob, activeCamera, message, t],
    );

    const duplicateSelected = useCallback(() => {
        if (selectedObjects.length === 0) return;
        const clones = cloneDirectorObjects(selectedObjects, [0.5, 0, 0.5], t("canvas.director3d.copySuffix"));
        const { scene: next, addedIds } = addClonedObjects(scene, clones);
        if (addedIds.length < clones.length) message.warning(t("canvas.director3d.objectLimit", { limit: DIRECTOR_LIMITS.objects }));
        onSceneChange(next);
        setSelectedIds(addedIds);
    }, [selectedObjects, scene, onSceneChange, message, t]);

    const deleteSelected = useCallback(() => {
        if (selectedIds.length === 0) return;
        const idSet = new Set(selectedIds);
        onSceneChange({ ...scene, objects: scene.objects.filter((object) => !idSet.has(object.id)) });
        setSelectedIds([]);
    }, [selectedIds, scene, onSceneChange]);

    // 编辑器内快捷键：Ctrl/Cmd+C/V/D 复制粘贴副本，C 新机位，Delete 删除，1/2/3 变换模式。
    useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement | null;
            if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
            const mod = event.ctrlKey || event.metaKey;
            const key = event.key.toLowerCase();
            if (mod && key === "c") {
                if (selectedObjects.length) {
                    clipboardRef.current = selectedObjects.map((object) => ({ ...object, position: [...object.position], scale: [...object.scale], pose: { ...object.pose } }));
                    pasteCountRef.current = 0;
                    event.preventDefault();
                }
            } else if (mod && key === "v") {
                if (clipboardRef.current.length) {
                    pasteCountRef.current += 1;
                    const offset = 0.5 * pasteCountRef.current;
                    const clones = cloneDirectorObjects(clipboardRef.current, [offset, 0, offset]);
                    const { scene: next, addedIds } = addClonedObjects(scene, clones);
                    if (addedIds.length < clones.length) message.warning(t("canvas.director3d.objectLimit", { limit: DIRECTOR_LIMITS.objects }));
                    onSceneChange(next);
                    setSelectedIds(addedIds);
                    event.preventDefault();
                }
            } else if (mod && key === "d") {
                duplicateSelected();
                event.preventDefault();
            } else if (!mod && key === "c") {
                addCameraFromView();
            } else if (key === "delete" || key === "backspace") {
                deleteSelected();
            } else if (key === "1") setTransformMode("translate");
            else if (key === "2") setTransformMode("rotate");
            else if (key === "3") setTransformMode("scale");
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [open, scene, selectedObjects, duplicateSelected, deleteSelected, addCameraFromView, onSceneChange, message, t]);

    const persistTemplates = async (next: DirectorSceneTemplate[]) => {
        setTemplates(next);
        try {
            await localforage.setItem(DIRECTOR_TEMPLATE_STORAGE_KEY, serializeDirectorTemplates(next));
        } catch (error) {
            message.error(t("canvas.director3d.templateSaveFailed", { error: error instanceof Error ? error.message : String(error) }));
        }
    };

    const saveTemplate = async () => {
        if (templates.length >= DIRECTOR_TEMPLATE_LIMIT) {
            message.warning(t("canvas.director3d.templateLimit", { limit: DIRECTOR_TEMPLATE_LIMIT }));
            return;
        }
        const name = templateName.trim() || t("canvas.director3d.templateDefaultName", { count: templates.length + 1 });
        await persistTemplates([...templates, createDirectorTemplate(name, scene)]);
        setTemplateName("");
        setSavedFingerprint(sceneFingerprint);
        message.success(t("canvas.director3d.templateSaved"));
    };

    const applyTemplateScene = (templateScene: DirectorSceneState) => {
        // 套用保留当前截图记录（模板不含历史），其余整体替换；物体/机位 id 重新生成防与动画轨道串话。
        const idMap = new Map<string, string>();
        const objects = templateScene.objects.map((object) => {
            const clone = cloneDirectorObjects([object], [0, 0, 0])[0];
            idMap.set(object.id, clone.id);
            return clone;
        });
        const cameras = templateScene.cameras.map((camera) => ({
            ...camera,
            id: `${camera.id}-${Math.random().toString(36).slice(2, 8)}`,
            followObjectId: camera.followObjectId ? (idMap.get(camera.followObjectId) ?? null) : null,
            lookAtObjectId: camera.lookAtObjectId ? (idMap.get(camera.lookAtObjectId) ?? null) : null,
        }));
        const next: DirectorSceneState = {
            ...templateScene,
            objects,
            cameras,
            activeCameraId: cameras[0]?.id ?? null,
            shots: scene.shots,
            animation: { durationSec: templateScene.animation.durationSec, loop: templateScene.animation.loop, tracks: [] },
        };
        onSceneChange(next);
        setSelectedIds([]);
        setEditingCameraId(cameras[0]?.id ?? null);
        setSavedFingerprint(JSON.stringify({ ...next, shots: [] }));
        setPanel("inspector");
    };

    const setPanorama = (patch: Partial<NonNullable<DirectorSceneState["panorama"]>>) => {
        const base = scene.panorama ?? { imageUrl: null, rotationY: 0, radius: 30, skyColor: "#171512" };
        onSceneChange({ ...scene, panorama: { ...base, ...patch } });
    };

    const onPanoramaFile = (file: File | undefined) => {
        if (!file) return;
        if (file.size > DIRECTOR_PANORAMA_UPLOAD_LIMIT_BYTES) {
            message.error(t("canvas.director3d.panoramaTooLarge", { limit: Math.round(DIRECTOR_PANORAMA_UPLOAD_LIMIT_BYTES / 1024 / 1024) }));
            return;
        }
        const reader = new FileReader();
        reader.onload = () => setPanorama({ imageUrl: String(reader.result) });
        reader.onerror = () => message.error(t("canvas.director3d.panoramaReadFailed"));
        reader.readAsDataURL(file);
    };

    const visibleObjects = filterDirectorObjects(scene.objects, objectQuery);
    const ungrouped = visibleObjects.filter((object) => !object.groupId || !scene.groups.some((group) => group.id === object.groupId));

    const renderObjectRow = (object: DirectorSceneObject) => {
        const Icon = KIND_ICONS[object.kind];
        const selected = selectedIds.includes(object.id);
        return (
            <div
                key={object.id}
                className={`flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10 ${selected ? "bg-black/5 dark:bg-white/10" : ""} ${object.visible ? "" : "opacity-45"}`}
                onClick={(event) => selectObject(object.id, event.shiftKey)}
            >
                <span className="size-2.5 shrink-0 rounded-sm" style={{ background: object.color }} />
                <span className="min-w-0 flex-1 truncate">{object.name}</span>
                <Icon className="size-3.5 shrink-0 opacity-50" />
                <button
                    type="button"
                    className="shrink-0 opacity-50 transition hover:opacity-100"
                    title={t(object.visible ? "canvas.director3d.hide" : "canvas.director3d.show")}
                    onClick={(event) => {
                        event.stopPropagation();
                        patchObject(object.id, { visible: !object.visible });
                    }}
                >
                    {object.visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                </button>
                <button
                    type="button"
                    className={`shrink-0 transition hover:opacity-100 ${object.locked ? "opacity-90" : "opacity-50"}`}
                    title={t(object.locked ? "canvas.director3d.unlock" : "canvas.director3d.lock")}
                    onClick={(event) => {
                        event.stopPropagation();
                        patchObject(object.id, { locked: !object.locked });
                    }}
                >
                    {object.locked ? <Lock className="size-3.5" /> : <LockOpen className="size-3.5" />}
                </button>
                <button
                    type="button"
                    className="shrink-0 opacity-50 transition hover:opacity-100"
                    onClick={(event) => {
                        event.stopPropagation();
                        onSceneChange({ ...scene, objects: scene.objects.filter((item) => item.id !== object.id) });
                        setSelectedIds((current) => current.filter((id) => id !== object.id));
                    }}
                >
                    <Trash2 className="size-3.5" />
                </button>
            </div>
        );
    };

    const groupOptions = [{ value: "", label: t("canvas.director3d.noGroup") }, ...scene.groups.map((group) => ({ value: group.id, label: group.name }))];
    const objectOptions = [{ value: "", label: t("canvas.director3d.none") }, ...scene.objects.map((object) => ({ value: object.id, label: object.name }))];

    const newGroupWithSelection = () => {
        const { scene: withGroup, groupId } = createDirectorGroup(scene, `${t("canvas.director3d.groupName")}${scene.groups.length + 1}`);
        onSceneChange(selectedIds.length ? patchDirectorObjects(withGroup, selectedIds, { groupId }) : withGroup);
    };

    return (
        <Modal
            open={open}
            onCancel={onClose}
            footer={null}
            width={1280}
            title={
                <span className="flex items-center gap-2">
                    {t("canvas.director3d.editorTitle")}
                    {dirty ? (
                        <span className="flex items-center gap-1 text-[11px] font-normal opacity-70" title={t("canvas.director3d.unsavedTemplateHint")}>
                            <span className="size-2 rounded-full bg-amber-500" />
                            {t("canvas.director3d.unsavedTemplateChanges")}
                        </span>
                    ) : null}
                </span>
            }
            destroyOnHidden
        >
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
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
                {ADDABLE_KINDS.map((kind) => {
                    const Icon = KIND_ICONS[kind];
                    return (
                        <button key={kind} type="button" className={flatButtonClass} onClick={() => addObject(kind)}>
                            <Icon className="size-3.5" />
                            {t(`canvas.director3d.kinds.${kind}`)}
                        </button>
                    );
                })}
                <button type="button" className={`${flatButtonClass} ${panel === "library" ? flatButtonActiveClass : ""}`} onClick={() => setPanel(panel === "library" ? "inspector" : "library")}>
                    <LayoutGrid className="size-3.5" />
                    {t("canvas.director3d.propLibrary")}
                </button>
                <button type="button" className={flatButtonClass} onClick={addCameraFromView} title={t("canvas.director3d.addCameraHint")}>
                    <Camera className="size-3.5" />
                    {t("canvas.director3d.addCamera")}
                </button>
                <span className="mx-1 h-4 w-px bg-black/10 dark:bg-white/10" />
                <button type="button" className={flatButtonClass} onClick={() => viewportRef.current?.resetView()}>
                    <RotateCcw className="size-3.5" />
                    {t("canvas.director3d.resetView")}
                </button>
                <button type="button" className={`${flatButtonClass} ${showThirds ? flatButtonActiveClass : ""}`} onClick={() => setShowThirds(!showThirds)}>
                    <Grid3x3 className="size-3.5" />
                    {t("canvas.director3d.thirdsGrid")}
                </button>
                <button type="button" className={`${flatButtonClass} ${panel === "panorama" ? flatButtonActiveClass : ""}`} onClick={() => setPanel(panel === "panorama" ? "inspector" : "panorama")}>
                    <Globe className="size-3.5" />
                    {t("canvas.director3d.panorama")}
                </button>
                <button type="button" className={`${flatButtonClass} ${panel === "templates" ? flatButtonActiveClass : ""}`} onClick={() => setPanel(panel === "templates" ? "inspector" : "templates")}>
                    <LayoutTemplate className="size-3.5" />
                    {t("canvas.director3d.templates")}
                </button>
                <button type="button" className={`${flatButtonClass} ${panel === "help" ? flatButtonActiveClass : ""}`} onClick={() => setPanel(panel === "help" ? "inspector" : "help")}>
                    <CircleHelp className="size-3.5" />
                    {t("canvas.director3d.help")}
                </button>
                <span className="mx-1 h-4 w-px bg-black/10 dark:bg-white/10" />
                {(
                    [
                        ["animation", Film, "canvas.director3d.panelAnimation"],
                        ["render", Layers, "canvas.director3d.panelRender"],
                        ["virtual", Video, "canvas.director3d.panelVirtualCamera"],
                        ["chat", MessagesSquare, "canvas.director3d.panelSceneChat"],
                    ] as const
                ).map(([key, Icon, labelKey]) => (
                    <button
                        key={key}
                        type="button"
                        className={`${flatButtonClass} ${bottomPanel === key ? flatButtonActiveClass : ""}`}
                        onClick={() => {
                            const next = bottomPanel === key ? null : key;
                            setBottomPanel(next);
                            if (next !== "animation" && next !== "virtual") setPreview(null);
                            if (next === "animation" || next === "virtual") setViewMode("camera");
                        }}
                    >
                        <Icon className="size-3.5" />
                        {t(labelKey)}
                    </button>
                ))}
                {preview ? (
                    <button
                        type="button"
                        className={flatButtonClass}
                        onClick={() => {
                            setPreview(null);
                            setViewMode("free");
                        }}
                    >
                        <Clapperboard className="size-3.5" />
                        {t("canvas.director3d.exitPreview")}
                    </button>
                ) : null}
                <span className="flex-1" />
                <Button size="small" type="primary" icon={<ImageDown className="size-3.5" />} loading={capturing} onClick={() => void capture()}>
                    {t("canvas.director3d.captureToCanvas")}
                </Button>
            </div>
            <div className="flex gap-3">
                <div className="flex w-52 shrink-0 flex-col gap-3 overflow-y-auto pr-1" style={{ maxHeight: 560 }}>
                    <div>
                        <div className="mb-1 flex items-center justify-between">
                            <span className="text-[11px] opacity-60">{t("canvas.director3d.objects")}</span>
                            <button type="button" className="flex items-center gap-0.5 text-[11px] opacity-60 transition hover:opacity-100" onClick={newGroupWithSelection}>
                                <FolderPlus className="size-3.5" />
                                {t("canvas.director3d.newGroup")}
                            </button>
                        </div>
                        <Input
                            size="small"
                            allowClear
                            prefix={<Search className="size-3.5 opacity-50" />}
                            placeholder={t("canvas.director3d.searchObjects")}
                            value={objectQuery}
                            onChange={(event) => setObjectQuery(event.target.value)}
                            className="mb-1.5"
                        />
                        <div className="flex flex-col gap-1">
                            {scene.groups.map((group) => {
                                const members = visibleObjects.filter((object) => object.groupId === group.id);
                                const allMembers = scene.objects.filter((object) => object.groupId === group.id);
                                if (objectQuery && members.length === 0 && !group.name.toLowerCase().includes(objectQuery.trim().toLowerCase())) return null;
                                const allVisible = allMembers.length > 0 && allMembers.every((object) => object.visible);
                                const allLocked = allMembers.length > 0 && allMembers.every((object) => object.locked);
                                return (
                                    <div key={group.id}>
                                        <div className="flex items-center gap-1 px-1 py-0.5 text-[11px] font-medium opacity-80">
                                            {renamingGroupId === group.id ? (
                                                <Input
                                                    size="small"
                                                    autoFocus
                                                    value={groupNameDraft}
                                                    onChange={(event) => setGroupNameDraft(event.target.value)}
                                                    onBlur={() => {
                                                        if (groupNameDraft.trim()) onSceneChange(renameDirectorGroup(scene, group.id, groupNameDraft.trim()));
                                                        setRenamingGroupId(null);
                                                    }}
                                                    onPressEnter={(event) => (event.target as HTMLInputElement).blur()}
                                                />
                                            ) : (
                                                <>
                                                    <span className="min-w-0 flex-1 truncate">
                                                        {group.name} ({allMembers.length})
                                                    </span>
                                                    <button
                                                        type="button"
                                                        className="opacity-50 transition hover:opacity-100"
                                                        title={t("canvas.director3d.renameGroup")}
                                                        onClick={() => {
                                                            setRenamingGroupId(group.id);
                                                            setGroupNameDraft(group.name);
                                                        }}
                                                    >
                                                        <Pencil className="size-3" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="opacity-50 transition hover:opacity-100"
                                                        title={t(allVisible ? "canvas.director3d.hideGroup" : "canvas.director3d.showGroup")}
                                                        onClick={() => onSceneChange(patchDirectorGroup(scene, group.id, { visible: !allVisible }))}
                                                    >
                                                        {allVisible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="opacity-50 transition hover:opacity-100"
                                                        title={t(allLocked ? "canvas.director3d.unlockGroup" : "canvas.director3d.lockGroup")}
                                                        onClick={() => onSceneChange(patchDirectorGroup(scene, group.id, { locked: !allLocked }))}
                                                    >
                                                        {allLocked ? <Lock className="size-3.5" /> : <LockOpen className="size-3.5" />}
                                                    </button>
                                                    <button type="button" className="opacity-50 transition hover:opacity-100" title={t("canvas.director3d.deleteGroup")} onClick={() => onSceneChange(removeDirectorGroup(scene, group.id))}>
                                                        <Trash2 className="size-3.5" />
                                                    </button>
                                                </>
                                            )}
                                        </div>
                                        <div className="ml-2 flex flex-col gap-1 border-l border-black/10 pl-1 dark:border-white/10">{members.map(renderObjectRow)}</div>
                                    </div>
                                );
                            })}
                            {ungrouped.map(renderObjectRow)}
                            {visibleObjects.length === 0 ? <div className="px-2 py-1 text-xs opacity-50">{t(objectQuery ? "canvas.director3d.noSearchResults" : "canvas.director3d.noObjects")}</div> : null}
                        </div>
                    </div>
                    <div>
                        <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.cameras")}</div>
                        <div className="flex flex-col gap-1">
                            {scene.cameras.map((camera) => (
                                <div
                                    key={camera.id}
                                    className={`flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10 ${camera.id === editingCameraId ? "bg-black/5 dark:bg-white/10" : ""}`}
                                    onClick={() => {
                                        setEditingCameraId(camera.id);
                                        setPanel("inspector");
                                    }}
                                >
                                    <Camera className="size-3.5 shrink-0 opacity-50" />
                                    <span className="min-w-0 flex-1 truncate">{camera.name}</span>
                                    {camera.id === activeCamera?.id ? <span className="shrink-0 text-[10px] opacity-60">{t("canvas.director3d.active")}</span> : null}
                                </div>
                            ))}
                            {scene.cameras.length === 0 ? <div className="px-2 py-1 text-xs opacity-50">{t("canvas.director3d.noCameras")}</div> : null}
                        </div>
                    </div>
                    <div>
                        <div className="mb-1 flex items-center justify-between">
                            <span className="text-[11px] opacity-60">{t("canvas.director3d.shots")}</span>
                            {scene.shots.length ? (
                                <button type="button" className="text-[11px] opacity-60 transition hover:opacity-100" onClick={() => onSceneChange({ ...scene, shots: [] })}>
                                    {t("canvas.director3d.clearShots")}
                                </button>
                            ) : null}
                        </div>
                        <div className="flex flex-col gap-1">
                            {[...scene.shots].reverse().map((shot) => (
                                <div key={shot.id} className="flex items-center gap-1.5 rounded px-2 py-1 text-xs hover:bg-black/5 dark:hover:bg-white/10">
                                    <ImageDown className="size-3.5 shrink-0 opacity-50" />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate">{shot.cameraName}</span>
                                        <span className="block text-[10px] opacity-50">{shot.createdAt ? new Date(shot.createdAt).toLocaleString() : ""}</span>
                                    </span>
                                    <button
                                        type="button"
                                        className="shrink-0 opacity-50 transition hover:opacity-100"
                                        title={t("canvas.director3d.resendShot")}
                                        disabled={capturing}
                                        onClick={() => {
                                            if (shot.cameraId && !scene.cameras.some((camera) => camera.id === shot.cameraId)) {
                                                message.warning(t("canvas.director3d.shotCameraGone"));
                                                return;
                                            }
                                            void capture(shot.cameraId);
                                        }}
                                    >
                                        <Send className="size-3.5" />
                                    </button>
                                </div>
                            ))}
                            {scene.shots.length === 0 ? <div className="px-2 py-1 text-xs opacity-50">{t("canvas.director3d.noShots")}</div> : null}
                        </div>
                    </div>
                </div>
                <div className="min-w-0 flex-1 overflow-hidden rounded-lg" style={{ height: 560 }}>
                    <DirectorViewport
                        ref={viewportRef}
                        scene={viewportScene}
                        editable={viewMode === "free" && !preview}
                        followCamera={viewMode === "camera" || Boolean(preview)}
                        transformMode={transformMode}
                        selectedObjectIds={selectedIds}
                        onSelectObject={selectObject}
                        onCommitScene={onSceneChange}
                        showThirds={showThirds}
                        onModelLoadError={(objectId, errorMessage) => {
                            setModelLoadErrors((current) => (current[objectId] === errorMessage ? current : { ...current, [objectId]: errorMessage }));
                            message.error(errorMessage);
                        }}
                    />
                </div>
                <div className="flex w-64 shrink-0 flex-col gap-3 overflow-y-auto pr-1" style={{ maxHeight: 560 }}>
                    {panel === "library" ? (
                        <>
                            <div className="text-xs font-medium">{t("canvas.director3d.propLibrary")}</div>
                            <Input size="small" allowClear prefix={<Search className="size-3.5 opacity-50" />} placeholder={t("canvas.director3d.searchProps")} value={propQuery} onChange={(event) => setPropQuery(event.target.value)} />
                            <div className="flex flex-wrap gap-1">
                                <button type="button" className={`${flatButtonClass} ${propCategory === null ? flatButtonActiveClass : ""}`} onClick={() => setPropCategory(null)}>
                                    {t("canvas.director3d.allCategories")}
                                </button>
                                {DIRECTOR_PROP_CATEGORIES.map((category) => (
                                    <button key={category.id} type="button" className={`${flatButtonClass} ${propCategory === category.id ? flatButtonActiveClass : ""}`} onClick={() => setPropCategory(category.id)}>
                                        {zh ? category.nameZh : category.nameEn}
                                    </button>
                                ))}
                            </div>
                            <div className="grid grid-cols-3 gap-1">
                                {filterDirectorProps(propCategory, propQuery).map((prop) => (
                                    <button key={prop.id} type="button" className="rounded-md px-1 py-2 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => addProp(prop)}>
                                        {zh ? prop.nameZh : prop.nameEn}
                                    </button>
                                ))}
                            </div>
                            {filterDirectorProps(propCategory, propQuery).length === 0 ? <div className="text-xs opacity-50">{t("canvas.director3d.noSearchResults")}</div> : null}
                        </>
                    ) : panel === "templates" ? (
                        <>
                            <div className="text-xs font-medium">{t("canvas.director3d.templates")}</div>
                            <div className="flex gap-1">
                                <Input size="small" placeholder={t("canvas.director3d.templateNamePlaceholder")} value={templateName} onChange={(event) => setTemplateName(event.target.value)} onPressEnter={() => void saveTemplate()} />
                                <Button size="small" onClick={() => void saveTemplate()}>
                                    {t("canvas.director3d.saveAsTemplate")}
                                </Button>
                            </div>
                            <div className="text-[11px] opacity-60">{t("canvas.director3d.templateLimitHint", { count: templates.length, limit: DIRECTOR_TEMPLATE_LIMIT })}</div>
                            <div className="text-[11px] opacity-60">{t("canvas.director3d.builtinTemplates")}</div>
                            {DIRECTOR_BUILTIN_TEMPLATES.map((template) => (
                                <div key={template.id} className="flex items-center gap-1.5 rounded px-2 py-1 text-xs hover:bg-black/5 dark:hover:bg-white/10">
                                    <LayoutTemplate className="size-3.5 shrink-0 opacity-50" />
                                    <span className="min-w-0 flex-1 truncate">{zh ? template.nameZh : template.nameEn}</span>
                                    <button type="button" className={flatButtonClass} onClick={() => applyTemplateScene(template.build())}>
                                        {t("canvas.director3d.applyTemplate")}
                                    </button>
                                </div>
                            ))}
                            <div className="text-[11px] opacity-60">{t("canvas.director3d.myTemplates")}</div>
                            {templates.map((template) => (
                                <div key={template.id} className="flex items-center gap-1.5 rounded px-2 py-1 text-xs hover:bg-black/5 dark:hover:bg-white/10">
                                    <LayoutTemplate className="size-3.5 shrink-0 opacity-50" />
                                    <span className="min-w-0 flex-1 truncate" title={template.createdAt ? new Date(template.createdAt).toLocaleString() : undefined}>
                                        {template.name}
                                    </span>
                                    <button type="button" className={flatButtonClass} onClick={() => applyTemplateScene(template.scene)}>
                                        {t("canvas.director3d.applyTemplate")}
                                    </button>
                                    <button type="button" className="shrink-0 opacity-50 transition hover:opacity-100" onClick={() => void persistTemplates(templates.filter((item) => item.id !== template.id))}>
                                        <Trash2 className="size-3.5" />
                                    </button>
                                </div>
                            ))}
                            {templates.length === 0 ? <div className="text-xs opacity-50">{t("canvas.director3d.noTemplates")}</div> : null}
                            <div className="text-[11px] leading-relaxed opacity-60">{t("canvas.director3d.applyTemplateHint")}</div>
                        </>
                    ) : panel === "panorama" ? (
                        <>
                            <div className="text-xs font-medium">{t("canvas.director3d.panorama")}</div>
                            {scene.panorama ? (
                                <>
                                    <div className="flex gap-1">
                                        <Input size="small" placeholder={t("canvas.director3d.panoramaUrlPlaceholder")} value={panoUrlInput} onChange={(event) => setPanoUrlInput(event.target.value)} />
                                        <Button size="small" disabled={!panoUrlInput.trim()} onClick={() => setPanorama({ imageUrl: panoUrlInput.trim() })}>
                                            {t("canvas.director3d.apply")}
                                        </Button>
                                    </div>
                                    <input
                                        ref={panoFileRef}
                                        type="file"
                                        accept="image/*"
                                        className="hidden"
                                        onChange={(event) => {
                                            onPanoramaFile(event.target.files?.[0]);
                                            event.target.value = "";
                                        }}
                                    />
                                    <Button size="small" icon={<Upload className="size-3.5" />} onClick={() => panoFileRef.current?.click()}>
                                        {t("canvas.director3d.panoramaUpload", { limit: Math.round(DIRECTOR_PANORAMA_UPLOAD_LIMIT_BYTES / 1024 / 1024) })}
                                    </Button>
                                    <div className="text-[11px] leading-relaxed opacity-60">{t("canvas.director3d.panoramaHint")}</div>
                                    <LabeledSlider
                                        label={t("canvas.director3d.panoramaRotation")}
                                        value={Math.round(((scene.panorama.rotationY * 180) / Math.PI) % 360)}
                                        min={-180}
                                        max={180}
                                        step={1}
                                        format={(value) => `${value}°`}
                                        onChange={(value) => setPanorama({ rotationY: (value * Math.PI) / 180 })}
                                    />
                                    <LabeledSlider label={t("canvas.director3d.panoramaRadius")} value={scene.panorama.radius} min={8} max={80} step={1} format={(value) => `${value}m`} onChange={(value) => setPanorama({ radius: value })} />
                                    <div>
                                        <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.skyColor")}</div>
                                        <input
                                            type="color"
                                            value={scene.panorama.skyColor}
                                            onChange={(event) => setPanorama({ skyColor: event.target.value })}
                                            className="h-7 w-full cursor-pointer rounded border border-black/10 bg-transparent dark:border-white/15"
                                        />
                                    </div>
                                    <div className="flex flex-wrap gap-1.5">
                                        {scene.panorama.imageUrl ? (
                                            <Button size="small" onClick={() => setPanorama({ imageUrl: null })}>
                                                {t("canvas.director3d.panoramaClearImage")}
                                            </Button>
                                        ) : null}
                                        <Button size="small" danger onClick={() => onSceneChange({ ...scene, panorama: null })}>
                                            {t("canvas.director3d.panoramaRemove")}
                                        </Button>
                                    </div>
                                </>
                            ) : (
                                <>
                                    <div className="text-xs leading-relaxed opacity-60">{t("canvas.director3d.panoramaEmptyHint")}</div>
                                    <Button size="small" onClick={() => setPanorama({})}>
                                        {t("canvas.director3d.panoramaEnable")}
                                    </Button>
                                </>
                            )}
                        </>
                    ) : panel === "help" ? (
                        <>
                            <div className="text-xs font-medium">{t("canvas.director3d.help")}</div>
                            <div className="flex flex-col gap-1 text-xs">
                                {(
                                    [
                                        ["Ctrl/⌘ + C / V / D", "shortcutCopyPaste"],
                                        ["C", "shortcutCamera"],
                                        ["Delete", "shortcutDelete"],
                                        ["1 / 2 / 3", "shortcutTransform"],
                                        ["Shift + Click", "shortcutMultiSelect"],
                                    ] as const
                                ).map(([keys, labelKey]) => (
                                    <div key={labelKey} className="flex items-center justify-between gap-2">
                                        <span className="opacity-70">{t(`canvas.director3d.${labelKey}`)}</span>
                                        <kbd className="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[11px] dark:bg-white/10">{keys}</kbd>
                                    </div>
                                ))}
                            </div>
                            <div className="text-[11px] leading-relaxed opacity-60">{t("canvas.director3d.helpNotes")}</div>
                        </>
                    ) : (
                        <>
                            {selectedObjects.length > 1 ? (
                                <div className="rounded-lg bg-black/[0.03] p-2 dark:bg-white/[0.06]">
                                    <div className="mb-2 text-xs font-medium">{t("canvas.director3d.multiSelected", { count: selectedObjects.length })}</div>
                                    <div className="flex flex-col gap-2">
                                        <div className="flex items-center gap-2">
                                            <span className="w-20 shrink-0 text-[11px] opacity-70">{t("canvas.director3d.color")}</span>
                                            <input
                                                type="color"
                                                value={primaryObject?.color ?? "#ffffff"}
                                                onChange={(event) => onSceneChange(patchDirectorObjects(scene, selectedIds, { color: event.target.value }))}
                                                className="h-6 min-w-0 flex-1 cursor-pointer rounded border border-black/10 bg-transparent dark:border-white/15"
                                            />
                                        </div>
                                        {(
                                            [
                                                ["visible", "visible"],
                                                ["locked", "locked"],
                                                ["groundSnap", "groundSnap"],
                                            ] as const
                                        ).map(([field, labelKey]) => (
                                            <div key={field} className="flex items-center justify-between">
                                                <span className="text-[11px] opacity-70">{t(`canvas.director3d.${labelKey}`)}</span>
                                                <Switch size="small" checked={selectedObjects.every((object) => object[field])} onChange={(checked) => onSceneChange(patchDirectorObjects(scene, selectedIds, { [field]: checked }))} />
                                            </div>
                                        ))}
                                        <div className="flex items-center gap-2">
                                            <span className="w-20 shrink-0 text-[11px] opacity-70">{t("canvas.director3d.group")}</span>
                                            <Select
                                                size="small"
                                                className="min-w-0 flex-1"
                                                value={primaryObject?.groupId ?? ""}
                                                options={groupOptions}
                                                onChange={(value) => onSceneChange(patchDirectorObjects(scene, selectedIds, { groupId: value || null }))}
                                            />
                                        </div>
                                        <div className="flex gap-1.5">
                                            <Button size="small" icon={<CopyPlus className="size-3.5" />} onClick={duplicateSelected}>
                                                {t("canvas.director3d.duplicate")}
                                            </Button>
                                            <Button size="small" danger icon={<Trash2 className="size-3.5" />} onClick={deleteSelected}>
                                                {t("canvas.director3d.deleteSelected")}
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            ) : null}
                            {primaryObject ? (
                                <>
                                    <div className="text-xs font-medium">{t("canvas.director3d.objectProps")}</div>
                                    <Input size="small" value={primaryObject.name} onChange={(event) => patchObject(primaryObject.id, { name: event.target.value })} />
                                    {primaryObject.kind === "prop" ? (
                                        <div className="text-[11px] opacity-60">
                                            {t("canvas.director3d.propType")}:{" "}
                                            {(() => {
                                                const def = getDirectorProp(primaryObject.propId);
                                                return def ? (zh ? def.nameZh : def.nameEn) : (primaryObject.propId ?? "—");
                                            })()}
                                        </div>
                                    ) : null}
                                    {primaryObject.kind === "model" ? <div className="text-[11px] opacity-60">{primaryObject.modelAssetName ?? t("canvas.director3d.modelPlaceholder")}</div> : null}
                                    <Vec3Fields label={t("canvas.director3d.position")} value={primaryObject.position} onChange={(value) => patchObject(primaryObject.id, { position: value })} />
                                    <div>
                                        <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.rotationY")}</div>
                                        <InputNumber
                                            size="small"
                                            className="w-full"
                                            value={Math.round(((primaryObject.rotationY * 180) / Math.PI) * 10) / 10}
                                            step={5}
                                            onChange={(next) => patchObject(primaryObject.id, { rotationY: ((typeof next === "number" ? next : 0) * Math.PI) / 180 })}
                                        />
                                    </div>
                                    <Vec3Fields label={t("canvas.director3d.scale")} value={primaryObject.scale} step={0.05} onChange={(value) => patchObject(primaryObject.id, { scale: value.map((item) => Math.max(0.01, item)) as DirectorVec3 })} />
                                    {primaryObject.kind !== "prop" ? (
                                        <div>
                                            <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.color")}</div>
                                            <input
                                                type="color"
                                                value={primaryObject.color}
                                                onChange={(event) => patchObject(primaryObject.id, { color: event.target.value })}
                                                className="h-7 w-full cursor-pointer rounded border border-black/10 bg-transparent dark:border-white/15"
                                            />
                                        </div>
                                    ) : (
                                        <div className="text-[11px] opacity-60">{t("canvas.director3d.propColorHint")}</div>
                                    )}
                                    <div className="flex flex-col gap-1.5">
                                        {(
                                            [
                                                ["visible", "visible"],
                                                ["locked", "locked"],
                                                ["groundSnap", "groundSnap"],
                                            ] as const
                                        ).map(([field, labelKey]) => (
                                            <div key={field} className="flex items-center justify-between">
                                                <span className="text-[11px] opacity-70">{t(`canvas.director3d.${labelKey}`)}</span>
                                                <Switch
                                                    size="small"
                                                    checked={primaryObject[field]}
                                                    onChange={(checked) =>
                                                        field === "groundSnap" && checked
                                                            ? patchObject(primaryObject.id, { groundSnap: true, position: [primaryObject.position[0], 0, primaryObject.position[2]] })
                                                            : patchObject(primaryObject.id, { [field]: checked })
                                                    }
                                                />
                                            </div>
                                        ))}
                                        <div className="flex items-center gap-2">
                                            <span className="w-20 shrink-0 text-[11px] opacity-70">{t("canvas.director3d.group")}</span>
                                            <Select size="small" className="min-w-0 flex-1" value={primaryObject.groupId ?? ""} options={groupOptions} onChange={(value) => patchObject(primaryObject.id, { groupId: value || null })} />
                                        </div>
                                    </div>
                                    {primaryObject.kind === "character" ? (
                                        <>
                                            <div className="mt-1 text-xs font-medium">{t("canvas.director3d.characterProps")}</div>
                                            <LabeledSlider
                                                label={t("canvas.director3d.bodyHeight")}
                                                value={primaryObject.bodyHeight}
                                                min={1.2}
                                                max={2.2}
                                                step={0.01}
                                                format={(value) => `${value.toFixed(2)}m`}
                                                onChange={(value) => patchObject(primaryObject.id, { bodyHeight: value })}
                                            />
                                            <LabeledSlider
                                                label={t("canvas.director3d.bodyBuild")}
                                                value={primaryObject.bodyBuild}
                                                min={0.6}
                                                max={1.8}
                                                step={0.01}
                                                format={(value) => value.toFixed(2)}
                                                onChange={(value) => patchObject(primaryObject.id, { bodyBuild: value })}
                                            />
                                            <div>
                                                <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.posePresets")}</div>
                                                <div className="flex flex-wrap gap-1">
                                                    {DIRECTOR_POSE_PRESETS.map((preset) => (
                                                        <button key={preset.id} type="button" className={flatButtonClass} onClick={() => patchObject(primaryObject.id, { pose: { ...preset.pose } })}>
                                                            {zh ? preset.nameZh : preset.nameEn}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.joints")}</div>
                                                <div className="flex flex-col gap-0.5">
                                                    {DIRECTOR_JOINTS.map((joint) => (
                                                        <LabeledSlider
                                                            key={joint.key}
                                                            label={zh ? joint.nameZh : joint.nameEn}
                                                            value={Math.round((primaryObject.pose[joint.key] * 180) / Math.PI)}
                                                            min={joint.minDeg}
                                                            max={joint.maxDeg}
                                                            step={1}
                                                            format={(value) => `${value}°`}
                                                            onChange={(value) => patchObject(primaryObject.id, { pose: { ...primaryObject.pose, [joint.key]: (value * Math.PI) / 180 } })}
                                                        />
                                                    ))}
                                                </div>
                                            </div>
                                        </>
                                    ) : null}
                                    {primaryObject.kind === "light" ? (
                                        <>
                                            <div className="mt-1 text-xs font-medium">{t("canvas.director3d.lightProps")}</div>
                                            <Segmented
                                                block
                                                value={primaryObject.lightType ?? "point"}
                                                onChange={(value) => patchObject(primaryObject.id, { lightType: value as DirectorSceneObject["lightType"] })}
                                                options={[
                                                    { value: "point", label: t("canvas.director3d.lightPoint") },
                                                    { value: "spot", label: t("canvas.director3d.lightSpot") },
                                                    { value: "directional", label: t("canvas.director3d.lightDirectional") },
                                                ]}
                                            />
                                            <LabeledSlider
                                                label={t("canvas.director3d.lightIntensity")}
                                                value={primaryObject.lightIntensity}
                                                min={0}
                                                max={5}
                                                step={0.05}
                                                format={(value) => value.toFixed(2)}
                                                onChange={(value) => patchObject(primaryObject.id, { lightIntensity: value })}
                                            />
                                            <div className="text-[11px] leading-relaxed opacity-60">{t("canvas.director3d.lightAimHint")}</div>
                                        </>
                                    ) : null}
                                    {primaryObject.kind === "crowd" ? (
                                        <>
                                            <div className="mt-1 text-xs font-medium">{t("canvas.director3d.crowdProps")}</div>
                                            <div className="flex gap-1">
                                                <InputNumber
                                                    size="small"
                                                    className="w-full"
                                                    addonBefore={t("canvas.director3d.crowdRows")}
                                                    value={primaryObject.crowdRows}
                                                    min={1}
                                                    max={20}
                                                    onChange={(next) => patchObject(primaryObject.id, { crowdRows: typeof next === "number" ? next : 1 })}
                                                />
                                                <InputNumber
                                                    size="small"
                                                    className="w-full"
                                                    addonBefore={t("canvas.director3d.crowdCols")}
                                                    value={primaryObject.crowdCols}
                                                    min={1}
                                                    max={20}
                                                    onChange={(next) => patchObject(primaryObject.id, { crowdCols: typeof next === "number" ? next : 1 })}
                                                />
                                            </div>
                                            <LabeledSlider
                                                label={t("canvas.director3d.crowdSpacing")}
                                                value={primaryObject.crowdSpacing}
                                                min={0.3}
                                                max={5}
                                                step={0.05}
                                                format={(value) => `${value.toFixed(2)}m`}
                                                onChange={(value) => patchObject(primaryObject.id, { crowdSpacing: value })}
                                            />
                                        </>
                                    ) : null}
                                    <div className="flex flex-wrap gap-1.5">
                                        <Button size="small" icon={<CopyPlus className="size-3.5" />} onClick={duplicateSelected}>
                                            {t("canvas.director3d.duplicate")}
                                        </Button>
                                        <Button size="small" danger icon={<Trash2 className="size-3.5" />} onClick={deleteSelected}>
                                            {t("canvas.director3d.deleteSelected")}
                                        </Button>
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
                                    <Vec3Fields label={t("canvas.director3d.target")} value={editingCamera.target} disabled={Boolean(editingCamera.lookAtObjectId)} onChange={(value) => patchCamera(editingCamera.id, { target: value })} />
                                    {editingCamera.lookAtObjectId ? <div className="text-[11px] opacity-60">{t("canvas.director3d.lookAtTargetHint")}</div> : null}
                                    <div className="flex gap-1">
                                        <div className="min-w-0 flex-1">
                                            <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.fov")}</div>
                                            <InputNumber
                                                size="small"
                                                className="w-full"
                                                value={Math.round(editingCamera.fov * 10) / 10}
                                                min={10}
                                                max={120}
                                                step={1}
                                                onChange={(next) => patchCamera(editingCamera.id, { fov: typeof next === "number" ? next : 40 })}
                                            />
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <div className="mb-1 text-[11px] opacity-60">{t("canvas.director3d.focalMm")}</div>
                                            <InputNumber
                                                size="small"
                                                className="w-full"
                                                value={fovToFocalMm(editingCamera.fov)}
                                                min={8}
                                                max={200}
                                                step={1}
                                                onChange={(next) => patchCamera(editingCamera.id, { fov: focalMmToFov(typeof next === "number" ? next : 35) })}
                                            />
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <span className="w-20 shrink-0 text-[11px] opacity-70">{t("canvas.director3d.followTarget")}</span>
                                        <Select size="small" className="min-w-0 flex-1" value={editingCamera.followObjectId ?? ""} options={objectOptions} onChange={(value) => patchCamera(editingCamera.id, { followObjectId: value || null })} />
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <span className="w-20 shrink-0 text-[11px] opacity-70">{t("canvas.director3d.lookAtTarget")}</span>
                                        <Select size="small" className="min-w-0 flex-1" value={editingCamera.lookAtObjectId ?? ""} options={objectOptions} onChange={(value) => patchCamera(editingCamera.id, { lookAtObjectId: value || null })} />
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
                        </>
                    )}
                </div>
            </div>
            {bottomPanel ? (
                <div className="mt-3 max-h-80 overflow-y-auto rounded-lg bg-black/[0.03] p-3 dark:bg-white/[0.06]">
                    {bottomPanel === "animation" ? (
                        <DirectorAnimationPanel
                            scene={scene}
                            onSceneChange={onSceneChange}
                            onPlayheadChange={(timeSec, _animatedScene, autoKey) => {
                                autoKeyRef.current = { autoKey, timeSec };
                                setPreview({ kind: "animation", timeSec });
                                setViewMode("camera");
                            }}
                            onAutoKeyStateChange={(autoKey, timeSec) => {
                                autoKeyRef.current = { autoKey, timeSec };
                            }}
                            onTrajectoryChange={(points) => viewportRef.current?.setTrajectory(points)}
                            callTextModel={callTextModel}
                        />
                    ) : bottomPanel === "render" ? (
                        <DirectorRenderChainPanel
                            scene={scene}
                            captureFrame={(width, height) => viewportRef.current?.capture(width, height) ?? Promise.resolve(null)}
                            capturePass={(pass, width, height) => viewportRef.current?.capturePass(pass, width, height) ?? Promise.resolve(null)}
                            drawAnimationFrame={(timeSec, width, height) => viewportRef.current?.drawAnimationFrame(timeSec, width, height) ?? null}
                            finishOffscreen={() => viewportRef.current?.finishOffscreen()}
                            onCreateImageNode={async (request) => {
                                if (!onCreateImageNode) throw new Error(t("canvas.director3d.render.noCanvasHost"));
                                await onCreateImageNode(request);
                            }}
                            onCreateVideoChain={async (request) => {
                                if (!onCreateVideoChain) throw new Error(t("canvas.director3d.render.noCanvasHost"));
                                await onCreateVideoChain(request);
                            }}
                            onModelImported={(model: ImportedModel) => {
                                addObject("model", { modelAssetName: model.assetName, modelFormat: model.format }, model.fileName.replace(/\.[^.]+$/, "") || t("canvas.director3d.kinds.model"));
                                if (model.warnings.length) message.warning(model.warnings.join("；"));
                            }}
                            modelLoadErrors={Object.entries(modelLoadErrors)
                                .filter(([objectId]) => scene.objects.some((object) => object.id === objectId))
                                .map(([, errorMessage]) => errorMessage)}
                        />
                    ) : bottomPanel === "virtual" ? (
                        <DirectorVirtualCameraPanel
                            scene={scene}
                            onSceneChange={onSceneChange}
                            onPreviewCamera={(position, target) => {
                                setPreview({ kind: "virtual", position, target });
                                setViewMode("camera");
                            }}
                        />
                    ) : (
                        <SceneChatPanel scene={scene} onSceneChange={onSceneChange} callTextModel={callTextModel} />
                    )}
                </div>
            ) : null}
        </Modal>
    );
}
