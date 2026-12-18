// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildMp4ExportPlan, MP4_EXPORT_MAX_DURATION_SEC, resolveMp4FrameSize } from "./mp4-export-plan";
import { assembleFilmSequence, type SequenceEdits } from "./sequence-model";
import type { StoryboardMirror, StoryboardShotMirror } from "./storyboard-mirror";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const shot = (partial: Partial<StoryboardShotMirror> & { no: number }): StoryboardShotMirror => ({ state: "draft", ...partial });
const mirror = (shots: StoryboardShotMirror[]): StoryboardMirror => ({ version: 1, step: 3, confirmedSteps: [], shots });

function node(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return { type: CanvasNodeType.Text, title: partial.id, position: { x: 0, y: 0 }, width: 320, height: 200, metadata: {}, ...partial } as CanvasNodeData;
}
const storyboardNode = (shots: StoryboardShotMirror[]) => node({ id: "sb1", metadata: { storyboard: mirror(shots) } });
const videoNode = (id: string, metadata: CanvasNodeData["metadata"] = { content: `blob:${id}`, durationMs: 10000, naturalWidth: 1920, naturalHeight: 1080 }) => node({ id, type: CanvasNodeType.Video, metadata });
const imageNode = (id: string, metadata: CanvasNodeData["metadata"] = { content: `data:image/png;base64,${id}`, naturalWidth: 1080, naturalHeight: 1920 }) => node({ id, type: CanvasNodeType.Image, metadata });
const audioNode = (id: string, durationMs?: number) => node({ id, type: CanvasNodeType.Audio, title: `音频${id}`, metadata: { content: `blob:${id}`, durationMs } });
const edits = (partial: Partial<SequenceEdits>): SequenceEdits => ({ version: 1, order: [], durationOverridesSec: {}, disabledShotKeys: [], transitions: {}, ...partial });

function filmOf(nodes: CanvasNodeData[], sequenceEdits?: SequenceEdits) {
    const film = assembleFilmSequence(nodes, sequenceEdits);
    if (!film) throw new Error("fixture film is null");
    return film;
}

describe("buildMp4ExportPlan 排布与对账", () => {
    test("总时长与 film 对账，帧数按 fps，源尺寸取主素材画幅", () => {
        const film = filmOf([storyboardNode([shot({ no: 1, id: "s1", duration: 10, videoNodeId: "v1" }), shot({ no: 2, id: "s2", duration: 6, imageNodeId: "i2" })]), videoNode("v1"), imageNode("i2")], edits({ clipEdits: { s1: { speed: 2 } } }));
        const plan = buildMp4ExportPlan(film, { resolution: "source", fps: 30 });
        expect(plan.blockers).toEqual([]);
        expect(plan.totalDurationSec).toBe(film.totalDurationSec);
        expect(plan.totalDurationSec).toBe(11);
        expect(plan.totalFrames).toBe(330);
        expect([plan.width, plan.height]).toEqual([1920, 1080]);
        expect(plan.segments.map((segment) => [segment.shotNo, segment.startSec, segment.endSec])).toEqual([
            [1, 0, 5],
            [2, 5, 11],
        ]);
    });

    test("720p 等比缩进盒内不放大，竖屏按高约束，尺寸取偶数", () => {
        expect(resolveMp4FrameSize({ width: 1920, height: 1080 }, "720p")).toMatchObject({ width: 1280, height: 720, cappedToSource: false });
        expect(resolveMp4FrameSize({ width: 1080, height: 1920 }, "720p")).toMatchObject({ width: 406, height: 720 });
        expect(resolveMp4FrameSize({ width: 640, height: 360 }, "1080p")).toMatchObject({ width: 640, height: 360, cappedToSource: true });
        expect(resolveMp4FrameSize({ width: 1919, height: 1079 }, "source")).toMatchObject({ width: 1920, height: 1080 });
        expect(resolveMp4FrameSize({ width: 0, height: 0 }, "source")).toMatchObject({ width: 1280, height: 720, frameUnknown: true });
    });

    test("无启用镜与超上限进 blockers，超限文案明示 10 分钟与内存原因", () => {
        const empty = filmOf([storyboardNode([shot({ no: 1, id: "s1", duration: 5, videoNodeId: "v1" })]), videoNode("v1")], edits({ disabledShotKeys: ["s1"] }));
        expect(buildMp4ExportPlan(empty, { resolution: "720p", fps: 24 }).blockers.join()).toContain("没有启用的镜头");
        const long = filmOf([storyboardNode([shot({ no: 1, id: "s1", duration: MP4_EXPORT_MAX_DURATION_SEC + 60, videoNodeId: "v1" })]), videoNode("v1")], edits({ durationOverridesSec: { s1: MP4_EXPORT_MAX_DURATION_SEC + 60 } }));
        const plan = buildMp4ExportPlan(long, { resolution: "720p", fps: 24 });
        expect(plan.blockers.join()).toContain("10 分钟");
        expect(plan.blockers.join()).toContain("内存");
        expect(plan.blockers.join()).toContain("草稿导出");
    });
});

describe("buildMp4ExportPlan 混音计划", () => {
    test("视频段原声带音量/淡入淡出/变速，静音镜不进混音", () => {
        const film = filmOf(
            [storyboardNode([shot({ no: 1, id: "s1", duration: 8, videoNodeId: "v1" }), shot({ no: 2, id: "s2", duration: 4, videoNodeId: "v2" })]), videoNode("v1"), videoNode("v2")],
            edits({ clipEdits: { s1: { speed: 2, volume: 1.5, fadeInSec: 1, fadeOutSec: 0.5 }, s2: { muted: true } } }),
        );
        const plan = buildMp4ExportPlan(film, { resolution: "720p", fps: 30 });
        expect(plan.audioItems).toHaveLength(1);
        expect(plan.audioItems[0]).toMatchObject({ kind: "segment", startSec: 0, durationSec: 4, sourceStartSec: 0, speed: 2, volume: 1.5, fadeInSec: 1, fadeOutSec: 0.5 });
    });

    test("分离音轨不与原声双声，普通音频越片尾裁剪并降级，片尾后条目丢弃明示", () => {
        const film = filmOf([storyboardNode([shot({ no: 1, id: "s1", duration: 6, videoNodeId: "v1" })]), videoNode("v1"), audioNode("a1", 10000), audioNode("a2", 5000)], edits({ detachedAudioShotKeys: ["s1"] }));
        const plan = buildMp4ExportPlan(film, { resolution: "720p", fps: 30 });
        // s1 分离后原声静音，只剩 detached 一路；a1 从 0 起 10 秒裁到片尾 6；a2 起点 10 在片尾后丢弃。
        expect(plan.audioItems.map((item) => [item.kind, item.startSec, item.durationSec])).toEqual([
            ["audio", 0, 6],
            ["detached", 0, 6],
        ]);
        const codes = plan.degradations.map((entry) => entry.code);
        expect(codes).toContain("audio-trimmed");
        expect(codes).toContain("audio-beyond-end");
    });

    test("无媒体音频与未知时长音频逐条降级，无任何音频明示纯视频", () => {
        const film = filmOf([storyboardNode([shot({ no: 1, id: "s1", duration: 5, imageNodeId: "i1" })]), imageNode("i1"), audioNode("a1"), node({ id: "a2", type: CanvasNodeType.Audio, title: "空音频", metadata: {} })], edits({}));
        const plan = buildMp4ExportPlan(film, { resolution: "720p", fps: 30 });
        expect(plan.audioItems.map((item) => item.title)).toEqual(["音频a1"]);
        expect(plan.audioItems[0].durationSec).toBeUndefined();
        const codes = plan.degradations.map((entry) => entry.code);
        expect(codes).toContain("audio-duration-unknown");
        expect(codes).toContain("audio-no-media");

        const silent = filmOf([storyboardNode([shot({ no: 1, id: "s1", duration: 5, imageNodeId: "i1" })]), imageNode("i1")], edits({}));
        expect(buildMp4ExportPlan(silent, { resolution: "720p", fps: 30 }).degradations.map((entry) => entry.code)).toContain("no-audio");
    });
});

describe("buildMp4ExportPlan 降级判定", () => {
    test("占位段/多轨/像素溶解/文字动画/隐藏字幕轨逐条明示，字幕文本按轨状态烧录", () => {
        const film = filmOf(
            [storyboardNode([shot({ no: 1, id: "s1", duration: 4, videoNodeId: "v1", dialogue: "台词一" }), shot({ no: 2, id: "s2", duration: 4 }), shot({ no: 3, id: "s3", duration: 4, videoNodeId: "v3" })]), videoNode("v1"), videoNode("v3")],
            edits({
                durationOverridesSec: { s1: 4, s2: 4, s3: 4 },
                tracks: { s3: 1 },
                transitions: { s1: "pixel-dissolve" },
                trackStates: { subtitle: { hidden: true } },
                textClips: [{ id: "t1", kind: "title", text: "片头标题", startSec: 0, durationSec: 3, animationId: "fade-in" }],
            }),
        );
        const plan = buildMp4ExportPlan(film, { resolution: "1080p", fps: 24 });
        const codes = plan.degradations.map((entry) => entry.code);
        expect(codes).toContain("placeholder-no-product");
        expect(codes).toContain("multi-track-sequential");
        expect(codes).toContain("pixel-dissolve-approx");
        expect(codes).toContain("text-animation-static");
        expect(codes).toContain("subtitles-suppressed");
        expect(plan.subtitles).toEqual([]);
        expect(plan.textClips.map((clip) => clip.id)).toEqual(["t1"]);
        // 占位段时长保留进总时长，不跳过。
        expect(plan.totalDurationSec).toBe(12);
    });

    test("字幕默认烧录并对齐启用跨度，文本轨隐藏时不烧录", () => {
        const film = filmOf(
            [storyboardNode([shot({ no: 1, id: "s1", duration: 4, videoNodeId: "v1", dialogue: "你好", speaker: "阿星" })]), videoNode("v1")],
            edits({ durationOverridesSec: { s1: 4 }, trackStates: { text: { hidden: true } }, textClips: [{ id: "t1", kind: "title", text: "标题", startSec: 0, durationSec: 2 }] }),
        );
        const plan = buildMp4ExportPlan(film, { resolution: "720p", fps: 30 });
        expect(plan.subtitles.map((cue) => [cue.text, cue.speaker, cue.startSec, cue.endSec])).toEqual([["你好", "阿星", 0, 4]]);
        expect(plan.textClips).toEqual([]);
        expect(plan.degradations.map((entry) => entry.code)).toContain("text-suppressed");
    });
});
