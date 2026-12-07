// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { beforeEach, describe, expect, test } from "bun:test";

import { applyCanvasAgentOps, type CanvasAgentSnapshot } from "./canvas-agent-ops";
import { sanitizeProjectData } from "./canvas-project-sanitize";
import { useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

/**
 * 图层/层级覆盖（审计缺口：此前零单测）。
 *
 * 产品没有显式的置顶/置底操作（右键菜单与工具栏均无层级动作，已核对
 * canvas-context-menu.tsx 全量菜单项）。层级语义全部由两条规则决定：
 *   1. canvas-node.tsx 的 z 分档：组节点 z-[5] < 普通节点 z-10 < 选中节点 z-50；
 *   2. 同档（z-10）节点之间由 DOM 顺序决定遮挡，即 nodes 数组顺序——数组越靠后越在上层。
 * 因此「层级在保存/重载后保持」等价于「nodes 数组顺序在 sanitize、store 写入、
 * 导出→导入往返中不被重排」，本文件在纯函数/store 层锁住这条不变量；
 * 真实遮挡命中（点击重叠区选中的是谁）只能在 DOM 里验，见
 * web/tests/browser/canvas-regression.mjs 的 z-order 套件。
 */

function node(id: string, type: CanvasNodeType = CanvasNodeType.Text): CanvasNodeData {
    return { id, type, title: id, position: { x: 0, y: 0 }, width: 200, height: 120, metadata: {} } as CanvasNodeData;
}

function projectWith(ids: string[]): CanvasProject {
    return {
        id: "p-order",
        title: "order",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        nodes: ids.map((id) => node(id, id === "g1" ? CanvasNodeType.Group : CanvasNodeType.Text)),
        connections: [],
        chatSessions: [],
        activeChatId: null,
        backgroundMode: "lines",
        showImageInfo: false,
        viewport: { x: 0, y: 0, k: 1 },
    };
}

const idsOf = (nodes: CanvasNodeData[]) => nodes.map((item) => item.id);
// 故意用非字母序、非创建序的排列，任何按 id/类型排序的实现都会在这里露馅。
const ORDER = ["z9", "g1", "a1", "m5", "b2"];

describe("node order is the stacking order and survives sanitizing", () => {
    test("sanitizeProjectData keeps the exact node array order", () => {
        const clean = sanitizeProjectData(projectWith(ORDER)).project;
        expect(idsOf(clean.nodes || [])).toEqual(ORDER);
    });

    test("sanitizeProjectData keeps order even when a broken node is dropped", () => {
        const source = projectWith(ORDER);
        // 中间塞一个会被消毒丢弃的坏节点（缺 id），其余节点的相对顺序必须不变。
        source.nodes.splice(2, 0, { type: CanvasNodeType.Text } as unknown as CanvasNodeData);
        const clean = sanitizeProjectData(source).project;
        expect(idsOf(clean.nodes || [])).toEqual(ORDER);
    });
});

describe("node order survives the canvas store", () => {
    beforeEach(() => {
        useCanvasStore.setState({ projects: [], deletedProjects: [] });
    });

    test("importProject keeps the source node order", () => {
        const id = useCanvasStore.getState().importProject(projectWith(ORDER));
        const saved = useCanvasStore.getState().projects.find((project) => project.id === id)!;
        expect(idsOf(saved.nodes)).toEqual(ORDER);
    });

    test("replaceProjects keeps each project's node order", () => {
        useCanvasStore.getState().replaceProjects([projectWith(ORDER)]);
        expect(idsOf(useCanvasStore.getState().projects[0].nodes)).toEqual(ORDER);
    });

    test("updateProject stores the array as given (a reorder is data, not normalized away)", () => {
        const id = useCanvasStore.getState().createProject("t");
        const reversed = [...ORDER].reverse();
        useCanvasStore.getState().updateProject(id, { nodes: reversed.map((nodeId) => node(nodeId)) });
        expect(idsOf(useCanvasStore.getState().projects.find((project) => project.id === id)!.nodes)).toEqual(reversed);
    });

    test("export -> import round trip (JSON file shape) keeps the node order", () => {
        const original = projectWith(ORDER);
        // 项目文件导出/导入的本质是 JSON 往返：序列化后再 importProject，顺序必须一致。
        const parsed = JSON.parse(JSON.stringify(original)) as CanvasProject;
        const id = useCanvasStore.getState().importProject(parsed);
        const saved = useCanvasStore.getState().projects.find((project) => project.id === id)!;
        expect(idsOf(saved.nodes)).toEqual(ORDER);
    });
});

describe("agent ops append new nodes on top and never reshuffle existing order", () => {
    function snapshot(nodes: CanvasNodeData[]): CanvasAgentSnapshot {
        return { projectId: "p", title: "p", nodes, connections: [], selectedNodeIds: [], viewport: { x: 0, y: 0, k: 1 } };
    }

    test("add_node appends after existing nodes (new node stacks above same-tier peers)", () => {
        const result = applyCanvasAgentOps(snapshot([node("a"), node("b")]), [{ type: "add_node", id: "c", x: 10, y: 10 }]);
        expect(result.receipt?.failed).toEqual([]);
        expect(idsOf(result.nodes)).toEqual(["a", "b", "c"]);
    });

    test("update_node changes content in place without moving the node in the stack", () => {
        const result = applyCanvasAgentOps(snapshot([node("a"), node("b"), node("c")]), [{ type: "update_node", id: "a", patch: { title: "a-renamed" } }]);
        expect(result.receipt?.failed).toEqual([]);
        expect(idsOf(result.nodes)).toEqual(["a", "b", "c"]);
        expect(result.nodes[0].title).toBe("a-renamed");
    });

    test("delete_node removes only the target and keeps the remaining relative order", () => {
        const result = applyCanvasAgentOps(snapshot([node("a"), node("b"), node("c")]), [{ type: "delete_node", id: "b" }]);
        expect(result.receipt?.failed).toEqual([]);
        expect(idsOf(result.nodes)).toEqual(["a", "c"]);
    });
});
