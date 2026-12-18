// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { compareNaturalTitle, compareReadingOrder, convertGroupToGrid, orderedGroupMembers, sortGroupMembers } from "./group-grid";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(id: string, title: string, x = 0, y = 0, metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    return { id, type: CanvasNodeType.Image, title, position: { x, y }, width: 340, height: 240, metadata: { content: `${id}.png`, groupId: "g", ...metadata } };
}

function group(members: CanvasNodeData[]): CanvasNodeData[] {
    return [{ id: "g", type: CanvasNodeType.Group, title: "分镜组", position: { x: 0, y: 0 }, width: 800, height: 600, metadata: {} }, ...members];
}

const orderTitles = (nodes: CanvasNodeData[]) => orderedGroupMembers(nodes, "g")!.members.map((member) => member.title);

describe("compareNaturalTitle", () => {
    test("数字段按数值比：镜2 < 镜10", () => {
        expect(compareNaturalTitle("镜2", "镜10")).toBeLessThan(0);
        expect(compareNaturalTitle("shot_10.png", "shot_2.png")).toBeGreaterThan(0);
        expect(compareNaturalTitle("镜1", "镜1")).toBe(0);
    });
});

describe("compareReadingOrder", () => {
    test("同行按 x，跨行按 y；行带用成员高度判定", () => {
        const a = node("a", "a", 400, 10);
        const b = node("b", "b", 0, 0);
        const c = node("c", "c", 0, 400);
        expect(compareReadingOrder(b, a)).toBeLessThan(0);
        expect(compareReadingOrder(a, c)).toBeLessThan(0);
    });
});

describe("sortGroupMembers", () => {
    test("按文件名序重排并写实 groupOrder", () => {
        const nodes = group([node("1", "镜10"), node("2", "镜2"), node("3", "镜1")]);
        const sorted = sortGroupMembers(nodes, "g", "filename");
        expect(orderTitles(sorted)).toEqual(["镜1", "镜2", "镜10"]);
        expect(orderedGroupMembers(sorted, "g")!.members.map((member) => member.metadata?.groupOrder)).toEqual([0, 1, 2]);
    });

    test("按位置阅读序：先行后列", () => {
        const nodes = group([node("1", "右上", 400, 0), node("2", "左下", 0, 400), node("3", "左上", 0, 0), node("4", "右下", 400, 400)]);
        expect(orderTitles(sortGroupMembers(nodes, "g", "reading"))).toEqual(["左上", "右上", "左下", "右下"]);
    });

    test("按创建时间 = 节点列表序（加入先后）", () => {
        const nodes = group([node("1", "先加", 800, 0, { groupOrder: 2 }), node("2", "后加", 0, 0, { groupOrder: 0 }), node("3", "最后", 400, 0, { groupOrder: 1 })]);
        expect(orderTitles(sortGroupMembers(nodes, "g", "created"))).toEqual(["先加", "后加", "最后"]);
    });

    test("宫格组排序后格位与序号徽标随新序", () => {
        const base = group([node("1", "镜2", 0, 0), node("2", "镜1", 400, 0)]);
        const gridded = convertGroupToGrid(base, "g", { rows: 1, cols: 2, fillEmpty: false, showIndex: true }, () => "x", "空").nodes;
        const sorted = sortGroupMembers(gridded, "g", "filename");
        const members = orderedGroupMembers(sorted, "g")!.members;
        expect(members.map((member) => member.title)).toEqual(["镜1", "镜2"]);
        expect(members.map((member) => member.metadata?.gridBadge)).toEqual([1, 2]);
        expect(members[0].position.x).toBeLessThan(members[1].position.x);
    });

    test("组不存在/成员不足原样返回", () => {
        const nodes = group([node("1", "镜1")]);
        expect(sortGroupMembers(nodes, "nope", "filename")).toBe(nodes);
        expect(sortGroupMembers(nodes, "g", "filename")).toBe(nodes);
    });
});
