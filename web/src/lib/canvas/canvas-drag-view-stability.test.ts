// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { classifyConnectionTargets, stableFocusViewportForNode, viewportForContainerOriginChange } from "./canvas-node-geometry";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

function node(id: string, type: CanvasNodeType, x = 0, y = 0, width = 200, height = 160): CanvasNodeData {
    return { id, type, title: id, position: { x, y }, width, height, metadata: {} } as CanvasNodeData;
}

function conn(fromNodeId: string, toNodeId: string, id = `${fromNodeId}->${toNodeId}`): CanvasConnection {
    return { id, fromNodeId, toNodeId };
}

describe("classifyConnectionTargets (#13 拖线期可连/被阻全局反馈)", () => {
    const nodes = [node("img", CanvasNodeType.Image), node("img2", CanvasNodeType.Image), node("vid", CanvasNodeType.Video), node("grp", CanvasNodeType.Group), node("cfg", CanvasNodeType.Config)];

    test("source / connectable / blocked(kind) / blocked(target_group) 一次分清", () => {
        const result = classifyConnectionTargets({ nodeId: "vid", handleType: "source" }, nodes, []);
        expect(result.get("vid")).toEqual({ state: "source" });
        expect(result.get("img")).toEqual({ state: "blocked", reason: "kind_not_accepted" }); // 生图不消费视频参考
        expect(result.get("grp")).toEqual({ state: "blocked", reason: "target_group" });
        expect(result.get("cfg")).toEqual({ state: "connectable" }); // 配置全收
    });

    test("成环与重复边在拖线开始即标 blocked，不等悬停", () => {
        const chain = [node("a", CanvasNodeType.Text), node("b", CanvasNodeType.Text), node("c", CanvasNodeType.Text)];
        const existing = [conn("a", "b"), conn("b", "c")];
        const fromC = classifyConnectionTargets({ nodeId: "c", handleType: "source" }, chain, existing);
        expect(fromC.get("a")).toEqual({ state: "blocked", reason: "cycle" });
        const fromA = classifyConnectionTargets({ nodeId: "a", handleType: "source" }, chain, existing);
        expect(fromA.get("b")).toEqual({ state: "blocked", reason: "duplicate" });
        expect(fromA.get("c")).toEqual({ state: "connectable" }); // 抄近路不成环
    });

    test("重连排除原连线：原目标不因自身标 duplicate", () => {
        const chain = [node("a", CanvasNodeType.Text), node("b", CanvasNodeType.Text)];
        const existing = [conn("a", "b", "keep")];
        expect(classifyConnectionTargets({ nodeId: "a", handleType: "source" }, chain, existing).get("b")?.state).toBe("blocked");
        expect(classifyConnectionTargets({ nodeId: "a", handleType: "source" }, chain, existing, "keep").get("b")).toEqual({ state: "connectable" });
    });
});

describe("viewportForContainerOriginChange (#18 开抽屉画布不动)", () => {
    test("容器左缘右移（抽屉打开）→ viewport 反向补偿，屏幕位置不变", () => {
        const viewport = { x: 120, y: 80, k: 1.5 };
        expect(viewportForContainerOriginChange(viewport, { left: 0, top: 0 }, { left: 301, top: 0 })).toEqual({ x: -181, y: 80, k: 1.5 });
        // 抽屉关闭回到原点，补偿可逆。
        expect(viewportForContainerOriginChange({ x: -181, y: 80, k: 1.5 }, { left: 301, top: 0 }, { left: 0, top: 0 })).toEqual(viewport);
    });

    test("原点不动（右侧缩放/覆盖式面板）→ 同一引用原样返回", () => {
        const viewport = { x: 10, y: 20, k: 1 };
        expect(viewportForContainerOriginChange(viewport, { left: 5, top: 5 }, { left: 5, top: 5 })).toBe(viewport);
    });
});

describe("stableFocusViewportForNode (#18 统一焦点规则)", () => {
    const size = { width: 1200, height: 800 };

    test("已完整可见 → 返回当前 viewport 同一引用（画布完全不动）", () => {
        const current = { x: 0, y: 0, k: 1 };
        expect(stableFocusViewportForNode(node("n", CanvasNodeType.Image, 400, 300), size, current)).toBe(current);
    });

    test("部分出界但当前缩放放得下 → 最小平移、不改缩放", () => {
        const current = { x: 0, y: 0, k: 1 };
        // 节点右缘 1300 > 1200-24，需左移 124；纵向已在留边内不动。
        expect(stableFocusViewportForNode(node("n", CanvasNodeType.Image, 1100, 300), size, current)).toEqual({ x: -124, y: 0, k: 1 });
        // 节点在左上出界：平移到留边处。
        expect(stableFocusViewportForNode(node("n", CanvasNodeType.Image, -500, -300), size, current)).toEqual({ x: 524, y: 324, k: 1 });
    });

    test("当前缩放放不下 → 适配缩放且节点完整落入视口", () => {
        const current = { x: 0, y: 0, k: 2 };
        const big = node("n", CanvasNodeType.Image, 0, 0, 900, 700);
        const target = stableFocusViewportForNode(big, size, current);
        expect(target.k).toBeLessThan(2);
        expect(target.x + big.position.x * target.k).toBeGreaterThanOrEqual(0);
        expect(target.x + (big.position.x + big.width) * target.k).toBeLessThanOrEqual(size.width);
        expect(target.y + (big.position.y + big.height) * target.k).toBeLessThanOrEqual(size.height);
    });

    test("下方提示词面板（frame.below）计入可见判定", () => {
        const current = { x: 0, y: 0, k: 1 };
        const target = node("n", CanvasNodeType.Image, 400, 560); // 节点底 720，面板再占 200 → 920 > 776
        const result = stableFocusViewportForNode(target, size, current, { below: 200 });
        expect(result).not.toBe(current);
        expect(result.y + 720 + 200).toBeLessThanOrEqual(size.height - 24);
    });
});

describe("提示词无长度限制与计数器 (#23 现状锁定)", () => {
    test("提示词输入组件不带 maxLength/showCount（取消限制已是现状，防回退）", () => {
        for (const file of ["../../components/canvas/canvas-resource-mention-textarea.tsx", "../../components/canvas/canvas-prompt-chip-input.tsx", "../../components/canvas/canvas-node-prompt-panel.tsx"]) {
            const source = readFileSync(new URL(file, import.meta.url), "utf8");
            expect(source).not.toContain("maxLength");
            expect(source).not.toContain("showCount");
        }
    });
});
