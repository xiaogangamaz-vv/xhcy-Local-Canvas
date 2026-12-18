// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { parseAsrResponse } from "./audio-unlock";
import { applyRoughCutToSequenceEdits, buildRoughCutPlan, keepIntervals, mergeIntervals } from "./rough-cut";
import { assembleFilmSequence, type SequenceEdits } from "./sequence-model";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const wordSegments = [
    {
        startSec: 0,
        endSec: 3,
        text: "嗯这个产品真的很好用",
        words: [
            { startSec: 0, endSec: 0.4, text: "嗯" },
            { startSec: 0.4, endSec: 1, text: "这个" },
            { startSec: 1, endSec: 1.6, text: "产品" },
            { startSec: 1.6, endSec: 2.2, text: "真的" },
            { startSec: 2.2, endSec: 3, text: "很好用" },
        ],
    },
    { startSec: 5.5, endSec: 8, text: "价格只要九十九" },
    { startSec: 8.2, endSec: 10.7, text: "价格只要九十九" },
];

describe("buildRoughCutPlan", () => {
    test("word-level: filler + long pause + repeated sentence proposals", () => {
        const plan = buildRoughCutPlan(wordSegments);
        expect(plan.granularity).toBe("word");
        const filler = plan.proposals.find((item) => item.kind === "filler");
        expect(filler).toMatchObject({ startSec: 0, endSec: 0.4, text: "嗯" });
        const pause = plan.proposals.find((item) => item.kind === "pause");
        // 间隔 3→5.5 共 2.5s，保留 0.3s：删 3.15–5.35
        expect(pause).toMatchObject({ startSec: 3.15, endSec: 5.35 });
        const repeat = plan.proposals.find((item) => item.kind === "repeat");
        // 重说删前一遍（5.5–8），保留后一遍
        expect(repeat).toMatchObject({ startSec: 5.5, endSec: 8 });
        expect(plan.removableSec).toBeGreaterThan(4);
    });

    test("segment-level degrades explicitly: whole-segment filler only, in-segment filler noticed not cut", () => {
        const plan = buildRoughCutPlan([
            { startSec: 0, endSec: 0.5, text: "那个" },
            { startSec: 0.6, endSec: 4, text: "就是这个东西真的很好用啊朋友们" },
        ]);
        expect(plan.granularity).toBe("segment");
        expect(plan.proposals.filter((item) => item.kind === "filler")).toHaveLength(1);
        expect(plan.proposals[0]).toMatchObject({ startSec: 0, endSec: 0.5 });
        expect(plan.notices.join("")).toContain("段级时间戳");
        expect(plan.notices.join("")).toContain("切不掉");
    });

    test("no timestamps: no proposals, explicit notice, never fabricates", () => {
        const plan = buildRoughCutPlan([]);
        expect(plan.proposals).toEqual([]);
        expect(plan.granularity).toBe("none");
        expect(plan.notices[0]).toContain("没有时间戳");
    });

    test("custom filler list and pause threshold are honoured", () => {
        const plan = buildRoughCutPlan(wordSegments, { fillerWords: ["真的"], pauseThresholdSec: 3 });
        expect(plan.proposals.some((item) => item.kind === "filler" && item.text === "真的")).toBe(true);
        expect(plan.proposals.some((item) => item.kind === "pause")).toBe(false);
    });

    test("stutter repeat at word level deletes the first occurrence", () => {
        const plan = buildRoughCutPlan([
            {
                startSec: 0,
                endSec: 2,
                text: "我我觉得行",
                words: [
                    { startSec: 0, endSec: 0.3, text: "我" },
                    { startSec: 0.3, endSec: 0.6, text: "我" },
                    { startSec: 0.6, endSec: 2, text: "觉得行" },
                ],
            },
        ]);
        expect(plan.proposals).toContainEqual(expect.objectContaining({ kind: "repeat", startSec: 0, endSec: 0.3 }));
    });
});

describe("parseAsrResponse word timestamps (rough-cut input)", () => {
    test("nested segment words and top-level words attach by overlap", () => {
        const nested = parseAsrResponse({ segments: [{ start: 0, end: 2, text: "嗯你好", words: [{ start: 0, end: 0.4, text: "嗯" }, { start: 0.4, end: 2, text: "你好" }] }] });
        expect(nested.segments[0].words).toHaveLength(2);
        const top = parseAsrResponse({ segments: [{ start: 0, end: 2, text: "嗯你好" }], words: [{ start_ms: 0, end_ms: 400, word: "嗯" }] });
        expect(top.segments[0].words?.[0]).toEqual({ startSec: 0, endSec: 0.4, text: "嗯" });
        // 导出再导入的 startSec/endSec 形态可回读
        const roundTrip = parseAsrResponse({ text: "嗯", segments: [{ startSec: 0, endSec: 0.4, text: "嗯" }] });
        expect(roundTrip.segments).toEqual([{ startSec: 0, endSec: 0.4, text: "嗯" }]);
    });
});

describe("applyRoughCutToSequenceEdits", () => {
    test("delete intervals become splits + disabled segments; kept parts splice", () => {
        const result = applyRoughCutToSequenceEdits(undefined, "shot1", 12, [
            { startSec: 0, endSec: 0.4 },
            { startSec: 3.2, endSec: 5.4 },
        ]);
        expect(result.skipped).toEqual([]);
        expect(result.edits.splits?.shot1).toEqual([0.4, 3.2, 5.4]);
        expect(result.edits.disabledSegments).toEqual(["shot1#0", "shot1#2"]);
        expect(result.removedSec).toBeCloseTo(2.6);
        expect(keepIntervals(12, result.applied)).toEqual([
            { startSec: 0.4, endSec: 3.2 },
            { startSec: 5.4, endSec: 12 },
        ]);
    });

    test("edge-hugging interval is skipped with reason instead of widening the delete", () => {
        const result = applyRoughCutToSequenceEdits(undefined, "shot1", 12, [{ startSec: 0.1, endSec: 1 }]);
        expect(result.applied).toEqual([]);
        expect(result.skipped[0].reason).toContain("切不准");
        expect(result.edits.splits?.shot1).toBeUndefined();
    });

    test("existing splits/disabled ranges survive re-indexing", () => {
        const edits: SequenceEdits = {
            version: 1,
            order: [],
            durationOverridesSec: {},
            disabledShotKeys: [],
            transitions: {},
            splits: { shot1: [6] },
            disabledSegments: ["shot1#1", "other#0"],
        };
        const result = applyRoughCutToSequenceEdits(edits, "shot1", 12, [{ startSec: 1, endSec: 2 }]);
        expect(result.edits.splits?.shot1).toEqual([1, 2, 6]);
        // 旧停用段 6–12 在新序号下是 #3；新删段 1–2 是 #1；其它镜停用不动
        expect(result.edits.disabledSegments).toEqual(expect.arrayContaining(["shot1#1", "shot1#3", "other#0"]));
    });

    test("applied edits assemble into a shorter film sequence (timeline end-to-end)", () => {
        const board: CanvasNodeData = {
            id: "board",
            type: CanvasNodeType.Text,
            title: "分镜表",
            position: { x: 0, y: 0 },
            width: 300,
            height: 200,
            metadata: { storyboard: { version: 1, step: 3, confirmedSteps: [], shots: [{ id: "shot1", no: 1, title: "口播", duration: 12, state: "draft" }] } },
        } as CanvasNodeData;
        const before = assembleFilmSequence([board]);
        expect(before?.totalDurationSec).toBe(12);
        const { edits } = applyRoughCutToSequenceEdits(undefined, "shot1", 12, [{ startSec: 3.2, endSec: 5.4 }]);
        const after = assembleFilmSequence([board], edits);
        expect(after?.totalDurationSec).toBeCloseTo(9.8);
        expect(after?.shots[0].segments.filter((segment) => segment.enabled).map((segment) => [segment.sourceStartSec, segment.sourceEndSec])).toEqual([
            [0, 3.2],
            [5.4, 12],
        ]);
    });

    test("mergeIntervals merges overlaps", () => {
        expect(mergeIntervals([{ startSec: 2, endSec: 3 }, { startSec: 1, endSec: 2.5 }, { startSec: 5, endSec: 6 }])).toEqual([
            { startSec: 1, endSec: 3 },
            { startSec: 5, endSec: 6 },
        ]);
    });
});
