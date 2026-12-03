// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { createDefaultDirectorScene, getActiveCamera, sanitizeDirectorScene } from "./scene";

describe("sanitizeDirectorScene", () => {
    test("missing or non-object input falls back to the default scene", () => {
        for (const value of [undefined, null, 42, "scene"]) {
            const scene = sanitizeDirectorScene(value);
            expect(scene.version).toBe(1);
            expect(scene.objects.length).toBe(2);
            expect(scene.cameras.length).toBe(1);
            expect(getActiveCamera(scene)?.name).toBe("机位1");
        }
    });

    test("valid entries survive and keep their values", () => {
        const scene = sanitizeDirectorScene({
            version: 1,
            objects: [{ id: "a", kind: "sphere", name: "球", position: [1, 2, 3], rotationY: 0.5, scale: [2, 2, 2], color: "#123abc" }],
            cameras: [{ id: "c1", name: "特写", position: [0, 1.6, 2.5], target: [0, 1.4, 0], fov: 55 }],
            activeCameraId: "c1",
        });
        expect(scene.objects).toEqual([{ id: "a", kind: "sphere", name: "球", position: [1, 2, 3], rotationY: 0.5, scale: [2, 2, 2], color: "#123abc" }]);
        expect(scene.cameras[0].fov).toBe(55);
        expect(scene.activeCameraId).toBe("c1");
    });

    test("invalid entries are dropped per item, invalid fields fall back per field", () => {
        const scene = sanitizeDirectorScene({
            objects: [
                { id: "ok", kind: "box", name: "盒", position: [0, "x", 0], scale: [0, -1, 2], color: "red" },
                { kind: "box", name: "无 id" },
                { id: "bad-kind", kind: "pyramid", name: "未知类型" },
                "junk",
            ],
            cameras: [{ id: "c1", name: "机位", position: [0, 0, 0], target: [0, 0, 0], fov: 999 }],
            activeCameraId: "missing",
        });
        expect(scene.objects.length).toBe(1);
        expect(scene.objects[0].position).toEqual([0, 0, 0]);
        expect(scene.objects[0].scale).toEqual([1, 1, 2]);
        expect(scene.objects[0].color).toBe("#60a5fa");
        expect(scene.cameras[0].fov).toBe(120);
        expect(scene.activeCameraId).toBe("c1");
    });

    test("empty scene stays empty instead of being replaced by defaults", () => {
        const scene = sanitizeDirectorScene({ version: 1, objects: [], cameras: [], activeCameraId: null });
        expect(scene.objects).toEqual([]);
        expect(scene.cameras).toEqual([]);
        expect(scene.activeCameraId).toBeNull();
        expect(getActiveCamera(scene)).toBeNull();
    });
});

describe("createDefaultDirectorScene", () => {
    test("contains a character, a prop and one active camera with unique ids", () => {
        const scene = createDefaultDirectorScene();
        const ids = [...scene.objects.map((item) => item.id), ...scene.cameras.map((item) => item.id)];
        expect(new Set(ids).size).toBe(ids.length);
        expect(scene.objects.some((item) => item.kind === "character")).toBe(true);
        expect(scene.activeCameraId).toBe(scene.cameras[0].id);
    });
});
