// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { buildChatCompletionTextParams, buildGeminiTextGenerationConfig, buildResponsesTextParams, buildTextPluginParams, requestImageQuestion, resolveTextGenerationParams, type AiTextMessage } from "./image";
import { defaultConfig, type AiConfig, type ApiCallFormat } from "@/stores/use-config-store";

const MESSAGES: AiTextMessage[] = [{ role: "user", content: "你好" }];

const textConfig = (apiFormat: ApiCallFormat, patch: Partial<AiConfig> = {}): AiConfig => ({
    ...defaultConfig,
    model: "test-model",
    textModel: "test-model",
    systemPrompt: "",
    channels: [
        {
            id: "c1",
            name: "测试渠道",
            baseUrl: "https://api.example.com",
            apiKey: "sk-test",
            apiFormat,
            models: [{ name: "test-model", capability: "text" }],
        },
    ],
    ...patch,
});

const SET_PATCH: Partial<AiConfig> = { temperature: 0.7, topP: 0.9, maxTokens: 512, seed: "42", reasoningEffort: "high" };

describe("resolveTextGenerationParams", () => {
    test("unset fields stay unset (nothing is defaulted)", () => {
        expect(resolveTextGenerationParams(textConfig("openai"))).toEqual({ temperature: undefined, topP: undefined, maxTokens: undefined, seed: undefined });
    });

    test("set fields pass through; seed text parses to an integer", () => {
        expect(resolveTextGenerationParams(textConfig("openai", SET_PATCH))).toEqual({ temperature: 0.7, topP: 0.9, maxTokens: 512, seed: 42 });
    });

    test("out-of-range values clamp to the panel ranges; invalid maxTokens / seed drop out", () => {
        expect(resolveTextGenerationParams(textConfig("openai", { temperature: 3, topP: -1, maxTokens: 0, seed: "1.5" }))).toEqual({ temperature: 2, topP: 0, maxTokens: undefined, seed: undefined });
        expect(resolveTextGenerationParams(textConfig("openai", { maxTokens: 12.5 })).maxTokens).toBeUndefined();
    });
});

describe("param builders per path", () => {
    test("chat-completions: OpenAI field names plus reasoning_effort only when explicitly set", () => {
        expect(buildChatCompletionTextParams(textConfig("openai-compat", SET_PATCH))).toEqual({ temperature: 0.7, top_p: 0.9, max_tokens: 512, seed: 42, reasoning_effort: "high" });
        expect(buildChatCompletionTextParams(textConfig("openai-compat"))).toEqual({});
        expect(buildChatCompletionTextParams(textConfig("openai-compat", { temperature: 0 }))).toEqual({ temperature: 0 });
    });

    test("gemini: generationConfig mapping renames maxTokens and never carries reasoning effort", () => {
        expect(buildGeminiTextGenerationConfig(textConfig("gemini", SET_PATCH))).toEqual({ temperature: 0.7, topP: 0.9, maxOutputTokens: 512, seed: 42 });
        expect(buildGeminiTextGenerationConfig(textConfig("gemini"))).toEqual({});
    });

    test("responses: maxTokens renames to max_output_tokens, seed never sent (platform drops it silently)", () => {
        expect(buildResponsesTextParams(textConfig("openai", SET_PATCH))).toEqual({ temperature: 0.7, top_p: 0.9, max_output_tokens: 512 });
        expect(buildResponsesTextParams(textConfig("openai", SET_PATCH))).not.toHaveProperty("seed");
        expect(buildResponsesTextParams(textConfig("openai"))).toEqual({});
    });

    test("plugin params: canvas-side key names, set fields only", () => {
        expect(buildTextPluginParams(textConfig("openai", SET_PATCH))).toEqual({ temperature: 0.7, topP: 0.9, maxTokens: 512, seed: 42 });
        expect(buildTextPluginParams(textConfig("openai"))).toEqual({});
    });
});

type FetchCall = { url: string; body: Record<string, unknown> };
let fetchCalls: FetchCall[] = [];
let fetchSpy: ReturnType<typeof spyOn> | null = null;

function mockFetch(respond: (url: string) => Response) {
    fetchCalls = [];
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        fetchCalls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
        return respond(url);
    });
}

afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
});

describe("requestImageQuestion sends text params per path", () => {
    test("openai-compat (chat/completions): set fields land in the body", async () => {
        mockFetch(() => new Response(JSON.stringify({ choices: [{ message: { content: "你好" } }] }), { status: 200, headers: { "content-type": "application/json" } }));
        const answer = await requestImageQuestion(textConfig("openai-compat", SET_PATCH), MESSAGES, () => undefined);
        expect(answer).toBe("你好");
        expect(fetchCalls).toHaveLength(1);
        expect(fetchCalls[0].url).toContain("/chat/completions");
        expect(fetchCalls[0].body).toMatchObject({ temperature: 0.7, top_p: 0.9, max_tokens: 512, seed: 42, reasoning_effort: "high" });
    });

    test("openai-compat (chat/completions): unset fields are absent from the body", async () => {
        mockFetch(() => new Response(JSON.stringify({ choices: [{ message: { content: "你好" } }] }), { status: 200, headers: { "content-type": "application/json" } }));
        await requestImageQuestion(textConfig("openai-compat"), MESSAGES, () => undefined);
        const body = fetchCalls[0].body;
        for (const key of ["temperature", "top_p", "max_tokens", "seed", "reasoning_effort"]) expect(body).not.toHaveProperty(key);
    });

    test("gemini: set fields land in generationConfig with the maxOutputTokens rename", async () => {
        mockFetch(() => new Response('data: {"candidates":[{"content":{"parts":[{"text":"你好"}]}}]}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } }));
        const answer = await requestImageQuestion(textConfig("gemini", SET_PATCH), MESSAGES, () => undefined);
        expect(answer).toBe("你好");
        expect(fetchCalls[0].url).toContain("streamGenerateContent");
        expect(fetchCalls[0].body.generationConfig).toEqual({ temperature: 0.7, topP: 0.9, maxOutputTokens: 512, seed: 42 });
    });

    test("gemini: unset fields omit generationConfig entirely", async () => {
        mockFetch(() => new Response('data: {"candidates":[{"content":{"parts":[{"text":"你好"}]}}]}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } }));
        await requestImageQuestion(textConfig("gemini"), MESSAGES, () => undefined);
        expect(fetchCalls[0].body).not.toHaveProperty("generationConfig");
    });

    test("openai (Responses): set fields land in the body with max_output_tokens naming, reasoning object kept", async () => {
        mockFetch(() => new Response('data: {"type":"response.output_text.delta","delta":"你好"}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } }));
        const answer = await requestImageQuestion(textConfig("openai", SET_PATCH), MESSAGES, () => undefined);
        expect(answer).toBe("你好");
        expect(fetchCalls[0].url).toContain("/responses");
        expect(fetchCalls[0].body).toMatchObject({ temperature: 0.7, top_p: 0.9, max_output_tokens: 512 });
        expect(fetchCalls[0].body.reasoning).toEqual({ effort: "high" });
        for (const key of ["max_tokens", "reasoning_effort", "seed"]) expect(fetchCalls[0].body).not.toHaveProperty(key);
    });

    test("openai (Responses): unset fields are absent from the body", async () => {
        mockFetch(() => new Response('data: {"type":"response.output_text.delta","delta":"你好"}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } }));
        await requestImageQuestion(textConfig("openai"), MESSAGES, () => undefined);
        const body = fetchCalls[0].body;
        for (const key of ["temperature", "top_p", "max_output_tokens", "max_tokens", "seed", "reasoning_effort"]) expect(body).not.toHaveProperty(key);
    });
});
