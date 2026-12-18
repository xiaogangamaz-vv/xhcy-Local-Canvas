// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { createTextAssistCall } from "./use-text-assist-call";

// Bun 雷区：pending promise 拒绝断言走 track() 观察者，不用 expect().rejects。
function track<T>(promise: Promise<T>): { settled: () => boolean; value: () => T | undefined; error: () => unknown } {
    let settled = false;
    let value: T | undefined;
    let error: unknown;
    promise.then(
        (result) => {
            settled = true;
            value = result;
        },
        (reason) => {
            settled = true;
            error = reason;
        },
    );
    return { settled: () => settled, value: () => value, error: () => error };
}

const configWithText = (textModel: string): AiConfig => ({
    ...defaultConfig,
    textModel,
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
            ],
        },
    ],
});

describe("createTextAssistCall 文本模型统一注入", () => {
    test("textModel 就绪时直接用它，不回退", async () => {
        const seen: string[] = [];
        const assist = createTextAssistCall(configWithText("c1::chat-b"), {
            request: async (config, prompt) => (seen.push(`${config.model}:${prompt}`), "回复"),
            emptyResultError: "空回复",
        });
        expect(assist.model).toBe("c1::chat-b");
        expect(assist.fellBack).toBe(false);
        expect(await assist.callTextModel!("你好")).toBe("回复");
        expect(seen).toEqual(["c1::chat-b:你好"]);
    });

    test("textModel 失效时回退到就绪模型并记回设置", async () => {
        const recorded: string[] = [];
        const assist = createTextAssistCall(configWithText("default::不存在的模型"), {
            request: async () => "回复",
            onFellBack: (model) => recorded.push(model),
            emptyResultError: "空回复",
        });
        expect(assist.model).toBe("c1::chat-a");
        expect(assist.fellBack).toBe(true);
        await assist.callTextModel!("你好");
        expect(recorded).toEqual(["c1::chat-a"]);
    });

    test("无可用文本模型（渠道无 Key）时 callTextModel 为 undefined，由调用方明示+设置入口", () => {
        const config = configWithText("c1::chat-a");
        config.channels = config.channels.map((channel) => ({ ...channel, apiKey: "" }));
        const assist = createTextAssistCall(config, { request: async () => "回复", emptyResultError: "空回复" });
        expect(assist.model).toBe("");
        expect(assist.callTextModel).toBeUndefined();
    });

    test("空回复/占位回复抛显形错误，不当结果返回", async () => {
        const assist = createTextAssistCall(configWithText("c1::chat-a"), {
            request: async () => "无内容",
            emptyResultError: "文本模型没有返回内容",
            emptyPlaceholder: "无内容",
        });
        const state = track(assist.callTextModel!("你好"));
        await Promise.resolve();
        await Promise.resolve();
        expect(state.settled()).toBe(true);
        expect(String((state.error() as Error).message)).toContain("没有返回内容");
    });
});
