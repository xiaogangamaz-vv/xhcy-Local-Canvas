// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { defaultConfig, encodeChannelModel, modelOptionLabel, type AiConfig, type ModelChannel } from "./use-config-store";

const makeChannel = (id: string, name: string, models: string[]): ModelChannel =>
    ({ id, name, baseUrl: "https://api.example.com/v1", apiKey: "sk-x", apiFormat: "openai", models: models.map((model) => ({ name: model, capability: "image" as const })) }) as ModelChannel;

const configWith = (channels: ModelChannel[]): AiConfig => ({ ...defaultConfig, channels });

describe("模型展示名不带渠道/网站名后缀", () => {
    test("单渠道：只显示模型名", () => {
        const config = configWith([makeChannel("c1", "ai.xhcyai.org", ["nano-banana-2", "gpt-image-2"])]);
        expect(modelOptionLabel(config, encodeChannelModel("c1", "nano-banana-2"))).toBe("nano-banana-2");
    });

    test("多渠道无同名：仍只显示模型名", () => {
        const config = configWith([makeChannel("c1", "ai.xhcyai.org", ["nano-banana-2"]), makeChannel("c2", "other.example.com", ["flux-2"])]);
        expect(modelOptionLabel(config, encodeChannelModel("c1", "nano-banana-2"))).toBe("nano-banana-2");
        expect(modelOptionLabel(config, encodeChannelModel("c2", "flux-2"))).toBe("flux-2");
    });

    test("同名模型跨渠道：保留渠道名作最小区分", () => {
        const config = configWith([makeChannel("c1", "ai.xhcyai.org", ["nano-banana-2"]), makeChannel("c2", "other.example.com", ["nano-banana-2"])]);
        expect(modelOptionLabel(config, encodeChannelModel("c1", "nano-banana-2"))).toBe("nano-banana-2（ai.xhcyai.org）");
        expect(modelOptionLabel(config, encodeChannelModel("c2", "nano-banana-2"))).toBe("nano-banana-2（other.example.com）");
    });

    test("未编码的裸模型名原样返回", () => {
        expect(modelOptionLabel(configWith([]), "nano-banana-2")).toBe("nano-banana-2");
    });
});
