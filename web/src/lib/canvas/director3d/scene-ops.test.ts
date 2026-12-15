// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { createDefaultDirectorScene, createDirectorCamera, createDirectorObject, DIRECTOR_LIMITS, type DirectorSceneState } from "./scene";
import { addClonedObjects, appendDirectorShot, cloneDirectorObjects, createDirectorGroup, filterDirectorObjects, moveDirectorObject, patchDirectorGroup, patchDirectorObjects, removeDirectorGroup, resolveDirectorCamera } from "./scene-ops";
import { DIRECTOR_BUILTIN_TEMPLATES, DIRECTOR_TEMPLATE_LIMIT, createDirectorTemplate, parseDirectorTemplates, serializeDirectorTemplates } from "./templates";

function sceneWithObjects(): DirectorSceneState {
    const scene = createDefaultDirectorScene();
    const a = createDirectorObject("character", "主角", [0, 0, 0]);
    const b = createDirectorObject("box", "箱子", [1, 0, 0]);
    const camera = createDirectorCamera("机位1", [4, 2.5, 6], [0, 1, 0], 40);
    return { ...scene, objects: [a, b], cameras: [camera], activeCameraId: camera.id };
}

describe("clone / paste / duplicate", () => {
    test("clones get new ids, offset positions and deep-copied pose", () => {
        const scene = sceneWithObjects();
        const clones = cloneDirectorObjects(scene.objects, [0.5, 0, 0.5], " 副本");
        expect(clones[0].id).not.toBe(scene.objects[0].id);
        expect(clones[0].name).toBe("主角 副本");
        expect(clones[0].position).toEqual([0.5, 0, 0.5]);
        clones[0].pose.headPitch = 1;
        expect(scene.objects[0].pose.headPitch).toBe(0);
    });

    test("groundSnap clones stay on the ground and object limit truncates", () => {
        const scene = sceneWithObjects();
        const snapped = { ...scene.objects[0], groundSnap: true, position: [0, 0, 0] as [number, number, number] };
        expect(cloneDirectorObjects([snapped], [0, 2, 0])[0].position[1]).toBe(0);
        const full: DirectorSceneState = { ...scene, objects: Array.from({ length: DIRECTOR_LIMITS.objects }, (_, i) => createDirectorObject("box", `b${i}`)) };
        const { addedIds } = addClonedObjects(full, cloneDirectorObjects(scene.objects, [0, 0, 0]));
        expect(addedIds).toEqual([]);
    });
});

describe("groups and batch patch", () => {
    test("group create/assign/batch/remove keeps objects", () => {
        let scene = sceneWithObjects();
        const created = createDirectorGroup(scene, "前景");
        scene = created.scene;
        scene = patchDirectorObjects(
            scene,
            scene.objects.map((object) => object.id),
            { groupId: created.groupId },
        );
        scene = patchDirectorGroup(scene, created.groupId, { visible: false, locked: true });
        expect(scene.objects.every((object) => !object.visible && object.locked)).toBe(true);
        scene = removeDirectorGroup(scene, created.groupId);
        expect(scene.groups).toEqual([]);
        expect(scene.objects.length).toBe(2);
        expect(scene.objects.every((object) => object.groupId === null)).toBe(true);
    });

    test("batch groundSnap clamps Y and search filters by name", () => {
        let scene = sceneWithObjects();
        scene = { ...scene, objects: scene.objects.map((object) => ({ ...object, position: [object.position[0], 2, 0] as [number, number, number] })) };
        scene = patchDirectorObjects(scene, [scene.objects[0].id], { groundSnap: true });
        expect(scene.objects[0].position[1]).toBe(0);
        expect(scene.objects[1].position[1]).toBe(2);
        expect(filterDirectorObjects(scene.objects, "主").map((object) => object.name)).toEqual(["主角"]);
        expect(filterDirectorObjects(scene.objects, "  ").length).toBe(2);
    });
});

describe("shots, follow and lookAt", () => {
    test("shot records append and cap at the limit dropping oldest", () => {
        let scene = sceneWithObjects();
        for (let i = 0; i < DIRECTOR_LIMITS.shots + 5; i++) {
            scene = appendDirectorShot(scene, { cameraId: "c", cameraName: `机位${i}`, createdAt: "2026-12-15T00:00:00Z", nodeId: null });
        }
        expect(scene.shots.length).toBe(DIRECTOR_LIMITS.shots);
        expect(scene.shots[0].cameraName).toBe("机位5");
    });

    test("moving a followed object shifts the camera by the same delta", () => {
        let scene = sceneWithObjects();
        const [hero] = scene.objects;
        scene = { ...scene, cameras: [{ ...scene.cameras[0], followObjectId: hero.id, lookAtObjectId: hero.id }] };
        const moved = moveDirectorObject(scene, hero.id, [2, 0, -1]);
        expect(moved.cameras[0].position).toEqual([6, 2.5, 5]);
        const resolved = resolveDirectorCamera(moved, moved.cameras[0]);
        expect(resolved.target).toEqual([2, 1.4, -1]);
        // 未跟随的物体移动不影响机位；注视目标不存在时回退固定 target。
        const other = moveDirectorObject(moved, moved.objects[1].id, [5, 0, 5]);
        expect(other.cameras[0].position).toEqual([6, 2.5, 5]);
        const orphan = { ...moved.cameras[0], lookAtObjectId: "missing" };
        expect(resolveDirectorCamera(moved, orphan).target).toEqual([0, 1, 0]);
    });
});

describe("scene templates", () => {
    test("envelope round-trips and drops invalid entries without throwing", () => {
        const template = createDirectorTemplate("我的布景", sceneWithObjects());
        const parsed = parseDirectorTemplates(serializeDirectorTemplates([template]));
        expect(parsed.length).toBe(1);
        expect(parsed[0].name).toBe("我的布景");
        expect(parsed[0].scene.objects.length).toBe(2);
        expect(parsed[0].scene.shots).toEqual([]);
        expect(parseDirectorTemplates(null)).toEqual([]);
        expect(parseDirectorTemplates("not json")).toEqual([]);
        expect(parseDirectorTemplates(JSON.stringify({ version: 99, templates: [] }))).toEqual([]);
        const mixed = parseDirectorTemplates(
            JSON.stringify({
                version: 1,
                templates: [
                    { id: "", name: "x", scene: {} },
                    { id: "ok", name: "好", createdAt: "", scene: { objects: "bad" } },
                ],
            }),
        );
        expect(mixed.map((item) => item.id)).toEqual(["ok"]);
    });

    test("serialize caps at the template limit and excludes builtins", () => {
        const many = Array.from({ length: DIRECTOR_TEMPLATE_LIMIT + 3 }, (_, i) => createDirectorTemplate(`t${i}`, sceneWithObjects()));
        expect(parseDirectorTemplates(serializeDirectorTemplates(many)).length).toBe(DIRECTOR_TEMPLATE_LIMIT);
        const builtin = { ...createDirectorTemplate("内置", sceneWithObjects()), builtin: true };
        expect(parseDirectorTemplates(serializeDirectorTemplates([builtin]))).toEqual([]);
    });

    test("three builtin templates build valid scenes with props and cameras", () => {
        expect(DIRECTOR_BUILTIN_TEMPLATES.length).toBe(3);
        for (const template of DIRECTOR_BUILTIN_TEMPLATES) {
            const scene = template.build();
            expect(scene.objects.length).toBeGreaterThan(3);
            expect(scene.cameras.length).toBe(1);
            expect(scene.activeCameraId).toBe(scene.cameras[0].id);
            expect(scene.objects.some((object) => object.kind === "prop" && object.propId)).toBe(true);
        }
        const street = DIRECTOR_BUILTIN_TEMPLATES[2].build();
        expect(street.objects.some((object) => object.kind === "crowd")).toBe(true);
    });
});
