// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildStyleExtrasSuffix, extractPaletteFromPixels, getStyleGradingPreset, sanitizeStylePalette, STYLE_GRADING_PRESETS, STYLE_PALETTE_MAX_COLORS, type RgbaPixel } from "./style-palette";

const fill = (r: number, g: number, b: number, n: number, a = 255): RgbaPixel[] => Array.from({ length: n }, () => ({ r, g, b, a }));

describe("sanitizeStylePalette", () => {
    test("keeps valid hex, lowercases, dedupes and caps", () => {
        expect(sanitizeStylePalette(["#FF0000", "#ff0000", "red", "#12345", 42, null, " #00ff00 "])).toEqual(["#ff0000", "#00ff00"]);
        const many = Array.from({ length: 20 }, (_, i) => `#0000${i.toString(16).padStart(2, "0")}`);
        expect(sanitizeStylePalette(many).length).toBe(STYLE_PALETTE_MAX_COLORS);
    });

    test("non-array input yields empty palette", () => {
        expect(sanitizeStylePalette(undefined)).toEqual([]);
        expect(sanitizeStylePalette("#ff0000")).toEqual([]);
    });
});

describe("extractPaletteFromPixels", () => {
    test("dominant colours come first, near colours merge", () => {
        const pixels = [...fill(200, 30, 30, 100), ...fill(205, 35, 32, 40), ...fill(30, 30, 200, 60), ...fill(240, 240, 240, 20)];
        const palette = extractPaletteFromPixels(pixels, 3);
        expect(palette.length).toBe(3);
        // 红色系两桶近色合并，只占一个名额，且为第一名（像素最多）。
        expect(palette[0]).toMatch(/^#c[0-9a-f]/);
        expect(palette).toContain("#1e1ec8");
        expect(palette).toContain("#f0f0f0");
    });

    test("transparent pixels are ignored; empty input returns []", () => {
        expect(extractPaletteFromPixels(fill(255, 0, 0, 10, 0))).toEqual([]);
        expect(extractPaletteFromPixels([])).toEqual([]);
    });

    test("single colour image still returns that colour; count is capped", () => {
        expect(extractPaletteFromPixels(fill(10, 20, 30, 50), 5)).toEqual(["#0a141e"]);
        const rainbow = [255, 200, 150, 100, 50, 0].flatMap((v) => fill(v, 255 - v, v / 2, 30));
        expect(extractPaletteFromPixels(rainbow, 99).length).toBeLessThanOrEqual(STYLE_PALETTE_MAX_COLORS);
    });

    test("deterministic: same pixels, same palette, order stable", () => {
        const pixels = [...fill(10, 200, 90, 33), ...fill(220, 180, 40, 33), ...fill(60, 60, 200, 33)];
        expect(extractPaletteFromPixels(pixels, 3)).toEqual(extractPaletteFromPixels([...pixels].reverse(), 3));
    });
});

describe("style grading presets", () => {
    test("catalog is complete and bilingual", () => {
        expect(STYLE_GRADING_PRESETS.length).toBeGreaterThanOrEqual(6);
        expect(new Set(STYLE_GRADING_PRESETS.map((preset) => preset.id)).size).toBe(STYLE_GRADING_PRESETS.length);
        for (const preset of STYLE_GRADING_PRESETS) {
            expect(preset.name.zh).toBeTruthy();
            expect(preset.name.en).toBeTruthy();
            expect(preset.prompt.zh).toContain("调色分级");
            expect(preset.prompt.en).toContain("colour grade");
        }
        expect(getStyleGradingPreset("teal-orange")?.name.zh).toBe("青橙大片");
        expect(getStyleGradingPreset("nope")).toBeUndefined();
        expect(getStyleGradingPreset(42)).toBeUndefined();
    });
});

describe("buildStyleExtrasSuffix", () => {
    test("empty inputs produce empty suffix (byte-identical finalize)", () => {
        expect(buildStyleExtrasSuffix([], undefined, "zh")).toBe("");
        expect(buildStyleExtrasSuffix(["bogus"], "nope", "en")).toBe("");
    });

    test("palette then grading, in both languages", () => {
        expect(buildStyleExtrasSuffix(["#FF0000", "#00ff00"], "cold-steel", "zh")).toBe("自建配色：以 #ff0000、#00ff00 为画面主色；调色分级：冷钢蓝调，整体偏冷蓝、去饱和，暗部压沉");
        expect(buildStyleExtrasSuffix(["#ff0000"], undefined, "en")).toBe("custom palette: #ff0000 as the dominant colours");
    });
});
