// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import axios, { AxiosError } from "axios";

import { useAgentStore } from "@/stores/use-agent-store";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { useGenerationTaskStore } from "@/stores/use-generation-task-store";
import { createVideoGenerationTask, isVideoSubmissionUnknown } from "./video";

// B3 本地替身统计创建次数：禁止真实扣费。建任务 POST 只发一次：平台渠道
// Agent 已连接时代理首发，其余直连；丢响应标 submission_unknown 不自动重放。
// 异步拒绝一律 track()，禁 expect(p).rejects。
function track<T>(promise: Promise<T>) {
    const state = { settled: false, rejected: false, error: null as Error | null, value: undefined as T | undefined };
    const done = promise.then(
        (value) => { state.settled = true; state.value = value; },
        (error: Error) => { state.settled = true; state.rejected = true; state.error = error; },
    );
    return { state, done };
}

const config = (baseUrl = "https://example.invalid/v1"): AiConfig => ({
    ...defaultConfig,
    model: "grok-imagine-video",
    videoModel: "grok-imagine-video",
    channels: [{ id: "relay", name: "中转", baseUrl, apiKey: "sk-test", apiFormat: "openai", models: [{ name: "grok-imagine-video", capability: "video" }] }],
} as AiConfig);

const platformConfig = () => config("https://ai.xhcyai.org/v1");

let postSpy: ReturnType<typeof spyOn> | null = null;
let fetchSpy: ReturnType<typeof spyOn> | null = null;
let directPosts = 0;
let proxyPosts: Array<Record<string, unknown>> = [];

function mockAgent(handler: () => Response) {
    proxyPosts = [];
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
        proxyPosts.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return handler();
    });
    useAgentStore.setState({ url: "http://127.0.0.1:17371", token: "test-token" });
}

afterEach(() => {
    postSpy?.mockRestore(); postSpy = null;
    fetchSpy?.mockRestore(); fetchSpy = null;
    useAgentStore.setState({ url: "", token: "" });
    useGenerationTaskStore.setState({ tasks: [] });
    directPosts = 0; proxyPosts = [];
});

describe("video submission unknown (B3: create POST sent exactly once, never replayed)", () => {
    test("direct response lost + proxy unreachable: unknown, dispatch marks submission_unknown", async () => {
        // 替身收到创建后丢响应（ERR_NETWORK），代理未连接取不回结果。
        postSpy = spyOn(axios, "post").mockImplementation(async () => { directPosts += 1; throw new AxiosError("Network Error", "ERR_NETWORK"); });
        const tracked = track(createVideoGenerationTask(config(), "一只猫", []));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(isVideoSubmissionUnknown(tracked.state.error)).toBe(true);
        expect(directPosts).toBe(1);
        expect(proxyPosts).toHaveLength(0);
        // 派发层口径（与 use-generation-dispatch 同判定）：未知入 submission_unknown，不当失败。
        const task = useGenerationTaskStore.getState().startTask({ source: "canvas", kind: "video", status: "running" });
        useGenerationTaskStore.getState().finishTask(task.id, isVideoSubmissionUnknown(tracked.state.error) ? { status: "submission_unknown", error: tracked.state.error?.message } : { status: "failed" });
        expect(useGenerationTaskStore.getState().tasks.find((t) => t.id === task.id)?.status).toBe("submission_unknown");
        expect(JSON.stringify(useGenerationTaskStore.getState().tasks)).not.toContain("sk-test");
    });

    test("direct network failure never replays via proxy, even with Agent connected (1 arrival)", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => { directPosts += 1; throw new AxiosError("Network Error", "ERR_NETWORK"); });
        mockAgent(() => new Response(JSON.stringify({ ok: true, status: 200, data: { id: "task-proxy", status: "queued" } }), { status: 200, headers: { "content-type": "application/json" } }));
        const tracked = track(createVideoGenerationTask(config(), "一只猫", []));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(isVideoSubmissionUnknown(tracked.state.error)).toBe(true);
        expect(directPosts).toBe(1);
        expect(proxyPosts).toHaveLength(0);
    });

    test("platform channel with Agent connected creates via proxy first, direct never sent", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => { directPosts += 1; throw new AxiosError("Network Error", "ERR_NETWORK"); });
        mockAgent(() => new Response(JSON.stringify({ ok: true, status: 200, data: { id: "task-proxy", status: "queued" } }), { status: 200, headers: { "content-type": "application/json" } }));
        const task = await createVideoGenerationTask(platformConfig(), "一只猫", []);
        expect(task.id).toBe("task-proxy");
        expect(directPosts).toBe(0);
        expect(proxyPosts.filter((body) => body.method === "POST")).toHaveLength(1);
    });

    test("platform proxy transport failure is unknown and never falls back to direct", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => { directPosts += 1; return { data: { id: "task-direct" } }; });
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => { proxyPosts.push({ method: "POST" }); throw new TypeError("Failed to fetch"); });
        useAgentStore.setState({ url: "http://127.0.0.1:17371", token: "test-token" });
        const tracked = track(createVideoGenerationTask(platformConfig(), "一只猫", []));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(isVideoSubmissionUnknown(tracked.state.error)).toBe(true);
        expect(directPosts).toBe(0);
        expect(proxyPosts).toHaveLength(1);
    });

    test("platform channel without Agent: direct failure is unknown, nothing replayed", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => { directPosts += 1; throw new AxiosError("Network Error", "ERR_NETWORK"); });
        const tracked = track(createVideoGenerationTask(platformConfig(), "一只猫", []));
        await tracked.done;
        expect(isVideoSubmissionUnknown(tracked.state.error)).toBe(true);
        expect(directPosts).toBe(1);
        expect(proxyPosts).toHaveLength(0);
    });

    test("timeout is unknown and never replays via proxy", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => { directPosts += 1; throw new AxiosError("timeout exceeded", "ECONNABORTED"); });
        mockAgent(() => new Response(JSON.stringify({ ok: true, status: 200, data: { id: "x" } }), { status: 200 }));
        const tracked = track(createVideoGenerationTask(config(), "一只猫", []));
        await tracked.done;
        expect(isVideoSubmissionUnknown(tracked.state.error)).toBe(true);
        expect(proxyPosts).toHaveLength(0);
    });

    test("explicit 400 rejection is definite failure, not unknown, no replay", async () => {
        const httpError = new AxiosError("bad", "ERR_BAD_REQUEST", undefined, undefined, { status: 400, statusText: "Bad Request", data: { error: { message: "参数不合规" } }, headers: {}, config: {} as never });
        postSpy = spyOn(axios, "post").mockImplementation(async () => { directPosts += 1; throw httpError; });
        mockAgent(() => new Response(JSON.stringify({ ok: true, status: 200, data: { id: "x" } }), { status: 200 }));
        const tracked = track(createVideoGenerationTask(config(), "一只猫", []));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(isVideoSubmissionUnknown(tracked.state.error)).toBe(false);
        expect(tracked.state.error?.message).toContain("参数不合规");
        expect(proxyPosts).toHaveLength(0);
    });

    test("2xx without task id is unknown (created but id lost)", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => { directPosts += 1; return { data: { status: "queued" } }; });
        const tracked = track(createVideoGenerationTask(config(), "一只猫", []));
        await tracked.done;
        expect(isVideoSubmissionUnknown(tracked.state.error)).toBe(true);
        expect(directPosts).toBe(1);
    });

    test("user cancel is not unknown", async () => {
        const controller = new AbortController();
        postSpy = spyOn(axios, "post").mockImplementation(async () => { directPosts += 1; throw new AxiosError("canceled", "ERR_CANCELED"); });
        const tracked = track(createVideoGenerationTask(config(), "一只猫", [], { signal: controller.signal }));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(isVideoSubmissionUnknown(tracked.state.error)).toBe(false);
    });
});
