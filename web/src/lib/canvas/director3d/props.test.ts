// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { DIRECTOR_JOINTS, DIRECTOR_POSE_PRESETS } from "./poses";
import { DIRECTOR_PROP_CATEGORIES, DIRECTOR_PROPS, filterDirectorProps, getDirectorProp } from "./props";
import { DIRECTOR_POSE_KEYS } from "./scene";

describe("director prop catalog", () => {
    test("at least 34 props with unique ids across all categories", () => {
        expect(DIRECTOR_PROPS.length).toBeGreaterThanOrEqual(34);
        expect(new Set(DIRECTOR_PROPS.map((prop) => prop.id)).size).toBe(DIRECTOR_PROPS.length);
        for (const category of DIRECTOR_PROP_CATEGORIES) {
            expect(DIRECTOR_PROPS.some((prop) => prop.category === category.id)).toBe(true);
        }
        for (const required of ["table", "chair", "door", "window", "tree", "car", "sofa", "bed", "cabinet", "floor-lamp", "fence", "rock", "bridge", "stairs", "wall", "pillar"]) {
            expect(getDirectorProp(required)).not.toBeNull();
        }
    });

    test("every recipe part is renderable data", () => {
        const shapes = new Set(["box", "cylinder", "sphere", "cone", "capsule", "torus"]);
        for (const prop of DIRECTOR_PROPS) {
            expect(prop.nameZh.length).toBeGreaterThan(0);
            expect(prop.nameEn.length).toBeGreaterThan(0);
            expect(prop.parts.length).toBeGreaterThan(0);
            for (const part of prop.parts) {
                expect(shapes.has(part.shape)).toBe(true);
                expect(part.size.every((value) => Number.isFinite(value) && value >= 0)).toBe(true);
                expect(part.size[0]).toBeGreaterThan(0);
                expect(part.size[1]).toBeGreaterThan(0);
                expect(part.position.every((value) => Number.isFinite(value))).toBe(true);
                expect(part.color).toMatch(/^#[0-9a-fA-F]{6}$/);
            }
        }
        expect(getDirectorProp("no-such-prop")).toBeNull();
        expect(getDirectorProp(null)).toBeNull();
    });

    test("filter by category and bilingual keyword", () => {
        expect(filterDirectorProps(null, "").length).toBe(DIRECTOR_PROPS.length);
        expect(filterDirectorProps("nature", "").every((prop) => prop.category === "nature")).toBe(true);
        expect(filterDirectorProps(null, "桌").map((prop) => prop.id)).toContain("table");
        expect(filterDirectorProps(null, "TABLE").map((prop) => prop.id)).toContain("table");
        expect(filterDirectorProps("vehicle", "桌")).toEqual([]);
    });
});

describe("director pose presets", () => {
    test("at least 8 presets, all joints within slider ranges", () => {
        expect(DIRECTOR_POSE_PRESETS.length).toBeGreaterThanOrEqual(8);
        expect(new Set(DIRECTOR_POSE_PRESETS.map((preset) => preset.id)).size).toBe(DIRECTOR_POSE_PRESETS.length);
        for (const required of ["stand", "walk", "sit", "wave", "point", "bow", "run", "crouch"]) {
            expect(DIRECTOR_POSE_PRESETS.some((preset) => preset.id === required)).toBe(true);
        }
        expect(DIRECTOR_JOINTS.map((joint) => joint.key).sort()).toEqual([...DIRECTOR_POSE_KEYS].sort());
        for (const preset of DIRECTOR_POSE_PRESETS) {
            for (const joint of DIRECTOR_JOINTS) {
                const deg = (preset.pose[joint.key] * 180) / Math.PI;
                expect(deg).toBeGreaterThanOrEqual(joint.minDeg);
                expect(deg).toBeLessThanOrEqual(joint.maxDeg);
            }
        }
    });
});
