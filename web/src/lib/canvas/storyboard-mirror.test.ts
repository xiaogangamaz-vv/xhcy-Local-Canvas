// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { deriveStoryboardStages, validateStoryboardMirror, type StoryboardMirror, type StoryboardShotMirror } from "./storyboard-mirror";

const shot = (partial: Partial<StoryboardShotMirror> & { no: number }): StoryboardShotMirror => ({ state: "draft", ...partial });
const mirror = (partial: Partial<StoryboardMirror> = {}): StoryboardMirror => ({ version: 1, step: 0, confirmedSteps: [], shots: [], ...partial });
const allExist = () => true;

describe("deriveStoryboardStages", () => {
    test("empty mirror: six stages, none done", () => {
        const stages = deriveStoryboardStages(mirror(), allExist);
        expect(stages.map((s) => s.step)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(stages.every((s) => !s.done)).toBe(true);
        expect(stages[0]).toEqual({ step: 0, total: 1, ready: 0, done: false });
        expect(stages[4]).toEqual({ step: 4, total: 0, ready: 0, done: false });
    });

    test("step 0 is done once shots exist", () => {
        const stages = deriveStoryboardStages(mirror({ shots: [shot({ no: 1 })] }), allExist);
        expect(stages[0]).toEqual({ step: 0, total: 1, ready: 1, done: true });
    });

    test("step 1 follows the confirmation bit only", () => {
        expect(deriveStoryboardStages(mirror({ confirmedSteps: [1] }), allExist)[1].done).toBe(true);
        expect(deriveStoryboardStages(mirror({ shots: [shot({ no: 1 })] }), allExist)[1].done).toBe(false);
    });

    test("step 2 counts distinct referenced character nodes and checks existence", () => {
        const m = mirror({ shots: [shot({ no: 1, characterNodeIds: ["c1", "c2"] }), shot({ no: 2, characterNodeIds: ["c1"] })] });
        expect(deriveStoryboardStages(m, (id) => id === "c1")[2]).toEqual({ step: 2, total: 2, ready: 1, done: false });
        expect(deriveStoryboardStages(m, allExist)[2]).toEqual({ step: 2, total: 2, ready: 2, done: true });
    });

    test("step 2 is not done when no character is referenced", () => {
        const stages = deriveStoryboardStages(mirror({ shots: [shot({ no: 1 })] }), allExist);
        expect(stages[2]).toEqual({ step: 2, total: 0, ready: 0, done: false });
    });

    test("step 3 needs confirmation and no draft shots left", () => {
        const ready = [shot({ no: 1, state: "ready" }), shot({ no: 2, state: "image_done" })];
        expect(deriveStoryboardStages(mirror({ shots: ready, confirmedSteps: [3] }), allExist)[3]).toEqual({ step: 3, total: 2, ready: 2, done: true });
        expect(deriveStoryboardStages(mirror({ shots: ready }), allExist)[3].done).toBe(false);
        const withDraft = deriveStoryboardStages(mirror({ shots: [...ready, shot({ no: 3 })], confirmedSteps: [3] }), allExist);
        expect(withDraft[3]).toEqual({ step: 3, total: 3, ready: 2, done: false });
    });

    test("step 4 tracks video_done progress across shots", () => {
        const shots = [shot({ no: 1, state: "video_done" }), shot({ no: 2, state: "video_done" }), shot({ no: 3, state: "generating" })];
        expect(deriveStoryboardStages(mirror({ shots }), allExist)[4]).toEqual({ step: 4, total: 3, ready: 2, done: false });
        const all = shots.map((s) => ({ ...s, state: "video_done" as const }));
        expect(deriveStoryboardStages(mirror({ shots: all }), allExist)[4].done).toBe(true);
    });

    test("step 5 needs step 4 done plus its own confirmation", () => {
        const done = [shot({ no: 1, state: "video_done" })];
        expect(deriveStoryboardStages(mirror({ shots: done, confirmedSteps: [5] }), allExist)[5].done).toBe(true);
        expect(deriveStoryboardStages(mirror({ shots: done }), allExist)[5].done).toBe(false);
        expect(deriveStoryboardStages(mirror({ shots: [shot({ no: 1 })], confirmedSteps: [5] }), allExist)[5].done).toBe(false);
    });

    test("malformed shots and a throwing nodeExists do not throw", () => {
        const bad = mirror({ shots: [null, {}, { no: 1 }] as unknown as StoryboardShotMirror[] });
        expect(() => deriveStoryboardStages(bad, allExist)).not.toThrow();
        expect(deriveStoryboardStages(bad, allExist)).toHaveLength(6);
        const withChars = mirror({ shots: [shot({ no: 1, characterNodeIds: ["c1"] })] });
        expect(
            deriveStoryboardStages(withChars, () => {
                throw new Error("boom");
            })[2],
        ).toEqual({ step: 2, total: 1, ready: 0, done: false });
    });
});

describe("validateStoryboardMirror", () => {
    test("rejects non-objects, wrong version and broken shots", () => {
        expect(validateStoryboardMirror(null)).toBeNull();
        expect(validateStoryboardMirror("mirror")).toBeNull();
        expect(validateStoryboardMirror([])).toBeNull();
        expect(validateStoryboardMirror({})).toBeNull();
        expect(validateStoryboardMirror({ version: 2, shots: [] })).toBeNull();
        expect(validateStoryboardMirror({ version: 1, shots: "nope" })).toBeNull();
        expect(validateStoryboardMirror({ version: 1, shots: [{ title: "无镜号" }] })).toBeNull();
        expect(validateStoryboardMirror({ version: 1, shots: [{ no: 1, state: "bogus" }] })).toBeNull();
        expect(validateStoryboardMirror({ version: 1, step: "3", shots: [] })).toBeNull();
    });

    test("accepts a minimal mirror and defaults the rest", () => {
        expect(validateStoryboardMirror({ version: 1, shots: [] })).toEqual({ version: 1, step: 0, confirmedSteps: [], shots: [] });
    });

    test("normalizes fields: clamps step, filters confirmations, defaults shot state", () => {
        const result = validateStoryboardMirror({
            version: 1,
            step: 9,
            confirmedSteps: [3, 1, 3, 9, "x", 2.5],
            shots: [
                { no: 1, title: "开场", characterNodeIds: ["c1", 42, ""], sceneRef: "场景锁定 · 客厅", imageNodeId: "img1", state: "image_done" },
                { no: 2, title: 123 },
            ],
        });
        expect(result).toEqual({
            version: 1,
            step: 5,
            confirmedSteps: [1, 3],
            shots: [
                { no: 1, title: "开场", characterNodeIds: ["c1"], sceneRef: "场景锁定 · 客厅", imageNodeId: "img1", videoNodeId: undefined, state: "image_done" },
                { no: 2, title: undefined, characterNodeIds: undefined, sceneRef: undefined, imageNodeId: undefined, videoNodeId: undefined, state: "draft" },
            ],
        });
    });
});
