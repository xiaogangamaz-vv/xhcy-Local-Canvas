// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { fillStoryboardShotFromHistory, listStoryboardHistoryCandidates, missingDescriptionShotNos, renameStoryboardBoard, reorderGroupChildren, reorderStoryboardShots } from "./storyboard-board-edit";
import { readNodeStoryboardMirror, type StoryboardMirror, type StoryboardShotMirror } from "./storyboard-mirror";
import { filterSplitPieces, upscaleMultiplierTarget } from "./canvas-image-data";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const shot = (partial: Partial<StoryboardShotMirror> & { no: number }): StoryboardShotMirror => ({ state: "draft", title: `第${partial.no}镜画面`, ...partial });
const mirror = (shots: StoryboardShotMirror[]): StoryboardMirror => ({ version: 1, step: 3, confirmedSteps: [1], shots });

function node(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return { type: CanvasNodeType.Text, title: partial.id, position: { x: 0, y: 0 }, width: 320, height: 200, metadata: {}, ...partial } as CanvasNodeData;
}

function boardNode(shots: StoryboardShotMirror[], title = "我的自定义组名"): CanvasNodeData {
    return node({ id: "sb1", title, metadata: { storyboard: mirror(shots), prompt: "保留字段" } });
}

describe("reorderStoryboardShots", () => {
    test("reorders, renumbers, preserves custom group name and shot fields", () => {
        const nodes = [boardNode([shot({ no: 1, id: "s1", imageNodeId: "i1" }), shot({ no: 2, id: "s2", dialogue: "台词" }), shot({ no: 3, id: "s3" })]), node({ id: "i1", type: CanvasNodeType.Image, metadata: { content: "blob:i1" } })];
        const result = reorderStoryboardShots(nodes, "sb1", ["s3", "s1", "s2"]);
        expect(result.error).toBeUndefined();
        expect(result.nodes).not.toBe(nodes);
        expect(result.nodes[0].title).toBe("我的自定义组名");
        expect(result.nodes[0].metadata?.prompt).toBe("保留字段");
        expect(result.nodes[1]).toBe(nodes[1]);
        const next = readNodeStoryboardMirror(result.nodes[0])!;
        expect(next.shots.map((item) => [item.id, item.no])).toEqual([
            ["s3", 1],
            ["s1", 2],
            ["s2", 3],
        ]);
        expect(next.shots[1].imageNodeId).toBe("i1");
        expect(next.shots[2].dialogue).toBe("台词");
        expect(next.confirmedSteps).toEqual([1]);
        // 入参不被修改。
        expect(readNodeStoryboardMirror(nodes[0])!.shots.map((item) => item.id)).toEqual(["s1", "s2", "s3"]);
    });

    test("unchanged order returns the same array", () => {
        const nodes = [boardNode([shot({ no: 1, id: "s1" }), shot({ no: 2, id: "s2" })])];
        expect(reorderStoryboardShots(nodes, "sb1", ["s1", "s2"]).nodes).toBe(nodes);
    });

    test("rejects non-permutation key lists with a visible error", () => {
        const nodes = [boardNode([shot({ no: 1, id: "s1" }), shot({ no: 2, id: "s2" })])];
        for (const keys of [["s1"], ["s1", "s1"], ["s1", "nope"], ["s1", "s2", "s3"]]) {
            const result = reorderStoryboardShots(nodes, "sb1", keys);
            expect(result.nodes).toBe(nodes);
            expect(result.error).toContain("不一致");
        }
        expect(reorderStoryboardShots(nodes, "missing", ["s1", "s2"]).error).toContain("不存在");
    });

    test("missing description blocks reorder (batch C #11 not bypassed) and names the shot", () => {
        const nodes = [boardNode([shot({ no: 1, id: "s1" }), shot({ no: 2, id: "s2", title: "  " }), shot({ no: 3, id: "s3", title: undefined })])];
        expect(missingDescriptionShotNos(readNodeStoryboardMirror(nodes[0])!.shots)).toEqual([2, 3]);
        const result = reorderStoryboardShots(nodes, "sb1", ["s2", "s1", "s3"]);
        expect(result.nodes).toBe(nodes);
        expect(result.error).toContain("2、3");
        expect(result.error).toContain("缺少画面描述");
    });
});

describe("fillStoryboardShotFromHistory", () => {
    const base = () => [
        boardNode([shot({ no: 1, id: "s1", imageNodeId: "i1", state: "image_done" }), shot({ no: 2, id: "s2" })]),
        node({ id: "i1", type: CanvasNodeType.Image, metadata: { content: "blob:i1" } }),
        node({ id: "i2", type: CanvasNodeType.Image, metadata: { content: "blob:i2" } }),
        node({ id: "v1", type: CanvasNodeType.Video, metadata: { content: "blob:v1" } }),
        node({ id: "t1", metadata: { content: "文本" } }),
        node({ id: "i3", type: CanvasNodeType.Image, metadata: {} }),
    ];

    test("candidates are unreferenced image/video products with media", () => {
        expect(listStoryboardHistoryCandidates(base()).map((item) => item.id)).toEqual(["i2", "v1"]);
    });

    test("fills an empty shot with an image and advances state, group name kept", () => {
        const nodes = base();
        const result = fillStoryboardShotFromHistory(nodes, "sb1", "s2", "i2");
        expect(result.error).toBeUndefined();
        expect(result.nodes[0].title).toBe("我的自定义组名");
        const next = readNodeStoryboardMirror(result.nodes[0])!;
        expect(next.shots[1].imageNodeId).toBe("i2");
        expect(next.shots[1].state).toBe("image_done");
    });

    test("fills with a video as video_done; image fill does not downgrade video_done", () => {
        const nodes = base();
        const video = fillStoryboardShotFromHistory(nodes, "sb1", "s2", "v1");
        expect(readNodeStoryboardMirror(video.nodes[0])!.shots[1].state).toBe("video_done");
        const done = [boardNode([shot({ no: 1, id: "s1", videoNodeId: "v1", state: "video_done" })]), node({ id: "v1", type: CanvasNodeType.Video, metadata: { content: "blob:v1" } }), node({ id: "i9", type: CanvasNodeType.Image, metadata: { content: "blob:i9" } })];
        const image = fillStoryboardShotFromHistory(done, "sb1", "s1", "i9");
        expect(readNodeStoryboardMirror(image.nodes[0])!.shots[0].state).toBe("video_done");
    });

    test("rejects reused product, wrong type, unknown shot with visible errors", () => {
        const nodes = base();
        expect(fillStoryboardShotFromHistory(nodes, "sb1", "s2", "i1").error).toContain("已被第 1 镜引用");
        expect(fillStoryboardShotFromHistory(nodes, "sb1", "s2", "t1").error).toContain("图片或视频");
        expect(fillStoryboardShotFromHistory(nodes, "sb1", "nope", "i2").error).toContain("镜头不存在");
        expect(fillStoryboardShotFromHistory(nodes, "sb1", "s2", "ghost").error).toContain("产物节点不存在");
    });
});

describe("renameStoryboardBoard", () => {
    test("renames, trims, rejects empty", () => {
        const nodes = [boardNode([shot({ no: 1, id: "s1" })])];
        expect(renameStoryboardBoard(nodes, "sb1", " 新组名 ").nodes[0].title).toBe("新组名");
        expect(renameStoryboardBoard(nodes, "sb1", "  ").error).toContain("不能为空");
        expect(renameStoryboardBoard(nodes, "sb1", "我的自定义组名").nodes).toBe(nodes);
    });
});

describe("reorderGroupChildren", () => {
    const grouped = () => [
        node({ id: "g1", type: CanvasNodeType.Group, title: "故事板组" }),
        node({ id: "a", type: CanvasNodeType.Image, position: { x: 0, y: 0 }, metadata: { groupId: "g1", content: "blob:a" } }),
        node({ id: "b", type: CanvasNodeType.Image, position: { x: 200, y: 0 }, metadata: { groupId: "g1", content: "blob:b" } }),
        node({ id: "c", type: CanvasNodeType.Image, position: { x: 0, y: 200 }, metadata: { groupId: "g1", content: "blob:c" } }),
        node({ id: "outside", type: CanvasNodeType.Image, position: { x: 900, y: 900 }, metadata: { content: "blob:o" } }),
    ];

    test("dragging inside the group makes others yield into reading-order slots, group name kept", () => {
        const nodes = grouped();
        const result = reorderGroupChildren(nodes, "g1", ["c", "a", "b"]);
        expect(result.error).toBeUndefined();
        const byId = new Map(result.nodes.map((item) => [item.id, item]));
        expect(byId.get("c")!.position).toEqual({ x: 0, y: 0 });
        expect(byId.get("a")!.position).toEqual({ x: 200, y: 0 });
        expect(byId.get("b")!.position).toEqual({ x: 0, y: 200 });
        expect(byId.get("g1")!.title).toBe("故事板组");
        expect(byId.get("outside")).toBe(nodes[4]);
        expect(byId.get("a")!.metadata?.groupId).toBe("g1");
    });

    test("rejects non-permutation and unknown group", () => {
        const nodes = grouped();
        expect(reorderGroupChildren(nodes, "g1", ["a", "b"]).error).toContain("不一致");
        expect(reorderGroupChildren(nodes, "nope", []).error).toContain("不存在");
        expect(reorderGroupChildren(nodes, "g1", ["a", "b", "c"]).nodes).toBe(nodes);
    });
});

describe("grid cell helpers", () => {
    test("filterSplitPieces sends all or a single cell; missing cell is empty", () => {
        const pieces = [
            { row: 0, column: 0, dataUrl: "a" },
            { row: 0, column: 1, dataUrl: "b" },
            { row: 1, column: 0, dataUrl: "c" },
        ];
        expect(filterSplitPieces(pieces).length).toBe(3);
        expect(filterSplitPieces(pieces, { row: 0, column: 1 })).toEqual([pieces[1]]);
        expect(filterSplitPieces(pieces, { row: 5, column: 5 })).toEqual([]);
    });

    test("upscaleMultiplierTarget scales and caps at 4K", () => {
        expect(upscaleMultiplierTarget(512, 2)).toBe(1024);
        expect(upscaleMultiplierTarget(1500, 4)).toBe(4096);
        expect(upscaleMultiplierTarget(4096, 2)).toBe(4096);
        expect(upscaleMultiplierTarget(0, 2)).toBe(0);
        expect(upscaleMultiplierTarget(512, 1)).toBe(512);
    });
});
