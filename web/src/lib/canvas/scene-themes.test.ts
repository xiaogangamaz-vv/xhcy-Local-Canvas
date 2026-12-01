// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildScenePlan, buildSceneSubjectDraft, getSceneTheme, listSceneThemes, JIANGNAN_TOWN_THEME, SCENE_THEMES } from "./scene-themes";

describe("JIANGNAN_TOWN_THEME", () => {
    test("identity and style lock", () => {
        expect(JIANGNAN_TOWN_THEME.id).toBe("jiangnan-town");
        expect(JIANGNAN_TOWN_THEME.name).toBe("江南古镇");
        expect(JIANGNAN_TOWN_THEME.styleLockZh).toContain("粉墙黛瓦");
        expect(JIANGNAN_TOWN_THEME.styleLockZh).toContain("青石板路");
        expect(JIANGNAN_TOWN_THEME.styleLockZh).toContain("水墨色调");
    });

    test("exactly eight zones with the expected unique ids and names", () => {
        const zones = JIANGNAN_TOWN_THEME.zones;
        expect(zones).toHaveLength(8);
        expect(zones.map((zone) => zone.id)).toEqual([
            "main-street",
            "stone-bridge",
            "dock",
            "teahouse",
            "dyehouse",
            "ancestral-hall",
            "alley",
            "boat-channel",
        ]);
        expect(zones.map((zone) => zone.name)).toEqual(["临水主街", "石拱桥", "码头", "茶馆", "染坊", "祠堂", "巷弄", "乌篷船水道"]);
        expect(new Set(zones.map((zone) => zone.id)).size).toBe(8);
    });

    test("every zone carries form, view hint and both-language prompt templates", () => {
        for (const zone of JIANGNAN_TOWN_THEME.zones) {
            expect(zone.form.length).toBeGreaterThan(10);
            expect(zone.viewHint.length).toBeGreaterThan(0);
            expect(zone.nameEn.length).toBeGreaterThan(0);
            expect(zone.promptZh.length).toBeGreaterThan(10);
            expect(zone.promptEn.length).toBeGreaterThan(10);
        }
    });

    test("registry lookup", () => {
        expect(SCENE_THEMES).toEqual([JIANGNAN_TOWN_THEME]);
        expect(listSceneThemes()).toEqual([JIANGNAN_TOWN_THEME]);
        expect(getSceneTheme("jiangnan-town")).toBe(JIANGNAN_TOWN_THEME);
        expect(getSceneTheme("unknown-theme")).toBeUndefined();
    });
});

describe("buildScenePlan", () => {
    test("first step is the master, followed by one step per zone in theme order", () => {
        const plan = buildScenePlan(JIANGNAN_TOWN_THEME, {});
        expect(plan).toHaveLength(9);
        expect(plan[0]).toMatchObject({ stepId: "master", kind: "master" });
        expect(plan[0].referenceStepId).toBeUndefined();
        expect(plan.slice(1).map((step) => step.stepId)).toEqual(JIANGNAN_TOWN_THEME.zones.map((zone) => `zone-${zone.id}`));
        expect(plan.slice(1).map((step) => step.zoneId)).toEqual(JIANGNAN_TOWN_THEME.zones.map((zone) => zone.id));
    });

    test("every zone step derives from the master via the reference chain", () => {
        const plan = buildScenePlan(JIANGNAN_TOWN_THEME, { timeId: "dusk" });
        for (const step of plan.slice(1)) {
            expect(step.kind).toBe("zone");
            expect(step.referenceStepId).toBe("master");
        }
    });

    test("atmosphere placeholder is filled and never left behind", () => {
        const withAtmosphere = buildScenePlan(JIANGNAN_TOWN_THEME, { timeId: "night", weatherId: "drizzle", lightingId: "rainyNight" });
        expect(withAtmosphere[0].prompt).toContain("夜晚，华灯初上，夜色深沉");
        for (const step of withAtmosphere) {
            expect(step.prompt).not.toContain("{atmosphere}");
        }
        const withoutAtmosphere = buildScenePlan(JIANGNAN_TOWN_THEME, {});
        for (const step of withoutAtmosphere) {
            expect(step.prompt).not.toContain("{atmosphere}");
            expect(step.prompt).not.toContain("，，");
            expect(step.prompt).not.toContain(", ,");
            expect(step.prompt.endsWith("，")).toBe(false);
            expect(step.prompt.endsWith(",")).toBe(false);
        }
    });

    test("style lock is appended to every step prompt", () => {
        const plan = buildScenePlan(JIANGNAN_TOWN_THEME, {});
        for (const step of plan) {
            expect(step.prompt.endsWith(JIANGNAN_TOWN_THEME.styleLockZh)).toBe(true);
        }
        const planEn = buildScenePlan(JIANGNAN_TOWN_THEME, {}, "en");
        for (const step of planEn) {
            expect(step.prompt.endsWith(JIANGNAN_TOWN_THEME.styleLockEn)).toBe(true);
        }
    });

    test("is a pure function with stable ordering", () => {
        const first = buildScenePlan(JIANGNAN_TOWN_THEME, { timeId: "dawn", weatherId: "fog" });
        const second = buildScenePlan(JIANGNAN_TOWN_THEME, { timeId: "dawn", weatherId: "fog" });
        expect(first).toEqual(second);
    });
});

describe("buildSceneSubjectDraft", () => {
    test("matches the subject-library scene draft shape", () => {
        const draft = buildSceneSubjectDraft(JIANGNAN_TOWN_THEME);
        expect(draft.name).toBe("江南古镇");
        expect(draft.kind).toBe("scene");
        expect(draft.profile.outfit).toBe("");
        expect(draft.profile.personality).toBe("");
        expect(draft.profile.appearance.startsWith(JIANGNAN_TOWN_THEME.description)).toBe(true);
        expect(draft.profile.appearance).toContain("分区：临水主街");
        expect(draft.profile.appearance).toContain("乌篷船水道");
        expect(draft.tags).toContain("jiangnan-town");
        expect(draft.tags).toContain("场景");
    });
});
