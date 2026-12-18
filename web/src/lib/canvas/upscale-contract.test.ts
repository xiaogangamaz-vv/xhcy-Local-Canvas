// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { MAX_UPSCALE_LONG_EDGE, UPSCALE_MULTIPLIERS } from "./canvas-image-data";
import { IMAGE_UPSCALE_CONTRACT, LAYER_DECOMPOSITION_CONTRACT, VIDEO_UPSCALE_CONTRACT } from "./upscale-contract";
import { LAYER_DECOMPOSITION_MODEL_IDS } from "@/services/api/image-platform-compat";
import { videoModelCapability } from "@/services/api/video-model-contract";

// 双份对账：契约结论常量必须与放大实现、视频契约表、图层模型表逐项一致，
// 任一侧改档位而另一侧没改，这里先红（2026-12-18 公开契约核查，见 upscale-contract.ts）。
describe("upscale / layer platform contract (2026-12-18 public check)", () => {
    test("image upscale is local interpolation only: no AI super-resolution model registered, no 6x tier", () => {
        expect(IMAGE_UPSCALE_CONTRACT.kind).toBe("local-interpolation");
        expect(IMAGE_UPSCALE_CONTRACT.aiSuperResolutionRegistered).toBe(false);
        expect([...IMAGE_UPSCALE_CONTRACT.multipliers]).toEqual([...UPSCALE_MULTIPLIERS]);
        expect(IMAGE_UPSCALE_CONTRACT.multipliers).not.toContain(6);
        expect(IMAGE_UPSCALE_CONTRACT.maxLongEdge).toBe(MAX_UPSCALE_LONG_EDGE);
        expect(IMAGE_UPSCALE_CONTRACT.algorithms).toHaveLength(3);
    });

    test("video upscale contract is fixed 4K with no multiplier or fps tiers, matching the video contract table", () => {
        const capability = videoModelCapability(VIDEO_UPSCALE_CONTRACT.modelId);
        expect(capability?.contractVerified).toBe(true);
        expect(capability?.entryWired).toBe(true);
        expect(capability?.resolutions).toEqual([...VIDEO_UPSCALE_CONTRACT.resolutions]);
        expect(VIDEO_UPSCALE_CONTRACT.multiplierTiers).toHaveLength(0);
        expect(VIDEO_UPSCALE_CONTRACT.fpsTiers).toHaveLength(0);
        expect(capability?.minDuration).toBe(VIDEO_UPSCALE_CONTRACT.minDuration);
        expect(capability?.maxDuration).toBe(VIDEO_UPSCALE_CONTRACT.maxDuration);
        expect(capability?.sourceVideoMaxMb).toBe(VIDEO_UPSCALE_CONTRACT.sourceVideoMaxMb);
        expect(capability?.prompt).toBe("rejected");
        expect(capability?.videoInput).toEqual({ min: 1, max: 1 });
    });

    test("layer decomposition IDs are registered but public spec is unpublished and paid verification is pending", () => {
        expect(LAYER_DECOMPOSITION_MODEL_IDS).toEqual(["seedream-v5-flash/layer-decomposition", "seedream-v5-pro/layer-decomposition"]);
        expect(LAYER_DECOMPOSITION_CONTRACT.modelIdsRegistered).toBe(true);
        expect(LAYER_DECOMPOSITION_CONTRACT.publicSpecPublished).toBe(false);
        expect(LAYER_DECOMPOSITION_CONTRACT.canvasAssemblyReady).toBe(true);
        expect(LAYER_DECOMPOSITION_CONTRACT.paidVerified).toBe(false);
    });
});
