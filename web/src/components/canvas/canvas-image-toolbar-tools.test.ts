// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

// 工具模块经 i18n -> constant/env 读构建期全局量与 localStorage；bun test 里先 stub 再动态导入。
(globalThis as Record<string, unknown>).__APP_VERSION__ = "test";
if (typeof globalThis.localStorage === "undefined") {
    const store = new Map<string, string>();
    (globalThis as Record<string, unknown>).localStorage = {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
    };
}

const tools = await import("./canvas-image-toolbar-tools");
const { defaultImageQuickToolIds, imageToolDefinitions, moveImageQuickToolId, normalizeImageQuickToolIds, readImageQuickToolsConfig, resetImageQuickToolsConfig, setImageQuickToolVisible, sortByImageQuickToolOrder } = tools;

describe("normalizeImageQuickToolIds 顺序保留", () => {
    test("保留用户顺序，不按定义序重排", () => {
        expect(normalizeImageQuickToolIds(["crop", "info", "download", "maskEdit"])).toEqual(["crop", "info", "download", "maskEdit"]);
    });

    test("去重、过滤未知 id 与非字符串", () => {
        expect(normalizeImageQuickToolIds(["crop", "crop", "nope", 42, null, "info"])).toEqual(["crop", "info"]);
    });

    test("缺失工具不自动补入（含新增默认可见工具）", () => {
        const ids = normalizeImageQuickToolIds(["info", "crop"]);
        expect(ids).toEqual(["info", "crop"]);
        expect(ids).not.toContain("annotate");
    });
});

describe("readImageQuickToolsConfig 旧格式兼容", () => {
    test("纯数组旧格式：顺序保留、showLabels 默认关", () => {
        expect(readImageQuickToolsConfig(["download", "info", "crop"])).toEqual({ ids: ["download", "info", "crop"], showLabels: false });
    });

    test("对象格式：ids 顺序保留、showLabels 透传", () => {
        expect(readImageQuickToolsConfig({ ids: ["transform", "info"], showLabels: true })).toEqual({ ids: ["transform", "info"], showLabels: true });
    });

    test("损坏/缺失回退默认集（副本，改动不污染默认）", () => {
        const config = readImageQuickToolsConfig("garbage");
        expect(config.ids).toEqual(defaultImageQuickToolIds);
        config.ids.push("erase");
        expect(defaultImageQuickToolIds).not.toContain("erase");
        expect(readImageQuickToolsConfig({ showLabels: true }).ids).toEqual(defaultImageQuickToolIds);
    });
});

describe("排序 / 显隐 / 恢复默认", () => {
    test("move 上移下移一位，越界与不在集原样返回", () => {
        const ids = ["info", "crop", "download"] as const;
        expect(moveImageQuickToolId([...ids], "crop", -1)).toEqual(["crop", "info", "download"]);
        expect(moveImageQuickToolId([...ids], "crop", 1)).toEqual(["info", "download", "crop"]);
        const same = [...ids];
        expect(moveImageQuickToolId(same, "info", -1)).toBe(same);
        expect(moveImageQuickToolId(same, "download", 1)).toBe(same);
        expect(moveImageQuickToolId(same, "erase", -1)).toBe(same);
    });

    test("勾选显示追加末尾保序，隐藏移除，无变化同引用", () => {
        expect(setImageQuickToolVisible(["crop", "info"], "annotate", true)).toEqual(["crop", "info", "annotate"]);
        expect(setImageQuickToolVisible(["crop", "info"], "crop", false)).toEqual(["info"]);
        const same = ["crop", "info"] as const;
        expect(setImageQuickToolVisible([...same], "crop", true)).toEqual(["crop", "info"]);
    });

    test("恢复默认 = 默认显隐集顺序 + 不显示文字，且为副本", () => {
        const config = resetImageQuickToolsConfig();
        expect(config).toEqual({ ids: defaultImageQuickToolIds, showLabels: false });
        config.ids.length = 0;
        expect(defaultImageQuickToolIds.length).toBeGreaterThan(0);
    });

    test("sortByImageQuickToolOrder 按已选序，未选排末尾保相对序", () => {
        const list = [{ id: "info" }, { id: "crop" }, { id: "download" }, { id: "erase" }];
        expect(sortByImageQuickToolOrder(list, ["download", "info"]).map((item) => item.id)).toEqual(["download", "info", "crop", "erase"]);
    });
});

describe("新增工具定义", () => {
    test("annotate/transform/imagePresets 默认可见，均可勾选", () => {
        const byId = new Map(imageToolDefinitions.map((tool) => [tool.id, tool]));
        expect(byId.get("annotate")?.defaultVisible).toBe(true);
        expect(byId.get("transform")?.defaultVisible).toBe(true);
        expect(byId.get("imagePresets")?.defaultVisible).toBe(true);
        expect(defaultImageQuickToolIds).toContain("annotate");
        expect(defaultImageQuickToolIds).toContain("transform");
        expect(defaultImageQuickToolIds).toContain("imagePresets");
        expect(normalizeImageQuickToolIds(["imagePresets"])).toEqual(["imagePresets"]);
    });

    test("run 分发到对应 handler", () => {
        const calls: string[] = [];
        const handlers = new Proxy(
            {},
            {
                get: (_target, prop) => () => calls.push(String(prop)),
            },
        ) as never;
        const node = { id: "n1" } as never;
        for (const id of ["annotate", "transform", "imagePresets"] as const) {
            imageToolDefinitions.find((tool) => tool.id === id)?.run(node, handlers);
        }
        expect(calls).toEqual(["onAnnotate", "onTransform", "onImagePresets"]);
    });
});
