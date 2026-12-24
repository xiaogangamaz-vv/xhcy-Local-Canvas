// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    ASR_MAX_BYTES,
    VOICE_CLONE_MAX_BYTES,
    assessSfxMusicEntry,
    audioModelContract,
    buildSemanticSplitPrompt,
    checkAudioFileInput,
    checkVoiceDesignInput,
    isNonGenerativeAudioModel,
    nonGenerativeAudioModelHint,
    parseAsrResponse,
    parseSemanticSplitResponse,
    segmentsToCues,
    suggestVoiceId,
} from "./audio-unlock";

describe("audio contract registry (泳道C核查)", () => {
    test("clone/design/ASR wired-unverified, audio-file billing-id, sfx/vibemv video-side", () => {
        expect(audioModelContract("minimax-voice-clone")?.status).toBe("wired-unverified-response");
        expect(audioModelContract("minimax-voice-design")?.route).toBe("/voice_design");
        expect(audioModelContract("Speech-to-Text")?.route).toBe("/speech_to_text");
        expect(audioModelContract("minimax-audio-file")?.status).toBe("billing-id-only");
        expect(audioModelContract("pixverse-sound-effect")?.status).toBe("video-side");
        expect(audioModelContract("pixverse-vibemv-agent")?.outputShape).toContain("非音乐");
        expect(audioModelContract("no-such-model")).toBeUndefined();
    });

    test("sfx/music entries stay gated with alternative, never impersonate", () => {
        expect(assessSfxMusicEntry("sfx").gated).toBe(true);
        expect(assessSfxMusicEntry("sfx").reason).toContain("不是独立音效文件");
        expect(assessSfxMusicEntry("music").reason).toContain("时长/歌词参数随音乐门控");
    });
});

describe("audio input guards", () => {
    test("clone 20MB / ASR 50MB limits, empty and non-audio rejected", () => {
        expect(checkAudioFileInput({ size: VOICE_CLONE_MAX_BYTES, type: "audio/mpeg" }, VOICE_CLONE_MAX_BYTES).ok).toBe(true);
        expect(checkAudioFileInput({ size: VOICE_CLONE_MAX_BYTES + 1, type: "audio/mpeg" }, VOICE_CLONE_MAX_BYTES)).toEqual({ ok: false, reason: "tooLarge" });
        expect(checkAudioFileInput({ size: ASR_MAX_BYTES + 1 }, ASR_MAX_BYTES).ok).toBe(false);
        expect(checkAudioFileInput({ size: 0 }, ASR_MAX_BYTES)).toEqual({ ok: false, reason: "empty" });
        expect(checkAudioFileInput({ size: 10, type: "image/png" }, ASR_MAX_BYTES)).toEqual({ ok: false, reason: "notAudio" });
        expect(checkAudioFileInput({ size: 10, type: "application/octet-stream" }, ASR_MAX_BYTES).ok).toBe(true);
    });

    test("voice design requires prompt and preview text, preview capped at 500 chars", () => {
        expect(checkVoiceDesignInput({ prompt: " ", previewText: "你好" })).toEqual({ ok: false, reason: "promptEmpty" });
        expect(checkVoiceDesignInput({ prompt: "温柔女声", previewText: "" })).toEqual({ ok: false, reason: "previewEmpty" });
        expect(checkVoiceDesignInput({ prompt: " 温柔女声 ", previewText: " 你好 " })).toEqual({ ok: true, prompt: "温柔女声", previewText: "你好" });
        expect(checkVoiceDesignInput({ prompt: "温柔女声", previewText: "你".repeat(500) }).ok).toBe(true);
        expect(checkVoiceDesignInput({ prompt: "温柔女声", previewText: "你".repeat(501) })).toEqual({ ok: false, reason: "previewTooLong", count: 501 });
    });

    test("non-generative audio models are named with their real entry, generative ones pass", () => {
        for (const id of ["Speech-to-Text", "speech-to-text", "minimax-voice-design", "minimax-voice-clone", "minimax-audio-file"]) {
            expect(isNonGenerativeAudioModel(id)).toBe(true);
            expect(nonGenerativeAudioModelHint(id)).toContain("speech-2.8");
        }
        for (const id of ["speech-2.8-hd", "speech-2.8-turbo", "gpt-4o-mini-tts", "my-voice-clone-pro"]) {
            expect(isNonGenerativeAudioModel(id)).toBe(false);
        }
        expect(nonGenerativeAudioModelHint("Speech-to-Text")).toContain("ASR");
    });

    test("suggestVoiceId sanitizes and always returns non-empty id", () => {
        expect(suggestVoiceId("My Voice!", "abc123")).toBe("my-voice-abc123");
        expect(suggestVoiceId("旁白女声", "x9")).toBe("my-voice-x9");
        expect(suggestVoiceId("", "")).toBe("my-voice-voice");
    });
});

describe("ASR response parsing and cues", () => {
    test("parses text + second-based segments", () => {
        const parsed = parseAsrResponse({ text: "你好世界", segments: [{ start: 0, end: 1.2, text: "你好" }, { start: 1.2, end: 2.4, text: "世界" }] });
        expect(parsed.text).toBe("你好世界");
        expect(parsed.segments).toHaveLength(2);
        expect(parsed.segments[1]).toEqual({ startSec: 1.2, endSec: 2.4, text: "世界" });
    });

    test("parses millisecond fields and nested data sentences", () => {
        const parsed = parseAsrResponse({ data: { sentences: [{ begin_time: 500, end_time: 1500, text: "第一句" }] } });
        expect(parsed.segments).toEqual([{ startSec: 0.5, endSec: 1.5, text: "第一句" }]);
        expect(parsed.text).toBe("第一句");
        const ms = parseAsrResponse({ segments: [{ start_ms: 2000, end_ms: 3500, text: "第二句" }] });
        expect(ms.segments[0].startSec).toBe(2);
    });

    test("parses result/payload object wrappers and word-level timestamps", () => {
        const wrapped = parseAsrResponse({ result: { text: "包裹文本", sentences: [{ begin_time: 0, end_time: 1000, text: "第一句" }] } });
        expect(wrapped.text).toBe("包裹文本");
        expect(wrapped.segments).toEqual([{ startSec: 0, endSec: 1, text: "第一句" }]);
        const payload = parseAsrResponse({ payload: { utterances: [{ start_time: 1000, end_time: 2500, text: "第二句" }] } });
        expect(payload.segments).toEqual([{ startSec: 1, endSec: 2.5, text: "第二句" }]);
        const words = parseAsrResponse({
            text: "你好世界",
            segments: [{ start: 0, end: 2, text: "你好世界" }],
            words: [
                { start: 0, end: 1, word: "你好" },
                { start: 1, end: 2, word: "世界" },
            ],
        });
        expect(words.segments[0].words).toHaveLength(2);
    });

    test("no timestamps returns empty segments, never fabricates a timeline", () => {
        expect(parseAsrResponse({ text: "只有文本" })).toEqual({ text: "只有文本", segments: [] });
        expect(parseAsrResponse(null)).toEqual({ text: "", segments: [] });
        expect(parseAsrResponse({ segments: [{ text: "无时间" }] }).segments).toEqual([]);
    });

    test("segments merge short neighbours and split overlong by punctuation", () => {
        const cues = segmentsToCues([
            { startSec: 0, endSec: 1, text: "你好" },
            { startSec: 1.2, endSec: 2, text: "世界" },
            { startSec: 5, endSec: 13, text: "这是一句很长很长的话，需要按标点切开，不然字幕一行放不下还会超时长限制啊" },
        ]);
        expect(cues[0]).toEqual({ startSec: 0, endSec: 2, text: "你好世界" });
        expect(cues.length).toBeGreaterThan(2);
        expect(cues[cues.length - 1].endSec).toBe(13);
        for (const cue of cues) expect(cue.text.length).toBeLessThanOrEqual(42);
    });
});

describe("semantic split (text model secondary pass)", () => {
    const cues = [
        { startSec: 0, endSec: 1, text: "今天天气" },
        { startSec: 1, endSec: 2, text: "真不错" },
        { startSec: 2, endSec: 3.5, text: "我们去公园吧" },
    ];

    test("prompt lists indexed cues and demands strict JSON coverage", () => {
        const prompt = buildSemanticSplitPrompt(cues);
        expect(prompt).toContain("0: [0.00-1.00] 今天天气");
        expect(prompt).toContain('"groups"');
    });

    test("valid groups regroup text on original timestamps", () => {
        const result = parseSemanticSplitResponse('{"groups":[{"from":0,"to":1},{"from":2,"to":2}]}', cues);
        expect(result).toEqual([
            { startSec: 0, endSec: 2, text: "今天天气真不错" },
            { startSec: 2, endSec: 3.5, text: "我们去公园吧" },
        ]);
    });

    test("malformed, overlapping or incomplete groups are rejected whole", () => {
        expect(() => parseSemanticSplitResponse("not json", cues)).toThrow("整单拒绝");
        expect(() => parseSemanticSplitResponse('{"groups":[{"from":0,"to":1}]}', cues)).toThrow("未覆盖全部");
        expect(() => parseSemanticSplitResponse('{"groups":[{"from":1,"to":2},{"from":0,"to":0}]}', cues)).toThrow("不按序覆盖");
        expect(() => parseSemanticSplitResponse('{"groups":[{"from":0,"to":9}]}', cues)).toThrow("整单拒绝");
    });
});
