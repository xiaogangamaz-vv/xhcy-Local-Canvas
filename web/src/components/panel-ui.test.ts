// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { pageWindow } from "./panel-ui";

describe("pageWindow", () => {
    test("short lists show every page", () => {
        expect(pageWindow(1, 1)).toEqual([1]);
        expect(pageWindow(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    });

    test("long lists keep head, tail and current neighbourhood with gaps", () => {
        expect(pageWindow(1, 20)).toEqual([1, 2, -1, 19, 20]);
        expect(pageWindow(10, 20)).toEqual([1, 2, -1, 9, 10, 11, -1, 19, 20]);
        expect(pageWindow(20, 20)).toEqual([1, 2, -1, 19, 20]);
    });

    test("never duplicates or goes out of range", () => {
        for (let page = 1; page <= 30; page += 1) {
            const windowed = pageWindow(page, 30).filter((value) => value > 0);
            expect(new Set(windowed).size).toBe(windowed.length);
            expect(Math.min(...windowed)).toBe(1);
            expect(Math.max(...windowed)).toBe(30);
            expect(windowed).toContain(page);
        }
    });
});
