// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import axios, { AxiosError } from "axios";

import i18n from "@/i18n";
import { requestAudioGeneration } from "./audio";
import { createVideoGenerationTask, pollVideoGenerationTask } from "./video";
import { useAgentStore } from "@/stores/use-agent-store";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";

// Observe a promise's settlement without expect().rejects (本机 Bun 对 pending promise 的
// .rejects 会阻塞事件循环)；与 generation-scheduler.test.ts 的 track() 同一模式。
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

const mediaConfig = (patch: Partial<AiConfig> = {}): AiConfig => ({
    ...defaultConfig,
    model: "gpt-4o-mini-tts",
    audioModel: "gpt-4o-mini-tts",
    videoModel: "grok-imagine-video",
    systemPrompt: "",
    channels: [
        {
            id: "relay",
            name: "中转",
            baseUrl: "https://ai.xhcyai.org/v1",
            apiKey: "sk-test",
            apiFormat: "openai",
            models: [
                { name: "gpt-4o-mini-tts", capability: "audio" },
                { name: "grok-imagine-video", capability: "video" },
            ],
        },
    ],
    ...patch,
});

let postSpy: ReturnType<typeof spyOn> | null = null;
let getSpy: ReturnType<typeof spyOn> | null = null;
let fetchSpy: ReturnType<typeof spyOn> | null = null;
let fetchBodies: Array<Record<string, unknown>> = [];

function mockDirectNetworkFailure() {
    postSpy = spyOn(axios, "post").mockImplementation(async () => {
        throw new AxiosError("Network Error", "ERR_NETWORK");
    });
    getSpy = spyOn(axios, "get").mockImplementation(async () => {
        throw new AxiosError("Network Error", "ERR_NETWORK");
    });
}

function mockAgentFetch(handler: (url: string, body: Record<string, unknown>) => Response) {
    fetchBodies = [];
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        fetchBodies.push(body);
        return handler(String(input), body);
    });
    useAgentStore.setState({ url: "http://127.0.0.1:17371", token: "test-token" });
}

afterEach(() => {
    postSpy?.mockRestore();
    postSpy = null;
    getSpy?.mockRestore();
    getSpy = null;
    fetchSpy?.mockRestore();
    fetchSpy = null;
    useAgentStore.setState({ url: "", token: "" });
});

describe("audio proxy fallback", () => {
    test("direct ERR_NETWORK falls back to the agent proxy and returns the audio blob", async () => {
        mockDirectNetworkFailure();
        mockAgentFetch(() => new Response(new Blob(["fake-audio"], { type: "audio/mpeg" }), { status: 200, headers: { "content-type": "audio/mpeg" } }));
        const blob = await requestAudioGeneration(mediaConfig(), "你好，世界");
        expect(blob.type).toBe("audio/mpeg");
        expect(blob.size).toBe(10);
        expect(fetchBodies).toHaveLength(1);
        expect(fetchBodies[0].baseUrl).toBe("https://ai.xhcyai.org/v1");
        expect(fetchBodies[0].apiKey).toBe("sk-test");
        expect(fetchBodies[0].model).toBe("gpt-4o-mini-tts");
        expect(fetchBodies[0].input).toBe("你好，世界");
        expect(fetchBodies[0].voice).toBe("alloy");
        expect(fetchBodies[0].responseFormat).toBe("mp3");
        expect(fetchBodies[0].speed).toBe(1);
    });

    test("direct HTTP 400 does not fall back and surfaces the upstream message", async () => {
        const httpError = new AxiosError("Request failed with status code 400", "ERR_BAD_REQUEST", undefined, undefined, {
            status: 400,
            statusText: "Bad Request",
            data: { error: { message: "上游参数错误" } },
            headers: {},
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            config: {} as any,
        });
        postSpy = spyOn(axios, "post").mockImplementation(async () => {
            throw httpError;
        });
        mockAgentFetch(() => new Response(new Blob(["fake-audio"], { type: "audio/mpeg" }), { status: 200 }));
        const tracked = track(requestAudioGeneration(mediaConfig(), "你好"));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toBe("上游参数错误");
        expect(fetchBodies).toHaveLength(0);
    });

    test("direct timeout (ECONNABORTED) does not fall back", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => {
            throw new AxiosError("timeout exceeded", "ECONNABORTED");
        });
        mockAgentFetch(() => new Response(new Blob(["fake-audio"], { type: "audio/mpeg" }), { status: 200 }));
        const tracked = track(requestAudioGeneration(mediaConfig(), "你好"));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toBe("音频生成失败");
        expect(fetchBodies).toHaveLength(0);
    });
});

describe("video proxy fallback (OpenAI format)", () => {
    test("create on network failure goes through the proxy and returns the task id", async () => {
        mockDirectNetworkFailure();
        mockAgentFetch(() => new Response(JSON.stringify({ ok: true, status: 200, data: { id: "task-123", status: "queued" } }), { status: 200, headers: { "content-type": "application/json" } }));
        const task = await createVideoGenerationTask(mediaConfig({ model: "grok-imagine-video" }), "一只猫在跳舞", []);
        expect(task.id).toBe("task-123");
        expect(task.provider).toBe("openai");
        expect(fetchBodies).toHaveLength(1);
        expect(fetchBodies[0].method).toBe("POST");
        expect(fetchBodies[0].path).toBe("/video/generations");
        expect((fetchBodies[0].body as Record<string, unknown>).model).toBe("grok-imagine-video");
    });

    test("poll with proxy 404 throws a VideoTaskNotFound error carrying the upstream message", async () => {
        mockDirectNetworkFailure();
        mockAgentFetch(() => new Response(JSON.stringify({ ok: true, status: 404, data: { error: { message: "task missing" } } }), { status: 200, headers: { "content-type": "application/json" } }));
        const tracked = track(pollVideoGenerationTask(mediaConfig(), { id: "task-9", provider: "openai", model: "grok-imagine-video" }));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.name).toBe("VideoTaskNotFound");
        expect(tracked.state.error?.message).toBe("task missing");
        expect(fetchBodies).toHaveLength(1);
        expect(fetchBodies[0].method).toBe("GET");
        expect(fetchBodies[0].path).toBe("/video/generations/task-9");
    });

    test("poll succeeded with the channel's own /content URL downloads it WITH the channel key, not unauthenticated", async () => {
        // 平台成片地址指回渠道自身且要鉴权（RootSessionOrTokenAuth）：无鉴权直下只会拿到 401 错误体。
        // 回归点：这类 URL 必须走带 Key 的取内容通道，返回的 blob 才是真视频。
        const seen: Array<{ url: string; auth?: string; responseType?: string }> = [];
        getSpy = spyOn(axios, "get").mockImplementation(async (url: string, config?: { headers?: Record<string, string>; responseType?: string }) => {
            seen.push({ url: String(url), auth: config?.headers?.Authorization, responseType: config?.responseType });
            if (String(url).endsWith("/content")) {
                return { data: new Blob(["fake-video"], { type: "video/mp4" }) };
            }
            return { data: { task_id: "task-9", status: "succeeded", content: { url: "https://ai.xhcyai.org/v1/video/generations/task-9/content" } } };
        });
        const state = await pollVideoGenerationTask(mediaConfig(), { id: "task-9", provider: "openai", model: "grok-imagine-video" });
        expect(state.status).toBe("completed");
        if (state.status !== "completed") throw new Error("expected a completed state");
        expect(state.result.blob?.type).toBe("video/mp4");
        const contentCall = seen.find((call) => call.url.endsWith("/content"));
        expect(contentCall?.auth).toBe("Bearer sk-test");
        expect(contentCall?.responseType).toBe("blob");
    });

    test("poll succeeded with an external result URL still downloads it directly (no key sent)", async () => {
        const seen: Array<{ url: string; auth?: string }> = [];
        getSpy = spyOn(axios, "get").mockImplementation(async (url: string, config?: { headers?: Record<string, string> }) => {
            seen.push({ url: String(url), auth: config?.headers?.Authorization });
            if (String(url).includes("cdn.example.com")) {
                return { data: new Blob(["cdn-video"], { type: "video/mp4" }) };
            }
            return { data: { task_id: "task-9", status: "succeeded", content: { url: "https://cdn.example.com/movie.mp4" } } };
        });
        const state = await pollVideoGenerationTask(mediaConfig(), { id: "task-9", provider: "openai", model: "grok-imagine-video" });
        expect(state.status).toBe("completed");
        if (state.status !== "completed") throw new Error("expected a completed state");
        expect(state.result.blob?.type).toBe("video/mp4");
        const download = seen.find((call) => call.url.includes("cdn.example.com"));
        expect(download).toBeDefined();
        expect(download?.auth).toBeUndefined();
    });

    test("poll with the agent not connected rethrows the original direct error", async () => {
        mockDirectNetworkFailure();
        // 不设置 Agent 连接（afterEach 已清空，这里再确保断开）：proxyVideoRequest 直接回 null，不发 fetch。
        let fetchCalls = 0;
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => {
            fetchCalls += 1;
            return new Response("{}");
        });
        useAgentStore.setState({ url: "", token: "" });
        const tracked = track(pollVideoGenerationTask(mediaConfig(), { id: "task-9", provider: "openai", model: "grok-imagine-video" }));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.name).not.toBe("VideoTaskNotFound");
        // NB-2 统一后：直连网络层失败的原文呈现是 networkUnreachable 文案（此前是视频路径自带副本的泛化「请求失败」）。
        expect(tracked.state.error?.message).toBe(i18n.t("apiErrors.networkUnreachable"));
        expect(fetchCalls).toBe(0);
    });
});
