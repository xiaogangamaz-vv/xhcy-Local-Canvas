// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import axios, { AxiosError } from "axios";

import { parseImageSeed, requestEdit, requestGeneration, requestLayerDecomposition } from "./image";
import { useAgentStore } from "@/stores/use-agent-store";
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
let fetchSpy: ReturnType<typeof spyOn> | null = null;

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
    fetchSpy?.mockRestore();
    fetchSpy = null;
    useAgentStore.setState({ token: "" });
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

describe("seed / negative prompt channel matrix", () => {
    const genericConfig = (patch: Partial<AiConfig> = {}): AiConfig =>
        platformConfig({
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
            ...patch,
        });

    test("parseImageSeed accepts integers and rejects everything else", () => {
        expect(parseImageSeed("42")).toBe(42);
        expect(parseImageSeed(" -7 ")).toBe(-7);
        expect(parseImageSeed("")).toBeUndefined();
        expect(parseImageSeed(undefined)).toBeUndefined();
        expect(parseImageSeed("1.5")).toBeUndefined();
        expect(parseImageSeed("abc")).toBeUndefined();
    });

    test("platform channel never receives seed / negative_prompt (no such fields in the platform request surface)", async () => {
        mockAxiosPost();
        await requestGeneration(platformConfig({ seed: "42", negativePrompt: "模糊" }), "一只猫");
        const body = calls[0].body as Record<string, unknown>;
        expect(body).not.toHaveProperty("seed");
        expect(body).not.toHaveProperty("negative_prompt");
        await requestEdit(platformConfig({ seed: "42", negativePrompt: "模糊" }), "改图", [reference]);
        const editBody = calls[1].body as Record<string, unknown>;
        expect(editBody).not.toHaveProperty("seed");
        expect(editBody).not.toHaveProperty("negative_prompt");
    });

    test("OpenAI-compatible channel receives seed + negative_prompt on generations when set", async () => {
        mockAxiosPost();
        await requestGeneration(genericConfig({ seed: "42", negativePrompt: "模糊, 水印" }), "一只猫");
        const body = calls[0].body as Record<string, unknown>;
        expect(body.seed).toBe(42);
        expect(body.negative_prompt).toBe("模糊, 水印");
    });

    test("OpenAI-compatible channel omits seed + negative_prompt when unset or invalid", async () => {
        mockAxiosPost();
        await requestGeneration(genericConfig(), "一只猫");
        expect(calls[0].body as Record<string, unknown>).not.toHaveProperty("seed");
        expect(calls[0].body as Record<string, unknown>).not.toHaveProperty("negative_prompt");
        await requestGeneration(genericConfig({ seed: "1.5", negativePrompt: "  " }), "一只猫");
        expect(calls[1].body as Record<string, unknown>).not.toHaveProperty("seed");
        expect(calls[1].body as Record<string, unknown>).not.toHaveProperty("negative_prompt");
    });

    test("OpenAI-compatible edits carry seed + negative_prompt as form fields when set", async () => {
        mockAxiosPost();
        await requestEdit(genericConfig({ seed: "7", negativePrompt: "低质量" }), "改图", [reference]);
        const form = calls[0].body as FormData;
        expect(form.get("seed")).toBe("7");
        expect(form.get("negative_prompt")).toBe("低质量");
    });
});

describe("agent proxy fallback carries the seed / negative prompt matrix", () => {
    const genericConfig = (patch: Partial<AiConfig> = {}): AiConfig =>
        platformConfig({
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
            ...patch,
        });

    // 直连一律网络层失败 + 本地 Agent 已连接 → 请求整体走代理回退，捕获代理请求体。
    function mockNetworkFailureProxy() {
        calls = [];
        postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown, config?: { headers?: Record<string, string> }) => {
            calls.push({ url, body, headers: config?.headers || {} });
            throw new AxiosError("Network Error", "ERR_NETWORK");
        });
        const proxyBodies: Record<string, unknown>[] = [];
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
            proxyBodies.push(JSON.parse(String(init?.body ?? "")) as Record<string, unknown>);
            return new Response(JSON.stringify({ ok: true, images: [REF_DATA_URL] }), { status: 200, headers: { "content-type": "application/json" } });
        });
        useAgentStore.setState({ url: "http://127.0.0.1:17371", token: "test-token" });
        return proxyBodies;
    }

    test("generation resend carries seed + negativePrompt for an OpenAI-compatible channel", async () => {
        const proxyBodies = mockNetworkFailureProxy();
        const images = await requestGeneration(genericConfig({ seed: "42", negativePrompt: "模糊" }), "一只猫");
        expect(images).toHaveLength(1);
        expect(proxyBodies).toHaveLength(1);
        expect(proxyBodies[0].seed).toBe(42);
        expect(proxyBodies[0].negativePrompt).toBe("模糊");
    });

    test("generation resend omits both fields for the platform channel", async () => {
        const proxyBodies = mockNetworkFailureProxy();
        const images = await requestGeneration(platformConfig({ seed: "42", negativePrompt: "模糊" }), "一只猫");
        expect(images).toHaveLength(1);
        expect(proxyBodies).toHaveLength(1);
        expect(proxyBodies[0]).not.toHaveProperty("seed");
        expect(proxyBodies[0]).not.toHaveProperty("negativePrompt");
    });

    test("edit resend carries seed + negativePrompt for an OpenAI-compatible channel", async () => {
        const proxyBodies = mockNetworkFailureProxy();
        const images = await requestEdit(genericConfig({ seed: "7", negativePrompt: "低质量" }), "改图", [reference]);
        expect(images).toHaveLength(1);
        expect(proxyBodies).toHaveLength(1);
        expect(proxyBodies[0].seed).toBe(7);
        expect(proxyBodies[0].negativePrompt).toBe("低质量");
    });

    test("edit resend omits both fields for the platform channel", async () => {
        const proxyBodies = mockNetworkFailureProxy();
        const images = await requestEdit(platformConfig({ seed: "42", negativePrompt: "模糊" }), "改图", [reference]);
        expect(images).toHaveLength(1);
        expect(proxyBodies).toHaveLength(1);
        expect(proxyBodies[0]).not.toHaveProperty("seed");
        expect(proxyBodies[0]).not.toHaveProperty("negativePrompt");
    });
});

describe("platform declared extra params on the direct path (D3 release)", () => {
    const platformModelConfig = (model: string, patch: Partial<AiConfig> = {}): AiConfig =>
        platformConfig({
            model,
            imageModel: model,
            channels: [
                {
                    id: "platform",
                    name: "平台",
                    baseUrl: "https://ai.xhcyai.org/v1",
                    apiKey: "sk-test",
                    apiFormat: "openai",
                    models: [{ name: model, capability: "image" }],
                },
            ],
            ...patch,
        });

    // Observe a promise's settlement without expect().rejects (本机 Bun 对 pending promise 的
    // .rejects 会阻塞事件循环)；与 media-proxy-fallback.test.ts 的 track() 同一模式。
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

    test("gpt-image-2.5 generation releases quality / background / output_format within the declared sets", async () => {
        mockAxiosPost();
        await requestGeneration(platformModelConfig("gpt-image-2.5", { quality: "high", background: "transparent" }), "海报");
        const body = calls[0].body as Record<string, unknown>;
        expect(body.quality).toBe("high");
        expect(body.background).toBe("transparent");
        expect(body.output_format).toBe("png");
    });

    test("extended-value models accept xhigh / max on the platform path", async () => {
        mockAxiosPost();
        await requestGeneration(platformModelConfig("gpt-image-2.6-flare", { quality: "max" }), "海报");
        expect((calls[0].body as Record<string, unknown>).quality).toBe("max");
    });

    test("an out-of-range quality is rejected with a readable error before any request is sent", async () => {
        mockAxiosPost();
        const { state, done } = track(requestGeneration(platformModelConfig("gpt-image-2.5", { quality: "xhigh" }), "海报"));
        await done;
        expect(state.rejected).toBe(true);
        expect(state.error?.message).toMatch(/平台 gpt-image-2\.5 模型不支持 quality=xhigh/);
        expect(calls).toHaveLength(0);
    });

    test("platform edits carry the released params alongside the reference image", async () => {
        mockAxiosPost();
        await requestEdit(platformModelConfig("gpt-image-2.5", { quality: "high" }), "改图", [reference]);
        const body = calls[0].body as Record<string, unknown>;
        expect(body.image).toEqual([REF_DATA_URL]);
        expect(body.quality).toBe("high");
        expect(body.output_format).toBe("png");
    });

    test("seedream-v5.5 keeps quality unsent while output_format is released", async () => {
        mockAxiosPost();
        await requestGeneration(platformModelConfig("seedream-v5.5", { quality: "high" }), "海报");
        const body = calls[0].body as Record<string, unknown>;
        expect(body).not.toHaveProperty("quality");
        expect(body.output_format).toBe("png");
    });

    test("undeclared platform models keep the full strip on generation and edit", async () => {
        mockAxiosPost();
        await requestGeneration(platformConfig({ quality: "high", background: "transparent" }), "一只猫");
        const body = calls[0].body as Record<string, unknown>;
        expect(body).not.toHaveProperty("quality");
        expect(body).not.toHaveProperty("background");
        expect(body).not.toHaveProperty("output_format");
        await requestEdit(platformConfig({ quality: "high", background: "transparent" }), "改图", [reference]);
        const editBody = calls[1].body as Record<string, unknown>;
        expect(editBody).not.toHaveProperty("quality");
        expect(editBody).not.toHaveProperty("background");
        expect(editBody).not.toHaveProperty("output_format");
    });
});

describe("agent proxy fallback carries the extra params matrix", () => {
    const genericConfig = (patch: Partial<AiConfig> = {}): AiConfig =>
        platformConfig({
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
            ...patch,
        });

    function mockNetworkFailureProxy() {
        calls = [];
        postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown, config?: { headers?: Record<string, string> }) => {
            calls.push({ url, body, headers: config?.headers || {} });
            throw new AxiosError("Network Error", "ERR_NETWORK");
        });
        const proxyBodies: Record<string, unknown>[] = [];
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
            proxyBodies.push(JSON.parse(String(init?.body ?? "")) as Record<string, unknown>);
            return new Response(JSON.stringify({ ok: true, images: [REF_DATA_URL] }), { status: 200, headers: { "content-type": "application/json" } });
        });
        useAgentStore.setState({ url: "http://127.0.0.1:17371", token: "test-token" });
        return proxyBodies;
    }

    test("generation resend carries quality + background + outputFormat for an OpenAI-compatible channel", async () => {
        const proxyBodies = mockNetworkFailureProxy();
        const images = await requestGeneration(genericConfig({ quality: "high", background: "transparent" }), "一只猫");
        expect(images).toHaveLength(1);
        expect(proxyBodies).toHaveLength(1);
        expect(proxyBodies[0].quality).toBe("high");
        expect(proxyBodies[0].background).toBe("transparent");
        expect(proxyBodies[0].outputFormat).toBe("png");
    });

    test("generation resend omits all three fields for an undeclared platform model (nano-banana-2)", async () => {
        const proxyBodies = mockNetworkFailureProxy();
        const images = await requestGeneration(platformConfig({ quality: "high", background: "transparent" }), "一只猫");
        expect(images).toHaveLength(1);
        expect(proxyBodies).toHaveLength(1);
        expect(proxyBodies[0]).not.toHaveProperty("quality");
        expect(proxyBodies[0]).not.toHaveProperty("background");
        expect(proxyBodies[0]).not.toHaveProperty("outputFormat");
    });

    test("generation resend releases the declared fields for a declared platform model (gpt-image-2.5)", async () => {
        // 平台直连恒被跨域拒、真实流量全走代理：代理回退必须带与直连成形同一结果的放行字段，
        // 否则声明放行触达不了用户。platformModelConfig 在本文件前面的 describe 里定义，这里按同形内联。
        const proxyBodies = mockNetworkFailureProxy();
        const config = platformConfig({
            model: "gpt-image-2.5",
            imageModel: "gpt-image-2.5",
            quality: "high",
            background: "transparent",
            channels: [
                {
                    id: "platform",
                    name: "平台",
                    baseUrl: "https://ai.xhcyai.org/v1",
                    apiKey: "sk" + "-test",
                    apiFormat: "openai",
                    models: [{ name: "gpt-image-2.5", capability: "image" }],
                },
            ],
        });
        const images = await requestGeneration(config, "海报");
        expect(images).toHaveLength(1);
        expect(proxyBodies).toHaveLength(1);
        expect(proxyBodies[0].quality).toBe("high");
        expect(proxyBodies[0].background).toBe("transparent");
        expect(proxyBodies[0].outputFormat).toBe("png");
    });

    test("edit resend releases the declared fields for a declared platform model and strips undeclared quality for seedream-v5.5", async () => {
        const proxyBodies = mockNetworkFailureProxy();
        const declared = platformConfig({
            model: "gpt-image-2.5",
            imageModel: "gpt-image-2.5",
            quality: "high",
            background: "transparent",
            channels: [
                {
                    id: "platform",
                    name: "平台",
                    baseUrl: "https://ai.xhcyai.org/v1",
                    apiKey: "sk" + "-test",
                    apiFormat: "openai",
                    models: [{ name: "gpt-image-2.5", capability: "image" }],
                },
            ],
        });
        await requestEdit(declared, "改图", [reference]);
        expect(proxyBodies).toHaveLength(1);
        expect(proxyBodies[0].quality).toBe("high");
        expect(proxyBodies[0].background).toBe("transparent");
        expect(proxyBodies[0].outputFormat).toBe("png");
        const seedream = platformConfig({
            model: "seedream-v5.5",
            imageModel: "seedream-v5.5",
            quality: "high",
            background: "transparent",
            channels: [
                {
                    id: "platform",
                    name: "平台",
                    baseUrl: "https://ai.xhcyai.org/v1",
                    apiKey: "sk" + "-test",
                    apiFormat: "openai",
                    models: [{ name: "seedream-v5.5", capability: "image" }],
                },
            ],
        });
        await requestEdit(seedream, "改图", [reference]);
        expect(proxyBodies).toHaveLength(2);
        expect(proxyBodies[1]).not.toHaveProperty("quality");
        expect(proxyBodies[1].background).toBe("transparent");
        expect(proxyBodies[1].outputFormat).toBe("png");
    });

    test("edit resend carries the three fields for an OpenAI-compatible channel", async () => {
        const proxyBodies = mockNetworkFailureProxy();
        const images = await requestEdit(genericConfig({ quality: "medium", background: "transparent" }), "改图", [reference]);
        expect(images).toHaveLength(1);
        expect(proxyBodies).toHaveLength(1);
        expect(proxyBodies[0].quality).toBe("medium");
        expect(proxyBodies[0].background).toBe("transparent");
        expect(proxyBodies[0].outputFormat).toBe("png");
    });
});

describe("per-image derived Idempotency-Key (canvas multi-image dispatch contract)", () => {
    // 画布多图生成在 dispatch 层逐张派生 `${任务键}:${序号}` 后以 count=1 逐张调用本模块。
    // 本模块的义务：把调用方给的键原样带上每次 POST——同任务各张键互不相同、只共享任务前缀，
    // 否则第 2 张起会与第 1 张同键，被平台判为重复计费请求拒绝。
    test("two per-image generation calls carry distinct derived keys sharing the task prefix", async () => {
        mockAxiosPost();
        await requestGeneration(platformConfig(), "一只猫", { clientOperationId: "task-op:0" });
        await requestGeneration(platformConfig(), "一只猫", { clientOperationId: "task-op:1" });
        const keys = calls.map((call) => call.headers["Idempotency-Key"]);
        expect(keys).toEqual(["task-op:0", "task-op:1"]);
        expect(new Set(keys).size).toBe(2);
    });

    test("two per-image edit calls carry distinct derived keys sharing the task prefix", async () => {
        mockAxiosPost();
        await requestEdit(platformConfig(), "改图", [reference], { clientOperationId: "task-op:0" });
        await requestEdit(platformConfig(), "改图", [reference], { clientOperationId: "task-op:1" });
        const keys = calls.map((call) => call.headers["Idempotency-Key"]);
        expect(keys).toEqual(["task-op:0", "task-op:1"]);
        expect(new Set(keys).size).toBe(2);
    });

    test("a single-image task keeps the bare task key on both generation and edit", async () => {
        mockAxiosPost();
        await requestGeneration(platformConfig(), "一只猫", { clientOperationId: "task-op" });
        await requestEdit(platformConfig(), "改图", [reference], { clientOperationId: "task-op" });
        expect(calls.map((call) => call.headers["Idempotency-Key"])).toEqual(["task-op", "task-op"]);
    });

    test("a non-platform whole order stays one POST with the bare key (n carried in the body)", async () => {
        mockAxiosPost();
        const config = platformConfig({
            count: "3",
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
        await requestGeneration(config, "一只猫", { clientOperationId: "task-op" });
        expect(calls).toHaveLength(1);
        expect((calls[0].body as Record<string, unknown>).n).toBe(3);
        expect(calls[0].headers["Idempotency-Key"]).toBe("task-op");
    });

    test("agent proxy resend reuses the same derived key as the failed direct attempt", async () => {
        calls = [];
        postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown, config?: { headers?: Record<string, string> }) => {
            calls.push({ url, body, headers: config?.headers || {} });
            throw new AxiosError("Network Error", "ERR_NETWORK");
        });
        const proxyBodies: Record<string, unknown>[] = [];
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
            proxyBodies.push(JSON.parse(String(init?.body ?? "")) as Record<string, unknown>);
            return new Response(JSON.stringify({ ok: true, images: [REF_DATA_URL] }), { status: 200, headers: { "content-type": "application/json" } });
        });
        useAgentStore.setState({ url: "http://127.0.0.1:17371", token: "test-token" });
        const images = await requestGeneration(platformConfig(), "一只猫", { clientOperationId: "task-op:1" });
        expect(images).toHaveLength(1);
        // 直连那次带的是派生键，代理重发带的是同一个派生键——同一计费请求重试不换键。
        expect(calls).toHaveLength(1);
        expect(calls[0].headers["Idempotency-Key"]).toBe("task-op:1");
        expect(proxyBodies).toHaveLength(1);
        expect(proxyBodies[0].clientOperationId).toBe("task-op:1");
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

describe("extreme ratios + layer decomposition（泳道 E，假端点）", () => {
    function track<T>(promise: Promise<T>) {
        const state = { settled: false, rejected: false, error: null as Error | null, value: undefined as T | undefined };
        const done = promise.then(
            (value) => { state.settled = true; state.value = value; },
            (error: Error) => { state.settled = true; state.rejected = true; state.error = error; },
        );
        return { state, done };
    }

    test("nano-banana-2 极端比例 1:4 放行：aspect_ratio 下发、无像素 size", async () => {
        mockAxiosPost();
        await requestGeneration(platformConfig({ size: "1:4" }), "竖版长图");
        const body = calls[0].body as Record<string, unknown>;
        expect(body.aspect_ratio).toBe("1:4");
        expect(body).not.toHaveProperty("size");
    });

    test("gpt-image 极端比例发送前拦截，零请求", async () => {
        mockAxiosPost();
        const { state, done } = track(requestGeneration(platformConfig({ model: "gpt-image-2.5", imageModel: "gpt-image-2.5", size: "8:1" }), "横版长图"));
        await done;
        expect(state.rejected).toBe(true);
        expect(state.error?.message).toContain("不支持 8:1 极端比例");
        expect(calls).toHaveLength(0);
    });

    test("图层分离假端点：底图+图层解析、请求体契约", async () => {
        calls = [];
        postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown, config?: { headers?: Record<string, string> }) => {
            calls.push({ url, body, headers: config?.headers || {} });
            return { data: { data: [
                { url: "https://cdn.example/base.png", z_index: 0, background: "opaque" },
                { url: "https://cdn.example/cat.png", z_index: 1, name: "猫", background: "transparent" },
            ] } };
        });
        const layers = await requestLayerDecomposition(platformConfig(), REF_DATA_URL, { model: "seedream-v5-flash/layer-decomposition", sizeTier: "1K" });
        expect(layers).toHaveLength(2);
        expect(layers[0].isBase).toBe(true);
        expect(layers[1].name).toBe("猫");
        const body = calls[0].body as Record<string, unknown>;
        expect(body.model).toBe("seedream-v5-flash/layer-decomposition");
        expect(body.image).toEqual([REF_DATA_URL]);
        expect(body.size).toBe("1K");
        expect(body).not.toHaveProperty("background");
    });

    test("非图层模型/非平台渠道发送前拦截，零请求", async () => {
        mockAxiosPost();
        const wrong = track(requestLayerDecomposition(platformConfig(), REF_DATA_URL, { model: "seedream-v5.5" }));
        await wrong.done;
        expect(wrong.state.rejected).toBe(true);
        expect(wrong.state.error?.message).toContain("不在契约内");
        const generic = platformConfig({ channels: [{ id: "generic", name: "通用", baseUrl: "https://api.example.com/v1", apiKey: "test-key", apiFormat: "openai", models: [{ name: "seedream-v5-flash/layer-decomposition", capability: "image" }] }] });
        const offPlatform = track(requestLayerDecomposition(generic, REF_DATA_URL, { model: "seedream-v5-flash/layer-decomposition" }));
        await offPlatform.done;
        expect(offPlatform.state.rejected).toBe(true);
        expect(offPlatform.state.error?.message).toContain("只在平台渠道");
        expect(calls).toHaveLength(0);
    });
});

describe("agent proxy fallback splits n by platform model cap (P0)", () => {
    const modelConfig = (model: string, baseUrl: string, patch: Partial<AiConfig> = {}): AiConfig =>
        platformConfig({
            model,
            imageModel: model,
            channels: [{ id: "c", name: "渠道", baseUrl, apiKey: "sk-test", apiFormat: "openai", models: [{ name: model, capability: "image" }] }],
            ...patch,
        });
    const platformModel = (model: string, patch: Partial<AiConfig> = {}) => modelConfig(model, "https://ai.xhcyai.org/v1", patch);

    // 假端点：直连一律网络层失败，代理按请求 n 返回 n 张，断言拆分请求数与每块形状。
    function mockProxyByN() {
        calls = [];
        postSpy = spyOn(axios, "post").mockImplementation(async (url: string, body: unknown, config?: { headers?: Record<string, string> }) => {
            calls.push({ url, body, headers: config?.headers || {} });
            throw new AxiosError("Network Error", "ERR_NETWORK");
        });
        const proxyBodies: Record<string, unknown>[] = [];
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body ?? "")) as Record<string, unknown>;
            proxyBodies.push(body);
            const count = Number(body.n) || 1;
            return new Response(JSON.stringify({ ok: true, images: Array.from({ length: count }, () => REF_DATA_URL) }), { status: 200, headers: { "content-type": "application/json" } });
        });
        useAgentStore.setState({ url: "http://127.0.0.1:17371", token: "test-token" });
        return proxyBodies;
    }

    test("platform generation count=3 on an n-cap-1 model sends three n=1 proxy requests and merges", async () => {
        const proxyBodies = mockProxyByN();
        const images = await requestGeneration(platformModel("gpt-image-2.5", { count: "3" }), "海报", { clientOperationId: "op-1" });
        expect(images).toHaveLength(3);
        expect(proxyBodies.map((body) => body.n)).toEqual([1, 1, 1]);
        expect(proxyBodies.map((body) => body.clientOperationId)).toEqual(["op-1:0", "op-1:1", "op-1:2"]);
    });

    test("platform edit count=3 no longer silently returns one image", async () => {
        const proxyBodies = mockProxyByN();
        const images = await requestEdit(platformModel("nano-banana-2", { count: "3" }), "改图", [reference]);
        expect(images).toHaveLength(3);
        expect(proxyBodies.map((body) => body.n)).toEqual([1, 1, 1]);
        for (const body of proxyBodies) expect(body.images).toEqual([REF_DATA_URL]);
    });

    test("cap-10 and cap-4 models split only the overflow segment", async () => {
        let proxyBodies = mockProxyByN();
        const grok = await requestGeneration(platformModel("grok-imagine-image-2.0", { count: "15", size: "1024x1024" }), "海报");
        expect(grok).toHaveLength(15);
        expect(proxyBodies.map((body) => body.n)).toEqual([10, 5]);
        fetchSpy?.mockRestore();
        postSpy?.mockRestore();
        proxyBodies = mockProxyByN();
        const ali = await requestGeneration(platformModel("ali-stable-diffusion-xl", { count: "6", size: "1024x1024" }), "海报");
        expect(ali).toHaveLength(6);
        expect(proxyBodies.map((body) => body.n)).toEqual([4, 2]);
    });

    test("non-platform edit keeps a single proxy request with the full n", async () => {
        const proxyBodies = mockProxyByN();
        const images = await requestEdit(modelConfig("nano-banana-2", "https://api.example.com/v1", { count: "3" }), "改图", [reference]);
        expect(images).toHaveLength(3);
        expect(proxyBodies).toHaveLength(1);
        expect(proxyBodies[0].n).toBe(3);
    });

    test("direct platform generation chunks by cap without the proxy", async () => {
        mockAxiosPost();
        const images = await requestGeneration(platformModel("seedream-v5-pro", { count: "12", size: "2880x2880" }), "海报", { clientOperationId: "op-2" });
        // 假端点每请求回 1 张：断言请求形状为 [10, 2] 两块、4K 预设框放行。
        expect(calls.map((call) => (call.body as Record<string, unknown>).n)).toEqual([10, 2]);
        expect(calls.map((call) => (call.body as Record<string, unknown>).size)).toEqual(["2880x2880", "2880x2880"]);
        expect(calls.map((call) => call.headers["Idempotency-Key"])).toEqual(["op-2:0", "op-2:1"]);
        expect(images).toHaveLength(2);
    });
});

describe("fixed-frame platform models pass legal small frames through the generic size gate", () => {
    test("step-1x-medium 256x256 and ali 512x1024 are sent as-is; illegal frames are blocked with the reason", async () => {
        mockAxiosPost();
        const config = (model: string, size: string): AiConfig =>
            platformConfig({ model, imageModel: model, size, channels: [{ id: "platform", name: "平台", baseUrl: "https://ai.xhcyai.org/v1", apiKey: "sk-test", apiFormat: "openai", models: [{ name: model, capability: "image" }] }] });
        await requestGeneration(config("step-1x-medium", "256x256"), "一只猫");
        expect((calls[0].body as Record<string, unknown>).size).toBe("256x256");
        await requestGeneration(config("ali-stable-diffusion-xl", "512x1024"), "一只猫");
        expect((calls[1].body as Record<string, unknown>).size).toBe("512x1024");
        const blocked = requestGeneration(config("wanx-v1", "2048x2048"), "一只猫").then(
            () => null,
            (error: Error) => error,
        );
        expect((await blocked)?.message).toContain("只支持固定尺寸");
        expect(calls).toHaveLength(2);
        const tooLong = requestGeneration(config("wanx-v1", "1024x1024"), "a".repeat(4001)).then(
            () => null,
            (error: Error) => error,
        );
        expect((await tooLong)?.message).toContain("提示词过长");
        expect(calls).toHaveLength(2);
    });
});
