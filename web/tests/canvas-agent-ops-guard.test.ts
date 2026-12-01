// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { applyCanvasAgentOps, type CanvasAgentSnapshot } from "../src/lib/canvas/canvas-agent-ops";
import { registerNodeDefinitions } from "../src/lib/canvas/node-registry";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

// 注册一个测试类型，让「已注册类型」路径不依赖应用启动时的内置注册时机。
registerNodeDefinitions([{ type: "test:box", title: "Box", icon: null, defaultSize: { width: 200, height: 100 } }], "test");

const node = (partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData => ({ type: CanvasNodeType.Text, title: partial.id, position: { x: 0, y: 0 }, width: 200, height: 100, ...partial });
const snapshot = (nodes: CanvasNodeData[]): CanvasAgentSnapshot => ({ projectId: "p", title: "t", nodes, connections: [], selectedNodeIds: [], viewport: { x: 0, y: 0, k: 1 } });

describe("add_node idempotency and type whitelist", () => {
    test("replaying an add_node with the same deterministic id does not duplicate the node", () => {
        const first = applyCanvasAgentOps(snapshot([]), [{ type: "add_node", id: "n1", nodeType: "test:box" }]);
        expect(first.nodes).toHaveLength(1);
        const second = applyCanvasAgentOps(first, [{ type: "add_node", id: "n1", nodeType: "test:box" }]);
        expect(second.nodes).toHaveLength(1);
        expect(second.receipt?.failed).toHaveLength(0);
        expect(second.receipt?.createdNodes[0]?.id).toBe("n1");
    });

    test("an unregistered node type fails the op instead of silently falling back to text", () => {
        const result = applyCanvasAgentOps(snapshot([]), [{ type: "add_node", nodeType: "nope:missing" }]);
        expect(result.nodes).toHaveLength(0);
        expect(result.receipt?.failed).toHaveLength(1);
        expect(result.receipt?.failed[0]?.error).toContain("未知节点类型");
    });
});

describe("locked node guard (second line of defense)", () => {
    const locked = node({ id: "locked", metadata: { locked: true, content: "keep" } });
    const free = node({ id: "free", position: { x: 300, y: 0 } });

    test("update_node on a locked node fails and leaves it untouched", () => {
        const result = applyCanvasAgentOps(snapshot([locked, free]), [{ type: "update_node", id: "locked", metadata: { content: "changed" } }]);
        expect(result.receipt?.failed).toHaveLength(1);
        expect(result.receipt?.failed[0]?.error).toContain("已锁定");
        expect(result.nodes.find((item) => item.id === "locked")?.metadata?.content).toBe("keep");
    });

    test("delete_node skips locked nodes but still deletes the rest", () => {
        const result = applyCanvasAgentOps(snapshot([locked, free]), [{ type: "delete_node", ids: ["locked", "free"] }]);
        expect(result.nodes.map((item) => item.id)).toEqual(["locked"]);
        expect(result.receipt?.deletedNodeIds).toEqual(["free"]);
        expect(result.receipt?.failed.some((item) => item.error.includes("已锁定"))).toBe(true);
    });

    test("align_nodes refuses to move a batch containing a locked node", () => {
        const result = applyCanvasAgentOps(snapshot([locked, free]), [{ type: "align_nodes", ids: ["locked", "free"], align: "left" }]);
        expect(result.receipt?.failed).toHaveLength(1);
        expect(result.receipt?.failed[0]?.error).toContain("已锁定");
        expect(result.nodes.find((item) => item.id === "free")?.position.x).toBe(300);
    });
});
