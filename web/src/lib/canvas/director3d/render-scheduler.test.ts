// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { createDirectorRenderScheduler, directorPixelRatio } from "./render-scheduler";

/** 手动帧泵：requestFrame 只登记回调，pump() 才执行，模拟 rAF 时序。 */
function harness(renderImpl?: () => void) {
    let nextId = 1;
    const pending = new Map<number, () => void>();
    let renders = 0;
    const scheduler = createDirectorRenderScheduler({
        requestFrame: (callback) => {
            const id = nextId++;
            pending.set(id, callback);
            return id;
        },
        cancelFrame: (id) => {
            pending.delete(id);
        },
        render: () => {
            renders++;
            renderImpl?.();
        },
    });
    return {
        scheduler,
        pendingCount: () => pending.size,
        renderCount: () => renders,
        pump: () => {
            const callbacks = [...pending.values()];
            pending.clear();
            for (const callback of callbacks) callback();
        },
    };
}

describe("director render scheduler (on-demand)", () => {
    test("static scene renders zero frames until invalidated", () => {
        const h = harness();
        h.pump();
        expect(h.renderCount()).toBe(0);
        expect(h.pendingCount()).toBe(0);
        expect(h.scheduler.isDirty()).toBe(false);
    });

    test("invalidate schedules exactly one frame and coalesces repeats", () => {
        const h = harness();
        h.scheduler.invalidate();
        h.scheduler.invalidate();
        h.scheduler.invalidate();
        expect(h.pendingCount()).toBe(1);
        h.pump();
        expect(h.renderCount()).toBe(1);
        expect(h.scheduler.isDirty()).toBe(false);
        // 画完后无新失效不再排帧（静态 ≈0 开销）。
        h.pump();
        expect(h.renderCount()).toBe(1);
        expect(h.pendingCount()).toBe(0);
    });

    test("invalidate during render schedules the next frame instead of being swallowed", () => {
        let h: ReturnType<typeof harness>;
        h = harness(() => {
            if (h.renderCount() === 1) h.scheduler.invalidate();
        });
        h.scheduler.invalidate();
        h.pump();
        expect(h.renderCount()).toBe(1);
        expect(h.pendingCount()).toBe(1);
        h.pump();
        expect(h.renderCount()).toBe(2);
        expect(h.pendingCount()).toBe(0);
    });

    test("suspended keeps dirty without scheduling; resume repaints once", () => {
        const h = harness();
        h.scheduler.setSuspended(true);
        h.scheduler.invalidate();
        expect(h.pendingCount()).toBe(0);
        expect(h.scheduler.isDirty()).toBe(true);
        h.pump();
        expect(h.renderCount()).toBe(0);
        h.scheduler.setSuspended(false);
        expect(h.pendingCount()).toBe(1);
        h.pump();
        expect(h.renderCount()).toBe(1);
        expect(h.scheduler.isDirty()).toBe(false);
    });

    test("suspending cancels an already queued frame but retains dirty", () => {
        const h = harness();
        h.scheduler.invalidate();
        expect(h.pendingCount()).toBe(1);
        h.scheduler.setSuspended(true);
        expect(h.pendingCount()).toBe(0);
        h.pump();
        expect(h.renderCount()).toBe(0);
        h.scheduler.setSuspended(false);
        h.pump();
        expect(h.renderCount()).toBe(1);
    });

    test("invisible behaves like suspended; visible again repaints retained dirty", () => {
        const h = harness();
        h.scheduler.setVisible(false);
        h.scheduler.invalidate();
        expect(h.pendingCount()).toBe(0);
        h.pump();
        expect(h.renderCount()).toBe(0);
        h.scheduler.setVisible(true);
        h.pump();
        expect(h.renderCount()).toBe(1);
    });

    test("suspended and invisible must both clear before repainting", () => {
        const h = harness();
        h.scheduler.setSuspended(true);
        h.scheduler.setVisible(false);
        h.scheduler.invalidate();
        h.scheduler.setSuspended(false);
        expect(h.pendingCount()).toBe(0);
        h.scheduler.setVisible(true);
        expect(h.pendingCount()).toBe(1);
        h.pump();
        expect(h.renderCount()).toBe(1);
    });

    test("resume with no dirty schedules nothing", () => {
        const h = harness();
        h.scheduler.setSuspended(true);
        h.scheduler.setSuspended(false);
        h.scheduler.setVisible(false);
        h.scheduler.setVisible(true);
        expect(h.pendingCount()).toBe(0);
        h.pump();
        expect(h.renderCount()).toBe(0);
    });

    test("dispose cancels pending frame and ignores later invalidations", () => {
        const h = harness();
        h.scheduler.invalidate();
        h.scheduler.dispose();
        expect(h.pendingCount()).toBe(0);
        h.scheduler.invalidate();
        h.scheduler.setSuspended(false);
        h.scheduler.setVisible(true);
        expect(h.pendingCount()).toBe(0);
        h.pump();
        expect(h.renderCount()).toBe(0);
    });
});

describe("director pixel ratio", () => {
    test("editor cap 2, card preview cap 1.5", () => {
        expect(directorPixelRatio(2, 2)).toBe(2);
        expect(directorPixelRatio(3, 2)).toBe(2);
        expect(directorPixelRatio(2, 1.5)).toBe(1.5);
        expect(directorPixelRatio(1.25, 1.5)).toBe(1.25);
        expect(directorPixelRatio(1, 1.5)).toBe(1);
    });

    test("degenerate dpr falls back to 1", () => {
        expect(directorPixelRatio(0, 2)).toBe(1);
        expect(directorPixelRatio(Number.NaN, 1.5)).toBe(1);
    });
});
