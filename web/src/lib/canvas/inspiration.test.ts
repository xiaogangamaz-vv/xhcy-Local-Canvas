// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { findFreeNodePosition, isInspirationFillTarget, planInspirationApply, type InspirationItem } from "./inspiration";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(id: string, type: CanvasNodeType, x = 0, y = 0, metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    return { id, type, title: id, position: { x, y }, width: 340, height: 240, metadata: { status: "idle", ...metadata } };
}

let seq = 0;
const createId = () => `new-${++seq}`;
const promptItem: InspirationItem = { id: "p1", category: "prompt", title: "山水提示词", text: "云雾缭绕的山水", applyMode: "replace" };
const styleItem: InspirationItem = { id: "s1", category: "style", title: "电影感", text: "电影感构图与调色", applyMode: "append" };

describe("灵感面板落点", () => {
    test("填入配置节点：提示词整段替换且 prompt/composerContent 双写", () => {
        const target = node("cfg", CanvasNodeType.Config, 500, 0, { prompt: "旧", composerContent: "旧" });
        const result = planInspirationApply({ nodes: [target], connections: [], selectedNodeId: "cfg", center: { x: 0, y: 0 }, request: { item: promptItem, landing: "fill" }, createId });
        expect(result.ok).toBe(true);
        expect(result.nodes[0].metadata?.prompt).toBe("云雾缭绕的山水");
        expect(result.nodes[0].metadata?.composerContent).toBe("云雾缭绕的山水");
        expect(result.selectedNodeIds).toEqual(["cfg"]);
    });

    test("填入文本节点：风格片段追加，已含不重复", () => {
        const target = node("txt", CanvasNodeType.Text, 0, 0, { content: "一个故事" });
        const first = planInspirationApply({ nodes: [target], connections: [], selectedNodeId: "txt", center: { x: 0, y: 0 }, request: { item: styleItem, landing: "fill" }, createId });
        expect(first.nodes[0].metadata?.content).toBe("一个故事\n电影感构图与调色");
        const second = planInspirationApply({ nodes: first.nodes, connections: [], selectedNodeId: "txt", center: { x: 0, y: 0 }, request: { item: styleItem, landing: "fill" }, createId });
        expect(second.ok).toBe(true);
        expect(second.message).toContain("未重复添加");
        expect(second.nodes).toBe(first.nodes);
    });

    test("填入无合格选中节点：失败显形且不改节点", () => {
        const group = node("grp", CanvasNodeType.Group);
        expect(isInspirationFillTarget(group)).toBe(false);
        const result = planInspirationApply({ nodes: [group], connections: [], selectedNodeId: "grp", center: { x: 0, y: 0 }, request: { item: promptItem, landing: "fill" }, createId });
        expect(result.ok).toBe(false);
        expect(result.nodes[0]).toBe(group);
        expect(result.message).toContain("未选中可填入");
    });

    test("新建文本节点：落在选中节点左侧并连线", () => {
        const target = node("cfg", CanvasNodeType.Config, 1000, 100);
        const result = planInspirationApply({ nodes: [target], connections: [], selectedNodeId: "cfg", center: { x: 0, y: 0 }, request: { item: promptItem, landing: "new-node" }, createId });
        expect(result.ok).toBe(true);
        expect(result.connected).toBe(true);
        const created = result.nodes.find((item) => item.id === result.createdNodeId);
        expect(created?.type).toBe(CanvasNodeType.Text);
        expect(created?.metadata?.content).toBe("云雾缭绕的山水");
        expect(created!.position.x + created!.width).toBeLessThan(target.position.x);
        expect(result.connections).toHaveLength(1);
        expect(result.connections[0]).toMatchObject({ fromNodeId: created!.id, toNodeId: "cfg" });
    });

    test("新建避让：期望位置被占时挪到不重叠处", () => {
        const blocker = node("block", CanvasNodeType.Text, 564, 100);
        const target = node("cfg", CanvasNodeType.Config, 1000, 100);
        const result = planInspirationApply({ nodes: [blocker, target], connections: [], selectedNodeId: "cfg", center: { x: 0, y: 0 }, request: { item: promptItem, landing: "new-node" }, createId });
        const created = result.nodes.find((item) => item.id === result.createdNodeId)!;
        const overlap =
            created.position.x < blocker.position.x + blocker.width && blocker.position.x < created.position.x + created.width && created.position.y < blocker.position.y + blocker.height && blocker.position.y < created.position.y + created.height;
        expect(overlap).toBe(false);
    });

    test("新建连到分组：节点照建、未连线原因明示", () => {
        const group = node("grp", CanvasNodeType.Group, 1000, 0);
        const result = planInspirationApply({ nodes: [group], connections: [], selectedNodeId: "grp", center: { x: 0, y: 0 }, request: { item: promptItem, landing: "new-node" }, createId });
        expect(result.ok).toBe(true);
        expect(result.connected).toBe(false);
        expect(result.connections).toHaveLength(0);
        expect(result.message).toContain("未与「grp」连线");
    });

    test("无选中新建：落画布中心附近、不连线", () => {
        const result = planInspirationApply({ nodes: [], connections: [], selectedNodeId: null, center: { x: 500, y: 400 }, request: { item: styleItem, landing: "new-node" }, createId });
        const created = result.nodes[0];
        expect(created.position).toEqual({ x: 500 - 170, y: 400 - 120 });
        expect(result.message).toContain("未连线");
    });

    test("findFreeNodePosition 空画布原样返回期望位置", () => {
        expect(findFreeNodePosition({ x: 10, y: 20 }, { width: 340, height: 240 }, [])).toEqual({ x: 10, y: 20 });
    });
});
