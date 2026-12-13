// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { defaultConfig, guessCapability, isSelectableTextModel, resolveAgentModelValue, useConfigStore, type AiConfig } from "./use-config-store";

// NB-3 触发条件钉死：生成面板的无 Key/无渠道引导与发送前拦截都以 isAiConfigReady 为准，
// 与分发层（use-generation-dispatch）的拦截口径必须是同一个判定，不许面板另写一份。
const ready = (config: AiConfig, model: string) => useConfigStore.getState().isAiConfigReady(config, model);

describe("isAiConfigReady (NB-3 guidance trigger)", () => {
    test("the fresh-profile default config is NOT ready (default channel has no API Key)", () => {
        expect(ready(defaultConfig, defaultConfig.imageModel)).toBe(false);
    });

    test("a channel with Base URL, API Key and the model is ready", () => {
        const config: AiConfig = {
            ...defaultConfig,
            channels: [{ id: "c1", name: "渠道", baseUrl: "https://api.example.com/v1", apiKey: "sk-x", apiFormat: "openai", models: [{ name: "gpt-image-2", capability: "image" }] }],
        };
        expect(ready(config, "c1::gpt-image-2")).toBe(true);
        expect(ready(config, "gpt-image-2")).toBe(true);
    });

    test("missing API Key or Base URL is not ready", () => {
        const base = { id: "c1", name: "渠道", baseUrl: "https://api.example.com/v1", apiKey: "sk-x", apiFormat: "openai" as const, models: [{ name: "gpt-image-2", capability: "image" as const }] };
        expect(ready({ ...defaultConfig, channels: [{ ...base, apiKey: " " }] }, "gpt-image-2")).toBe(false);
        expect(ready({ ...defaultConfig, channels: [{ ...base, baseUrl: "" }] }, "gpt-image-2")).toBe(false);
    });

    test("a model that no channel carries is not ready", () => {
        const config: AiConfig = {
            ...defaultConfig,
            channels: [{ id: "c1", name: "渠道", baseUrl: "https://api.example.com/v1", apiKey: "sk-x", apiFormat: "openai", models: [{ name: "other-model", capability: "image" }] }],
        };
        expect(ready(config, "gpt-image-2")).toBe(false);
    });
});


describe("guessCapability · 英文关键词整词匹配（#12c）", () => {
    test("配乐/语音模型命中，子串误命中不算", () => {
        expect(guessCapability("minimax-music-2.6")).toBe("audio");
        expect(guessCapability("soundtrack-gen")).toBe("audio");
        expect(guessCapability("speech-2.8-hd")).toBe("audio");
        expect(guessCapability("musical-theatre-chat")).toBe("text");
        expect(guessCapability("invoice-ocr")).toBe("text");
        expect(guessCapability("wander-chat")).toBe("text");
    });

    test("版本粘连与既有模型名不回归", () => {
        expect(guessCapability("veo3-fast")).toBe("video");
        expect(guessCapability("wan2.2-t2v")).toBe("video");
        expect(guessCapability("gpt-image-2.5")).toBe("image");
        expect(guessCapability("flux.1-kontext")).toBe("image");
        expect(guessCapability("nano-banana-2")).toBe("text");
    });
});

describe("resolveAgentModelValue (#22 默认 Agent 模型)", () => {
    const config: AiConfig = {
        ...defaultConfig,
        channels: [
            {
                id: "c1",
                name: "渠道",
                baseUrl: "https://api.example.com/v1",
                apiKey: "sk-x",
                apiFormat: "openai",
                models: [
                    { name: "chat-a", capability: "text" },
                    { name: "chat-b", capability: "text" },
                    { name: "img-a", capability: "image" },
                ],
            },
        ],
        textModel: "c1::chat-a",
        agentModel: "c1::chat-b",
    };

    test("session choice wins, then the saved Agent default, then the text default", () => {
        expect(resolveAgentModelValue(config, "c1::chat-a")).toBe("c1::chat-a");
        expect(resolveAgentModelValue(config)).toBe("c1::chat-b");
        expect(resolveAgentModelValue({ ...config, agentModel: "" })).toBe("c1::chat-a");
    });

    test("a stale or non-text Agent default falls back instead of pretending to be usable", () => {
        expect(resolveAgentModelValue({ ...config, agentModel: "c1::gone" })).toBe("c1::chat-a");
        expect(resolveAgentModelValue({ ...config, agentModel: "c1::img-a" })).toBe("c1::chat-a");
        expect(resolveAgentModelValue(config, "c1::gone")).toBe("c1::chat-b");
        expect(isSelectableTextModel(config, "c1::chat-b")).toBe(true);
        expect(isSelectableTextModel(config, "c1::img-a")).toBe(false);
        expect(isSelectableTextModel(config, "")).toBe(false);
    });

    test("no text models at all: returns the text default as-is for the readiness check to surface", () => {
        const empty: AiConfig = { ...config, channels: [{ ...config.channels[0], models: [{ name: "img-a", capability: "image" }] }], textModel: "", agentModel: "c1::chat-b" };
        expect(resolveAgentModelValue(empty)).toBe("");
    });
});
