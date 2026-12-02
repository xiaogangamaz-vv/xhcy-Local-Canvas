// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";
import { AxiosError, CanceledError } from "axios";

import { buildPlatformGenerationBody, isNetworkLayerFailure, isPlatformImageChannel, platformRequestRuns } from "./image-platform-compat";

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
        const body = buildPlatformGenerationBody({ model: "nano-banana-2", prompt: "a cat", size: "1024x1024" });
        expect(body).toEqual({ model: "nano-banana-2", prompt: "a cat", n: 1, size: "1024x1024", response_format: "url" });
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
