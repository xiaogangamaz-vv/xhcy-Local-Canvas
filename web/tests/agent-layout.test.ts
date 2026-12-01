// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { expect, test } from "bun:test";

import { layoutAgentCreatedNodes, type AgentLayoutNode } from "../src/lib/canvas/agent-layout";

test("20 chain nodes stacked at one point come out non-overlapping and in chain order", () => {
    const nodes: AgentLayoutNode[] = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, width: 340, height: 240, x: 100, y: 100 }));
    const edges = nodes.slice(1).map((node, i) => ({ fromNodeId: `n${i}`, toNodeId: node.id }));
    const positions = layoutAgentCreatedNodes(nodes, edges);
    expect(positions.size).toBe(20);
    const placed = nodes.map((node) => ({ ...node, ...(positions.get(node.id) as { x: number; y: number }) }));
    for (let i = 0; i < placed.length; i += 1) {
        for (let j = i + 1; j < placed.length; j += 1) {
            const a = placed[i];
            const b = placed[j];
            const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
            expect(overlap).toBe(false);
        }
    }
    // A pure chain under LR layout flows strictly left to right.
    for (let i = 1; i < placed.length; i += 1) expect(placed[i].x).toBeGreaterThan(placed[i - 1].x);
    // The layout bounding box is anchored at the batch's original min x/y.
    expect(Math.min(...placed.map((node) => node.x))).toBe(100);
    expect(Math.min(...placed.map((node) => node.y))).toBe(100);
});

test("branching nodes stay non-overlapping and existing anchor is respected", () => {
    const nodes: AgentLayoutNode[] = [
        { id: "root", width: 200, height: 100, x: -50, y: 30 },
        { id: "left", width: 200, height: 100, x: -50, y: 30 },
        { id: "right", width: 200, height: 100, x: -50, y: 30 },
    ];
    const positions = layoutAgentCreatedNodes(nodes, [
        { fromNodeId: "root", toNodeId: "left" },
        { fromNodeId: "root", toNodeId: "right" },
    ]);
    const placed = nodes.map((node) => ({ ...node, ...(positions.get(node.id) as { x: number; y: number }) }));
    const [root, left, right] = placed;
    expect(left.x).toBeGreaterThan(root.x);
    expect(right.x).toBeGreaterThan(root.x);
    expect(left.y === right.y).toBe(false);
    expect(Math.min(...placed.map((node) => node.x))).toBe(-50);
    expect(Math.min(...placed.map((node) => node.y))).toBe(30);
});

test("empty input yields an empty map", () => {
    expect(layoutAgentCreatedNodes([], []).size).toBe(0);
});
