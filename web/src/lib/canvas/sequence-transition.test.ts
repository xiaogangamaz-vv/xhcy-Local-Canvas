// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildEdl } from "./edl-export";
import { buildFcpxml, fcpxmlTime } from "./fcpxml-export";
import { exportTransitionDurationSec, type JianyingProject } from "./jianying-project";
import { buildPremiereXml } from "./premiere-export";
import {
    isTransitionApproximate,
    transitionDurationSec,
    transitionLayersAt,
    transitionPreviewProgress,
    transitionVisualAt,
    transitionWindow,
} from "./sequence-transition";

describe("transitionDurationSec / transitionWindow 唯一口径", () => {
    test("cut 为 0，其余默认 0.5 秒钳到较短段一半", () => {
        expect(transitionDurationSec("cut", 4, 4)).toBe(0);
        expect(transitionDurationSec("dissolve", 4, 4)).toBe(0.5);
        expect(transitionDurationSec("dissolve", 0.6, 4)).toBe(0.3);
        expect(transitionDurationSec("fade-black", 4, 0.8)).toBe(0.4);
        expect(transitionDurationSec("pixel-dissolve", 0.2, 0.2)).toBe(0.1);
    });

    test("非法时长按 0，不产 NaN 窗口", () => {
        expect(transitionDurationSec("dissolve", Number.NaN, 4)).toBe(0);
        expect(transitionDurationSec("dissolve", -1, 4)).toBe(0);
        expect(transitionWindow("dissolve", 2, Number.NaN, 4)).toMatchObject({ durationSec: 0, startSec: 2, boundarySec: 2, endSec: 2 });
    });

    test("窗口以剪辑点为中心", () => {
        expect(transitionWindow("dissolve", 4, 4, 4)).toEqual({ kind: "dissolve", durationSec: 0.5, startSec: 3.75, boundarySec: 4, endSec: 4.25 });
        expect(transitionWindow("cut", 4, 4, 4)).toEqual({ kind: "cut", durationSec: 0, startSec: 4, boundarySec: 4, endSec: 4 });
    });

    test("导出时长与预览时长恒等（短镜头不再分叉）", () => {
        for (const kind of ["cut", "dissolve", "fade-black", "fade-white", "pixel-dissolve"] as const) {
            for (const [from, to] of [
                [4, 4],
                [0.6, 4],
                [4, 0.8],
                [0.2, 0.3],
            ]) {
                expect(exportTransitionDurationSec(kind, from, to)).toBe(transitionDurationSec(kind, from, to));
            }
        }
    });
});

describe("transitionVisualAt 曲线口径", () => {
    test("dissolve smoothstep 交叉淡化，端点与中点精确", () => {
        expect(transitionVisualAt("dissolve", 0)).toMatchObject({ fromOpacity: 1, toOpacity: 0, overlayOpacity: 0, overlayColor: null });
        expect(transitionVisualAt("dissolve", 0.5)).toMatchObject({ fromOpacity: 0.5, toOpacity: 0.5 });
        expect(transitionVisualAt("dissolve", 1)).toMatchObject({ fromOpacity: 0, toOpacity: 1 });
        expect(transitionVisualAt("dissolve", 0.25).eased).toBeLessThan(0.25);
        expect(transitionVisualAt("dissolve", 0.75).eased).toBeGreaterThan(0.75);
    });

    test("fade-black/white 过渡层三角波，剪辑点全覆盖换段", () => {
        expect(transitionVisualAt("fade-black", 0)).toMatchObject({ fromOpacity: 1, toOpacity: 0, overlayOpacity: 0, overlayColor: "#000000" });
        expect(transitionVisualAt("fade-black", 0.5)).toMatchObject({ fromOpacity: 0, toOpacity: 1, overlayOpacity: 1 });
        expect(transitionVisualAt("fade-white", 1)).toMatchObject({ fromOpacity: 0, toOpacity: 1, overlayOpacity: 0, overlayColor: "#ffffff" });
        expect(transitionVisualAt("fade-white", 0.25).overlayOpacity).toBeGreaterThan(0);
        expect(transitionVisualAt("fade-white", 0.25).overlayOpacity).toBeLessThan(0.5);
    });

    test("pixel-dissolve 阶梯透明度 + 中段最强 blur（预览/MP4 同一近似）", () => {
        const mid = transitionVisualAt("pixel-dissolve", 0.5);
        expect(mid).toMatchObject({ fromOpacity: 0.5, toOpacity: 0.5 });
        expect(mid.filter).toContain("blur(6px)");
        expect(transitionVisualAt("pixel-dissolve", 0).filter).toContain("blur(0px)");
        expect(transitionVisualAt("pixel-dissolve", 0.1).toOpacity).toBe(0);
        expect(transitionVisualAt("pixel-dissolve", 0.9).toOpacity).toBe(1);
    });

    test("cut 硬切与 progress 钳制", () => {
        expect(transitionVisualAt("cut", 0.49).toOpacity).toBe(0);
        expect(transitionVisualAt("cut", 0.5).toOpacity).toBe(1);
        expect(transitionVisualAt("dissolve", 2).toOpacity).toBe(1);
        expect(transitionVisualAt("dissolve", -1).toOpacity).toBe(0);
        expect(transitionVisualAt("dissolve", Number.NaN).toOpacity).toBe(0);
    });

    test("非 cut 皆标注近似，cut 精确", () => {
        expect(isTransitionApproximate("cut")).toBe(false);
        for (const kind of ["dissolve", "fade-black", "fade-white", "pixel-dissolve"] as const) expect(isTransitionApproximate(kind)).toBe(true);
    });
});

describe("transitionLayersAt 双层合成（预览/MP4 共用）", () => {
    const from = { startSec: 0, durationSec: 4, sourceStartSec: 2, sourceEndSec: 6, speed: 1 };
    const to = { startSec: 4, durationSec: 4, sourceStartSec: 10, sourceEndSec: 18, speed: 2 };
    const window = transitionWindow("dissolve", 4, 4, 4);

    test("窗口前半：from 运动、to 定格入点；后半：from 定格尾帧、to 运动", () => {
        const early = transitionLayersAt(window, from, to, 3.875);
        expect(early.progress).toBe(0.25);
        expect(early.from.sourceTimeSec).toBe(5.875);
        expect(early.to.sourceTimeSec).toBe(10);
        const late = transitionLayersAt(window, from, to, 4.125);
        expect(late.progress).toBe(0.75);
        expect(late.from.sourceTimeSec).toBe(5.95);
        expect(late.to.sourceTimeSec).toBe(10.25);
    });

    test("同一时刻双层参数确定：opacity 与 visual 一致，fade 带过渡层", () => {
        const fadeWindow = transitionWindow("fade-black", 4, 4, 4);
        const layers = transitionLayersAt(fadeWindow, from, to, 4);
        expect(layers).toMatchObject({ progress: 0.5, overlayOpacity: 1, overlayColor: "#000000" });
        expect(layers.from.opacity).toBe(0);
        expect(layers.to.opacity).toBe(1);
        const pixel = transitionLayersAt(transitionWindow("pixel-dissolve", 4, 4, 4), from, to, 4);
        expect(pixel.from.filter).toContain("blur(6px)");
        expect(pixel.to.filter).toBe(pixel.from.filter);
    });

    test("cut 窗口 progress 按剪辑点前后取 0/1", () => {
        const cutWindow = transitionWindow("cut", 4, 4, 4);
        expect(transitionLayersAt(cutWindow, from, to, 3.99).to.opacity).toBe(0);
        expect(transitionLayersAt(cutWindow, from, to, 4).to.opacity).toBe(1);
    });
});

describe("transitionPreviewProgress 缩略预览循环", () => {
    test("定格-按真实时长推进-定格-循环", () => {
        expect(transitionPreviewProgress(0, 0.5)).toBe(0);
        expect(transitionPreviewProgress(0.59, 0.5)).toBe(0);
        expect(transitionPreviewProgress(0.85, 0.5)).toBe(0.5);
        expect(transitionPreviewProgress(1.1, 0.5)).toBe(1);
        expect(transitionPreviewProgress(1.69, 0.5)).toBe(1);
        expect(transitionPreviewProgress(1.7, 0.5)).toBe(0);
        expect(transitionPreviewProgress(1.7 + 0.85, 0.5)).toBe(0.5);
    });

    test("cut 时长 0 在定格结束瞬间硬切；短转场按钳制后时长推进", () => {
        expect(transitionPreviewProgress(0.59, 0)).toBe(0);
        expect(transitionPreviewProgress(0.6, 0)).toBe(1);
        expect(transitionPreviewProgress(0.6 + 0.15, transitionDurationSec("dissolve", 0.6, 4))).toBe(0.5);
    });
});

describe("导出写出器转场时长对账（短镜头）", () => {
    const shortProject: JianyingProject = {
        name: "短镜头",
        fps: 30,
        width: 1920,
        height: 1080,
        durationSec: 1.2,
        clips: [
            { nodeId: "n1", title: "镜一", storageKey: "video:a", durationSec: 0.6, width: 1920, height: 1080, transitionAfter: "dissolve" },
            { nodeId: "n2", title: "镜二", storageKey: "video:b", durationSec: 0.6, width: 1920, height: 1080 },
        ],
        audioClips: [],
    };
    const paths = ["Resources/01-a.mp4", "Resources/02-b.mp4"];
    // 预览口径：min(0.5, 0.6/2, 0.6/2) = 0.3 秒 = 9 帧 @30fps。
    const expectedSec = transitionDurationSec("dissolve", 0.6, 0.6);

    test("Premiere transitionitem 时长 = 预览时长", () => {
        expect(expectedSec).toBe(0.3);
        const { xml } = buildPremiereXml(shortProject, paths);
        const match = xml.match(/<transitionitem>\s*<start>(\d+)<\/start>\s*<end>(\d+)<\/end>/);
        expect(match).not.toBeNull();
        expect(Number(match![2]) - Number(match![1])).toBe(Math.round(expectedSec * 30));
    });

    test("FCPXML transition duration = 预览时长", () => {
        const { xml } = buildFcpxml(shortProject, paths);
        expect(xml).toContain(`duration="${fcpxmlTime(expectedSec, 30)}"`);
    });

    test("EDL 溶解帧数 = 预览时长帧数", () => {
        const { edl } = buildEdl(shortProject, paths);
        expect(edl).toContain(`D ${String(Math.round(expectedSec * 30)).padStart(3, "0")}`);
        expect(edl).toContain(`* TRANSITION: DISSOLVE ${Math.round(expectedSec * 30)} FRAMES`);
    });
});
