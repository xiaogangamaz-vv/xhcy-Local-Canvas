// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { clampRestorePosition, clampVolume, collectVideoNodeIds, playbackPositionForCapture, sanitizeVideoPlaybackEntry, shouldApplyRestoreSeek, shouldSavePlaybackPosition, videoPlaybackFingerprint, type VideoPlaybackEntry } from "./video-playback";

const entry = (patch: Partial<VideoPlaybackEntry> = {}): VideoPlaybackEntry => ({ fingerprint: "video:abc", volume: 0.5, muted: false, position: 42, updatedAt: 1, ...patch });

describe("videoPlaybackFingerprint", () => {
    test("storageKey 优先于 content", () => {
        expect(videoPlaybackFingerprint({ storageKey: "video:abc", content: "blob:http://localhost/1" })).toBe("video:abc");
    });
    test("无 storageKey 用 content，都没有为空串", () => {
        expect(videoPlaybackFingerprint({ content: "https://cdn.example.com/v.mp4" })).toBe("https://cdn.example.com/v.mp4");
        expect(videoPlaybackFingerprint({})).toBe("");
        expect(videoPlaybackFingerprint(null)).toBe("");
        expect(videoPlaybackFingerprint(undefined)).toBe("");
    });
});

describe("clampVolume", () => {
    test("钳制到 [0,1]，无效值回默认 1", () => {
        expect(clampVolume(0.3)).toBe(0.3);
        expect(clampVolume(2)).toBe(1);
        expect(clampVolume(-1)).toBe(0);
        expect(clampVolume(Number.NaN)).toBe(1);
        expect(clampVolume(Number.POSITIVE_INFINITY)).toBe(1);
    });
});

describe("clampRestorePosition", () => {
    test("正常位置原样恢复", () => {
        expect(clampRestorePosition(42, 120)).toBe(42);
    });
    test("播完/接近结尾回 0，不卡最后一帧", () => {
        expect(clampRestorePosition(120, 120)).toBe(0);
        expect(clampRestorePosition(119.5, 120)).toBe(0);
        expect(clampRestorePosition(119, 120)).toBe(0);
        expect(clampRestorePosition(118.9, 120)).toBe(118.9);
        expect(clampRestorePosition(999, 120)).toBe(0);
    });
    test("太靠前/无效位置回 0", () => {
        expect(clampRestorePosition(0, 120)).toBe(0);
        expect(clampRestorePosition(0.4, 120)).toBe(0);
        expect(clampRestorePosition(-5, 120)).toBe(0);
        expect(clampRestorePosition(Number.NaN, 120)).toBe(0);
    });
    test("duration 未知时交浏览器 seek，直播流不恢复", () => {
        expect(clampRestorePosition(42, Number.NaN)).toBe(42);
        expect(clampRestorePosition(42, 0)).toBe(42);
        expect(clampRestorePosition(42, Number.POSITIVE_INFINITY)).toBe(0);
    });
});

describe("shouldApplyRestoreSeek", () => {
    test("元素还没播起来时应用恢复位置", () => {
        expect(shouldApplyRestoreSeek(0, 42)).toBe(true);
        expect(shouldApplyRestoreSeek(0.2, 42)).toBe(true);
    });
    test("已经播过一段不拽走进度，恢复位置太小不 seek", () => {
        expect(shouldApplyRestoreSeek(30, 42)).toBe(false);
        expect(shouldApplyRestoreSeek(0, 0)).toBe(false);
        expect(shouldApplyRestoreSeek(0, 0.4)).toBe(false);
    });
});

describe("shouldSavePlaybackPosition", () => {
    test("2s 节流：间隔内不写，到点才写", () => {
        expect(shouldSavePlaybackPosition(1000, 2500)).toBe(false);
        expect(shouldSavePlaybackPosition(1000, 3000)).toBe(true);
        expect(shouldSavePlaybackPosition(0, 5000)).toBe(true);
    });
});

describe("playbackPositionForCapture", () => {
    test("指纹一致用记住的位置，换源/无记录回 0", () => {
        expect(playbackPositionForCapture(entry(), "video:abc")).toBe(42);
        expect(playbackPositionForCapture(entry(), "video:other")).toBe(0);
        expect(playbackPositionForCapture(null, "video:abc")).toBe(0);
        expect(playbackPositionForCapture(entry({ position: -3 }), "video:abc")).toBe(0);
    });
});

describe("sanitizeVideoPlaybackEntry", () => {
    test("合法条目逐字段钳制保留", () => {
        expect(sanitizeVideoPlaybackEntry({ fingerprint: "video:abc", volume: 2, muted: true, position: 42, updatedAt: 7 })).toEqual({ fingerprint: "video:abc", volume: 1, muted: true, position: 42, updatedAt: 7 });
    });
    test("坏条目按无记录处理", () => {
        expect(sanitizeVideoPlaybackEntry(null)).toBeNull();
        expect(sanitizeVideoPlaybackEntry("x")).toBeNull();
        expect(sanitizeVideoPlaybackEntry({ volume: 0.5 })).toBeNull();
        expect(sanitizeVideoPlaybackEntry({ fingerprint: 1 })).toBeNull();
    });
    test("缺失字段回默认值", () => {
        expect(sanitizeVideoPlaybackEntry({ fingerprint: "video:abc" })).toEqual({ fingerprint: "video:abc", volume: 1, muted: false, position: 0, updatedAt: 0 });
    });
});

describe("collectVideoNodeIds", () => {
    test("递归收集视频节点 id，不误收资产/图片节点", () => {
        const used = {
            projects: [{ nodes: [{ id: "v1", type: "video" }, { id: "i1", type: "image" }] }],
            assets: [{ id: "a1", kind: "video" }],
            extra: [[{ nodes: [{ id: "v2", type: "video" }] }]],
        };
        expect([...collectVideoNodeIds(used)].sort()).toEqual(["v1", "v2"]);
    });
});
