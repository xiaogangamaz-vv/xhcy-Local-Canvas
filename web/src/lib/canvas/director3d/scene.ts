import { nanoid } from "nanoid";

// 3D 导演台场景状态模型（纯数据层，不依赖 three.js）。v2（第五批）：道具/灯光/空对象/
// 群众阵列、显隐锁定分组、角色体型与关节姿势、机位跟随注视、全景背景、截图列表、
// 动画时间轴轨道。场景挂在导演台节点 metadata.directorScene 随项目持久化；读出经
// sanitizeDirectorScene 消毒（v1 数据直接升级，非法条目逐项丢弃、非法字段回退默认）。

export type DirectorVec3 = [number, number, number];

export type DirectorObjectKind = "box" | "cylinder" | "sphere" | "character" | "prop" | "light" | "empty" | "crowd" | "model";

/** 角色关节角（弧度，绕 X 轴俯仰为主；headYaw 为头部左右转）。 */
export type DirectorPose = {
    headPitch: number;
    headYaw: number;
    torsoPitch: number;
    armLeftPitch: number;
    armRightPitch: number;
    armLeftSpread: number;
    armRightSpread: number;
    legLeftPitch: number;
    legRightPitch: number;
};

export const DIRECTOR_POSE_KEYS: Array<keyof DirectorPose> = [
    "headPitch",
    "headYaw",
    "torsoPitch",
    "armLeftPitch",
    "armRightPitch",
    "armLeftSpread",
    "armRightSpread",
    "legLeftPitch",
    "legRightPitch",
];

export function createNeutralPose(): DirectorPose {
    return { headPitch: 0, headYaw: 0, torsoPitch: 0, armLeftPitch: 0, armRightPitch: 0, armLeftSpread: 0.08, armRightSpread: 0.08, legLeftPitch: 0, legRightPitch: 0 };
}

export type DirectorSceneObject = {
    id: string;
    kind: DirectorObjectKind;
    name: string;
    position: DirectorVec3;
    /** 绕 Y 轴旋转（弧度）。 */
    rotationY: number;
    scale: DirectorVec3;
    color: string;
    visible: boolean;
    locked: boolean;
    groupId: string | null;
    /** kind=prop 时的道具目录 id（见 props.ts）；其余为 null。 */
    propId: string | null;
    /** kind=light：灯光类型与强度（强度 0–5，渲染层映射到 three 光源）。 */
    lightType: "point" | "spot" | "directional" | null;
    lightIntensity: number;
    /** kind=crowd：阵列行列与间距（米）。 */
    crowdRows: number;
    crowdCols: number;
    crowdSpacing: number;
    /** kind=character：身高（米，1.2–2.2）与体型胖瘦（0.6–1.8 倍宽）。 */
    bodyHeight: number;
    bodyBuild: number;
    pose: DirectorPose;
    /** 地面吸附：编辑时 Y 钳到 0（脚底贴地）。 */
    groundSnap: boolean;
    /** kind=model：导入模型在本地资产中的引用名与格式（glb/gltf/obj/ply-splat）。 */
    modelAssetName: string | null;
    modelFormat: "glb" | "gltf" | "obj" | "ply-splat" | null;
};

export type DirectorCameraShot = {
    id: string;
    name: string;
    position: DirectorVec3;
    target: DirectorVec3;
    /** 垂直视场角（度）。 */
    fov: number;
    /** 跟随目标物体 id：机位位置随目标平移保持相对偏移；null 不跟随。 */
    followObjectId: string | null;
    /** 注视目标物体 id：target 实时取目标位置+1.4m 高；null 用固定 target。 */
    lookAtObjectId: string | null;
};

export type DirectorSceneGroup = { id: string; name: string };

export type DirectorPanorama = {
    /** 全景图来源：连入图片节点的资源地址或上传后的本地地址；null 仅天空色。 */
    imageUrl: string | null;
    rotationY: number;
    radius: number;
    skyColor: string;
};

/** 截图列表条目：图本身落画布图片节点，这里只记机位与时间供列表管理。 */
export type DirectorShotRecord = { id: string; cameraId: string | null; cameraName: string; createdAt: string; nodeId: string | null };

export type DirectorAnimProperty = "position" | "target" | "rotationY" | "fov";
export type DirectorAnimEasing = "linear" | "easeIn" | "easeOut" | "easeInOut" | "step";

export type DirectorKeyframe = {
    id: string;
    /** 秒，0–durationSec。 */
    time: number;
    /** position/target 为 Vec3，rotationY/fov 为数值。 */
    value: DirectorVec3 | number;
    easing: DirectorAnimEasing;
};

export type DirectorAnimTrack = {
    id: string;
    targetKind: "camera" | "object";
    targetId: string;
    property: DirectorAnimProperty;
    keyframes: DirectorKeyframe[];
};

export type DirectorAnimation = {
    durationSec: number;
    loop: boolean;
    tracks: DirectorAnimTrack[];
};

export type DirectorSceneState = {
    version: 2;
    objects: DirectorSceneObject[];
    cameras: DirectorCameraShot[];
    activeCameraId: string | null;
    groups: DirectorSceneGroup[];
    panorama: DirectorPanorama | null;
    shots: DirectorShotRecord[];
    animation: DirectorAnimation;
};

export const DIRECTOR_OBJECT_KINDS: DirectorObjectKind[] = ["box", "cylinder", "sphere", "character", "prop", "light", "empty", "crowd", "model"];

/** 边界值（交付说明披露）：物体 200、机位 32、截图记录 100、轨道 64、单轨关键帧 200、动画时长上限 120 秒。 */
export const DIRECTOR_LIMITS = { objects: 200, cameras: 32, shots: 100, tracks: 64, keyframesPerTrack: 200, maxDurationSec: 120 } as const;

const KIND_COLORS: Record<DirectorObjectKind, string> = {
    box: "#60a5fa",
    cylinder: "#34d399",
    sphere: "#f472b6",
    character: "#eab308",
    prop: "#a78bfa",
    light: "#fbbf24",
    empty: "#94a3b8",
    crowd: "#38bdf8",
    model: "#fb923c",
};

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

function finite(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function sanitizeVec3(value: unknown, fallback: DirectorVec3): DirectorVec3 {
    if (!Array.isArray(value)) return [...fallback];
    return [finite(value[0], fallback[0]), finite(value[1], fallback[1]), finite(value[2], fallback[2])];
}

function sanitizeScale(value: unknown): DirectorVec3 {
    const scale = sanitizeVec3(value, [1, 1, 1]);
    return [scale[0] > 0 ? scale[0] : 1, scale[1] > 0 ? scale[1] : 1, scale[2] > 0 ? scale[2] : 1];
}

function sanitizePose(value: unknown): DirectorPose {
    const pose = createNeutralPose();
    if (!value || typeof value !== "object") return pose;
    const raw = value as Partial<DirectorPose>;
    for (const key of DIRECTOR_POSE_KEYS) pose[key] = clamp(finite(raw[key], pose[key]), -Math.PI, Math.PI);
    return pose;
}

function sanitizeObject(value: unknown): DirectorSceneObject | null {
    if (!value || typeof value !== "object") return null;
    const raw = value as Partial<DirectorSceneObject>;
    if (typeof raw.id !== "string" || !raw.id) return null;
    if (!DIRECTOR_OBJECT_KINDS.includes(raw.kind as DirectorObjectKind)) return null;
    const kind = raw.kind as DirectorObjectKind;
    const groundSnap = raw.groundSnap === true;
    const position = sanitizeVec3(raw.position, [0, 0, 0]);
    if (groundSnap) position[1] = 0;
    return {
        id: raw.id,
        kind,
        name: typeof raw.name === "string" && raw.name ? raw.name : raw.id,
        position,
        rotationY: finite(raw.rotationY, 0),
        scale: sanitizeScale(raw.scale),
        color: typeof raw.color === "string" && COLOR_PATTERN.test(raw.color) ? raw.color : KIND_COLORS[kind],
        visible: raw.visible !== false,
        locked: raw.locked === true,
        groupId: typeof raw.groupId === "string" && raw.groupId ? raw.groupId : null,
        propId: typeof raw.propId === "string" && raw.propId ? raw.propId : null,
        lightType: raw.lightType === "point" || raw.lightType === "spot" || raw.lightType === "directional" ? raw.lightType : kind === "light" ? "point" : null,
        lightIntensity: clamp(finite(raw.lightIntensity, 1.2), 0, 5),
        crowdRows: Math.round(clamp(finite(raw.crowdRows, 3), 1, 20)),
        crowdCols: Math.round(clamp(finite(raw.crowdCols, 4), 1, 20)),
        crowdSpacing: clamp(finite(raw.crowdSpacing, 0.9), 0.3, 5),
        bodyHeight: clamp(finite(raw.bodyHeight, 1.75), 1.2, 2.2),
        bodyBuild: clamp(finite(raw.bodyBuild, 1), 0.6, 1.8),
        pose: sanitizePose(raw.pose),
        groundSnap,
        modelAssetName: typeof raw.modelAssetName === "string" && raw.modelAssetName ? raw.modelAssetName : null,
        modelFormat: raw.modelFormat === "glb" || raw.modelFormat === "gltf" || raw.modelFormat === "obj" || raw.modelFormat === "ply-splat" ? raw.modelFormat : null,
    };
}

function sanitizeCamera(value: unknown): DirectorCameraShot | null {
    if (!value || typeof value !== "object") return null;
    const raw = value as Partial<DirectorCameraShot>;
    if (typeof raw.id !== "string" || !raw.id) return null;
    return {
        id: raw.id,
        name: typeof raw.name === "string" && raw.name ? raw.name : raw.id,
        position: sanitizeVec3(raw.position, [4, 2.5, 6]),
        target: sanitizeVec3(raw.target, [0, 1, 0]),
        fov: clamp(finite(raw.fov, 40), 10, 120),
        followObjectId: typeof raw.followObjectId === "string" && raw.followObjectId ? raw.followObjectId : null,
        lookAtObjectId: typeof raw.lookAtObjectId === "string" && raw.lookAtObjectId ? raw.lookAtObjectId : null,
    };
}

function sanitizePanorama(value: unknown): DirectorPanorama | null {
    if (!value || typeof value !== "object") return null;
    const raw = value as Partial<DirectorPanorama>;
    return {
        imageUrl: typeof raw.imageUrl === "string" && raw.imageUrl ? raw.imageUrl : null,
        rotationY: finite(raw.rotationY, 0),
        radius: clamp(finite(raw.radius, 30), 8, 80),
        skyColor: typeof raw.skyColor === "string" && COLOR_PATTERN.test(raw.skyColor) ? raw.skyColor : "#171512",
    };
}

function sanitizeAnimation(value: unknown): DirectorAnimation {
    const fallback: DirectorAnimation = { durationSec: 6, loop: false, tracks: [] };
    if (!value || typeof value !== "object") return fallback;
    const raw = value as Partial<DirectorAnimation>;
    const durationSec = clamp(finite(raw.durationSec, 6), 0.5, DIRECTOR_LIMITS.maxDurationSec);
    const tracks: DirectorAnimTrack[] = [];
    for (const item of Array.isArray(raw.tracks) ? raw.tracks : []) {
        if (tracks.length >= DIRECTOR_LIMITS.tracks) break;
        if (!item || typeof item !== "object") continue;
        const track = item as Partial<DirectorAnimTrack>;
        if (typeof track.id !== "string" || !track.id || typeof track.targetId !== "string" || !track.targetId) continue;
        if (track.targetKind !== "camera" && track.targetKind !== "object") continue;
        if (!["position", "target", "rotationY", "fov"].includes(track.property as string)) continue;
        const property = track.property as DirectorAnimProperty;
        const keyframes: DirectorKeyframe[] = [];
        for (const frame of Array.isArray(track.keyframes) ? track.keyframes : []) {
            if (keyframes.length >= DIRECTOR_LIMITS.keyframesPerTrack) break;
            if (!frame || typeof frame !== "object") continue;
            const kf = frame as Partial<DirectorKeyframe>;
            if (typeof kf.id !== "string" || !kf.id) continue;
            const vec = property === "position" || property === "target";
            keyframes.push({
                id: kf.id,
                time: clamp(finite(kf.time, 0), 0, durationSec),
                value: vec ? sanitizeVec3(kf.value, [0, 0, 0]) : finite(kf.value as number, property === "fov" ? 40 : 0),
                easing: ["linear", "easeIn", "easeOut", "easeInOut", "step"].includes(kf.easing as string) ? (kf.easing as DirectorAnimEasing) : "easeInOut",
            });
        }
        keyframes.sort((a, b) => a.time - b.time);
        tracks.push({ id: track.id, targetKind: track.targetKind, targetId: track.targetId, property, keyframes });
    }
    return { durationSec, loop: raw.loop === true, tracks };
}

export function createDirectorObject(kind: DirectorObjectKind, name: string, position: DirectorVec3 = [0, 0, 0], extra: Partial<DirectorSceneObject> = {}): DirectorSceneObject {
    const base = sanitizeObject({ id: nanoid(), kind, name, position, color: KIND_COLORS[kind] });
    return { ...(base as DirectorSceneObject), ...extra };
}

export function createDirectorCamera(name: string, position: DirectorVec3 = [4, 2.5, 6], target: DirectorVec3 = [0, 1, 0], fov = 40): DirectorCameraShot {
    return { id: nanoid(), name, position, target, fov, followObjectId: null, lookAtObjectId: null };
}

/** 新建导演台节点的初始场景：一名角色站在原点、一件道具在旁、一个默认机位。 */
export function createDefaultDirectorScene(): DirectorSceneState {
    const character = createDirectorObject("character", "角色1", [0, 0, 0]);
    const prop = createDirectorObject("box", "道具1", [1.4, 0, 0.4]);
    const camera = createDirectorCamera("机位1");
    return { version: 2, objects: [character, prop], cameras: [camera], activeCameraId: camera.id, groups: [], panorama: null, shots: [], animation: { durationSec: 6, loop: false, tracks: [] } };
}

export function sanitizeDirectorScene(value: unknown): DirectorSceneState {
    if (!value || typeof value !== "object") return createDefaultDirectorScene();
    const raw = value as Partial<DirectorSceneState>;
    const groups: DirectorSceneGroup[] = (Array.isArray(raw.groups) ? raw.groups : [])
        .filter((g): g is DirectorSceneGroup => Boolean(g) && typeof g === "object" && typeof (g as DirectorSceneGroup).id === "string" && Boolean((g as DirectorSceneGroup).id))
        .map((g) => ({ id: g.id, name: typeof g.name === "string" && g.name ? g.name : g.id }));
    const groupIds = new Set(groups.map((g) => g.id));
    const objects = (Array.isArray(raw.objects) ? raw.objects : [])
        .map(sanitizeObject)
        .filter((item): item is DirectorSceneObject => item !== null)
        .slice(0, DIRECTOR_LIMITS.objects)
        .map((object) => (object.groupId && !groupIds.has(object.groupId) ? { ...object, groupId: null } : object));
    const objectIds = new Set(objects.map((o) => o.id));
    const cameras = (Array.isArray(raw.cameras) ? raw.cameras : [])
        .map(sanitizeCamera)
        .filter((item): item is DirectorCameraShot => item !== null)
        .slice(0, DIRECTOR_LIMITS.cameras)
        .map((camera) => ({
            ...camera,
            followObjectId: camera.followObjectId && objectIds.has(camera.followObjectId) ? camera.followObjectId : null,
            lookAtObjectId: camera.lookAtObjectId && objectIds.has(camera.lookAtObjectId) ? camera.lookAtObjectId : null,
        }));
    const activeCameraId = cameras.some((camera) => camera.id === raw.activeCameraId) ? (raw.activeCameraId as string) : (cameras[0]?.id ?? null);
    const shots: DirectorShotRecord[] = (Array.isArray(raw.shots) ? raw.shots : [])
        .filter((s): s is DirectorShotRecord => Boolean(s) && typeof s === "object" && typeof (s as DirectorShotRecord).id === "string" && Boolean((s as DirectorShotRecord).id))
        .map((s) => ({
            id: s.id,
            cameraId: typeof s.cameraId === "string" ? s.cameraId : null,
            cameraName: typeof s.cameraName === "string" && s.cameraName ? s.cameraName : "机位",
            createdAt: typeof s.createdAt === "string" ? s.createdAt : "",
            nodeId: typeof s.nodeId === "string" ? s.nodeId : null,
        }))
        .slice(-DIRECTOR_LIMITS.shots);
    const animation = sanitizeAnimation(raw.animation);
    animation.tracks = animation.tracks.filter((track) => (track.targetKind === "camera" ? cameras.some((c) => c.id === track.targetId) : objectIds.has(track.targetId)));
    return { version: 2, objects, cameras, activeCameraId, groups, panorama: sanitizePanorama(raw.panorama), shots, animation };
}

export function getActiveCamera(scene: DirectorSceneState): DirectorCameraShot | null {
    return scene.cameras.find((camera) => camera.id === scene.activeCameraId) ?? scene.cameras[0] ?? null;
}

/** 垂直 FOV ↔ 全画幅等效焦距（mm，传感器高 24mm）。 */
export function fovToFocalMm(fov: number): number {
    return Math.round((12 / Math.tan(((fov * Math.PI) / 180) / 2)) * 10) / 10;
}

export function focalMmToFov(mm: number): number {
    return clamp((2 * Math.atan(12 / Math.max(4, mm)) * 180) / Math.PI, 10, 120);
}
