// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { buildAllNodeMentionReferences, buildConnectedNodesByNodeId, buildNodeMentionReferences } from "./canvas-resource-references";

function node(id: string, type: CanvasNodeType, metadata?: CanvasNodeData["metadata"]): CanvasNodeData {
    return { id, type, title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata };
}

function conn(id: string, fromNodeId: string, toNodeId: string): CanvasConnection {
    return { id, fromNodeId, toNodeId };
}

// 图：img1/text1 -> config；group(成员 img2/img3) -> config；config -> result；img1 -> result（结果节点直连配置时走配置输入）；孤立 img4 自身资源；empty 文本无内容非资源。
function fixture() {
    const nodes = [
        node("img1", CanvasNodeType.Image, { content: "blob:img1" }),
        node("text1", CanvasNodeType.Text, { content: "hello" }),
        node("group", CanvasNodeType.Group),
        node("img2", CanvasNodeType.Image, { content: "blob:img2", groupId: "group" }),
        node("img3", CanvasNodeType.Image, { content: "blob:img3", groupId: "group" }),
        node("config", CanvasNodeType.Config),
        node("result", CanvasNodeType.Image, { content: "blob:result" }),
        node("img4", CanvasNodeType.Image, { content: "blob:img4" }),
        node("empty", CanvasNodeType.Text, {}),
    ];
    const connections = [conn("c1", "img1", "config"), conn("c2", "text1", "config"), conn("c3", "group", "config"), conn("c4", "config", "result"), conn("c5", "img1", "result"), conn("c7", "missing", "config")];
    return { nodes, connections };
}

describe("buildAllNodeMentionReferences", () => {
    test("matches per-node buildNodeMentionReferences for every node (config/group/self/empty paths)", () => {
        const { nodes, connections } = fixture();
        const all = buildAllNodeMentionReferences(nodes, connections);
        for (const item of nodes) {
            expect(all.get(item.id)).toEqual(buildNodeMentionReferences(item, nodes, connections));
        }
        // 配置输入展开组子节点并去重，顺序与连线顺序一致。
        expect(all.get("config")?.map((ref) => ref.nodeId)).toEqual(["img1", "text1", "img2", "img3"]);
        // 指向配置的源节点：走配置输入且不含自身。
        expect(all.get("img1")?.map((ref) => ref.nodeId)).toEqual(["text1", "img2", "img3"]);
        // 结果节点只有自身入边（配置节点本身非资源被过滤）。
        expect(all.get("result")?.map((ref) => ref.nodeId)).toEqual(["img1"]);
        expect(all.get("img4")?.map((ref) => ref.nodeId)).toEqual(["img4"]);
        expect(all.get("empty")).toEqual([]);
    });

    test("reuses previous arrays when content is unchanged, replaces only changed nodes", () => {
        const { nodes, connections } = fixture();
        const first = buildAllNodeMentionReferences(nodes, connections);
        // 无关节点标题变化：只有引用到它的节点数组换新，其余复用旧引用。
        const renamed = nodes.map((item) => (item.id === "img4" ? { ...item, title: "renamed" } : item));
        const second = buildAllNodeMentionReferences(renamed, connections, first);
        expect(second.get("config")).toBe(first.get("config"));
        expect(second.get("result")).toBe(first.get("result"));
        expect(second.get("img1")).toBe(first.get("img1"));
        expect(second.get("img4")).not.toBe(first.get("img4"));
        expect(second.get("img4")?.[0]?.title).toBe("renamed");
        // 完全相同的输入：全部复用。
        const third = buildAllNodeMentionReferences(renamed, connections, second);
        for (const item of renamed) expect(third.get(item.id)).toBe(second.get(item.id));
    });
});

describe("buildConnectedNodesByNodeId", () => {
    test("groups upstream nodes in connection order and skips missing sources", () => {
        const { nodes, connections } = fixture();
        const map = buildConnectedNodesByNodeId(nodes, connections);
        expect(map.get("config")?.map((item) => item.id)).toEqual(["img1", "text1", "group"]);
        expect(map.get("result")?.map((item) => item.id)).toEqual(["config", "img1"]);
        expect(map.get("img1")).toBeUndefined();
    });

    test("reuses previous arrays when the node reference sequence is unchanged", () => {
        const { nodes, connections } = fixture();
        const first = buildConnectedNodesByNodeId(nodes, connections);
        const second = buildConnectedNodesByNodeId(nodes, connections, first);
        expect(second.get("config")).toBe(first.get("config"));
        expect(second.get("result")).toBe(first.get("result"));
        // 上游节点换新对象（编辑）：引用序列变了，不复用。
        const edited = nodes.map((item) => (item.id === "img1" ? { ...item, title: "edited" } : item));
        const third = buildConnectedNodesByNodeId(edited, connections, first);
        expect(third.get("config")).not.toBe(first.get("config"));
        expect(third.get("result")).not.toBe(first.get("result"));
    });
});
