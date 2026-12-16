import assert from "node:assert/strict";
import test from "node:test";

import { CHAT_PROXY_TIMEOUT_MS, MediaProxyUpstreamError, MediaProxyValidationError, parseAudioGetVoiceRequest, parseAudioSpeechRequest, parseAudioT2aRequest, parseChatCompletionsRequest, parseVideoRequest, proxyAudioGetVoice, proxyAudioSpeech, proxyAudioT2a, proxyChatCompletions, proxyVideoRequest } from "./media-proxy.js";

function captureFetch(response: Response) {
    const seen: { url?: string; method?: string; authorization?: string; contentType?: string; body?: unknown } = {};
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
        const headers = (init?.headers || {}) as Record<string, string>;
        seen.url = String(url);
        seen.method = init?.method;
        seen.authorization = headers.Authorization;
        seen.contentType = headers["Content-Type"];
        seen.body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
        return response;
    }) as typeof fetch;
    return { seen, fetchFn };
}

test("media proxy request parsing rejects missing fields, bad schemes, bad keys and wrong-typed optionals", () => {
    const goodAudio = { baseUrl: "https://example.com", apiKey: "good-key", model: "speech-2.8-hd", input: "你好" };
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, baseUrl: "" }), MediaProxyValidationError);
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, apiKey: "" }), /缺少 API Key/);
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, apiKey: "含中文的key" }), /API Key 格式不对/);
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, baseUrl: "ftp://example.com" }), /http\/https/);
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, baseUrl: "not a url" }), /渠道地址格式不对/);
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, model: " " }), /缺少模型/);
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, input: " " }), /缺少待合成文本/);
    // 可选字段类型不对明确报错，不静默丢。
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, voice: 42 }), /音色格式不对/);
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, responseFormat: true }), /音频格式格式不对/);
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, speed: "fast" }), /语速格式不对/);
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, speed: Number.NaN }), /语速格式不对/);
    assert.throws(() => parseAudioSpeechRequest({ ...goodAudio, instructions: ["x"] }), /语音指令格式不对/);
    // 合法入参：baseUrl 归一补 /v1，可选字段原样带出。
    const parsed = parseAudioSpeechRequest({ ...goodAudio, voice: "alloy", responseFormat: "mp3", speed: 1.25, instructions: "轻快一点" });
    assert.equal(parsed.baseUrl, "https://example.com/v1");
    assert.equal(parsed.voice, "alloy");
    assert.equal(parsed.responseFormat, "mp3");
    assert.equal(parsed.speed, 1.25);
    assert.equal(parsed.instructions, "轻快一点");
    const bare = parseAudioSpeechRequest(goodAudio);
    assert.equal(bare.voice, undefined);
    assert.equal(bare.responseFormat, undefined);
    assert.equal(bare.speed, undefined);
    assert.equal(bare.instructions, undefined);
});

test("video request parsing enforces the method whitelist and in-site relative paths only", () => {
    const good = { baseUrl: "https://example.com/v1", apiKey: "good-key", method: "GET", path: "/videos/task-1" };
    assert.throws(() => parseVideoRequest({ ...good, method: "PUT" }), /只支持 GET \/ POST \/ DELETE/);
    assert.throws(() => parseVideoRequest({ ...good, method: "get" }), MediaProxyValidationError);
    assert.throws(() => parseVideoRequest({ ...good, method: undefined }), MediaProxyValidationError);
    assert.throws(() => parseVideoRequest({ ...good, path: "" }), /缺少视频请求路径/);
    assert.throws(() => parseVideoRequest({ ...good, path: "videos/task-1" }), /必须以 \/ 开头/);
    assert.throws(() => parseVideoRequest({ ...good, path: "/videos/../admin" }), /只能是渠道站内的相对路径/);
    assert.throws(() => parseVideoRequest({ ...good, path: "/videos\\task-1" }), /只能是渠道站内的相对路径/);
    assert.throws(() => parseVideoRequest({ ...good, path: "/redirect?to=https://evil.example" }), /只能是渠道站内的相对路径/);
    assert.throws(() => parseVideoRequest({ ...good, path: `/${"a".repeat(512)}` }), /路径过长/);
    assert.throws(() => parseVideoRequest({ ...good, binary: "yes" }), /binary 格式不对/);
    const parsed = parseVideoRequest(good);
    assert.equal(parsed.method, "GET");
    assert.equal(parsed.path, "/videos/task-1");
    assert.equal(parsed.binary, false);
    // baseUrl 只去尾斜杠，不补 /v1（path 由 web 侧给全）。
    const trailed = parseVideoRequest({ ...good, baseUrl: "https://example.com/v1/" });
    assert.equal(trailed.baseUrl, "https://example.com/v1");
});

test("proxyAudioSpeech posts the direct version's field names and returns bytes with the upstream content type", async () => {
    const audioBytes = Buffer.from("fake-mp3-bytes");
    const { seen, fetchFn } = captureFetch(new Response(new Uint8Array(audioBytes), { status: 200, headers: { "content-type": "audio/mpeg; charset=binary" } }));
    const result = await proxyAudioSpeech(parseAudioSpeechRequest({ baseUrl: "https://api.example.com", apiKey: "good-key", model: "speech-2.8-hd", input: "小星星眨眼睛", voice: "alloy", responseFormat: "mp3", speed: 1, instructions: "  " }), { fetchFn });
    assert.equal(seen.url, "https://api.example.com/v1/audio/speech");
    assert.equal(seen.method, "POST");
    assert.equal(seen.authorization, "Bearer good-key");
    assert.equal(seen.contentType, "application/json");
    // instructions 是空白文本时不带该字段；字段名与 web 直连版一致（response_format）。
    assert.deepEqual(seen.body, { model: "speech-2.8-hd", input: "小星星眨眼睛", voice: "alloy", response_format: "mp3", speed: 1 });
    assert.deepEqual(result.bytes, audioBytes);
    assert.equal(result.contentType, "audio/mpeg");
});

test("proxyAudioSpeech carries non-empty instructions and defaults the content type when upstream omits it", async () => {
    const { seen, fetchFn } = captureFetch(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const result = await proxyAudioSpeech(parseAudioSpeechRequest({ baseUrl: "https://api.example.com/v1", apiKey: "k", model: "m", input: "念", instructions: "温柔一点" }), { fetchFn });
    assert.deepEqual(seen.body, { model: "m", input: "念", instructions: "温柔一点" });
    assert.equal(result.contentType, "audio/mpeg");
});

test("proxyAudioSpeech passes upstream error bodies through via MediaProxyUpstreamError", async () => {
    const errorBody = JSON.stringify({ error: { code: "invalid_voice", message: "voice alloy is not supported" } });
    const { fetchFn } = captureFetch(new Response(errorBody, { status: 400, headers: { "content-type": "application/json" } }));
    await assert.rejects(
        () => proxyAudioSpeech(parseAudioSpeechRequest({ baseUrl: "https://api.example.com", apiKey: "k", model: "m", input: "念" }), { fetchFn }),
        (error: unknown) => {
            assert.ok(error instanceof MediaProxyUpstreamError);
            assert.equal(error.status, 400);
            assert.equal(error.bodyText, errorBody);
            return true;
        },
    );
});

test("proxyVideoRequest keeps the upstream status in the envelope, even for 404 task lookups", async () => {
    const { seen, fetchFn } = captureFetch(new Response(JSON.stringify({ error: { message: "task not found" } }), { status: 404, headers: { "content-type": "application/json" } }));
    const result = await proxyVideoRequest(parseVideoRequest({ baseUrl: "https://api.example.com/v1", apiKey: "good-key", method: "GET", path: "/videos/task-9" }), { fetchFn });
    assert.equal(seen.url, "https://api.example.com/v1/videos/task-9");
    assert.equal(seen.method, "GET");
    assert.equal(seen.authorization, "Bearer good-key");
    assert.equal(result.status, 404);
    assert.deepEqual(result.data, { error: { message: "task not found" } });
});

test("proxyVideoRequest posts JSON bodies and returns non-JSON payloads as raw text", async () => {
    const created = captureFetch(new Response(JSON.stringify({ id: "task-1", status: "queued" }), { status: 200, headers: { "content-type": "application/json" } }));
    const result = await proxyVideoRequest(parseVideoRequest({ baseUrl: "https://api.example.com/v1", apiKey: "k", method: "POST", path: "/videos", body: { model: "veo", prompt: "一只猫" } }), { fetchFn: created.fetchFn });
    assert.equal(created.seen.contentType, "application/json");
    assert.deepEqual(created.seen.body, { model: "veo", prompt: "一只猫" });
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, { id: "task-1", status: "queued" });

    const plain = captureFetch(new Response("upstream busy page", { status: 503, headers: { "content-type": "text/plain" } }));
    const busy = await proxyVideoRequest(parseVideoRequest({ baseUrl: "https://api.example.com/v1", apiKey: "k", method: "GET", path: "/videos/task-1" }), { fetchFn: plain.fetchFn });
    assert.equal(busy.status, 503);
    assert.equal(busy.data, "upstream busy page");
});

test("proxyVideoRequest returns content bytes in binary mode and throws upstream errors there", async () => {
    const videoBytes = Buffer.from("fake-mp4-bytes");
    const ok = captureFetch(new Response(new Uint8Array(videoBytes), { status: 200, headers: { "content-type": "video/mp4" } }));
    const result = await proxyVideoRequest(parseVideoRequest({ baseUrl: "https://api.example.com/v1", apiKey: "k", method: "GET", path: "/videos/task-1/content", binary: true }), { fetchFn: ok.fetchFn });
    assert.equal(result.status, 200);
    assert.deepEqual(result.bytes, videoBytes);
    assert.equal(result.contentType, "video/mp4");

    const gone = captureFetch(new Response("task expired", { status: 410, headers: { "content-type": "text/plain" } }));
    await assert.rejects(
        () => proxyVideoRequest(parseVideoRequest({ baseUrl: "https://api.example.com/v1", apiKey: "k", method: "GET", path: "/videos/task-1/content", binary: true }), { fetchFn: gone.fetchFn }),
        (error: unknown) => {
            assert.ok(error instanceof MediaProxyUpstreamError);
            assert.equal(error.status, 410);
            assert.equal(error.bodyText, "task expired");
            return true;
        },
    );
});

test("audio t2a request parsing requires a JSON object body and normalizes the base url like the speech proxy", () => {
    const nativeBody = { model: "speech-2.8-hd", text: "小星星眨眼睛", stream: false, voice_setting: { voice_id: "voice-x", speed: 1 }, audio_setting: { format: "mp3" } };
    const parsed = parseAudioT2aRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: nativeBody });
    assert.equal(parsed.baseUrl, "https://example.com/v1");
    assert.equal(parsed.apiKey, "good-key");
    assert.deepEqual(parsed.body, nativeBody);
    assert.throws(() => parseAudioT2aRequest({ baseUrl: "https://example.com", apiKey: "good-key" }), /缺少合成请求体/);
    assert.throws(() => parseAudioT2aRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: "text" }), /缺少合成请求体/);
    assert.throws(() => parseAudioT2aRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: [1, 2] }), /缺少合成请求体/);
    assert.throws(() => parseAudioT2aRequest({ baseUrl: "https://example.com", apiKey: "含中文的key", body: nativeBody }), /API Key 格式不对/);
    assert.throws(() => parseAudioT2aRequest({ baseUrl: "ftp://example.com", apiKey: "good-key", body: nativeBody }), /http\/https/);
});

test("proxyAudioT2a posts the native body as-is to /t2a_v2 and returns the parsed JSON envelope", async () => {
    const nativeBody = { model: "speech-2.8-hd", text: "念", stream: false, voice_setting: { voice_id: "voice-x", speed: 0.5 }, audio_setting: { format: "wav" } };
    const payload = { data: { audio: "abcd" }, extra_info: { usage_characters: 2 }, base_resp: { status_code: 0, status_msg: "success" } };
    const { seen, fetchFn } = captureFetch(new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }));
    const result = await proxyAudioT2a(parseAudioT2aRequest({ baseUrl: "https://api.example.com", apiKey: "good-key", body: nativeBody }), { fetchFn });
    assert.equal(seen.url, "https://api.example.com/v1/t2a_v2");
    assert.equal(seen.method, "POST");
    assert.equal(seen.authorization, "Bearer good-key");
    assert.equal(seen.contentType, "application/json");
    assert.deepEqual(seen.body, nativeBody);
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, payload);
});

test("proxyAudioT2a keeps upstream error status and body in the envelope instead of throwing", async () => {
    const errorPayload = { error: { message: "a voice id is required", type: "one_api_error", code: "invalid_request" } };
    const { fetchFn } = captureFetch(new Response(JSON.stringify(errorPayload), { status: 400, headers: { "content-type": "application/json" } }));
    const result = await proxyAudioT2a(parseAudioT2aRequest({ baseUrl: "https://api.example.com", apiKey: "k", body: { model: "speech-2.8-hd", text: "念" } }), { fetchFn });
    assert.equal(result.status, 400);
    assert.deepEqual(result.data, errorPayload);

    const plain = captureFetch(new Response("upstream busy page", { status: 503, headers: { "content-type": "text/plain" } }));
    const busy = await proxyAudioT2a(parseAudioT2aRequest({ baseUrl: "https://api.example.com", apiKey: "k", body: { model: "speech-2.8-hd", text: "念" } }), { fetchFn: plain.fetchFn });
    assert.equal(busy.status, 503);
    assert.equal(busy.data, "upstream busy page");
});

test("proxyAudioGetVoice posts voice_type all to /get_voice and returns the upstream list envelope", async () => {
    const payload = { system_voice: [{ voice_id: "sys-1" }], voice_cloning: [], voice_generation: [] };
    const { seen, fetchFn } = captureFetch(new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }));
    const result = await proxyAudioGetVoice(parseAudioGetVoiceRequest({ baseUrl: "https://api.example.com", apiKey: "good-key" }), { fetchFn });
    assert.equal(seen.url, "https://api.example.com/v1/get_voice");
    assert.equal(seen.method, "POST");
    assert.equal(seen.authorization, "Bearer good-key");
    assert.equal(seen.contentType, "application/json");
    assert.deepEqual(seen.body, { voice_type: "all" });
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, payload);
});

test("audio get-voice request parsing validates the channel pair like the t2a proxy", () => {
    const parsed = parseAudioGetVoiceRequest({ baseUrl: "https://example.com", apiKey: "good-key" });
    assert.equal(parsed.baseUrl, "https://example.com/v1");
    assert.equal(parsed.apiKey, "good-key");
    assert.throws(() => parseAudioGetVoiceRequest({ baseUrl: "https://example.com" }), /缺少 API Key/);
    assert.throws(() => parseAudioGetVoiceRequest({ baseUrl: "ftp://example.com", apiKey: "good-key" }), /http\/https/);
});

test("chat completions request parsing requires a model and a non-empty messages array and normalizes the base url", () => {
    const chatBody = { model: "gpt-text", messages: [{ role: "user", content: "把这段提示词优化一下" }], temperature: 0.7 };
    const parsed = parseChatCompletionsRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: chatBody });
    assert.equal(parsed.baseUrl, "https://example.com/v1");
    assert.equal(parsed.apiKey, "good-key");
    assert.deepEqual(parsed.body, chatBody);
    // 文本超时口径：300 秒，与生图代理同量级（长于语音 120 秒）。
    assert.equal(CHAT_PROXY_TIMEOUT_MS, 300_000);
    // body 形状不对明确报错。
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "https://example.com", apiKey: "good-key" }), /缺少文本请求体/);
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: "text" }), /缺少文本请求体/);
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: [1, 2] }), /缺少文本请求体/);
    // model 必须是非空文本。
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: { messages: chatBody.messages } }), /body\.model 必须是非空文本/);
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: { model: " ", messages: chatBody.messages } }), /body\.model 必须是非空文本/);
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: { model: 42, messages: chatBody.messages } }), /body\.model 必须是非空文本/);
    // messages 必须是非空数组。
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: { model: "gpt-text" } }), /body\.messages 必须是非空数组/);
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: { model: "gpt-text", messages: "你好" } }), /body\.messages 必须是非空数组/);
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "https://example.com", apiKey: "good-key", body: { model: "gpt-text", messages: [] } }), /body\.messages 必须是非空数组/);
    // 渠道两件套与音频代理同口径校验。
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "https://example.com", body: chatBody }), /缺少 API Key/);
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "https://example.com", apiKey: "含中文的key", body: chatBody }), /API Key 格式不对/);
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "ftp://example.com", apiKey: "good-key", body: chatBody }), /http\/https/);
    assert.throws(() => parseChatCompletionsRequest({ baseUrl: "not a url", apiKey: "good-key", body: chatBody }), /渠道地址格式不对/);
});

test("proxyChatCompletions posts to /chat/completions, forces stream false and forwards the rest of the body as-is", async () => {
    const payload = { id: "chatcmpl-1", choices: [{ message: { role: "assistant", content: "优化后的提示词" } }] };
    const { seen, fetchFn } = captureFetch(new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }));
    const chatBody = { model: "gpt-text", messages: [{ role: "system", content: "你是提示词优化助手" }, { role: "user", content: "一只猫" }], temperature: 0.7, stream: true, extra_field: { keep: "me" } };
    const result = await proxyChatCompletions(parseChatCompletionsRequest({ baseUrl: "https://api.example.com", apiKey: "good-key", body: chatBody }), { fetchFn });
    assert.equal(seen.url, "https://api.example.com/v1/chat/completions");
    assert.equal(seen.method, "POST");
    assert.equal(seen.authorization, "Bearer good-key");
    assert.equal(seen.contentType, "application/json");
    // stream 被强制 false（代理回完整 JSON，不做流式透传），其余字段原样。
    assert.deepEqual(seen.body, { ...chatBody, stream: false });
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, payload);
});

test("proxyChatCompletions keeps upstream error status and body in the envelope instead of throwing", async () => {
    const errorPayload = { error: { message: "model not found", type: "one_api_error", code: "invalid_request" } };
    const { fetchFn } = captureFetch(new Response(JSON.stringify(errorPayload), { status: 404, headers: { "content-type": "application/json" } }));
    const result = await proxyChatCompletions(parseChatCompletionsRequest({ baseUrl: "https://api.example.com", apiKey: "k", body: { model: "nope", messages: [{ role: "user", content: "翻译" }] } }), { fetchFn });
    assert.equal(result.status, 404);
    assert.deepEqual(result.data, errorPayload);

    const plain = captureFetch(new Response("upstream busy page", { status: 503, headers: { "content-type": "text/plain" } }));
    const busy = await proxyChatCompletions(parseChatCompletionsRequest({ baseUrl: "https://api.example.com", apiKey: "k", body: { model: "gpt-text", messages: [{ role: "user", content: "翻译" }] } }), { fetchFn: plain.fetchFn });
    assert.equal(busy.status, 503);
    assert.equal(busy.data, "upstream busy page");
});

test("media proxy honours the timeout budget: a never-resolving upstream is aborted by the signal", async () => {
    const hangingFetch = ((_url: string | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init?.signal?.reason));
        })) as typeof fetch;
    await assert.rejects(
        () => proxyAudioSpeech(parseAudioSpeechRequest({ baseUrl: "https://api.example.com", apiKey: "k", model: "m", input: "念" }), { fetchFn: hangingFetch, timeoutMs: 30 }),
        (error: unknown) => error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"),
    );
    await assert.rejects(
        () => proxyVideoRequest(parseVideoRequest({ baseUrl: "https://api.example.com/v1", apiKey: "k", method: "GET", path: "/videos/task-1/content", binary: true }), { fetchFn: hangingFetch, timeoutMs: 30 }),
        (error: unknown) => error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"),
    );
    await assert.rejects(
        () => proxyAudioT2a(parseAudioT2aRequest({ baseUrl: "https://api.example.com", apiKey: "k", body: { model: "speech-2.8-hd", text: "念" } }), { fetchFn: hangingFetch, timeoutMs: 30 }),
        (error: unknown) => error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"),
    );
});
