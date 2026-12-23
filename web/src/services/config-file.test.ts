// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { importAppConfig } from "./config-file";
import { defaultConfig, useConfigStore } from "@/stores/use-config-store";
import { usePromptSourceStore } from "@/stores/use-prompt-source-store";

const configFile = (extra: Record<string, unknown>) =>
    new File(
        [
            JSON.stringify({
                app: "xhcy-canvas",
                version: 1,
                exportedAt: "2026-12-23T00:00:00.000Z",
                config: { ...defaultConfig, canvasImageCount: "7" },
                promptSources: { sources: [], schedule: { intervalMinutes: 60, lastFetchedAt: "" } },
                ...extra,
            }),
        ],
        "xhcy-canvas-config.json",
        { type: "application/json" },
    );

describe("配置导入导出（WebDAV 下线后）", () => {
    test("旧导出文件含 webdav 字段时忽略不报错，其余配置照常导入", async () => {
        await importAppConfig(configFile({ webdav: { url: "https://nas.example.com/webdav", username: "u", password: "p", directory: "canvas-sync", lastSyncedAt: "" } }));
        expect(useConfigStore.getState().config.canvasImageCount).toBe("7");
        expect("webdav" in useConfigStore.getState()).toBe(false);
        expect(usePromptSourceStore.getState().schedule.intervalMinutes).toBe(60);
    });

    test("新导出形状（无 webdav 字段）可导入", async () => {
        await importAppConfig(configFile({}));
        expect(useConfigStore.getState().config.canvasImageCount).toBe("7");
    });

    test("缺 config/promptSources 仍拒绝", async () => {
        const broken = new File([JSON.stringify({ app: "xhcy-canvas", version: 1 })], "broken.json", { type: "application/json" });
        let error: unknown = null;
        try {
            await importAppConfig(broken);
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(Error);
    });
});
