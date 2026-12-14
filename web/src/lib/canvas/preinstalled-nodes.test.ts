// @ts-ignore bun:test 仅在 bun test 运行时可用。
import { describe, expect, test } from "bun:test";

import { getNodeDefinition, registerNodeDefinitions, unregisterPluginNodes } from "./node-registry";
import { MEMO_NODE_TYPE, PANORAMA_NODE_TYPE, preinstalledNodeDefinitions, registerPreinstalledNodes, restorePreinstalledNodes } from "./preinstalled-nodes";

describe("预装 memo/全景节点", () => {
    test("与示例插件同 type 注册；memo 不产出资源且不开生成面板，全景走图片渠道面板并产出图片资源", () => {
        registerPreinstalledNodes();
        const memo = getNodeDefinition(MEMO_NODE_TYPE);
        const panorama = getNodeDefinition(PANORAMA_NODE_TYPE);
        expect(memo?.Content).toBeDefined();
        expect(memo?.resource).toBeUndefined();
        expect(memo?.hidePanel).toBe(true);
        expect(panorama?.useBuiltinPanel?.mode).toBe("image");
        expect(panorama?.useBuiltinPanel?.promptPrefix).toContain("equirectangular");
        expect(panorama?.resource?.({ id: "n", type: PANORAMA_NODE_TYPE, title: "", position: { x: 0, y: 0 }, width: 1, height: 1, metadata: { content: "data:image/png;base64,x" } })).toEqual({ kind: "image", url: "data:image/png;base64,x" });
        expect(preinstalledNodeDefinitions().map((def) => def.type)).toEqual([MEMO_NODE_TYPE, PANORAMA_NODE_TYPE]);
    });

    test("同名插件覆盖后停用回落预装实现，不落缺失占位", () => {
        registerNodeDefinitions([{ type: MEMO_NODE_TYPE, title: "插件版", icon: null, defaultSize: { width: 1, height: 1 } }], "sticky-note");
        expect(getNodeDefinition(MEMO_NODE_TYPE)?.title).toBe("插件版");
        unregisterPluginNodes("sticky-note");
        expect(getNodeDefinition(MEMO_NODE_TYPE)).toBeUndefined();
        restorePreinstalledNodes("sticky-note");
        expect(getNodeDefinition(MEMO_NODE_TYPE)?.Content).toBeDefined();
        restorePreinstalledNodes("unknown-plugin");
    });
});
