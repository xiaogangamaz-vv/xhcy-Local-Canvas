// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { applyTimelineEdit, assembleFilmSequence, sanitizeSequenceEdits, sequenceShotKey, snapTrimDuration, withSequenceClipEdit, withSequenceDetachedAudio, withSequenceSegmentEnabled, withSequenceShotDuration, withSequenceShotEnabled, withSequenceShotOrder, withSequenceShotTrack, withSequenceShotsDurationReset, withSequenceShotsEnabled, withSequenceSplitAdded, withSequenceSplitsCleared, withSequenceTextClips, withSequenceTrackState, withSequenceTransition, SEQUENCE_DEFAULT_SHOT_DURATION_SEC, type SequenceEdits } from "./sequence-model";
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
            tracks: { a: 1, b: 0, c: 99, d: 1.5, e: "2" },
        });
        expect(clean).toEqual({
            version: 1,
            order: ["a", "b"],
            durationOverridesSec: { a: 7.3, e: 3 },
            disabledShotKeys: ["x"],
            transitions: { a: "cut", c: "dissolve" },
            tracks: { a: 1 },
            clipEdits: {},
            splits: {},
            disabledSegments: [],
            trackStates: {},
            detachedAudioShotKeys: [],
            textClips: [],
            exportTargetNodeId: undefined,
            boardNodeId: undefined,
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
        // A5：视频已删、静帧仍在——选定产物（静帧）可用，视频缺失单独标记供视频交付拦截。
        expect(film?.shots[0].productMissing).toBe(false);
        expect(film?.shots[0].videoProductMissing).toBe(true);
        expect(film?.shots[0].productNodeId).toBe("img1");
        expect(film?.shots[0].productKind).toBe("image");
        expect(film?.shots[1].productMissing).toBe(true);
        expect(film?.shots[1].productNodeId).toBeUndefined();
        expect(film?.shots[1].focusNodeId).toBe("sb1");
        expect(film?.missingProductShots).toBe(1);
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

describe("timeline tracks / batch / trim snap (ComfyReel #20)", () => {
    const nodes = () => [storyboardNode([shot({ no: 1, id: "s1", duration: 5 }), shot({ no: 2, id: "s2", duration: 6 }), shot({ no: 3, id: "s3", duration: 7 })])];

    test("shot track assignment opens a new track without changing order or timing", () => {
        const edits = withSequenceShotTrack(undefined, "s2", 1);
        expect(edits.tracks).toEqual({ s2: 1 });
        const film = assembleFilmSequence(nodes(), edits)!;
        expect(film.trackCount).toBe(2);
        expect(film.shots.map((item) => [item.key, item.track, item.startSec])).toEqual([
            ["s1", 0, 0],
            ["s2", 1, 5],
            ["s3", 0, 11],
        ]);
        expect(film.totalDurationSec).toBe(18);
        // 回主轨删键；越界夹到上限。
        expect(withSequenceShotTrack(edits, "s2", 0).tracks).toEqual({});
        expect(withSequenceShotTrack(undefined, "s1", 99).tracks).toEqual({ s1: 7 });
        expect(assembleFilmSequence(nodes())!.trackCount).toBe(1);
    });

    test("batch enable/disable and duration reset produce one edits object", () => {
        const disabled = withSequenceShotsEnabled(undefined, ["s1", "s3"], false);
        expect(disabled.disabledShotKeys).toEqual(["s1", "s3"]);
        expect(withSequenceShotsEnabled(disabled, ["s1"], true).disabledShotKeys).toEqual(["s3"]);
        const withDurations = withSequenceShotDuration(withSequenceShotDuration(undefined, "s1", 9), "s2", 9);
        expect(withSequenceShotsDurationReset(withDurations, ["s1", "s2"]).durationOverridesSec).toEqual({});
    });

    test("trim snaps the end to the playhead or next boundary within threshold", () => {
        // 本镜 5s 起、原始拖到 4.8s（终点 9.8），播放头在 10s → 吸附成 5s。
        expect(snapTrimDuration({ startSec: 5, rawDurationSec: 4.8, playheadSec: 10 })).toEqual({ durationSec: 5, snappedTo: "playhead" });
        // 下一镜起点 11s，原始终点 10.8 → 吸附到下一镜边界。
        expect(snapTrimDuration({ startSec: 5, rawDurationSec: 5.8, nextStartSec: 11 })).toEqual({ durationSec: 6, snappedTo: "next" });
        // 阈值外不吸附；下限 0.5s；0.1s 取整。
        expect(snapTrimDuration({ startSec: 5, rawDurationSec: 3.24, playheadSec: 10 })).toEqual({ durationSec: 3.2, snappedTo: null });
        expect(snapTrimDuration({ startSec: 5, rawDurationSec: 0.1, playheadSec: 5.2 })).toEqual({ durationSec: 0.5, snappedTo: "playhead" });
        expect(snapTrimDuration({ startSec: 0, rawDurationSec: 4 })).toEqual({ durationSec: 4, snappedTo: null });
    });
});

describe("applyTimelineEdit (edit_timeline)", () => {
    const nodes = () => [storyboardNode([shot({ no: 1, id: "s1", duration: 5 }), shot({ no: 2, id: "s2", duration: 6 })])];

    test("applies order/durations/disabled/transitions/tracks in one edit", () => {
        const result = applyTimelineEdit(nodes(), undefined, { order: ["s2", "s1"], durationsSec: { s1: 8 }, disabledShotKeys: ["s2"], transitions: { s2: "cut" }, tracks: { s1: 1 } });
        expect(result.errors).toEqual([]);
        expect(result.summary.length).toBe(5);
        const film = assembleFilmSequence(nodes(), result.edits)!;
        expect(film.shots.map((item) => item.key)).toEqual(["s2", "s1"]);
        expect(film.shots[1].durationSec).toBe(8);
        expect(film.shots[0].enabled).toBe(false);
        expect(film.shots[0].transitionAfter).toBe("cut");
        expect(film.shots[1].track).toBe(1);
    });

    test("unknown keys reject the whole edit with named errors, nothing half-applied", () => {
        const before = withSequenceShotDuration(undefined, "s1", 9);
        const result = applyTimelineEdit(nodes(), before, { order: ["s1", "ghost"], durationsSec: { s2: 3 } });
        expect(result.errors.join(" ")).toContain("ghost");
        expect(result.edits.durationOverridesSec).toEqual({ s1: 9 });
        expect(result.edits.order).toEqual([]);
    });

    test("rejects non-permutation order, bad durations, bad transitions/tracks, empty edit, no storyboard", () => {
        expect(applyTimelineEdit(nodes(), undefined, { order: ["s1"] }).errors.join(" ")).toContain("排列");
        expect(applyTimelineEdit(nodes(), undefined, { durationsSec: { s1: 0.1 } }).errors.join(" ")).toContain("时长非法");
        expect(applyTimelineEdit(nodes(), undefined, { transitions: { s1: "fade" as never } }).errors.join(" ")).toContain("转场非法");
        expect(applyTimelineEdit(nodes(), undefined, { tracks: { s1: 99 } }).errors.join(" ")).toContain("轨道非法");
        expect(applyTimelineEdit(nodes(), undefined, {}).errors.join(" ")).toContain("没有给出任何改动");
        expect(applyTimelineEdit([], undefined, { order: [] }).errors.join(" ")).toContain("没有分镜表");
    });

    test("null duration clears the override; enabledShotKeys re-enables", () => {
        const before = withSequenceShotsEnabled(withSequenceShotDuration(undefined, "s1", 9), ["s1"], false);
        const result = applyTimelineEdit(nodes(), before, { durationsSec: { s1: null }, enabledShotKeys: ["s1"] });
        expect(result.errors).toEqual([]);
        expect(result.edits.durationOverridesSec).toEqual({});
        expect(result.edits.disabledShotKeys).toEqual([]);
    });
});

describe("batch4 timeline edits (transitions/clip/split/track/text)", () => {
    const nodes = () => [
        storyboardNode([shot({ no: 1, id: "s1", duration: 10, videoNodeId: "v1", dialogue: "你好" }), shot({ no: 2, id: "s2", duration: 6 })]),
        videoNode("v1", { content: "blob:v1", durationMs: 10000 }),
    ];

    test("new transition kinds sanitize and assemble", () => {
        const clean = sanitizeSequenceEdits({ version: 1, transitions: { s1: "fade-black", s2: "pixel-dissolve", s3: "fade" } });
        expect(clean?.transitions).toEqual({ s1: "fade-black", s2: "pixel-dissolve" });
        const film = assembleFilmSequence(nodes(), clean);
        expect(film?.shots[0].transitionAfter).toBe("fade-black");
    });

    test("clip speed changes effective duration, volume/fade/mute pass through, values clamp", () => {
        let edits = withSequenceClipEdit(undefined, "s1", { speed: 2, volume: 0.5, fadeInSec: 1, muted: true });
        edits = withSequenceClipEdit(edits, "s2", { speed: 99, volume: 9, fadeOutSec: 99 });
        const film = assembleFilmSequence(nodes(), edits);
        expect(film?.shots[0].baseDurationSec).toBe(10);
        expect(film?.shots[0].durationSec).toBe(5);
        expect(film?.shots[0].volume).toBe(0.5);
        expect(film?.shots[0].fadeInSec).toBe(1);
        expect(film?.shots[0].muted).toBe(true);
        expect(film?.shots[1].speed).toBe(4);
        expect(film?.shots[1].volume).toBe(2);
        expect(film?.shots[1].fadeOutSec).toBe(5);
        expect(film?.totalDurationSec).toBe(6.5);
    });

    test("splits expand segments, disabled segment leaves total, clear resets", () => {
        let edits = withSequenceSplitAdded(undefined, "s1", 4);
        edits = withSequenceSplitAdded(edits, "s1", 4.1);
        expect(edits.splits?.s1).toEqual([4]);
        edits = withSequenceSegmentEnabled(edits, "s1#1", false);
        const film = assembleFilmSequence(nodes(), edits);
        expect(film?.shots[0].segments.map((segment) => [segment.sourceStartSec, segment.sourceEndSec, segment.enabled])).toEqual([
            [0, 4, true],
            [4, 10, false],
        ]);
        expect(film?.totalDurationSec).toBe(10);
        expect(film?.enabledSegmentCount).toBe(2);
        const cleared = withSequenceSplitsCleared(edits, "s1");
        expect(cleared.splits?.s1).toBeUndefined();
        expect(cleared.disabledSegments).toEqual([]);
    });

    test("track mute/hide derive onto shots and film trackStates", () => {
        let edits = withSequenceTrackState(undefined, "video-0", { muted: true });
        edits = withSequenceTrackState(edits, "subtitle", { hidden: true });
        const film = assembleFilmSequence(nodes(), edits);
        expect(film?.shots[0].trackMuted).toBe(true);
        expect(film?.trackStates.subtitle?.hidden).toBe(true);
        expect(withSequenceTrackState(edits, "video-0", { muted: false }).trackStates?.["video-0"]).toBeUndefined();
    });

    test("detached audio adds aligned audio clip and mutes the shot; undo restores", () => {
        const edits = withSequenceDetachedAudio(undefined, "s1", true);
        const film = assembleFilmSequence(nodes(), edits);
        expect(film?.shots[0].audioDetached).toBe(true);
        expect(film?.shots[0].muted).toBe(true);
        const detached = film?.audioClips.find((clip) => clip.detachedFromShotKey === "s1");
        expect(detached?.startSec).toBe(0);
        expect(detached?.durationSec).toBe(10);
        expect(detached?.hasMedia).toBe(true);
        const restored = withSequenceDetachedAudio(edits, "s1", false);
        expect(restored.clipEdits?.s1).toBeUndefined();
    });

    test("text clips sanitize, sort and pass through; missing report names shots", () => {
        const edits = withSequenceTextClips(undefined, [
            { id: "t2", kind: "title", text: "片头", startSec: 5, durationSec: 3 },
            { id: "t1", kind: "subtitle", text: "字幕", startSec: 0, durationSec: 2, transform: { x: 99, scale: 2 } },
            { id: "", kind: "title", text: "坏", startSec: 0, durationSec: 1 },
        ]);
        const film = assembleFilmSequence(nodes(), edits);
        expect(film?.textClips.map((clip) => clip.id)).toEqual(["t1", "t2"]);
        expect(film?.textClips[0].transform).toEqual({ x: 50, scale: 2 });
        expect(film?.missingReport).toEqual([{ key: "s2", no: 2, reason: "no-product", enabled: true }]);
    });
});

describe("A5 参考图缺失与交付产物缺失分离", () => {
    test("视频可用时不能因参考图不在集合里剔除视频", () => {
        const board = storyboardNode([shot({ id: "a", no: 1, imageNodeId: "image-a", videoNodeId: "v" })]);
        const v = videoNode("v", { storageKey: "video:a", durationMs: 5000, naturalWidth: 1280, naturalHeight: 720 });
        const film = assembleFilmSequence([board, v])!;
        expect(film.shots[0].productNodeId).toBe("v");
        expect(film.shots[0].productKind).toBe("video");
        expect(film.shots[0].productMissing).toBe(false);
        expect(film.shots[0].referenceImageMissing).toBe(true);
        expect(film.missingReport).toHaveLength(0);
    });

    test("视频已删但图片仍在：时间线保留静帧，视频交付缺失单独标记", () => {
        const board = storyboardNode([shot({ id: "a", no: 1, imageNodeId: "img", videoNodeId: "gone" })]);
        const img = node({ id: "img", type: CanvasNodeType.Image, metadata: { content: "x.png", storageKey: "image:a" } });
        const film = assembleFilmSequence([board, img])!;
        expect(film.shots[0].productNodeId).toBe("img");
        expect(film.shots[0].productKind).toBe("image");
        expect(film.shots[0].videoProductMissing).toBe(true);
    });

    test("多表显式选表；选不存在的表返回 null 不回退第一张", () => {
        const b1 = storyboardNode([shot({ id: "a", no: 1 })], "board-A");
        const b2 = storyboardNode([shot({ id: "b", no: 1 })], "board-B");
        expect(assembleFilmSequence([b1, b2], undefined, "board-B")?.storyboardNodeId).toBe("board-B");
        expect(assembleFilmSequence([b1, b2], undefined, "removed")).toBeNull();
    });
});

describe("B4 multi-board scope", () => {
    const board50 = (boardId: string, prefix: string) => {
        const shots = Array.from({ length: 50 }, (_, i) => shot({ id: `shot-${i + 1}`, no: i + 1, duration: 5, imageNodeId: `${prefix}-img-${i + 1}`, videoNodeId: `${prefix}-v-${i + 1}`, dialogue: `${prefix}台词${i + 1}` }));
        const videos = shots.map((sh) => videoNode(sh.videoNodeId!, { status: "success", content: "blob:x", storageKey: `video:${sh.videoNodeId}`, durationMs: 5000, naturalWidth: 1280, naturalHeight: 720 }));
        return { board: storyboardNode(shots, boardId), videos };
    };

    test("two boards x50 same shot ids: explicit selection, no silent first board", () => {
        const a = board50("board-A", "a");
        const b = board50("board-B", "b");
        const nodes = [a.board, b.board, ...a.videos, ...b.videos];
        expect(assembleFilmSequence(nodes)).toBeNull();
        expect(assembleFilmSequence(nodes, undefined, "board-B")?.storyboardNodeId).toBe("board-B");
        expect(assembleFilmSequence(nodes, undefined, "removed")).toBeNull();
        const filmB = assembleFilmSequence(nodes, undefined, "board-B")!;
        expect(filmB.shots).toHaveLength(50);
        expect(filmB.shots.every((sh) => sh.productNodeId?.startsWith("b-v-"))).toBe(true);
        expect(filmB.subtitles.every((cue) => cue.text.startsWith("b台词"))).toBe(true);
        // B 表单独调序不串 A；编辑绑定 B 后套到 A 不生效。
        const editsB: SequenceEdits = { version: 1, boardNodeId: "board-B", order: [...filmB.shots.map((sh) => sh.key)].reverse(), durationOverridesSec: {}, disabledShotKeys: ["shot-1"], transitions: {} };
        const reordered = assembleFilmSequence(nodes, editsB, "board-B")!;
        expect(reordered.shots[0].no).toBe(50);
        expect(reordered.shots.find((sh) => sh.no === 1)?.enabled).toBe(false);
        const filmA = assembleFilmSequence(nodes, editsB, "board-A")!;
        expect(filmA.shots[0].no).toBe(1);
        expect(filmA.shots.every((sh) => sh.enabled)).toBe(true);
        // 编辑所属表可自动确定范围。
        expect(assembleFilmSequence(nodes, editsB)?.storyboardNodeId).toBe("board-B");
    });

    test("single board 100 shots without reference images still assembles 100; missing video named", () => {
        const shots = Array.from({ length: 100 }, (_, i) => shot({ id: `s${i + 1}`, no: i + 1, duration: 5, imageNodeId: `img-${i + 1}`, videoNodeId: `v-${i + 1}` }));
        const videos = shots.filter((_, i) => i !== 36).map((sh) => videoNode(sh.videoNodeId!, { status: "success", content: "blob:x", storageKey: `video:${sh.videoNodeId}`, durationMs: 5000 }));
        const film = assembleFilmSequence([storyboardNode(shots, "only"), ...videos])!;
        expect(film.shots).toHaveLength(100);
        expect(film.shots.filter((sh) => sh.referenceImageMissing)).toHaveLength(100);
        expect(film.shots[36].videoProductMissing).toBe(true);
        expect(film.missingReport.map((entry) => entry.no)).toEqual([37]);
    });

    test("dubbing audio follows board attribution, ambiguous same shot id excluded", () => {
        const a = board50("board-A", "a");
        const b = board50("board-B", "b");
        const nodes = [a.board, b.board, ...a.videos, ...b.videos,
            audioNode("dub-ambiguous", { status: "success", content: "blob:a", storageKey: "audio:1", durationMs: 1000, shotId: "shot-1" }),
            audioNode("dub-b", { status: "success", content: "blob:b", storageKey: "audio:2", durationMs: 1000, shotId: "shot-1", boardNodeId: "board-B" } as CanvasNodeData["metadata"]),
            audioNode("bgm", { status: "success", content: "blob:c", storageKey: "audio:3", durationMs: 1000 }),
        ];
        const filmB = assembleFilmSequence(nodes, undefined, "board-B")!;
        expect(filmB.audioClips.map((clip) => clip.nodeId)).toEqual(["dub-b", "bgm"]);
    });
});
