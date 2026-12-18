import assert from "node:assert/strict";
import test from "node:test";

import { compactCanvasState, findLockedTargets, fullCanvasNode, validateToolCall } from "./tools.js";
import type { CanvasNode, CanvasSnapshot } from "./types.js";

type TieredState = {
    nodes: Array<Record<string, unknown> & { id: string; metadata?: Record<string, unknown> }>;
    groups?: Array<{ groupId: string; groupTitle?: string; count: number; titles: string[]; remainingTitles?: number }>;
    connections: Array<{ id: string }>;
    distantNodeCount?: number;
    distantConnectionCount?: number;
    generationSummary: { total: number; byStatus: { idle: number; loading: number; success: number; error: number }; generatingTitles: string[]; finalizedCount: number; lockedCount: number };
};

const imageEntry = (id: string) => ({ id, status: "success", content: `data:image/png;base64,${"A".repeat(2000)}` });

/**
 * 123+ 节点混合 fixture：视口内图片（带大 images 数组与长 prompt）、两组分组（含 25 个组员触发标题上限）、
 * 无分组远处节点、选中节点、@ 引用节点、角色节点、分镜节点，状态/锁定/定稿按已知计数分布。
 */
function buildFixture(): CanvasSnapshot {
    const nodes: CanvasNode[] = [];
    for (let i = 0; i < 40; i += 1) {
        const metadata: Record<string, unknown> = { prompt: "提示词".repeat(200), images: [imageEntry(`im-${i}-1`), imageEntry(`im-${i}-2`), imageEntry(`im-${i}-3`)] };
        if (i < 10) metadata.status = "loading";
        else if (i < 20) metadata.status = "success";
        else if (i < 25) metadata.status = "error";
        else if (i < 30) metadata.status = "idle";
        if (i < 4) metadata.locked = true;
        if (i >= 4 && i < 10) metadata.finalized = true;
        nodes.push({ id: `img-${String(i + 1).padStart(2, "0")}`, type: "image", title: `图-${String(i + 1).padStart(2, "0")}`, position: { x: (i % 8) * 190, y: Math.floor(i / 8) * 190 }, width: 340, height: 240, metadata });
    }
    nodes.push({ id: "sb-1", type: "text", title: "分镜表", position: { x: 60, y: 60 }, width: 340, height: 240, metadata: { status: "success", storyboard: { version: 1, step: 2, confirmedSteps: [0, 1], shots: [] } } });
    nodes.push({ id: "char-1", type: "character", title: "角色", position: { x: 1200, y: 60 }, width: 300, height: 360, metadata: { content: "角色设定" } });
    nodes.push({ id: "group-1", type: "group", title: "第一组", position: { x: 5000, y: 5000 }, width: 760, height: 480 });
    for (let i = 0; i < 25; i += 1) {
        nodes.push({ id: `g1-${String(i + 1).padStart(2, "0")}`, type: "text", title: `组员-${String(i + 1).padStart(2, "0")}`, position: { x: 6000 + i * 5, y: 6000 }, width: 340, height: 240, metadata: { groupId: "group-1" } });
    }
    nodes.push({ id: "group-2", type: "group", title: "第二组", position: { x: 1400, y: 60 }, width: 760, height: 480 });
    for (let i = 0; i < 3; i += 1) {
        nodes.push({ id: `g2-${String(i + 1).padStart(2, "0")}`, type: "text", title: `二组员-${i + 1}`, position: { x: 7000 + i * 5, y: 7000 }, width: 340, height: 240, metadata: { groupId: "group-2", status: "success" } });
    }
    for (let i = 0; i < 50; i += 1) {
        nodes.push({ id: `far-${String(i + 1).padStart(2, "0")}`, type: "text", title: `远处-${String(i + 1).padStart(2, "0")}`, position: { x: 8000 + i * 5, y: 8000 }, width: 340, height: 240, metadata: { content: "远处内容" } });
    }
    nodes.push({ id: "sel-1", type: "text", title: "选中节点", position: { x: 9000, y: 9000 }, width: 340, height: 240, metadata: { content: "卖点".repeat(250), status: "success", finalized: true } });
    nodes.push({ id: "focus-1", type: "image", title: "引用节点", position: { x: 9500, y: 9500 }, width: 340, height: 240, metadata: { status: "loading", locked: true, images: [imageEntry("f-1"), imageEntry("f-2")] } });
    return {
        projectId: "tiered-fixture",
        title: "tiered-fixture",
        nodes,
        connections: [
            { id: "c1", fromNodeId: "img-01", toNodeId: "img-02" },
            { id: "c2", fromNodeId: "far-01", toNodeId: "far-02" },
            { id: "c3", fromNodeId: "far-01", toNodeId: "img-01" },
            { id: "c4", fromNodeId: "sel-1", toNodeId: "g1-01" },
            { id: "c5", fromNodeId: "g1-01", toNodeId: "g2-01" },
        ],
        selectedNodeIds: ["sel-1"],
        focusNodeIds: ["focus-1"],
        viewport: { x: 0, y: 0, k: 1 },
    };
}

test("tiered canvas state: full tier for selected and focus nodes with untruncated content", () => {
    const state = compactCanvasState(buildFixture()) as unknown as TieredState;
    const selected = state.nodes.find((node) => node.id === "sel-1");
    assert.equal(selected?.metadata?.content, "卖点".repeat(250));
    const focus = state.nodes.find((node) => node.id === "focus-1");
    assert.equal((focus?.metadata?.images as unknown[]).length, 2);
});

test("tiered canvas state: summary tier strips heavy fields and promotes status flags", () => {
    const state = compactCanvasState(buildFixture()) as unknown as TieredState;
    const image = state.nodes.find((node) => node.id === "img-01") as Record<string, unknown> & { metadata?: Record<string, unknown> };
    assert.equal(image.status, "loading");
    assert.equal(image.locked, true);
    assert.equal(image.finalized, false);
    assert.equal(image.metadata?.imageCount, 3);
    assert.equal(image.metadata?.images, undefined);
    assert.match(String(image.metadata?.prompt || ""), /已截断，原 600 字符/);
    const storyboard = state.nodes.find((node) => node.id === "sb-1");
    assert.deepEqual(storyboard?.metadata?.storyboard, { version: 1, step: 2, confirmedSteps: [0, 1], shots: [] });
    const character = state.nodes.find((node) => node.id === "char-1") as Record<string, unknown>;
    assert.equal(character.status, "idle");
});

test("tiered canvas state: distant grouped nodes cluster by group, ungrouped stay slim", () => {
    const state = compactCanvasState(buildFixture()) as unknown as TieredState;
    assert.equal(state.groups?.length, 2);
    const first = state.groups?.find((group) => group.groupId === "group-1");
    assert.equal(first?.groupTitle, "第一组");
    assert.equal(first?.count, 25);
    assert.equal(first?.titles.length, 20);
    assert.equal(first?.remainingTitles, 5);
    const second = state.groups?.find((group) => group.groupId === "group-2");
    assert.equal(second?.count, 3);
    assert.equal(state.distantNodeCount, 79);
    const far = state.nodes.find((node) => node.id === "far-01");
    assert.equal(far?.metadata, undefined);
    assert.equal(state.nodes.some((node) => node.id === "g1-01"), false);
});

test("tiered canvas state: generation summary counts every node by status", () => {
    const state = compactCanvasState(buildFixture()) as unknown as TieredState;
    assert.equal(state.generationSummary.total, 124);
    assert.deepEqual(state.generationSummary.byStatus, { idle: 93, loading: 11, success: 15, error: 5 });
    assert.equal(state.generationSummary.generatingTitles.length, 10);
    assert.equal(state.generationSummary.finalizedCount, 7);
    assert.equal(state.generationSummary.lockedCount, 5);
});

test("tiered canvas state: connections keep only those touching full or summary tiers", () => {
    const state = compactCanvasState(buildFixture()) as unknown as TieredState;
    assert.deepEqual(state.connections.map((connection) => connection.id), ["c1", "c3", "c4"]);
    assert.equal(state.distantConnectionCount, 2);
});

test("tiered canvas state: output is far smaller than full serialization", () => {
    const fixture = buildFixture();
    const tieredLength = JSON.stringify(compactCanvasState(fixture)).length;
    const fullLength = JSON.stringify({ ...fixture, nodes: (fixture.nodes || []).map(fullCanvasNode) }).length;
    // 实测（本机 tsx 运行）：分级输出 39865 字符 vs 全量序列化 294973 字符，分级约为全量的 13.5%。
    assert.ok(tieredLength * 3 < fullLength, `tiered ${tieredLength} should be under a third of full ${fullLength}`);
});

test("tiered canvas state: missing focusNodeIds and viewport fall back gracefully", () => {
    const snapshot: CanvasSnapshot = {
        projectId: "plain",
        nodes: [{ id: "only", type: "text", title: "唯一", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { content: "内容" } }],
        connections: [],
        selectedNodeIds: ["only"],
    };
    const state = compactCanvasState(snapshot) as unknown as TieredState;
    assert.equal(state.nodes[0].metadata?.content, "内容");
    assert.equal(state.generationSummary.total, 1);
    assert.equal(state.groups, undefined);
});

test("director_scene_action on a locked canvas node is a locked write target; read/capture are not", () => {
    const snapshot = {
        projectId: "p1",
        title: "p1",
        nodes: [{ id: "d1", type: "director3d", title: "导演台", position: { x: 0, y: 0 }, width: 400, height: 300, metadata: { locked: true } }],
        connections: [],
        selectedNodeIds: [],
        viewport: { x: 0, y: 0, k: 1 },
    } as unknown as CanvasSnapshot;
    assert.deepEqual(findLockedTargets([{ type: "director_scene_action", nodeId: "d1", action: "add_object" }], snapshot).map((n) => n.id), ["d1"]);
    assert.deepEqual(findLockedTargets([{ type: "director_scene", nodeId: "d1" }, { type: "director_capture", nodeId: "d1" }], snapshot), []);
    // 硬校验：导演台工具目标节点不存在时拦截，存在时放行；get 不带 nodeId 放行。
    assert.match(String(validateToolCall("canvas_director_scene_action", { nodeId: "missing", action: "add_object" }, snapshot)), /目标节点不存在/);
    assert.equal(validateToolCall("canvas_director_scene_action", { nodeId: "d1", action: "add_object" }, snapshot), null);
    assert.equal(validateToolCall("canvas_get_director_scene", {}, snapshot), null);
    assert.match(String(validateToolCall("canvas_director_capture", { nodeId: "missing" }, snapshot)), /目标节点不存在/);
});

test("duplicate/group ops on locked nodes are locked write targets; new tools validate targets", () => {
    const snapshot = {
        projectId: "p1",
        title: "p1",
        nodes: [
            { id: "a", type: "text", title: "A", position: { x: 0, y: 0 }, width: 200, height: 100, metadata: { locked: true } },
            { id: "b", type: "text", title: "B", position: { x: 300, y: 0 }, width: 200, height: 100, metadata: {} },
            { id: "d1", type: "director3d", title: "导演台", position: { x: 0, y: 200 }, width: 400, height: 300, metadata: {} },
        ],
        connections: [],
        selectedNodeIds: [],
        viewport: { x: 0, y: 0, k: 1 },
    } as unknown as CanvasSnapshot;
    assert.deepEqual(findLockedTargets([{ type: "duplicate_nodes", ids: ["a", "b"] }], snapshot).map((n) => n.id), ["a"]);
    assert.deepEqual(findLockedTargets([{ type: "group_nodes", action: "group", ids: ["b", "a"] }], snapshot).map((n) => n.id), ["a"]);
    assert.deepEqual(findLockedTargets([{ type: "director_render_pass", nodeId: "d1", pass: "depth" }], snapshot), []);
    assert.match(String(validateToolCall("canvas_duplicate_nodes", { ids: ["missing"] }, snapshot)), /目标节点不存在/);
    assert.equal(validateToolCall("canvas_group_nodes", { action: "group", ids: ["a", "b"] }, snapshot), null);
    assert.match(String(validateToolCall("canvas_director_render_pass", { nodeId: "missing", pass: "depth" }, snapshot)), /目标节点不存在/);
    assert.equal(validateToolCall("canvas_director_render_pass", { nodeId: "d1", pass: "line" }, snapshot), null);
});
