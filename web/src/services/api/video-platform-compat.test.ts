// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { isMinimaxVideoModel, MINIMAX_VIDEO_RESOLUTIONS, resolveMinimaxVideoResolution } from "./video-platform-compat";

// MiniMax-H3-Lite 实测 400 的补齐：平台只认大写四档（relay/adaptor/minimax/video.go
// VideoResolutions L343-361，ValidateVideoRequest L520-527 大小写敏感精确匹配）；
// 720p 无独立档，按最接近的 768P 发送。

describe("isMinimaxVideoModel", () => {
    test("MiniMax video model ids match case-insensitively", () => {
        expect(isMinimaxVideoModel("MiniMax-H3-Lite")).toBe(true);
        expect(isMinimaxVideoModel("minimax-hailuo-02")).toBe(true);
        expect(isMinimaxVideoModel("MiniMax-H3")).toBe(true);
        expect(isMinimaxVideoModel("  MiniMax-H3-Lite ")).toBe(true);
    });

    test("other vendors do not match", () => {
        expect(isMinimaxVideoModel("seedance-1-0")).toBe(false);
        expect(isMinimaxVideoModel("video-model-x")).toBe(false);
        expect(isMinimaxVideoModel("")).toBe(false);
    });
});

describe("resolveMinimaxVideoResolution", () => {
    test("platform whitelist is exactly the four uppercase tiers", () => {
        expect([...MINIMAX_VIDEO_RESOLUTIONS]).toEqual(["480P", "768P", "1080P", "2K"]);
    });

    test("numeric and lowercase inputs map to uppercase tiers", () => {
        expect(resolveMinimaxVideoResolution("480")).toBe("480P");
        expect(resolveMinimaxVideoResolution("480p")).toBe("480P");
        expect(resolveMinimaxVideoResolution("768")).toBe("768P");
        expect(resolveMinimaxVideoResolution("768P")).toBe("768P");
        expect(resolveMinimaxVideoResolution("1080")).toBe("1080P");
        expect(resolveMinimaxVideoResolution("1080p")).toBe("1080P");
        expect(resolveMinimaxVideoResolution("2K")).toBe("2K");
        expect(resolveMinimaxVideoResolution("1440")).toBe("2K");
    });

    test("720p has no tier and maps to the nearest legal tier 768P", () => {
        expect(resolveMinimaxVideoResolution("720")).toBe("768P");
        expect(resolveMinimaxVideoResolution("720p")).toBe("768P");
    });

    test("named qualities map through the same tiers", () => {
        expect(resolveMinimaxVideoResolution("low")).toBe("480P");
        expect(resolveMinimaxVideoResolution("auto")).toBe("768P");
        expect(resolveMinimaxVideoResolution("medium")).toBe("768P");
        expect(resolveMinimaxVideoResolution("high")).toBe("768P");
    });

    test("unmapped values return undefined for the caller's pre-send error", () => {
        expect(resolveMinimaxVideoResolution("360")).toBe(undefined);
        expect(resolveMinimaxVideoResolution("4k")).toBe(undefined);
        expect(resolveMinimaxVideoResolution("")).toBe(undefined);
        expect(resolveMinimaxVideoResolution(undefined)).toBe(undefined);
    });
});
