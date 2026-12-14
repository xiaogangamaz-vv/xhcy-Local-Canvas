// @ts-ignore bun:test 仅在 bun test 运行时可用。
import { describe, expect, test } from "bun:test";

import { isBitmapToolDisabledForSvg, isSvgImageResult } from "./svg-result-tools";

describe("SVG 结果判定", () => {
    test("mimeType/dataURL/后缀任一命中；位图工具禁用、裁剪保留", () => {
        expect(isSvgImageResult({ metadata: { mimeType: "image/svg+xml", content: "x" } })).toBe(true);
        expect(isSvgImageResult({ metadata: { content: "data:image/svg+xml;base64,PHN2Zz4=" } })).toBe(true);
        expect(isSvgImageResult({ metadata: { content: "https://x/a.svg?v=1" } })).toBe(true);
        expect(isSvgImageResult({ metadata: { content: "https://x/a.png", mimeType: "image/png" } })).toBe(false);
        const svg = { metadata: { mimeType: "image/svg+xml", content: "x" } };
        expect(isBitmapToolDisabledForSvg("maskEdit", svg)).toBe(true);
        expect(isBitmapToolDisabledForSvg("crop", svg)).toBe(false);
        expect(isBitmapToolDisabledForSvg("view", svg)).toBe(false);
    });
});
