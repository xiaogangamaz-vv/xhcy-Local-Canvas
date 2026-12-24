// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";
import { AxiosError, CanceledError } from "axios";

import { assertPlatformImageSize, buildLayerDecompositionBody, buildPlatformGenerationBody, GROK_IMAGINE_EXACT_SIZES, imageRatioSupport, isExtremeImageRatio, isLayerDecompositionModel, isNetworkLayerFailure, normalizeLayerSizeTier, isPlatformImageChannel, LAYER_DECOMPOSITION_MAX_LAYERS, LAYER_DECOMPOSITION_SIZE_TIERS, parseLayerDecompositionPayload, platformAspectParams, platformDeclaredQualityValues, platformExtraParamFields, platformImageModelNote, platformImageNChunks, platformImageNMax, platformFixedImageSizes, assertPlatformImagePrompt, platformImageSizeIssue, platformRequestRuns, SEEDREAM_V5_FLASH_MAX_LONG_SIDE, SEEDREAM_V5_FLASH_MAX_PIXELS, SEEDREAM_V5_SIZE_TIERS, SEEDREAM_V55_MAX_PIXELS, SEEDREAM_V55_MIN_PIXELS, supportsExtremeImageRatio } from "./image-platform-compat";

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

describe("platform declared extra params (ImageExtraParams, D3)", () => {
    test("gpt-image-2 / 2.5 release quality, background and output_format within the standard value sets", () => {
        for (const model of ["gpt-image-2", "gpt-image-2.5"]) {
            expect(platformExtraParamFields(model, { quality: "high", background: "transparent", outputFormat: "png" })).toEqual({ quality: "high", background: "transparent", output_format: "png" });
            const body = buildPlatformGenerationBody({ model, prompt: "p", size: "1024x1024", quality: "low", background: "opaque", outputFormat: "webp" });
            expect(body).toEqual({ model, prompt: "p", n: 1, size: "1024x1024", response_format: "url", quality: "low", background: "opaque", output_format: "webp" });
        }
    });

    test("sunburst / 2.6 models additionally accept xhigh / max quality; 2.5-flare narrowed to the copy domain", () => {
        // 2026-12-21 文案口径：gpt-image-2.5-flare 质量原文 low/medium/high，xhigh/max 已移除。
        expect(platformExtraParamFields("gpt-image-2.5-flare", { quality: "high" })).toEqual({ quality: "high" });
        expect(() => platformExtraParamFields("gpt-image-2.5-flare", { quality: "xhigh" })).toThrow("平台 gpt-image-2.5-flare 模型不支持 quality=xhigh，请改用其他取值或模型");
        expect(() => platformExtraParamFields("gpt-image-2.5-flare", { quality: "max" })).toThrow(/不支持 quality=max/);
        for (const model of ["gpt-image-2.5-sunburst", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst"]) {
            expect(platformExtraParamFields(model, { quality: "xhigh" })).toEqual({ quality: "xhigh" });
            expect(platformExtraParamFields(model, { quality: "max" })).toEqual({ quality: "max" });
        }
    });

    test("out-of-range values for declared params throw a readable error naming model and value, before sending", () => {
        expect(() => platformExtraParamFields("gpt-image-2.5", { quality: "xhigh" })).toThrow("平台 gpt-image-2.5 模型不支持 quality=xhigh，请改用其他取值或模型");
        expect(() => platformExtraParamFields("gpt-image-2", { quality: "max" })).toThrow(/平台 gpt-image-2 模型不支持 quality=max/);
        expect(() => buildPlatformGenerationBody({ model: "gpt-image-2.5", prompt: "p", quality: "xhigh" })).toThrow(/不支持 quality=xhigh/);
        expect(() => platformExtraParamFields("gpt-image-2.5", { background: "blur" })).toThrow(/平台 gpt-image-2.5 模型不支持 background=blur/);
    });

    test("seedream-v5.5 releases background + output_format only, quality stays unsent, webp is out of range", () => {
        expect(platformExtraParamFields("seedream-v5.5", { quality: "high", background: "transparent", outputFormat: "jpeg" })).toEqual({ background: "transparent", output_format: "jpeg" });
        expect(platformExtraParamFields("seedream-v5.5", { outputFormat: "png" })).toEqual({ output_format: "png" });
        expect(() => platformExtraParamFields("seedream-v5.5", { outputFormat: "webp" })).toThrow("平台 seedream-v5.5 模型不支持 output_format=webp，请改用其他取值或模型");
    });

    test("undeclared platform models keep the full strip even when values are set", () => {
        for (const model of ["nano-banana-2", "nano-banana-pro", "gemini-nano-banana-2.1", "gemini-2.5-flash-image", "nano-banana-fast", "seedream-v5-flash", "seedream-v5-pro", "gpt-image-2-vip"]) {
            expect(platformExtraParamFields(model, { quality: "high", background: "transparent", outputFormat: "png" })).toEqual({});
            const body = buildPlatformGenerationBody({ model, prompt: "p", size: "1024x1024", quality: "high", background: "transparent", outputFormat: "png" });
            expect(body).not.toHaveProperty("quality");
            expect(body).not.toHaveProperty("background");
            expect(body).not.toHaveProperty("output_format");
        }
    });

    test("unset values are never filled with defaults", () => {
        expect(platformExtraParamFields("gpt-image-2.5", {})).toEqual({});
        expect(buildPlatformGenerationBody({ model: "gpt-image-2.5", prompt: "p", size: "1024x1024" })).not.toHaveProperty("output_format");
    });

    test("platformDeclaredQualityValues mirrors the declaration table for panel gating", () => {
        expect(platformDeclaredQualityValues("gpt-image-2")).toEqual(["low", "medium", "high"]);
        expect(platformDeclaredQualityValues("gpt-image-2.5")).toEqual(["low", "medium", "high"]);
        expect(platformDeclaredQualityValues("gpt-image-2.6-sunburst")).toEqual(["low", "medium", "high", "xhigh", "max"]);
        expect(platformDeclaredQualityValues("gpt-image-2.5-flare")).toEqual(["low", "medium", "high"]);
        expect(platformDeclaredQualityValues("gpt-image-2-vip")).toEqual([]);
        expect(platformDeclaredQualityValues("gemini-nano-banana-3")).toEqual([]);
        expect(platformDeclaredQualityValues("grok-imagine-image-2.0")).toEqual(["low", "medium", "high"]);
        expect(platformDeclaredQualityValues("seedream-v5-flash")).toEqual([]);
        expect(platformDeclaredQualityValues("seedream-v5-pro")).toEqual([]);
        expect(platformDeclaredQualityValues("seedream-v5.5")).toEqual([]);
        expect(platformDeclaredQualityValues("nano-banana-2")).toEqual([]);
        expect(platformDeclaredQualityValues("nano-banana-fast")).toEqual([]);
    });
});

describe("platform extra param declarations reconciliation fixture （双份必对账）", () => {
    // 双份必对账：本 fixture 与 canvas-agent/src/agent/image-proxy.test.ts 内的同名 fixture 逐项一致，
    // 内容以本文件上方声明表（PLATFORM_EXTRA_PARAM_DECLARATIONS）为准抄录；任一侧声明表改动而另一侧
    // 没跟，对应侧的对账测试即红。agent 侧同一 fixture 验的是代理解析/组装行为，本侧验直连整形行为。
    const PLATFORM_EXTRA_PARAM_FIXTURE: Record<string, { quality?: string[]; background?: string[]; outputFormats?: string[] }> = {
        "gpt-image-2": { quality: ["auto", "low", "medium", "high"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "gpt-image-2.5": { quality: ["auto", "low", "medium", "high"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "gpt-image-2.5-flare": { quality: ["auto", "low", "medium", "high"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "grok-imagine-image-2.0": { quality: ["auto", "low", "medium", "high"] },
        "gpt-image-2.5-sunburst": { quality: ["auto", "low", "medium", "high", "xhigh", "max"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "gpt-image-2.6-flare": { quality: ["auto", "low", "medium", "high", "xhigh", "max"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "gpt-image-2.6-sunburst": { quality: ["auto", "low", "medium", "high", "xhigh", "max"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "seedream-v5.5": { background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg"] },
        "gemini-nano-banana-3": { background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg"] },
    };
    const QUALITY_UNION = ["auto", "low", "medium", "high", "xhigh", "max"];
    const BACKGROUND_UNION = ["auto", "opaque", "transparent"];
    const FORMAT_UNION = ["png", "jpeg", "webp"];

    test("every declared value is released and every out-of-domain value follows the fixture", () => {
        for (const [model, declared] of Object.entries(PLATFORM_EXTRA_PARAM_FIXTURE)) {
            const fields = [
                { input: "quality" as const, output: "quality", union: QUALITY_UNION, domain: declared.quality },
                { input: "background" as const, output: "background", union: BACKGROUND_UNION, domain: declared.background },
                { input: "outputFormat" as const, output: "output_format", union: FORMAT_UNION, domain: declared.outputFormats },
            ];
            for (const field of fields) {
                for (const value of field.domain || []) {
                    expect(platformExtraParamFields(model, { [field.input]: value })).toEqual({ [field.output]: value });
                }
                for (const value of field.union.filter((item) => !(field.domain || []).includes(item))) {
                    if (field.domain) {
                        // 已声明字段的值越界：明确报错点名模型与取值。
                        expect(() => platformExtraParamFields(model, { [field.input]: value })).toThrow(`平台 ${model} 模型不支持 ${field.output}=${value}，请改用其他取值或模型`);
                    } else {
                        // 未声明字段：静默剥离。
                        expect(platformExtraParamFields(model, { [field.input]: value })).toEqual({});
                    }
                }
            }
        }
    });

    test("models outside the fixture keep the full strip", () => {
        for (const model of ["nano-banana-2", "nano-banana-pro", "nano-banana-fast", "gpt-image-2-vip", "seedream-v5-flash", "seedream-v5-pro", "unknown-model"]) {
            expect(PLATFORM_EXTRA_PARAM_FIXTURE[model]).toBeUndefined();
            expect(platformExtraParamFields(model, { quality: "high", background: "transparent", outputFormat: "png" })).toEqual({});
        }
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

describe("extreme ratio matrix（泳道 E）", () => {
    const platform = "https://ai.xhcyai.org/v1";
    test("平台 nano-banana-2 / gemini-nano-banana-2.1 / NB3（自定义比例）放行四档极端比例", () => {
        for (const ratio of ["1:4", "4:1", "1:8", "8:1"]) {
            expect(isExtremeImageRatio(ratio)).toBe(true);
            expect(imageRatioSupport({ model: "nano-banana-2", baseUrl: platform, ratio }).supported).toBe(true);
            expect(imageRatioSupport({ model: "gemini-nano-banana-2.1", baseUrl: platform, ratio }).supported).toBe(true);
            expect(imageRatioSupport({ model: "nano-banana-pro", baseUrl: platform, ratio }).supported).toBe(false);
            expect(imageRatioSupport({ model: "gemini-nano-banana-3", baseUrl: platform, ratio }).supported).toBe(true);
            expect(imageRatioSupport({ model: "gpt-image-2.5", baseUrl: platform, ratio }).supported).toBe(false);
            expect(imageRatioSupport({ model: "seedream-v5.5", baseUrl: platform, ratio }).supported).toBe(false);
        }
    });
    test("Gemini 直连放行、其余渠道无契约拦截、非极端比例不受影响", () => {
        expect(supportsExtremeImageRatio({ model: "gemini-x", baseUrl: "https://generativelanguage.googleapis.com", apiFormat: "gemini" })).toBe(true);
        const blocked = imageRatioSupport({ model: "gpt-image-2", baseUrl: "https://api.openai.com/v1", ratio: "1:4" });
        expect(blocked.supported).toBe(false);
        if (!blocked.supported) expect(blocked.message).toContain("nano-banana-2");
        expect(imageRatioSupport({ model: "gpt-image-2", baseUrl: "https://api.openai.com/v1", ratio: "21:9" }).supported).toBe(true);
        expect(isExtremeImageRatio("9:21")).toBe(false);
    });
});

describe("layer decomposition contract（泳道 E）", () => {
    test("size 档位与层数上限登记（出处：广场文案 auto/1K/1.5K/2K、最多 16 层；无公开图像规格接口）", () => {
        expect([...LAYER_DECOMPOSITION_SIZE_TIERS]).toEqual(["auto", "1K", "1.5K", "2K"]);
        expect(LAYER_DECOMPOSITION_MAX_LAYERS).toBe(16);
        for (const tier of ["1K", "1.5K", "2K"] as const) {
            expect(buildLayerDecompositionBody({ model: "seedream-v5-flash/layer-decomposition", image: "u", sizeTier: tier }).size).toBe(tier);
        }
        expect(() => buildLayerDecompositionBody({ model: "seedream-v5-flash/layer-decomposition", image: "u", sizeTier: "4K" as never })).toThrow("size 只支持");
    });
    test("模型 id 判定与请求体：不发 background/layer_decomposition/options", () => {
        expect(isLayerDecompositionModel("seedream-v5-flash/layer-decomposition")).toBe(true);
        expect(isLayerDecompositionModel("seedream-v5.5")).toBe(false);
        const body = buildLayerDecompositionBody({ model: "seedream-v5-pro/layer-decomposition", image: "data:image/png;base64,x", sizeTier: "2K" });
        expect(body).toMatchObject({ model: "seedream-v5-pro/layer-decomposition", n: 1, size: "2K", response_format: "url", image: ["data:image/png;base64,x"] });
        expect(body).not.toHaveProperty("background");
        expect(body).not.toHaveProperty("layer_decomposition");
        expect(body).not.toHaveProperty("layer_decomposition_options");
        expect(buildLayerDecompositionBody({ model: "seedream-v5-flash/layer-decomposition", image: "u" })).not.toHaveProperty("size");
        expect(normalizeLayerSizeTier("1.5K")).toBe("1.5K");
        expect(normalizeLayerSizeTier("")).toBe("auto");
        expect(normalizeLayerSizeTier(undefined)).toBe("auto");
        expect(normalizeLayerSizeTier("4K")).toBe("auto");
        expect(() => buildLayerDecompositionBody({ model: "seedream-v5.5", image: "u" })).toThrow("不在契约内");
    });
    test("响应解析：z_index 排序、底图标记、元数据保留", () => {
        const layers = parseLayerDecompositionPayload({
            data: [
                { url: "https://x/layer2.png", z_index: 2, name: "文字", bounding_box: { absolute: [1, 2, 3, 4], normalized: [10, 20, 30, 40] }, background: "transparent" },
                { url: "https://x/base.png", z_index: 0, background: "opaque" },
                { b64_json: "aGVsbG8=", z_index: 1, name: "主体" },
            ],
        });
        expect(layers.map((layer) => layer.zIndex)).toEqual([0, 1, 2]);
        expect(layers[0].isBase).toBe(true);
        expect(layers[1].source).toBe("data:image/png;base64,aGVsbG8=");
        expect(layers[2].boundingBox?.absolute).toEqual([1, 2, 3, 4]);
    });
    test("单图/空响应不冒充分离成功", () => {
        expect(() => parseLayerDecompositionPayload({ data: [{ url: "https://x/only.png", z_index: 0 }] })).toThrow("未做分离落点");
        expect(() => parseLayerDecompositionPayload({ data: [] })).toThrow("未做分离落点");
        expect(() => parseLayerDecompositionPayload({ code: 400, msg: "param_not_supported" })).toThrow("param_not_supported");
    });
});

describe("P1 泳道 B 图像侧声明（2026-12-21 文案口径，未核实）", () => {
    test("gemini-nano-banana-3：后端声明跟上（background/output_format 真下发、自定义比例放行）", () => {
        expect(platformAspectParams("gemini-nano-banana-3", "1360x2048")).toEqual({ aspectRatio: "2:3", imageSize: "2K" });
        expect(platformAspectParams("gemini-nano-banana-3", "auto")).toEqual({});
        // 自定义比例（含极端四档）后端声明放行，不套家族枚举。
        expect(platformAspectParams("gemini-nano-banana-3", "1:4")).toEqual({ aspectRatio: "1:4" });
        expect(platformAspectParams("gemini-nano-banana-3", "7:5")).toEqual({ aspectRatio: "7:5" });
        const body = buildPlatformGenerationBody({ model: "gemini-nano-banana-3", prompt: "p", size: "1360x2048", configSize: "1360x2048", quality: "high", background: "transparent", outputFormat: "png" });
        expect(body).toEqual({ model: "gemini-nano-banana-3", prompt: "p", n: 1, aspect_ratio: "2:3", image_size: "2K", response_format: "url", background: "transparent", output_format: "png" });
        expect(body).not.toHaveProperty("size");
        expect(body).not.toHaveProperty("quality");
        // output_format 值域 png/jpeg，webp 越界报错；8K/mask/思考/分层入口未接明示、透明真调用未验保留。
        expect(() => platformExtraParamFields("gemini-nano-banana-3", { outputFormat: "webp" })).toThrow(/不支持 output_format=webp/);
        const note = platformImageModelNote("gemini-nano-banana-3");
        expect(note?.key).toBe("settingsPanels.image.modelNotes.geminiNanoBanana3");
        expect(note?.defaultText).toContain("真下发");
        expect(note?.defaultText).toContain("入口未接");
        expect(note?.defaultText).toContain("真调用未验");
        expect(note?.defaultText).not.toContain("未声明");
    });

    test("grok-imagine-image-2.0：quality 四档放行、background/output_format 剥离、精确分辨率五组约束", () => {
        expect([...GROK_IMAGINE_EXACT_SIZES]).toEqual(["1024x1024", "1536x1024", "1024x1536", "1280x720", "720x1280"]);
        expect(platformExtraParamFields("grok-imagine-image-2.0", { quality: "high", background: "transparent", outputFormat: "png" })).toEqual({ quality: "high" });
        expect(() => platformExtraParamFields("grok-imagine-image-2.0", { quality: "xhigh" })).toThrow(/不支持 quality=xhigh/);
        for (const size of GROK_IMAGINE_EXACT_SIZES) {
            expect(buildPlatformGenerationBody({ model: "grok-imagine-image-2.0", prompt: "p", size })).toMatchObject({ size });
        }
        expect(() => buildPlatformGenerationBody({ model: "grok-imagine-image-2.0", prompt: "p", size: "2048x2048" })).toThrow(/只支持精确分辨率/);
        expect(() => assertPlatformImageSize("grok-imagine-image-2.0", "1024x768")).toThrow(/当前 size=1024x768/);
        // auto 不拦截、由平台默认。
        expect(buildPlatformGenerationBody({ model: "grok-imagine-image-2.0", prompt: "p" })).not.toHaveProperty("size");
        expect(platformImageModelNote("grok-imagine-image-2.0")?.defaultText).toContain("参考图上限文案未给");
    });

    test("seedream-v5-flash 档位拦截 4K；seedream-v5-pro 登记长边 ≤4096、4K 预设框放行", () => {
        expect([...SEEDREAM_V5_SIZE_TIERS]).toEqual(["1K", "1.5K", "2K"]);
        for (const model of ["seedream-v5-flash", "seedream-v5-pro"]) {
            expect(buildPlatformGenerationBody({ model, prompt: "p", size: "2048x2048", quality: "high", background: "transparent", outputFormat: "png" })).toEqual({ model, prompt: "p", n: 1, size: "2048x2048", response_format: "url" });
            expect(platformImageModelNote(model)?.defaultText).toContain("最多 10 张");
        }
        expect(() => buildPlatformGenerationBody({ model: "seedream-v5-flash", prompt: "p", size: "2880x2880" })).toThrow(/分辨率档位为 1K \/ 1\.5K \/ 2K/);
        // pro：4K 预设框全放行（长边 ≤3840 在登记 4096 内），手动框超登记上限才拦。
        for (const size of ["2880x2880", "3840x2160", "2160x3840", "4096x4096"]) {
            expect(platformImageSizeIssue("seedream-v5-pro", size)).toBeUndefined();
        }
        expect(buildPlatformGenerationBody({ model: "seedream-v5-pro", prompt: "p", size: "2880x2880" })).toMatchObject({ size: "2880x2880" });
        expect(() => assertPlatformImageSize("seedream-v5-pro", "4097x1024")).toThrow(/长边 ≤4096/);
        expect(platformImageModelNote("seedream-v5-pro")?.defaultText).toContain("4K 档已放行");
        // 手动像素框在长边/总像素上限内不拦截。
        expect(() => assertPlatformImageSize("seedream-v5-flash", "1600x1600")).not.toThrow();
    });

    test("seedream-v5.5：总像素下限 921,600 预检，1K 的 3:4/4:3 必报组合发送前拦截", () => {
        expect(SEEDREAM_V55_MIN_PIXELS).toBe(921600);
        expect(SEEDREAM_V55_MAX_PIXELS).toBe(8294400);
        // 漏网组合：1K 3:4 / 4:3 预设框 786,432 像素，低于下限。
        for (const size of ["768x1024", "1024x768"]) {
            expect(() => assertPlatformImageSize("seedream-v5.5", size)).toThrow(/seedream-v5\.5.*低于总像素下限 921,600.*改选 2K/);
            expect(() => buildPlatformGenerationBody({ model: "seedream-v5.5", prompt: "p", size })).toThrow(/低于总像素下限/);
            expect(platformImageSizeIssue("seedream-v5.5", size)).toContain(size);
        }
        // 手动 W/H 同拦；边界值放行（960x960=921,600 下限、2880x2880=8,294,400 上限）。
        expect(() => assertPlatformImageSize("seedream-v5.5", "800x1000")).toThrow(/低于总像素下限/);
        expect(() => assertPlatformImageSize("seedream-v5.5", "3840x3840")).toThrow(/超过总像素上限 8,294,400/);
        for (const size of ["960x960", "2880x2880", "1024x1024", "1536x2048", "2048x1536"]) {
            expect(() => assertPlatformImageSize("seedream-v5.5", size)).not.toThrow();
            expect(platformImageSizeIssue("seedream-v5.5", size)).toBeUndefined();
        }
        // auto / 比例串不拦截；其他模型同尺寸不误拦。
        expect(platformImageSizeIssue("seedream-v5.5", "auto")).toBeUndefined();
        expect(platformImageSizeIssue("seedream-v5.5", "3:4")).toBeUndefined();
        expect(() => assertPlatformImageSize("gpt-image-2.5", "768x1024")).not.toThrow();
    });

    test("seedream-v5-flash：长边 ≤2048 预检，2K 的 21:9/9:21 漏网组合发送前拦截", () => {
        expect(SEEDREAM_V5_FLASH_MAX_LONG_SIDE).toBe(2048);
        expect(SEEDREAM_V5_FLASH_MAX_PIXELS).toBe(4194304);
        for (const size of ["2688x1152", "1152x2688"]) {
            expect(() => assertPlatformImageSize("seedream-v5-flash", size)).toThrow(/seedream-v5-flash.*长边 ≤2048.*2K 的 21:9 \/ 9:21 不可用/);
            expect(() => buildPlatformGenerationBody({ model: "seedream-v5-flash", prompt: "p", size })).toThrow(/超出上限/);
        }
        // 手动 W/H 同拦；边界与正常组合放行（2048x2048 恰为上限、2K 其余预设、1K 21:9）。
        expect(() => assertPlatformImageSize("seedream-v5-flash", "2049x1024")).toThrow(/超出上限/);
        for (const size of ["2048x2048", "2048x1536", "1536x2048", "2016x864", "864x2016", "1024x1024"]) {
            expect(() => assertPlatformImageSize("seedream-v5-flash", size)).not.toThrow();
            expect(platformImageSizeIssue("seedream-v5-flash", size)).toBeUndefined();
        }
        // pro 不套 flash 长边上限；auto 不拦截。
        expect(() => assertPlatformImageSize("seedream-v5-pro", "2688x1152")).not.toThrow();
        expect(platformImageSizeIssue("seedream-v5-flash", "auto")).toBeUndefined();
    });

    test("gpt-image-2-vip：后端登记表无 extra_params，三项全不发（恒发 output_format 必 400）", () => {
        expect(platformExtraParamFields("gpt-image-2-vip", { quality: "high", background: "transparent", outputFormat: "png" })).toEqual({});
        const body = buildPlatformGenerationBody({ model: "gpt-image-2-vip", prompt: "p", size: "1024x1024", quality: "high", background: "transparent", outputFormat: "png" });
        expect(body).toEqual({ model: "gpt-image-2-vip", prompt: "p", n: 1, size: "1024x1024", response_format: "url" });
        expect(platformImageModelNote("gpt-image-2-vip")?.defaultText).toContain("未声明");
        expect(platformImageModelNote("gpt-image-2")).toBeUndefined();
    });

    test("n 上限拆分：上限 1 全拆、上限 4/10 超段拆、未登记按 1", () => {
        // 双份必对账：本 fixture 与 canvas-agent image-proxy.test.ts 同名 fixture 逐项一致。
        const PLATFORM_IMAGE_N_MAX_FIXTURE: Record<string, number> = {
            "grok-imagine-image-2.0": 10,
            "seedream-v5-pro": 10,
            "seedream-v5-flash": 10,
            "ali-stable-diffusion-xl": 4,
            "ali-stable-diffusion-v1.5": 4,
            "wanx-v1": 4,
        };
        for (const [model, max] of Object.entries(PLATFORM_IMAGE_N_MAX_FIXTURE)) expect(platformImageNMax(model)).toBe(max);
        for (const model of ["gpt-image-2", "gpt-image-2-vip", "nano-banana-2", "gemini-nano-banana-3", "seedream-v5.5", "step-1x-medium", "unknown-model"]) {
            expect(platformImageNMax(model)).toBe(1);
        }
        expect(platformImageNChunks("gpt-image-2.5", 3)).toEqual([1, 1, 1]);
        expect(platformImageNChunks("gpt-image-2.5", 15)).toHaveLength(15);
        expect(platformImageNChunks("grok-imagine-image-2.0", 15)).toEqual([10, 5]);
        expect(platformImageNChunks("seedream-v5-pro", 10)).toEqual([10]);
        expect(platformImageNChunks("ali-stable-diffusion-xl", 15)).toEqual([4, 4, 4, 3]);
        expect(platformImageNChunks("wanx-v1", 4)).toEqual([4]);
        expect(platformImageNChunks("nano-banana-2", 1)).toEqual([1]);
        // 请求体 n 超上限发送前抛错，不整单硬发。
        expect(buildPlatformGenerationBody({ model: "grok-imagine-image-2.0", prompt: "p", size: "1024x1024", n: 10 }).n).toBe(10);
        expect(() => buildPlatformGenerationBody({ model: "grok-imagine-image-2.0", prompt: "p", size: "1024x1024", n: 11 })).toThrow(/单次 n 上限为 10/);
        expect(() => buildPlatformGenerationBody({ model: "nano-banana-2", prompt: "p", n: 2 })).toThrow(/单次 n 上限为 1/);
    });

    test("固定框四模型：合法框直选表、非法框预检中文原因、提示词 4000 字节预检", () => {
        expect(platformFixedImageSizes("ali-stable-diffusion-xl")).toEqual(["512x1024", "1024x768", "1024x1024", "576x1024", "1024x576"]);
        expect(platformFixedImageSizes("ali-stable-diffusion-v1.5")).toEqual(["512x1024", "1024x768", "1024x1024", "576x1024", "1024x576"]);
        expect(platformFixedImageSizes("wanx-v1")).toEqual(["1024x1024", "720x1280", "1280x720"]);
        expect(platformFixedImageSizes("step-1x-medium")).toEqual(["256x256", "512x512", "768x768", "1024x1024", "1280x800", "800x1280"]);
        expect(platformFixedImageSizes("gpt-image-2")).toBeUndefined();
        for (const model of ["ali-stable-diffusion-xl", "ali-stable-diffusion-v1.5", "wanx-v1", "step-1x-medium"]) {
            for (const size of platformFixedImageSizes(model)!) {
                expect(platformImageSizeIssue(model, size)).toBeUndefined();
                expect(buildPlatformGenerationBody({ model, prompt: "p", size })).toMatchObject({ size });
            }
            expect(platformImageSizeIssue(model, "auto")).toBeUndefined();
            expect(platformImageSizeIssue(model, "2048x2048")).toContain("只支持固定尺寸");
            expect(() => buildPlatformGenerationBody({ model, prompt: "p", size: "2048x2048" })).toThrow(/不在合法框内/);
            expect(platformImageModelNote(model)?.key).toBe("settingsPanels.image.modelNotes.fixedFrame");
            // 提示词按 UTF-8 字节计：4000 字节放行、4001 拦截；中文 1334 字=4002 字节拦截。
            expect(() => assertPlatformImagePrompt(model, "a".repeat(4000))).not.toThrow();
            expect(() => assertPlatformImagePrompt(model, "a".repeat(4001))).toThrow(/提示词过长.*4,001 字节.*上限 4,000 字节/);
            expect(() => assertPlatformImagePrompt(model, "猫".repeat(1334))).toThrow(/提示词过长/);
            expect(() => buildPlatformGenerationBody({ model, prompt: "a".repeat(4001), size: "1024x1024" })).toThrow(/提示词过长/);
        }
        // 非固定框模型不受提示词上限约束。
        expect(() => assertPlatformImagePrompt("gpt-image-2", "a".repeat(9000))).not.toThrow();
    });
});
