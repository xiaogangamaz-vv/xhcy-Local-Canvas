// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    buildAtmospherePrompt,
    isAtmosphereTimeId,
    isAtmosphereWeatherId,
    isLightingPresetId,
    ATMOSPHERE_TIMES,
    ATMOSPHERE_WEATHERS,
    LIGHTING_PRESETS,
} from "./atmosphere";

describe("atmosphere vocabularies", () => {
    test("each vocabulary has five entries with unique ids and both-language prompts", () => {
        for (const list of [ATMOSPHERE_TIMES, ATMOSPHERE_WEATHERS, LIGHTING_PRESETS]) {
            expect(list).toHaveLength(5);
            expect(new Set(list.map((entry) => entry.id)).size).toBe(5);
            for (const entry of list) {
                expect(entry.label.length).toBeGreaterThan(0);
                expect(entry.labelEn.length).toBeGreaterThan(0);
                expect(entry.promptZh.length).toBeGreaterThan(0);
                expect(entry.promptEn.length).toBeGreaterThan(0);
            }
        }
    });

    test("lighting presets follow the 日戏/黄昏/夜戏/阴天/雨夜 order", () => {
        expect(LIGHTING_PRESETS.map((entry) => entry.id)).toEqual(["day", "dusk", "night", "overcast", "rainyNight"]);
        expect(LIGHTING_PRESETS.map((entry) => entry.label)).toEqual(["日戏", "黄昏", "夜戏", "阴天", "雨夜"]);
    });
});

describe("buildAtmospherePrompt", () => {
    test("empty selection returns empty string", () => {
        expect(buildAtmospherePrompt({})).toBe("");
        expect(buildAtmospherePrompt({}, "en")).toBe("");
    });

    test("fragments join in time → weather → lighting order regardless of field order", () => {
        const prompt = buildAtmospherePrompt({ lightingId: "rainyNight", weatherId: "drizzle", timeId: "night" });
        expect(prompt).toBe("夜晚，华灯初上，夜色深沉，细雨绵绵，地面湿润反光，雨夜氛围，湿街反光，灯火在水面晕开");
    });

    test("partial selection only includes the chosen dimensions", () => {
        expect(buildAtmospherePrompt({ timeId: "dusk" })).toBe("黄昏，夕阳西下，暖金色余晖");
        expect(buildAtmospherePrompt({ weatherId: "fog" })).toBe("浓雾弥漫，远景朦胧");
        expect(buildAtmospherePrompt({ lightingId: "day" })).toBe("日间自然光，明亮通透，色彩真实");
    });

    test("english fragments join with comma-space", () => {
        expect(buildAtmospherePrompt({ timeId: "dawn", weatherId: "clear" }, "en")).toBe("early dawn, soft first light, lingering mist, clear sky, crisp clean air");
    });
});

describe("atmosphere id guards", () => {
    test("accept known ids", () => {
        expect(isAtmosphereTimeId("dawn")).toBe(true);
        expect(isAtmosphereTimeId("night")).toBe(true);
        expect(isAtmosphereWeatherId("drizzle")).toBe(true);
        expect(isAtmosphereWeatherId("snow")).toBe(true);
        expect(isLightingPresetId("rainyNight")).toBe(true);
        expect(isLightingPresetId("day")).toBe(true);
    });

    test("reject unknown ids, cross-vocabulary ids and non-strings", () => {
        expect(isAtmosphereTimeId("midnight")).toBe(false);
        expect(isAtmosphereTimeId("clear")).toBe(false);
        expect(isAtmosphereWeatherId("night")).toBe(false);
        expect(isLightingPresetId("dawn")).toBe(false);
        expect(isAtmosphereTimeId("")).toBe(false);
        expect(isAtmosphereTimeId(undefined)).toBe(false);
        expect(isAtmosphereWeatherId(null)).toBe(false);
        expect(isLightingPresetId(3)).toBe(false);
    });
});
