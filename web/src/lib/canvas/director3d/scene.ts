import { nanoid } from "nanoid";

// 3D 导演台一期的场景状态模型（纯数据层，不依赖 three.js）。
// 场景挂在导演台节点的 metadata.directorScene 上随项目一起持久化：物体/机位都是
// 小体积数值数据，不需要单独的存储通道。读出时一律经 sanitizeDirectorScene 消毒，
// 非法条目逐项丢弃、非法字段回退默认值，不整份拒绝（与分镜镜像/参考角色同口径）。

export type DirectorVec3 = [number, number, number];

export type DirectorObjectKind = "box" | "cylinder" | "sphere" | "character";

export type DirectorSceneObject = {
    id: string;
    kind: DirectorObjectKind;
    name: string;
    position: DirectorVec3;
    /** 绕 Y 轴旋转（弧度）。一期只做 Y 轴旋转，俯仰/翻滚留二期。 */
    rotationY: number;
    scale: DirectorVec3;
    color: string;
};

export type DirectorCameraShot = {
    id: string;
    name: string;
    position: DirectorVec3;
    target: DirectorVec3;
    /** 垂直视场角（度）。 */
    fov: number;
};

export type DirectorSceneState = {
    version: 1;
    objects: DirectorSceneObject[];
    cameras: DirectorCameraShot[];
    activeCameraId: string | null;
};

export const DIRECTOR_OBJECT_KINDS: DirectorObjectKind[] = ["box", "cylinder", "sphere", "character"];

const KIND_COLORS: Record<DirectorObjectKind, string> = {
    box: "#60a5fa",
    cylinder: "#34d399",
    sphere: "#f472b6",
    character: "#eab308",
};

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

function finite(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function sanitizeVec3(value: unknown, fallback: DirectorVec3): DirectorVec3 {
    if (!Array.isArray(value)) return [...fallback];
    return [finite(value[0], fallback[0]), finite(value[1], fallback[1]), finite(value[2], fallback[2])];
}

function sanitizeScale(value: unknown): DirectorVec3 {
    const scale = sanitizeVec3(value, [1, 1, 1]);
    return [scale[0] > 0 ? scale[0] : 1, scale[1] > 0 ? scale[1] : 1, scale[2] > 0 ? scale[2] : 1];
}

function sanitizeObject(value: unknown): DirectorSceneObject | null {
    if (!value || typeof value !== "object") return null;
    const raw = value as Partial<DirectorSceneObject>;
    if (typeof raw.id !== "string" || !raw.id) return null;
    if (!DIRECTOR_OBJECT_KINDS.includes(raw.kind as DirectorObjectKind)) return null;
    const kind = raw.kind as DirectorObjectKind;
    return {
        id: raw.id,
        kind,
        name: typeof raw.name === "string" && raw.name ? raw.name : raw.id,
        position: sanitizeVec3(raw.position, [0, 0, 0]),
        rotationY: finite(raw.rotationY, 0),
        scale: sanitizeScale(raw.scale),
        color: typeof raw.color === "string" && COLOR_PATTERN.test(raw.color) ? raw.color : KIND_COLORS[kind],
    };
}

function sanitizeCamera(value: unknown): DirectorCameraShot | null {
    if (!value || typeof value !== "object") return null;
    const raw = value as Partial<DirectorCameraShot>;
    if (typeof raw.id !== "string" || !raw.id) return null;
    const fov = finite(raw.fov, 40);
    return {
        id: raw.id,
        name: typeof raw.name === "string" && raw.name ? raw.name : raw.id,
        position: sanitizeVec3(raw.position, [4, 2.5, 6]),
        target: sanitizeVec3(raw.target, [0, 1, 0]),
        // 视场角只接受物理上成立的范围，越界按消毒口径钳制而不是整条丢弃。
        fov: Math.min(120, Math.max(10, fov)),
    };
}

export function createDirectorObject(kind: DirectorObjectKind, name: string, position: DirectorVec3 = [0, 0, 0]): DirectorSceneObject {
    return { id: nanoid(), kind, name, position, rotationY: 0, scale: [1, 1, 1], color: KIND_COLORS[kind] };
}

export function createDirectorCamera(name: string, position: DirectorVec3 = [4, 2.5, 6], target: DirectorVec3 = [0, 1, 0], fov = 40): DirectorCameraShot {
    return { id: nanoid(), name, position, target, fov };
}

/** 新建导演台节点的初始场景：一名角色站在原点、一件道具在旁、一个默认机位。 */
export function createDefaultDirectorScene(): DirectorSceneState {
    const character = createDirectorObject("character", "角色1", [0, 0, 0]);
    const prop = createDirectorObject("box", "道具1", [1.4, 0, 0.4]);
    const camera = createDirectorCamera("机位1");
    return { version: 1, objects: [character, prop], cameras: [camera], activeCameraId: camera.id };
}

export function sanitizeDirectorScene(value: unknown): DirectorSceneState {
    if (!value || typeof value !== "object") return createDefaultDirectorScene();
    const raw = value as Partial<DirectorSceneState>;
    const objects = (Array.isArray(raw.objects) ? raw.objects : []).map(sanitizeObject).filter((item): item is DirectorSceneObject => item !== null);
    const cameras = (Array.isArray(raw.cameras) ? raw.cameras : []).map(sanitizeCamera).filter((item): item is DirectorCameraShot => item !== null);
    const activeCameraId = cameras.some((camera) => camera.id === raw.activeCameraId) ? (raw.activeCameraId as string) : (cameras[0]?.id ?? null);
    return { version: 1, objects, cameras, activeCameraId };
}

export function getActiveCamera(scene: DirectorSceneState): DirectorCameraShot | null {
    return scene.cameras.find((camera) => camera.id === scene.activeCameraId) ?? scene.cameras[0] ?? null;
}
