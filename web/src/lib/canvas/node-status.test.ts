// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { deriveNodeStatusKind } from "./node-status";

const node = (type: CanvasNodeData["type"], metadata?: CanvasNodeData["metadata"]): CanvasNodeData => ({ id: "n1", type, title: "t", position: { x: 0, y: 0 }, width: 340, height: 240, metadata });

describe("deriveNodeStatusKind 四色全类型", () => {
    test("全部内置类型空态都是待生成灰（不再只有媒体三类有点）", () => {
        for (const type of Object.values(CanvasNodeType)) expect(deriveNodeStatusKind(node(type)), type).toBe("pending");
        expect(deriveNodeStatusKind(node("svg:vector"))).toBe("pending");
        expect(deriveNodeStatusKind(node("missing:plugin"))).toBe("pending");
    });

    test("生成中/上传中/失败不分类型", () => {
        for (const type of Object.values(CanvasNodeType)) {
            expect(deriveNodeStatusKind(node(type, { status: "loading" })), type).toBe("generating");
            expect(deriveNodeStatusKind(node(type, { status: "loading", uploading: true })), type).toBe("uploading");
            expect(deriveNodeStatusKind(node(type, { status: "error" })), type).toBe("failed");
        }
    });

    test("非媒体 success 也是已生成绿（S17）", () => {
        expect(deriveNodeStatusKind(node(CanvasNodeType.Text, { status: "success" }))).toBe("generated");
        expect(deriveNodeStatusKind(node(CanvasNodeType.Config, { status: "success" }))).toBe("generated");
        expect(deriveNodeStatusKind(node("template:node", { status: "success" }))).toBe("generated");
    });

    test("已有产物内容判已生成：content/槽位/分组有成员/风格有勾选", () => {
        expect(deriveNodeStatusKind(node(CanvasNodeType.Image, { content: "x" }))).toBe("generated");
        expect(deriveNodeStatusKind(node(CanvasNodeType.Text, { texts: [{ id: "a", status: "success", content: "hi" }] }))).toBe("generated");
        expect(deriveNodeStatusKind(node(CanvasNodeType.Group), { groupChildCount: 3 })).toBe("generated");
        expect(deriveNodeStatusKind(node(CanvasNodeType.Group), { groupChildCount: 0 })).toBe("pending");
        expect(deriveNodeStatusKind(node(CanvasNodeType.Style, { stylePalette: ["#fff"] }))).toBe("generated");
        // 配置节点只有提示词不算已生成（产物在下游节点）
        expect(deriveNodeStatusKind(node(CanvasNodeType.Config, { prompt: "cat" }))).toBe("pending");
    });

    test("角色图生成中只认真在跑任务，残留态不冒充；角色失败红", () => {
        const generating = node(CanvasNodeType.Character, { content: "x", characterImageStatus: "generating" });
        expect(deriveNodeStatusKind(generating, { characterLiveGenerating: true })).toBe("generating");
        expect(deriveNodeStatusKind(generating, { characterLiveGenerating: false })).toBe("generated");
        expect(deriveNodeStatusKind(node(CanvasNodeType.Character, { characterImageStatus: "error", characterImageError: "boom" }))).toBe("failed");
    });
});
