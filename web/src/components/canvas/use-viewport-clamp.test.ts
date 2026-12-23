import { describe, expect, test } from "bun:test";
import { clampRectOffset } from "./use-viewport-clamp";

describe("clampRectOffset", () => {
    test("inside viewport needs no shift", () => {
        expect(clampRectOffset({ left: 100, top: 100, right: 360, bottom: 500 }, 1440, 900)).toEqual({ x: 0, y: 0 });
    });
    test("bottom-right overflow shifts back inside margin", () => {
        expect(clampRectOffset({ left: 1300, top: 800, right: 1560, bottom: 1200 }, 1440, 900)).toEqual({ x: -132, y: -312 });
    });
    test("top-left overflow shifts to margin", () => {
        expect(clampRectOffset({ left: -40, top: -20, right: 220, bottom: 380 }, 1440, 900)).toEqual({ x: 52, y: 32 });
    });
    test("oversized element pins to top-left margin", () => {
        const offset = clampRectOffset({ left: 100, top: 100, right: 2000, bottom: 1200 }, 1440, 900);
        expect(100 + offset.x).toBe(12);
        expect(100 + offset.y).toBe(12);
    });
});
