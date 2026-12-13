// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { layoutCanvasTidy, layoutWorkflowTidy, type TidyNode } from "./canvas-tidy-layout";

const node = (id: string, x: number, y: number, extra: Partial<TidyNode> = {}): TidyNode => ({ id, width: 200, height: 120, position: { x, y }, ...extra });

describe("layoutCanvasTidy", () => {
    test("工作流成块分层：连线方向左→右，两块纵向堆叠不重叠", () => {
        const nodes = [node("a", 500, 400), node("b", 520, 900), node("c", 480, 1400), node("d", 2000, 300), node("e", 2100, 800)];
        const connections = [
            { fromNodeId: "a", toNodeId: "b" },
            { fromNodeId: "b", toNodeId: "c" },
            { fromNodeId: "d", toNodeId: "e" },
        ];
        const placed = layoutCanvasTidy(nodes, connections);
        expect(placed.size).toBe(5);
        // 链 a→b→c 分层左→右
        expect(placed.get("a")!.x).toBeLessThan(placed.get("b")!.x);
        expect(placed.get("b")!.x).toBeLessThan(placed.get("c")!.x);
        // 锚定原最小 x/y（480, 300）
        expect(Math.min(...[...placed.values()].map((p) => p.x))).toBe(480);
        expect(Math.min(...[...placed.values()].map((p) => p.y))).toBe(300);
        // 两块不重叠：块一（a/b/c）与块二（d/e）纵向分离
        const blockOneBottom = Math.max(...["a", "b", "c"].map((id) => placed.get(id)!.y + 120));
        const blockTwoTop = Math.min(...["d", "e"].map((id) => placed.get(id)!.y));
        const blockTwoBottom = Math.max(...["d", "e"].map((id) => placed.get(id)!.y + 120));
        const blockOneTop = Math.min(...["a", "b", "c"].map((id) => placed.get(id)!.y));
        expect(blockOneBottom <= blockTwoTop || blockTwoBottom <= blockOneTop).toBe(true);
    });

    test("散节点收成网格排在工作流块之后", () => {
        const nodes = [node("a", 0, 0), node("b", 900, 700), node("s1", 300, 2000), node("s2", 1600, 100), node("s3", 50, 3000)];
        const placed = layoutCanvasTidy(nodes, [{ fromNodeId: "a", toNodeId: "b" }]);
        const workflowBottom = Math.max(placed.get("a")!.y + 120, placed.get("b")!.y + 120);
        for (const id of ["s1", "s2", "s3"]) expect(placed.get(id)!.y).toBeGreaterThanOrEqual(workflowBottom);
        // 网格内互不重叠
        const loose = ["s1", "s2", "s3"].map((id) => placed.get(id)!);
        for (let i = 0; i < loose.length; i++)
            for (let j = i + 1; j < loose.length; j++)
                expect(loose[i].x + 200 <= loose[j].x || loose[j].x + 200 <= loose[i].x || loose[i].y + 120 <= loose[j].y || loose[j].y + 120 <= loose[i].y).toBe(true);
    });

    test("组内子节点跟随组平移，相对位置不变", () => {
        const nodes = [
            node("g", 1000, 1000, { width: 600, height: 400 }),
            node("child", 1050, 1080, { metadata: { groupId: "g" } }),
            node("a", 0, 0),
        ];
        const placed = layoutCanvasTidy(nodes, [{ fromNodeId: "a", toNodeId: "child" }]);
        const groupDelta = { x: placed.get("g")!.x - 1000, y: placed.get("g")!.y - 1000 };
        expect(placed.get("child")!.x - 1050).toBe(groupDelta.x);
        expect(placed.get("child")!.y - 1080).toBe(groupDelta.y);
    });

    test("空画布与单节点不整理", () => {
        expect(layoutCanvasTidy([], []).size).toBe(0);
        expect(layoutCanvasTidy([node("a", 0, 0)], []).size).toBe(0);
    });
});

describe("layoutWorkflowTidy", () => {
    test("只整理所在工作流，其余节点不动", () => {
        const nodes = [node("a", 500, 400), node("b", 520, 900), node("x", 3000, 3000), node("y", 3200, 3600)];
        const connections = [
            { fromNodeId: "a", toNodeId: "b" },
            { fromNodeId: "x", toNodeId: "y" },
        ];
        const placed = layoutWorkflowTidy(nodes, connections, "b");
        expect([...placed.keys()].sort()).toEqual(["a", "b"]);
        expect(placed.get("a")!.x).toBeLessThan(placed.get("b")!.x);
    });

    test("无连线节点返回空（调用方明示无可整理）", () => {
        expect(layoutWorkflowTidy([node("a", 0, 0), node("b", 500, 0)], [], "a").size).toBe(0);
        expect(layoutWorkflowTidy([node("a", 0, 0)], [], "missing").size).toBe(0);
    });
});
