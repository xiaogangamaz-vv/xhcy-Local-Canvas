// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    addGridLine,
    buildEqualGridLines,
    clampGridLine,
    GRID_MAX_CELLS,
    gridCellRects,
    gridLinePixelPosition,
    moveGridLine,
    removeGridLine,
    snapGridLineValue,
} from "./grid-manual";

describe("buildEqualGridLines / clampGridLine", () => {
    test("等分线位", () => {
        expect(buildEqualGridLines(1)).toEqual([]);
        expect(buildEqualGridLines(2)).toEqual([0.5]);
        expect(buildEqualGridLines(3)).toEqual([0.3333, 0.6667]);
        expect(buildEqualGridLines(0)).toEqual([]);
        expect(buildEqualGridLines(Number.NaN)).toEqual([]);
    });

    test("钳制保留最小间隔，区间过窄取中点", () => {
        expect(clampGridLine(0.5, 0, 1)).toBe(0.5);
        expect(clampGridLine(0, 0, 1)).toBe(0.01);
        expect(clampGridLine(1, 0, 1)).toBe(0.99);
        expect(clampGridLine(0.9, 0.4, 0.6)).toBe(0.59);
        expect(clampGridLine(0.5, 0.495, 0.505)).toBe(0.5);
    });
});

describe("moveGridLine 拖动与吸附", () => {
    test("吸附到等分位，Shift 取消吸附（snap:false）", () => {
        expect(snapGridLineValue(0.497)).toBe(0.5);
        expect(snapGridLineValue(0.34)).toBe(0.3333);
        expect(snapGridLineValue(0.45)).toBe(0.45);
        expect(moveGridLine([0.5], 0, 0.497)).toEqual([0.5]);
        expect(moveGridLine([0.5], 0, 0.497, { snap: false })).toEqual([0.497]);
    });

    test("拖动不越过相邻线，吸附目标越界时不吸附", () => {
        expect(moveGridLine([0.3, 0.6], 0, 0.9, { snap: false })).toEqual([0.59, 0.6]);
        expect(moveGridLine([0.3, 0.6], 1, 0.1, { snap: false })).toEqual([0.3, 0.31]);
        // 0.497 吸附候选 0.5，但下一条线在 0.505，吸附会贴到邻线间隔内 → 不吸附、只钳制。
        expect(moveGridLine([0.4, 0.505], 0, 0.497)).toEqual([0.495, 0.505]);
    });

    test("不改入参，下标越界返回副本", () => {
        const lines = [0.5];
        const moved = moveGridLine(lines, 0, 0.7, { snap: false });
        expect(lines).toEqual([0.5]);
        expect(moved).toEqual([0.7]);
        expect(moveGridLine(lines, 5, 0.7)).toEqual([0.5]);
    });
});

describe("addGridLine / removeGridLine 增删分隔线", () => {
    test("按钮加线落在最大间隔中点", () => {
        expect(addGridLine([])).toEqual({ ok: true, lines: [0.5], index: 0, position: 0.5 });
        expect(addGridLine([0.5])).toEqual({ ok: true, lines: [0.25, 0.5], index: 0, position: 0.25 });
        expect(addGridLine([0.25, 0.5])).toEqual({ ok: true, lines: [0.25, 0.5, 0.75], index: 2, position: 0.75 });
    });

    test("标尺点击在指定位置加线并保持升序", () => {
        expect(addGridLine([0.5], 0.8)).toEqual({ ok: true, lines: [0.5, 0.8], index: 1, position: 0.8 });
        expect(addGridLine([0.5], 0.2)).toEqual({ ok: true, lines: [0.2, 0.5], index: 0, position: 0.2 });
    });

    test("太靠近已有线/边缘拒绝并报 too-close，不静默挪位", () => {
        expect(addGridLine([0.5], 0.505)).toEqual({ ok: false, reason: "too-close" });
        expect(addGridLine([0.5], 0.005)).toEqual({ ok: false, reason: "too-close" });
        expect(addGridLine([0.5], 0.995)).toEqual({ ok: false, reason: "too-close" });
        expect(addGridLine([0.5], Number.NaN)).toEqual({ ok: false, reason: "too-close" });
    });

    test("单轴达 12 格上限拒绝并报 max-cells", () => {
        const lines = buildEqualGridLines(GRID_MAX_CELLS);
        expect(lines).toHaveLength(GRID_MAX_CELLS - 1);
        expect(addGridLine(lines)).toEqual({ ok: false, reason: "max-cells" });
        expect(addGridLine(lines, 0.5)).toEqual({ ok: false, reason: "max-cells" });
    });

    test("删线", () => {
        expect(removeGridLine([0.25, 0.5, 0.75], 1)).toEqual([0.25, 0.75]);
        expect(removeGridLine([0.5], 0)).toEqual([]);
        expect(removeGridLine([0.5], 9)).toEqual([0.5]);
    });
});

describe("gridCellRects 实时切分格预览", () => {
    test("归一化矩形行优先、面积对账为整图", () => {
        const cells = gridCellRects([0.4], [0.25, 0.75]);
        expect(cells).toHaveLength(6);
        expect(cells[0]).toMatchObject({ row: 0, column: 0, left: 0, top: 0, width: 0.25, height: 0.4 });
        expect(cells[5]).toMatchObject({ row: 1, column: 2, left: 0.75, top: 0.4, width: 0.25, height: 0.6 });
        const area = cells.reduce((sum, cell) => sum + cell.width * cell.height, 0);
        expect(Math.round(area * 10000) / 10000).toBe(1);
    });

    test("像素矩形与 splitDataUrl 的 buildSplitCuts 同取整口径", () => {
        // buildSplitCuts: Math.round(line * size)；0.333*1000=333，0.5*601=301（.5 进位）。
        const cells = gridCellRects([0.5], [0.333], { width: 1000, height: 601 });
        expect(cells[0].pixel).toEqual({ x: 0, y: 0, width: 333, height: 301 });
        expect(cells[3].pixel).toEqual({ x: 333, y: 301, width: 667, height: 300 });
        expect(gridLinePixelPosition(0.333, 1000)).toBe(333);
        // 像素格拼满整图、无重叠无缝隙。
        const totalPixelArea = cells.reduce((sum, cell) => sum + (cell.pixel?.width ?? 0) * (cell.pixel?.height ?? 0), 0);
        expect(totalPixelArea).toBe(1000 * 601);
    });

    test("无图片尺寸时不带像素矩形；无分隔线为整图一格", () => {
        expect(gridCellRects([], [])).toEqual([{ row: 0, column: 0, left: 0, top: 0, width: 1, height: 1 }]);
        expect(gridCellRects([0.5], [0.5])[0].pixel).toBeUndefined();
    });
});
