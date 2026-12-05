// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import {
    buildErasePrompt,
    buildEraseRequest,
    buildOutpaintPrompt,
    buildOutpaintRequest,
    buildRemoveBackgroundPrompt,
    buildRemoveBackgroundRequest,
    parseOutpaintRatio,
    resolveOutpaintGeometry,
    resolveRemoveBackgroundRoute,
    toImageToolReference,
    IMAGE_TOOL_MASK_MARK_COLOR,
    type ImageToolSource,
} from "./image-tools";

const source: ImageToolSource = { dataUrl: "data:image/png;base64,AAAA", name: "photo.png", storageKey: "img-1" };

describe("toImageToolReference", () => {
    test("passes dataUrl/storageKey through and fills defaults", () => {
        const ref = toImageToolReference({ dataUrl: "data:image/jpeg;base64,BB" }, "fallback.png");
        expect(ref.dataUrl).toBe("data:image/jpeg;base64,BB");
        expect(ref.name).toBe("fallback.png");
        expect(ref.type).toBe("image/png");
        expect(ref.storageKey).toBeUndefined();
        expect(typeof ref.id).toBe("string");
        expect(ref.id.length).toBeGreaterThan(0);
    });

    test("keeps explicit name/type/storageKey", () => {
        const ref = toImageToolReference(source, "fallback.png");
        expect(ref.name).toBe("photo.png");
        expect(ref.storageKey).toBe("img-1");
    });
});

describe("resolveRemoveBackgroundRoute", () => {
    test("platform channel without a model keeps the conservative white-background route", () => {
        const route = resolveRemoveBackgroundRoute({ baseUrl: "https://ai.xhcyai.org/v1", apiFormat: "openai-compat" });
        expect(route).toEqual({ mode: "prompt-only", transparentParamForwarded: false, reason: "platform-channel" });
    });

    test("platform models that declare background forward transparent (batch-2 declaration release)", () => {
        for (const model of ["gpt-image-2", "gpt-image-2.5", "gpt-image-2.5-flare", "gpt-image-2.5-sunburst", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst", "seedream-v5.5"]) {
            const route = resolveRemoveBackgroundRoute({ baseUrl: "https://ai.xhcyai.org/v1", apiFormat: "openai-compat", model });
            expect(route).toEqual({ mode: "native-transparent", transparentParamForwarded: true, reason: "platform-channel" });
        }
    });

    test("platform models without a background declaration stay prompt-only", () => {
        for (const model of ["nano-banana-2", "nano-banana-pro", "nano-banana-fast", "gemini-2.5-flash-image"]) {
            const route = resolveRemoveBackgroundRoute({ baseUrl: "https://ai.xhcyai.org/v1", apiFormat: "openai-compat", model });
            expect(route).toEqual({ mode: "prompt-only", transparentParamForwarded: false, reason: "platform-channel" });
        }
    });

    test("platform subdomains do not count as the platform channel", () => {
        const route = resolveRemoveBackgroundRoute({ baseUrl: "https://sub.ai.xhcyai.org/v1", apiFormat: "openai-compat" });
        expect(route.mode).toBe("native-transparent");
        expect(route.reason).toBe("openai-channel");
    });

    test("gemini channel never sends background -> prompt-only", () => {
        const route = resolveRemoveBackgroundRoute({ baseUrl: "https://example.com/v1", apiFormat: "gemini" });
        expect(route).toEqual({ mode: "prompt-only", transparentParamForwarded: false, reason: "gemini-channel" });
    });

    test("openai-compatible channel forwards background=transparent", () => {
        const route = resolveRemoveBackgroundRoute({ baseUrl: "https://api.openai.com/v1", apiFormat: "openai" });
        expect(route).toEqual({ mode: "native-transparent", transparentParamForwarded: true, reason: "openai-channel" });
    });

    test("plugin script wins over the platform shaping, mirroring requestEdit order", () => {
        const route = resolveRemoveBackgroundRoute({ baseUrl: "https://ai.xhcyai.org/v1", apiFormat: "openai-compat", hasScript: true });
        expect(route).toEqual({ mode: "native-transparent", transparentParamForwarded: true, reason: "plugin-script" });
    });
});

describe("buildRemoveBackgroundRequest", () => {
    test("native route asks for real transparency and declares background=transparent", () => {
        const request = buildRemoveBackgroundRequest(source, { baseUrl: "https://api.openai.com/v1", apiFormat: "openai" });
        expect(request.route.mode).toBe("native-transparent");
        expect(request.prompt).toContain("完全透明");
        expect(request.prompt).not.toContain("纯白色");
        expect(request.references).toHaveLength(1);
        expect(request.references[0].dataUrl).toBe(source.dataUrl);
        expect(request.references[0].storageKey).toBe("img-1");
        expect(request.configOverrides.background).toBe("transparent");
        expect(request.configOverrides.count).toBe("1");
        expect(request.configOverrides.size).toBe("auto");
    });

    test("prompt-only route honestly asks for a white background, not transparency", () => {
        const request = buildRemoveBackgroundRequest(source, { baseUrl: "https://ai.xhcyai.org/v1" });
        expect(request.route.mode).toBe("prompt-only");
        expect(request.prompt).toContain("纯白色");
        expect(request.prompt).toContain("不是透明图");
        // 覆盖照常声明，是否生效由 image.ts 的整形规则决定，本层不绕过。
        expect(request.configOverrides.background).toBe("transparent");
    });

    test("platform channel with a background-declaring model asks for real transparency", () => {
        const request = buildRemoveBackgroundRequest(source, { baseUrl: "https://ai.xhcyai.org/v1", model: "gpt-image-2.5" });
        expect(request.route).toEqual({ mode: "native-transparent", transparentParamForwarded: true, reason: "platform-channel" });
        expect(request.prompt).toContain("完全透明");
        expect(request.prompt).not.toContain("纯白色");
        expect(request.configOverrides.background).toBe("transparent");
    });

    test("platform channel with an undeclared model still asks for a white background", () => {
        const request = buildRemoveBackgroundRequest(source, { baseUrl: "https://ai.xhcyai.org/v1", model: "nano-banana-2" });
        expect(request.route.mode).toBe("prompt-only");
        expect(request.prompt).toContain("不是透明图");
    });

    test("extra prompt is appended", () => {
        const prompt = buildRemoveBackgroundPrompt("native-transparent", " 保留人物投影 ");
        expect(prompt).toContain("补充要求：保留人物投影");
    });
});

describe("parseOutpaintRatio", () => {
    test("parses W:H and numeric forms", () => {
        expect(parseOutpaintRatio("16:9")).toBeCloseTo(16 / 9);
        expect(parseOutpaintRatio("4:3")).toBeCloseTo(4 / 3);
        expect(parseOutpaintRatio(1.5)).toBe(1.5);
        expect(parseOutpaintRatio("1.5")).toBe(1.5);
    });

    test("rejects invalid ratios instead of guessing", () => {
        expect(() => parseOutpaintRatio("abc")).toThrow();
        expect(() => parseOutpaintRatio("0:9")).toThrow();
        expect(() => parseOutpaintRatio("16:0")).toThrow();
        expect(() => parseOutpaintRatio("16:9:2")).toThrow();
        expect(() => parseOutpaintRatio(-1)).toThrow();
    });
});

describe("resolveOutpaintGeometry", () => {
    test("centers a square source into 16:9 and snaps the canvas up to a multiple of 16", () => {
        const geometry = resolveOutpaintGeometry(1000, 1000, { targetRatio: "16:9" });
        expect(geometry.canvasWidth).toBe(1792);
        expect(geometry.canvasHeight).toBe(1008);
        expect(geometry.offsetX).toBe(389);
        expect(geometry.offsetY).toBe(0);
        expect(geometry.pads).toEqual({ left: 389, top: 0, right: 403, bottom: 8 });
        expect(geometry.size).toBe("1792x1008");
    });

    test("defaults to 16:9 like the benchmark op", () => {
        expect(resolveOutpaintGeometry(1000, 1000).size).toBe("1792x1008");
    });

    test("grows only the short axis when the source is already wider than the target", () => {
        const geometry = resolveOutpaintGeometry(2000, 1000, { targetRatio: "1:1" });
        expect(geometry.canvasWidth).toBe(2000);
        expect(geometry.canvasHeight).toBe(2000);
        expect(geometry.pads).toEqual({ left: 0, top: 500, right: 0, bottom: 500 });
        expect(geometry.offsetY).toBe(500);
    });

    test("explicit pads are used verbatim when already aligned", () => {
        const geometry = resolveOutpaintGeometry(1000, 800, { pads: { left: 100, top: 0, right: 100, bottom: 0 } });
        expect(geometry.size).toBe("1200x800");
        expect(geometry.pads).toEqual({ left: 100, top: 0, right: 100, bottom: 0 });
        expect(geometry.offsetX).toBe(100);
    });

    test("explicit pads are rounded, clamped at zero, and alignment slack lands on right/bottom", () => {
        const geometry = resolveOutpaintGeometry(640, 480, { pads: { left: 100.6, top: -5, right: 0, bottom: 20.2 } });
        expect(geometry.canvasWidth).toBe(752);
        expect(geometry.canvasHeight).toBe(512);
        expect(geometry.pads).toEqual({ left: 101, top: 0, right: 11, bottom: 32 });
    });

    test("rejects invalid source dimensions", () => {
        expect(() => resolveOutpaintGeometry(0, 100)).toThrow();
        expect(() => resolveOutpaintGeometry(100, -1)).toThrow();
        expect(() => resolveOutpaintGeometry(100.5, 100)).toThrow();
    });
});

describe("buildOutpaintRequest / buildOutpaintPrompt", () => {
    const geometry = resolveOutpaintGeometry(1000, 1000, { targetRatio: "16:9" });

    test("request carries the padded image and the aligned canvas size", () => {
        const request = buildOutpaintRequest({ dataUrl: "data:image/png;base64,PADDED" }, geometry);
        expect(request.references).toHaveLength(1);
        expect(request.references[0].dataUrl).toBe("data:image/png;base64,PADDED");
        expect(request.configOverrides.size).toBe("1792x1008");
        expect(request.configOverrides.count).toBe("1");
    });

    test("prompt names the canvas size, the margins and the source reference", () => {
        const prompt = buildOutpaintPrompt(geometry);
        expect(prompt).toContain(imageReferenceLabel(0));
        expect(prompt).toContain("1792x1008");
        expect(prompt).toContain("左 389px");
        expect(prompt).toContain("右 403px");
    });

    test("extra prompt is appended", () => {
        expect(buildOutpaintPrompt(geometry, "夜景氛围")).toContain("补充要求：夜景氛围");
    });
});

describe("buildEraseRequest / buildErasePrompt", () => {
    test("mask mark color matches the mask edit dialog overlay color", () => {
        expect(IMAGE_TOOL_MASK_MARK_COLOR).toBe("#2563eb");
    });

    test("request sends source + marked image as the two references", () => {
        const request = buildEraseRequest(source, "data:image/png;base64,MARKED");
        expect(request.references).toHaveLength(2);
        expect(request.references[0].dataUrl).toBe(source.dataUrl);
        expect(request.references[1].dataUrl).toBe("data:image/png;base64,MARKED");
        expect(request.references[1].name).toBe("mask.png");
        expect(request.configOverrides.count).toBe("1");
        expect(request.configOverrides.size).toBe("auto");
    });

    test("prompt follows the marked-image convention and points at removal + inpainting", () => {
        const prompt = buildErasePrompt();
        expect(prompt).toContain(imageReferenceLabel(0));
        expect(prompt).toContain(imageReferenceLabel(1));
        expect(prompt).toContain("蓝色半透明标注");
        expect(prompt).toContain("完全移除");
        expect(prompt).toContain("补全");
        expect(prompt).not.toContain("待移除的物体");
    });

    test("target description is included when provided", () => {
        const prompt = buildErasePrompt(" 左边的路人 ");
        expect(prompt).toContain("待移除的物体：左边的路人。");
    });
});
