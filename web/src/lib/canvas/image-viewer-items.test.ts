// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildImageViewerItems, resolveImageViewerIndex } from "./image-viewer-items";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return { type: CanvasNodeType.Image, title: partial.id, position: { x: 0, y: 0 }, width: 260, height: 200, ...partial } as CanvasNodeData;
}

const batch = node({
    id: "batch",
    metadata: {
        content: "primary.png",
        primaryImageId: "b2",
        images: [
            { id: "b1", content: "b1.png" },
            { id: "b2", content: "b2.png" },
            { id: "b3", content: "" },
        ],
    } as CanvasNodeData["metadata"],
});
const single = node({ id: "single", metadata: { content: "single.png" } as CanvasNodeData["metadata"] });
const text = node({ id: "text", type: CanvasNodeType.Text, metadata: { content: "hello" } as CanvasNodeData["metadata"] });
const empty = node({ id: "empty", metadata: {} as CanvasNodeData["metadata"] });

describe("buildImageViewerItems", () => {
    test("顺序即节点顺序，批量图展开逐张且跳过无内容项，非图片/空图不入列", () => {
        const items = buildImageViewerItems([single, text, batch, empty]);
        expect(items.map((item) => item.id)).toEqual(["single", "batch:b1", "batch:b2"]);
        expect(items[1]).toMatchObject({ nodeId: "batch", imageId: "b1", content: "b1.png" });
    });

    test("增删节点后按 ID 定位不串位", () => {
        const before = buildImageViewerItems([single, batch]);
        expect(resolveImageViewerIndex(before, "batch", null, "b2")).toBe(2);
        const afterDelete = buildImageViewerItems([batch]);
        expect(resolveImageViewerIndex(afterDelete, "batch", null, "b2")).toBe(1);
        expect(afterDelete[1].content).toBe("b2.png");
    });
});

describe("resolveImageViewerIndex", () => {
    const items = buildImageViewerItems([single, batch]);

    test("批量图节点面打开（无 imageId）定位主图，不回退第一张", () => {
        const index = resolveImageViewerIndex(items, "batch", null, "b2");
        expect(index).toBe(2);
        expect(items[index].content).toBe("b2.png");
    });

    test("主图无内容时定位该节点第一张有内容的图", () => {
        expect(resolveImageViewerIndex(items, "batch", null, "b3")).toBe(1);
        expect(resolveImageViewerIndex(items, "batch", null)).toBe(1);
    });

    test("带 imageId 精确命中那张", () => {
        expect(resolveImageViewerIndex(items, "batch", "b1")).toBe(1);
    });

    test("单图节点定位自身", () => {
        expect(resolveImageViewerIndex(items, "single", null)).toBe(0);
    });

    test("节点不在序列返回 -1（不打开），不钳成 0", () => {
        expect(resolveImageViewerIndex(items, "text", null)).toBe(-1);
        expect(resolveImageViewerIndex(items, "deleted", null)).toBe(-1);
        expect(resolveImageViewerIndex(items, null, null)).toBe(-1);
        expect(resolveImageViewerIndex(items, "batch", "gone")).toBe(-1);
    });
});
