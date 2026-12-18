// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { applyDirectorSceneAction, summarizeDirectorScene, DIRECTOR_CAPTURE_UNAVAILABLE_REASON } from "./scene-agent";
import { createDefaultDirectorScene, sanitizeDirectorScene } from "./scene";

function sceneWithLocked() {
    const scene = createDefaultDirectorScene();
    scene.objects[0] = { ...scene.objects[0], locked: true };
    return scene;
}

describe("summarizeDirectorScene", () => {
    test("物体/机位/分组/全景/动画轨道概览齐全，不带图片字节", () => {
        const scene = createDefaultDirectorScene();
        scene.groups = [{ id: "g1", name: "主角组" }];
        scene.objects[0] = { ...scene.objects[0], groupId: "g1" };
        scene.panorama = { imageUrl: "data:image/png;base64,AAAA", rotationY: 0.5, radius: 30, skyColor: "#112233" };
        scene.animation.tracks = [{ id: "t1", targetKind: "camera", targetId: scene.cameras[0].id, property: "position", keyframes: [{ id: "k1", time: 0, value: [0, 1, 5], easing: "linear" }] }];
        const summary = summarizeDirectorScene("node-1", "导演台", scene);
        expect(summary.objectCount).toBe(2);
        expect(summary.cameraCount).toBe(1);
        expect(summary.activeCameraId).toBe(scene.cameras[0].id);
        expect(summary.objects[0]).toMatchObject({ kind: "character", groupName: "主角组" });
        expect(summary.objects[0].pose).toBeDefined();
        expect(summary.groups).toEqual([{ id: "g1", name: "主角组", objectCount: 1 }]);
        expect(summary.panorama).toMatchObject({ hasImage: true, imageUrl: null, skyColor: "#112233" });
        expect(summary.animation.tracks[0]).toMatchObject({ id: "t1", property: "position", keyframeCount: 1, keyframeTimes: [0] });
    });
});

describe("applyDirectorSceneAction", () => {
    test("增删改物体/机位、设当前机位、分组、全景、关键帧全链路", () => {
        let scene = createDefaultDirectorScene();
        const apply = (input: Parameters<typeof applyDirectorSceneAction>[1]) => {
            const result = applyDirectorSceneAction(scene, input);
            if ("errors" in result) throw new Error(result.errors.join(";"));
            scene = result.scene;
            return result.summary;
        };
        apply({ action: "add_object", object: { id: "lamp", kind: "light", name: "路灯", position: [2, 3, 0], lightType: "point", lightIntensity: 2 } });
        expect(scene.objects.find((o) => o.id === "lamp")).toMatchObject({ kind: "light", lightIntensity: 2 });
        apply({ action: "update_object", objectId: "lamp", patch: { position: [3, 3, 0], color: "#ffcc88" } });
        expect(scene.objects.find((o) => o.id === "lamp")?.position).toEqual([3, 3, 0]);
        apply({ action: "add_group", group: { id: "g1", name: "夜景" } });
        apply({ action: "update_object", objectId: "lamp", patch: { groupId: "g1" } });
        expect(scene.objects.find((o) => o.id === "lamp")?.groupId).toBe("g1");
        apply({ action: "add_camera", camera: { id: "cam2", name: "特写", position: [0, 1.6, 2.5], target: [0, 1.4, 0], fov: 35 } });
        apply({ action: "set_active_camera", cameraId: "cam2" });
        expect(scene.activeCameraId).toBe("cam2");
        apply({ action: "update_camera", cameraId: "cam2", cameraPatch: { fov: 50 } });
        expect(scene.cameras.find((c) => c.id === "cam2")?.fov).toBe(50);
        apply({ action: "set_panorama", panorama: { skyColor: "#0b1020", rotationY: 1 } });
        expect(scene.panorama?.skyColor).toBe("#0b1020");
        apply({ action: "add_keyframe", keyframe: { targetKind: "camera", targetId: "cam2", property: "position", time: 0, value: [0, 1.6, 3] } });
        apply({ action: "add_keyframe", keyframe: { targetKind: "camera", targetId: "cam2", property: "position", time: 2, value: [1, 1.6, 2], easing: "easeInOut" } });
        expect(scene.animation.tracks.length).toBe(1);
        expect(scene.animation.tracks[0].keyframes.map((k) => k.time)).toEqual([0, 2]);
        apply({ action: "remove_keyframe", trackId: scene.animation.tracks[0].id, keyframeTime: 0 });
        expect(scene.animation.tracks[0].keyframes.length).toBe(1);
        apply({ action: "remove_camera", cameraId: "cam2" });
        expect(scene.activeCameraId).not.toBe("cam2");
        apply({ action: "remove_group", groupId: "g1" });
        expect(scene.objects.find((o) => o.id === "lamp")?.groupId).toBeNull();
        apply({ action: "remove_object", objectId: "lamp" });
        expect(scene.objects.some((o) => o.id === "lamp")).toBe(false);
        apply({ action: "set_panorama", panorama: null });
        expect(scene.panorama).toBeNull();
    });

    test("锁定物体拒绝修改/删除/加关键帧，解锁也拒绝，场景不变", () => {
        const scene = sceneWithLocked();
        const lockedId = scene.objects[0].id;
        for (const input of [
            { action: "update_object", objectId: lockedId, patch: { position: [1, 0, 0] } },
            { action: "update_object", objectId: lockedId, patch: { locked: false } },
            { action: "remove_object", objectId: lockedId },
            { action: "add_keyframe", keyframe: { targetKind: "object", targetId: lockedId, property: "position", time: 0, value: [0, 0, 0] } },
        ] as const) {
            const result = applyDirectorSceneAction(scene, input as never);
            expect("errors" in result && result.errors[0]).toContain("已锁定");
        }
    });

    test("逐项校验失败原文返回：未知字段/坏颜色/不存在引用/data 全景图/坏关键帧", () => {
        const scene = createDefaultDirectorScene();
        const cases: Array<[Parameters<typeof applyDirectorSceneAction>[1], string]> = [
            [{ action: "add_object", object: { kind: "box", bogus: 1 } as never }, "未知字段"],
            [{ action: "add_object", object: { kind: "pyramid" } as never }, "kind"],
            [{ action: "update_object", objectId: "missing", patch: { name: "x" } }, "物体不存在"],
            [{ action: "update_object", objectId: scene.objects[0].id, patch: { color: "red" } }, "#rrggbb"],
            [{ action: "update_object", objectId: scene.objects[0].id, patch: { groupId: "nope" } }, "不存在的分组"],
            [{ action: "set_active_camera", cameraId: "nope" }, "机位不存在"],
            [{ action: "set_panorama", panorama: { imageUrl: "data:image/png;base64,AA" } }, "data:"],
            [{ action: "add_keyframe", keyframe: { targetKind: "object", targetId: scene.objects[0].id, property: "fov", time: 0, value: 40 } }, "只适用于机位"],
            [{ action: "add_keyframe", keyframe: { targetKind: "camera", targetId: scene.cameras[0].id, property: "position", time: 999, value: [0, 0, 0] } }, "动画总时长"],
            [{ action: "hack" } as never, "未知导演台 action"],
        ];
        for (const [input, needle] of cases) {
            const result = applyDirectorSceneAction(scene, input);
            expect("errors" in result && result.errors.join("；")).toContain(needle);
        }
        // 失败不改原场景。
        expect(sanitizeDirectorScene(scene).objects.length).toBe(2);
    });

    test("姿势按关节合并，未给关节保留", () => {
        const scene = createDefaultDirectorScene();
        const character = scene.objects[0];
        const result = applyDirectorSceneAction(scene, { action: "update_object", objectId: character.id, patch: { pose: { armRightPitch: -1.2 } } });
        if ("errors" in result) throw new Error(result.errors.join(";"));
        const updated = result.scene.objects.find((o) => o.id === character.id);
        expect(updated?.pose.armRightPitch).toBe(-1.2);
        expect(updated?.pose.armLeftSpread).toBe(character.pose.armLeftSpread);
    });

    test("capture 不可用原因明示视口与人工路径", () => {
        expect(DIRECTOR_CAPTURE_UNAVAILABLE_REASON).toContain("视口");
        expect(DIRECTOR_CAPTURE_UNAVAILABLE_REASON).toContain("截图到画布");
    });
});

describe("propId validation", () => {
    test("unknown propId is rejected with the prop catalog instead of silently rendering a placeholder", () => {
        const scene = createDefaultDirectorScene();
        const bad = applyDirectorSceneAction(scene, { action: "add_object", object: { kind: "prop", name: "路灯", propId: "street-lamp-9000" } });
        expect("errors" in bad && bad.errors.join("；")).toContain("不是道具库里的道具");
        expect("errors" in bad && bad.errors.join("；")).toContain("streetlight=路灯");
        const good = applyDirectorSceneAction(scene, { action: "add_object", object: { kind: "prop", name: "路灯", propId: "streetlight", position: [2, 0, 0] } });
        expect("errors" in good).toBe(false);
        if (!("errors" in good)) {
            expect(good.scene.objects.some((object) => object.propId === "streetlight")).toBe(true);
        }
    });
});
