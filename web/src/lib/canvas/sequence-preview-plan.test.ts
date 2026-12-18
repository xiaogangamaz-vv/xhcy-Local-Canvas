// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { compileSequencePreviewPlan, previewGainAt, previewSegmentAt, previewSubtitleAt, previewTextClipsAt } from "./sequence-preview-plan";
import { assembleFilmSequence, type SequenceEdits } from "./sequence-model";
import type { StoryboardMirror, StoryboardShotMirror } from "./storyboard-mirror";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const shot = (partial: Partial<StoryboardShotMirror> & { no: number }): StoryboardShotMirror => ({ state: "draft", ...partial });
const mirror = (shots: StoryboardShotMirror[]): StoryboardMirror => ({ version: 1, step: 3, confirmedSteps: [], shots });

function node(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return { type: CanvasNodeType.Text, title: partial.id, position: { x: 0, y: 0 }, width: 320, height: 200, metadata: {}, ...partial } as CanvasNodeData;
}
const storyboardNode = (shots: StoryboardShotMirror[]) => node({ id: "sb1", metadata: { storyboard: mirror(shots) } });
const videoNode = (id: string, metadata: CanvasNodeData["metadata"] = { content: `blob:${id}`, durationMs: 10000 }) => node({ id, type: CanvasNodeType.Video, metadata });
const imageNode = (id: string, metadata: CanvasNodeData["metadata"] = { content: `data:image/png;base64,${id}` }) => node({ id, type: CanvasNodeType.Image, metadata });
const edits = (partial: Partial<SequenceEdits>): SequenceEdits => ({ version: 1, order: [], durationOverridesSec: {}, disabledShotKeys: [], transitions: {}, ...partial });

function filmOf(nodes: CanvasNodeData[], sequenceEdits?: SequenceEdits) {
    const film = assembleFilmSequence(nodes, sequenceEdits);
    if (!film) throw new Error("fixture film is null");
    return film;
}

describe("compileSequencePreviewPlan 对账", () => {
    test("变速后总时长与 film.totalDurationSec 对账，段源入出点保留", () => {
        const film = filmOf([storyboardNode([shot({ no: 1, id: "s1", duration: 10, videoNodeId: "v1" }), shot({ no: 2, id: "s2", duration: 6, imageNodeId: "i2" })]), videoNode("v1"), imageNode("i2")], edits({ clipEdits: { s1: { speed: 2 } } }));
        const plan = compileSequencePreviewPlan(film);
        expect(film.totalDurationSec).toBe(11);
        expect(plan.totalDurationSec).toBe(film.totalDurationSec);
        expect(plan.segments.map((segment) => [segment.shotNo, segment.startSec, segment.endSec, segment.speed])).toEqual([
            [1, 0, 5, 2],
            [2, 5, 11, 1],
        ]);
        expect(plan.segments[0].sourceStartSec).toBe(0);
        expect(plan.segments[0].sourceEndSec).toBe(10);
        expect(plan.shotSpans.map((span) => span.shotNo)).toEqual([1, 2]);
    });

    test("停用镜与停用段不占时长，字幕/文本/分离音轨重映射到压缩坐标", () => {
        const film = filmOf(
            [
                storyboardNode([
                    shot({ no: 1, id: "s1", duration: 4, videoNodeId: "v1", dialogue: "第一句", speaker: "阿星" }),
                    shot({ no: 2, id: "s2", duration: 10, videoNodeId: "v2", dialogue: "停用句" }),
                    shot({ no: 3, id: "s3", duration: 8, videoNodeId: "v3", dialogue: "第三句" }),
                ]),
                videoNode("v1"),
                videoNode("v2"),
                videoNode("v3"),
            ],
            edits({
                durationOverridesSec: { s1: 4 },
                disabledShotKeys: ["s2"],
                splits: { s3: [3] },
                disabledSegments: ["s3#0"],
                detachedAudioShotKeys: ["s3", "s2"],
                textClips: [
                    { id: "t1", kind: "title", text: "片头", startSec: 16, durationSec: 3 },
                    { id: "t2", kind: "subtitle", text: "停用区", startSec: 6, durationSec: 2 },
                ],
            }),
        );
        const plan = compileSequencePreviewPlan(film);
        // 启用段：s1 全长 4 + s3 第二段 (8-3)=5，合计 9，与模型对账。
        expect(plan.totalDurationSec).toBe(9);
        expect(plan.totalDurationSec).toBe(film.totalDurationSec);
        expect(plan.segments.map((segment) => [segment.id, segment.startSec, segment.sourceStartSec])).toEqual([
            ["s1#0", 0, 0],
            ["s3#1", 4, 3],
        ]);
        // 字幕：停用镜 cue 丢弃，s3 cue 对齐启用跨度 [4,9]。
        expect(plan.subtitles.map((cue) => [cue.key, cue.startSec, cue.endSec, cue.speaker])).toEqual([
            ["s1", 0, 4, "阿星"],
            ["s3", 4, 9, undefined],
        ]);
        expect(previewSubtitleAt(plan, 5)?.text).toBe("第三句");
        // 文本：轴坐标 16（落在停用段 s3#0 的轴区间 [14,17]）压缩到边界 4，终点轴 19 映射到 6。
        expect(plan.textClips.map((clip) => [clip.id, clip.previewStartSec, clip.previewEndSec])).toEqual([["t1", 4, 6]]);
        expect(plan.dropped.textClips).toBe(1);
        expect(previewTextClipsAt(plan, 4.5).map((clip) => clip.id)).toEqual(["t1"]);
        // 分离音轨：s3 对齐 [4,9] 且源入点为首个启用段入点 3；停用镜 s2 的条目丢弃计数。
        expect(plan.audio.map((clip) => [clip.detachedFromShotKey, clip.startSec, clip.durationSec, clip.sourceStartSec])).toEqual([["s3", 4, 5, 3]]);
        expect(plan.dropped.detachedAudio).toBe(1);
    });

    test("转场窗口以边界为中心、0.5 秒钳到较短段一半，不缩短总时长", () => {
        const film = filmOf(
            [
                storyboardNode([shot({ no: 1, id: "s1", duration: 0.6, videoNodeId: "v1" }), shot({ no: 2, id: "s2", duration: 5, videoNodeId: "v2" }), shot({ no: 3, id: "s3", duration: 5, videoNodeId: "v3" })]),
                videoNode("v1"),
                videoNode("v2"),
                videoNode("v3"),
            ],
            edits({ durationOverridesSec: { s1: 0.6 }, transitions: { s1: "dissolve", s2: "cut" } }),
        );
        const plan = compileSequencePreviewPlan(film);
        expect(plan.totalDurationSec).toBe(film.totalDurationSec);
        expect(plan.transitions).toHaveLength(2);
        // 较短段 0.6 秒 → 窗口钳到 0.3，边界 0.6，窗口 [0.45, 0.75]。
        expect(plan.transitions[0]).toMatchObject({ kind: "dissolve", durationSec: 0.3, startSec: 0.45, boundarySec: 0.6, endSec: 0.75 });
        expect(plan.transitions[1]).toMatchObject({ kind: "cut", durationSec: 0, boundarySec: 5.6 });
        expect(plan.segments[0].transitionAfter?.kind).toBe("dissolve");
        expect(plan.segments[2].transitionAfter).toBeUndefined();
    });

    test("同镜分割段间不生成转场", () => {
        const film = filmOf([storyboardNode([shot({ no: 1, id: "s1", duration: 8, videoNodeId: "v1" })]), videoNode("v1")], edits({ splits: { s1: [3] } }));
        const plan = compileSequencePreviewPlan(film);
        expect(plan.segments).toHaveLength(2);
        expect(plan.transitions).toHaveLength(0);
    });

    test("缺失/无产物/无媒体段占位不跳过，原因与镜号文案齐全", () => {
        const film = filmOf(
            [
                storyboardNode([
                    shot({ no: 1, id: "s1", duration: 4, videoNodeId: "deleted", imageNodeId: "i1" }),
                    shot({ no: 2, id: "s2", duration: 4 }),
                    shot({ no: 3, id: "s3", duration: 4, videoNodeId: "v3" }),
                    shot({ no: 4, id: "s4", duration: 4, videoNodeId: "v4" }),
                ]),
                imageNode("i1"),
                videoNode("v3", { durationMs: 4000 }),
                videoNode("v4"),
            ],
            edits({ durationOverridesSec: { s1: 4, s2: 4, s3: 4, s4: 4 } }),
        );
        const plan = compileSequencePreviewPlan(film);
        expect(plan.totalDurationSec).toBe(16);
        expect(plan.segments.map((segment) => segment.placeholder?.reason)).toEqual(["product-missing", "no-product", "no-media", undefined]);
        expect(plan.segments[0].placeholder?.label).toContain("第 1 镜");
        expect(plan.segments[3].contentUrl).toBe("blob:v4");
    });

    test("静音/轨静音/轨隐藏与字幕文本轨隐藏口径", () => {
        const film = filmOf(
            [storyboardNode([shot({ no: 1, id: "s1", duration: 4, videoNodeId: "v1", dialogue: "台词" }), shot({ no: 2, id: "s2", duration: 4, videoNodeId: "v2" })]), videoNode("v1"), videoNode("v2")],
            edits({
                clipEdits: { s1: { muted: true } },
                tracks: { s2: 1 },
                trackStates: { "video-1": { muted: true, hidden: true }, subtitle: { hidden: true }, text: { hidden: true }, audio: { muted: true } },
                textClips: [{ id: "t1", kind: "title", text: "题", startSec: 0, durationSec: 2 }],
            }),
        );
        const plan = compileSequencePreviewPlan(film);
        expect(plan.segments.map((segment) => [segment.audible, segment.visualHidden])).toEqual([
            [false, false],
            [false, true],
        ]);
        expect(plan.subtitlesSuppressed).toBe(true);
        expect(plan.textSuppressed).toBe(true);
        expect(plan.subtitles).toHaveLength(1);
    });

    test("淡入只在首段、淡出只在末段，增益斜坡可测", () => {
        const film = filmOf([storyboardNode([shot({ no: 1, id: "s1", duration: 8, videoNodeId: "v1" })]), videoNode("v1")], edits({ splits: { s1: [4] }, clipEdits: { s1: { volume: 0.8, fadeInSec: 2, fadeOutSec: 1 } } }));
        const plan = compileSequencePreviewPlan(film);
        expect(plan.segments.map((segment) => [segment.fadeInSec, segment.fadeOutSec])).toEqual([
            [2, 0],
            [0, 1],
        ]);
        expect(previewGainAt(plan.segments[0], 0)).toBe(0);
        expect(previewGainAt(plan.segments[0], 1)).toBe(0.4);
        expect(previewGainAt(plan.segments[0], 3)).toBe(0.8);
        expect(previewGainAt(plan.segments[1], 3.5)).toBe(0.4);
        expect(previewGainAt({ ...plan.segments[0], audible: false }, 3)).toBe(0);
    });

    test("previewSegmentAt 边界归属", () => {
        const film = filmOf([storyboardNode([shot({ no: 1, id: "s1", duration: 4, videoNodeId: "v1" }), shot({ no: 2, id: "s2", duration: 4, videoNodeId: "v2" })]), videoNode("v1"), videoNode("v2")], edits({ durationOverridesSec: { s1: 4, s2: 4 } }));
        const plan = compileSequencePreviewPlan(film);
        expect(previewSegmentAt(plan, 0)?.shotNo).toBe(1);
        expect(previewSegmentAt(plan, 4)?.shotNo).toBe(2);
        expect(previewSegmentAt(plan, 8)?.shotNo).toBe(2);
    });
});

import { previewTransitionVisual } from "./sequence-preview-plan";

describe("previewTransitionVisual 转场近似口径", () => {
    test("dissolve 缓动交叉淡化：端点与中点", () => {
        expect(previewTransitionVisual("dissolve", 0)).toMatchObject({ fromOpacity: 1, toOpacity: 0 });
        expect(previewTransitionVisual("dissolve", 0.5)).toMatchObject({ fromOpacity: 0.5, toOpacity: 0.5 });
        expect(previewTransitionVisual("dissolve", 1)).toMatchObject({ fromOpacity: 0, toOpacity: 1 });
        // smoothstep：1/4 处缓动值小于线性 0.25（起步柔和）。
        expect(previewTransitionVisual("dissolve", 0.25).eased).toBeLessThan(0.25);
    });

    test("fade 过渡层三角波、pixel 阶梯+blur、cut 直切、进度钳制", () => {
        expect(previewTransitionVisual("fade-black", 0.5).overlayOpacity).toBe(1);
        expect(previewTransitionVisual("fade-white", 0).overlayOpacity).toBe(0);
        const pixel = previewTransitionVisual("pixel-dissolve", 0.5);
        expect(pixel.toOpacity).toBe(0.5);
        expect(pixel.filter).toContain("blur(6px)");
        expect(previewTransitionVisual("cut", 0.4).toOpacity).toBe(0);
        expect(previewTransitionVisual("cut", 0.6).toOpacity).toBe(1);
        expect(previewTransitionVisual("dissolve", 2).toOpacity).toBe(1);
        expect(previewTransitionVisual("dissolve", Number.NaN).toOpacity).toBe(0);
    });

    test("非 cut 转场 approximate=true，cut 为 false（标注一致性）", () => {
        const film = filmOf(
            [storyboardNode([shot({ no: 1, id: "s1", duration: 4, videoNodeId: "v1" }), shot({ no: 2, id: "s2", duration: 4, videoNodeId: "v2" }), shot({ no: 3, id: "s3", duration: 4, videoNodeId: "v3" })]), videoNode("v1"), videoNode("v2"), videoNode("v3")],
            edits({ transitions: { s1: "dissolve", s2: "cut" } }),
        );
        const plan = compileSequencePreviewPlan(film);
        expect(plan.transitions.map((transition) => [transition.kind, transition.approximate])).toEqual([
            ["dissolve", true],
            ["cut", false],
        ]);
    });
});
