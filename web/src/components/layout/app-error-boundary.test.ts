// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { routeErrorMessage } from "./app-error-boundary";

// PT-213：路由内渲染错误由根路由 errorElement（RouteErrorBoundary）接住，兜底屏显示的
// 错误原文来自 routeErrorMessage；三种抛值形态都要压成可读文本，不能再落回默认英文页。
describe("routeErrorMessage", () => {
    test("渲染错误（Error）显示 message 原文", () => {
        const error = new Error("Objects are not valid as a React child (found: object with keys {boom})");
        expect(routeErrorMessage(error)).toContain("Objects are not valid as a React child");
    });

    test("路由响应错误显示 status + statusText + data", () => {
        const error = { status: 404, statusText: "Not Found", internal: false, data: "no such canvas" };
        expect(routeErrorMessage(error)).toBe("404 Not Found\nno such canvas");
    });

    test("非 Error 抛值转字符串，不抛错", () => {
        expect(routeErrorMessage("boom")).toBe("boom");
        expect(routeErrorMessage(null)).toBe("null");
        expect(routeErrorMessage(undefined)).toBe("undefined");
    });
});
