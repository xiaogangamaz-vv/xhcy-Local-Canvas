// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { fitGroupFrames, planGroupRun, planSelectionConnections, runGroupLayers, sanitizeGroupColor, type GroupRunItem } from "./group-actions";

const node = (id: string, type: CanvasNodeType, x: number, y: number, metadata: CanvasNodeData["metadata"] = {}, width = 100, height = 80): CanvasNodeData => ({ id, type, title: id, position: { x, y }, width, height, metadata });
const conn = (fromNodeId: string, toNodeId: string): CanvasConnection => ({ id: `${fromNodeId}->${toNodeId}`, fromNodeId, toNodeId });

// Bun 雷区：pending promise 用 expect(p).rejects 会卡死事件循环，拒绝断言走 track() 观察者。
function track(promise: Promise<unknown>) {
    const state = { settled: false, rejected: false, message: "" };
    const done = promise.then(
        () => {
            state.settled = true;
        },
        (error: Error) => {
            state.settled = true;
            state.rejected = true;
            state.message = error?.message || "";
        },
    );
    return { state, done };
}

describe("group color (#17)", () => {
    test("only palette colors survive sanitizing", () => {
        expect(sanitizeGroupColor("#0891b2")).toBe("#0891b2");
        expect(sanitizeGroupColor("red")).toBeUndefined();
        expect(sanitizeGroupColor(undefined)).toBeUndefined();
        expect(sanitizeGroupColor(42)).toBeUndefined();
    });
});

describe("fitGroupFrames (#17 分组框随成员)", () => {
    test("frame shrinks/grows to wrap members with group padding; empty group untouched", () => {
        const group = node("g", CanvasNodeType.Group, 0, 0, {}, 500, 400);
        const empty = node("empty", CanvasNodeType.Group, 900, 0, {}, 300, 200);
        const a = node("a", CanvasNodeType.Image, 100, 100, { groupId: "g" });
        const b = node("b", CanvasNodeType.Image, 300, 260, { groupId: "g" });
        const next = fitGroupFrames([group, empty, a, b]);
        const fitted = next.find((item) => item.id === "g")!;
        // wrap: left 100-24, top 100-52, right 400+24, bottom 340+24
        expect([fitted.position.x, fitted.position.y, fitted.width, fitted.height]).toEqual([76, 48, 348, 316]);
        expect(next.find((item) => item.id === "empty")).toBe(empty);
    });

    test("no member movement returns the same array reference", () => {
        const nodes = [node("g", CanvasNodeType.Group, 76, 48, {}, 148, 156), node("a", CanvasNodeType.Image, 100, 100, { groupId: "g" })];
        expect(fitGroupFrames(nodes)).toBe(nodes);
    });
});

describe("planGroupRun (#17 分组逐层运行调度)", () => {
    const members = [
        node("g", CanvasNodeType.Group, 0, 0),
        node("cfgA", CanvasNodeType.Config, 0, 0, { groupId: "g", prompt: "画主图" }),
        node("img", CanvasNodeType.Image, 0, 0, { groupId: "g", content: "blob:x" }),
        node("cfgB", CanvasNodeType.Config, 0, 0, { groupId: "g", generationMode: "video", prompt: "做视频" }),
        node("cfgC", CanvasNodeType.Config, 0, 0, { groupId: "g", prompt: "独立详情图" }),
        node("cfgEmpty", CanvasNodeType.Config, 0, 0, { groupId: "g" }),
        node("outside", CanvasNodeType.Config, 0, 0, { prompt: "组外" }),
    ];

    test("layers follow dependencies through non-runnable intermediates; promptless entries are skipped visibly", () => {
        const plan = planGroupRun("g", members, [conn("cfgA", "img"), conn("img", "cfgB"), conn("outside", "cfgC")]);
        expect(plan.layers.map((layer) => layer.map((item) => item.nodeId).sort())).toEqual([["cfgA", "cfgC"], ["cfgB"]]);
        expect(plan.layers[1][0].mode).toBe("video");
        expect(plan.skipped).toEqual([{ nodeId: "cfgEmpty", title: "cfgEmpty", reason: "no_prompt" }]);
        expect(plan.cyclic).toEqual([]);
    });

    test("cyclic entries are reported, not silently dropped or run", () => {
        const cyclic = [node("g", CanvasNodeType.Group, 0, 0), node("a", CanvasNodeType.Config, 0, 0, { groupId: "g", prompt: "a" }), node("b", CanvasNodeType.Config, 0, 0, { groupId: "g", prompt: "b" })];
        const plan = planGroupRun("g", cyclic, [conn("a", "b"), conn("b", "a")]);
        expect(plan.layers).toEqual([]);
        expect(plan.cyclic.sort()).toEqual(["a", "b"]);
    });
});

describe("runGroupLayers (假端点验证)", () => {
    const item = (nodeId: string): GroupRunItem => ({ nodeId, title: nodeId, mode: "image", prompt: nodeId });

    test("layers run in order, layer members in parallel", async () => {
        const order: string[] = [];
        const outcome = await runGroupLayers([[item("a"), item("b")], [item("c")]], async (entry) => {
            order.push(`start:${entry.nodeId}`);
            await Promise.resolve();
            order.push(`done:${entry.nodeId}`);
        });
        expect(order.indexOf("start:c")).toBeGreaterThan(order.indexOf("done:a"));
        expect(order.indexOf("start:c")).toBeGreaterThan(order.indexOf("done:b"));
        expect(outcome.stoppedAtLayer).toBeNull();
        expect(outcome.layers.map((layer) => layer.succeeded)).toEqual([["a", "b"], ["c"]]);
    });

    test("a failed layer stops downstream layers and carries the original error", async () => {
        const ran: string[] = [];
        const outcome = await runGroupLayers([[item("a")], [item("b")]], async (entry) => {
            ran.push(entry.nodeId);
            throw new Error("假端点 402 余额不足");
        });
        expect(ran).toEqual(["a"]);
        expect(outcome.stoppedAtLayer).toBe(0);
        expect(outcome.layers[0].failed).toEqual([{ nodeId: "a", message: "假端点 402 余额不足" }]);
    });

    test("rejection surfaces through track() without hanging", async () => {
        const tracked = track(
            runGroupLayers([[item("a")]], async () => {
                throw new Error("boom");
            }).then((outcome) => {
                if (outcome.stoppedAtLayer !== null) throw new Error(outcome.layers[0].failed[0].message);
            }),
        );
        await tracked.done;
        expect(tracked.state).toEqual({ settled: true, rejected: true, message: "boom" });
    });
});

describe("planSelectionConnections (#17 拖加号连整个选区)", () => {
    const nodes = [
        node("img1", CanvasNodeType.Image, 0, 0, { content: "blob:1" }),
        node("img2", CanvasNodeType.Image, 0, 100, { content: "blob:2" }),
        node("vid", CanvasNodeType.Video, 0, 200, { content: "blob:v" }),
        node("cfg", CanvasNodeType.Config, 400, 0, { prompt: "x" }),
        node("g", CanvasNodeType.Group, 0, 0, {}, 300, 300),
        node("member", CanvasNodeType.Text, 10, 10, { groupId: "g", content: "文案" }),
    ];

    test("every selected node is validated; duplicates and kind mismatches are skipped with reasons", () => {
        const plan = planSelectionConnections(new Set(["img1", "img2", "vid"]), "cfg", nodes, [conn("img1", "cfg")]);
        expect(plan.add).toEqual([
            { fromNodeId: "img2", toNodeId: "cfg" },
            { fromNodeId: "vid", toNodeId: "cfg" },
        ]);
        expect(plan.skipped.map((skip) => [skip.nodeId, skip.reason])).toEqual([["img1", "duplicate"]]);
    });

    test("group in selection expands to members; target inside selection is not self-connected", () => {
        const plan = planSelectionConnections(new Set(["g", "cfg"]), "cfg", nodes, []);
        expect(plan.add).toEqual([{ fromNodeId: "member", toNodeId: "cfg" }]);
        expect(plan.skipped).toEqual([]);
    });

    test("connecting to a group target is rejected per node with the group reason", () => {
        const plan = planSelectionConnections(new Set(["img1"]), "g", nodes, []);
        expect(plan.add).toEqual([]);
        expect(plan.skipped[0].reason).toBe("target_group");
    });
});

describe("runGroupLayers 进度与停止整批（收尾批泳道 A）", () => {
    const item = (nodeId: string): GroupRunItem => ({ nodeId, title: `节点${nodeId}`, mode: "image", prompt: nodeId });

    test("逐项进度回调：汇总成功/失败点名", async () => {
        const snapshots: Array<{ settled: number; succeeded: number; failed: number }> = [];
        const outcome = await runGroupLayers(
            [[item("a"), item("b")]],
            async (entry) => {
                if (entry.nodeId === "b") throw new Error("假端点失败原文");
            },
            { onProgress: (progress) => snapshots.push({ settled: progress.settled, succeeded: progress.succeeded, failed: progress.failed.length }) },
        );
        expect(snapshots[snapshots.length - 1]).toEqual({ settled: 2, succeeded: 1, failed: 1 });
        expect(outcome.stoppedAtLayer).toBe(0);
    });

    test("停止整批：后续层不派发且逐项点名未派发", async () => {
        const ran: string[] = [];
        let stop = false;
        const outcome = await runGroupLayers(
            [[item("a")], [item("b"), item("c")]],
            async (entry) => {
                ran.push(entry.nodeId);
                stop = true;
            },
            { shouldStop: () => stop },
        );
        expect(ran).toEqual(["a"]);
        expect(outcome.stoppedByUser).toBe(true);
        expect(outcome.stoppedAtLayer).toBe(1);
    });
});
