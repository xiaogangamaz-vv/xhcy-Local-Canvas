// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { nodeMediaSize, resolveSequenceFrame } from "./sequence-frame";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

describe("resolveSequenceFrame", () => {
    test("横屏素材：整对跟随面积最大的素材，同画幅取最高分辨率", () => {
        expect(
            resolveSequenceFrame([
                { width: 1280, height: 720 },
                { width: 1920, height: 1080 },
            ]),
        ).toEqual({ width: 1920, height: 1080 });
    });

    test("竖屏素材：画幅为竖屏，不被横屏小素材掰正", () => {
        expect(
            resolveSequenceFrame([
                { width: 1080, height: 1920 },
                { width: 1280, height: 720 },
            ]),
        ).toEqual({ width: 1080, height: 1920 });
    });

    test("方图素材：画幅为方图", () => {
        expect(resolveSequenceFrame([{ width: 1024, height: 1024 }])).toEqual({ width: 1024, height: 1024 });
    });

    test("横竖混排不拼凑：不出现任何素材都不存在的宽高组合", () => {
        // 旧口径宽高各取最大值会拼出 1920×1920；新口径整对取面积最大者（两边面积相同取靠前者）。
        expect(
            resolveSequenceFrame([
                { width: 1080, height: 1920 },
                { width: 1920, height: 1080 },
            ]),
        ).toEqual({ width: 1080, height: 1920 });
        expect(
            resolveSequenceFrame([
                { width: 1920, height: 1080 },
                { width: 1080, height: 1920 },
            ]),
        ).toEqual({ width: 1920, height: 1080 });
    });

    test("首镜是小图时不压整片画幅：跟随主素材而非首个素材", () => {
        expect(
            resolveSequenceFrame([
                { width: 1024, height: 768 },
                { width: 1080, height: 1920 },
                { width: 1080, height: 1920 },
            ]),
        ).toEqual({ width: 1080, height: 1920 });
    });

    test("无素材回退既有默认未知画幅，不假定横屏", () => {
        expect(resolveSequenceFrame([])).toEqual({ width: 0, height: 0 });
        expect(resolveSequenceFrame([undefined, null])).toEqual({ width: 0, height: 0 });
    });

    test("异常尺寸逐个跳过：音频 0×0、缺边、负数、NaN/Infinity 不污染结果", () => {
        expect(
            resolveSequenceFrame([{ width: 0, height: 0 }, { width: 1920 }, { height: 1080 }, { width: -1920, height: 1080 }, { width: Number.NaN, height: 1080 }, { width: 1920, height: Number.POSITIVE_INFINITY }, { width: 720, height: 1280 }]),
        ).toEqual({ width: 720, height: 1280 });
        expect(
            resolveSequenceFrame([
                { width: 0, height: 0 },
                { width: Number.NaN, height: Number.NaN },
            ]),
        ).toEqual({ width: 0, height: 0 });
    });

    test("小数尺寸四舍五入到整像素，舍入后为 0 的视为不可用", () => {
        expect(resolveSequenceFrame([{ width: 1919.6, height: 1079.6 }])).toEqual({ width: 1920, height: 1080 });
        expect(resolveSequenceFrame([{ width: 0.4, height: 100 }])).toEqual({ width: 0, height: 0 });
    });
});

describe("nodeMediaSize", () => {
    const node = (partial: Partial<CanvasNodeData>): Pick<CanvasNodeData, "type" | "metadata"> => ({ type: CanvasNodeType.Video, metadata: {}, ...partial });

    test("视频节点取节点自身 natural 尺寸", () => {
        expect(nodeMediaSize(node({ metadata: { naturalWidth: 1080, naturalHeight: 1920 } }))).toEqual({ width: 1080, height: 1920 });
    });

    test("图片节点取主图尺寸优先于节点字段（与导出组装同口径）", () => {
        const image = node({
            type: CanvasNodeType.Image,
            metadata: {
                naturalWidth: 800,
                naturalHeight: 600,
                primaryImageId: "b",
                images: [
                    { id: "a", status: "success", content: "", naturalWidth: 640, naturalHeight: 640, bytes: 1, mimeType: "image/png" },
                    { id: "b", status: "success", content: "", naturalWidth: 1080, naturalHeight: 1350, bytes: 1, mimeType: "image/png" },
                ],
            },
        });
        expect(nodeMediaSize(image)).toEqual({ width: 1080, height: 1350 });
    });

    test("无尺寸时返回 undefined 边，不猜节点显示尺寸", () => {
        expect(nodeMediaSize(node({ metadata: {} }))).toEqual({ width: undefined, height: undefined });
    });
});
