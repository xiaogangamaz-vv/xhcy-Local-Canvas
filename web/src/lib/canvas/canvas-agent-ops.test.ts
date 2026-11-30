// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { applyCanvasAgentOps, type CanvasAgentSnapshot } from "./canvas-agent-ops";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(id: string, x: number, y: number, width = 340, height = 240): CanvasNodeData {
    return { id, type: CanvasNodeType.Text, title: id, position: { x, y }, width, height, metadata: {} } as CanvasNodeData;
}

function snapshot(nodes: CanvasNodeData[], connections: Array<{ id: string; fromNodeId: string; toNodeId: string }> = []): CanvasAgentSnapshot {
    return { projectId: "p", title: "p", nodes, connections, selectedNodeIds: [], viewport: { x: 0, y: 0, k: 1 } };
}

describe("applyCanvasAgentOps receipt and new ops", () => {
    test("insert_between rewires the connection through the new node", () => {
        const result = applyCanvasAgentOps(snapshot([node("a", 0, 0), node("b", 1000, 0)], [{ id: "c1", fromNodeId: "a", toNodeId: "b" }]), [
            { type: "insert_between", id: "mid", fromNodeId: "a", toNodeId: "b" },
        ]);
        expect(result.receipt?.applied).toBe(1);
        expect(result.receipt?.failed).toEqual([]);
        expect(result.nodes.map((item) => item.id)).toContain("mid");
        expect(result.connections.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`).sort()).toEqual(["a->mid", "mid->b"]);
        expect(result.receipt?.deletedConnectionIds).toEqual(["c1"]);
    });

    test("insert_between fails when there is no direct connection", () => {
        const result = applyCanvasAgentOps(snapshot([node("a", 0, 0), node("b", 1000, 0)]), [{ type: "insert_between", fromNodeId: "a", toNodeId: "b" }]);
        expect(result.receipt?.applied).toBe(0);
        expect(result.receipt?.failed[0]?.error).toContain("没有直连");
    });

    test("align_nodes left-aligns and distribute_nodes spaces evenly", () => {
        const base = snapshot([node("a", 100, 0, 100, 100), node("b", 300, 50, 100, 100), node("c", 900, 20, 100, 100)]);
        const aligned = applyCanvasAgentOps(base, [{ type: "align_nodes", ids: ["a", "b", "c"], align: "left" }]);
        expect(aligned.nodes.every((item) => item.position.x === 100)).toBe(true);
        const distributed = applyCanvasAgentOps(base, [{ type: "distribute_nodes", ids: ["a", "b", "c"], direction: "horizontal" }]);
        const xs = distributed.nodes.map((item) => item.position.x).sort((m, n) => m - n);
        // span 100..1000, three 100-wide nodes, gap = (900 - 300) / 2 = 300 → starts 100, 500, 900
        expect(xs).toEqual([100, 500, 900]);
    });

    test("sanitize coerces numeric-string coordinates instead of failing", () => {
        const result = applyCanvasAgentOps(snapshot([]), [{ type: "add_node", id: "n1", x: "120" as unknown as number, y: "30" as unknown as number }]);
        expect(result.receipt?.failed).toEqual([]);
        expect(result.nodes[0].position).toEqual({ x: 120, y: 30 });
    });

    test("unknown op types and self-connections are reported as failures", () => {
        const result = applyCanvasAgentOps(snapshot([node("a", 0, 0)]), [
            { type: "bogus_op" } as never,
            { type: "connect_nodes", fromNodeId: "a", toNodeId: "a" },
        ]);
        expect(result.receipt?.applied).toBe(0);
        expect(result.receipt?.failed.length).toBe(2);
        expect(result.receipt?.failed[0]?.error).toContain("未知操作类型");
        expect(result.receipt?.failed[1]?.error).toContain("自身");
    });
});
