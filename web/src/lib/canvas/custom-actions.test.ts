// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { parseCustomActions, resolveCustomActionOps, sanitizeCustomAction, serializeCustomActions, type CustomAction } from "./custom-actions";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const node = (id: string, x = 0, y = 0): CanvasNodeData => ({ id, type: CanvasNodeType.Image, title: id, position: { x, y }, width: 100, height: 80, metadata: {} }) as CanvasNodeData;

const action = (steps: CustomAction["steps"]): CustomAction => ({ id: "a1", name: "测试动作", steps, createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:00.000Z" });

describe("sanitizeCustomAction / parseCustomActions", () => {
    test("合法动作原样保留，坏步骤整动作丢弃", () => {
        const good = action([{ type: "add_node", nodeType: "text", offsetX: 10, offsetY: 20 }]);
        expect(sanitizeCustomAction(good)?.steps.length).toBe(1);
        expect(sanitizeCustomAction({ ...good, steps: [{ type: "hack" }] })).toBeNull();
        expect(sanitizeCustomAction({ ...good, name: "  " })).toBeNull();
        expect(sanitizeCustomAction({ ...good, steps: [] })).toBeNull();
    });

    test("信封版本不对整份拒绝；单个坏动作不连坐", () => {
        const good = action([{ type: "select_nodes", targets: [{ kind: "selection" }] }]);
        expect(parseCustomActions(serializeCustomActions([good]))?.length).toBe(1);
        expect(parseCustomActions(JSON.stringify({ version: 99, actions: [] }))).toBeNull();
        expect(parseCustomActions("not json")).toBeNull();
        const mixed = parseCustomActions(JSON.stringify({ version: 1, actions: [good, { id: "bad" }] }));
        expect(mixed?.map((item) => item.id)).toEqual(["a1"]);
        expect(parseCustomActions(null)).toBeNull();
    });

    test("端点与枚举值严格校验", () => {
        const badAlign = action([{ type: "align_nodes", targets: [{ kind: "selection" }], align: "diagonal" as never }]);
        expect(sanitizeCustomAction(badAlign)).toBeNull();
        const badEndpoint = action([{ type: "delete_node", target: { kind: "ref", ref: "" } }]);
        expect(sanitizeCustomAction(badEndpoint)).toBeNull();
    });
});

describe("resolveCustomActionOps", () => {
    test("锚点取选区包围盒中心，add_node 落点 = 锚点 + 偏移，ref 串起连线与生成", () => {
        const nodes = [node("s1", 0, 0), node("s2", 200, 0)];
        const built = action([
            { type: "add_node", ref: "cfg", nodeType: "config", offsetX: 40, offsetY: 10 },
            { type: "connect_nodes", from: { kind: "selection" }, to: { kind: "ref", ref: "cfg" } },
            { type: "run_generation", target: { kind: "ref", ref: "cfg" } },
        ]);
        const result = resolveCustomActionOps(built, { nodes, selectedNodeIds: ["s1", "s2"] });
        if (!("ops" in result)) throw new Error("应解析成功");
        // 选区包围盒：x 0..300 → 中心 150；y 0..80 → 中心 40。
        const add = result.ops[0];
        expect(add.type).toBe("add_node");
        if (add.type === "add_node") expect(add.position).toEqual({ x: 190, y: 50 });
        const connect = result.ops[1];
        expect(connect.type).toBe("connect_nodes");
        if (connect.type === "connect_nodes" && add.type === "add_node") {
            expect(connect.fromNodeId).toBe("s1");
            expect(connect.toNodeId).toBe(add.id);
        }
        expect(result.ops[2].type).toBe("run_generation");
    });

    test("未知 ref / 已删节点 / 无选区时整批报错不执行", () => {
        const nodes = [node("s1")];
        const unknownRef = resolveCustomActionOps(action([{ type: "delete_node", target: { kind: "ref", ref: "ghost" } }]), { nodes, selectedNodeIds: ["s1"] });
        expect("errors" in unknownRef).toBe(true);
        const missingNode = resolveCustomActionOps(action([{ type: "delete_node", target: { kind: "node", nodeId: "gone" } }]), { nodes, selectedNodeIds: ["s1"] });
        expect("errors" in missingNode).toBe(true);
        const noSelection = resolveCustomActionOps(action([{ type: "delete_node", target: { kind: "selection" } }]), { nodes, selectedNodeIds: [] });
        expect("errors" in noSelection).toBe(true);
    });

    test("无选区时锚点退到全部节点包围盒中心，空画布为原点", () => {
        const nodes = [node("s1", 100, 100)];
        const built = action([{ type: "add_node", nodeType: "text", offsetX: 0, offsetY: 0 }]);
        const withNodes = resolveCustomActionOps(built, { nodes, selectedNodeIds: [] });
        if (!("ops" in withNodes)) throw new Error("应解析成功");
        const first = withNodes.ops[0];
        if (first.type === "add_node") expect(first.position).toEqual({ x: 150, y: 140 });
        const empty = resolveCustomActionOps(built, { nodes: [], selectedNodeIds: [] });
        if (!("ops" in empty)) throw new Error("应解析成功");
        const emptyFirst = empty.ops[0];
        if (emptyFirst.type === "add_node") expect(emptyFirst.position).toEqual({ x: 0, y: 0 });
    });
});
