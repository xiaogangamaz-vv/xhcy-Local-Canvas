// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import axios, { AxiosError } from "axios";

import { buildMinimaxSpeechBody, hexToBytes, isDedicatedMinimaxSpeechModel, isMinimaxAudioFormat, normalizeMinimaxAudioSpeedValue } from "@/lib/audio-generation";
import { useAgentStore } from "@/stores/use-agent-store";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { fetchMinimaxVoices, parseMinimaxVoiceList, requestAudioGeneration } from "./audio";

// Observe a promise's settlement without expect().rejects (本机 Bun 对 pending promise 的
// .rejects 会阻塞事件循环)；与 media-proxy-fallback.test.ts 的 track() 同一模式。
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

const minimaxConfig = (patch: Partial<AiConfig> = {}): AiConfig => ({
    ...defaultConfig,
    model: "speech-2.8-hd",
    audioModel: "speech-2.8-hd",
    audioVoice: "my-voice-001",
    audioFormat: "mp3",
    audioSpeed: "1",
    audioInstructions: "",
    channels: [
        {
            id: "mm",
            name: "MiniMax 语音",
            baseUrl: "https://ai.xhcyai.org",
            apiKey: "sk-test",
            apiFormat: "minimax",
            models: [
                { name: "speech-2.8-hd", capability: "audio" },
                { name: "speech-2.8-turbo", capability: "audio" },
            ],
        },
    ],
    ...patch,
});

const AUDIO_BYTES = [0x49, 0x44, 0x33, 0x04, 0x00, 0xff];
const AUDIO_HEX = AUDIO_BYTES.map((byte) => byte.toString(16).padStart(2, "0")).join("");
const successPayload = { data: { audio: AUDIO_HEX }, extra_info: { usage_characters: 12 }, base_resp: { status_code: 0, status_msg: "success" } };

let postSpy: ReturnType<typeof spyOn> | null = null;
let fetchSpy: ReturnType<typeof spyOn> | null = null;
let postCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
let fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

function mockDirectSuccess(data: unknown) {
    postCalls = [];
    postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown) => {
        postCalls.push({ url: String(url), body: body as Record<string, unknown> });
        return { data };
    });
}

function mockAgentFetch(handler: (url: string, body: Record<string, unknown>) => Response) {
    fetchCalls = [];
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        fetchCalls.push({ url: String(input), body });
        return handler(String(input), body);
    });
    useAgentStore.setState({ url: "http://127.0.0.1:17371", token: "test-token" });
}

afterEach(() => {
    postSpy?.mockRestore();
    postSpy = null;
    fetchSpy?.mockRestore();
    fetchSpy = null;
    useAgentStore.setState({ url: "", token: "" });
});

describe("minimax native speech helpers", () => {
    test("speed clamps to the native [0.5, 2] range", () => {
        expect(normalizeMinimaxAudioSpeedValue("0.25")).toBe("0.5");
        expect(normalizeMinimaxAudioSpeedValue("0.1")).toBe("0.5");
        expect(normalizeMinimaxAudioSpeedValue("4")).toBe("2");
        expect(normalizeMinimaxAudioSpeedValue("1.25")).toBe("1.25");
        expect(normalizeMinimaxAudioSpeedValue("abc")).toBe("1");
        // 空串 Number("") === 0，与既有 normalizeAudioSpeedValue 同口径：钳到下限而不是回默认。
        expect(normalizeMinimaxAudioSpeedValue("")).toBe("0.5");
    });

    test("body assembly is the native shape with no output_format and no instructions", () => {
        const body = buildMinimaxSpeechBody({ model: "speech-2.8-hd", text: "小星星眨眼睛", voiceId: "voice-x", speed: 1.5, format: "flac" });
        expect(body).toEqual({ model: "speech-2.8-hd", text: "小星星眨眼睛", stream: false, voice_setting: { voice_id: "voice-x", speed: 1.5 }, audio_setting: { format: "flac" } });
        expect(JSON.stringify(body)).not.toContain("output_format");
    });

    test("hex decoding round-trips and rejects empty, odd-length and non-hex input", () => {
        expect(Array.from(hexToBytes("00ff10") || [])).toEqual([0, 255, 16]);
        expect(hexToBytes("")).toBeNull();
        expect(hexToBytes("abc")).toBeNull();
        expect(hexToBytes("zzzz")).toBeNull();
    });

    test("dedicated model and format predicates match the platform contract", () => {
        expect(isDedicatedMinimaxSpeechModel("speech-2.8-hd")).toBe(true);
        expect(isDedicatedMinimaxSpeechModel(" speech-2.8-turbo ")).toBe(true);
        expect(isDedicatedMinimaxSpeechModel("gpt-4o-mini-tts")).toBe(false);
        expect(isMinimaxAudioFormat("mp3")).toBe(true);
        expect(isMinimaxAudioFormat("pcm")).toBe(true);
        expect(isMinimaxAudioFormat("opus")).toBe(false);
        expect(isMinimaxAudioFormat("aac")).toBe(false);
    });
});

describe("minimax native speech direct path", () => {
    test("posts the native body to /t2a_v2 and decodes the hex audio into a blob", async () => {
        mockDirectSuccess(successPayload);
        const blob = await requestAudioGeneration(minimaxConfig({ audioFormat: "wav", audioSpeed: "3", audioInstructions: "温柔一点" }), "小星星眨眼睛");
        expect(postCalls).toHaveLength(1);
        expect(postCalls[0].url).toBe("https://ai.xhcyai.org/v1/t2a_v2");
        // 音色 id 原文直发（不走 alloy 归一）、语速钳到 2、instructions 不发送、绝不带 output_format。
        expect(postCalls[0].body).toEqual({
            model: "speech-2.8-hd",
            text: "小星星眨眼睛",
            stream: false,
            voice_setting: { voice_id: "my-voice-001", speed: 2 },
            audio_setting: { format: "wav" },
        });
        expect(blob.type).toBe("audio/wav");
        expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual(AUDIO_BYTES);
    });

    test("speed below the native floor clamps up to 0.5", async () => {
        mockDirectSuccess(successPayload);
        await requestAudioGeneration(minimaxConfig({ audioSpeed: "0.1" }), "念");
        expect((postCalls[0].body.voice_setting as Record<string, unknown>).speed).toBe(0.5);
    });

    test("platform error JSON message is surfaced verbatim", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => {
            throw new AxiosError("Request failed with status code 400", "ERR_BAD_REQUEST", undefined, undefined, {
                status: 400,
                statusText: "Bad Request",
                data: { error: { message: "speech model is not priced", type: "one_api_error", code: "billing_rule_missing" } },
                headers: {},
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                config: {} as any,
            });
        });
        const tracked = track(requestAudioGeneration(minimaxConfig(), "念"));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toBe("speech model is not priced");
    });

    test("missing data.audio fails loudly with a response summary instead of a fake success", async () => {
        mockDirectSuccess({ data: {}, base_resp: { status_code: 0, status_msg: "success" } });
        const tracked = track(requestAudioGeneration(minimaxConfig(), "念"));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toContain("没有返回音频数据");
        expect(tracked.state.error?.message).toContain("base_resp");
    });

    test("non-hex audio payload fails with the undecodable error", async () => {
        mockDirectSuccess({ data: { audio: "not-hex!" } });
        const tracked = track(requestAudioGeneration(minimaxConfig(), "念"));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toContain("十六进制");
    });
});

describe("minimax native speech guards", () => {
    test("a dedicated speech model on a non-native channel is blocked before sending", async () => {
        postCalls = [];
        postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown) => {
            postCalls.push({ url: String(url), body: body as Record<string, unknown> });
            return { data: successPayload };
        });
        const config = minimaxConfig({
            model: "speech-2.8-turbo",
            channels: [
                {
                    id: "relay",
                    name: "中转",
                    baseUrl: "https://ai.xhcyai.org",
                    apiKey: "sk-test",
                    apiFormat: "openai",
                    models: [{ name: "speech-2.8-turbo", capability: "audio" }],
                },
            ],
        });
        const tracked = track(requestAudioGeneration(config, "念"));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toContain("MiniMax 原生语音协议");
        expect(tracked.state.error?.message).toContain("渠道编辑");
        expect(postCalls).toHaveLength(0);
    });

    test("opus and aac formats are rejected before sending on the native protocol", async () => {
        postCalls = [];
        postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown) => {
            postCalls.push({ url: String(url), body: body as Record<string, unknown> });
            return { data: successPayload };
        });
        for (const format of ["opus", "aac"]) {
            const tracked = track(requestAudioGeneration(minimaxConfig({ audioFormat: format }), "念"));
            await tracked.done;
            expect(tracked.state.rejected).toBe(true);
            expect(tracked.state.error?.message).toContain("不支持");
            expect(tracked.state.error?.message).toContain(format.toUpperCase());
        }
        expect(postCalls).toHaveLength(0);
    });

    test("an empty voice id is rejected before sending", async () => {
        postCalls = [];
        postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown) => {
            postCalls.push({ url: String(url), body: body as Record<string, unknown> });
            return { data: successPayload };
        });
        const tracked = track(requestAudioGeneration(minimaxConfig({ audioVoice: "  " }), "念"));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toContain("音色 id");
        expect(postCalls).toHaveLength(0);
    });
});

describe("minimax native speech proxy fallback", () => {
    test("direct network failure falls back to /agent/audio/t2a once and decodes the envelope audio", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => {
            throw new AxiosError("Network Error", "ERR_NETWORK");
        });
        mockAgentFetch(() => new Response(JSON.stringify({ ok: true, status: 200, data: successPayload }), { status: 200, headers: { "content-type": "application/json" } }));
        const blob = await requestAudioGeneration(minimaxConfig(), "小星星眨眼睛");
        expect(blob.type).toBe("audio/mpeg");
        expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual(AUDIO_BYTES);
        expect(fetchCalls).toHaveLength(1);
        expect(fetchCalls[0].url).toContain("/agent/audio/t2a");
        expect(fetchCalls[0].body.baseUrl).toBe("https://ai.xhcyai.org");
        expect(fetchCalls[0].body.apiKey).toBe("sk-test");
        const inner = fetchCalls[0].body.body as Record<string, unknown>;
        expect(inner.model).toBe("speech-2.8-hd");
        expect((inner.voice_setting as Record<string, unknown>).voice_id).toBe("my-voice-001");
    });

    test("a proxied upstream error status surfaces the upstream message verbatim", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => {
            throw new AxiosError("Network Error", "ERR_NETWORK");
        });
        mockAgentFetch(() => new Response(JSON.stringify({ ok: true, status: 400, data: { error: { message: "a voice id is required", type: "one_api_error", code: "invalid_request" } } }), { status: 200, headers: { "content-type": "application/json" } }));
        const tracked = track(requestAudioGeneration(minimaxConfig(), "念"));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toBe("a voice id is required");
    });

    test("direct timeout does not fall back to the proxy", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => {
            throw new AxiosError("timeout exceeded", "ECONNABORTED");
        });
        mockAgentFetch(() => new Response(JSON.stringify({ ok: true, status: 200, data: successPayload }), { status: 200, headers: { "content-type": "application/json" } }));
        const tracked = track(requestAudioGeneration(minimaxConfig(), "念"));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(fetchCalls).toHaveLength(0);
    });
});

describe("minimax voice list (get_voice)", () => {
    test("direct get_voice parses the three upstream arrays", async () => {
        mockDirectSuccess({ system_voice: [{ voice_id: "sys-1", voice_name: "温柔女声" }, { voice_id: "sys-2" }], voice_cloning: [{ voice_id: "clone-1" }], voice_generation: [] });
        const groups = await fetchMinimaxVoices(minimaxConfig());
        expect(groups.system).toEqual([
            { voiceId: "sys-1", label: "温柔女声（sys-1）" },
            { voiceId: "sys-2", label: "sys-2" },
        ]);
        expect(groups.cloning).toEqual([{ voiceId: "clone-1", label: "clone-1" }]);
        expect(groups.generation).toEqual([]);
        expect(postCalls[0].url).toContain("/get_voice");
        expect(postCalls[0].body).toEqual({ voice_type: "all" });
    });

    test("parseMinimaxVoiceList drops items without a voice id and tolerates non-object payloads", () => {
        expect(parseMinimaxVoiceList({ system_voice: [{ voice_id: " " }, { voice_id: "ok" }, "junk", null] })).toEqual({
            system: [{ voiceId: "ok", label: "ok" }],
            cloning: [],
            generation: [],
        });
        expect(parseMinimaxVoiceList(null)).toEqual({ system: [], cloning: [], generation: [] });
        expect(parseMinimaxVoiceList("nope")).toEqual({ system: [], cloning: [], generation: [] });
    });

    test("direct network failure falls back to the agent proxy", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => {
            throw new AxiosError("Network Error", "ERR_NETWORK");
        });
        mockAgentFetch(() => new Response(JSON.stringify({ ok: true, status: 200, data: { system_voice: [{ voice_id: "sys-9" }] } }), { status: 200, headers: { "content-type": "application/json" } }));
        const groups = await fetchMinimaxVoices(minimaxConfig());
        expect(groups.system).toEqual([{ voiceId: "sys-9", label: "sys-9" }]);
        expect(fetchCalls[0].url).toContain("/agent/audio/get-voice");
    });
});
