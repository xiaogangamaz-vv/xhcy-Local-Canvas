// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { createVoicePreset, findVoicePreset, parseVoiceLibrary, removeVoicePreset, serializeVoiceLibrary, updateVoicePreset, voicePresetConfig, type VoicePreset } from "./voice-library";

const NOW = "2026-12-03T00:00:00.000Z";

const sample = (patch?: Partial<VoicePreset>): VoicePreset => ({
    id: "p1",
    name: "旁白女声",
    model: "gpt-4o-mini-tts",
    voice: "nova",
    format: "mp3",
    speed: "1",
    instructions: "自然、温暖",
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
});

describe("voice-library", () => {
    test("create normalizes unknown voice/format/speed to safe values", () => {
        const preset = createVoicePreset({ name: "x", voice: "not-a-voice", format: "ogg", speed: "abc" }, { id: "a", now: NOW });
        expect(preset.voice).toBe("alloy");
        expect(preset.format).toBe("mp3");
        expect(preset.speed).toBe("1");
        expect(preset.createdAt).toBe(NOW);
    });

    test("create clamps speed into the audio pipeline range", () => {
        expect(createVoicePreset({ name: "x", voice: "nova", format: "wav", speed: "9" }).speed).toBe("4");
        expect(createVoicePreset({ name: "x", voice: "nova", format: "wav", speed: "0.1" }).speed).toBe("0.25");
    });

    test("serialize/parse round-trips", () => {
        const presets = [sample(), sample({ id: "p2", name: "低沉男声", voice: "onyx" })];
        expect(parseVoiceLibrary(serializeVoiceLibrary(presets))).toEqual(presets);
    });

    test("parse rejects wrong version, corrupt json and unknown voice", () => {
        expect(parseVoiceLibrary(JSON.stringify({ version: 2, presets: [] }))).toBeNull();
        expect(parseVoiceLibrary("{oops")).toBeNull();
        expect(parseVoiceLibrary(JSON.stringify({ version: 1, presets: [sample({ voice: "made-up-voice" })] }))).toBeNull();
        expect(parseVoiceLibrary(JSON.stringify({ version: 1, presets: [sample({ format: "ogg" })] }))).toBeNull();
        expect(parseVoiceLibrary(JSON.stringify({ version: 1, presets: "nope" }))).toBeNull();
    });

    test("parse accepts missing optional model/instructions as empty strings", () => {
        const raw = sample() as unknown as Record<string, unknown>;
        delete raw.model;
        delete raw.instructions;
        const parsed = parseVoiceLibrary(JSON.stringify({ version: 1, presets: [raw] }));
        expect(parsed?.[0].model).toBe("");
        expect(parsed?.[0].instructions).toBe("");
    });

    test("update is immutable, guards voice/format/speed and refreshes updatedAt", () => {
        const presets = [sample()];
        const next = updateVoicePreset(presets, "p1", { name: "新名字", voice: "bogus", speed: "1.5" }, "2026-12-04T00:00:00.000Z");
        expect(next).not.toBe(presets);
        expect(next[0].name).toBe("新名字");
        expect(next[0].voice).toBe("nova");
        expect(next[0].speed).toBe("1.5");
        expect(next[0].updatedAt).toBe("2026-12-04T00:00:00.000Z");
        expect(updateVoicePreset(presets, "missing", { name: "y" })).toBe(presets);
    });

    test("remove and find behave and keep references when missing", () => {
        const presets = [sample(), sample({ id: "p2" })];
        expect(removeVoicePreset(presets, "p1").map((preset) => preset.id)).toEqual(["p2"]);
        expect(removeVoicePreset(presets, "missing")).toBe(presets);
        expect(findVoicePreset(presets, "p2")?.id).toBe("p2");
        expect(findVoicePreset(presets, "missing")).toBeUndefined();
    });

    test("cloned voice id round-trips and wins in voicePresetConfig (真克隆落库)", () => {
        const preset = createVoicePreset({ name: "我的克隆", voice: "alloy", format: "mp3", speed: "1", clonedVoiceId: "my-voice-1", clonedVoiceSource: "clone" }, { id: "c1", now: NOW });
        expect(preset.clonedVoiceId).toBe("my-voice-1");
        expect(parseVoiceLibrary(serializeVoiceLibrary([preset]))).toEqual([preset]);
        expect(voicePresetConfig(preset).audioVoice).toBe("my-voice-1");
        // 旧存量无 clonedVoiceId 解析不受影响；非法来源整份拒绝。
        expect(parseVoiceLibrary(serializeVoiceLibrary([sample()]))?.[0].clonedVoiceId).toBeUndefined();
        expect(parseVoiceLibrary(JSON.stringify({ version: 1, presets: [{ ...sample(), clonedVoiceId: "v", clonedVoiceSource: "bogus" }] }))).toBeNull();
    });

    test("voicePresetConfig maps to AiConfig audio fields", () => {
        expect(voicePresetConfig(sample())).toEqual({ model: "gpt-4o-mini-tts", audioVoice: "nova", audioFormat: "mp3", audioSpeed: "1", audioInstructions: "自然、温暖" });
    });
});
