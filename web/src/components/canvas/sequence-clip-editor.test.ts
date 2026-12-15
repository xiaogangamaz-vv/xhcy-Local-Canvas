// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { clampClipEditValue, clampPxPerSec, evaluateSplit, TIMELINE_PX_PER_SEC_DEFAULT, TIMELINE_PX_PER_SEC_MAX, TIMELINE_PX_PER_SEC_MIN } from "./sequence-clip-editor";
import type { SequenceShotSegment } from "@/lib/canvas/sequence-model";

const segment = (index: number, sourceStartSec: number, sourceEndSec: number): SequenceShotSegment => ({
    id: `k#${index}`,
    index,
    sourceStartSec,
    sourceEndSec,
    durationSec: sourceEndSec - sourceStartSec,
    enabled: true,
});

describe("clampPxPerSec 时间缩放钳制", () => {
    test("范围内原样（取整），越界钳到 6–80，非法回默认 26", () => {
        expect(clampPxPerSec(26)).toBe(26);
        expect(clampPxPerSec(6)).toBe(TIMELINE_PX_PER_SEC_MIN);
        expect(clampPxPerSec(80)).toBe(TIMELINE_PX_PER_SEC_MAX);
        expect(clampPxPerSec(1)).toBe(TIMELINE_PX_PER_SEC_MIN);
        expect(clampPxPerSec(500)).toBe(TIMELINE_PX_PER_SEC_MAX);
        expect(clampPxPerSec(Number.NaN)).toBe(TIMELINE_PX_PER_SEC_DEFAULT);
    });
});

describe("clampClipEditValue 与模型钳制同口径", () => {
    test("变速 0.25–4 / 音量 0–2 / 淡入淡出 0–5", () => {
        expect(clampClipEditValue("speed", 0.1)).toBe(0.25);
        expect(clampClipEditValue("speed", 9)).toBe(4);
        expect(clampClipEditValue("speed", 1.5)).toBe(1.5);
        expect(clampClipEditValue("volume", -1)).toBe(0);
        expect(clampClipEditValue("volume", 3)).toBe(2);
        expect(clampClipEditValue("fadeInSec", 8)).toBe(5);
        expect(clampClipEditValue("fadeOutSec", -0.5)).toBe(0);
    });
});

describe("evaluateSplit 分割可行性", () => {
    const shot = { startSec: 10, durationSec: 5, baseDurationSec: 10, speed: 2, segments: [segment(0, 0, 10)] };

    test("镜内播放头：源偏移 = 有效偏移 × 倍速", () => {
        expect(evaluateSplit(shot, 12)).toEqual({ ok: true, atSourceSec: 4 });
        expect(evaluateSplit({ ...shot, speed: 1, durationSec: 10 }, 13.26)).toEqual({ ok: true, atSourceSec: 3.3 });
    });

    test("无播放头 / 播放头在镜外逐条报因", () => {
        expect(evaluateSplit(shot, null)).toEqual({ ok: false, reason: "no-playhead" });
        expect(evaluateSplit(shot, 10)).toEqual({ ok: false, reason: "outside" });
        expect(evaluateSplit(shot, 15)).toEqual({ ok: false, reason: "outside" });
        expect(evaluateSplit(shot, 3)).toEqual({ ok: false, reason: "outside" });
    });

    test("贴边（源偏移 ≤0.2 或 ≥基础时长-0.2）拒绝，与模型组装过滤口径一致", () => {
        expect(evaluateSplit(shot, 10.05)).toEqual({ ok: false, reason: "too-close-edge" });
        expect(evaluateSplit(shot, 14.95)).toEqual({ ok: false, reason: "too-close-edge" });
    });

    test("与既有分割点距 <0.2 视为重复", () => {
        const splitShot = { ...shot, segments: [segment(0, 0, 4), segment(1, 4, 10)] };
        expect(evaluateSplit(splitShot, 12.05)).toEqual({ ok: false, reason: "duplicate" });
        expect(evaluateSplit(splitShot, 13)).toEqual({ ok: true, atSourceSec: 6 });
    });
});
