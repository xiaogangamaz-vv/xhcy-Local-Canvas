// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildJianyingProject, orderCanvasNodesForExport } from "./jianying-project";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

function videoNode(id: string, title: string, x: number, y: number, metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    return { id, type: CanvasNodeType.Video, title, position: { x, y }, width: 420, height: 236, metadata };
}

function connection(fromNodeId: string, toNodeId: string): CanvasConnection {
    return { id: `${fromNodeId}->${toNodeId}`, fromNodeId, toNodeId };
}

const ids = (nodes: CanvasNodeData[]) => nodes.map((node) => node.id);

describe("orderCanvasNodesForExport", () => {
    test("connection chain wins over title numbers", () => {
        const nodes = [videoNode("a", "镜03", 0, 0), videoNode("b", "镜01", 500, 0), videoNode("c", "镜02", 1000, 0)];
        const ordered = orderCanvasNodesForExport(nodes, [connection("a", "b"), connection("b", "c")]);
        expect(ids(ordered)).toEqual(["a", "b", "c"]);
    });

    test("title shot numbers order nodes without connections", () => {
        const nodes = [videoNode("a", "成片 · 03", 0, 0), videoNode("b", "成片 · 01", 500, 0), videoNode("c", "成片 · 02", 1000, 0)];
        expect(ids(orderCanvasNodesForExport(nodes, []))).toEqual(["b", "c", "a"]);
    });

    test("spatial reading order is the fallback (row bucket, then x)", () => {
        const nodes = [videoNode("right", "镜头", 500, 0), videoNode("left", "镜头", 0, 0), videoNode("below", "镜头", 0, 300)];
        expect(ids(orderCanvasNodesForExport(nodes, []))).toEqual(["left", "right", "below"]);
    });

    test("non-video nodes and their connections are ignored", () => {
        const text: CanvasNodeData = { id: "t", type: CanvasNodeType.Text, title: "镜00", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: {} };
        const nodes = [text, videoNode("b", "镜02", 500, 0), videoNode("a", "镜01", 0, 0)];
        expect(ids(orderCanvasNodesForExport(nodes, [connection("t", "b")]))).toEqual(["a", "b"]);
    });

    test("cycles fall back to appending the rest by the same key", () => {
        const nodes = [videoNode("a", "镜02", 0, 0), videoNode("b", "镜01", 500, 0), videoNode("c", "镜03", 1000, 0)];
        const ordered = orderCanvasNodesForExport(nodes, [connection("a", "b"), connection("b", "a")]);
        // c 无入边先出；a/b 成环，按镜号键追加 → b(01) 在 a(02) 前
        expect(ids(ordered)).toEqual(["c", "b", "a"]);
    });
});

describe("buildJianyingProject", () => {
    test("builds clips from stored metadata and sums the project", async () => {
        const nodes = [
            videoNode("b", "镜02", 500, 0, { storageKey: "video:b", durationMs: 6000, naturalWidth: 1280, naturalHeight: 720 }),
            videoNode("a", "镜01", 0, 0, { storageKey: "video:a", durationMs: 4000, naturalWidth: 1920, naturalHeight: 1080 }),
        ];
        const { project, skipped } = await buildJianyingProject(nodes, [], "短片");
        expect(skipped).toEqual([]);
        expect(project.fps).toBe(30);
        expect(project.width).toBe(1920);
        expect(project.height).toBe(1080);
        expect(project.durationSec).toBe(10);
        expect(project.clips.map((clip) => clip.nodeId)).toEqual(["a", "b"]);
        expect(project.clips[0]).toEqual({ nodeId: "a", title: "镜01", storageKey: "video:a", durationSec: 4, width: 1920, height: 1080 });
    });

    test("nodes without any source are skipped as having no material", async () => {
        const nodes = [videoNode("a", "镜01", 0, 0, {})];
        const { project, skipped } = await buildJianyingProject(nodes, [], "短片");
        expect(project.clips).toEqual([]);
        expect(project.width).toBe(0);
        expect(skipped).toEqual([{ nodeId: "a", title: "镜01", reason: "没有可用素材" }]);
    });

    test("nodes whose duration and size cannot be determined are skipped", async () => {
        // 测试环境没有可播放的媒体库/ DOM 探测结果，缺元数据的节点应进 skipped 而不是瞎凑。
        const nodes = [videoNode("a", "镜01", 0, 0, { storageKey: "video:missing" })];
        const { project, skipped } = await buildJianyingProject(nodes, [], "短片");
        expect(project.clips).toEqual([]);
        expect(skipped).toEqual([{ nodeId: "a", title: "镜01", reason: "缺少时长或尺寸" }]);
    });
});
