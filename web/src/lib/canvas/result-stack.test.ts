// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { applyStackSlot, createStackSlots, deleteStackSlot, keepOnlyPrimaryResult, nodeStackCount, sanitizeRating, setStackPrimary, stackPageTarget, summarizeStack } from "./result-stack";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { applyShotReview, readNodeStoryboardMirror } from "./storyboard-mirror";

function videoNode(slots = createStackSlots(["a", "b", "c"])): CanvasNodeData {
    return { id: "v1", type: CanvasNodeType.Video, title: "v", position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { status: "loading", videos: slots, primaryVideoId: "a", count: slots.length } };
}

describe("result-stack 多结果堆叠", () => {
    test("槽位回填：主槽位成功同步镜像，非主成功不抢主位", () => {
        const afterB = applyStackSlot(videoNode(), "b", { status: "success", content: "b.mp4", storageKey: "kb" });
        // 主槽位 a 无内容，首个成功 b 自动升主
        expect(afterB.metadata?.primaryVideoId).toBe("b");
        expect(afterB.metadata?.content).toBe("b.mp4");
        const afterA = applyStackSlot(afterB, "a", { status: "success", content: "a.mp4" });
        expect(afterA.metadata?.primaryVideoId).toBe("b");
        expect(afterA.metadata?.content).toBe("b.mp4");
        expect(afterA.metadata?.status).toBe("success");
    });

    test("全部失败：节点 error 且带首个失败原文；单槽失败不连坐", () => {
        let node = applyStackSlot(videoNode(), "a", { status: "error", errorDetails: "上游 400 原文" });
        expect(node.metadata?.status).toBe("loading");
        node = applyStackSlot(node, "b", { status: "error", errorDetails: "b 失败" });
        node = applyStackSlot(node, "c", { status: "error", errorDetails: "c 失败" });
        expect(node.metadata?.status).toBe("error");
        expect(node.metadata?.errorDetails).toBe("上游 400 原文");
    });

    test("设主/翻页/删槽：主位顺延与镜像同步", () => {
        let node = videoNode([
            { id: "a", status: "success", content: "a.mp4" },
            { id: "b", status: "success", content: "b.mp4", storageKey: "kb" },
            { id: "c", status: "error", content: "", errorDetails: "x" },
        ]);
        node = { ...node, metadata: { ...node.metadata, content: "a.mp4" } };
        expect(stackPageTarget(node, 1)).toBe("b");
        node = setStackPrimary(node, "b");
        expect(node.metadata?.content).toBe("b.mp4");
        expect(node.metadata?.storageKey).toBe("kb");
        // 无内容槽位不能设主
        expect(setStackPrimary(node, "c").metadata?.primaryVideoId).toBe("b");
        node = deleteStackSlot(node, "b");
        expect(node.metadata?.primaryVideoId).toBe("a");
        expect(node.metadata?.content).toBe("a.mp4");
        expect(nodeStackCount(node)).toBe(2);
    });

    test("删除其他结果：四类统一只留主结果，非堆叠原样返回", () => {
        const video = keepOnlyPrimaryResult(videoNode([
            { id: "a", status: "success", content: "a.mp4" },
            { id: "b", status: "success", content: "b.mp4" },
        ]));
        expect(video.metadata?.videos).toHaveLength(1);
        expect(video.metadata?.count).toBe(1);
        const image: CanvasNodeData = { id: "i1", type: CanvasNodeType.Image, title: "i", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { primaryImageId: "b", images: [{ id: "a", status: "success", content: "a.png", naturalWidth: 1, naturalHeight: 1, bytes: 1, mimeType: "image/png" }, { id: "b", status: "success", content: "b.png", naturalWidth: 1, naturalHeight: 1, bytes: 1, mimeType: "image/png" }] } };
        expect(keepOnlyPrimaryResult(image).metadata?.images?.[0].id).toBe("b");
        const single = videoNode([{ id: "a", status: "success", content: "a.mp4" }]);
        expect(keepOnlyPrimaryResult(single)).toBe(single);
    });

    test("汇总与评分消毒", () => {
        expect(summarizeStack([{ status: "success" }, { status: "error" }, { status: "loading" }])).toEqual({ total: 3, succeeded: 1, failed: 1, generating: 1, settled: 2 });
        expect(sanitizeRating(5)).toBe(5);
        expect(sanitizeRating(0)).toBeUndefined();
        expect(sanitizeRating(3.5)).toBeUndefined();
        expect(sanitizeRating("4")).toBeUndefined();
    });
});

describe("C2 采用版与预览/重做/评分独立", () => {
    test("采用 V2 后预览 V3、生成 V4、评分，都不改采用版", () => {
        const slot = (id: string) => ({ id, status: "success" as const, content: `blob:${id}`, storageKey: `video:${id}`, durationMs: 5000 });
        const video: CanvasNodeData = { id: "v1", type: CanvasNodeType.Video, title: "镜1", position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { status: "success", content: "blob:s2", storageKey: "video:s2", primaryVideoId: "s2", videos: [slot("s1"), slot("s2"), slot("s3")] } };
        const board: CanvasNodeData = { id: "board", type: CanvasNodeType.Text, title: "分镜表", position: { x: 0, y: 0 }, width: 320, height: 200, metadata: { storyboard: { version: 1, step: 4, confirmedSteps: [], shots: [{ id: "shot-1", no: 1, state: "video_done", videoNodeId: "v1" }] } } };
        const adopted = applyShotReview([board, video], "board", "shot-1", { adopted: { nodeId: "v1", slotId: "s2", storageKey: "video:s2" } });
        expect(adopted.error).toBeUndefined();
        // 预览切到 V3（主槽变化）、重做生成 V4 入槽、节点评分 5 星。
        let nextVideo = setStackPrimary(video, "s3");
        nextVideo = { ...nextVideo, metadata: { ...nextVideo.metadata, rating: 5, videos: [...(nextVideo.metadata?.videos || []), slot("s4")] } };
        const nodes = [adopted.nodes[0], nextVideo];
        expect(readNodeStoryboardMirror(nodes[0])?.shots[0].review?.adopted).toEqual({ nodeId: "v1", slotId: "s2", storageKey: "video:s2" });
        expect(nextVideo.metadata?.primaryVideoId).toBe("s3");
    });
});
