// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { defaultConfig, guessCapability, isSelectableTextModel, resolveAgentModelValue, resolveTextAssistModel, useConfigStore, type AiConfig } from "./use-config-store";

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
        expect(guessCapability("nano-banana-fast")).toBe("text");
    });

    test("精确 ID 表：happywan/H3/magi-2 判视频，nano-banana 家族判图片，不误伤对话模型", () => {
        for (const id of ["happywan", "happywan-prime", "MiniMax-H3", "MiniMax-H3-Lite", "MiniMax-H3-Manju", "magi-2", " MAGI-2 "]) {
            expect(guessCapability(id)).toBe("video");
        }
        for (const id of ["nano-banana-2", "nano-banana-pro", "gemini-nano-banana-2.1", "gemini-nano-banana-3", "gemini-2.5-flash-image"]) {
            expect(guessCapability(id)).toBe("image");
        }
        // 精确匹配不做前缀/子串：对话模型与未登记变体不被带偏。
        for (const id of ["gemini-3.8-flash", "gemini-4-hydrogen", "deepseek-v4-pro", "kimi-k3.1-pro", "gpt-6.2-sol", "MiniMax-Text-01", "magi-2-chat", "happywan-chat"]) {
            expect(guessCapability(id)).toBe("text");
        }
    });

    test("PixVerse 全系与 Kling 均为视频能力（id 不含 video 也不误判）", () => {
        for (const id of [
            "pixverse-video",
            "pixverse-image-avatar",
            "pixverse-lipsync",
            "pixverse-motion-control",
            "pixverse-multi-transition",
            "pixverse-sound-effect",
            "pixverse-subject-swap",
            "pixverse-video-restyle",
            "pixverse-video-upscale",
            "pixverse-vibemv-agent",
            "pixverse-real-estate-agent",
            "kling-4.5-preview",
            "kling-video-4.0",
            "kling-video-4.0-flash",
        ]) {
            expect(guessCapability(id)).toBe("video");
        }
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

describe("resolveTextAssistModel (提示词优化/翻译选模型)", () => {
    const config: AiConfig = {
        ...defaultConfig,
        channels: [
            {
                id: "c1",
                name: "平台",
                baseUrl: "https://ai.example.org",
                apiKey: "sk-x",
                apiFormat: "openai",
                models: [
                    { name: "img-a", capability: "image" },
                    { name: "chat-a", capability: "text" },
                    { name: "chat-b", capability: "text" },
                ],
            },
            {
                id: "c2",
                name: "无 Key 渠道",
                baseUrl: "https://api.example.com",
                apiKey: "",
                apiFormat: "openai",
                models: [{ name: "chat-c", capability: "text" }],
            },
        ],
        textModel: "c1::chat-b",
    };

    test("a valid textModel wins and is not a fallback", () => {
        expect(resolveTextAssistModel(config)).toEqual({ model: "c1::chat-b", fellBack: false });
        // 裸模型名归一后命中同一模型，也不算回退。
        expect(resolveTextAssistModel({ ...config, textModel: "chat-a" })).toEqual({ model: "c1::chat-a", fellBack: false });
    });

    test("a stale textModel (default::gpt-5.5 after switching channels) falls back to the first ready text model", () => {
        expect(resolveTextAssistModel({ ...config, textModel: "default::gpt-5.5" })).toEqual({ model: "c1::chat-a", fellBack: true });
        expect(resolveTextAssistModel({ ...config, textModel: "" })).toEqual({ model: "c1::chat-a", fellBack: true });
    });

    test("currentModel is second priority when it is a ready text model; a non-text current model is ignored", () => {
        const stale = { ...config, textModel: "default::gpt-5.5" };
        expect(resolveTextAssistModel(stale, "c1::chat-b")).toEqual({ model: "c1::chat-b", fellBack: true });
        expect(resolveTextAssistModel(stale, "c1::img-a")).toEqual({ model: "c1::chat-a", fellBack: true });
        // textModel 有效时仍优先于 currentModel。
        expect(resolveTextAssistModel(config, "c1::chat-a")).toEqual({ model: "c1::chat-b", fellBack: false });
    });

    test("a channel without an API key is not ready, even if textModel points at it", () => {
        expect(resolveTextAssistModel({ ...config, textModel: "c2::chat-c" })).toEqual({ model: "c1::chat-a", fellBack: true });
        const onlyKeyless: AiConfig = { ...config, channels: [config.channels[1]], textModel: "c2::chat-c" };
        expect(resolveTextAssistModel(onlyKeyless)).toEqual({ model: "", fellBack: false });
    });

    test("no text models at all returns empty for the caller to surface the next step", () => {
        const noText: AiConfig = { ...config, channels: [{ ...config.channels[0], models: [{ name: "img-a", capability: "image" }] }], textModel: "default::gpt-5.5" };
        expect(resolveTextAssistModel(noText)).toEqual({ model: "", fellBack: false });
    });
});
