// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";
import { fitViewportToNodes } from "./canvas-node-geometry";

// NB-5: reset-view = fit-to-screen. Pure geometry, no DOM needed.
describe("fitViewportToNodes (NB-5 reset-view)", () => {
    const size = { width: 1000, height: 800 };

    test("empty canvas keeps the historical reset (origin centered, k=1)", () => {
        expect(fitViewportToNodes([], size)).toEqual({ x: 500, y: 400, k: 1 });
    });

    test("single small node is centered at natural size, never magnified past 1", () => {
        const view = fitViewportToNodes([{ position: { x: 2000, y: -500 }, width: 200, height: 100 }], size);
        expect(view.k).toBe(1);
        expect(view.x).toBe(500 - 2100);
        expect(view.y).toBe(400 - -450);
    });

    test("spread-out nodes all land inside the viewport with padding", () => {
        const nodes = [
            { position: { x: -3000, y: -2000 }, width: 400, height: 300 },
            { position: { x: 2600, y: 1700 }, width: 400, height: 300 },
        ];
        const view = fitViewportToNodes(nodes, size);
        for (const node of nodes) {
            const left = node.position.x * view.k + view.x;
            const top = node.position.y * view.k + view.y;
            const right = (node.position.x + node.width) * view.k + view.x;
            const bottom = (node.position.y + node.height) * view.k + view.y;
            expect(left).toBeGreaterThanOrEqual(47);
            expect(top).toBeGreaterThanOrEqual(47);
            expect(right).toBeLessThanOrEqual(size.width - 47);
            expect(bottom).toBeLessThanOrEqual(size.height - 47);
        }
    });

    test("extreme spread clamps scale at the canvas minimum zoom 0.05", () => {
        const view = fitViewportToNodes(
            [
                { position: { x: -100000, y: 0 }, width: 100, height: 100 },
                { position: { x: 100000, y: 0 }, width: 100, height: 100 },
            ],
            size,
        );
        expect(view.k).toBe(0.05);
    });
});
