// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { IMAGE_PARAM_PRESETS, STYLE_CHIPS, isChipActive, runBatchOptimize, toggleStyleChip } from "./style-chips";
import { imageSizePresets } from "@/lib/media-size";

describe("style-chips 风格/特效芯片", () => {
    test("芯片开关：拼接、移除、空提示词", () => {
        const chip = STYLE_CHIPS[0];
        const added = toggleStyleChip("红裙模特", chip, "zh-CN");
        expect(added).toBe(`红裙模特，${chip.fragment.zh}`);
        expect(isChipActive(added, chip, "zh-CN")).toBe(true);
        expect(toggleStyleChip(added, chip, "zh-CN")).toBe("红裙模特");
        expect(toggleStyleChip("", chip, "en")).toBe(chip.fragment.en);
        expect(toggleStyleChip("a cat", chip, "en")).toBe(`a cat, ${chip.fragment.en}`);
    });

    test("参数预设尺寸都在既有档位表内", () => {
        const known = new Set(Object.values(imageSizePresets).flatMap((tier) => Object.values(tier)));
        for (const preset of IMAGE_PARAM_PRESETS) expect(known.has(preset.patch.size)).toBe(true);
    });

    test("批量优化：空跳过、失败不连坐、空结果显形、进度回调", async () => {
        const progress: Array<[number, number]> = [];
        const outcome = await runBatchOptimize(
            [
                { nodeId: "a", title: "A", prompt: "p1" },
                { nodeId: "b", title: "B", prompt: "  " },
                { nodeId: "c", title: "C", prompt: "p3" },
                { nodeId: "d", title: "D", prompt: "p4" },
            ],
            async (item) => {
                if (item.nodeId === "c") throw new Error("上游 429 原文");
                if (item.nodeId === "d") return "  ";
                return `${item.prompt} 优化后`;
            },
            (done, total) => progress.push([done, total]),
        );
        expect(outcome.optimized).toEqual([{ nodeId: "a", prompt: "p1 优化后" }]);
        expect(outcome.skipped).toEqual([{ nodeId: "b", title: "B" }]);
        expect(outcome.failed.map((item) => item.message)).toEqual(["上游 429 原文", "优化结果为空，未覆盖原提示词"]);
        expect(progress).toEqual([[1, 4], [2, 4], [3, 4], [4, 4]]);
    });
});
