import assert from "node:assert/strict";
import test from "node:test";

import { CANVAS_READ_BUDGET_BYTES, compactCanvasState, fullCanvasNode, protectedCanvasNode, readCanvasState } from "./tools.js";
import type { CanvasNode, CanvasSnapshot } from "./types.js";

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
const dataUrl = (size: number) => `data:image/png;base64,${"A".repeat(size)}`;

type PageResult = {
    nodes: Array<Record<string, unknown>>;
    pagination?: { totalNodes: number; deliveredCount: number; nextCursor: string | null; truncatedFields?: Array<{ field: string; originalLength: number; kind: string }> };
};

/** 24 个选中（全量档）节点、每条正文 5000 字符：压缩后总量约 120KB，必然触发分页。 */
function bigState(): CanvasSnapshot {
    const nodes: CanvasNode[] = [];
    for (let i = 0; i < 24; i += 1) {
        nodes.push({ id: `n-${i}`, type: "text", title: `节点-${i}`, position: { x: i * 10, y: 0 }, width: 340, height: 240, metadata: { content: "x".repeat(5000) } });
    }
    return { projectId: "big", title: "big", nodes, connections: [], selectedNodeIds: nodes.map((node) => node.id), viewport: { x: 0, y: 0, k: 1 } };
}

function smallState(): CanvasSnapshot {
    return {
        projectId: "small",
        title: "small",
        nodes: [
            { id: "a", type: "text", title: "甲", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { content: "正文", prompt: "提示词", status: "success" } },
            { id: "b", type: "text", title: "乙", position: { x: 100, y: 0 }, width: 340, height: 240, metadata: { content: "正文二", prompt: "提示词二" } },
        ],
        connections: [],
        selectedNodeIds: [],
        viewport: { x: 0, y: 0, k: 1 },
    };
}

test("readCanvasState under budget returns the compact state unchanged, without pagination fields", () => {
    const state = smallState();
    const result = readCanvasState(state) as Record<string, unknown>;
    assert.deepEqual(result, compactCanvasState(state));
    assert.ok(!("pagination" in result));
});

test("readCanvasState paginates an over-budget state: every page fits, cursors walk to the end, order preserved", () => {
    const state = bigState();
    const ids: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    for (;;) {
        const result = readCanvasState(state, cursor ? { cursor } : {}) as PageResult;
        assert.ok(bytes(result) <= CANVAS_READ_BUDGET_BYTES, `page ${pages + 1} exceeds the read budget: ${bytes(result)}`);
        assert.ok(result.pagination, "over-budget reads must carry pagination info");
        assert.equal(result.pagination.totalNodes, 24);
        ids.push(...result.nodes.map((node) => String(node.id)));
        pages += 1;
        assert.equal(result.pagination.deliveredCount, ids.length);
        if (!result.pagination.nextCursor) break;
        cursor = result.pagination.nextCursor;
        assert.ok(pages < 10, "pagination does not terminate");
    }
    assert.ok(pages >= 2, "expected at least two pages");
    assert.deepEqual(ids, Array.from({ length: 24 }, (_, i) => `n-${i}`));
});

test("readCanvasState shrinks a single oversized node entry instead of emitting an over-budget page", () => {
    const state: CanvasSnapshot = {
        projectId: "huge",
        title: "huge",
        nodes: [{ id: "img-1", type: "image", title: "大图", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { content: dataUrl(200_000) } }],
        connections: [],
        selectedNodeIds: ["img-1"],
        viewport: { x: 0, y: 0, k: 1 },
    };
    const result = readCanvasState(state) as PageResult;
    assert.ok(bytes(result) <= CANVAS_READ_BUDGET_BYTES);
    assert.equal(result.nodes.length, 1);
    const content = (result.nodes[0].metadata as Record<string, unknown>).content as Record<string, unknown>;
    assert.equal(content.dataUrlOmitted, true);
    assert.equal(content.mimeType, "image/png");
    assert.ok(Number(content.byteLength) > 100_000);
    const notes = result.pagination?.truncatedFields || [];
    assert.ok(notes.some((note) => note.field === "nodes[0].metadata.content" && note.kind === "dataUrl"));
});

test("readCanvasState rejects invalid cursors with a readable error instead of clamping silently", () => {
    const state = bigState();
    assert.throws(() => readCanvasState(state, { cursor: "abc" }), /cursor 不合法/);
    assert.throws(() => readCanvasState(state, { cursor: "999" }), /cursor 不合法/);
    assert.throws(() => readCanvasState(state, { cursor: "-1" }), /cursor 不合法/);
    assert.throws(() => readCanvasState(smallState(), { cursor: "1" }), /只有一页/);
});

test("readCanvasState applies the fields projection to node entries", () => {
    const projected = readCanvasState(smallState(), { fields: ["id", "type", "metadata.content"] }) as PageResult;
    for (const node of projected.nodes) {
        assert.deepEqual(Object.keys(node).sort(), ["id", "metadata", "type"]);
        assert.deepEqual(Object.keys(node.metadata as Record<string, unknown>), ["content"]);
    }
    const sized = readCanvasState(smallState(), { fields: ["id", "size"] }) as PageResult;
    for (const node of sized.nodes) {
        assert.deepEqual(Object.keys(node).sort(), ["height", "id", "width"]);
    }
    // 全是非法键名时按无投影处理（防御式读取，不报错）。
    const unprojected = readCanvasState(smallState(), { fields: ["bogus"] }) as PageResult;
    assert.ok("title" in unprojected.nodes[0]);
});

test("protectedCanvasNode replaces data URLs with metadata and names every truncated field", () => {
    const node: CanvasNode = {
        id: "img-1",
        type: "image",
        title: "产品图",
        position: { x: 0, y: 0 },
        width: 340,
        height: 240,
        metadata: { content: dataUrl(5000), images: [{ id: "i1", content: dataUrl(3000) }], prompt: "短提示词" },
    };
    const result = protectedCanvasNode(node) as { metadata: Record<string, unknown>; truncations: Array<{ field: string; originalLength: number; kind: string }> };
    const content = result.metadata.content as Record<string, unknown>;
    assert.equal(content.dataUrlOmitted, true);
    assert.equal(content.mimeType, "image/png");
    assert.ok(Number(content.byteLength) > 3000);
    const image = (result.metadata.images as Array<Record<string, unknown>>)[0];
    assert.equal((image.content as Record<string, unknown>).dataUrlOmitted, true);
    assert.equal(result.metadata.prompt, "短提示词");
    assert.deepEqual(result.truncations.map((note) => note.field), ["metadata.content", "metadata.images[0].content"]);
    assert.ok(result.truncations.every((note) => note.kind === "dataUrl"));
    assert.ok(bytes(result) <= CANVAS_READ_BUDGET_BYTES);
});

test("protectedCanvasNode truncates over-limit text fields with the original length noted", () => {
    const node: CanvasNode = { id: "t-1", type: "text", title: "长文", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { content: "文".repeat(40_000) } };
    const result = protectedCanvasNode(node) as { metadata: { content: string }; truncations: Array<{ field: string; originalLength: number; kind: string }> };
    assert.ok(result.metadata.content.length < 40_000);
    assert.ok(result.metadata.content.includes("已截断"));
    // 截断清单记的是字段原始长度（40000 字符）；正文先按 32,000 字符阈值截断、再因中文字符 3 字节而被总量预算继续压短。
    assert.deepEqual(result.truncations, [{ field: "metadata.content", originalLength: 40_000, kind: "text" }]);
    assert.ok(bytes(result) <= CANVAS_READ_BUDGET_BYTES);
});

test("protectedCanvasNode leaves an ordinary node untouched and supports projection", () => {
    const node: CanvasNode = { id: "t-2", type: "text", title: "卖点库", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { content: "卖点全文", prompt: "提示词" } };
    const result = protectedCanvasNode(node) as Record<string, unknown>;
    assert.deepEqual(result, fullCanvasNode(node));
    assert.ok(!("truncations" in result));
    const projected = protectedCanvasNode(node, ["id", "metadata.content"]) as { metadata: Record<string, unknown> };
    assert.deepEqual(Object.keys(projected).sort(), ["id", "metadata"]);
    assert.deepEqual(Object.keys(projected.metadata), ["content"]);
});
