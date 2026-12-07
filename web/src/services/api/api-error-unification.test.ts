// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import axios, { AxiosError } from "axios";

import i18n from "@/i18n";
import { requestAudioGeneration } from "./audio";
import { requestGeneration, requestImageQuestion } from "./image";
import { createVideoGenerationTask } from "./video";
import { useAgentStore } from "@/stores/use-agent-store";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";

// NB-2 回归：节点生成路径（image/audio/video/text）的失败呈现必须与 Agent 路径同口径——
// 上游原文透出、网络层失败用 networkUnreachable 文案，不许只落泛化「请求失败 / Failed to fetch」。
const networkText = i18n.t("apiErrors.networkUnreachable") as string;

let postSpy: ReturnType<typeof spyOn> | null = null;
let fetchSpy: ReturnType<typeof spyOn> | null = null;

afterEach(() => {
    postSpy?.mockRestore();
    postSpy = null;
    fetchSpy?.mockRestore();
    fetchSpy = null;
    useAgentStore.setState({ url: "", token: "" });
});

function rejectPost(error: unknown) {
    postSpy = spyOn(axios, "post").mockImplementation(async () => {
        throw error;
    });
}

const channelConfig = (patch: Partial<AiConfig> = {}): AiConfig => ({
    ...defaultConfig,
    channels: [
        {
            id: "dead",
            name: "死渠道",
            baseUrl: "https://dead.invalid/v1",
            apiKey: "sk-test",
            apiFormat: "openai",
            models: [
                { name: "gpt-image-2", capability: "image" },
                { name: "gpt-4o-mini-tts", capability: "audio" },
                { name: "grok-imagine-video", capability: "video" },
                { name: "gpt-5.5", capability: "text" },
            ],
        },
    ],
    model: "dead::gpt-image-2",
    imageModel: "dead::gpt-image-2",
    audioModel: "dead::gpt-4o-mini-tts",
    videoModel: "dead::grok-imagine-video",
    textModel: "dead::gpt-5.5",
    ...patch,
});

describe("NB-2: audio generation network failure uses networkUnreachable copy", () => {
    test("axios ERR_NETWORK rejects with the network copy, not 请求失败", async () => {
        rejectPost(new AxiosError("Network Error", "ERR_NETWORK"));
        await expect(requestAudioGeneration(channelConfig(), "你好")).rejects.toThrow(networkText);
    });
});

describe("NB-2: video task creation network failure uses networkUnreachable copy", () => {
    test("axios ERR_NETWORK rejects with the network copy, not 请求失败", async () => {
        rejectPost(new AxiosError("Network Error", "ERR_NETWORK"));
        await expect(createVideoGenerationTask(channelConfig(), "一只猫")).rejects.toThrow(networkText);
    });

    test("a 404 without a body message uses the shared notFound copy", async () => {
        const error = new AxiosError("Request failed with status code 404", "ERR_BAD_RESPONSE", undefined, undefined, { status: 404, data: {} } as never);
        rejectPost(error);
        await expect(createVideoGenerationTask(channelConfig(), "一只猫")).rejects.toThrow(i18n.t("apiErrors.notFound") as string);
    });
});

describe("NB-2: platform image URL download failure uses networkUnreachable copy", () => {
    test("fetch TypeError while localizing a platform image URL rejects with the network copy, not raw 'Failed to fetch'", async () => {
        postSpy = spyOn(axios, "post").mockImplementation(async () => ({ data: { data: [{ url: "https://dead.invalid/result.png" }] } }));
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => {
            throw new TypeError("Failed to fetch");
        });
        const platformConfig: AiConfig = {
            ...defaultConfig,
            model: "nano-banana-2",
            imageModel: "nano-banana-2",
            size: "1024x1024",
            count: "1",
            systemPrompt: "",
            quality: "",
            background: "",
            channels: [
                {
                    id: "platform",
                    name: "平台",
                    baseUrl: "https://ai.xhcyai.org/v1",
                    apiKey: "sk-test",
                    apiFormat: "openai",
                    models: [{ name: "nano-banana-2", capability: "image" }],
                },
            ],
        };
        await expect(requestGeneration(platformConfig, "一只猫")).rejects.toThrow(networkText);
    });
});

describe("NB-2: text question fetch failure uses networkUnreachable copy", () => {
    test("fetch TypeError on the chat completions path rejects with the network copy, not raw 'Failed to fetch'", async () => {
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => {
            throw new TypeError("Failed to fetch");
        });
        const config = channelConfig({
            channels: [
                {
                    id: "dead",
                    name: "死渠道",
                    baseUrl: "https://dead.invalid/v1",
                    apiKey: "sk-test",
                    apiFormat: "openai-compat",
                    models: [{ name: "gpt-5.5", capability: "text" }],
                },
            ],
        });
        await expect(requestImageQuestion(config, [{ role: "user", content: "你好" }], () => {})).rejects.toThrow(networkText);
    });
});

describe("NB-2: upstream error body still passes through verbatim on the image path", () => {
    test("axios 400 with an upstream message rejects with that message", async () => {
        const error = new AxiosError("Request failed with status code 400", "ERR_BAD_RESPONSE", undefined, undefined, { status: 400, data: { error: { message: "上游原文：提示词触发安全审核" } } } as never);
        rejectPost(error);
        await expect(requestGeneration(channelConfig(), "一只猫")).rejects.toThrow("上游原文：提示词触发安全审核");
    });
});
