// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildDirectorPrompt, buildDirectorStyleLabel, DIRECTOR_DIMENSIONS, DIRECTOR_PRESETS, getDirectorPreset, sanitizeDirectorSelections } from "./director-presets";

const HEX = /^#[0-9a-fA-F]{6}$/;

describe("DIRECTOR_PRESETS catalog", () => {
    test("has 20+ named presets with unique ids (8 directors + named styles)", () => {
        expect(DIRECTOR_PRESETS.length).toBeGreaterThanOrEqual(20);
        expect(new Set(DIRECTOR_PRESETS.map((preset) => preset.id)).size).toBe(DIRECTOR_PRESETS.length);
    });

    test("every preset fills all dimensions in both languages, a valid palette and an aspect hint", () => {
        for (const preset of DIRECTOR_PRESETS) {
            expect(preset.name.zh).toBeTruthy();
            expect(preset.name.en).toBeTruthy();
            expect(preset.palette.length).toBeGreaterThanOrEqual(3);
            for (const color of preset.palette) expect(color).toMatch(HEX);
            for (const dimension of DIRECTOR_DIMENSIONS) {
                expect(preset.dimensions[dimension].zh).toBeTruthy();
                expect(preset.dimensions[dimension].en).toBeTruthy();
            }
            expect(preset.suggestions.aspectRatio).toMatch(/^\d+(\.\d+)?\s*:\s*\d+(\.\d+)?$/);
            expect(preset.preview.frame).toBeTruthy();
            expect(preset.preview.rhythm).toBeTruthy();
            expect(preset.preview.gearBadge).toBeTruthy();
        }
    });

    test("getDirectorPreset finds by id and misses cleanly", () => {
        expect(getDirectorPreset("wong-kar-wai")?.name.zh).toContain("王家卫");
        expect(getDirectorPreset("nobody")).toBeUndefined();
    });
});

describe("buildDirectorPrompt", () => {
    test("empty or unknown selections produce an empty result", () => {
        const empty = { promptZh: "", promptEn: "", palette: [], overridden: [], aspectHints: [] };
        expect(buildDirectorPrompt([])).toEqual(empty);
        expect(buildDirectorPrompt([{ presetId: "nobody", dimensions: ["palette"] }])).toEqual(empty);
        expect(buildDirectorPrompt([{ presetId: "wes-anderson", dimensions: [] }])).toEqual(empty);
    });

    test("a single full selection assembles fragments in fixed dimension order", () => {
        const preset = getDirectorPreset("wes-anderson")!;
        const result = buildDirectorPrompt([{ presetId: preset.id, dimensions: [...DIRECTOR_DIMENSIONS].reverse() }]);
        expect(result.promptZh).toBe(DIRECTOR_DIMENSIONS.map((dimension) => preset.dimensions[dimension].zh).join("；"));
        expect(result.promptEn).toBe(DIRECTOR_DIMENSIONS.map((dimension) => preset.dimensions[dimension].en).join("; "));
        expect(result.palette).toEqual(preset.palette);
        expect(result.overridden).toEqual([]);
        expect(result.aspectHints).toEqual([{ presetId: preset.id, aspectRatio: preset.suggestions.aspectRatio }]);
    });

    test("a dimension subset only contributes those dimensions", () => {
        const preset = getDirectorPreset("studio-ghibli")!;
        const result = buildDirectorPrompt([{ presetId: preset.id, dimensions: ["lighting"] }]);
        expect(result.promptZh).toBe(preset.dimensions.lighting.zh);
        expect(result.palette).toEqual([]);
    });

    test("later selection overrides the same dimension and the override is recorded", () => {
        const anderson = getDirectorPreset("wes-anderson")!;
        const wong = getDirectorPreset("wong-kar-wai")!;
        const result = buildDirectorPrompt([
            { presetId: anderson.id, dimensions: ["palette", "composition"] },
            { presetId: wong.id, dimensions: ["palette"] },
        ]);
        expect(result.palette).toEqual(wong.palette);
        expect(result.overridden).toEqual([{ dimension: "palette", fromPresetId: anderson.id, toPresetId: wong.id }]);
        expect(result.promptZh).toContain(wong.dimensions.palette.zh);
        expect(result.promptZh).toContain(anderson.dimensions.composition.zh);
        expect(result.promptZh).not.toContain(anderson.dimensions.palette.zh);
    });

    test("re-selecting the same preset for a dimension is not an override", () => {
        const result = buildDirectorPrompt([
            { presetId: "denis-villeneuve", dimensions: ["camera"] },
            { presetId: "denis-villeneuve", dimensions: ["camera", "rhythm"] },
        ]);
        expect(result.overridden).toEqual([]);
    });

    test("aspect hints dedupe by ratio across contributing presets", () => {
        const result = buildDirectorPrompt([
            { presetId: "christopher-nolan", dimensions: ["camera"] },
            { presetId: "david-fincher", dimensions: ["lighting"] },
        ]);
        expect(result.aspectHints).toEqual([{ presetId: "christopher-nolan", aspectRatio: "2.39:1" }]);
    });
});

describe("sanitizeDirectorSelections", () => {
    test("non-array and empty inputs produce an empty list", () => {
        expect(sanitizeDirectorSelections(undefined)).toEqual([]);
        expect(sanitizeDirectorSelections(null)).toEqual([]);
        expect(sanitizeDirectorSelections("wong-kar-wai")).toEqual([]);
        expect(sanitizeDirectorSelections([])).toEqual([]);
    });

    test("valid selections survive with dimensions deduped and ordered", () => {
        expect(sanitizeDirectorSelections([{ presetId: "wong-kar-wai", dimensions: ["gear", "rhythm", "palette", "palette", "style"] }])).toEqual([{ presetId: "wong-kar-wai", dimensions: ["style", "palette", "rhythm", "gear"] }]);
    });

    test("unknown presets, invalid dimensions and malformed entries are dropped", () => {
        expect(
            sanitizeDirectorSelections([
                { presetId: "nobody", dimensions: ["palette"] },
                { presetId: "wes-anderson", dimensions: ["bogus"] },
                { presetId: "wes-anderson" },
                { dimensions: ["palette"] },
                "junk",
                null,
                { presetId: "david-fincher", dimensions: ["lighting", "bogus"] },
            ]),
        ).toEqual([{ presetId: "david-fincher", dimensions: ["lighting"] }]);
    });

    test("duplicate presets keep only the first entry", () => {
        expect(
            sanitizeDirectorSelections([
                { presetId: "wes-anderson", dimensions: ["palette"] },
                { presetId: "wes-anderson", dimensions: ["camera"] },
            ]),
        ).toEqual([{ presetId: "wes-anderson", dimensions: ["palette"] }]);
    });
});

describe("buildDirectorStyleLabel", () => {
    test("joins contributing preset names once, in selection order", () => {
        expect(
            buildDirectorStyleLabel(
                [
                    { presetId: "wong-kar-wai", dimensions: ["palette"] },
                    { presetId: "wes-anderson", dimensions: ["camera"] },
                    { presetId: "wong-kar-wai", dimensions: ["rhythm"] },
                ],
                "zh",
            ),
        ).toBe("王家卫 · 霓虹抽帧独白 / 韦斯·安德森 · 对称粉彩童话");
    });

    test("unknown presets and empty dimensions contribute nothing", () => {
        expect(buildDirectorStyleLabel([{ presetId: "nobody", dimensions: ["palette"] }, { presetId: "wes-anderson", dimensions: [] }], "en")).toBe("");
        expect(buildDirectorStyleLabel([], "zh")).toBe("");
    });
});
