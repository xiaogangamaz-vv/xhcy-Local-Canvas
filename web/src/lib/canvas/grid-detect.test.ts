// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { detectGridFromGrayscale, detectGridFromPixels, pixelsToGrayscale } from "./grid-detect";

/** 合成宫格样本：每格一种实色（带确定性噪声），分隔线为指定灰度、指定粗细，居中压在等距位置。 */
function makeGrid(width: number, height: number, rows: number, columns: number, lineGray = 255, lineWidth = 4) {
    const data = new Uint8ClampedArray(width * height * 4);
    const cellGray = (row: number, column: number) => 40 + ((row * columns + column) * 47) % 140;
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const row = Math.min(rows - 1, Math.floor((y / height) * rows));
            const column = Math.min(columns - 1, Math.floor((x / width) * columns));
            const nearLine = (position: number, length: number, cells: number) => {
                if (cells < 2) return false;
                const index = Math.round((position / length) * cells);
                return index >= 1 && index < cells && Math.abs(position - (index * length) / cells) < lineWidth / 2;
            };
            const nearHorizontal = nearLine(y, height, rows);
            const nearVertical = nearLine(x, width, columns);
            const noise = ((x * 31 + y * 17) % 13) - 6;
            const value = nearHorizontal || nearVertical ? lineGray : Math.min(235, Math.max(10, cellGray(row, column) + noise));
            const offset = (y * width + x) * 4;
            data[offset] = value;
            data[offset + 1] = value;
            data[offset + 2] = value;
            data[offset + 3] = 255;
        }
    }
    return data;
}

describe("grid-detect", () => {
    test("3x3 白线宫格识别行列与等距线", () => {
        const result = detectGridFromPixels(makeGrid(300, 300, 3, 3), 300, 300);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.rows).toBe(3);
        expect(result.columns).toBe(3);
        expect(result.horizontalLines[0]).toBeCloseTo(1 / 3, 1);
        expect(result.horizontalLines[1]).toBeCloseTo(2 / 3, 1);
        expect(result.verticalLines[0]).toBeCloseTo(1 / 3, 1);
    });

    test("2x4 宫格不误报为约数档 1x2/2x2", () => {
        const result = detectGridFromPixels(makeGrid(400, 200, 2, 4), 400, 200);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.rows).toBe(2);
        expect(result.columns).toBe(4);
    });

    test("黑线宫格同样识别", () => {
        const result = detectGridFromPixels(makeGrid(240, 240, 2, 2, 0), 240, 240);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.rows).toBe(2);
        expect(result.columns).toBe(2);
    });

    test("单轴条带 1x3 只报列", () => {
        const result = detectGridFromPixels(makeGrid(300, 100, 1, 3), 300, 100);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.rows).toBe(1);
        expect(result.columns).toBe(3);
        expect(result.horizontalLines).toEqual([]);
    });

    test("低对比分隔线（反差约 8、格内有纹理）第二遍识别并标记 lowContrast", () => {
        // 格内基色 150±纹理噪声、分隔线 158：与格内均值反差 <20，第一遍必失败。
        const width = 300;
        const height = 300;
        const data = new Uint8ClampedArray(width * height * 4);
        for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
                const nearLine = (position: number) => Math.abs(position - 100) < 2 || Math.abs(position - 200) < 2;
                const texture = ((x * 37 + y * 53) % 61) - 30;
                const value = nearLine(x) || nearLine(y) ? 158 : 150 + texture;
                const offset = (y * width + x) * 4;
                data[offset] = value;
                data[offset + 1] = value;
                data[offset + 2] = value;
                data[offset + 3] = 255;
            }
        }
        const result = detectGridFromPixels(data, width, height);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.rows).toBe(3);
        expect(result.columns).toBe(3);
        expect(result.lowContrast).toBe(true);
    });

    test("无分隔普通图（噪声）识别失败显形，不套默认值", () => {
        const width = 200;
        const height = 200;
        const data = new Uint8ClampedArray(width * height * 4);
        for (let index = 0; index < width * height; index += 1) {
            const value = (index * 2654435761) % 256;
            data[index * 4] = value;
            data[index * 4 + 1] = (value * 3) % 256;
            data[index * 4 + 2] = (value * 7) % 256;
            data[index * 4 + 3] = 255;
        }
        expect(detectGridFromPixels(data, width, height)).toEqual({ ok: false, reason: "noSeparators" });
    });

    test("纯色图与渐变图不误报宫格", () => {
        const solid = new Float64Array(200 * 200).fill(180);
        expect(detectGridFromGrayscale(solid, 200, 200)).toEqual({ ok: false, reason: "noSeparators" });
        const gradient = new Float64Array(200 * 200);
        for (let y = 0; y < 200; y += 1) for (let x = 0; x < 200; x += 1) gradient[y * 200 + x] = (y / 199) * 255;
        expect(detectGridFromGrayscale(gradient, 200, 200)).toEqual({ ok: false, reason: "noSeparators" });
    });

    test("非法输入与过小图分别报原因", () => {
        expect(detectGridFromPixels(new Uint8ClampedArray(10), 100, 100)).toEqual({ ok: false, reason: "invalidInput" });
        expect(detectGridFromGrayscale(new Float64Array(10 * 10), 10, 10)).toEqual({ ok: false, reason: "tooSmall" });
    });

    test("透明像素按白底计灰度", () => {
        const gray = pixelsToGrayscale(new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255]), 2, 1);
        expect(gray[0]).toBe(255);
        expect(gray[1]).toBe(0);
    });
});
