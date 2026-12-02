// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import axios from "axios";

import { requestEdit, requestGeneration } from "./image";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";

const REF_DATA_URL = `data:image/png;base64,${Buffer.from("fake-png").toString("base64")}`;
const RESULT_B64 = Buffer.from("result-image").toString("base64");

const platformConfig = (patch: Partial<AiConfig> = {}): AiConfig => ({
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
    ...patch,
});

const reference: ReferenceImage = { id: "ref-1", name: "reference.png", type: "image/png", dataUrl: REF_DATA_URL };

type PostCall = { url: string; body: unknown; headers: Record<string, string> };
let calls: PostCall[] = [];
let postSpy: ReturnType<typeof spyOn> | null = null;

function mockAxiosPost() {
    calls = [];
    postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown, config?: { headers?: Record<string, string> }) => {
        calls.push({ url, body, headers: config?.headers || {} });
        return { data: { data: [{ b64_json: RESULT_B64 }] } };
    });
}

afterEach(() => {
    postSpy?.mockRestore();
    postSpy = null;
});

describe("requestEdit on the platform channel", () => {
    test("posts JSON to /images/generations with the reference in the image field, never /images/edits", async () => {
        mockAxiosPost();
        const images = await requestEdit(platformConfig(), "把背景换成海边", [reference]);
        expect(images).toHaveLength(1);
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe("https://ai.xhcyai.org/v1/images/generations");
        const body = calls[0].body as Record<string, unknown>;
        // 单张参考图也用数组（平台 ImageRequest 的 image 字段契约两者皆收，画布统一数组）。
        expect(body.image).toEqual([REF_DATA_URL]);
        expect(body.response_format).toBe("url");
        expect(body.n).toBe(1);
        expect(body).not.toHaveProperty("output_format");
        expect(body).not.toHaveProperty("quality");
        expect(body).not.toHaveProperty("background");
    });

    test("splits n>1 into sequential n=1 runs with suffixed Idempotency-Key headers", async () => {
        mockAxiosPost();
        const images = await requestEdit(platformConfig({ count: "3" }), "改图", [reference], { clientOperationId: "op-9" });
        expect(images).toHaveLength(3);
        expect(calls).toHaveLength(3);
        calls.forEach((call, index) => {
            expect(call.url).toBe("https://ai.xhcyai.org/v1/images/generations");
            expect((call.body as Record<string, unknown>).n).toBe(1);
            expect((call.body as Record<string, unknown>).image).toEqual([REF_DATA_URL]);
            expect(call.headers["Idempotency-Key"]).toBe(`op-9:${index}`);
        });
    });
});

describe("requestGeneration on the platform channel stays pure text-to-image", () => {
    test("sends no image field without references", async () => {
        mockAxiosPost();
        const images = await requestGeneration(platformConfig(), "一只猫");
        expect(images).toHaveLength(1);
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe("https://ai.xhcyai.org/v1/images/generations");
        expect(calls[0].body as Record<string, unknown>).not.toHaveProperty("image");
    });
});

describe("platform nano-banana size shaping (aspect form)", () => {
    test("requestGeneration sends aspect_ratio + image_size for a preset box and no pixel size", async () => {
        mockAxiosPost();
        const images = await requestGeneration(platformConfig({ size: "1360x2048" }), "一只猫");
        expect(images).toHaveLength(1);
        expect(calls).toHaveLength(1);
        const body = calls[0].body as Record<string, unknown>;
        expect(body.aspect_ratio).toBe("2:3");
        expect(body.image_size).toBe("2K");
        expect(body).not.toHaveProperty("size");
    });

    test("requestGeneration with an auto-tier ratio sends only aspect_ratio", async () => {
        mockAxiosPost();
        await requestGeneration(platformConfig({ size: "1:1" }), "一只猫");
        const body = calls[0].body as Record<string, unknown>;
        expect(body.aspect_ratio).toBe("1:1");
        expect(body).not.toHaveProperty("image_size");
        expect(body).not.toHaveProperty("size");
    });

    test("requestGeneration rejects 9:21 with a readable error before any request is sent", async () => {
        mockAxiosPost();
        await expect(requestGeneration(platformConfig({ size: "864x2016" }), "一只猫")).rejects.toThrow(/平台 nano-banana-2 模型不支持 9:21 比例/);
        expect(calls).toHaveLength(0);
    });

    test("requestEdit carries the aspect fields alongside the reference image", async () => {
        mockAxiosPost();
        await requestEdit(platformConfig({ size: "1360x2048" }), "改图", [reference]);
        expect(calls).toHaveLength(1);
        const body = calls[0].body as Record<string, unknown>;
        expect(body.image).toEqual([REF_DATA_URL]);
        expect(body.aspect_ratio).toBe("2:3");
        expect(body.image_size).toBe("2K");
        expect(body).not.toHaveProperty("size");
    });

    test("gpt-image models on the platform channel keep the pixel size path", async () => {
        mockAxiosPost();
        const config = platformConfig({
            model: "gpt-image-2.5",
            imageModel: "gpt-image-2.5",
            size: "1024x1024",
            channels: [
                {
                    id: "platform",
                    name: "平台",
                    baseUrl: "https://ai.xhcyai.org/v1",
                    apiKey: "sk-test",
                    apiFormat: "openai",
                    models: [{ name: "gpt-image-2.5", capability: "image" }],
                },
            ],
        });
        await requestGeneration(config, "海报");
        const body = calls[0].body as Record<string, unknown>;
        expect(body.size).toBe("1024x1024");
        expect(body).not.toHaveProperty("aspect_ratio");
        expect(body).not.toHaveProperty("image_size");
    });
});

describe("requestEdit on a non-platform channel is untouched", () => {
    test("still posts multipart form data to /images/edits", async () => {
        mockAxiosPost();
        const config = platformConfig({
            channels: [
                {
                    id: "generic",
                    name: "通用",
                    baseUrl: "https://api.example.com/v1",
                    apiKey: "sk-test",
                    apiFormat: "openai",
                    models: [{ name: "nano-banana-2", capability: "image" }],
                },
            ],
        });
        await requestEdit(config, "改图", [reference]);
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe("https://api.example.com/v1/images/edits");
        expect(calls[0].body instanceof FormData).toBe(true);
    });
});
