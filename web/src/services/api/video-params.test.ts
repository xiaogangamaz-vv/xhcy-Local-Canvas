// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import axios from "axios";

import { createVideoGenerationTask } from "./video";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";

// 批 4 小口径组（D6 / D9 / D11）的发送层锁定：
// - D11：视频 seed 已设置时进 OpenAI 格式创建 body（数字），未设置/非法时缺席；Gemini 路径不发。
// - D9：时长兜底统一 6 秒——videoSeconds 未设置时两条路径的时长都是 6。
// - D6：generateAudio / watermark 的 Gemini 发送维持现状（默认 true / false，配置可翻转）。

const videoConfig = (patch: Partial<AiConfig> = {}, apiFormat: AiConfig["channels"][number]["apiFormat"] = "openai"): AiConfig => ({
    ...defaultConfig,
    model: "video-model-x",
    videoModel: "video-model-x",
    systemPrompt: "",
    channels: [
        {
            id: "relay",
            name: "中转",
            baseUrl: "https://ai.xhcyai.org/v1",
            apiKey: "sk-test",
            apiFormat,
            models: [{ name: "video-model-x", capability: "video" }],
        },
    ],
    ...patch,
});

type PostCall = { url: string; body: Record<string, unknown> };
let postCalls: PostCall[] = [];
let postSpy: ReturnType<typeof spyOn> | null = null;

function mockPost(responseData: unknown) {
    postCalls = [];
    postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body?: unknown) => {
        postCalls.push({ url: String(url), body: body as Record<string, unknown> });
        return { data: responseData };
    });
}

afterEach(() => {
    postSpy?.mockRestore();
    postSpy = null;
});

// Observe a promise's settlement without expect().rejects（本机 Bun 对 pending promise 的
// .rejects 会阻塞事件循环）；与 media-proxy-fallback.test.ts 的 track() 同一模式。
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

describe("video seed (OpenAI format create body)", () => {
    test("seed set as an integer string is sent as a number", async () => {
        mockPost({ id: "task-1" });
        const task = await createVideoGenerationTask(videoConfig({ seed: "42" }), "一只猫", []);
        expect(task.id).toBe("task-1");
        expect(postCalls).toHaveLength(1);
        expect(postCalls[0].body.seed).toBe(42);
    });

    test("seed unset is absent from the body", async () => {
        mockPost({ id: "task-2" });
        await createVideoGenerationTask(videoConfig({ seed: "" }), "一只猫", []);
        expect("seed" in postCalls[0].body).toBe(false);
    });

    test("non-integer seed is absent from the body (same rule as images)", async () => {
        mockPost({ id: "task-3" });
        await createVideoGenerationTask(videoConfig({ seed: "abc" }), "一只猫", []);
        expect("seed" in postCalls[0].body).toBe(false);
    });

    test("unset videoSeconds falls back to 6 seconds on the OpenAI path", async () => {
        mockPost({ id: "task-4" });
        await createVideoGenerationTask(videoConfig({ videoSeconds: "" }), "一只猫", []);
        expect(postCalls[0].body.duration).toBe(6);
    });
});

describe("video MiniMax platform resolution (H3-Lite 480p 400 fix)", () => {
    const minimaxConfig = (patch: Partial<AiConfig> = {}): AiConfig => ({
        ...videoConfig({ model: "MiniMax-H3-Lite", videoModel: "MiniMax-H3-Lite", ...patch }),
        channels: [
            {
                id: "relay",
                name: "中转",
                baseUrl: "https://ai.xhcyai.org/v1",
                apiKey: "sk-test",
                apiFormat: "openai",
                models: [{ name: "MiniMax-H3-Lite", capability: "video" }],
            },
        ],
    });

    test("480p is sent as uppercase 480P on the platform channel", async () => {
        mockPost({ id: "task-h3-480" });
        await createVideoGenerationTask(minimaxConfig({ vquality: "480" }), "一只猫", []);
        expect(postCalls[0].body.resolution).toBe("480P");
    });

    test("720p has no tier and is sent as the nearest legal 768P", async () => {
        mockPost({ id: "task-h3-720" });
        await createVideoGenerationTask(minimaxConfig({ vquality: "720" }), "一只猫", []);
        expect(postCalls[0].body.resolution).toBe("768P");
    });

    test("1080p is sent as uppercase 1080P", async () => {
        mockPost({ id: "task-h3-1080" });
        await createVideoGenerationTask(minimaxConfig({ vquality: "1080" }), "一只猫", []);
        expect(postCalls[0].body.resolution).toBe("1080P");
    });

    test("non-MiniMax models keep the lowercase resolution", async () => {
        mockPost({ id: "task-other" });
        await createVideoGenerationTask(videoConfig({ vquality: "480" }), "一只猫", []);
        expect(postCalls[0].body.resolution).toBe("480p");
    });

    test("MiniMax models on a non-platform channel keep the lowercase resolution", async () => {
        mockPost({ id: "task-h3-other" });
        const config = minimaxConfig({ vquality: "480" });
        config.channels = [{ ...config.channels[0], baseUrl: "https://example.com/v1" }];
        await createVideoGenerationTask(config, "一只猫", []);
        expect(postCalls[0].body.resolution).toBe("480p");
    });

    test("unmappable resolution throws a pre-send error naming the model instead of posting", async () => {
        mockPost({ id: "task-h3-bad" });
        let thrown: unknown;
        try {
            await createVideoGenerationTask(minimaxConfig({ vquality: "360" }), "一只猫", []);
        } catch (error) {
            thrown = error;
        }
        expect(postCalls).toHaveLength(0);
        expect(String(thrown)).toContain("MiniMax-H3-Lite");
        expect(String(thrown)).toContain("480P");
    });
});

describe("video create response task id (platform flat task_id)", () => {
    test("platform create response with task_id is accepted as the task id", async () => {
        mockPost({ task_id: "task-9" });
        const task = await createVideoGenerationTask(videoConfig(), "一只猫", []);
        expect(task.id).toBe("task-9");
    });

    test("create response without id or task_id throws instead of returning a task", async () => {
        mockPost({});
        const tracked = track(createVideoGenerationTask(videoConfig(), "一只猫", []));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(postCalls).toHaveLength(1);
    });
});

describe("video Gemini path (duration fallback + generateAudio/watermark + no seed)", () => {
    test("unset videoSeconds yields durationSeconds 6, generateAudio defaults true, addWatermark defaults false, seed is not sent", async () => {
        mockPost({ name: "operations/op-1" });
        const task = await createVideoGenerationTask(videoConfig({ videoSeconds: "", seed: "42" }, "gemini"), "一只猫", []);
        expect(task.provider).toBe("gemini");
        const parameters = postCalls[0].body.parameters as Record<string, unknown>;
        expect(parameters.durationSeconds).toBe(6);
        expect(parameters.generateAudio).toBe(true);
        expect(parameters.addWatermark).toBe(false);
        expect("seed" in parameters).toBe(false);
    });

    test("generateAudio / watermark config flips are sent as-is", async () => {
        mockPost({ name: "operations/op-2" });
        await createVideoGenerationTask(videoConfig({ videoGenerateAudio: "false", videoWatermark: "true" }, "gemini"), "一只猫", []);
        const parameters = postCalls[0].body.parameters as Record<string, unknown>;
        expect(parameters.generateAudio).toBe(false);
        expect(parameters.addWatermark).toBe(true);
    });
});
