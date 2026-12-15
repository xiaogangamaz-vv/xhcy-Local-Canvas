import { nanoid } from "nanoid";

import { DIRECTOR_LIMITS, type DirectorCameraShot, type DirectorSceneObject, type DirectorSceneState, type DirectorShotRecord, type DirectorVec3 } from "./scene";

// 导演台场景纯逻辑操作（复制/粘贴、分组批量、多选批量、截图记录、机位跟随/注视解析、
// 物体搜索过滤）。全部是不可变变换，编辑器与视口共用，单测覆盖。

/** 深拷贝物体并换新 id（粘贴/副本）；offset 平移位置，nameSuffix 追加到名字。 */
export function cloneDirectorObjects(objects: DirectorSceneObject[], offset: DirectorVec3, nameSuffix = ""): DirectorSceneObject[] {
    return objects.map((object) => ({
        ...object,
        id: nanoid(),
        name: nameSuffix ? `${object.name}${nameSuffix}` : object.name,
        position: [object.position[0] + offset[0], object.groundSnap ? 0 : object.position[1] + offset[1], object.position[2] + offset[2]],
        scale: [...object.scale],
        pose: { ...object.pose },
    }));
}

/** 把克隆结果并入场景（受物体上限钳制，超出部分丢弃并在返回值里报告实际加入数）。 */
export function addClonedObjects(scene: DirectorSceneState, clones: DirectorSceneObject[]): { scene: DirectorSceneState; addedIds: string[] } {
    const room = Math.max(0, DIRECTOR_LIMITS.objects - scene.objects.length);
    const accepted = clones.slice(0, room);
    return { scene: { ...scene, objects: [...scene.objects, ...accepted] }, addedIds: accepted.map((object) => object.id) };
}

/** 多选批量修改：只允许同步颜色/显隐/锁定/地面吸附/归组（位置等个体属性不批量）。 */
export type DirectorBatchPatch = Partial<Pick<DirectorSceneObject, "color" | "visible" | "locked" | "groundSnap" | "groupId">>;

export function patchDirectorObjects(scene: DirectorSceneState, ids: Iterable<string>, patch: DirectorBatchPatch): DirectorSceneState {
    const idSet = new Set(ids);
    if (idSet.size === 0) return scene;
    return {
        ...scene,
        objects: scene.objects.map((object) => {
            if (!idSet.has(object.id)) return object;
            const next = { ...object, ...patch };
            if (next.groundSnap) next.position = [next.position[0], 0, next.position[2]];
            return next;
        }),
    };
}

/** 分组批量：组内全部物体同步显隐/锁定。 */
export function patchDirectorGroup(scene: DirectorSceneState, groupId: string, patch: Partial<Pick<DirectorSceneObject, "visible" | "locked">>): DirectorSceneState {
    return patchDirectorObjects(
        scene,
        scene.objects.filter((object) => object.groupId === groupId).map((object) => object.id),
        patch,
    );
}

export function createDirectorGroup(scene: DirectorSceneState, name: string): { scene: DirectorSceneState; groupId: string } {
    const groupId = nanoid();
    return { scene: { ...scene, groups: [...scene.groups, { id: groupId, name }] }, groupId };
}

export function renameDirectorGroup(scene: DirectorSceneState, groupId: string, name: string): DirectorSceneState {
    return { ...scene, groups: scene.groups.map((group) => (group.id === groupId ? { ...group, name } : group)) };
}

/** 删组不删物体：组内物体回到未分组。 */
export function removeDirectorGroup(scene: DirectorSceneState, groupId: string): DirectorSceneState {
    return {
        ...scene,
        groups: scene.groups.filter((group) => group.id !== groupId),
        objects: scene.objects.map((object) => (object.groupId === groupId ? { ...object, groupId: null } : object)),
    };
}

/** 物体搜索过滤：名字子串（大小写不敏感），空查询返回全部。 */
export function filterDirectorObjects(objects: DirectorSceneObject[], query: string): DirectorSceneObject[] {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return objects;
    return objects.filter((object) => object.name.toLowerCase().includes(keyword));
}

/** 截图记录追加（上限 DIRECTOR_LIMITS.shots，超出丢最旧）。 */
export function appendDirectorShot(scene: DirectorSceneState, record: Omit<DirectorShotRecord, "id">): DirectorSceneState {
    const shots = [...scene.shots, { ...record, id: nanoid() }].slice(-DIRECTOR_LIMITS.shots);
    return { ...scene, shots };
}

/**
 * 机位跟随：目标物体平移 delta 时，跟随机位的存储位置同步平移（保持相对偏移）。
 * 在数据层落账而非渲染层临时偏移，保证预览/截图/持久化三处口径一致。
 */
export function shiftFollowingCameras(scene: DirectorSceneState, objectId: string, delta: DirectorVec3): DirectorSceneState {
    if (delta[0] === 0 && delta[1] === 0 && delta[2] === 0) return scene;
    if (!scene.cameras.some((camera) => camera.followObjectId === objectId)) return scene;
    return {
        ...scene,
        cameras: scene.cameras.map((camera) => (camera.followObjectId === objectId ? { ...camera, position: [camera.position[0] + delta[0], camera.position[1] + delta[1], camera.position[2] + delta[2]] as DirectorVec3 } : camera)),
    };
}

/** 移动单个物体（位置变更时同步跟随机位；地面吸附钳 Y=0）。 */
export function moveDirectorObject(scene: DirectorSceneState, objectId: string, position: DirectorVec3): DirectorSceneState {
    const object = scene.objects.find((item) => item.id === objectId);
    if (!object) return scene;
    const next: DirectorVec3 = object.groundSnap ? [position[0], 0, position[2]] : [...position];
    const delta: DirectorVec3 = [next[0] - object.position[0], next[1] - object.position[1], next[2] - object.position[2]];
    const moved = { ...scene, objects: scene.objects.map((item) => (item.id === objectId ? { ...item, position: next } : item)) };
    return shiftFollowingCameras(moved, objectId, delta);
}

export type ResolvedDirectorCamera = { position: DirectorVec3; target: DirectorVec3; fov: number };

/** 机位解析：注视目标存在时 target 实时取目标位置 +1.4m（scene.ts 约定）；位置已由跟随落账。 */
export function resolveDirectorCamera(scene: DirectorSceneState, camera: DirectorCameraShot): ResolvedDirectorCamera {
    const lookAt = camera.lookAtObjectId ? scene.objects.find((object) => object.id === camera.lookAtObjectId) : undefined;
    return {
        position: [...camera.position],
        target: lookAt ? [lookAt.position[0], lookAt.position[1] + 1.4, lookAt.position[2]] : [...camera.target],
        fov: camera.fov,
    };
}
