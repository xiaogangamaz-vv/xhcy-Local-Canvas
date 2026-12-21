// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { applyCanvasAgentOps, type CanvasAgentSnapshot } from "./canvas-agent-ops";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(id: string, x: number, y: number, width = 340, height = 240): CanvasNodeData {
    return { id, type: CanvasNodeType.Text, title: id, position: { x, y }, width, height, metadata: {} } as CanvasNodeData;
}

function snapshot(nodes: CanvasNodeData[], connections: Array<{ id: string; fromNodeId: string; toNodeId: string }> = []): CanvasAgentSnapshot {
    return { projectId: "p", title: "p", nodes, connections, selectedNodeIds: [], viewport: { x: 0, y: 0, k: 1 } };
}

describe("applyCanvasAgentOps receipt and new ops", () => {
    test("insert_between rewires the connection through the new node", () => {
        const result = applyCanvasAgentOps(snapshot([node("a", 0, 0), node("b", 1000, 0)], [{ id: "c1", fromNodeId: "a", toNodeId: "b" }]), [
            { type: "insert_between", id: "mid", fromNodeId: "a", toNodeId: "b" },
        ]);
        expect(result.receipt?.applied).toBe(1);
        expect(result.receipt?.failed).toEqual([]);
        expect(result.nodes.map((item) => item.id)).toContain("mid");
        expect(result.connections.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`).sort()).toEqual(["a->mid", "mid->b"]);
        expect(result.receipt?.deletedConnectionIds).toEqual(["c1"]);
    });

    test("insert_between fails when there is no direct connection", () => {
        const result = applyCanvasAgentOps(snapshot([node("a", 0, 0), node("b", 1000, 0)]), [{ type: "insert_between", fromNodeId: "a", toNodeId: "b" }]);
        expect(result.receipt?.applied).toBe(0);
        expect(result.receipt?.failed[0]?.error).toContain("没有直连");
    });

    test("align_nodes left-aligns and distribute_nodes spaces evenly", () => {
        const base = snapshot([node("a", 100, 0, 100, 100), node("b", 300, 50, 100, 100), node("c", 900, 20, 100, 100)]);
        const aligned = applyCanvasAgentOps(base, [{ type: "align_nodes", ids: ["a", "b", "c"], align: "left" }]);
        expect(aligned.nodes.every((item) => item.position.x === 100)).toBe(true);
        const distributed = applyCanvasAgentOps(base, [{ type: "distribute_nodes", ids: ["a", "b", "c"], direction: "horizontal" }]);
        const xs = distributed.nodes.map((item) => item.position.x).sort((m, n) => m - n);
        // span 100..1000, three 100-wide nodes, gap = (900 - 300) / 2 = 300 → starts 100, 500, 900
        expect(xs).toEqual([100, 500, 900]);
    });

    test("sanitize coerces numeric-string coordinates instead of failing", () => {
        const result = applyCanvasAgentOps(snapshot([]), [{ type: "add_node", id: "n1", x: "120" as unknown as number, y: "30" as unknown as number }]);
        expect(result.receipt?.failed).toEqual([]);
        expect(result.nodes[0].position).toEqual({ x: 120, y: 30 });
    });

    test("unknown op types and self-connections are reported as failures", () => {
        const result = applyCanvasAgentOps(snapshot([node("a", 0, 0)]), [
            { type: "bogus_op" } as never,
            { type: "connect_nodes", fromNodeId: "a", toNodeId: "a" },
        ]);
        expect(result.receipt?.applied).toBe(0);
        expect(result.receipt?.failed.length).toBe(2);
        expect(result.receipt?.failed[0]?.error).toContain("未知操作类型");
        expect(result.receipt?.failed[1]?.error).toContain("自身");
    });
});

describe("storyboard mirror writes pass through the deterministic post-processing layer", () => {
    test("add_node normalizes shot sizes/durations and assigns stable shot ids", () => {
        const result = applyCanvasAgentOps(snapshot([]), [
            {
                type: "add_node",
                id: "sb",
                metadata: {
                    storyboard: {
                        version: 1,
                        step: 2,
                        confirmedSteps: [],
                        shots: [{ no: 1, title: "开场", state: "draft", shotSize: "MS", duration: 30 }],
                    },
                } as never,
            },
        ]);
        expect(result.receipt?.failed).toEqual([]);
        const shots = result.nodes[0].metadata?.storyboard?.shots ?? [];
        expect(shots[0]?.shotSize).toBe("中景");
        expect(shots[0]?.duration).toBe(15);
        expect(typeof shots[0]?.id).toBe("string");
        expect(shots[0]?.id?.startsWith("s-")).toBe(true);
    });

    test("update_node inherits ids and generated products by content when a middle shot is deleted", () => {
        const existing = node("sb", 0, 0);
        existing.metadata = {
            storyboard: {
                version: 1,
                step: 3,
                confirmedSteps: [1],
                shots: [
                    { no: 1, title: "开场", state: "ready", id: "s-keep1", imageNodeId: "img-1" },
                    { no: 2, title: "冲突", state: "ready", id: "s-drop", imageNodeId: "img-2" },
                    { no: 3, title: "收尾", state: "ready", id: "s-keep3", videoNodeId: "vid-3" },
                ],
            } as never,
        };
        const result = applyCanvasAgentOps(snapshot([existing]), [
            {
                type: "update_node",
                id: "sb",
                metadata: {
                    storyboard: {
                        version: 1,
                        step: 3,
                        confirmedSteps: [1],
                        shots: [
                            { no: 1, title: "开场", state: "ready" },
                            { no: 2, title: "收尾", state: "ready" },
                        ],
                    },
                } as never,
            },
        ]);
        expect(result.receipt?.failed).toEqual([]);
        const shots = result.nodes[0].metadata?.storyboard?.shots ?? [];
        expect(shots.map((shot) => shot.id)).toEqual(["s-keep1", "s-keep3"]);
        expect(shots[0]?.imageNodeId).toBe("img-1");
        expect(shots[1]?.videoNodeId).toBe("vid-3");
    });
});

describe("subjects_save op handling in canvas dispatch", () => {
    test("is a known op type and is skipped without touching canvas state or the receipt counts", () => {
        const base = snapshot([node("a", 0, 0)]);
        const result = applyCanvasAgentOps(base, [{ type: "subjects_save", name: "江南古镇 · 雨夜", kind: "scene", lockImages: [{ storageKey: "img-1", role: "主全景" }] }]);
        // 不报「未知操作类型」，也不计 applied/failed——主体库执行结果由面板层按原下标并回回执。
        expect(result.receipt?.failed).toEqual([]);
        expect(result.receipt?.applied).toBe(0);
        expect(result.nodes.map((item) => item.id)).toEqual(["a"]);
        expect(result.receipt?.subjects).toBeUndefined();
    });

    test("mixed batches still apply the canvas ops around a subjects_save", () => {
        const base = snapshot([node("a", 0, 0)]);
        const result = applyCanvasAgentOps(base, [
            { type: "subjects_save", name: "林小满", kind: "character" },
            { type: "add_node", id: "n1", title: "说明", position: { x: 10, y: 20 } },
        ]);
        expect(result.receipt?.failed).toEqual([]);
        expect(result.receipt?.applied).toBe(1);
        expect(result.nodes.map((item) => item.id)).toContain("n1");
    });
});

describe("edit_timeline op (ComfyReel #20)", () => {
    const storyboard = (): CanvasNodeData =>
        ({
            id: "sb1",
            type: CanvasNodeType.Text,
            title: "分镜表",
            position: { x: 0, y: 0 },
            width: 320,
            height: 200,
            metadata: {
                storyboard: {
                    version: 1,
                    step: 3,
                    confirmedSteps: [],
                    shots: [
                        { id: "s1", no: 1, title: "开场", duration: 5, state: "draft" },
                        { id: "s2", no: 2, title: "冲突", duration: 6, state: "draft" },
                    ],
                },
            },
        }) as CanvasNodeData;

    test("applies to snapshot.sequence with a timeline summary in the receipt", () => {
        const result = applyCanvasAgentOps(snapshot([storyboard()]), [{ type: "edit_timeline", order: ["s2", "s1"], durationsSec: { s1: 8 }, transitions: { s2: "cut" } }]);
        expect(result.receipt?.failed).toEqual([]);
        expect(result.receipt?.applied).toBe(1);
        expect(result.sequence?.order).toEqual(["s2", "s1"]);
        expect(result.sequence?.durationOverridesSec).toEqual({ s1: 8 });
        expect(result.receipt?.timeline?.length).toBe(3);
    });

    test("unknown shot key fails visibly and leaves sequence untouched", () => {
        const base = { ...snapshot([storyboard()]), sequence: { version: 1 as const, order: [], durationOverridesSec: { s1: 9 }, disabledShotKeys: [], transitions: {} } };
        const result = applyCanvasAgentOps(base, [{ type: "edit_timeline", order: ["s1", "ghost"] }]);
        expect(result.receipt?.applied).toBe(0);
        expect(result.receipt?.failed[0]?.error).toContain("ghost");
        expect(result.sequence?.durationOverridesSec).toEqual({ s1: 9 });
        expect(result.sequence?.order).toEqual([]);
    });
});

describe("script tools ops (create_script / script_action / episode_check)", () => {
    test("create_script builds a storyboard node with empty confirmedSteps and a script summary", () => {
        const result = applyCanvasAgentOps(snapshot([]), [{ type: "create_script", id: "sb-new", episodeNo: 1, shots: [{ title: "开场", shotSize: "远景", duration: 5 }] }]);
        expect(result.receipt?.failed).toEqual([]);
        expect(result.receipt?.applied).toBe(1);
        expect(result.nodes[0].title).toBe("第 1 集分镜表");
        expect(result.nodes[0].metadata?.storyboard?.confirmedSteps).toEqual([]);
        expect(result.receipt?.script?.[0]).toContain("新建剧本");
        // 幂等重放不重复建。
        const replay = applyCanvasAgentOps(result, [{ type: "create_script", id: "sb-new", episodeNo: 1, shots: [{ title: "开场" }] }]);
        expect(replay.nodes.length).toBe(1);
    });

    test("script_action preserves user confirmedSteps; raw mirror writes cannot forge them", () => {
        const existing = node("sb", 0, 0);
        existing.metadata = { storyboard: { version: 1, step: 3, confirmedSteps: [1], shots: [{ id: "s1", no: 1, title: "开场", state: "ready" }] } as never };
        const acted = applyCanvasAgentOps(snapshot([existing]), [{ type: "script_action", nodeId: "sb", action: "append_shots", shots: [{ title: "新镜" }] }]);
        expect(acted.receipt?.failed).toEqual([]);
        expect(acted.nodes[0].metadata?.storyboard?.confirmedSteps).toEqual([1]);
        expect(acted.nodes[0].metadata?.storyboard?.shots.length).toBe(2);
        // 原始 metadata 写入自填 confirmedSteps=[1,3,5] 也被忽略，只保留既有 [1]。
        const forged = applyCanvasAgentOps(snapshot([existing]), [
            { type: "update_node", id: "sb", metadata: { storyboard: { version: 1, step: 5, confirmedSteps: [1, 3, 5], shots: [{ no: 1, title: "开场", state: "ready" }] } } as never },
        ]);
        expect(forged.nodes[0].metadata?.storyboard?.confirmedSteps).toEqual([1]);
    });

    test("episode_check is read-only and reports issues in the receipt", () => {
        const existing = node("sb", 0, 0);
        existing.metadata = { storyboard: { version: 1, step: 3, confirmedSteps: [], shots: [{ id: "s1", no: 2, state: "failed" }] } as never };
        const result = applyCanvasAgentOps(snapshot([existing]), [{ type: "episode_check" }]);
        expect(result.receipt?.failed).toEqual([]);
        expect(result.receipt?.episodeCheck?.length).toBe(1);
        expect(result.receipt?.episodeCheck?.[0].issues.length).toBeGreaterThan(0);
        expect(result.nodes).toEqual([existing]);
        const missing = applyCanvasAgentOps(snapshot([]), [{ type: "episode_check" }]);
        expect(missing.receipt?.failed.length).toBe(1);
    });
});

describe("duplicate_nodes / group_nodes / director capture dispatch", () => {
    test("duplicate_nodes copies nodes with internal connections remapped and selects copies", () => {
        const base = snapshot(
            [node("a", 0, 0, 100, 100), node("b", 300, 0, 100, 100), node("outside", 900, 0, 100, 100)],
            [
                { id: "c1", fromNodeId: "a", toNodeId: "b" },
                { id: "c2", fromNodeId: "b", toNodeId: "outside" },
            ],
        );
        const result = applyCanvasAgentOps(base, [{ type: "duplicate_nodes", ids: ["a", "b"] }]);
        expect(result.receipt?.failed).toEqual([]);
        expect(result.receipt?.applied).toBe(1);
        expect(result.nodes.length).toBe(5);
        const copies = result.nodes.filter((item) => !["a", "b", "outside"].includes(item.id));
        expect(copies.length).toBe(2);
        expect(copies.every((item) => item.position.x === 36 || item.position.x === 336)).toBe(true);
        // 内部连线 a->b 重映射到副本之间；b->outside 出边不复制。
        const copyIds = new Set(copies.map((item) => item.id));
        expect(result.connections.filter((conn) => copyIds.has(conn.fromNodeId) && copyIds.has(conn.toNodeId)).length).toBe(1);
        expect(result.connections.length).toBe(3);
        expect(result.selectedNodeIds.sort()).toEqual(copies.map((item) => item.id).sort());
        expect(result.receipt?.structure?.[0]).toContain("已复制 2 个节点");
    });

    test("duplicate_nodes rejects locked and missing nodes visibly", () => {
        const locked = { ...node("a", 0, 0), metadata: { locked: true } } as CanvasNodeData;
        const result = applyCanvasAgentOps(snapshot([locked]), [
            { type: "duplicate_nodes", ids: ["a"] },
            { type: "duplicate_nodes", ids: ["missing"] },
        ]);
        expect(result.receipt?.applied).toBe(0);
        expect(result.receipt?.failed.length).toBe(2);
        expect(result.receipt?.failed[0]?.error).toContain("已锁定");
        expect(result.receipt?.failed[1]?.error).toContain("节点不存在");
        expect(result.nodes.length).toBe(1);
    });

    test("group_nodes groups members into a frame and ungroup releases them", () => {
        const base = snapshot([node("a", 0, 0, 100, 100), node("b", 300, 0, 100, 100), node("c", 900, 0, 100, 100)]);
        const grouped = applyCanvasAgentOps(base, [{ type: "group_nodes", action: "group", ids: ["a", "b"], title: "镜头组" }]);
        expect(grouped.receipt?.failed).toEqual([]);
        const group = grouped.nodes.find((item) => item.type === CanvasNodeType.Group);
        expect(group?.title).toBe("镜头组");
        expect(grouped.nodes.filter((item) => item.metadata?.groupId === group?.id).map((item) => item.id).sort()).toEqual(["a", "b"]);
        expect(grouped.selectedNodeIds).toEqual([group?.id]);

        const ungrouped = applyCanvasAgentOps(
            { ...base, nodes: grouped.nodes, connections: grouped.connections },
            [{ type: "group_nodes", action: "ungroup", ids: [group!.id] }],
        );
        expect(ungrouped.receipt?.failed).toEqual([]);
        expect(ungrouped.nodes.some((item) => item.type === CanvasNodeType.Group)).toBe(false);
        expect(ungrouped.nodes.every((item) => !item.metadata?.groupId)).toBe(true);
        expect(ungrouped.nodes.length).toBe(3);
    });

    test("group_nodes with a single member fails visibly instead of making an empty frame", () => {
        const result = applyCanvasAgentOps(snapshot([node("a", 0, 0)]), [{ type: "group_nodes", action: "group", ids: ["a"] }]);
        expect(result.receipt?.applied).toBe(0);
        expect(result.receipt?.failed[0]?.error).toContain("至少需要 2 个");
    });

    test("director_capture / director_render_pass are left to the panel layer, not counted in dispatch", () => {
        const director = { ...node("d1", 0, 0), type: CanvasNodeType.Director3d, metadata: {} } as CanvasNodeData;
        const result = applyCanvasAgentOps(snapshot([director]), [
            { type: "director_capture", nodeId: "d1" },
            { type: "director_render_pass", nodeId: "d1", pass: "depth" },
        ]);
        expect(result.receipt?.applied).toBe(0);
        expect(result.receipt?.failed).toEqual([]);
        expect(result.receipt?.directorCapture).toBeUndefined();
        expect(result.nodes.length).toBe(1);
    });
});

describe("文本节点自适应尺寸（泳道 D）", () => {
    test("add_node 未给宽高按内容派生且回执同尺寸；显式宽高视为手动尺寸", () => {
        const auto = applyCanvasAgentOps(snapshot([]), [{ type: "add_node", id: "t", title: "文本", metadata: { content: "你好世界", status: "success" } }]);
        expect([auto.nodes[0].width, auto.nodes[0].height]).toEqual([176, 96]);
        expect(auto.receipt?.createdNodes[0]).toMatchObject({ width: 176, height: 96 });

        const manual = applyCanvasAgentOps(snapshot([]), [{ type: "add_node", id: "t", title: "文本", width: 520, height: 400, metadata: { content: "你好世界", status: "success" } }]);
        expect([manual.nodes[0].width, manual.nodes[0].height]).toEqual([520, 400]);
        expect(manual.nodes[0].metadata?.textAutoSize).toBe(false);
    });

    test("update_node 改文本跟随尺寸；显式改宽高后不再跟随", () => {
        const base = snapshot([{ ...node("t", 0, 0, 176, 96), title: "文本", metadata: { content: "你好", status: "success", fontSize: 14 } }]);
        const grown = applyCanvasAgentOps(base, [{ type: "update_node", id: "t", metadata: { content: "字".repeat(120) } }]);
        expect(grown.nodes[0].width).toBe(300);

        const resized = applyCanvasAgentOps(grown, [{ type: "update_node", id: "t", patch: { width: 520, height: 400 } }]);
        expect(resized.nodes[0].metadata?.textAutoSize).toBe(false);
        const edited = applyCanvasAgentOps(resized, [{ type: "update_node", id: "t", metadata: { content: "短" } }]);
        expect([edited.nodes[0].width, edited.nodes[0].height]).toEqual([520, 400]);
    });
});
