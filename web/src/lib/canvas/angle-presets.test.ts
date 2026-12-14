// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { ANGLE_PARAM_LIMITS, ANGLE_PRESETS, clampAngleParams, DEFAULT_ANGLE_PARAMS, isAnglePresetActive } from "./angle-presets";

describe("ANGLE_PRESETS", () => {
    test("含任务点名的七类预设且 id 不重复", () => {
        const ids = ANGLE_PRESETS.map((preset) => preset.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const id of ["fisheye", "dutchTilt", "topDown", "lowAngle", "backView", "frontCloseup", "sideProfile"]) {
            expect(ids).toContain(id);
        }
    });

    test("每个预设参数都在边界内（点选即设不会被钳制改值）", () => {
        for (const preset of ANGLE_PRESETS) {
            expect(clampAngleParams(preset.params)).toEqual(preset.params);
        }
    });

    test("背面/侧面/俯拍/仰拍角度语义正确（俯仰正=俯拍，与 buildAngleLabel 一致）", () => {
        const byId = Object.fromEntries(ANGLE_PRESETS.map((preset) => [preset.id, preset.params]));
        expect(byId.backView.horizontalAngle).toBe(180);
        expect(byId.sideProfile.horizontalAngle).toBe(90);
        expect(byId.topDown.pitchAngle).toBeGreaterThan(45);
        expect(byId.lowAngle.pitchAngle).toBeLessThan(-45);
        expect(byId.fisheye.wideAngle).toBe(true);
        expect(byId.frontCloseup.cameraDistance).toBeLessThan(DEFAULT_ANGLE_PARAMS.cameraDistance);
    });
});

describe("clampAngleParams", () => {
    test("越界值钳到边界，非法值回默认", () => {
        expect(clampAngleParams({ horizontalAngle: 270, pitchAngle: -120, cameraDistance: 99, wideAngle: true })).toEqual({
            horizontalAngle: ANGLE_PARAM_LIMITS.horizontalAngle.max,
            pitchAngle: ANGLE_PARAM_LIMITS.pitchAngle.min,
            cameraDistance: ANGLE_PARAM_LIMITS.cameraDistance.max,
            wideAngle: true,
        });
        expect(clampAngleParams({ horizontalAngle: Number.NaN, pitchAngle: Number.POSITIVE_INFINITY, cameraDistance: 0, wideAngle: false })).toEqual({
            horizontalAngle: DEFAULT_ANGLE_PARAMS.horizontalAngle,
            pitchAngle: DEFAULT_ANGLE_PARAMS.pitchAngle,
            cameraDistance: ANGLE_PARAM_LIMITS.cameraDistance.min,
            wideAngle: false,
        });
    });
});

describe("isAnglePresetActive", () => {
    test("参数与预设完全一致才算选中，微调后取消选中", () => {
        const preset = ANGLE_PRESETS[0];
        expect(isAnglePresetActive({ ...preset.params }, preset)).toBe(true);
        expect(isAnglePresetActive({ ...preset.params, pitchAngle: preset.params.pitchAngle + 1 }, preset)).toBe(false);
    });
});
