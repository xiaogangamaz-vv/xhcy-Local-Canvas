// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, test } from "bun:test";

import { readSystemClipboard } from "./canvas-clipboard";

// NB-4 回归：剪贴板读权限被拒时，粘贴入口不许再抛未捕获的 NotAllowedError，
// 必须落成一个可判定的结果，由调用方给用户可见提示。
const originalNavigator = globalThis.navigator;

function stubClipboard(clipboard: unknown) {
    Object.defineProperty(globalThis, "navigator", { value: { clipboard }, configurable: true });
}

afterEach(() => {
    Object.defineProperty(globalThis, "navigator", { value: originalNavigator, configurable: true });
});

describe("readSystemClipboard", () => {
    test("permission denial resolves to a denied result instead of throwing", async () => {
        stubClipboard({
            read: async () => {
                throw new DOMException("Failed to execute 'read' on 'Clipboard': Read permission denied", "NotAllowedError");
            },
            readText: async () => {
                throw new DOMException("Read permission denied", "NotAllowedError");
            },
        });
        await expect(readSystemClipboard()).resolves.toEqual({ kind: "denied" });
    });

    test("an image item resolves to an image File", async () => {
        const blob = new Blob(["fake-png"], { type: "image/png" });
        stubClipboard({
            read: async () => [{ types: ["image/png"], getType: async () => blob }],
            readText: async () => "",
        });
        const result = await readSystemClipboard();
        expect(result.kind).toBe("image");
        if (result.kind === "image") {
            expect(result.file).toBeInstanceOf(File);
            expect(result.file.type).toBe("image/png");
        }
    });

    test("text-only clipboard resolves to text", async () => {
        stubClipboard({
            read: async () => [],
            readText: async () => "剪贴板文字",
        });
        await expect(readSystemClipboard()).resolves.toEqual({ kind: "text", text: "剪贴板文字" });
    });

    test("empty clipboard resolves to empty", async () => {
        stubClipboard({
            read: async () => [],
            readText: async () => "",
        });
        await expect(readSystemClipboard()).resolves.toEqual({ kind: "empty" });
    });

    test("missing clipboard API resolves to unavailable", async () => {
        stubClipboard(undefined);
        await expect(readSystemClipboard()).resolves.toEqual({ kind: "unavailable" });
    });
});
