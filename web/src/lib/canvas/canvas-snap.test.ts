// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { computeSnapOffset } from "./canvas-snap";

const rect = (x: number, y: number, width = 200, height = 120) => ({ x, y, width, height });

describe("computeSnapOffset", () => {
    test("左边缘接近静止节点左边缘时吸附并给出竖辅助线", () => {
        // 移动节点原位 (0,0)，拖到 dx=303：左边缘 303 距静止节点左边缘 300 差 3 ≤ 阈值 6
        const result = computeSnapOffset([rect(0, 0)], [rect(300, 400)], 303, 0, 6);
        expect(result.dx).toBe(300);
        expect(result.guides).toEqual([{ orientation: "vertical", position: 300, from: -24, to: 544 }]);
    });

    test("中心对齐吸附", () => {
        // 移动节点中心 x=100，dx=402 时中心 502，静止节点中心 500，差 2
        const result = computeSnapOffset([rect(0, 0)], [rect(350, 400, 300)], 402, 0, 6);
        expect(result.dx).toBe(400);
        expect(result.guides[0]).toMatchObject({ orientation: "vertical", position: 500 });
    });

    test("顶边缘吸附给出横辅助线", () => {
        const result = computeSnapOffset([rect(0, 0)], [rect(600, 300)], 0, 296, 6);
        expect(result.dy).toBe(300);
        expect(result.guides).toEqual([{ orientation: "horizontal", position: 300, from: -24, to: 824 }]);
    });

    test("超出阈值不吸附、无辅助线", () => {
        const result = computeSnapOffset([rect(0, 0)], [rect(300, 400)], 320, 40, 6);
        expect(result).toEqual({ dx: 320, dy: 40, guides: [] });
    });

    test("多选集合按包围盒吸附", () => {
        const moving = [rect(0, 0), rect(260, 0)];
        const result = computeSnapOffset(moving, [rect(1000, 500)], 538, 0, 6);
        // 包围盒右边缘 460+538=998，距 1000 差 2 → 吸附到 dx=540
        expect(result.dx).toBe(540);
    });

    test("无静止节点或阈值为 0 时原样返回", () => {
        expect(computeSnapOffset([rect(0, 0)], [], 10, 10, 6)).toEqual({ dx: 10, dy: 10, guides: [] });
        expect(computeSnapOffset([rect(0, 0)], [rect(300, 0)], 303, 0, 0)).toEqual({ dx: 303, dy: 0, guides: [] });
    });
});
