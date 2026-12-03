// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { summarizeBatchImages } from "./batch-summary";
import type { CanvasNodeImage } from "@/types/canvas";

function image(id: string, status: CanvasNodeImage["status"]): CanvasNodeImage {
    return { id, status, content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" };
}

describe("summarizeBatchImages", () => {
    test("空组全零", () => {
        expect(summarizeBatchImages([])).toEqual({ total: 0, succeeded: 0, failed: 0, generating: 0, settled: 0 });
    });

    test("按状态计数，settled = 成功 + 失败", () => {
        const summary = summarizeBatchImages([image("a", "success"), image("b", "success"), image("c", "error"), image("d", "loading")]);
        expect(summary).toEqual({ total: 4, succeeded: 2, failed: 1, generating: 1, settled: 3 });
    });

    test("全部成功时 generating/failed 为 0", () => {
        const summary = summarizeBatchImages([image("a", "success"), image("b", "success")]);
        expect(summary).toEqual({ total: 2, succeeded: 2, failed: 0, generating: 0, settled: 2 });
    });

    test("未知/空状态不计入任何一类，但计入 total", () => {
        const summary = summarizeBatchImages([image("a", "idle"), image("b", "success")]);
        expect(summary.total).toBe(2);
        expect(summary.succeeded).toBe(1);
        expect(summary.settled).toBe(1);
    });
});
