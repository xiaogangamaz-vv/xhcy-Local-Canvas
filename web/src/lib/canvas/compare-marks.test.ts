// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { addMarkPoint, buildMarkManifest, compareOriginalUrl, replaceWithHistoryImage, sanitizeMarkPoints } from "./compare-marks";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const imageNode = (metadata: CanvasNodeData["metadata"]): CanvasNodeData => ({ id: "i1", type: CanvasNodeType.Image, title: "图", position: { x: 0, y: 0 }, width: 300, height: 300, metadata });

describe("compare-marks 对比/标记/历史替换", () => {
    test("标记消毒、钳制与上限", () => {
        expect(sanitizeMarkPoints([{ x: 0.5, y: 2 }, { x: "a", y: 0 }, null])).toEqual([{ x: 0.5, y: 1 }]);
        expect(addMarkPoint([], { x: -1, y: 0.25 })).toEqual([{ x: 0, y: 0.25 }]);
        const full = Array.from({ length: 12 }, () => ({ x: 0, y: 0 }));
        expect(addMarkPoint(full, { x: 0.5, y: 0.5 })).toBeNull();
    });

    test("标记清单编号与百分比", () => {
        const manifest = buildMarkManifest([{ x: 0.25, y: 0.5 }], "zh-CN");
        expect(manifest).toContain("标记1");
        expect(manifest).toContain("25%");
        expect(buildMarkManifest([], "zh-CN")).toBe("");
    });

    test("对比原图取首个参考，与当前图相同则无对比", () => {
        expect(compareOriginalUrl(imageNode({ content: "new.png", references: ["old.png", "x.png"] }))).toBe("old.png");
        expect(compareOriginalUrl(imageNode({ content: "same.png", references: ["same.png"] }))).toBeUndefined();
        expect(compareOriginalUrl(imageNode({ content: "new.png" }), "up.png")).toBe("up.png");
    });

    test("历史替换保留旧图进批次且目标设主", () => {
        const node = imageNode({ content: "cur.png", storageKey: "k-cur", images: [{ id: "a", status: "success", content: "cur.png", storageKey: "k-cur", naturalWidth: 1, naturalHeight: 1, bytes: 1, mimeType: "image/png" }], primaryImageId: "a" });
        const replaced = replaceWithHistoryImage(node, { id: "", content: "hist.png", storageKey: "k-hist" }, () => "slot-new");
        expect(replaced.metadata?.content).toBe("hist.png");
        expect(replaced.metadata?.images?.map((image) => image.content)).toEqual(["cur.png", "hist.png"]);
        expect(replaced.metadata?.primaryImageId).toBe(replaced.metadata?.images?.[1].id);
        expect(replaceWithHistoryImage(node, { id: "", content: "" }, () => "x")).toBe(node);
    });
});
