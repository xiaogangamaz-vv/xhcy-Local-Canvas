// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { expect, test } from "bun:test";

import { planCanvasCapture, screenshotEncodeDecision, selectionScreenRect, SCREENSHOT_EDGE_LADDER, SCREENSHOT_MAX_DATA_URL_LENGTH, SCREENSHOT_MAX_EDGE } from "../src/lib/canvas/canvas-screenshot";

test("selection world bbox converts to a screen rect with the canvas viewport math", () => {
    const nodes = [
        { id: "a", position: { x: 10, y: 20 }, width: 100, height: 50 },
        { id: "b", position: { x: 200, y: 100 }, width: 100, height: 50 },
        { id: "c", position: { x: 999, y: 999 }, width: 10, height: 10 },
    ];
    // World bbox of a+b: x 10..300, y 20..150; screen = world * k + viewport offset.
    expect(selectionScreenRect(nodes, ["a", "b"], { x: 100, y: 50, k: 2 })).toEqual({ x: 120, y: 90, width: 580, height: 260 });
    expect(selectionScreenRect(nodes, [], { x: 0, y: 0, k: 1 })).toBeNull();
    expect(selectionScreenRect(nodes, ["missing"], { x: 0, y: 0, k: 1 })).toBeNull();
});

test("capture plan caps the longest edge and clamps the source rect into the container", () => {
    const full = planCanvasCapture({ width: 1600, height: 900 }, null);
    expect(full?.outputWidth).toBe(SCREENSHOT_MAX_EDGE);
    expect(full?.outputHeight).toBe(720);

    const partial = planCanvasCapture({ width: 800, height: 600 }, { x: 700, y: 500, width: 400, height: 400 });
    expect(partial?.source).toEqual({ x: 700, y: 500, width: 100, height: 100 });

    // Tiny regions are rejected instead of producing a useless screenshot.
    expect(planCanvasCapture({ width: 800, height: 600 }, { x: 0, y: 0, width: 4, height: 4 })).toBeNull();

    // Small regions may upscale at most 2x for legibility.
    const small = planCanvasCapture({ width: 800, height: 600 }, { x: 10, y: 10, width: 100, height: 50 });
    expect(small?.pixelRatio).toBe(2);
    expect(small?.outputWidth).toBe(200);
});

test("encode ladder steps down only while the JPEG dataUrl exceeds the size cap", () => {
    expect([...SCREENSHOT_EDGE_LADDER]).toEqual([1280, 896, 640]);
    expect(SCREENSHOT_EDGE_LADDER[0]).toBe(SCREENSHOT_MAX_EDGE);

    // At or under the cap: accept the current rung (boundary value included).
    expect(screenshotEncodeDecision(SCREENSHOT_MAX_DATA_URL_LENGTH, 0)).toBe("accept");
    expect(screenshotEncodeDecision(420_000, 2)).toBe("accept");

    // Over the cap with lower rungs left: step down.
    expect(screenshotEncodeDecision(SCREENSHOT_MAX_DATA_URL_LENGTH + 1, 0)).toBe("step-down");
    expect(screenshotEncodeDecision(2_400_000, 1)).toBe("step-down");

    // Over the cap on the last rung: keep it, flagged oversized.
    expect(screenshotEncodeDecision(SCREENSHOT_MAX_DATA_URL_LENGTH + 1, SCREENSHOT_EDGE_LADDER.length - 1)).toBe("accept-oversized");

    // Custom cap/ladder parameters are honoured.
    expect(screenshotEncodeDecision(100, 0, 50, 3)).toBe("step-down");
    expect(screenshotEncodeDecision(100, 2, 50, 3)).toBe("accept-oversized");
    expect(screenshotEncodeDecision(50, 0, 50, 3)).toBe("accept");
});
