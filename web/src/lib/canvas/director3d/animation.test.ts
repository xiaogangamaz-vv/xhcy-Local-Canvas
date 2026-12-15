// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    applyAnimationAt,
    applyEasing,
    buildAiCameraMovePrompt,
    buildCameraPresetTracks,
    cameraTrajectoryPoints,
    createAnimTrack,
    createKeyframe,
    mergeGeneratedTracks,
    parseAiCameraMoveResponse,
    sampleTrack,
    upsertKeyframe,
    wrapAnimationTime,
} from "./animation";
import { createDefaultDirectorScene, type DirectorSceneState } from "./scene";

// Bun 雷区：pending promise 拒绝断言走 track() 观察者，不用 expect().rejects。
function track<T>(promise: Promise<T>): { settled: () => boolean; value: () => T | undefined; error: () => unknown } {
    let settled = false;
    let value: T | undefined;
    let error: unknown;
    promise.then(
        (result) => {
            settled = true;
            value = result;
        },
        (reason) => {
            settled = true;
            error = reason;
        },
    );
    return { settled: () => settled, value: () => value, error: () => error };
}

describe("applyEasing", () => {
    test("five easings hit endpoints and expected midpoints", () => {
        for (const easing of ["linear", "easeIn", "easeOut", "easeInOut", "step"] as const) {
            expect(applyEasing(easing, 0)).toBe(0);
            expect(applyEasing(easing, 1)).toBe(1);
        }
        expect(applyEasing("linear", 0.5)).toBe(0.5);
        expect(applyEasing("easeIn", 0.5)).toBe(0.25);
        expect(applyEasing("easeOut", 0.5)).toBe(0.75);
        expect(applyEasing("easeInOut", 0.5)).toBe(0.5);
        expect(applyEasing("step", 0.99)).toBe(0);
        expect(applyEasing("linear", 2)).toBe(1);
        expect(applyEasing("linear", -1)).toBe(0);
    });
});

describe("sampleTrack", () => {
    const track = createAnimTrack("camera", "cam", "position", [createKeyframe(0, [0, 0, 0], "linear"), createKeyframe(2, [2, 4, 6], "linear")]);
    test("interpolates vec3, clamps outside range", () => {
        expect(sampleTrack(track, 1)).toEqual([1, 2, 3]);
        expect(sampleTrack(track, -5)).toEqual([0, 0, 0]);
        expect(sampleTrack(track, 99)).toEqual([2, 4, 6]);
    });
    test("segment easing comes from the earlier keyframe", () => {
        const eased = createAnimTrack("camera", "cam", "fov", [createKeyframe(0, 40, "easeIn"), createKeyframe(2, 80, "linear")]);
        expect(sampleTrack(eased, 1)).toBe(50);
    });
    test("empty track samples null", () => {
        expect(sampleTrack(createAnimTrack("camera", "cam", "fov"), 0)).toBeNull();
    });
});

describe("applyAnimationAt / wrapAnimationTime", () => {
    test("applies camera and object tracks without mutating input", () => {
        const scene = createDefaultDirectorScene();
        const cameraId = scene.cameras[0].id;
        const objectId = scene.objects[0].id;
        scene.animation = {
            durationSec: 4,
            loop: false,
            tracks: [
                createAnimTrack("camera", cameraId, "position", [createKeyframe(0, [0, 1, 5], "linear"), createKeyframe(4, [4, 1, 5], "linear")]),
                createAnimTrack("object", objectId, "rotationY", [createKeyframe(0, 0, "linear"), createKeyframe(4, Math.PI, "linear")]),
            ],
        };
        const at2 = applyAnimationAt(scene, 2);
        expect(at2.cameras[0].position).toEqual([2, 1, 5]);
        expect(at2.objects[0].rotationY).toBeCloseTo(Math.PI / 2);
        expect(scene.cameras[0].position).not.toEqual([2, 1, 5]);
    });
    test("loop wraps, non-loop clamps", () => {
        expect(wrapAnimationTime({ durationSec: 4, loop: true, tracks: [] }, 5)).toBe(1);
        expect(wrapAnimationTime({ durationSec: 4, loop: true, tracks: [] }, -1)).toBe(3);
        expect(wrapAnimationTime({ durationSec: 4, loop: false, tracks: [] }, 9)).toBe(4);
        expect(wrapAnimationTime({ durationSec: 0, loop: true, tracks: [] }, 1)).toBe(0);
    });
});

describe("upsertKeyframe", () => {
    test("creates track, inserts sorted, overwrites near-duplicate time", () => {
        let animation: DirectorSceneState["animation"] = { durationSec: 6, loop: false, tracks: [] };
        animation = upsertKeyframe(animation, { targetKind: "camera", targetId: "c", property: "fov" }, 3, 50);
        animation = upsertKeyframe(animation, { targetKind: "camera", targetId: "c", property: "fov" }, 0, 40);
        expect(animation.tracks).toHaveLength(1);
        expect(animation.tracks[0].keyframes.map((frame) => frame.time)).toEqual([0, 3]);
        animation = upsertKeyframe(animation, { targetKind: "camera", targetId: "c", property: "fov" }, 3.005, 55);
        expect(animation.tracks[0].keyframes).toHaveLength(2);
        expect(animation.tracks[0].keyframes[1].value).toBe(55);
    });
});

describe("camera presets", () => {
    const scene = createDefaultDirectorScene();
    const cameraId = scene.cameras[0].id;
    test("pushIn moves toward target, pullOut away", () => {
        const push = buildCameraPresetTracks(scene, cameraId, "pushIn", { durationSec: 4, amount: 0.5 });
        const start = scene.cameras[0].position;
        const end = push[0].keyframes[1].value as [number, number, number];
        const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        expect(dist(end, scene.cameras[0].target)).toBeCloseTo(dist(start, scene.cameras[0].target) * 0.5, 5);
        const pull = buildCameraPresetTracks(scene, cameraId, "pullOut", { durationSec: 4, amount: 0.5 });
        expect(dist(pull[0].keyframes[1].value as number[], scene.cameras[0].target)).toBeGreaterThan(dist(start, scene.cameras[0].target));
    });
    test("orbit keeps distance to target and returns arc samples", () => {
        const orbit = buildCameraPresetTracks(scene, cameraId, "orbit", { durationSec: 6, amount: 0.25 });
        expect(orbit[0].keyframes.length).toBe(9);
        const target = scene.cameras[0].target;
        for (const frame of orbit[0].keyframes) {
            const value = frame.value as [number, number, number];
            expect(Math.hypot(value[0] - target[0], value[2] - target[2])).toBeCloseTo(Math.hypot(scene.cameras[0].position[0] - target[0], scene.cameras[0].position[2] - target[2]), 5);
        }
    });
    test("handheld is deterministic per seed and returns to origin at edges", () => {
        const a = buildCameraPresetTracks(scene, cameraId, "handheld", { durationSec: 2, amount: 0.03, seed: 7 });
        const b = buildCameraPresetTracks(scene, cameraId, "handheld", { durationSec: 2, amount: 0.03, seed: 7 });
        expect(a[0].keyframes.map((frame) => frame.value)).toEqual(b[0].keyframes.map((frame) => frame.value));
        expect(a[0].keyframes[0].value).toEqual(scene.cameras[0].position);
        expect(a[0].keyframes[a[0].keyframes.length - 1].value).toEqual(scene.cameras[0].position);
    });
    test("pan/truck/crane/follow generate expected track properties", () => {
        expect(buildCameraPresetTracks(scene, cameraId, "pan", { amount: 1 }).map((track) => track.property)).toEqual(["target"]);
        expect(buildCameraPresetTracks(scene, cameraId, "truck", { amount: 1 }).map((track) => track.property)).toEqual(["position", "target"]);
        expect(buildCameraPresetTracks(scene, cameraId, "crane", { amount: 1 })[0].keyframes[1].value).toEqual([
            scene.cameras[0].position[0],
            scene.cameras[0].position[1] + 1,
            scene.cameras[0].position[2],
        ]);
        expect(buildCameraPresetTracks(scene, cameraId, "follow", {}).map((track) => track.property)).toEqual(["position", "target"]);
    });
    test("unknown camera throws visibly", () => {
        expect(() => buildCameraPresetTracks(scene, "missing", "pushIn")).toThrow("机位不存在");
    });
    test("mergeGeneratedTracks replaces same target+property only", () => {
        const base = { durationSec: 6, loop: false, tracks: [createAnimTrack("camera", cameraId, "fov", [createKeyframe(0, 40)])] };
        const merged = mergeGeneratedTracks(base, buildCameraPresetTracks(scene, cameraId, "pushIn", { durationSec: 3 }), 3);
        expect(merged.durationSec).toBe(3);
        expect(merged.tracks.map((track) => track.property).sort()).toEqual(["fov", "position"]);
    });
});

describe("cameraTrajectoryPoints", () => {
    test("samples position track; no track returns single point", () => {
        const scene = createDefaultDirectorScene();
        const cameraId = scene.cameras[0].id;
        expect(cameraTrajectoryPoints(scene, cameraId)).toEqual([scene.cameras[0].position]);
        scene.animation.tracks = [createAnimTrack("camera", cameraId, "position", [createKeyframe(0, [0, 0, 0], "linear"), createKeyframe(6, [6, 0, 0], "linear")])];
        const points = cameraTrajectoryPoints(scene, cameraId, 7);
        expect(points).toHaveLength(7);
        expect(points[3]).toEqual([3, 0, 0]);
        expect(cameraTrajectoryPoints(scene, "missing")).toEqual([]);
    });
});

describe("AI camera move (fake endpoint)", () => {
    const scene = createDefaultDirectorScene();
    const camera = scene.cameras[0];
    test("prompt carries camera state and strict JSON contract", () => {
        const prompt = buildAiCameraMovePrompt(scene, "缓慢推近角色");
        expect(prompt).toContain("缓慢推近角色");
        expect(prompt).toContain("durationSec");
        expect(prompt).toContain(JSON.stringify(camera.position));
    });
    test("well-formed fake response parses to proposal tracks", async () => {
        const callTextModel = async () =>
            JSON.stringify({
                durationSec: 5,
                summary: "推近",
                tracks: [{ property: "position", keyframes: [{ time: 0, value: camera.position, easing: "easeInOut" }, { time: 5, value: [1, 1.6, 2], easing: "easeOut" }] }],
            });
        const proposal = parseAiCameraMoveResponse(await callTextModel(), camera);
        expect(proposal.durationSec).toBe(5);
        expect(proposal.summary).toBe("推近");
        expect(proposal.tracks[0].targetId).toBe(camera.id);
        expect(proposal.tracks[0].keyframes).toHaveLength(2);
    });
    test("malformed responses reject whole proposal visibly", async () => {
        const cases = [
            "抱歉，我无法输出 JSON",
            JSON.stringify({ durationSec: 999, tracks: [] }),
            JSON.stringify({ durationSec: 5, tracks: [{ property: "rotationY", keyframes: [{ time: 0, value: 0 }, { time: 5, value: 1 }] }] }),
            JSON.stringify({ durationSec: 5, tracks: [{ property: "position", keyframes: [{ time: 5, value: [0, 0, 0] }, { time: 0, value: [1, 1, 1] }] }] }),
            JSON.stringify({ durationSec: 5, tracks: [{ property: "fov", keyframes: [{ time: 0, value: 500 }, { time: 5, value: 40 }] }] }),
            JSON.stringify({ durationSec: 5, tracks: [{ property: "position", keyframes: [{ time: 0, value: [0, 0] }, { time: 5, value: [1, 1, 1] }] }] }),
        ];
        for (const text of cases) {
            const observed = track(
                (async () => {
                    const answer = await (async () => text)();
                    return parseAiCameraMoveResponse(answer, camera);
                })(),
            );
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(observed.settled()).toBe(true);
            expect(observed.error()).toBeInstanceOf(Error);
            expect(observed.value()).toBeUndefined();
        }
    });
});
