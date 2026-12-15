// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    AUDIO_DECODE_MAX_BYTES,
    applyGainDb,
    audioDecodeGate,
    computePeaks,
    detectSilenceSplits,
    encodeWav,
    formatAudioTime,
    manualSplitRanges,
    moveAudioQuickToolId,
    normalizeAudioQuickToolIds,
    readAudioQuickToolsConfig,
    resampleSpeed,
    setAudioQuickToolVisible,
    sliceChannels,
    validateTrimRange,
} from "./audio-tools";
import { createVoicePreset, parseVoiceLibrary, sanitizeVoiceSample, serializeVoiceLibrary } from "./voice-library";

const SR = 1000; // 合成 PCM 用 1kHz 采样率，1 样本 = 1ms，便于手算。
const tone = (ms: number, amp = 0.5) => new Float32Array(ms).fill(amp);
const silence = (ms: number) => new Float32Array(ms);
const concat = (...parts: Float32Array[]) => {
    const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
};

describe("audio-tools peaks/trim", () => {
    test("computePeaks normalizes and handles silence/empty", () => {
        expect(computePeaks([concat(tone(500, 0.25), tone(500, 1))], 2)).toEqual([0.25, 1]);
        expect(computePeaks([silence(100)], 4)).toEqual([0, 0, 0, 0]);
        expect(computePeaks([], 4)).toEqual([]);
        expect(computePeaks([tone(10)], 0)).toEqual([]);
    });

    test("validateTrimRange rejects order/tooShort/outOfBounds/empty", () => {
        expect(validateTrimRange(0.2, 0.8, 1)).toEqual({ ok: true, range: { start: 0.2, end: 0.8 } });
        expect(validateTrimRange(0.8, 0.2, 1)).toEqual({ ok: false, reason: "order" });
        expect(validateTrimRange(0.5, 0.55, 1)).toEqual({ ok: false, reason: "tooShort" });
        expect(validateTrimRange(-0.1, 0.5, 1)).toEqual({ ok: false, reason: "outOfBounds" });
        expect(validateTrimRange(0.5, 1.5, 1)).toEqual({ ok: false, reason: "outOfBounds" });
        expect(validateTrimRange(0, 1, 0)).toEqual({ ok: false, reason: "empty" });
    });

    test("sliceChannels cuts exact samples per channel", () => {
        const left = concat(tone(200, 0.1), tone(300, 0.9), tone(500, 0.2));
        const [sliced] = sliceChannels([left], SR, { start: 0.2, end: 0.5 });
        expect(sliced.length).toBe(300);
        expect(sliced[0]).toBeCloseTo(0.9);
    });
});

describe("audio-tools speed", () => {
    test("resampleSpeed 2x halves length, 0.5x doubles, clamps rate", () => {
        const [fast] = resampleSpeed([tone(1000)], 2);
        expect(fast.length).toBe(500);
        const [slow] = resampleSpeed([tone(1000)], 0.5);
        expect(slow.length).toBe(2000);
        const [clamped] = resampleSpeed([tone(1000)], 10);
        expect(clamped.length).toBe(500);
        const [same] = resampleSpeed([tone(100)], 1);
        expect(same.length).toBe(100);
    });
});

describe("audio-tools split", () => {
    test("silence split finds voiced segments between long pauses", () => {
        // 0.5s 有声 + 0.6s 静音 + 0.5s 有声 + 0.6s 静音 + 0.4s 有声
        const pcm = concat(tone(500), silence(600), tone(500), silence(600), tone(400));
        const ranges = detectSilenceSplits([pcm], SR);
        expect(ranges.length).toBe(3);
        expect(ranges[0].start).toBe(0);
        expect(ranges[0].end).toBeCloseTo(0.5, 1);
        expect(ranges[1].start).toBeCloseTo(1.1, 1);
        expect(ranges[2].end).toBeCloseTo(2.6, 1);
    });

    test("short pauses do not split; all-silence yields no segments", () => {
        const pcm = concat(tone(500), silence(100), tone(500));
        expect(detectSilenceSplits([pcm], SR).length).toBe(1);
        expect(detectSilenceSplits([silence(2000)], SR)).toEqual([]);
        expect(detectSilenceSplits([], SR)).toEqual([]);
    });

    test("threshold is adjustable: quiet tone counts as silence at -20dB", () => {
        const pcm = concat(tone(500, 0.5), tone(600, 0.01), tone(500, 0.5));
        expect(detectSilenceSplits([pcm], SR, { thresholdDb: -20 }).length).toBe(2);
        expect(detectSilenceSplits([pcm], SR, { thresholdDb: -60 }).length).toBe(1);
    });

    test("manualSplitRanges validates points", () => {
        expect(manualSplitRanges(3, [2, 1])).toEqual({
            ok: true,
            ranges: [
                { start: 0, end: 1 },
                { start: 1, end: 2 },
                { start: 2, end: 3 },
            ],
        });
        expect(manualSplitRanges(3, [])).toEqual({ ok: false, reason: "noPoints" });
        expect(manualSplitRanges(3, [0])).toEqual({ ok: false, reason: "outOfBounds" });
        expect(manualSplitRanges(3, [1, 1.05])).toEqual({ ok: false, reason: "tooShort" });
    });
});

describe("audio-tools wav/gate/time", () => {
    test("encodeWav writes RIFF header and interleaved 16-bit samples", () => {
        const wav = encodeWav([new Float32Array([0, 1, -1]), new Float32Array([0.5, 0.5, 0.5])], 44100);
        expect(String.fromCharCode(...wav.slice(0, 4))).toBe("RIFF");
        expect(String.fromCharCode(...wav.slice(8, 12))).toBe("WAVE");
        expect(wav.length).toBe(44 + 3 * 2 * 2);
        const view = new DataView(wav.buffer);
        expect(view.getUint16(22, true)).toBe(2);
        expect(view.getUint32(24, true)).toBe(44100);
        expect(view.getInt16(44, true)).toBe(0);
        expect(view.getInt16(48, true)).toBe(0x7fff);
    });

    test("decode gate and time format", () => {
        expect(audioDecodeGate(AUDIO_DECODE_MAX_BYTES + 1)).toEqual({ ok: false, reason: "tooLarge" });
        expect(audioDecodeGate(1024)).toEqual({ ok: true });
        expect(audioDecodeGate(undefined)).toEqual({ ok: true });
        expect(formatAudioTime(65.25)).toBe("1:05.3");
        expect(formatAudioTime(-1)).toBe("0:00.0");
    });
});

describe("audio toolbar config", () => {
    test("normalize keeps order, dedupes, drops unknown", () => {
        expect(normalizeAudioQuickToolIds(["split", "bogus", "trim", "split", 3])).toEqual(["split", "trim"]);
        expect(readAudioQuickToolsConfig(null).ids).toEqual(["trim", "speed", "split", "gain", "saveVoice", "download"]);
        expect(readAudioQuickToolsConfig({ ids: ["trim"], showLabels: false })).toEqual({ ids: ["trim"], showLabels: false });
        expect(readAudioQuickToolsConfig(["speed"])).toEqual({ ids: ["speed"], showLabels: true });
    });

    test("move/visible are immutable with same-reference no-ops", () => {
        const ids = readAudioQuickToolsConfig(null).ids;
        expect(moveAudioQuickToolId(ids, "trim", 1)).toEqual(["speed", "trim", "split", "gain", "saveVoice", "download"]);
        expect(moveAudioQuickToolId(ids, "trim", -1)).toBe(ids);
        expect(setAudioQuickToolVisible(ids, "trim", false)).toEqual(["speed", "split", "gain", "saveVoice", "download"]);
        expect(setAudioQuickToolVisible(ids, "trim", true)).toBe(ids);
    });
});

describe("voice-library sample (存为音色)", () => {
    test("sample round-trips through serialize/parse; legacy presets without sample still parse", () => {
        const withSample = createVoicePreset({ name: "我的旁白", voice: "nova", format: "wav", speed: "1", sample: { storageKey: "audio:abc", durationMs: 3200, mimeType: "audio/wav" } }, { id: "s1", now: "2026-12-14T00:00:00.000Z" });
        const legacy = createVoicePreset({ name: "旧预设", voice: "alloy", format: "mp3", speed: "1" }, { id: "s2", now: "2026-12-14T00:00:00.000Z" });
        const parsed = parseVoiceLibrary(serializeVoiceLibrary([withSample, legacy]));
        expect(parsed?.[0].sample).toEqual({ storageKey: "audio:abc", durationMs: 3200, mimeType: "audio/wav" });
        expect(parsed?.[1].sample).toBeUndefined();
    });

    test("sanitizeVoiceSample rejects data URLs and sourceless samples", () => {
        expect(sanitizeVoiceSample({ content: "data:audio/wav;base64,AAAA" })).toBeUndefined();
        expect(sanitizeVoiceSample({ durationMs: 100 })).toBeUndefined();
        expect(sanitizeVoiceSample({ content: "https://example.com/a.mp3" })).toEqual({ content: "https://example.com/a.mp3" });
        expect(sanitizeVoiceSample("nope")).toBeUndefined();
    });

    test("parse rejects corrupt sample shape instead of silently dropping", () => {
        const preset = createVoicePreset({ name: "x", voice: "nova", format: "mp3", speed: "1" }, { id: "s3" });
        const raw = JSON.parse(serializeVoiceLibrary([preset]));
        raw.presets[0].sample = "broken";
        expect(parseVoiceLibrary(JSON.stringify(raw))).toBeNull();
    });
});

describe("audio-tools gain (batch5 lane E)", () => {
    test("0dB copies, +6dB roughly doubles, clamps at full scale", () => {
        const input = [new Float32Array([0.25, -0.25, 0.9])];
        expect(applyGainDb(input, 0)[0][2]).toBeCloseTo(0.9, 6);
        const boosted = applyGainDb(input, 6)[0];
        expect(boosted[0]).toBeCloseTo(0.4988, 3);
        expect(boosted[2]).toBe(1);
        expect(input[0][0]).toBe(0.25);
    });

    test("gain clamps to [-24, +24] dB and non-finite falls back to 0", () => {
        const input = [new Float32Array([0.5])];
        expect(applyGainDb(input, 999)[0][0]).toBe(1);
        expect(applyGainDb(input, -999)[0][0]).toBeCloseTo(0.5 * Math.pow(10, -24 / 20), 6);
        expect(applyGainDb(input, Number.NaN)[0][0]).toBe(0.5);
    });
});
