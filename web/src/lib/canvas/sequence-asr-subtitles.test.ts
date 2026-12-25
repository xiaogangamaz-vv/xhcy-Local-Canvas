// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildAsrSubtitleBackfill, offsetAsrCues, planSequenceAsrSources, runSequenceAsrTranscription, type SequenceAsrSource } from "./sequence-asr-subtitles";
import { buildSubtitleSrt } from "./subtitle-export";
import type { FilmSequence, SequenceEdits, SequenceShotClip } from "./sequence-model";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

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

function shot(partial: Partial<SequenceShotClip> & { key: string; no: number }): SequenceShotClip {
    const durationSec = partial.durationSec ?? 5;
    return {
        storyboardNodeId: "sb",
        productNodeId: `prod-${partial.key}`,
        productKind: "video",
        productMissing: false,
        referenceImageMissing: false,
        videoProductMissing: false,
        thumbnail: { kind: "video", nodeId: `prod-${partial.key}`, storageKey: `media:${partial.key}` },
        focusNodeId: `prod-${partial.key}`,
        durationSec,
        durationSource: "mirror",
        transitionAfter: "dissolve",
        enabled: true,
        track: 0,
        startSec: 0,
        baseDurationSec: partial.baseDurationSec ?? durationSec,
        speed: 1,
        volume: 1,
        fadeInSec: 0,
        fadeOutSec: 0,
        muted: false,
        trackMuted: false,
        trackHidden: false,
        segments: [{ id: `${partial.key}#0`, index: 0, sourceStartSec: 0, sourceEndSec: partial.baseDurationSec ?? durationSec, durationSec, enabled: true }],
        audioDetached: false,
        ...partial,
    };
}

function film(partial: Partial<FilmSequence>): FilmSequence {
    return {
        storyboardNodeId: "sb",
        shots: [],
        audioClips: [],
        subtitles: [],
        totalDurationSec: 0,
        axisDurationSec: 0,
        enabledShots: 0,
        missingProductShots: 0,
        frame: { width: 1080, height: 1920 },
        trackCount: 1,
        trackStates: {},
        textClips: [],
        missingReport: [],
        enabledSegmentCount: 0,
        overClipLimit: false,
        ...partial,
    };
}

const audioNode = (id: string, metadata: CanvasNodeData["metadata"]): CanvasNodeData => ({ id, type: CanvasNodeType.Audio, title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata });

describe("planSequenceAsrSources 音频源清单", () => {
    test("启用视频镜入选，停用/图片/静音未分离逐条跳过明示", () => {
        const plan = planSequenceAsrSources(
            film({
                shots: [
                    shot({ key: "a", no: 1, startSec: 0 }),
                    shot({ key: "b", no: 2, startSec: 5, enabled: false }),
                    shot({ key: "c", no: 3, startSec: 10, productKind: "image", thumbnail: { kind: "image", nodeId: "prod-c", storageKey: "image:c" } }),
                    shot({ key: "d", no: 4, startSec: 15, muted: true }),
                    shot({ key: "e", no: 5, startSec: 20, muted: true, audioDetached: true }),
                ],
            }),
            [],
        );
        expect(plan.sources.map((source) => source.shotKey)).toEqual(["a", "e"]);
        expect(plan.skipped).toHaveLength(3);
        expect(plan.skipped[0].reason).toContain("停用");
        expect(plan.skipped[1].reason).toContain("图片");
        expect(plan.skipped[2].reason).toContain("静音");
        expect(plan.estimatedAudioSec).toBe(10);
    });

    test("音频轨条目入选、分离条目不重复、音频轨静音时全跳过", () => {
        const nodes = [audioNode("au1", { content: "", storageKey: "media:au1", durationMs: 3000 })];
        const clips = [
            { nodeId: "au1", title: "旁白", startSec: 0, durationSec: 3, hasMedia: true },
            { nodeId: "prod-a", title: "镜1 音轨", startSec: 0, durationSec: 5, hasMedia: true, detachedFromShotKey: "a" },
        ];
        const plan = planSequenceAsrSources(film({ shots: [shot({ key: "a", no: 1, audioDetached: true, muted: true })], audioClips: clips }), nodes);
        expect(plan.sources.map((source) => source.id)).toEqual(["shot-a", "audio-au1"]);
        expect(plan.sources[1].storageKey).toBe("media:au1");

        const muted = planSequenceAsrSources(film({ shots: [shot({ key: "a", no: 1, audioDetached: true, muted: true })], audioClips: clips, trackStates: { audio: { muted: true } } }), nodes);
        expect(muted.sources).toHaveLength(0);
        expect(muted.skipped.map((item) => item.reason).join(" ")).toContain("听不到");
    });

    test("音频节点无媒体引用跳过明示，不假装可转写", () => {
        const plan = planSequenceAsrSources(film({ audioClips: [{ nodeId: "au-x", title: "空音频", startSec: 0, durationSec: 2, hasMedia: true }] }), []);
        expect(plan.sources).toHaveLength(0);
        expect(plan.skipped[0].reason).toContain("无可用媒体引用");
    });
});

describe("offsetAsrCues 时间轴对齐", () => {
    const source: Pick<SequenceAsrSource, "startSec" | "durationSec" | "speed" | "disabledSourceRanges"> = {
        startSec: 10,
        durationSec: 5,
        speed: 2,
        disabledSourceRanges: [{ startSec: 4, endSec: 6 }],
    };

    test("偏移+倍速缩放，停用区间/槽外丢弃计数，终点钳槽", () => {
        const result = offsetAsrCues(
            [
                { startSec: 0, endSec: 2, text: "第一句" },
                { startSec: 4.2, endSec: 5.8, text: "停用段里的话" },
                { startSec: 8, endSec: 11, text: "超出槽尾" },
                { startSec: 12.5, endSec: 13.5, text: "槽外" },
            ],
            source,
        );
        expect(result.cues).toEqual([
            { startSec: 10, endSec: 11, text: "第一句" },
            { startSec: 14, endSec: 15, text: "超出槽尾" },
        ]);
        expect(result.droppedDisabled).toBe(1);
        expect(result.droppedOutside).toBe(1);
        expect(result.clamped).toBe(1);
    });

    test("音频时长未知（durationSec=0）不钳槽", () => {
        const result = offsetAsrCues([{ startSec: 0, endSec: 30, text: "长旁白" }], { startSec: 2, durationSec: 0, speed: 1, disabledSourceRanges: [] });
        expect(result.cues.length).toBeGreaterThan(1);
        expect(result.cues[result.cues.length - 1].endSec).toBe(32);
        expect(result.droppedOutside).toBe(0);
    });
});

describe("runSequenceAsrTranscription 逐源转写（假端点）", () => {
    const sources: SequenceAsrSource[] = [
        { id: "shot-a", kind: "shot-video", label: "第 1 镜", nodeId: "prod-a", shotKey: "a", storageKey: "media:a", startSec: 0, durationSec: 5, sourceDurationSec: 5, speed: 1, disabledSourceRanges: [] },
        { id: "shot-b", kind: "shot-video", label: "第 2 镜", nodeId: "prod-b", shotKey: "b", storageKey: "media:b", startSec: 5, durationSec: 5, sourceDurationSec: 5, speed: 1, disabledSourceRanges: [] },
    ];

    test("未确认计费时在取音频前抛错，零调用", async () => {
        let calls = 0;
        const state = track(
            runSequenceAsrTranscription(
                sources,
                {
                    loadAudio: async () => (calls++, new Blob(["x"])),
                    transcribe: async () => (calls++, { text: "", segments: [] }),
                },
                {},
            ),
        );
        await Promise.resolve();
        await Promise.resolve();
        expect(state.settled()).toBe(true);
        expect(String((state.error() as Error).message)).toContain("未确认计费");
        expect(calls).toBe(0);
    });

    test("单源失败显形原文、其余继续；无时间戳记 no-timestamps 不编造", async () => {
        const results = await runSequenceAsrTranscription(
            sources,
            {
                loadAudio: async () => new Blob(["audio"], { type: "audio/webm" }),
                transcribe: async (source) => {
                    if (source.id === "shot-a") throw new Error("平台原文：模型未开通");
                    return { text: "只有纯文本", segments: [] };
                },
            },
            { billingConfirmed: true },
        );
        expect(results[0].status).toBe("failed");
        expect(results[0].error).toContain("平台原文：模型未开通");
        expect(results[1].status).toBe("no-timestamps");
        expect(results[1].text).toBe("只有纯文本");
        expect(results[1].cues).toEqual([]);
    });

    test("成功源 cue 按镜起点偏移；取消后未开始源记 cancelled", async () => {
        const controller = new AbortController();
        const results = await runSequenceAsrTranscription(
            sources,
            {
                loadAudio: async () => new Blob(["audio"], { type: "audio/webm" }),
                transcribe: async () => {
                    controller.abort();
                    return { text: "你好", segments: [{ startSec: 0.5, endSec: 1.5, text: "你好" }] };
                },
            },
            { billingConfirmed: true, signal: controller.signal },
        );
        expect(results[0].status).toBe("done");
        expect(results[0].cues).toEqual([{ startSec: 0.5, endSec: 1.5, text: "你好" }]);
        expect(results[1].status).toBe("cancelled");
    });
});

describe("buildAsrSubtitleBackfill 字幕轨回填", () => {
    const baseEdits: SequenceEdits = {
        version: 1,
        order: [],
        durationOverridesSec: {},
        disabledShotKeys: [],
        transitions: {},
        textClips: [
            { id: "manual-1", kind: "title", text: "标题", startSec: 0, durationSec: 2 },
            { id: "asr-old-0", kind: "subtitle", text: "旧 ASR", startSec: 0, durationSec: 1 },
        ],
    };

    test("写成 subtitle 类 textClips、替换上一批 ASR、保留手动片段、可隐藏台词轨", () => {
        const result = buildAsrSubtitleBackfill(baseEdits, [{ startSec: 1.24, endSec: 2.86, text: "新字幕" }], { batchId: "b1", hideDialogueTrack: true });
        expect(result.appliedCount).toBe(1);
        expect(result.replacedCount).toBe(1);
        expect(result.droppedOverCap).toBe(0);
        const clips = result.edits.textClips || [];
        expect(clips.map((clip) => clip.id)).toEqual(["manual-1", "asr-b1-0"]);
        expect(clips[1].kind).toBe("subtitle");
        // textClips 落盘精度 0.1 秒（sanitize 口径）。
        expect(clips[1].startSec).toBe(1.2);
        expect(clips[1].durationSec).toBe(1.6);
        expect(result.edits.trackStates?.subtitle?.hidden).toBe(true);
    });

    test("回填片段进既有 SRT 导出通道（subtitle 类 textClips 口径）", () => {
        const result = buildAsrSubtitleBackfill(undefined, [{ startSec: 1.2, endSec: 2.8, text: "回填字幕" }], { batchId: "b3" });
        const { srt, cueCount } = buildSubtitleSrt({
            name: "成片",
            fps: 30,
            width: 1080,
            height: 1920,
            durationSec: 5,
            clips: [],
            textClips: result.edits.textClips,
        });
        expect(cueCount).toBe(1);
        expect(srt).toContain("00:00:01,200 --> 00:00:02,800");
        expect(srt).toContain("回填字幕");
    });

    test("超文本片段上限显形 droppedOverCap，不静默截断", () => {
        const many = Array.from({ length: 205 }, (_, index) => ({ startSec: index * 2, endSec: index * 2 + 1, text: `句${index}` }));
        const result = buildAsrSubtitleBackfill(undefined, many, { batchId: "b2" });
        expect(result.appliedCount).toBe(200);
        expect(result.droppedOverCap).toBe(5);
        expect(result.edits.textClips).toHaveLength(200);
    });
});
