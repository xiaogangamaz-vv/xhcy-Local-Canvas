// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { decideVideoAudioPresence, extractAudioTrack, pickAudioRecorderMime, planVideoSplit, stripAudioTrack } from "./video-split";

// Bun 异步拒绝断言用 track() 观察者模式，禁止 expect(p).rejects（会阻塞事件循环）。
function track<T>(promise: Promise<T>) {
    const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
    promise.then(
        (value) => Object.assign(state, { settled: true, value }),
        (error) => Object.assign(state, { settled: true, error }),
    );
    return state;
}

describe("decideVideoAudioPresence", () => {
    test("任一阳性信号判有音轨", () => {
        expect(decideVideoAudioPresence({ captureAudioTracks: 1, audioTracksLength: null, mozHasAudio: null, decodedAudioBytes: null })).toBe("has");
        expect(decideVideoAudioPresence({ captureAudioTracks: null, audioTracksLength: null, mozHasAudio: true, decodedAudioBytes: null })).toBe("has");
        expect(decideVideoAudioPresence({ captureAudioTracks: 0, audioTracksLength: null, mozHasAudio: null, decodedAudioBytes: 1024 })).toBe("has");
    });
    test("已知信号全为零/假判无音轨", () => {
        expect(decideVideoAudioPresence({ captureAudioTracks: 0, audioTracksLength: 0, mozHasAudio: false, decodedAudioBytes: 0 })).toBe("none");
        expect(decideVideoAudioPresence({ captureAudioTracks: 0, audioTracksLength: null, mozHasAudio: null, decodedAudioBytes: null })).toBe("none");
    });
    test("信号全未知判 unknown（不误禁用）", () => {
        expect(decideVideoAudioPresence({ captureAudioTracks: null, audioTracksLength: null, mozHasAudio: null, decodedAudioBytes: null })).toBe("unknown");
        expect(decideVideoAudioPresence({ captureAudioTracks: null, audioTracksLength: null, mozHasAudio: null, decodedAudioBytes: 0 })).toBe("unknown");
    });
});

describe("planVideoSplit", () => {
    test("时长分档：正常/长提醒/超上限", () => {
        expect(planVideoSplit(30)).toEqual({ durationSec: 30, tooLong: false, longHint: false });
        expect(planVideoSplit(300)).toEqual({ durationSec: 300, tooLong: false, longHint: true });
        expect(planVideoSplit(601).tooLong).toBe(true);
        expect(planVideoSplit(600).tooLong).toBe(false);
    });
    test("时长未知不拦截", () => {
        expect(planVideoSplit(null)).toEqual({ durationSec: null, tooLong: false, longHint: false });
        expect(planVideoSplit(Number.NaN).durationSec).toBeNull();
        expect(planVideoSplit(0).durationSec).toBeNull();
    });
});

describe("pickAudioRecorderMime", () => {
    test("按偏好选第一个支持的", () => {
        expect(pickAudioRecorderMime((mime) => mime === "audio/mp4")).toBe("audio/mp4");
        expect(pickAudioRecorderMime(() => true)).toBe("audio/webm;codecs=opus");
        expect(pickAudioRecorderMime(() => false)).toBe("");
    });
});

describe("无 MediaRecorder 环境显形拒绝", () => {
    test("拆音轨与去音轨都带原文拒绝", async () => {
        const extract = track(extractAudioTrack({ src: "blob:fake" }));
        const strip = track(stripAudioTrack({ src: "blob:fake" }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(extract.settled).toBe(true);
        expect(String((extract.error as Error)?.message || extract.error)).toContain("MediaRecorder");
        expect(strip.settled).toBe(true);
        expect(String((strip.error as Error)?.message || strip.error)).toContain("MediaRecorder");
    });
});
