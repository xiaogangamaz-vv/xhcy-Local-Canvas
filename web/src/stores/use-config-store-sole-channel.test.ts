// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { defaultConfig, normalizeSoleXhcyChannelConfig, resolveModelRequestConfig, upsertChannelCredentials, XHCY_CHANNEL_BASE_URL, type AiConfig, type ModelChannel } from "./use-config-store";

const channel = (patch: Partial<ModelChannel>): ModelChannel => ({
    id: "c1",
    name: "渠道",
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-old",
    apiFormat: "openai",
    models: [],
    ...patch,
});

describe("ai.xhcyai.org 唯一渠道", () => {
    test("fresh default is the preset sole channel with no guessed models", () => {
        expect(defaultConfig.channels).toHaveLength(1);
        expect(defaultConfig.channels[0]).toMatchObject({ name: "ai.xhcyai.org", baseUrl: XHCY_CHANNEL_BASE_URL, apiKey: "", apiFormat: "openai", models: [] });
        expect(defaultConfig.baseUrl).toBe(XHCY_CHANNEL_BASE_URL);
    });

    test("existing xhcy key/models survive and other channels are archived, not deleted", () => {
        const config: AiConfig = {
            ...defaultConfig,
            channels: [
                channel({ id: "other", name: "旧渠道", models: [{ name: "chat-a", capability: "text" }] }),
                channel({
                    id: "platform",
                    name: "自定义名",
                    baseUrl: "https://ai.xhcyai.org",
                    apiKey: "sk-platform",
                    apiFormat: "minimax",
                    models: [{ name: "chat-a", capability: "text", capabilityManual: true, script: "return 1" }],
                    dismissedModelNames: ["gone"],
                    modelsSyncedAt: 123,
                }),
            ],
            textModel: "other::chat-a",
        };
        const next = normalizeSoleXhcyChannelConfig(config);
        expect(next.channels).toHaveLength(1);
        expect(next.channels[0]).toMatchObject({ id: "platform", name: "ai.xhcyai.org", baseUrl: XHCY_CHANNEL_BASE_URL, apiKey: "sk-platform", apiFormat: "openai", dismissedModelNames: ["gone"], modelsSyncedAt: 123 });
        expect(next.channels[0].models[0]).toMatchObject({ name: "chat-a", capabilityManual: true, script: "return 1" });
        expect(next.archivedChannels?.map((item) => item.id)).toEqual(["other"]);
        expect(next.textModel).toBe("platform::chat-a");
    });

    test("legacy pristine OpenAI default becomes preset without an archived ghost channel", () => {
        const next = normalizeSoleXhcyChannelConfig({
            ...defaultConfig,
            baseUrl: "https://api.openai.com",
            channels: [channel({ id: "default", baseUrl: "https://api.openai.com", apiKey: "", models: [{ name: "gpt-image-2", capability: "image" }] })],
        });
        expect(next.channels[0]).toMatchObject({ id: "default", baseUrl: XHCY_CHANNEL_BASE_URL, models: [] });
        expect(next.archivedChannels).toBeUndefined();
    });

    test("credential import only accepts xhcy or key-only and never creates another channel", () => {
        const rejected = upsertChannelCredentials(defaultConfig, { baseUrl: "https://api.example.com/v1", apiKey: "sk-x" });
        expect(rejected.status).toBe("unsupported-channel");
        expect(rejected.config).toBe(defaultConfig);
        const keyOnly = upsertChannelCredentials(defaultConfig, { apiKey: "sk-new" });
        expect(keyOnly.status).toBe("updated");
        expect(keyOnly.config.channels).toHaveLength(1);
        expect(keyOnly.config.channels[0].apiKey).toBe("sk-new");
    });

    test("speech-2.8 routes native on the sole channel without changing stored protocol", () => {
        const config = normalizeSoleXhcyChannelConfig({
            ...defaultConfig,
            channels: [channel({ id: "platform", baseUrl: XHCY_CHANNEL_BASE_URL, apiKey: "sk-x", models: [{ name: "speech-2.8-hd", capability: "audio" }] })],
            audioModel: "platform::speech-2.8-hd",
        });
        expect(config.channels[0].apiFormat).toBe("openai");
        expect(resolveModelRequestConfig(config, config.audioModel).apiFormat).toBe("minimax");
    });
});
