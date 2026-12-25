// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    clampStoryboardShotDurationSeconds,
    normalizeStoryboardShotDuration,
    normalizeStoryboardShotSize,
    postprocessStoryboardMirror,
    postprocessStoryboardShots,
    storyboardShotFingerprint,
    STORYBOARD_SHOT_DURATION_MAX_SECONDS,
    STORYBOARD_SHOT_DURATION_MIN_SECONDS,
    type StoryboardShotDraft,
} from "./storyboard-postprocess";
import type { StoryboardShotMirror } from "./storyboard-mirror";

const draft = (partial: Partial<StoryboardShotDraft> & { no: number }): StoryboardShotDraft => ({ state: "draft", ...partial });
const prevShot = (partial: Partial<StoryboardShotMirror> & { no: number }): StoryboardShotMirror => ({ state: "ready", ...partial });

describe("normalizeStoryboardShotSize", () => {
    test("canonical terms pass through as canonical", () => {
        expect(normalizeStoryboardShotSize("远景")).toEqual({ value: "远景", status: "canonical" });
        expect(normalizeStoryboardShotSize("大特写")).toEqual({ value: "大特写", status: "canonical" });
    });

    test("skill-table short forms map to canonical terms", () => {
        expect(normalizeStoryboardShotSize("远")).toEqual({ value: "远景", status: "mapped" });
        expect(normalizeStoryboardShotSize("全")).toEqual({ value: "全景", status: "mapped" });
        expect(normalizeStoryboardShotSize("中")).toEqual({ value: "中景", status: "mapped" });
        expect(normalizeStoryboardShotSize("近")).toEqual({ value: "近景", status: "mapped" });
        expect(normalizeStoryboardShotSize("特")).toEqual({ value: "特写", status: "mapped" });
    });

    test("english canonical terms and synonyms map", () => {
        expect(normalizeStoryboardShotSize("extreme wide")).toEqual({ value: "大远景", status: "mapped" });
        expect(normalizeStoryboardShotSize("close-up")).toEqual({ value: "特写", status: "mapped" });
        expect(normalizeStoryboardShotSize("Close-Up")).toEqual({ value: "特写", status: "mapped" });
        expect(normalizeStoryboardShotSize("medium close-up")).toEqual({ value: "中近景", status: "mapped" });
        expect(normalizeStoryboardShotSize("long shot")).toEqual({ value: "远景", status: "mapped" });
        expect(normalizeStoryboardShotSize("CU")).toEqual({ value: "特写", status: "mapped" });
        expect(normalizeStoryboardShotSize("MS")).toEqual({ value: "中景", status: "mapped" });
        expect(normalizeStoryboardShotSize("full shot")).toEqual({ value: "全景", status: "mapped" });
    });

    test("trailing 镜头 suffix is stripped before mapping", () => {
        expect(normalizeStoryboardShotSize("远景镜头")).toEqual({ value: "远景", status: "mapped" });
        expect(normalizeStoryboardShotSize("特写镜头")).toEqual({ value: "特写", status: "mapped" });
    });

    test("unmapped values are kept verbatim, never silently rewritten", () => {
        expect(normalizeStoryboardShotSize("banana")).toEqual({ value: "banana", status: "unmapped" });
        expect(normalizeStoryboardShotSize("唯美的远景氛围")).toEqual({ value: "唯美的远景氛围", status: "unmapped" });
        expect(normalizeStoryboardShotSize("")).toEqual({ value: "", status: "unmapped" });
    });
});

describe("duration parsing and clamping", () => {
    test("clamp rounds and clamps into [5, 15]", () => {
        expect(clampStoryboardShotDurationSeconds(7.4)).toBe(7);
        expect(clampStoryboardShotDurationSeconds(1)).toBe(STORYBOARD_SHOT_DURATION_MIN_SECONDS);
        expect(clampStoryboardShotDurationSeconds(99)).toBe(STORYBOARD_SHOT_DURATION_MAX_SECONDS);
        expect(clampStoryboardShotDurationSeconds(0)).toBe(STORYBOARD_SHOT_DURATION_MIN_SECONDS);
    });

    test("in-range integer numbers are ok and untouched", () => {
        expect(normalizeStoryboardShotDuration(8)).toEqual({ seconds: 8, status: "ok" });
        expect(normalizeStoryboardShotDuration(5)).toEqual({ seconds: 5, status: "ok" });
        expect(normalizeStoryboardShotDuration(15)).toEqual({ seconds: 15, status: "ok" });
    });

    test("strings are parsed, out-of-range numbers are clamped, both count as adjusted", () => {
        expect(normalizeStoryboardShotDuration("8")).toEqual({ seconds: 8, status: "adjusted" });
        expect(normalizeStoryboardShotDuration("约 8 秒")).toEqual({ seconds: 8, status: "adjusted" });
        expect(normalizeStoryboardShotDuration("5s")).toEqual({ seconds: 5, status: "adjusted" });
        expect(normalizeStoryboardShotDuration(3)).toEqual({ seconds: 5, status: "adjusted" });
        expect(normalizeStoryboardShotDuration(20)).toEqual({ seconds: 15, status: "adjusted" });
        expect(normalizeStoryboardShotDuration(7.5)).toEqual({ seconds: 8, status: "adjusted" });
    });

    test("unparseable values are reported, absent values are not", () => {
        expect(normalizeStoryboardShotDuration("长镜头")).toEqual({ status: "unparsed" });
        expect(normalizeStoryboardShotDuration(Number.NaN)).toEqual({ status: "unparsed" });
        expect(normalizeStoryboardShotDuration(undefined)).toEqual({ status: "absent" });
        expect(normalizeStoryboardShotDuration(null)).toEqual({ status: "absent" });
        expect(normalizeStoryboardShotDuration("")).toEqual({ status: "absent" });
    });
});

describe("storyboardShotFingerprint", () => {
    test("ignores shot number, state and product references", () => {
        const a = draft({ no: 1, title: "开场", shotSize: "特写", duration: 8, state: "video_done", imageNodeId: "img1" });
        const b = draft({ no: 7, title: "开场", shotSize: "特写", duration: 8, state: "draft" });
        expect(storyboardShotFingerprint(a)).toBe(storyboardShotFingerprint(b));
    });

    test("treats synonyms and character order as the same content", () => {
        const a = draft({ no: 1, title: "对峙", shotSize: "close-up", characterNodeIds: ["c2", "c1"] });
        const b = draft({ no: 1, title: "对峙", shotSize: "特写", characterNodeIds: ["c1", "c2"] });
        expect(storyboardShotFingerprint(a)).toBe(storyboardShotFingerprint(b));
    });

    test("changes with content", () => {
        const a = draft({ no: 1, title: "开场" });
        expect(storyboardShotFingerprint(a)).not.toBe(storyboardShotFingerprint({ ...a, title: "落幕" }));
        expect(storyboardShotFingerprint(a)).not.toBe(storyboardShotFingerprint({ ...a, shotSize: "远景" }));
        expect(storyboardShotFingerprint(a)).not.toBe(storyboardShotFingerprint({ ...a, duration: 9 }));
    });
});

describe("postprocessStoryboardShots field normalization", () => {
    test("normalizes sizes and durations and counts every change", () => {
        const { shots, report } = postprocessStoryboardShots([], [
            draft({ no: 1, shotSize: "close-up", duration: "8" }),
            draft({ no: 2, shotSize: "远景", duration: 8 }),
            draft({ no: 3, shotSize: "banana", duration: "长镜头" }),
            draft({ no: 4, duration: 99 }),
        ]);
        expect(shots[0]).toMatchObject({ shotSize: "特写", duration: 8 });
        expect(shots[1]).toMatchObject({ shotSize: "远景", duration: 8 });
        // Unmapped size and unparsed duration are preserved verbatim in the draft layer.
        expect(shots[2]).toMatchObject({ shotSize: "banana", duration: "长镜头" });
        expect(shots[3].duration).toBe(15);
        expect(report.shotSizesNormalized).toBe(1);
        expect(report.shotSizesUnmapped).toBe(1);
        expect(report.durationsAdjusted).toBe(2);
        expect(report.durationsUnparsed).toBe(1);
        expect(report.idsCreated).toBe(4);
        expect(report.unmatchedPrevShots).toBe(0);
    });

    test("never adds, drops or reorders shots, and does not mutate inputs", () => {
        const next = [draft({ no: 2, title: "乙" }), draft({ no: 1, title: "甲" })];
        const snapshot = JSON.parse(JSON.stringify(next)) as unknown;
        const { shots } = postprocessStoryboardShots([], next);
        expect(shots.map((s) => s.no)).toEqual([2, 1]);
        expect(next).toEqual(snapshot);
    });
});

describe("postprocessStoryboardShots id inheritance", () => {
    const prev = [
        prevShot({ id: "s-a", no: 1, title: "开场", shotSize: "远景", duration: 5, imageNodeId: "img-a", state: "image_done" }),
        prevShot({ id: "s-b", no: 2, title: "对峙", shotSize: "中景", duration: 8 }),
        prevShot({ id: "s-c", no: 3, title: "落幕", shotSize: "特写", duration: 6, videoNodeId: "vid-c", state: "video_done" }),
    ];

    test("deleting a middle shot: survivors keep ids and products via fingerprint despite renumbering", () => {
        const { shots, report } = postprocessStoryboardShots(prev, [
            draft({ no: 1, title: "开场", shotSize: "远景", duration: 5 }),
            draft({ no: 2, title: "落幕", shotSize: "特写", duration: 6 }),
        ]);
        expect(shots[0]).toMatchObject({ id: "s-a", imageNodeId: "img-a" });
        expect(shots[1]).toMatchObject({ id: "s-c", videoNodeId: "vid-c" });
        expect(report.idsInheritedByFingerprint).toBe(2);
        expect(report.idsInheritedByNumber).toBe(0);
        expect(report.productsInherited).toBe(2);
        expect(report.idsCreated).toBe(0);
        expect(report.unmatchedPrevShots).toBe(1);
    });

    test("inserting a shot: neighbours keep ids via fingerprint, the new shot gets a fresh id", () => {
        const { shots, report } = postprocessStoryboardShots(prev.slice(0, 2), [
            draft({ no: 1, title: "开场", shotSize: "远景", duration: 5 }),
            draft({ no: 2, title: "插叙", shotSize: "近景", duration: 7 }),
            draft({ no: 3, title: "对峙", shotSize: "中景", duration: 8 }),
        ]);
        expect(shots[0].id).toBe("s-a");
        expect(shots[2].id).toBe("s-b");
        expect(shots[1].id).toBeTruthy();
        expect(shots[1].id).not.toBe("s-a");
        expect(shots[1].id).not.toBe("s-b");
        expect(report.idsInheritedByFingerprint).toBe(2);
        expect(report.idsCreated).toBe(1);
        expect(report.unmatchedPrevShots).toBe(0);
    });

    test("editing a shot in place: same number inherits id and products", () => {
        const { shots, report } = postprocessStoryboardShots(prev, [
            draft({ no: 1, title: "开场", shotSize: "远景", duration: 5 }),
            draft({ no: 2, title: "对峙升级", shotSize: "近景", duration: 10 }),
            draft({ no: 3, title: "落幕", shotSize: "特写", duration: 6 }),
        ]);
        expect(shots[1]).toMatchObject({ id: "s-b" });
        expect(report.idsInheritedByNumber).toBe(1);
        expect(report.idsInheritedByFingerprint).toBe(2);
        expect(report.idsCreated).toBe(0);
    });

    test("explicit ids align by id and only fill missing products", () => {
        const { shots, report } = postprocessStoryboardShots(prev, [
            draft({ id: "s-c", no: 1, title: "改了标题也认 id", imageNodeId: "img-new" }),
        ]);
        expect(shots[0]).toMatchObject({ id: "s-c", imageNodeId: "img-new", videoNodeId: "vid-c" });
        expect(report.productsInherited).toBe(1);
        expect(report.idsCreated).toBe(0);
        expect(report.unmatchedPrevShots).toBe(2);
    });

    test("existing products on the new shot are never overwritten", () => {
        const { shots, report } = postprocessStoryboardShots(prev, [
            draft({ no: 3, title: "落幕", shotSize: "特写", duration: 6, videoNodeId: "vid-new" }),
        ]);
        expect(shots[0]).toMatchObject({ id: "s-c", videoNodeId: "vid-new" });
        expect(report.productsInherited).toBe(0);
    });

    test("two identical new shots get distinct deterministic ids", () => {
        const make = () => postprocessStoryboardShots([], [draft({ no: 1, title: "同" }), draft({ no: 2, title: "同" })]);
        const first = make();
        expect(first.shots[0].id).toBeTruthy();
        expect(first.shots[0].id).not.toBe(first.shots[1].id);
        expect(make().shots.map((s) => s.id)).toEqual(first.shots.map((s) => s.id));
        expect(first.report.idsCreated).toBe(2);
    });

    test("an injected createId is honored", () => {
        let n = 0;
        const { shots } = postprocessStoryboardShots([], [draft({ no: 1, title: "甲" })], { createId: () => `custom-${++n}` });
        expect(shots[0].id).toBe("custom-1");
    });

    test("idempotent: processing the output again changes nothing and reports no work", () => {
        const next = [
            draft({ no: 1, title: "开场", shotSize: "远景", duration: 5 }),
            draft({ no: 2, title: "对峙升级", shotSize: "近景", duration: 10 }),
            draft({ no: 3, title: "落幕", shotSize: "特写", duration: 6 }),
            draft({ no: 4, title: "新镜", shotSize: "全景", duration: "9" }),
        ];
        const once = postprocessStoryboardShots(prev, next);
        const twice = postprocessStoryboardShots(once.shots as StoryboardShotMirror[], once.shots);
        expect(twice.shots).toEqual(once.shots);
        expect(twice.report).toEqual({
            shotSizesNormalized: 0,
            shotSizesUnmapped: 0,
            durationsAdjusted: 0,
            durationsUnparsed: 0,
            idsInheritedByFingerprint: 0,
            idsInheritedByNumber: 0,
            idsCreated: 0,
            productsInherited: 0,
            unmatchedPrevShots: 0,
        });
    });
});

describe("postprocessStoryboardMirror", () => {
    test("keeps step and confirmedSteps, drops unparsed string durations with a count", () => {
        const { mirror, report } = postprocessStoryboardMirror(null, {
            version: 1,
            step: 3,
            confirmedSteps: [1],
            shots: [draft({ no: 1, title: "开场", duration: "长镜头" }), draft({ no: 2, title: "落幕", duration: "8" })],
        });
        expect(mirror.step).toBe(3);
        expect(mirror.confirmedSteps).toEqual([1]);
        expect(mirror.shots[0].duration).toBeUndefined();
        expect(mirror.shots[1].duration).toBe(8);
        expect(mirror.shots.every((s) => !!s.id)).toBe(true);
        expect(report.durationsUnparsed).toBe(1);
    });
});

describe("C1 review 后处理继承", () => {
    const review = { adopted: { nodeId: "v1", slotId: "s2", storageKey: "video:v1-2" }, continuityNote: "服装一致" };
    test("改稿/重排/提示词更新保留采用记录，Agent 自填 review 被忽略", () => {
        const prev: StoryboardShotMirror[] = [
            { id: "a", no: 1, title: "推门", state: "video_done", videoNodeId: "v1", review },
            { id: "b", no: 2, title: "回头", state: "video_done", videoNodeId: "v2" },
        ];
        // 重排 + 改标题 + Agent 试图给 b 自填采用、改 a 的采用版。
        const next: StoryboardShotDraft[] = [
            { id: "b", no: 1, title: "回头改", state: "video_done", review: { adopted: { nodeId: "v2", storageKey: "video:fake" } } },
            { id: "a", no: 2, title: "推门改", state: "video_done", imagePrompt: "新提示词", review: { adopted: { nodeId: "v1", slotId: "s1", storageKey: "video:v1-1" } } },
            { no: 3, title: "新镜", state: "draft", review: { adopted: { nodeId: "v9", storageKey: "video:fake" } } },
        ];
        const { shots } = postprocessStoryboardShots(prev, next);
        expect(shots[0].review).toBeUndefined();
        expect(shots[1].review).toEqual(review);
        expect(shots[2].review).toBeUndefined();
    });
});
