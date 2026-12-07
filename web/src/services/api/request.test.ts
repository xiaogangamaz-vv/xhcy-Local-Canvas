// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";
import { AxiosError } from "axios";

import i18n from "@/i18n";
import { readApiErrorMessage, readAxiosError } from "./request";

const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options) as string;

function axiosErrorWith(status: number, data: unknown) {
    return new AxiosError(`Request failed with status code ${status}`, "ERR_BAD_RESPONSE", undefined, undefined, { status, data } as never);
}

describe("readApiErrorMessage (shared api error body reader)", () => {
    test("extracts error.message from an upstream JSON body verbatim", () => {
        expect(readApiErrorMessage({ error: { message: "上游原文：余额不足" } })).toBe("上游原文：余额不足");
    });

    test("prefers msg over message over error over detail", () => {
        expect(readApiErrorMessage({ msg: "a", message: "b", error: "c", detail: "d" })).toBe("a");
        expect(readApiErrorMessage({ message: "b", error: "c", detail: "d" })).toBe("b");
        expect(readApiErrorMessage({ error: "c", detail: "d" })).toBe("c");
        expect(readApiErrorMessage({ detail: "d" })).toBe("d");
    });

    test("parses serialized JSON strings", () => {
        expect(readApiErrorMessage('{"error":{"message":"嵌套原文"}}')).toBe("嵌套原文");
    });

    test("treats an empty object payload as no message", () => {
        expect(readApiErrorMessage("{}")).toBe("");
        expect(readApiErrorMessage({})).toBe("");
        expect(readApiErrorMessage(null)).toBe("");
        expect(readApiErrorMessage(undefined)).toBe("");
    });

    test("flags HTML error pages instead of leaking markup", () => {
        expect(readApiErrorMessage("<html><body>Bad Gateway</body></html>")).toBe(apiText("htmlError", { preview: "<html><body>Bad Gateway</body></html>".slice(0, 80) + "..." }));
    });

    test("passes plain-text bodies through", () => {
        expect(readApiErrorMessage("plain upstream failure")).toBe("plain upstream failure");
    });
});

describe("readAxiosError (shared api error presenter)", () => {
    test("axios network failure maps to the networkUnreachable copy, not a generic fallback", () => {
        expect(readAxiosError(new AxiosError("Network Error", "ERR_NETWORK"), "兜底文案")).toBe(apiText("networkUnreachable"));
    });

    test("fetch TypeError (Failed to fetch) maps to the networkUnreachable copy", () => {
        expect(readAxiosError(new TypeError("Failed to fetch"), "兜底文案")).toBe(apiText("networkUnreachable"));
    });

    test("upstream response body message wins over status inference", () => {
        expect(readAxiosError(axiosErrorWith(400, { error: { message: "该模型只支持 1:1 尺寸" } }), "兜底文案")).toBe("该模型只支持 1:1 尺寸");
    });

    test("status inference covers the shared mapping", () => {
        expect(readAxiosError(axiosErrorWith(401, {}), "兜底文案")).toBe(apiText("authenticationFailed"));
        expect(readAxiosError(axiosErrorWith(403, {}), "兜底文案")).toBe(apiText("authenticationFailed"));
        expect(readAxiosError(axiosErrorWith(429, {}), "兜底文案")).toBe(apiText("rateLimited"));
        expect(readAxiosError(axiosErrorWith(404, {}), "兜底文案")).toBe(apiText("notFound"));
        expect(readAxiosError(axiosErrorWith(502, {}), "兜底文案")).toBe(apiText("badGateway"));
        expect(readAxiosError(axiosErrorWith(503, {}), "兜底文案")).toBe(apiText("serviceBusy"));
        expect(readAxiosError(axiosErrorWith(500, {}), "兜底文案")).toBe(apiText("httpFailed", { status: 500 }));
    });

    test("timeout maps to the caller-provided timeout copy key (image path)", () => {
        expect(readAxiosError(new AxiosError("timeout exceeded", "ECONNABORTED"), "兜底文案", { timeoutMessageKey: "imageTimeout" })).toBe(apiText("imageTimeout"));
    });

    test("cancellation maps to requestCanceled for both axios cancel and AbortError", () => {
        const canceled = new Error("canceled") as Error & { __CANCEL__?: boolean };
        canceled.__CANCEL__ = true;
        expect(readAxiosError(canceled, "兜底文案")).toBe(apiText("requestCanceled"));
        expect(readAxiosError(new DOMException("Aborted", "AbortError"), "兜底文案")).toBe(apiText("requestCanceled"));
    });

    test("plain Errors keep their message; non-Errors fall back", () => {
        expect(readAxiosError(new Error("普通错误原文"), "兜底文案")).toBe("普通错误原文");
        expect(readAxiosError("字符串错误", "兜底文案")).toBe("兜底文案");
        expect(readAxiosError(undefined, "兜底文案")).toBe("兜底文案");
    });
});
