// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { assembleMultishotPlan, buildMultishotAssembledPrompt, buildMultishotNodes } from "./multishot";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const member = (id: string, type: CanvasNodeData["type"], metadata: CanvasNodeData["metadata"]): CanvasNodeData => ({ id, type, title: id, position: { x: 0, y: 0 }, width: 300, height: 200, metadata });

describe("multishot 多镜头组装", () => {
    test("组装清单：无提示词点名跳过，总时长汇总，单请求不支持明示", () => {
        const plan = assembleMultishotPlan([
            member("a", CanvasNodeType.Config, { composerContent: "开场", seconds: "3" }),
            member("b", CanvasNodeType.Config, {}),
            member("c", CanvasNodeType.Image, { prompt: "不是镜头" }),
            member("d", CanvasNodeType.Video, { prompt: "结尾" }),
        ]);
        expect(plan.shots.map((shot) => shot.prompt)).toEqual(["开场", "结尾"]);
        expect(plan.totalDurationSec).toBe(8);
        expect(plan.singleRequestSupported).toBe(false);
        expect(plan.skipped).toEqual([{ nodeId: "b", title: "b", reason: "no_prompt" }]);
    });

    test("组装文本时间段与逐镜建节点同源", () => {
        const plan = assembleMultishotPlan([member("a", CanvasNodeType.Config, { prompt: "开场", seconds: "3" }), member("d", CanvasNodeType.Video, { prompt: "结尾", seconds: "4" })]);
        const text = buildMultishotAssembledPrompt(plan.shots, "zh-CN");
        expect(text).toContain("镜头1（0s-3s）：开场");
        expect(text).toContain("镜头2（3s-7s）：结尾");
        let seq = 0;
        const built = buildMultishotNodes(plan, { origin: { x: 100, y: 50 }, createId: (kind) => `${kind}-${seq++}` });
        expect(built.nodes).toHaveLength(2);
        expect(built.nodes[0].metadata?.generationMode).toBe("video");
        expect(built.nodes[1].metadata?.seconds).toBe("4");
        expect(built.connections.map((conn) => conn.fromNodeId)).toEqual(["a", "d"]);
        expect(built.dispatch.map((item) => item.prompt)).toEqual(["开场", "结尾"]);
    });
});
