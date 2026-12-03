// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { applyDragOffset, MINIMAP_AUTO_SHOW_MAX_ZOOM, MINIMAP_AUTO_SHOW_MIN_NODES, shouldAutoShowMinimap } from "./canvas-drag-preview";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(id: string, x: number, y: number): CanvasNodeData {
    return { id, type: CanvasNodeType.Text, title: id, position: { x, y }, width: 100, height: 80, metadata: {} } as CanvasNodeData;
}

describe("applyDragOffset", () => {
    test("只给被拖节点新对象，其余节点保持原引用", () => {
        const a = node("a", 0, 0);
        const b = node("b", 200, 50);
        const c = node("c", 400, 90);
        const nodes = [a, b, c];
        const initial = new Map([
            ["a", { x: 0, y: 0 }],
            ["c", { x: 400, y: 90 }],
        ]);
        const next = applyDragOffset(nodes, initial, 30, -10);
        expect(next).not.toBe(nodes);
        expect(next[0]).not.toBe(a);
        expect(next[0].position).toEqual({ x: 30, y: -10 });
        expect(next[1]).toBe(b);
        expect(next[2]).not.toBe(c);
        expect(next[2].position).toEqual({ x: 430, y: 80 });
        // 原数组与原节点不被修改
        expect(a.position).toEqual({ x: 0, y: 0 });
        expect(nodes[0]).toBe(a);
    });

    test("多选同拖：集合内每个节点都按各自起始位置加同一偏移", () => {
        const nodes = [node("a", 10, 10), node("b", 110, 210)];
        const initial = new Map(nodes.map((item): [string, { x: number; y: number }] => [item.id, { ...item.position }]));
        const next = applyDragOffset(nodes, initial, 5, 7);
        expect(next[0].position).toEqual({ x: 15, y: 17 });
        expect(next[1].position).toEqual({ x: 115, y: 217 });
    });

    test("偏移为 0 时原样返回入参数组（不产生新数组）", () => {
        const nodes = [node("a", 0, 0)];
        const initial = new Map([["a", { x: 0, y: 0 }]]);
        expect(applyDragOffset(nodes, initial, 0, 0)).toBe(nodes);
    });

    test("没有被拖节点时原样返回入参数组", () => {
        const nodes = [node("a", 0, 0)];
        expect(applyDragOffset(nodes, new Map(), 40, 40)).toBe(nodes);
    });

    test("起始位置表里的 id 不在节点数组中时不产生新数组", () => {
        const nodes = [node("a", 0, 0)];
        const initial = new Map([["ghost", { x: 0, y: 0 }]]);
        expect(applyDragOffset(nodes, initial, 40, 40)).toBe(nodes);
    });
});

describe("shouldAutoShowMinimap", () => {
    test("阈值常量与方案口径一致", () => {
        expect(MINIMAP_AUTO_SHOW_MIN_NODES).toBe(30);
        expect(MINIMAP_AUTO_SHOW_MAX_ZOOM).toBe(0.35);
    });

    test("节点数与缩放同时达到阈值才自动显示（边界含等号）", () => {
        expect(shouldAutoShowMinimap(30, 0.35)).toBe(true);
        expect(shouldAutoShowMinimap(120, 0.2)).toBe(true);
        expect(shouldAutoShowMinimap(29, 0.2)).toBe(false);
        expect(shouldAutoShowMinimap(30, 0.36)).toBe(false);
        expect(shouldAutoShowMinimap(0, 0.1)).toBe(false);
        expect(shouldAutoShowMinimap(80, 1)).toBe(false);
    });
});
