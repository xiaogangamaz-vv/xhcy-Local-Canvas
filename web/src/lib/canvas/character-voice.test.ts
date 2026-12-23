// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { CHARACTER_VOICE_MAX_BYTES, characterVoiceDurationLabel, isAcceptedCharacterVoiceFile, validateCharacterVoiceSample } from "./character-voice";

const base = { name: "voice.mp3", mimeType: "audio/mpeg", bytes: 1024, durationSec: 4 };

describe("validateCharacterVoiceSample", () => {
    test("2–5 秒样本可用且无警告", () => {
        expect(validateCharacterVoiceSample(base)).toEqual({ ok: true, overSuggested: false });
        expect(validateCharacterVoiceSample({ ...base, durationSec: 2 }).ok).toBe(true);
        expect(validateCharacterVoiceSample({ ...base, durationSec: 5 }).overSuggested).toBe(false);
    });

    test("超过建议 5 秒但不超 15.2 秒：可用带警告", () => {
        expect(validateCharacterVoiceSample({ ...base, durationSec: 5.1 })).toEqual({ ok: true, overSuggested: true });
        expect(validateCharacterVoiceSample({ ...base, durationSec: 15.2 }).ok).toBe(true);
    });

    test("短于 2 秒 / 长于 15.2 秒拦截并给原因", () => {
        expect(validateCharacterVoiceSample({ ...base, durationSec: 1.9 })).toEqual({ ok: false, reason: "tooShort" });
        expect(validateCharacterVoiceSample({ ...base, durationSec: 15.3 })).toEqual({ ok: false, reason: "tooLong" });
        expect(validateCharacterVoiceSample({ ...base, durationSec: 60 })).toEqual({ ok: false, reason: "tooLong" });
    });

    test("时长读不出拦截，不落未校验样本", () => {
        expect(validateCharacterVoiceSample({ ...base, durationSec: null }).reason).toBe("unknownDuration");
        expect(validateCharacterVoiceSample({ ...base, durationSec: undefined }).reason).toBe("unknownDuration");
        expect(validateCharacterVoiceSample({ ...base, durationSec: Number.NaN }).reason).toBe("unknownDuration");
        expect(validateCharacterVoiceSample({ ...base, durationSec: 0 }).reason).toBe("unknownDuration");
        expect(validateCharacterVoiceSample({ ...base, durationSec: Number.POSITIVE_INFINITY }).reason).toBe("unknownDuration");
    });

    test("非音频格式拦截；扩展名与 MIME 任一认音频即可", () => {
        expect(validateCharacterVoiceSample({ ...base, name: "a.png", mimeType: "image/png" }).reason).toBe("format");
        expect(validateCharacterVoiceSample({ ...base, name: "a.txt", mimeType: "" }).reason).toBe("format");
        expect(validateCharacterVoiceSample({ ...base, name: "a.WAV", mimeType: "" }).ok).toBe(true);
        expect(validateCharacterVoiceSample({ ...base, name: "noext", mimeType: "audio/ogg" }).ok).toBe(true);
    });

    test("超过 20MB 拦截", () => {
        expect(validateCharacterVoiceSample({ ...base, bytes: CHARACTER_VOICE_MAX_BYTES }).ok).toBe(true);
        expect(validateCharacterVoiceSample({ ...base, bytes: CHARACTER_VOICE_MAX_BYTES + 1 }).reason).toBe("size");
    });
});

describe("isAcceptedCharacterVoiceFile / characterVoiceDurationLabel", () => {
    test("常见音频扩展名全认", () => {
        for (const ext of ["mp3", "wav", "m4a", "aac", "ogg", "oga", "flac", "webm"]) {
            expect(isAcceptedCharacterVoiceFile(`v.${ext}`, "")).toBe(true);
        }
        expect(isAcceptedCharacterVoiceFile("v.mp4", "video/mp4")).toBe(false);
    });

    test("时长标签一位小数去尾零，无时长给空串", () => {
        expect(characterVoiceDurationLabel(3200)).toBe("3.2s");
        expect(characterVoiceDurationLabel(12000)).toBe("12s");
        expect(characterVoiceDurationLabel(15200)).toBe("15.2s");
        expect(characterVoiceDurationLabel(undefined)).toBe("");
        expect(characterVoiceDurationLabel(0)).toBe("");
    });
});
