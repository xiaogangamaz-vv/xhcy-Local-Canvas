// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { tracePixelsToSvg } from "./image-vectorize";

/** 合成扁平样本：白底 + 红圆 + 蓝方块（logo/图标类输入的代表形态）。 */
function makeFlatSample(width = 128, height = 128) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const offset = (y * width + x) * 4;
            const inCircle = (x - 40) ** 2 + (y - 40) ** 2 < 28 ** 2;
            const inSquare = x > 76 && x < 116 && y > 76 && y < 116;
            const [r, g, b] = inCircle ? [220, 40, 40] : inSquare ? [40, 80, 220] : [255, 255, 255];
            data[offset] = r;
            data[offset + 1] = g;
            data[offset + 2] = b;
            data[offset + 3] = 255;
        }
    }
    return data;
}

describe("tracePixelsToSvg（快速描摹样本）", () => {
    test("扁平样本产出含路径的 SVG dataUrl，体积可控", async () => {
        const result = await tracePixelsToSvg(makeFlatSample(), 128, 128);
        expect(result.svg).toContain("<svg");
        expect(result.pathCount).toBeGreaterThanOrEqual(2);
        expect(result.dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
        expect(result.byteSize).toBeLessThan(64 * 1024);
    });

    test("非法像素抛错显形", async () => {
        let message = "";
        await tracePixelsToSvg(new Uint8ClampedArray(4), 128, 128).then(
            () => undefined,
            (error: Error) => {
                message = error.message;
            },
        );
        expect(message).toContain("快速描摹");
    });
});
