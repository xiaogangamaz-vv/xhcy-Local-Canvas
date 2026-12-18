import { nanoid } from "nanoid";

import {
    createDirectorCamera,
    createDirectorObject,
    DIRECTOR_LIMITS,
    DIRECTOR_OBJECT_KINDS,
    DIRECTOR_POSE_KEYS,
    getActiveCamera,
    sanitizeDirectorScene,
    type DirectorAnimEasing,
    type DirectorAnimProperty,
    type DirectorCameraShot,
    type DirectorObjectKind,
    type DirectorPanorama,
    type DirectorPose,
    type DirectorSceneObject,
    type DirectorSceneState,
    type DirectorVec3,
} from "./scene";
import { DIRECTOR_PROPS, getDirectorProp } from "./props";

/**
 * 导演台 Agent 工具面（第五批泳道 D）：场景摘要 + 结构化 action 应用，纯函数层。
 * canvas-agent 的 canvas_get_director_scene / canvas_director_scene_action /
 * canvas_director_capture 经 canvas-agent-ops 的 director_* op 落到这里，与剧本
 * 三工具（script-tools）同口径：整单成败、失败逐条原文回执、锁定对象拒绝修改
 * （含解锁本身——解锁只能用户在编辑器里做，Agent 不代劳）。
 *
 * 截图不在本层：出图需要已挂载的 WebGL 视口。收尾批起节点面预览视口经
 * capture-registry 注册截图句柄，Agent 面板摘出 director_capture /
 * director_render_pass op 真渲染落图片节点；节点不在当前画布/预览未挂载时
 * 明示不可用并给手动替代路径（见 capture-registry），不冒充已截图。
 */

export const DIRECTOR_CAPTURE_UNAVAILABLE_REASON =
    "导演台截图当前不可用：该导演台节点不在当前打开的画布上，或其预览视口尚未挂载完成，Agent 拿不到渲染句柄。替代路径：请用户打开该画布（导演台节点可见）后重试，或在节点面上点「截图到画布」/打开导演台编辑器截图。";

export type DirectorSceneActionKind =
    | "add_object"
    | "update_object"
    | "remove_object"
    | "add_camera"
    | "update_camera"
    | "remove_camera"
    | "set_active_camera"
    | "add_group"
    | "remove_group"
    | "set_panorama"
    | "add_keyframe"
    | "remove_keyframe";

export const DIRECTOR_SCENE_ACTION_KINDS: DirectorSceneActionKind[] = [
    "add_object",
    "update_object",
    "remove_object",
    "add_camera",
    "update_camera",
    "remove_camera",
    "set_active_camera",
    "add_group",
    "remove_group",
    "set_panorama",
    "add_keyframe",
    "remove_keyframe",
];

/** 物体可写字段白名单（add 的 object 与 update 的 patch 共用；id/kind 另行处理）。 */
export type DirectorObjectPatch = Partial<
    Pick<
        DirectorSceneObject,
        | "name"
        | "position"
        | "rotationY"
        | "scale"
        | "color"
        | "visible"
        | "locked"
        | "groupId"
        | "propId"
        | "lightType"
        | "lightIntensity"
        | "crowdRows"
        | "crowdCols"
        | "crowdSpacing"
        | "bodyHeight"
        | "bodyBuild"
        | "groundSnap"
        | "modelAssetName"
        | "modelFormat"
    >
> & { pose?: Partial<DirectorPose> };

export type DirectorCameraPatch = Partial<Pick<DirectorCameraShot, "name" | "position" | "target" | "fov" | "followObjectId" | "lookAtObjectId">>;

export type DirectorSceneActionInput = {
    action: DirectorSceneActionKind;
    /** add_object：kind 必填，其余字段可选；id 可自带（重放幂等/提案内引用），缺省自动分配。 */
    object?: DirectorObjectPatch & { id?: string; kind?: DirectorObjectKind };
    /** update_object / remove_object 的目标物体 id。 */
    objectId?: string;
    /** update_object 的字段补丁（只改给出的字段）。 */
    patch?: DirectorObjectPatch;
    /** add_camera：字段全可选；id 可自带，缺省自动分配。 */
    camera?: DirectorCameraPatch & { id?: string };
    /** update_camera / remove_camera / set_active_camera 的目标机位 id。 */
    cameraId?: string;
    /** update_camera 的字段补丁。 */
    cameraPatch?: DirectorCameraPatch;
    /** add_group：name 必填，id 可自带。remove_group 用 groupId。 */
    group?: { id?: string; name?: string };
    groupId?: string;
    /** set_panorama：传对象设全景，传 null 清除。imageUrl 只接受 http(s)/本地地址，拒绝 data: 图片字节。 */
    panorama?: Partial<DirectorPanorama> | null;
    /** add_keyframe：轨道按 targetKind+targetId+property 定位，不存在则新建。 */
    keyframe?: {
        trackId?: string;
        targetKind?: "camera" | "object";
        targetId?: string;
        property?: DirectorAnimProperty;
        time?: number;
        value?: DirectorVec3 | number;
        easing?: DirectorAnimEasing;
    };
    /** remove_keyframe：trackId + keyframeId，或 trackId + time（二选一）。 */
    trackId?: string;
    keyframeId?: string;
    keyframeTime?: number;
};

const OBJECT_PATCH_KEYS = new Set([
    "name", "position", "rotationY", "scale", "color", "visible", "locked", "groupId", "propId",
    "lightType", "lightIntensity", "crowdRows", "crowdCols", "crowdSpacing", "bodyHeight",
    "bodyBuild", "groundSnap", "modelAssetName", "modelFormat", "pose",
]);
const CAMERA_PATCH_KEYS = new Set(["name", "position", "target", "fov", "followObjectId", "lookAtObjectId"]);
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const ANIM_PROPERTIES: DirectorAnimProperty[] = ["position", "target", "rotationY", "fov"];
const ANIM_EASINGS: DirectorAnimEasing[] = ["linear", "easeIn", "easeOut", "easeInOut", "step"];

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const round3 = (value: number) => Math.round(value * 1000) / 1000;
const vecText = (vec: DirectorVec3) => `[${vec.map(round3).join(", ")}]`;

function vec3Error(label: string, value: unknown): string | null {
    if (!Array.isArray(value) || value.length !== 3 || value.some((item) => typeof item !== "number" || !Number.isFinite(item))) {
        return `${label} 必须是 3 个有限数组成的 [x, y, z]（米），收到：${JSON.stringify(value)}`;
    }
    return null;
}

function numberError(label: string, value: unknown): string | null {
    return typeof value === "number" && Number.isFinite(value) ? null : `${label} 必须是有限数，收到：${JSON.stringify(value)}`;
}

/** 校验物体补丁：未知字段、类型错误逐条报错（不静默剥键）；合法返回 null。 */
function objectPatchErrors(patch: Record<string, unknown>, scene: DirectorSceneState, label: string): string[] {
    const errors: string[] = [];
    for (const key of Object.keys(patch)) {
        if (!OBJECT_PATCH_KEYS.has(key)) errors.push(`${label} 含未知字段 ${key}（可写字段：${[...OBJECT_PATCH_KEYS].join("、")}）`);
    }
    if (patch.name !== undefined && (typeof patch.name !== "string" || !patch.name.trim())) errors.push(`${label}.name 必须是非空字符串`);
    if (patch.position !== undefined) { const e = vec3Error(`${label}.position`, patch.position); if (e) errors.push(e); }
    if (patch.scale !== undefined) {
        const e = vec3Error(`${label}.scale`, patch.scale);
        if (e) errors.push(e);
        else if ((patch.scale as number[]).some((item) => item <= 0)) errors.push(`${label}.scale 每轴必须大于 0`);
    }
    if (patch.rotationY !== undefined) { const e = numberError(`${label}.rotationY`, patch.rotationY); if (e) errors.push(e); }
    if (patch.color !== undefined && (typeof patch.color !== "string" || !COLOR_PATTERN.test(patch.color))) errors.push(`${label}.color 必须是 #rrggbb 形式，收到：${JSON.stringify(patch.color)}`);
    for (const key of ["visible", "locked", "groundSnap"] as const) {
        if (patch[key] !== undefined && typeof patch[key] !== "boolean") errors.push(`${label}.${key} 必须是布尔值`);
    }
    if (patch.groupId !== undefined && patch.groupId !== null && !scene.groups.some((group) => group.id === patch.groupId)) {
        errors.push(`${label}.groupId 指向不存在的分组：${String(patch.groupId)}（先用 add_group 建分组，或传 null 移出分组）`);
    }
    if (patch.propId !== undefined && patch.propId !== null && !getDirectorProp(typeof patch.propId === "string" ? patch.propId : null)) {
        errors.push(
            `${label}.propId 不是道具库里的道具：${String(patch.propId)}（可写 propId：${DIRECTOR_PROPS.map((prop) => `${prop.id}=${prop.nameZh}`).join("、")}；传 null 清除）`,
        );
    }
    if (patch.lightType !== undefined && patch.lightType !== null && !["point", "spot", "directional"].includes(String(patch.lightType))) {
        errors.push(`${label}.lightType 只认 point/spot/directional，收到：${String(patch.lightType)}`);
    }
    for (const key of ["lightIntensity", "crowdRows", "crowdCols", "crowdSpacing", "bodyHeight", "bodyBuild"] as const) {
        if (patch[key] !== undefined) { const e = numberError(`${label}.${key}`, patch[key]); if (e) errors.push(e); }
    }
    if (patch.pose !== undefined) {
        if (!isRecord(patch.pose)) errors.push(`${label}.pose 必须是关节角对象（弧度）`);
        else {
            for (const [key, value] of Object.entries(patch.pose)) {
                if (!DIRECTOR_POSE_KEYS.includes(key as keyof DirectorPose)) errors.push(`${label}.pose 含未知关节 ${key}（可写：${DIRECTOR_POSE_KEYS.join("、")}）`);
                else { const e = numberError(`${label}.pose.${key}`, value); if (e) errors.push(e); }
            }
        }
    }
    return errors;
}

function cameraPatchErrors(patch: Record<string, unknown>, scene: DirectorSceneState, label: string): string[] {
    const errors: string[] = [];
    for (const key of Object.keys(patch)) {
        if (!CAMERA_PATCH_KEYS.has(key)) errors.push(`${label} 含未知字段 ${key}（可写字段：${[...CAMERA_PATCH_KEYS].join("、")}）`);
    }
    if (patch.name !== undefined && (typeof patch.name !== "string" || !patch.name.trim())) errors.push(`${label}.name 必须是非空字符串`);
    if (patch.position !== undefined) { const e = vec3Error(`${label}.position`, patch.position); if (e) errors.push(e); }
    if (patch.target !== undefined) { const e = vec3Error(`${label}.target`, patch.target); if (e) errors.push(e); }
    if (patch.fov !== undefined) { const e = numberError(`${label}.fov`, patch.fov); if (e) errors.push(e); }
    for (const key of ["followObjectId", "lookAtObjectId"] as const) {
        if (patch[key] !== undefined && patch[key] !== null && !scene.objects.some((object) => object.id === patch[key])) {
            errors.push(`${label}.${key} 指向不存在的物体：${String(patch[key])}`);
        }
    }
    return errors;
}

export type DirectorSceneSummary = {
    nodeId: string;
    title: string;
    objectCount: number;
    cameraCount: number;
    activeCameraId: string | null;
    objects: Array<Record<string, unknown>>;
    cameras: Array<Record<string, unknown>>;
    groups: Array<{ id: string; name: string; objectCount: number }>;
    panorama: { hasImage: boolean; imageUrl: string | null; rotationY: number; radius: number; skyColor: string } | null;
    animation: {
        durationSec: number;
        loop: boolean;
        trackCount: number;
        tracks: Array<{ id: string; targetKind: string; targetId: string; targetName: string; property: string; keyframeCount: number; keyframeTimes: number[] }>;
    };
    shotCount: number;
};

/** 场景摘要（get_director_scene 回执）：物体/机位/分组/全景/动画轨道概览，不带图片字节。 */
export function summarizeDirectorScene(nodeId: string, title: string, rawScene: unknown): DirectorSceneSummary {
    const scene = sanitizeDirectorScene(rawScene);
    const groupName = new Map(scene.groups.map((group) => [group.id, group.name]));
    const objectName = new Map(scene.objects.map((object) => [object.id, object.name]));
    const cameraName = new Map(scene.cameras.map((camera) => [camera.id, camera.name]));
    return {
        nodeId,
        title,
        objectCount: scene.objects.length,
        cameraCount: scene.cameras.length,
        activeCameraId: scene.activeCameraId,
        objects: scene.objects.map((object) => ({
            id: object.id,
            kind: object.kind,
            name: object.name,
            position: object.position.map(round3),
            rotationY: round3(object.rotationY),
            scale: object.scale.map(round3),
            color: object.color,
            visible: object.visible,
            locked: object.locked,
            groupId: object.groupId,
            groupName: object.groupId ? groupName.get(object.groupId) ?? null : null,
            ...(object.kind === "prop" ? { propId: object.propId } : {}),
            ...(object.kind === "light" ? { lightType: object.lightType, lightIntensity: object.lightIntensity } : {}),
            ...(object.kind === "crowd" ? { crowdRows: object.crowdRows, crowdCols: object.crowdCols, crowdSpacing: object.crowdSpacing } : {}),
            ...(object.kind === "character" ? { bodyHeight: object.bodyHeight, bodyBuild: object.bodyBuild, pose: object.pose } : {}),
            ...(object.kind === "model" ? { modelAssetName: object.modelAssetName, modelFormat: object.modelFormat } : {}),
            groundSnap: object.groundSnap,
        })),
        cameras: scene.cameras.map((camera) => ({
            id: camera.id,
            name: camera.name,
            position: camera.position.map(round3),
            target: camera.target.map(round3),
            fov: camera.fov,
            active: camera.id === scene.activeCameraId,
            followObjectId: camera.followObjectId,
            lookAtObjectId: camera.lookAtObjectId,
        })),
        groups: scene.groups.map((group) => ({ id: group.id, name: group.name, objectCount: scene.objects.filter((object) => object.groupId === group.id).length })),
        panorama: scene.panorama
            ? {
                  hasImage: Boolean(scene.panorama.imageUrl),
                  // data: 图片字节不回传，只报 hasImage；普通地址原样给。
                  imageUrl: scene.panorama.imageUrl && !scene.panorama.imageUrl.startsWith("data:") ? scene.panorama.imageUrl : null,
                  rotationY: round3(scene.panorama.rotationY),
                  radius: scene.panorama.radius,
                  skyColor: scene.panorama.skyColor,
              }
            : null,
        animation: {
            durationSec: scene.animation.durationSec,
            loop: scene.animation.loop,
            trackCount: scene.animation.tracks.length,
            tracks: scene.animation.tracks.map((track) => ({
                id: track.id,
                targetKind: track.targetKind,
                targetId: track.targetId,
                targetName: (track.targetKind === "camera" ? cameraName.get(track.targetId) : objectName.get(track.targetId)) ?? track.targetId,
                property: track.property,
                keyframeCount: track.keyframes.length,
                keyframeTimes: track.keyframes.map((frame) => frame.time),
            })),
        },
        shotCount: scene.shots.length,
    };
}

export type DirectorSceneActionResult = { scene: DirectorSceneState; summary: string[] } | { errors: string[] };

/**
 * 应用一条结构化导演台 action：整单成败，任一校验失败返回逐条 errors 且不改场景。
 * 锁定物体（object.locked）拒绝 update/remove/加关键帧，解锁也拒绝（仅用户在编辑器解锁）。
 * 结果经 sanitizeDirectorScene 收口（钳制/引用清理与编辑器读出同口径）。
 */
export function applyDirectorSceneAction(rawScene: unknown, input: DirectorSceneActionInput): DirectorSceneActionResult {
    const scene = sanitizeDirectorScene(rawScene);
    const action = input?.action;
    if (!DIRECTOR_SCENE_ACTION_KINDS.includes(action)) {
        return { errors: [`未知导演台 action：${String(action)}（只认 ${DIRECTOR_SCENE_ACTION_KINDS.join("、")}）`] };
    }
    const next: DirectorSceneState = JSON.parse(JSON.stringify(scene)) as DirectorSceneState;
    const summary: string[] = [];
    const lockedError = (object: DirectorSceneObject) => `物体「${object.name}」（${object.id}）已锁定，Agent 不能修改或删除；请让用户先在导演台编辑器里解锁`;

    switch (action) {
        case "add_object": {
            const raw = isRecord(input.object) ? input.object : {};
            const kind = raw.kind as DirectorObjectKind;
            if (!DIRECTOR_OBJECT_KINDS.includes(kind)) return { errors: [`add_object 的 object.kind 必填且只认 ${DIRECTOR_OBJECT_KINDS.join("、")}，收到：${String(raw.kind)}`] };
            if (scene.objects.length >= DIRECTOR_LIMITS.objects) return { errors: [`物体数量已达上限 ${DIRECTOR_LIMITS.objects}，不能再添加`] };
            const { id: _id, kind: _kind, ...patch } = raw;
            const errors = objectPatchErrors(patch, scene, "object");
            if (errors.length) return { errors };
            const id = typeof raw.id === "string" && raw.id ? raw.id : nanoid();
            if (scene.objects.some((object) => object.id === id)) return { errors: [`物体 id 已存在：${id}（重放同一调用时请先 get_director_scene 确认，不要重复添加）`] };
            const name = typeof patch.name === "string" && patch.name.trim() ? patch.name.trim() : `${kind}-${scene.objects.length + 1}`;
            const created = createDirectorObject(kind, name, Array.isArray(patch.position) ? (patch.position as DirectorVec3) : [0, 0, 0]);
            const merged: DirectorSceneObject = {
                ...created,
                ...(patch as DirectorObjectPatch),
                id,
                kind,
                name,
                pose: { ...created.pose, ...((patch.pose as Partial<DirectorPose> | undefined) || {}) },
            };
            next.objects = [...next.objects, merged];
            summary.push(`已添加物体「${name}」（${kind}，id=${id}）于 ${vecText(merged.position)}`);
            break;
        }
        case "update_object": {
            const target = scene.objects.find((object) => object.id === input.objectId);
            if (!target) return { errors: [`物体不存在：${String(input.objectId)}（先用 get_director_scene 确认物体 id）`] };
            if (target.locked) return { errors: [lockedError(target)] };
            const patch = isRecord(input.patch) ? input.patch : null;
            if (!patch || !Object.keys(patch).length) return { errors: ["update_object 需要非空 patch（只改给出的字段）"] };
            const errors = objectPatchErrors(patch, scene, "patch");
            if (errors.length) return { errors };
            next.objects = next.objects.map((object) =>
                object.id === target.id
                    ? { ...object, ...(patch as DirectorObjectPatch), id: object.id, kind: object.kind, pose: { ...object.pose, ...((patch.pose as Partial<DirectorPose> | undefined) || {}) } }
                    : object,
            );
            summary.push(`已更新物体「${target.name}」（${target.id}）：${Object.keys(patch).join("、")}`);
            break;
        }
        case "remove_object": {
            const target = scene.objects.find((object) => object.id === input.objectId);
            if (!target) return { errors: [`物体不存在：${String(input.objectId)}（先用 get_director_scene 确认物体 id）`] };
            if (target.locked) return { errors: [lockedError(target)] };
            next.objects = next.objects.filter((object) => object.id !== target.id);
            summary.push(`已删除物体「${target.name}」（${target.id}）`);
            break;
        }
        case "add_camera": {
            if (scene.cameras.length >= DIRECTOR_LIMITS.cameras) return { errors: [`机位数量已达上限 ${DIRECTOR_LIMITS.cameras}，不能再添加`] };
            const raw = isRecord(input.camera) ? input.camera : {};
            const { id: _id, ...patch } = raw;
            const errors = cameraPatchErrors(patch, scene, "camera");
            if (errors.length) return { errors };
            const id = typeof raw.id === "string" && raw.id ? raw.id : nanoid();
            if (scene.cameras.some((camera) => camera.id === id)) return { errors: [`机位 id 已存在：${id}`] };
            const name = typeof patch.name === "string" && patch.name.trim() ? patch.name.trim() : `机位${scene.cameras.length + 1}`;
            const created = createDirectorCamera(
                name,
                Array.isArray(patch.position) ? (patch.position as DirectorVec3) : undefined,
                Array.isArray(patch.target) ? (patch.target as DirectorVec3) : undefined,
                typeof patch.fov === "number" ? patch.fov : undefined,
            );
            next.cameras = [...next.cameras, { ...created, ...(patch as DirectorCameraPatch), id, name }];
            if (!next.activeCameraId) next.activeCameraId = id;
            summary.push(`已添加机位「${name}」（id=${id}）`);
            break;
        }
        case "update_camera": {
            const target = scene.cameras.find((camera) => camera.id === input.cameraId);
            if (!target) return { errors: [`机位不存在：${String(input.cameraId)}（先用 get_director_scene 确认机位 id）`] };
            const patch = isRecord(input.cameraPatch) ? input.cameraPatch : null;
            if (!patch || !Object.keys(patch).length) return { errors: ["update_camera 需要非空 cameraPatch（只改给出的字段）"] };
            const errors = cameraPatchErrors(patch, scene, "cameraPatch");
            if (errors.length) return { errors };
            next.cameras = next.cameras.map((camera) => (camera.id === target.id ? { ...camera, ...(patch as DirectorCameraPatch), id: camera.id } : camera));
            summary.push(`已更新机位「${target.name}」（${target.id}）：${Object.keys(patch).join("、")}`);
            break;
        }
        case "remove_camera": {
            const target = scene.cameras.find((camera) => camera.id === input.cameraId);
            if (!target) return { errors: [`机位不存在：${String(input.cameraId)}（先用 get_director_scene 确认机位 id）`] };
            next.cameras = next.cameras.filter((camera) => camera.id !== target.id);
            if (next.activeCameraId === target.id) next.activeCameraId = next.cameras[0]?.id ?? null;
            summary.push(`已删除机位「${target.name}」（${target.id}）${next.activeCameraId ? `，当前机位切到 ${next.activeCameraId}` : "，场景已无机位"}`);
            break;
        }
        case "set_active_camera": {
            const target = scene.cameras.find((camera) => camera.id === input.cameraId);
            if (!target) return { errors: [`机位不存在：${String(input.cameraId)}（先用 get_director_scene 确认机位 id）`] };
            next.activeCameraId = target.id;
            summary.push(`当前机位已设为「${target.name}」（${target.id}）`);
            break;
        }
        case "add_group": {
            const raw = isRecord(input.group) ? input.group : {};
            const name = typeof raw.name === "string" ? raw.name.trim() : "";
            if (!name) return { errors: ["add_group 需要 group.name（非空分组名）"] };
            const id = typeof raw.id === "string" && raw.id ? raw.id : nanoid();
            if (scene.groups.some((group) => group.id === id)) return { errors: [`分组 id 已存在：${id}`] };
            next.groups = [...next.groups, { id, name }];
            summary.push(`已添加分组「${name}」（id=${id}）；用 update_object 的 patch.groupId 把物体移入`);
            break;
        }
        case "remove_group": {
            const target = scene.groups.find((group) => group.id === input.groupId);
            if (!target) return { errors: [`分组不存在：${String(input.groupId)}`] };
            next.groups = next.groups.filter((group) => group.id !== target.id);
            next.objects = next.objects.map((object) => (object.groupId === target.id ? { ...object, groupId: null } : object));
            summary.push(`已删除分组「${target.name}」（${target.id}），组内物体移出分组（物体本身保留）`);
            break;
        }
        case "set_panorama": {
            if (input.panorama === null) {
                next.panorama = null;
                summary.push("已清除全景背景");
                break;
            }
            if (!isRecord(input.panorama)) return { errors: ["set_panorama 需要 panorama 对象（设全景）或 null（清除）"] };
            const raw = input.panorama;
            const errors: string[] = [];
            if (raw.imageUrl !== undefined && raw.imageUrl !== null) {
                if (typeof raw.imageUrl !== "string" || !raw.imageUrl) errors.push("panorama.imageUrl 必须是非空字符串或 null");
                else if (raw.imageUrl.startsWith("data:")) errors.push("panorama.imageUrl 不接受 data: 图片字节；请先把全景图落成画布图片节点/素材，再传它的地址引用");
            }
            if (raw.rotationY !== undefined) { const e = numberError("panorama.rotationY", raw.rotationY); if (e) errors.push(e); }
            if (raw.radius !== undefined) { const e = numberError("panorama.radius", raw.radius); if (e) errors.push(e); }
            if (raw.skyColor !== undefined && (typeof raw.skyColor !== "string" || !COLOR_PATTERN.test(raw.skyColor))) errors.push("panorama.skyColor 必须是 #rrggbb 形式");
            if (errors.length) return { errors };
            next.panorama = { imageUrl: null, rotationY: 0, radius: 30, skyColor: "#171512", ...(scene.panorama || {}), ...raw };
            summary.push(`已设置全景背景${next.panorama.imageUrl ? "（带全景图）" : "（仅天空色）"}`);
            break;
        }
        case "add_keyframe": {
            const raw = isRecord(input.keyframe) ? input.keyframe : {};
            const errors: string[] = [];
            const targetKind = raw.targetKind;
            const targetId = typeof raw.targetId === "string" ? raw.targetId : "";
            const property = raw.property as DirectorAnimProperty;
            if (targetKind !== "camera" && targetKind !== "object") errors.push(`keyframe.targetKind 只认 camera/object，收到：${String(targetKind)}`);
            if (!ANIM_PROPERTIES.includes(property)) errors.push(`keyframe.property 只认 ${ANIM_PROPERTIES.join("、")}，收到：${String(property)}`);
            if (typeof raw.time !== "number" || !Number.isFinite(raw.time) || raw.time < 0 || raw.time > scene.animation.durationSec) {
                errors.push(`keyframe.time 必须是 0–${scene.animation.durationSec} 秒（动画总时长）内的有限数，收到：${JSON.stringify(raw.time)}`);
            }
            const vecProperty = property === "position" || property === "target";
            if (vecProperty) { const e = vec3Error("keyframe.value", raw.value); if (e) errors.push(e); }
            else if (ANIM_PROPERTIES.includes(property)) { const e = numberError("keyframe.value", raw.value); if (e) errors.push(e); }
            if (raw.easing !== undefined && !ANIM_EASINGS.includes(raw.easing as DirectorAnimEasing)) errors.push(`keyframe.easing 只认 ${ANIM_EASINGS.join("、")}`);
            if (targetKind === "camera" && !scene.cameras.some((camera) => camera.id === targetId)) errors.push(`关键帧目标机位不存在：${targetId}`);
            if (targetKind === "object") {
                const target = scene.objects.find((object) => object.id === targetId);
                if (!target) errors.push(`关键帧目标物体不存在：${targetId}`);
                else if (target.locked) errors.push(lockedError(target));
            }
            if (property === "target" && targetKind === "object") errors.push("keyframe.property=target 只适用于机位（注视点）；物体请用 position/rotationY");
            if (property === "fov" && targetKind === "object") errors.push("keyframe.property=fov 只适用于机位；物体请用 position/rotationY");
            if (errors.length) return { errors };
            const existing = next.animation.tracks.find(
                (track) => (typeof raw.trackId === "string" && raw.trackId ? track.id === raw.trackId : track.targetKind === targetKind && track.targetId === targetId && track.property === property),
            );
            if (typeof raw.trackId === "string" && raw.trackId && !existing) return { errors: [`动画轨道不存在：${raw.trackId}（先用 get_director_scene 确认轨道 id，或不传 trackId 按目标+属性定位/新建）`] };
            if (!existing && next.animation.tracks.length >= DIRECTOR_LIMITS.tracks) return { errors: [`动画轨道数量已达上限 ${DIRECTOR_LIMITS.tracks}`] };
            if (existing && existing.keyframes.length >= DIRECTOR_LIMITS.keyframesPerTrack) return { errors: [`轨道 ${existing.id} 关键帧已达上限 ${DIRECTOR_LIMITS.keyframesPerTrack}`] };
            const frame = {
                id: nanoid(),
                time: raw.time as number,
                value: raw.value as DirectorVec3 | number,
                easing: (raw.easing as DirectorAnimEasing | undefined) || "easeInOut",
            };
            if (existing) {
                existing.keyframes = [...existing.keyframes.filter((item) => item.time !== frame.time), frame].sort((a, b) => a.time - b.time);
                summary.push(`已在轨道 ${existing.id}（${targetKind} ${targetId} 的 ${property}）写入 ${frame.time}s 关键帧`);
            } else {
                const track = { id: nanoid(), targetKind: targetKind as "camera" | "object", targetId, property, keyframes: [frame] };
                next.animation.tracks = [...next.animation.tracks, track];
                summary.push(`已新建动画轨道 ${track.id}（${targetKind} ${targetId} 的 ${property}）并写入 ${frame.time}s 关键帧`);
            }
            break;
        }
        case "remove_keyframe": {
            const track = next.animation.tracks.find((item) => item.id === input.trackId);
            if (!track) return { errors: [`动画轨道不存在：${String(input.trackId)}（先用 get_director_scene 确认轨道 id）`] };
            const before = track.keyframes.length;
            if (typeof input.keyframeId === "string" && input.keyframeId) track.keyframes = track.keyframes.filter((frame) => frame.id !== input.keyframeId);
            else if (typeof input.keyframeTime === "number") track.keyframes = track.keyframes.filter((frame) => frame.time !== input.keyframeTime);
            else return { errors: ["remove_keyframe 需要 keyframeId 或 keyframeTime 定位要删的关键帧"] };
            if (track.keyframes.length === before) return { errors: [`轨道 ${track.id} 上没有匹配的关键帧（keyframeId=${String(input.keyframeId)}，keyframeTime=${String(input.keyframeTime)}）`] };
            summary.push(`已从轨道 ${track.id} 删除关键帧（剩 ${track.keyframes.length} 个）`);
            break;
        }
    }
    return { scene: sanitizeDirectorScene(next), summary };
}

/** 当前机位名（capture 回执/摘要文案用）；无机位返回 null。 */
export function directorActiveCameraName(rawScene: unknown): string | null {
    return getActiveCamera(sanitizeDirectorScene(rawScene))?.name ?? null;
}
