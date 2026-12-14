// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    annotateFontSize,
    appendAnnotateElement,
    arrowHeadPoints,
    clampAnnotatePoint,
    drawAnnotateElements,
    isDegenerateAnnotateElement,
    normalizeAnnotateRect,
    undoAnnotateElement,
    type AnnotateContext,
    type AnnotateElement,
} from "./image-annotate";

describe("image-annotate", () => {
    test("框选任意方向拖拽归一化为左上角正宽高", () => {
        expect(normalizeAnnotateRect({ x: 80, y: 90 }, { x: 20, y: 30 })).toEqual({ x: 20, y: 30, rectWidth: 60, rectHeight: 60 });
        expect(normalizeAnnotateRect({ x: 20, y: 30 }, { x: 80, y: 90 })).toEqual({ x: 20, y: 30, rectWidth: 60, rectHeight: 60 });
    });

    test("点钳制在图内", () => {
        expect(clampAnnotatePoint({ x: -5, y: 999 }, { width: 100, height: 80 })).toEqual({ x: 0, y: 80 });
    });

    test("箭头翼端点在箭头后方且对称", () => {
        const [a, b] = arrowHeadPoints({ x: 0, y: 0 }, { x: 100, y: 0 }, 4);
        expect(a.x).toBeLessThan(100);
        expect(b.x).toBeLessThan(100);
        expect(a.x).toBeCloseTo(b.x);
        expect(a.y).toBeCloseTo(-b.y);
        expect(Math.hypot(100 - a.x, a.y)).toBeCloseTo(14);
    });

    test("退化元素不入栈、撤销一笔只撤最后一笔", () => {
        const rect: AnnotateElement = { kind: "rect", color: "#f00", width: 4, x: 0, y: 0, rectWidth: 50, rectHeight: 40 };
        const tinyArrow: AnnotateElement = { kind: "arrow", color: "#f00", width: 4, from: { x: 0, y: 0 }, to: { x: 2, y: 0 } };
        const emptyText: AnnotateElement = { kind: "text", color: "#f00", fontSize: 20, x: 0, y: 0, text: "  " };
        expect(isDegenerateAnnotateElement(tinyArrow)).toBe(true);
        expect(isDegenerateAnnotateElement(emptyText)).toBe(true);
        const elements = appendAnnotateElement(appendAnnotateElement([], rect), tinyArrow);
        expect(elements).toEqual([rect]);
        expect(undoAnnotateElement(elements)).toEqual([]);
        expect(undoAnnotateElement([])).toEqual([]);
    });

    test("字号由粗细派生并钳制", () => {
        expect(annotateFontSize(2)).toBe(16);
        expect(annotateFontSize(8)).toBe(40);
        expect(annotateFontSize(60)).toBe(160);
    });

    test("合成绘制四种元素都落到上下文", () => {
        const calls: string[] = [];
        const context = {
            strokeStyle: "",
            fillStyle: "",
            lineWidth: 0,
            lineCap: "round",
            lineJoin: "round",
            font: "",
            textBaseline: "top",
            beginPath: () => calls.push("begin"),
            moveTo: (x: number, y: number) => calls.push(`move:${x},${y}`),
            lineTo: (x: number, y: number) => calls.push(`line:${x},${y}`),
            closePath: () => calls.push("close"),
            stroke: () => calls.push("stroke"),
            fill: () => calls.push("fill"),
            arc: () => calls.push("arc"),
            strokeRect: (x: number, y: number, w: number, h: number) => calls.push(`rect:${x},${y},${w},${h}`),
            fillText: (text: string, x: number, y: number) => calls.push(`text:${text}@${x},${y}`),
        } as unknown as AnnotateContext;
        drawAnnotateElements(context, [
            { kind: "brush", color: "#f00", width: 4, points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] },
            { kind: "arrow", color: "#f00", width: 4, from: { x: 0, y: 0 }, to: { x: 50, y: 0 } },
            { kind: "rect", color: "#f00", width: 4, x: 10, y: 10, rectWidth: 30, rectHeight: 20 },
            { kind: "text", color: "#f00", fontSize: 20, x: 5, y: 6, text: "看这里" },
        ]);
        expect(calls).toContain("move:1,2");
        expect(calls).toContain("line:3,4");
        expect(calls).toContain("line:50,0");
        expect(calls).toContain("rect:10,10,30,20");
        expect(calls).toContain("text:看这里@5,6");
        expect(calls.filter((call) => call === "stroke").length).toBe(2);
        expect(calls.filter((call) => call === "fill").length).toBe(1);
    });
});
