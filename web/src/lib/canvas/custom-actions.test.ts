// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    MAX_ACTION_RUNS,
    parseCustomActionImport,
    parseCustomActionRuns,
    parseCustomActions,
    resolveCustomActionOps,
    sanitizeCustomAction,
    serializeCustomActions,
    substituteParams,
    trimActionRuns,
    validateActionParams,
    validateSelectionSlots,
    type CustomAction,
    type CustomActionRunRecord,
} from "./custom-actions";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const node = (id: string, x = 0, y = 0, type: CanvasNodeType = CanvasNodeType.Image): CanvasNodeData => ({ id, type, title: id, position: { x, y }, width: 100, height: 80, metadata: {} }) as CanvasNodeData;

const action = (steps: CustomAction["steps"], extra?: Partial<CustomAction>): CustomAction => ({ id: "a1", name: "测试动作", steps, params: [], slots: [], createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:00.000Z", ...extra });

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

describe("参数槽位（泳道 C）", () => {
    const withParams = () =>
        action([{ type: "add_node", nodeType: "config", title: "{{style}} 方案", prompt: "画 {{count}} 张 {{style}}，开关 {{flag}}", offsetX: 0, offsetY: 0 }], {
            params: [
                { key: "style", label: "风格", type: "select", options: ["水彩", "油画"], defaultValue: "水彩", required: true },
                { key: "count", label: "张数", type: "number", min: 1, max: 4, required: true },
                { key: "flag", label: "开关", type: "boolean" },
            ],
        });

    test("占位替换进 title/prompt，默认值兜底", () => {
        const result = resolveCustomActionOps(withParams(), { nodes: [], selectedNodeIds: [], paramValues: { count: 3, flag: true } });
        if (!("ops" in result)) throw new Error("应解析成功");
        const add = result.ops[0];
        if (add.type !== "add_node") throw new Error("应为 add_node");
        expect(add.title).toBe("水彩 方案");
        expect(add.metadata?.prompt).toBe("画 3 张 水彩，开关 true");
        expect(substituteParams("{{a}}-{{ b }}", { a: 1, b: "x" })).toBe("1-x");
    });

    test("必填/数值范围/下拉选项逐项校验，不过整批不执行", () => {
        const missing = validateActionParams(withParams(), {});
        expect(missing.ok).toBe(false);
        if (!missing.ok) expect(missing.errors.length).toBe(1); // count 必填；style 有默认
        const range = validateActionParams(withParams(), { count: 9 });
        expect(range.ok).toBe(false);
        const option = validateActionParams(withParams(), { count: 2, style: "素描" });
        expect(option.ok).toBe(false);
        const blocked = resolveCustomActionOps(withParams(), { nodes: [], selectedNodeIds: [], paramValues: { count: 0 } });
        expect("errors" in blocked).toBe(true);
    });

    test("未声明占位符报错不静默保留", () => {
        const bad = action([{ type: "add_node", nodeType: "text", prompt: "{{ghost}}", offsetX: 0, offsetY: 0 }]);
        const result = resolveCustomActionOps(bad, { nodes: [], selectedNodeIds: [] });
        expect("errors" in result).toBe(true);
    });
});

describe("选区槽位（泳道 C）", () => {
    const withSlots = () =>
        action(
            [
                { type: "add_node", ref: "cfg", nodeType: "config", offsetX: 0, offsetY: 0, maskFrom: { kind: "slot", slotKey: "img" } },
                { type: "connect_nodes", from: { kind: "slot", slotKey: "img" }, to: { kind: "ref", ref: "cfg" } },
                { type: "run_generation", target: { kind: "ref", ref: "cfg" } },
            ],
            { slots: [{ key: "img", name: "源图", accept: "image", maxCount: 1 }] },
        );

    test("槽位匹配选区，run_generation 链路与蒙版笔触复制+降级警告", () => {
        const source = node("s1");
        source.metadata = { maskStrokes: [{ mode: "paint", size: 10, points: [{ x: 1, y: 2 }] }] };
        const result = resolveCustomActionOps(withSlots(), { nodes: [source], selectedNodeIds: ["s1"] });
        if (!("ops" in result)) throw new Error("应解析成功");
        const add = result.ops[0];
        if (add.type !== "add_node") throw new Error("应为 add_node");
        expect(add.metadata?.maskStrokes?.length).toBe(1);
        expect(add.metadata?.generationType).toBe("edit");
        expect(result.warnings.length).toBe(1);
        expect(result.outputNodeIds).toEqual([add.id]);
    });

    test("超槽/类型不符逐项拦截，不足下限拦截", () => {
        const nodes = [node("i1"), node("i2"), node("t1", 0, 0, CanvasNodeType.Text)];
        const over = validateSelectionSlots(withSlots(), nodes, ["i1", "i2"]);
        expect(over.ok).toBe(false);
        if (!over.ok) expect(over.errors.some((error) => error.includes("i2"))).toBe(true);
        const wrongType = validateSelectionSlots(withSlots(), nodes, ["t1"]);
        expect(wrongType.ok).toBe(false);
        if (!wrongType.ok) expect(wrongType.errors.length).toBe(2); // 不足 + 未被接收点名
        const empty = resolveCustomActionOps(withSlots(), { nodes, selectedNodeIds: [] });
        expect("errors" in empty).toBe(true);
    });

    test("多槽位按顺序消费，每节点只归一个槽位", () => {
        const multi = action([{ type: "select_nodes", targets: [{ kind: "slot", slotKey: "imgs", index: 1 }] }], {
            slots: [
                { key: "imgs", name: "图片组", accept: "image", maxCount: 2 },
                { key: "txt", name: "文本", accept: "text", maxCount: 1, minCount: 0 },
            ],
        });
        const nodes = [node("i1"), node("t1", 0, 0, CanvasNodeType.Text), node("i2")];
        const check = validateSelectionSlots(multi, nodes, ["i1", "t1", "i2"]);
        expect(check.ok).toBe(true);
        expect(check.assignments).toEqual({ imgs: ["i1", "i2"], txt: ["t1"] });
        const result = resolveCustomActionOps(multi, { nodes, selectedNodeIds: ["i1", "t1", "i2"] });
        if (!("ops" in result)) throw new Error("应解析成功");
        expect(result.ops[0]).toEqual({ type: "select_nodes", ids: ["i2"] });
    });
});

describe("信封 v1→v2 升级 / 导入 / 运行记录（泳道 C）", () => {
    test("v1 信封读入自动升级，写出 v2；未知版本整份拒绝", () => {
        const v1 = JSON.stringify({ version: 1, actions: [{ id: "old", name: "旧动作", steps: [{ type: "select_nodes", targets: [{ kind: "selection" }] }], createdAt: "x", updatedAt: "x" }] });
        const parsed = parseCustomActions(v1);
        expect(parsed?.[0].params).toEqual([]);
        expect(parsed?.[0].slots).toEqual([]);
        expect(JSON.parse(serializeCustomActions(parsed!)).version).toBe(2);
        expect(parseCustomActions(JSON.stringify({ version: 3, actions: [] }))).toBeNull();
    });

    test("导入：畸形显形、坏动作逐项拒绝、重名改名、id 冲突换新", () => {
        const existing = [action([{ type: "select_nodes", targets: [{ kind: "selection" }] }])];
        expect(parseCustomActionImport("not json", existing).ok).toBe(false);
        expect(parseCustomActionImport(JSON.stringify({ version: 9, actions: [] }), existing).ok).toBe(false);
        const incoming = JSON.stringify({
            version: 2,
            actions: [
                { id: "a1", name: "测试动作", steps: [{ type: "select_nodes", targets: [{ kind: "selection" }] }] },
                { id: "bad", name: "", steps: [] },
            ],
        });
        const result = parseCustomActionImport(incoming, existing);
        if (!result.ok) throw new Error("应导入成功");
        expect(result.actions.length).toBe(1);
        expect(result.actions[0].id).not.toBe("a1");
        expect(result.renamed.length).toBe(1);
        expect(result.actions[0].name).not.toBe("测试动作");
        expect(result.rejected).toEqual([{ index: 2, reason: expect.any(String) }]);
    });

    test("运行记录上限裁剪与信封解析", () => {
        const record = (index: number): CustomActionRunRecord => ({ id: `r${index}`, actionId: "a1", actionName: "动作", at: "2026-12-15T00:00:00.000Z", applied: 1, totalSteps: 1, failures: [], outputNodeIds: [], inputNodeIds: [] });
        const many = Array.from({ length: MAX_ACTION_RUNS + 10 }, (_, index) => record(index));
        expect(trimActionRuns(many).length).toBe(MAX_ACTION_RUNS);
        expect(trimActionRuns(many)[0].id).toBe("r0");
        const parsed = parseCustomActionRuns(JSON.stringify({ version: 1, runs: many }));
        expect(parsed?.length).toBe(MAX_ACTION_RUNS);
        expect(parseCustomActionRuns(JSON.stringify({ version: 2, runs: [] }))).toBeNull();
        expect(parseCustomActionRuns("broken")).toBeNull();
    });
});

import { executeCustomActionWithMaskFeed } from "./custom-actions";
import type { CanvasAgentOp } from "./canvas-agent-ops";

describe("蒙版笔触喂入编辑链（泳道 B）", () => {
    const strokes = [{ mode: "paint" as const, size: 30, points: [{ x: 5, y: 5 }] }];
    const sourceNode = (): CanvasNodeData => ({ id: "src", type: CanvasNodeType.Image, title: "原图", position: { x: 0, y: 0 }, width: 200, height: 200, metadata: { content: "data:image/png;base64,AA", maskStrokes: strokes } });
    const maskAction = (mode?: "image" | "video") =>
        action([
            { type: "add_node", ref: "edit", nodeType: "config", prompt: "把标注区换成红色", offsetX: 300, offsetY: 0, maskFrom: { kind: "node", nodeId: "src" } },
            { type: "run_generation", target: { kind: "ref", ref: "edit" }, mode: mode || "image" },
        ]);

    test("resolve 产出 maskFeeds，提示词带标注说明", () => {
        const result = resolveCustomActionOps(maskAction(), { nodes: [sourceNode()], selectedNodeIds: ["src"] });
        expect("errors" in result).toBe(false);
        if ("errors" in result) return;
        expect(result.maskFeeds).toHaveLength(1);
        expect(result.maskFeeds[0].sourceNodeId).toBe("src");
        const run = result.ops.find((op) => op.type === "run_generation");
        expect(run?.type === "run_generation" && run.prompt).toContain("蓝色半透明");
    });

    test("来源无笔触 / 模式非 image 逐项拦截报错", () => {
        const noStrokes = sourceNode();
        noStrokes.metadata = { content: "data:," };
        const blocked1 = resolveCustomActionOps(maskAction(), { nodes: [noStrokes], selectedNodeIds: ["src"] });
        expect("errors" in blocked1 && blocked1.errors.join("")).toContain("没有可用的蒙版笔触");
        const blocked2 = resolveCustomActionOps(maskAction("video"), { nodes: [sourceNode()], selectedNodeIds: ["src"] });
        expect("errors" in blocked2 && blocked2.errors.join("")).toContain("不支持蒙版");
    });

    test("假端点栅格化成功：标注图节点+双连线插在派发前，参考顺序原图在前", async () => {
        const applied: CanvasAgentOp[] = [];
        const host = {
            getNodes: () => [sourceNode()],
            getSelectedNodeIds: () => ["src"],
            applyOps: (ops: CanvasAgentOp[]) => {
                applied.push(...ops);
                return { receipt: { applied: ops.length, failed: [], createdNodes: [] } };
            },
        };
        const outcome = await executeCustomActionWithMaskFeed(host, maskAction(), {
            record: false,
            materializeMask: async () => "data:image/png;base64,OVERLAY",
        });
        expect(outcome.ok).toBe(true);
        const types = applied.map((op) => op.type);
        const runIndex = types.indexOf("run_generation");
        const overlayAdd = applied.findIndex((op) => op.type === "add_node" && op.metadata?.content === "data:image/png;base64,OVERLAY");
        expect(overlayAdd).toBeGreaterThan(-1);
        expect(overlayAdd).toBeLessThan(runIndex);
        const connects = applied.filter((op) => op.type === "connect_nodes");
        expect(connects.map((op) => (op.type === "connect_nodes" ? op.fromNodeId : ""))).toEqual(["src", applied[overlayAdd].type === "add_node" ? applied[overlayAdd].id : ""]);
    });

    test("栅格化失败只摘该步派发并带原文，其余 ops 照常", async () => {
        const applied: CanvasAgentOp[] = [];
        const host = {
            getNodes: () => [sourceNode()],
            getSelectedNodeIds: () => ["src"],
            applyOps: (ops: CanvasAgentOp[]) => {
                applied.push(...ops);
                return { receipt: { applied: ops.length, failed: [], createdNodes: [] } };
            },
        };
        const outcome = await executeCustomActionWithMaskFeed(host, maskAction(), {
            record: false,
            materializeMask: async () => {
                throw new Error("源图加载失败原文");
            },
        });
        expect(outcome.ok).toBe(true);
        expect(applied.some((op) => op.type === "run_generation")).toBe(false);
        expect(applied.some((op) => op.type === "add_node")).toBe(true);
        if (outcome.ok) expect(outcome.failures.join("")).toContain("源图加载失败原文");
    });
});
