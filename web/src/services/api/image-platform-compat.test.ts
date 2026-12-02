// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";
import { AxiosError, CanceledError } from "axios";

import { buildPlatformGenerationBody, isNetworkLayerFailure, isPlatformImageChannel, platformAspectParams, platformRequestRuns } from "./image-platform-compat";

describe("isPlatformImageChannel", () => {
    test("matches the exact host with or without path and scheme variants", () => {
        expect(isPlatformImageChannel("https://ai.xhcyai.org")).toBe(true);
        expect(isPlatformImageChannel("https://ai.xhcyai.org/v1")).toBe(true);
        expect(isPlatformImageChannel("  http://ai.xhcyai.org/  ")).toBe(true);
    });

    test("rejects subdomains, lookalike hosts and unparseable values", () => {
        expect(isPlatformImageChannel("https://api.ai.xhcyai.org")).toBe(false);
        expect(isPlatformImageChannel("https://ai.xhcyai.org.evil.com")).toBe(false);
        expect(isPlatformImageChannel("https://api.openai.com/v1")).toBe(false);
        expect(isPlatformImageChannel("ai.xhcyai.org")).toBe(false);
        expect(isPlatformImageChannel("")).toBe(false);
    });
});

describe("buildPlatformGenerationBody", () => {
    test("sends only registered params with n=1 and response_format url", () => {
        const body = buildPlatformGenerationBody({ model: "gpt-image-2.5", prompt: "a cat", size: "1024x1024" });
        expect(body).toEqual({ model: "gpt-image-2.5", prompt: "a cat", n: 1, size: "1024x1024", response_format: "url" });
        expect(body).not.toHaveProperty("output_format");
        expect(body).not.toHaveProperty("quality");
        expect(body).not.toHaveProperty("background");
    });

    test("omits size when not resolved", () => {
        expect(buildPlatformGenerationBody({ model: "m", prompt: "p" })).toEqual({ model: "m", prompt: "p", n: 1, response_format: "url" });
    });

    test("carries reference images in the image field as an array, even a single one", () => {
        const ref = "data:image/png;base64,AAAA";
        const body = buildPlatformGenerationBody({ model: "nano-banana-2", prompt: "edit it", images: [ref] });
        expect(body).toEqual({ model: "nano-banana-2", prompt: "edit it", n: 1, response_format: "url", image: [ref] });
        const two = buildPlatformGenerationBody({ model: "m", prompt: "p", size: "1024x1024", images: [ref, "data:image/jpeg;base64,BBBB"] });
        expect(two.image).toEqual([ref, "data:image/jpeg;base64,BBBB"]);
        expect(two).not.toHaveProperty("output_format");
        expect(two).not.toHaveProperty("quality");
        expect(two).not.toHaveProperty("background");
    });

    test("omits the image field when there are no references, keeping pure text-to-image unchanged", () => {
        expect(buildPlatformGenerationBody({ model: "m", prompt: "p", images: [] })).not.toHaveProperty("image");
        expect(buildPlatformGenerationBody({ model: "m", prompt: "p" })).not.toHaveProperty("image");
    });
});

describe("platform aspect shaping for the nano-banana family", () => {
    test("preset pixel boxes reverse-resolve to aspect_ratio + image_size, with no size field", () => {
        // 1360x2048 是画布预设表里 2K 档 2:3 的框；平台的枚举框里没有它，像素发过去必被拒。
        const body = buildPlatformGenerationBody({ model: "nano-banana-2", prompt: "p", size: "1360x2048", configSize: "1360x2048" });
        expect(body).toEqual({ model: "nano-banana-2", prompt: "p", n: 1, aspect_ratio: "2:3", image_size: "2K", response_format: "url" });
        expect(body).not.toHaveProperty("size");
    });

    test("a bare ratio (auto tier) sends only aspect_ratio", () => {
        const body = buildPlatformGenerationBody({ model: "nano-banana-2", prompt: "p", configSize: "1:1" });
        expect(body).toEqual({ model: "nano-banana-2", prompt: "p", n: 1, aspect_ratio: "1:1", response_format: "url" });
        expect(body).not.toHaveProperty("image_size");
        expect(body).not.toHaveProperty("size");
    });

    test("auto size sends no size fields at all for family models", () => {
        expect(buildPlatformGenerationBody({ model: "nano-banana-2", prompt: "p", configSize: "auto" })).toEqual({ model: "nano-banana-2", prompt: "p", n: 1, response_format: "url" });
        expect(platformAspectParams("nano-banana-2", "auto")).toEqual({});
        expect(platformAspectParams("nano-banana-2", "")).toEqual({});
    });

    test("manual W/H boxes reduce by gcd to a ratio with no tier", () => {
        expect(platformAspectParams("nano-banana-2", "1000x1500")).toEqual({ aspectRatio: "2:3" });
        expect(platformAspectParams("nano-banana-pro", "1024x1024")).toEqual({ aspectRatio: "1:1", imageSize: "1K" });
    });

    test("gemini-2.5-flash-image is in the aspect family (capability table declares it)", () => {
        expect(platformAspectParams("gemini-2.5-flash-image", "1024x1536")).toEqual({ aspectRatio: "2:3", imageSize: "1K" });
        expect(platformAspectParams("gemini-nano-banana-2.1", "1:8")).toEqual({ aspectRatio: "1:8" });
    });

    test("extra ratios are only for nano-banana-2 / gemini-nano-banana-2.1", () => {
        expect(platformAspectParams("nano-banana-2", "1:4")).toEqual({ aspectRatio: "1:4" });
        expect(() => platformAspectParams("nano-banana-pro", "1:4")).toThrow(/不支持 1:4 比例/);
    });

    test("9:21 is rejected with a readable error instead of being silently remapped", () => {
        expect(() => platformAspectParams("nano-banana-2", "9:21")).toThrow("平台 nano-banana-2 模型不支持 9:21 比例，请改用其他比例或模型");
        expect(() => buildPlatformGenerationBody({ model: "nano-banana-2", prompt: "p", configSize: "864x2016" })).toThrow(/不支持 9:21 比例/);
    });

    test("passthrough nano-banana ids stay on the pixel path (exact id set, no prefix matching)", () => {
        expect(platformAspectParams("nano-banana-fast", "1024x1024")).toBeUndefined();
        expect(platformAspectParams("nano-banana", "1024x1024")).toBeUndefined();
        const body = buildPlatformGenerationBody({ model: "nano-banana-fast", prompt: "p", size: "1024x1024" });
        expect(body).toEqual({ model: "nano-banana-fast", prompt: "p", n: 1, size: "1024x1024", response_format: "url" });
    });

    test("reference images ride along with the aspect fields on the edit-shaped body", () => {
        const ref = "data:image/png;base64,AAAA";
        const body = buildPlatformGenerationBody({ model: "nano-banana-2", prompt: "p", configSize: "1360x2048", images: [ref] });
        expect(body).toEqual({ model: "nano-banana-2", prompt: "p", n: 1, aspect_ratio: "2:3", image_size: "2K", response_format: "url", image: [ref] });
    });
});

describe("platformRequestRuns", () => {
    test("splits n into n single-image runs and never drops below one", () => {
        expect(platformRequestRuns(1)).toBe(1);
        expect(platformRequestRuns(4)).toBe(4);
        expect(platformRequestRuns(0)).toBe(1);
    });
});

describe("isNetworkLayerFailure", () => {
    test("axios errors without a response are network-layer failures", () => {
        expect(isNetworkLayerFailure(new AxiosError("Network Error", "ERR_NETWORK"))).toBe(true);
        expect(isNetworkLayerFailure(new AxiosError("no response", undefined))).toBe(true);
    });

    test("axios timeouts never fall back, even without a response", () => {
        expect(isNetworkLayerFailure(new AxiosError("timeout", "ECONNABORTED"))).toBe(false);
        expect(isNetworkLayerFailure(new AxiosError("timeout", "ETIMEDOUT"))).toBe(false);
    });

    test("axios errors with an upstream response are not network-layer failures", () => {
        const error = new AxiosError("bad request", "ERR_BAD_REQUEST", undefined, undefined, { status: 400, data: {}, headers: {}, statusText: "Bad Request", config: {} as never });
        expect(isNetworkLayerFailure(error)).toBe(false);
    });

    test("cancellations never fall back", () => {
        expect(isNetworkLayerFailure(new CanceledError())).toBe(false);
        expect(isNetworkLayerFailure(new DOMException("aborted", "AbortError"))).toBe(false);
    });

    test("fetch network failures count, fetch timeouts and plain errors do not", () => {
        expect(isNetworkLayerFailure(new TypeError("Failed to fetch"))).toBe(true);
        expect(isNetworkLayerFailure(new DOMException("timed out", "TimeoutError"))).toBe(false);
        expect(isNetworkLayerFailure(new Error("boom"))).toBe(false);
        expect(isNetworkLayerFailure("boom")).toBe(false);
    });
});
