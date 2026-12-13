// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { assetInFolder, formatDurationMs, listAssetFolders, normalizeAssetFolder, resolveAssetRename } from "./asset-folders";

describe("asset folders (#16)", () => {
    test("normalize trims segments and treats blank as uncategorized", () => {
        expect(normalizeAssetFolder(" 电商 / 主图 ")).toBe("电商/主图");
        expect(normalizeAssetFolder("")).toBeUndefined();
        expect(normalizeAssetFolder(" / / ")).toBeUndefined();
        expect(normalizeAssetFolder(42)).toBeUndefined();
    });

    test("list derives intermediate folders and badge counts include nested assets", () => {
        const folders = listAssetFolders([{ folder: "电商/主图" }, { folder: "电商/主图" }, { folder: "电商/详情" }, { folder: "短剧" }, {}]);
        expect(folders.map((folder) => [folder.path, folder.count, folder.directCount, folder.depth])).toEqual([
            ["电商", 3, 0, 0],
            ["电商/主图", 2, 2, 1],
            ["电商/详情", 1, 1, 1],
            ["短剧", 1, 1, 0],
        ]);
    });

    test("assetInFolder matches itself and descendants, not prefix lookalikes; undefined is uncategorized", () => {
        expect(assetInFolder({ folder: "电商/主图" }, "电商")).toBe(true);
        expect(assetInFolder({ folder: "电商2" }, "电商")).toBe(false);
        expect(assetInFolder({}, undefined)).toBe(true);
        expect(assetInFolder({ folder: "电商" }, undefined)).toBe(false);
    });

    test("rename rejects blank drafts instead of silently clearing the title", () => {
        expect(resolveAssetRename("旧名", "  新名 ")).toBe("新名");
        expect(resolveAssetRename("旧名", "   ")).toBeNull();
        expect(resolveAssetRename("旧名", "")).toBeNull();
    });

    test("formatDurationMs renders m:ss and refuses to invent a duration", () => {
        expect(formatDurationMs(65_000)).toBe("1:05");
        expect(formatDurationMs(4_400)).toBe("0:04");
        expect(formatDurationMs(undefined)).toBeNull();
        expect(formatDurationMs(0)).toBeNull();
        expect(formatDurationMs(Number.NaN)).toBeNull();
    });
});
