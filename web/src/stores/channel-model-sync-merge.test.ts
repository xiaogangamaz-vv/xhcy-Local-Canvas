// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { mergeSyncedChannelModels, normalizeDismissedModelNames, type ChannelModel } from "./use-config-store";
import { initialAgentPanelTab } from "./use-agent-store";

describe("mergeSyncedChannelModels 自动同步对账", () => {
    test("平台新模型自动加入并按名字猜能力（视频下拉不再只有旧快照）", () => {
        const existing: ChannelModel[] = [{ name: "MiniMax-H3", capability: "video", capabilityManual: true }];
        const merged = mergeSyncedChannelModels(existing, ["MiniMax-H3", "kling-4.5-preview", "pixverse-video", "wan3.0-video", "deepseek-v4-flash"]);
        expect(merged.addedNames).toEqual(["kling-4.5-preview", "pixverse-video", "wan3.0-video", "deepseek-v4-flash"]);
        const byName = new Map(merged.models.map((model) => [model.name, model.capability]));
        expect(byName.get("kling-4.5-preview")).toBe("video");
        expect(byName.get("pixverse-video")).toBe("video");
        expect(byName.get("wan3.0-video")).toBe("video");
        expect(byName.get("deepseek-v4-flash")).toBe("text");
        expect(byName.get("MiniMax-H3")).toBe("video");
    });

    test("用户取消勾选过的模型不加回", () => {
        const merged = mergeSyncedChannelModels([], ["kling-4.5-preview", "pixverse-video"], ["pixverse-video"]);
        expect(merged.addedNames).toEqual(["kling-4.5-preview"]);
        expect(merged.models.map((model) => model.name)).toEqual(["kling-4.5-preview"]);
    });

    test("拉取未返回标 missing 保留明示，自定义模型不标", () => {
        const existing: ChannelModel[] = [
            { name: "old-video-model", capability: "video" },
            { name: "my-custom", capability: "image", custom: true },
        ];
        const merged = mergeSyncedChannelModels(existing, ["deepseek-v4-flash"]);
        expect(merged.missingNames).toEqual(["old-video-model"]);
        expect(merged.models.find((model) => model.name === "old-video-model")?.missing).toBe(true);
        expect(merged.models.find((model) => model.name === "my-custom")?.missing).toBeUndefined();
    });

    test("存量 text 误判按新猜测归类，人工指定不被覆盖", () => {
        const existing: ChannelModel[] = [
            { name: "pixverse-lipsync", capability: "text" },
            { name: "kling-4.5-preview", capability: "text", capabilityManual: true },
            { name: "MiniMax-H3", capability: "video", capabilityManual: true },
        ];
        const merged = mergeSyncedChannelModels(existing, ["pixverse-lipsync", "kling-4.5-preview", "MiniMax-H3"]);
        expect(merged.recategorizedNames).toEqual(["pixverse-lipsync"]);
        const byName = new Map(merged.models.map((model) => [model.name, model.capability]));
        expect(byName.get("pixverse-lipsync")).toBe("video");
        expect(byName.get("kling-4.5-preview")).toBe("text");
        expect(byName.get("MiniMax-H3")).toBe("video");
    });

    test("人工标注（视觉/脚本）同步后保留", () => {
        const existing: ChannelModel[] = [{ name: "gpt-6.1-sol", capability: "text", vision: true, script: "return 1" }];
        const merged = mergeSyncedChannelModels(existing, ["gpt-6.1-sol", "kimi-k3.1-pro"]);
        const kept = merged.models.find((model) => model.name === "gpt-6.1-sol");
        expect(kept?.vision).toBe(true);
        expect(kept?.script).toBe("return 1");
        expect(merged.addedNames).toEqual(["kimi-k3.1-pro"]);
    });
});

describe("normalizeDismissedModelNames", () => {
    test("去重去空，空名单为 undefined", () => {
        expect(normalizeDismissedModelNames([" a ", "a", "", 42])).toEqual(["a"]);
        expect(normalizeDismissedModelNames([])).toBeUndefined();
        expect(normalizeDismissedModelNames("nope")).toBeUndefined();
    });
});

describe("initialAgentPanelTab 默认落点", () => {
    const storage = (value: string | null) => ({ getItem: () => value });
    test("首次打开落对话页，不落连接设置页", () => {
        expect(initialAgentPanelTab(storage(null))).toBe("chat");
        expect(initialAgentPanelTab(null)).toBe("chat");
    });
    test("上次停留页签恢复，损坏值回退对话页", () => {
        expect(initialAgentPanelTab(storage("history"))).toBe("history");
        expect(initialAgentPanelTab(storage("setup"))).toBe("setup");
        expect(initialAgentPanelTab(storage("bogus"))).toBe("chat");
    });
});
