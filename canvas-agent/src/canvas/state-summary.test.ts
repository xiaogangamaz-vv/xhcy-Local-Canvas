import assert from "node:assert/strict";
import test from "node:test";

import { buildCanvasStateSummary, CANVAS_SUMMARY_MAX_CHARS, computeCanvasVersion} from "./state-summary.js";
import type { CanvasNode, CanvasSnapshot} from "./types.js";

function node(id: string, overrides: Partial<CanvasNode> = {}): CanvasNode {
return { id, type: "image", title: `标题-${id}`, position: { x: 10, y: 20}, width: 320, height: 240,...overrides};
}

function snapshot(overrides: Partial<CanvasSnapshot> = {}): CanvasSnapshot {
return {
projectId: "proj-1",
nodes: [node("a"), node("b", { type: "text", metadata: { locked: true, status: "success"}})],
connections: [{ id: "c1", fromNodeId: "a", toNodeId: "b"}],
selectedNodeIds: ["b"],
viewport: { x: 0, y: 0, k: 1},
...overrides,
};
}

test("computeCanvasVersion is null without a snapshot and stable across key order", () => {
assert.equal(computeCanvasVersion(null), null);
const first = snapshot({ nodes: [node("a", { metadata: { status: "idle", locked: false}})]});
const reordered = snapshot({ nodes: [node("a", { metadata: { locked: false, status: "idle"}})]});
assert.equal(computeCanvasVersion(first), computeCanvasVersion(reordered));
});

test("computeCanvasVersion changes with content but not with viewport or selection", () => {
const base = snapshot();
const baseVersion = computeCanvasVersion(base);
assert.ok(baseVersion);
assert.notEqual(computeCanvasVersion(snapshot({ nodes: [node("a", { title: "改名"}), node("b")]})), baseVersion);
assert.notEqual(computeCanvasVersion(snapshot({ connections: []})), baseVersion);
assert.equal(computeCanvasVersion(snapshot({ viewport: { x: -500, y: -300, k: 2}})), baseVersion);
assert.equal(computeCanvasVersion(snapshot({ selectedNodeIds: ["a"]})), baseVersion);
});

test("buildCanvasStateSummary renders version, selection, node flags and edges compactly", () => {
const state = snapshot();
const text = buildCanvasStateSummary(state);
assert.ok(text);
assert.ok(text.startsWith(`【画布状态摘要】版本 ${computeCanvasVersion(state)}`));
assert.match(text, /节点 2｜连线 1｜选区 1/);
assert.match(text, /选区：「标题-b」\(b\)/);
// 选区节点优先列在前面，且锁定与状态标记跟在行尾。
const lines = text.split("\n");
const nodeLines = lines.filter((line) => line.startsWith("- "));
assert.equal(nodeLines.length, 3); // 两条节点 + 一条连线
assert.match(nodeLines[0], /^- b text /);
assert.match(nodeLines[0], /锁定/);
assert.match(nodeLines[0], /状态:success/);
assert.match(nodeLines[1], /^- a image /);
assert.match(text, /- a → b/);
assert.ok(!text.includes("已裁剪"));
});

test("buildCanvasStateSummary returns null without a snapshot and handles an empty canvas", () => {
assert.equal(buildCanvasStateSummary(null), null);
const text = buildCanvasStateSummary(snapshot({ nodes: [], connections: [], selectedNodeIds: []}));
assert.ok(text);
assert.match(text, /节点 0｜连线 0｜选区 0/);
});

test("buildCanvasStateSummary trims by priority and discloses the trim", () => {
const nodes = Array.from({ length: 300}, (_, index) => node(`n-${index}`, { title: `一个很长的节点标题用来撑满摘要预算-${index}-xxxxxxxxxxxxxxxxxxxx`, position: { x: index * 30, y: 0}}));
const state = snapshot({ nodes, connections: [], selectedNodeIds: ["n-299"]});
const text = buildCanvasStateSummary(state);
assert.ok(text);
assert.ok(text.length <= CANVAS_SUMMARY_MAX_CHARS, `summary length ${text.length} exceeds cap`);
assert.match(text, /已裁剪：共 300 个，仅列 \d+ 个/);
// 选区节点排在最前且一定在列（哪怕它在原序里是最后一个）。
const firstNodeLine = text.split("\n").find((line) => line.startsWith("- "));
assert.match(firstNodeLine || "", /^- n-299 /);
});
