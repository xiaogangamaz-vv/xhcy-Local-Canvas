// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { assembleFilmSequence, sanitizeSequenceEdits, sequenceShotKey, withSequenceShotDuration, withSequenceShotEnabled, withSequenceShotOrder, withSequenceTransition, SEQUENCE_DEFAULT_SHOT_DURATION_SEC, type SequenceEdits } from "./sequence-model";
import type { StoryboardMirror, StoryboardShotMirror } from "./storyboard-mirror";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const shot = (partial: Partial<StoryboardShotMirror> & { no: number }): StoryboardShotMirror => ({ state: "draft", ...partial });
const mirror = (shots: StoryboardShotMirror[]): StoryboardMirror => ({ version: 1, step: 3, confirmedSteps: [], shots });

function node(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return { type: CanvasNodeType.Text, title: partial.id, position: { x: 0, y: 0 }, width: 320, height: 200, metadata: {}, ...partial } as CanvasNodeData;
}

function storyboardNode(shots: StoryboardShotMirror[], id = "sb1"): CanvasNodeData {
    return node({ id, type: CanvasNodeType.Text, title: "分镜表", metadata: { storyboard: mirror(shots) } });
}

function videoNode(id: string, metadata: CanvasNodeData["metadata"]): CanvasNodeData {
    return node({ id, type: CanvasNodeType.Video, metadata });
}

function audioNode(id: string, metadata: CanvasNodeData["metadata"]): CanvasNodeData {
    return node({ id, type: CanvasNodeType.Audio, title: id, metadata });
}

describe("sequenceShotKey", () => {
    test("prefers the stable shot id and falls back to no-index", () => {
        expect(sequenceShotKey(shot({ no: 1, id: "s1" }), 0)).toBe("s1");
        expect(sequenceShotKey(shot({ no: 2 }), 3)).toBe("no-2-3");
    });
});

describe("sanitizeSequenceEdits", () => {
    test("rejects non-objects and wrong versions wholesale", () => {
        for (const input of [null, undefined, 42, "x", [], { version: 2 }, {}]) {
            expect(sanitizeSequenceEdits(input)).toBeUndefined();
        }
    });

    test("drops dirty fields individually and keeps valid ones", () => {
        const clean = sanitizeSequenceEdits({
            version: 1,
            order: ["a", "", "a", 7, "b"],
            durationOverridesSec: { a: 7.25, b: -1, c: Number.NaN, d: "9", e: 3 },
            disabledShotKeys: ["x", "x", ""],
            transitions: { a: "cut", b: "fade", c: "dissolve" },
        });
        expect(clean).toEqual({
            version: 1,
            order: ["a", "b"],
            durationOverridesSec: { a: 7.3, e: 3 },
            disabledShotKeys: ["x"],
            transitions: { a: "cut", c: "dissolve" },
        });
    });
});

describe("sequence edit writers", () => {
    test("build edits from nothing and never mutate the input", () => {
        const first = withSequenceShotOrder(undefined, ["b", "a"]);
        expect(first.order).toEqual(["b", "a"]);
        const second = withSequenceShotDuration(first, "a", 9);
        expect(second.durationOverridesSec).toEqual({ a: 9 });
        expect(first.durationOverridesSec).toEqual({});
        const cleared = withSequenceShotDuration(second, "a", undefined);
        expect(cleared.durationOverridesSec).toEqual({});
        const disabled = withSequenceShotEnabled(cleared, "b", false);
        expect(disabled.disabledShotKeys).toEqual(["b"]);
        expect(withSequenceShotEnabled(disabled, "b", true).disabledShotKeys).toEqual([]);
        expect(withSequenceTransition(undefined, "a", "cut").transitions).toEqual({ a: "cut" });
    });
});

describe("assembleFilmSequence", () => {
    test("returns null without a storyboard mirror", () => {
        expect(assembleFilmSequence([node({ id: "n1" })])).toBeNull();
        expect(assembleFilmSequence([])).toBeNull();
    });

    test("assembles shots in mirror order with cumulative starts and totals", () => {
        const nodes = [storyboardNode([shot({ no: 1, id: "s1", duration: 6 }), shot({ no: 2, id: "s2", duration: 9 })])];
        const film = assembleFilmSequence(nodes);
        expect(film?.storyboardNodeId).toBe("sb1");
        expect(film?.shots.map((clip) => [clip.key, clip.startSec, clip.durationSec, clip.durationSource])).toEqual([
            ["s1", 0, 6, "mirror"],
            ["s2", 6, 9, "mirror"],
        ]);
        expect(film?.totalDurationSec).toBe(15);
        expect(film?.axisDurationSec).toBe(15);
        expect(film?.enabledShots).toBe(2);
    });

    test("edit order wins, stale keys are ignored and new shots append in mirror order", () => {
        const nodes = [storyboardNode([shot({ no: 1, id: "s1", duration: 5 }), shot({ no: 2, id: "s2", duration: 5 }), shot({ no: 3, id: "s3", duration: 5 })])];
        const edits: SequenceEdits = { version: 1, order: ["s3", "gone", "s1"], durationOverridesSec: {}, disabledShotKeys: [], transitions: {} };
        const film = assembleFilmSequence(nodes, edits);
        expect(film?.shots.map((clip) => clip.key)).toEqual(["s3", "s1", "s2"]);
    });

    test("duration priority: override > mirror > media > default", () => {
        const nodes = [
            storyboardNode([
                shot({ no: 1, id: "s1", duration: 6, videoNodeId: "v1" }),
                shot({ no: 2, id: "s2", duration: 6, videoNodeId: "v1" }),
                shot({ no: 3, id: "s3", videoNodeId: "v1" }),
                shot({ no: 4, id: "s4" }),
            ]),
            videoNode("v1", { content: "blob:v", durationMs: 8000 }),
        ];
        const edits: SequenceEdits = { version: 1, order: [], durationOverridesSec: { s1: 12 }, disabledShotKeys: [], transitions: {} };
        const film = assembleFilmSequence(nodes, edits);
        expect(film?.shots.map((clip) => [clip.key, clip.durationSec, clip.durationSource])).toEqual([
            ["s1", 12, "override"],
            ["s2", 6, "mirror"],
            ["s3", 8, "media"],
            ["s4", SEQUENCE_DEFAULT_SHOT_DURATION_SEC, "default"],
        ]);
    });

    test("media duration is used when the mirror has none", () => {
        const nodes = [storyboardNode([shot({ no: 1, id: "s1", state: "video_done", videoNodeId: "v1" })]), videoNode("v1", { content: "blob:v", durationMs: 12345 })];
        const film = assembleFilmSequence(nodes);
        expect(film?.shots[0].durationSec).toBe(12.345);
        expect(film?.shots[0].durationSource).toBe("media");
        expect(film?.shots[0].productKind).toBe("video");
    });

    test("missing products are flagged like the storyboard board and focus falls back", () => {
        const nodes = [storyboardNode([shot({ no: 1, id: "s1", state: "video_done", videoNodeId: "deleted-video", imageNodeId: "img1" }), shot({ no: 2, id: "s2", state: "image_done", imageNodeId: "deleted-image" })]), node({ id: "img1", type: CanvasNodeType.Image, metadata: { content: "data:image/png;base64,x" } })];
        const film = assembleFilmSequence(nodes);
        expect(film?.shots[0].productMissing).toBe(true);
        expect(film?.shots[0].productNodeId).toBe("img1");
        expect(film?.shots[0].productKind).toBe("image");
        expect(film?.shots[1].productMissing).toBe(true);
        expect(film?.shots[1].productNodeId).toBeUndefined();
        expect(film?.shots[1].focusNodeId).toBe("sb1");
        expect(film?.missingProductShots).toBe(2);
    });

    test("disabled shots keep their axis slot but leave totals and subtitles", () => {
        const nodes = [storyboardNode([shot({ no: 1, id: "s1", duration: 5, dialogue: "你好", speaker: "甲" }), shot({ no: 2, id: "s2", duration: 7, dialogue: "再见" }), shot({ no: 3, id: "s3", duration: 6 })])];
        const edits: SequenceEdits = { version: 1, order: [], durationOverridesSec: {}, disabledShotKeys: ["s2"], transitions: { s1: "cut" } };
        const film = assembleFilmSequence(nodes, edits);
        expect(film?.shots.map((clip) => [clip.key, clip.startSec, clip.enabled])).toEqual([
            ["s1", 0, true],
            ["s2", 5, false],
            ["s3", 12, true],
        ]);
        expect(film?.totalDurationSec).toBe(11);
        expect(film?.axisDurationSec).toBe(18);
        expect(film?.subtitles).toEqual([{ key: "s1", text: "你好", speaker: "甲", startSec: 0, endSec: 5 }]);
        expect(film?.shots[0].transitionAfter).toBe("cut");
        expect(film?.shots[1].transitionAfter).toBe("dissolve");
    });

    test("audio clips line up sequentially and unknown durations stay undefined", () => {
        const nodes = [storyboardNode([shot({ no: 1, id: "s1", duration: 5 })]), audioNode("a1", { content: "blob:a1", durationMs: 4000 }), audioNode("a2", { content: "blob:a2" }), audioNode("a3", { durationMs: 2500 })];
        const film = assembleFilmSequence(nodes);
        expect(film?.audioClips).toEqual([
            { nodeId: "a1", title: "a1", startSec: 0, durationSec: 4, hasMedia: true },
            { nodeId: "a2", title: "a2", startSec: 4, durationSec: undefined, hasMedia: true },
            { nodeId: "a3", title: "a3", startSec: 4, durationSec: 2.5, hasMedia: false },
        ]);
    });

    test("dirty persisted edits are sanitized before assembly", () => {
        const nodes = [storyboardNode([shot({ no: 1, id: "s1", duration: 5 })])];
        const film = assembleFilmSequence(nodes, { version: 9 } as unknown as SequenceEdits);
        expect(film?.shots[0].durationSec).toBe(5);
        expect(film?.shots[0].durationSource).toBe("mirror");
    });

    test("frame follows the main enabled product, same rule as export; disabled shots do not count", () => {
        const nodes = [
            storyboardNode([
                shot({ no: 1, id: "s1", duration: 5, videoNodeId: "v1" }),
                shot({ no: 2, id: "s2", duration: 5, videoNodeId: "v2" }),
                shot({ no: 3, id: "s3", duration: 5, videoNodeId: "v3" }),
            ]),
            videoNode("v1", { content: "blob:v1", naturalWidth: 1024, naturalHeight: 768 }),
            videoNode("v2", { content: "blob:v2", naturalWidth: 1080, naturalHeight: 1920 }),
            videoNode("v3", { content: "blob:v3", naturalWidth: 3840, naturalHeight: 2160 }),
        ];
        // 横竖混排不拼 3840×1920，整对跟随面积最大的启用产物。
        expect(assembleFilmSequence(nodes)?.frame).toEqual({ width: 3840, height: 2160 });
        // 停用最大镜后画幅改跟剩余启用主素材（竖屏），与成片时长只算启用镜头同口径。
        const edits: SequenceEdits = { version: 1, order: [], durationOverridesSec: {}, disabledShotKeys: ["s3"], transitions: {} };
        expect(assembleFilmSequence(nodes, edits)?.frame).toEqual({ width: 1080, height: 1920 });
    });

    test("frame stays unknown when no enabled product carries a size", () => {
        const nodes = [storyboardNode([shot({ no: 1, id: "s1", duration: 5, videoNodeId: "v1" })]), videoNode("v1", { content: "blob:v1" })];
        expect(assembleFilmSequence(nodes)?.frame).toEqual({ width: 0, height: 0 });
        expect(assembleFilmSequence([storyboardNode([shot({ no: 1, id: "s1", duration: 5 })])])?.frame).toEqual({ width: 0, height: 0 });
    });
});
