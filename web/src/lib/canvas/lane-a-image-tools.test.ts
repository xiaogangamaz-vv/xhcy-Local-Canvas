// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    addStyleTemplate,
    ANGLE_ORBIT_STEPS,
    ANGLE_PITCH_STEPS,
    ANGLE_SHOT_STEPS,
    appendCameraPrompt,
    applyStyleTemplate,
    buildCameraPrompt,
    buildDirectionalOutpaintPads,
    buildFocusEditPrompt,
    buildLensFocusPrompt,
    clampFocusEditParams,
    clampLensFocusParams,
    focusSharpAlpha,
    isCameraParamsEmpty,
    isOrbitBeyondModelComfort,
    lensSubjectDistance,
    loadStyleTemplates,
    OUTPAINT_RATIOS,
    parseStyleTemplates,
    removeStyleTemplate,
    saveStyleTemplates,
    serializeStyleTemplates,
    validateCustomOutpaintPads,
    type StyleTemplate,
} from "./lane-a-image-tools";

/** 仓库 track() 模式：观察 promise 结果，避免 expect(p).rejects 对 pending promise 同步阻塞（Bun 雷区）。 */
function track<T>(promise: Promise<T>) {
    const state: { status: "pending" | "resolved" | "rejected"; value?: T; error?: unknown } = { status: "pending" };
    promise.then(
        (value) => {
            state.status = "resolved";
            state.value = value;
        },
        (error) => {
            state.status = "rejected";
            state.error = error;
        },
    );
    return state;
}

describe("焦点编辑参数与羽化", () => {
    test("clamp 钳制越界与非数", () => {
        const p = clampFocusEditParams({ x: 2, y: -1, radius: 0, blur: 999, feather: Number.NaN });
        expect(p.x).toBe(1);
        expect(p.y).toBe(0);
        expect(p.radius).toBe(0.05);
        expect(p.blur).toBe(40);
        expect(p.feather).toBe(0.5);
    });
    test("focusSharpAlpha 内全清晰、外全模糊、中间单调", () => {
        expect(focusSharpAlpha(0, 0.5)).toBe(1);
        expect(focusSharpAlpha(0.5, 0.5)).toBe(1);
        expect(focusSharpAlpha(1, 0.5)).toBe(0);
        expect(focusSharpAlpha(1.5, 0.5)).toBe(0);
        const mid = focusSharpAlpha(0.75, 0.5);
        expect(mid).toBeGreaterThan(0);
        expect(mid).toBeLessThan(1);
        expect(focusSharpAlpha(0.99, 0)).toBe(1);
    });
    test("提示词带焦点位置与强度档", () => {
        const prompt = buildFocusEditPrompt({ x: 0.25, y: 0.75, radius: 0.3, blur: 30, feather: 0.5 });
        expect(prompt).toContain("25%");
        expect(prompt).toContain("75%");
        expect(prompt).toContain("强烈的浅景深虚化");
        expect(prompt).toContain("重新对焦");
    });
});

describe("镜头聚焦与焦点编辑语义区分", () => {
    test("clamp 主体宽高与暗角", () => {
        const p = clampLensFocusParams({ subjectWidth: 5, vignette: -1, subjectPop: 2 });
        expect(p.subjectWidth).toBe(1);
        expect(p.vignette).toBe(0);
        expect(p.subjectPop).toBe(1);
    });
    test("椭圆距离：中心 0、边缘 1、外侧 >1", () => {
        const p = clampLensFocusParams({ x: 0.5, y: 0.5, subjectWidth: 0.5, subjectHeight: 1 });
        expect(lensSubjectDistance(0.5, 0.5, p)).toBe(0);
        expect(lensSubjectDistance(0.75, 0.5, p)).toBeCloseTo(1);
        expect(lensSubjectDistance(1, 0.5, p)).toBeGreaterThan(1);
    });
    test("提示词强调主体+暗角，与焦点编辑文案不同", () => {
        const lens = buildLensFocusPrompt(clampLensFocusParams({}), "保温杯");
        const focus = buildFocusEditPrompt(clampFocusEditParams({}));
        expect(lens).toContain("保温杯");
        expect(lens).toContain("暗角");
        expect(lens).not.toBe(focus);
        expect(focus).not.toContain("暗角");
    });
});

describe("扩图档位与边距", () => {
    test("6 种画幅含 21:9", () => {
        expect(OUTPAINT_RATIOS.length).toBe(6);
        expect(OUTPAINT_RATIOS).toContain("21:9");
    });
    test("单方向只扩该边，百分比相对边长", () => {
        expect(buildDirectionalOutpaintPads(1000, 500, "right", 50)).toEqual({ left: 0, top: 0, right: 500, bottom: 0 });
        expect(buildDirectionalOutpaintPads(1000, 500, "top", 100)).toEqual({ left: 0, top: 500, right: 0, bottom: 0 });
        expect(buildDirectionalOutpaintPads(1000, 500, "left", 999).left).toBe(2000);
    });
    test("自定义边距全零抛错、负数归零", () => {
        expect(() => validateCustomOutpaintPads({ left: 0, top: 0, right: 0, bottom: 0 })).toThrow("全为 0");
        expect(validateCustomOutpaintPads({ left: -5, top: 10.6, right: 0, bottom: 0 })).toEqual({ left: 0, top: 11, right: 0, bottom: 0 });
    });
});

describe("多角度离散档", () => {
    test("8 环绕整圈每 45°、4 俯仰、3 景别", () => {
        expect(ANGLE_ORBIT_STEPS.length).toBe(8);
        expect(ANGLE_ORBIT_STEPS.map((s) => s.horizontalAngle)).toEqual([0, 45, 90, 135, 180, -135, -90, -45]);
        expect(ANGLE_PITCH_STEPS.length).toBe(4);
        expect(ANGLE_SHOT_STEPS.length).toBe(3);
        expect(ANGLE_SHOT_STEPS[0].cameraDistance).toBeLessThan(ANGLE_SHOT_STEPS[2].cameraDistance);
    });
    test("超 ±60° 明示判定", () => {
        expect(isOrbitBeyondModelComfort(45)).toBe(false);
        expect(isOrbitBeyondModelComfort(90)).toBe(true);
        expect(isOrbitBeyondModelComfort(-135)).toBe(true);
    });
});

describe("摄像机控制", () => {
    test("全未指定为空片段、拼接原样", () => {
        const empty = { body: "", lens: "", focalLength: 0, aperture: 0 };
        expect(buildCameraPrompt(empty)).toBe("");
        expect(isCameraParamsEmpty(empty)).toBe(true);
        expect(appendCameraPrompt("原提示词", empty)).toBe("原提示词");
    });
    test("型号/镜头/焦距/光圈组装", () => {
        const prompt = buildCameraPrompt({ body: "canonR5", lens: "prime", focalLength: 85, aperture: 1.4 });
        expect(prompt).toContain("佳能 EOS R5");
        expect(prompt).toContain("定焦");
        expect(prompt).toContain("85mm 人像焦距");
        expect(prompt).toContain("f/1.4");
        expect(appendCameraPrompt("主体描述", { body: "", lens: "", focalLength: 24, aperture: 8 })).toContain("24mm 广角");
    });
});

describe("自定义风格模板", () => {
    const base: StyleTemplate[] = [{ id: "a", name: "电商白底", prompt: "纯白背景，主体居中", createdAt: "2026-12-18T00:00:00.000Z" }];
    test("新增/同名覆盖/删除", () => {
        const added = addStyleTemplate(base, "电影感", "浅景深，氛围光");
        expect(added.length).toBe(2);
        const overwritten = addStyleTemplate(added, "电影感", "新片段");
        expect(overwritten.length).toBe(2);
        expect(overwritten.find((t) => t.name === "电影感")?.prompt).toBe("新片段");
        expect(removeStyleTemplate(overwritten, "a").length).toBe(1);
    });
    test("空名称/空提示词抛错显形", () => {
        expect(() => addStyleTemplate(base, "  ", "x")).toThrow("名称不能为空");
        expect(() => addStyleTemplate(base, "x", "  ")).toThrow("提示词不能为空");
    });
    test("复用拼接不重复", () => {
        expect(applyStyleTemplate("保温杯", base[0])).toBe("保温杯，纯白背景，主体居中");
        expect(applyStyleTemplate("纯白背景，主体居中", base[0])).toBe("纯白背景，主体居中");
        expect(applyStyleTemplate("", base[0])).toBe("纯白背景，主体居中");
    });
    test("信封往返与损坏判定", () => {
        const parsed = parseStyleTemplates(serializeStyleTemplates(base));
        expect(parsed.corrupt).toBe(false);
        expect(parsed.templates).toEqual(base);
        expect(parseStyleTemplates("{bad json").corrupt).toBe(true);
        expect(parseStyleTemplates(JSON.stringify({ version: 99, templates: [] })).corrupt).toBe(true);
        expect(parseStyleTemplates(null)).toEqual({ templates: [], corrupt: false });
        const partial = parseStyleTemplates(JSON.stringify({ version: 1, templates: [base[0], { id: "", name: "", prompt: "" }] }));
        expect(partial.templates.length).toBe(1);
    });
    test("存储往返（注入假 store）", async () => {
        const memory = new Map<string, string>();
        const store = {
            getItem: async (key: string) => memory.get(key) ?? null,
            setItem: async (key: string, value: string) => void memory.set(key, value),
        };
        const saving = track(saveStyleTemplates(base, store));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(saving.status).toBe("resolved");
        const loaded = await loadStyleTemplates(store);
        expect(loaded.templates).toEqual(base);
    });
});
