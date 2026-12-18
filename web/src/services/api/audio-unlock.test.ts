// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import axios, { AxiosError } from "axios";

import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { cloneVoice, designVoice, parseVoiceCreationResponse, transcribeAudio } from "./audio-unlock";

// track() 模式：本机 Bun 对 pending promise 的 expect().rejects 会阻塞事件循环。
function track<T>(promise: Promise<T>) {
    const state = { settled: false, rejected: false, error: null as Error | null, value: undefined as T | undefined };
    const done = promise.then(
        (value) => {
            state.settled = true;
            state.value = value;
        },
        (error: Error) => {
            state.settled = true;
            state.rejected = true;
            state.error = error;
        },
    );
    return { state, done };
}

const config = (patch: Partial<AiConfig> = {}): AiConfig => ({
    ...defaultConfig,
    model: "speech-2.8-hd",
    audioModel: "speech-2.8-hd",
    channels: [
        {
            id: "mm",
            name: "MiniMax 语音",
            baseUrl: "https://ai.xhcyai.org",
            apiKey: "test-key",
            apiFormat: "minimax",
            models: [{ name: "speech-2.8-hd", capability: "audio" }],
        },
    ],
    ...patch,
});

let postSpy: ReturnType<typeof spyOn> | null = null;
let calls: Array<{ url: string; body: unknown }> = [];

function mockPost(handler: (url: string, body: unknown) => unknown) {
    calls = [];
    postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown) => {
        calls.push({ url: String(url), body });
        return { data: handler(String(url), body) };
    });
}

afterEach(() => {
    postSpy?.mockRestore();
    postSpy = null;
});

const audioFile = () => new File([new Uint8Array([1, 2, 3])], "sample.mp3", { type: "audio/mpeg" });

describe("audio unlock billing guard", () => {
    test("without billing confirmation nothing is sent", async () => {
        mockPost(() => ({}));
        const attempt = track(cloneVoice(config(), { file: audioFile(), voiceId: "v1" }));
        await attempt.done;
        expect(attempt.state.rejected).toBe(true);
        expect(attempt.state.error?.message).toContain("未确认计费");
        expect(calls).toHaveLength(0);
    });

    test("non-minimax channel is blocked before sending with the fix named", async () => {
        mockPost(() => ({}));
        const attempt = track(designVoice(config({ channels: [{ id: "x", name: "x", baseUrl: "https://example.com", apiKey: "k", apiFormat: "openai", models: [{ name: "speech-2.8-hd", capability: "audio" }] }] }), { prompt: "温柔女声", previewText: "你好" }, { billingConfirmed: true }));
        await attempt.done;
        expect(attempt.state.error?.message).toContain("MiniMax 原生");
        expect(calls).toHaveLength(0);
    });
});

describe("voice clone / design fake endpoint", () => {
    test("clone uploads then posts file_id + voice_id, lands voice id", async () => {
        mockPost((url) => (url.endsWith("/files/upload") ? { file_id: "file-123" } : { voice_id: "my-voice-1" }));
        const result = await cloneVoice(config(), { file: audioFile(), voiceId: "my-voice-1", previewText: "试听一下" }, { billingConfirmed: true });
        expect(calls.map((call) => call.url)).toEqual(["https://ai.xhcyai.org/v1/files/upload", "https://ai.xhcyai.org/v1/voice_clone"]);
        expect(calls[0].body).toBeInstanceOf(FormData);
        expect((calls[0].body as FormData).get("purpose")).toBe("voice_clone");
        expect(calls[1].body).toEqual({ file_id: "file-123", voice_id: "my-voice-1", preview_text: "试听一下" });
        expect(result).toMatchObject({ status: "done", voiceId: "my-voice-1" });
    });

    test("design posts prompt + preview_text and parses nested voice_id + trial hex", async () => {
        mockPost(() => ({ data: { voice_id: "design-9", trial_audio: "494433" } }));
        const result = await designVoice(config(), { prompt: "温柔女声", previewText: "你好呀" }, { billingConfirmed: true });
        expect(calls[0].url).toBe("https://ai.xhcyai.org/v1/voice_design");
        expect(calls[0].body).toEqual({ prompt: "温柔女声", preview_text: "你好呀" });
        expect(result.status).toBe("done");
        if (result.status === "done") {
            expect(result.voiceId).toBe("design-9");
            expect(result.trialAudio?.size).toBe(3);
        }
    });

    test("oversize clone reference is rejected before upload", async () => {
        mockPost(() => ({}));
        const big = new File([new Uint8Array(8)], "big.mp3", { type: "audio/mpeg" });
        Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
        const attempt = track(cloneVoice(config(), { file: big, voiceId: "v1" }, { billingConfirmed: true }));
        await attempt.done;
        expect(attempt.state.error?.message).toContain("20MB");
        expect(calls).toHaveLength(0);
    });

    test("pending task response is surfaced, not faked as done", () => {
        expect(parseVoiceCreationResponse({ task_id: "task-7" })).toMatchObject({ status: "pending", taskId: "task-7" });
        expect(() => parseVoiceCreationResponse({ ok: true })).toThrow("没有 voice_id");
        expect(() => parseVoiceCreationResponse({ base_resp: { status_code: 1004, status_msg: "voice id already exists" } })).toThrow("voice id already exists");
    });

    test("upstream failure text is surfaced verbatim, no retry", async () => {
        calls = [];
        postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown) => {
            calls.push({ url: String(url), body });
            throw new AxiosError("Request failed", "ERR_BAD_REQUEST", undefined, undefined, {
                status: 400,
                statusText: "Bad Request",
                headers: {},
                config: {} as never,
                data: { error: { message: "preview_text is too long" } },
            } as never);
        });
        const attempt = track(designVoice(config(), { prompt: "温柔女声", previewText: "你好" }, { billingConfirmed: true }));
        await attempt.done;
        expect(attempt.state.error?.message).toContain("preview_text is too long");
        expect(calls).toHaveLength(1);
    });

    test("abort signal is passed through to the request", async () => {
        let seenSignal: AbortSignal | undefined;
        postSpy = spyOn(axios, "post").mockImplementation(async (_url: string, _body: unknown, options?: { signal?: AbortSignal }) => {
            seenSignal = options?.signal;
            return { data: { voice_id: "v-abort" } };
        });
        const controller = new AbortController();
        await designVoice(config(), { prompt: "温柔女声", previewText: "你好" }, { billingConfirmed: true, signal: controller.signal });
        expect(seenSignal).toBe(controller.signal);
    });
});

describe("ASR fake endpoint", () => {
    test("transcribe uploads then posts model/file_id/response_format and parses timestamps", async () => {
        mockPost((url) => (url.endsWith("/files/upload") ? { file: { id: "file-asr" } } : { text: "你好世界", segments: [{ start: 0, end: 2, text: "你好世界" }] }));
        const result = await transcribeAudio(config(), { file: audioFile() }, { billingConfirmed: true });
        expect(calls[1].url).toBe("https://ai.xhcyai.org/v1/speech_to_text");
        expect(calls[1].body).toEqual({ model: "Speech-to-Text", file_id: "file-asr", response_format: "json" });
        expect(result.text).toBe("你好世界");
        expect(result.segments).toEqual([{ startSec: 0, endSec: 2, text: "你好世界" }]);
    });

    test("empty transcription response fails visibly instead of fabricating subtitles", async () => {
        mockPost((url) => (url.endsWith("/files/upload") ? { file_id: "f1" } : { data: {} }));
        const attempt = track(transcribeAudio(config(), { file: audioFile() }, { billingConfirmed: true }));
        await attempt.done;
        expect(attempt.state.error?.message).toContain("没有文本");
    });
});
