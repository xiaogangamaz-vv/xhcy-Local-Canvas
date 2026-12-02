// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { CanvasNodeType, type CanvasNodeData, type CanvasNodeImage } from "@/types/canvas";
import { copyNodeImageToClipboard, dataUrlToBlob, planClipboardWrite, primaryImageSource } from "./canvas-copy-image";

const node = (partial: Partial<CanvasNodeData> & { id: string; type: CanvasNodeData["type"] }): CanvasNodeData => ({
    title: "",
    position: { x: 0, y: 0 },
    width: 200,
    height: 200,
    ...partial,
});

const capable = { hasWrite: true, hasClipboardItem: true };

const batchImage = (partial: Partial<CanvasNodeImage> & { id: string }): CanvasNodeImage => ({
    status: "success",
    content: "",
    naturalWidth: 100,
    naturalHeight: 100,
    bytes: 10,
    mimeType: "image/png",
    ...partial,
});

describe("planClipboardWrite", () => {
    test("PNG 原图在能力齐全时直写原字节", () => {
        expect(planClipboardWrite("image/png", capable)).toEqual({ action: "write", mode: "direct" });
    });

    test("非 PNG 格式改为解码重编码为 PNG", () => {
        expect(planClipboardWrite("image/jpeg", capable)).toEqual({ action: "write", mode: "reencode" });
        expect(planClipboardWrite("image/webp", capable)).toEqual({ action: "write", mode: "reencode" });
        expect(planClipboardWrite("", capable)).toEqual({ action: "write", mode: "reencode" });
    });

    test("缺 clipboard.write 或 ClipboardItem 时判为不支持", () => {
        expect(planClipboardWrite("image/png", { hasWrite: false, hasClipboardItem: true })).toEqual({ action: "error", reason: "unsupported" });
        expect(planClipboardWrite("image/png", { hasWrite: true, hasClipboardItem: false })).toEqual({ action: "error", reason: "unsupported" });
        expect(planClipboardWrite("image/jpeg", { hasWrite: false, hasClipboardItem: false })).toEqual({ action: "error", reason: "unsupported" });
    });
});

describe("primaryImageSource", () => {
    test("单图节点取节点自身的 content 与 storageKey", () => {
        const single = node({ id: "img-1", type: CanvasNodeType.Image, metadata: { content: "data:image/png;base64,AAA", storageKey: "image:a" } });
        expect(primaryImageSource(single)).toEqual({ content: "data:image/png;base64,AAA", storageKey: "image:a" });
    });

    test("批量图组取 primaryImageId 指向的条目", () => {
        const batch = node({
            id: "img-2",
            type: CanvasNodeType.Image,
            metadata: {
                content: "data:image/png;base64,ROOT",
                primaryImageId: "b",
                images: [batchImage({ id: "a", content: "data:image/png;base64,A", storageKey: "image:a" }), batchImage({ id: "b", content: "data:image/jpeg;base64,B", storageKey: "image:b", mimeType: "image/jpeg" })],
            },
        });
        expect(primaryImageSource(batch)).toEqual({ content: "data:image/jpeg;base64,B", storageKey: "image:b" });
    });

    test("批量图组未指定主图时取第一张，主图条目缺字段时回落节点自身", () => {
        const batch = node({
            id: "img-3",
            type: CanvasNodeType.Image,
            metadata: {
                content: "data:image/png;base64,ROOT",
                storageKey: "image:root",
                images: [batchImage({ id: "a", content: "" }), batchImage({ id: "b", content: "data:image/png;base64,B" })],
            },
        });
        expect(primaryImageSource(batch)).toEqual({ content: "data:image/png;base64,ROOT", storageKey: "image:root" });
    });

    test("没有任何图片来源时返回 undefined", () => {
        expect(primaryImageSource(node({ id: "img-4", type: CanvasNodeType.Image, metadata: {} }))).toBeUndefined();
        expect(primaryImageSource(node({ id: "txt-1", type: CanvasNodeType.Text, metadata: { content: "文字" } }))).toBeUndefined();
    });
});

describe("dataUrlToBlob", () => {
    test("base64 dataUrl 解出原始字节与类型", async () => {
        const blob = dataUrlToBlob("data:image/png;base64,iVBORw0KGgo=");
        expect(blob?.type).toBe("image/png");
        expect(blob?.size).toBe(8);
        expect(new Uint8Array((await blob?.arrayBuffer()) || new ArrayBuffer(0))).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    });

    test("非法 dataUrl 返回 null", () => {
        expect(dataUrlToBlob("https://example.com/a.png")).toBeNull();
        expect(dataUrlToBlob("data:image/png;base64")).toBeNull();
    });
});

describe("copyNodeImageToClipboard 的报错口径", () => {
    test("没有图片来源时抛明确中文错误", async () => {
        const empty = node({ id: "img-5", type: CanvasNodeType.Image, metadata: {} });
        await expect(copyNodeImageToClipboard(empty)).rejects.toThrow("没有可复制的原图");
    });
});
