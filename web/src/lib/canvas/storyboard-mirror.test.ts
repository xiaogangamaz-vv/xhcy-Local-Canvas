// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    applyShotReview,
    applyStoryboardStepConfirmation,
    deriveStoryboardStages,
    deriveStoryboardStageViews,
    findStoryboardMirrorNodes,
    isStoryboardStepConfirmed,
    setStoryboardStepConfirmed,
    validateStoryboardMirror,
    type StoryboardMirror,
    type StoryboardShotMirror,
} from "./storyboard-mirror";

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

    test("passes shot id through and normalizes shot size and duration via the postprocess layer", () => {
        const result = validateStoryboardMirror({
            version: 1,
            shots: [
                { no: 1, id: "s-a", shotSize: "close-up", duration: 99 },
                { no: 2, id: 42, shotSize: "banana", duration: "8" },
                { no: 3, shotSize: "远", duration: "长镜头" },
            ],
        });
        expect(result?.shots[0]).toMatchObject({ id: "s-a", shotSize: "特写", duration: 15 });
        // Unmapped sizes are kept verbatim; wrong-typed ids drop; numeric-string durations parse.
        expect(result?.shots[1]).toMatchObject({ id: undefined, shotSize: "banana", duration: 8 });
        expect(result?.shots[2]).toMatchObject({ shotSize: "远景", duration: undefined });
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

describe("validateStoryboardMirror shot dialogue/speaker/cameraSide/atmosphere", () => {
    test("valid new fields survive the round trip verbatim", () => {
        const result = validateStoryboardMirror({
            version: 1,
            shots: [{ no: 1, dialogue: "你终于回来了。", speaker: "母亲", cameraSide: "A", atmosphere: { timeId: "dusk", weatherId: "drizzle", lightingId: "rainyNight" } }],
        });
        expect(result?.shots[0]).toMatchObject({
            dialogue: "你终于回来了。",
            speaker: "母亲",
            cameraSide: "A",
            atmosphere: { timeId: "dusk", weatherId: "drizzle", lightingId: "rainyNight" },
        });
        // The sanitized result re-validates to itself (write-back paths stay lossless).
        expect(validateStoryboardMirror(result)).toEqual(result);
    });

    test("non-string dialogue/speaker drop field-by-field and the shot survives", () => {
        const result = validateStoryboardMirror({
            version: 1,
            shots: [
                { no: 1, dialogue: 42, speaker: "母亲" },
                { no: 2, dialogue: "台词还在", speaker: { name: "母亲" } },
                { no: 3, dialogue: "", speaker: "" },
            ],
        });
        expect(result?.shots).toHaveLength(3);
        expect(result?.shots[0]).toMatchObject({ dialogue: undefined, speaker: "母亲" });
        expect(result?.shots[1]).toMatchObject({ dialogue: "台词还在", speaker: undefined });
        expect(result?.shots[2]).toMatchObject({ dialogue: undefined, speaker: undefined });
    });

    test("cameraSide only accepts A/B, anything else drops", () => {
        const result = validateStoryboardMirror({
            version: 1,
            shots: [
                { no: 1, cameraSide: "B" },
                { no: 2, cameraSide: "C" },
                { no: 3, cameraSide: "a" },
                { no: 4, cameraSide: 1 },
            ],
        });
        expect(result?.shots.map((s) => s.cameraSide)).toEqual(["B", undefined, undefined, undefined]);
        expect(result?.shots).toHaveLength(4);
    });

    test("atmosphere ids are guarded per item: bad items drop, good items stay", () => {
        const result = validateStoryboardMirror({
            version: 1,
            shots: [{ no: 1, atmosphere: { timeId: "midnight", weatherId: "fog", lightingId: "night" } }],
        });
        expect(result?.shots[0].atmosphere).toEqual({ timeId: undefined, weatherId: "fog", lightingId: "night" });
    });

    test("atmosphere drops entirely when every id is invalid or it is not an object", () => {
        const result = validateStoryboardMirror({
            version: 1,
            shots: [
                { no: 1, atmosphere: { timeId: "x", weatherId: "y", lightingId: "z" } },
                { no: 2, atmosphere: "rainy" },
                { no: 3, atmosphere: ["dusk"] },
                { no: 4, atmosphere: {} },
            ],
        });
        expect(result?.shots.map((s) => s.atmosphere)).toEqual([undefined, undefined, undefined, undefined]);
        expect(result?.shots).toHaveLength(4);
    });

    test("legacy shots without the new fields read out exactly as before", () => {
        const result = validateStoryboardMirror({ version: 1, shots: [{ no: 1, title: "开场", state: "ready" }] });
        expect(result?.shots[0]).toEqual({
            id: undefined,
            no: 1,
            title: "开场",
            shotSize: undefined,
            duration: undefined,
            characterNodeIds: undefined,
            sceneRef: undefined,
            dialogue: undefined,
            speaker: undefined,
            cameraSide: undefined,
            atmosphere: undefined,
            imageNodeId: undefined,
            videoNodeId: undefined,
            state: "ready",
        });
    });
});

describe("setStoryboardStepConfirmed", () => {
    test("confirms and revokes a step, keeping confirmedSteps sorted and deduplicated", () => {
        const start = mirror({ confirmedSteps: [3] });
        const confirmed = setStoryboardStepConfirmed(start, 1, true);
        expect(confirmed.confirmedSteps).toEqual([1, 3]);
        expect(confirmed).not.toBe(start);
        expect(start.confirmedSteps).toEqual([3]);
        const again = setStoryboardStepConfirmed(confirmed, 1, true);
        expect(again).toBe(confirmed);
        const revoked = setStoryboardStepConfirmed(confirmed, 3, false);
        expect(revoked.confirmedSteps).toEqual([1]);
        expect(setStoryboardStepConfirmed(revoked, 3, false)).toBe(revoked);
    });

    test("the result always passes validation and preserves the rest of the mirror", () => {
        const start = mirror({ step: 2, shots: [shot({ no: 1, title: "开场" })] });
        const next = setStoryboardStepConfirmed(start, 5, true);
        expect(validateStoryboardMirror(next)).toEqual(next);
        expect(next.step).toBe(2);
        expect(next.shots).toEqual(start.shots);
    });

    test("invalid steps are a no-op returning the same reference", () => {
        const start = mirror();
        expect(setStoryboardStepConfirmed(start, 6, true)).toBe(start);
        expect(setStoryboardStepConfirmed(start, -1, true)).toBe(start);
        expect(setStoryboardStepConfirmed(start, 1.5, true)).toBe(start);
        expect(setStoryboardStepConfirmed(start, Number.NaN, true)).toBe(start);
    });

    test("confirming step 1 flips the derived stage 1 to done", () => {
        const next = setStoryboardStepConfirmed(mirror(), 1, true);
        expect(isStoryboardStepConfirmed(next, 1)).toBe(true);
        expect(deriveStoryboardStages(next, allExist)[1].done).toBe(true);
    });
});

describe("deriveStoryboardStageViews", () => {
    test("only steps 1/3/5 are confirmable and confirmed mirrors the bits", () => {
        const views = deriveStoryboardStageViews(mirror({ confirmedSteps: [3] }), allExist);
        expect(views.map((v) => v.confirmable)).toEqual([false, true, false, true, false, true]);
        expect(views.map((v) => v.confirmed)).toEqual([false, false, false, true, false, false]);
        expect(views[3]).toMatchObject({ step: 3, total: 0, ready: 0, done: false });
    });
});

type FakeNode = { id: string; title: string; metadata?: { storyboard?: unknown; status?: string } };

const boardNode = (id: string, m: StoryboardMirror): FakeNode => ({ id, title: "分镜表", metadata: { storyboard: m, status: "success" } });

describe("findStoryboardMirrorNodes", () => {
    test("picks only nodes whose storyboard metadata validates", () => {
        const good = boardNode("sb-1", mirror({ step: 2 }));
        const nodes: FakeNode[] = [good, { id: "t-1", title: "文本" }, { id: "sb-bad", title: "坏镜像", metadata: { storyboard: { version: 2, shots: [] } } }];
        const found = findStoryboardMirrorNodes(nodes);
        expect(found).toHaveLength(1);
        expect(found[0].node).toBe(good);
        expect(found[0].mirror.step).toBe(2);
        expect(findStoryboardMirrorNodes([])).toEqual([]);
    });
});

describe("applyStoryboardStepConfirmation", () => {
    test("writes the confirmation back into the target node's mirror only", () => {
        const other = boardNode("sb-2", mirror());
        const nodes: FakeNode[] = [boardNode("sb-1", mirror()), { id: "img-1", title: "图" }, other];
        const next = applyStoryboardStepConfirmation(nodes, "sb-1", 3, true);
        expect(next).not.toBe(nodes);
        expect(next[1]).toBe(nodes[1]);
        expect(next[2]).toBe(other);
        const written = next[0].metadata?.storyboard as StoryboardMirror;
        expect(written.confirmedSteps).toEqual([3]);
        expect(validateStoryboardMirror(written)).toEqual(written);
        // Untouched sibling metadata fields survive the write-back.
        expect(next[0].metadata?.status).toBe("success");
        // The derived stage reflects the write-back once shots leave draft.
        const withShots = applyStoryboardStepConfirmation([boardNode("sb-1", mirror({ shots: [shot({ no: 1, state: "ready" })] }))], "sb-1", 3, true);
        const m2 = withShots[0].metadata?.storyboard as StoryboardMirror;
        expect(deriveStoryboardStages(m2, allExist)[3].done).toBe(true);
    });

    test("revoking writes back too; unknown node, invalid mirror and no-change return the same array", () => {
        const nodes: FakeNode[] = [boardNode("sb-1", mirror({ confirmedSteps: [1] }))];
        const revoked = applyStoryboardStepConfirmation(nodes, "sb-1", 1, false);
        expect((revoked[0].metadata?.storyboard as StoryboardMirror).confirmedSteps).toEqual([]);
        expect(applyStoryboardStepConfirmation(nodes, "missing", 1, true)).toBe(nodes);
        expect(applyStoryboardStepConfirmation(nodes, "sb-1", 1, true)).toBe(nodes);
        const broken: FakeNode[] = [{ id: "sb-x", title: "坏", metadata: { storyboard: { version: 9 } } }];
        expect(applyStoryboardStepConfirmation(broken, "sb-x", 1, true)).toBe(broken);
    });
});

describe("C1 人工采用记录（shot.review）", () => {
    const review = { adopted: { nodeId: "v1", slotId: "s2", storageKey: "video:v1-2" }, continuityNote: "服装一致", continuityChecks: ["costume", "props"] as const, reshootReason: "道具穿帮" };

    test("校验白名单保留 review，脏字段逐项丢弃", () => {
        const validated = validateStoryboardMirror({ version: 1, step: 4, confirmedSteps: [], shots: [{ id: "a", no: 1, state: "video_done", review: { ...review, continuityChecks: ["costume", "bogus", "costume"], extra: "x" } }] });
        expect(validated?.shots[0].review).toEqual({ ...review, continuityChecks: ["costume"] });
        const bad = validateStoryboardMirror({ version: 1, step: 4, confirmedSteps: [], shots: [{ id: "a", no: 1, state: "video_done", review: { adopted: { nodeId: "v1" }, continuityNote: "  " } }] });
        expect(bad?.shots[0].review).toBeUndefined();
    });

    test("applyShotReview 校验素材身份，补拍保留采用版，跨表同名 shotId 不串", () => {
        const mkBoard = (id: string) => ({ id, title: id, metadata: { storyboard: { version: 1 as const, step: 4, confirmedSteps: [], shots: [shot({ id: "same", no: 1, state: "video_done", videoNodeId: "v1" })] } } });
        const video = { id: "v1", title: "v1", metadata: { storageKey: "video:v1-1", videos: [{ id: "s1", storageKey: "video:v1-1" }, { id: "s2", storageKey: "video:v1-2" }] } };
        const nodes = [mkBoard("board-A"), mkBoard("board-B"), video] as never[];
        const adopted = applyShotReview(nodes, "board-A", "same", { adopted: review.adopted, continuityNote: "服装一致" });
        expect(adopted.error).toBeUndefined();
        const mirrorA = (adopted.nodes[0] as { metadata: { storyboard: StoryboardMirror } }).metadata.storyboard;
        const mirrorB = (adopted.nodes[1] as { metadata: { storyboard: StoryboardMirror } }).metadata.storyboard;
        expect(mirrorA.shots[0].review?.adopted?.storageKey).toBe("video:v1-2");
        expect(mirrorB.shots[0].review).toBeUndefined();
        const reshoot = applyShotReview(adopted.nodes, "board-A", "same", { reshootReason: "道具穿帮" });
        const after = (reshoot.nodes[0] as { metadata: { storyboard: StoryboardMirror } }).metadata.storyboard;
        expect(after.shots[0].review?.adopted).toEqual(review.adopted);
        expect(after.shots[0].review?.reshootReason).toBe("道具穿帮");
        // 身份对不上显形拒绝，不写假采用。
        expect(applyShotReview(nodes, "board-A", "same", { adopted: { nodeId: "v1", slotId: "s2", storageKey: "video:other" } }).error).toContain("不一致");
        expect(applyShotReview(nodes, "board-A", "missing", { continuityNote: "x" }).error).toContain("不存在");
    });
});
