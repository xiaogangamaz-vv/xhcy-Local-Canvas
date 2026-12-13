import assert from "node:assert/strict";
import { test } from "node:test";

import { buildCanvasToolRequest } from "./operations.js";
import { canvasOpSchema, toolInputSchemas, toolNames } from "./schemas.js";

function opsOf(name: Parameters<typeof buildCanvasToolRequest>[0], input: Record<string, unknown>) {
    const request = buildCanvasToolRequest(name, input, null);
    return (request.input as { ops: Array<Record<string, any>> }).ops;
}

test("generation flow reuses referenced nodes when the prompt only mentions them", () => {
    const ops = opsOf("canvas_generate_image", { prompt: "@[node:text-1]", referenceNodeIds: ["text-1"], title: "Flow", autoRun: true });
    const addedTextNodes = ops.filter((op) => op.type === "add_node" && op.nodeType === "text");
    const config = ops.find((op) => op.type === "add_node" && op.nodeType === "config");
    const runs = ops.filter((op) => op.type === "run_generation");
    assert.equal(addedTextNodes.length, 0);
    assert.equal(ops.filter((op) => op.type === "connect_nodes" && op.fromNodeId === "text-1" && String(op.toNodeId).startsWith("config-")).length, 1);
    assert.match(String(config?.metadata?.prompt), /^@\[node:text-1\]$/);
    assert.equal(runs.length, 1);
});

test("generation flow still creates a prompt node for prose prompts", () => {
    const ops = opsOf("canvas_generate_image", { prompt: "a cat on a roof", referenceNodeIds: ["text-1"], autoRun: true });
    assert.equal(ops.filter((op) => op.type === "add_node" && op.nodeType === "text").length, 1);
    const config = ops.find((op) => op.type === "add_node" && op.nodeType === "config");
    assert.match(String(config?.metadata?.prompt), /@\[node:text-/);
});

test("subjects_save tool translates into a single subjects_save op", () => {
    const ops = opsOf("canvas_subjects_save", {
        name: "江南古镇 · 雨夜",
        kind: "scene",
        themeId: "jiangnan-town",
        profile: { appearance: "临水主街与石拱桥", personality: "雨夜湿润" },
        lockImages: [{ storageKey: "img-1", role: "主全景" }],
        tags: ["江南古镇"],
    });
    assert.equal(ops.length, 1);
    assert.equal(ops[0].type, "subjects_save");
    assert.equal(ops[0].name, "江南古镇 · 雨夜");
    assert.equal(ops[0].kind, "scene");
    assert.equal(ops[0].themeId, "jiangnan-town");
    assert.deepEqual(ops[0].lockImages, [{ storageKey: "img-1", role: "主全景" }]);
    assert.deepEqual(ops[0].tags, ["江南古镇"]);
});

test("subjects tools are registered in the tool name list", () => {
    assert.ok(toolNames.includes("canvas_subjects_save"));
    assert.ok(toolNames.includes("canvas_subjects_list"));
    assert.doesNotThrow(() => toolInputSchemas.canvas_subjects_list.parse({}));
});

test("subjects_save op schema accepts references and rejects bad shapes", () => {
    const ok = canvasOpSchema.safeParse({ type: "subjects_save", name: "林小满", kind: "character", lockImages: [{ assetId: "a1", storageKey: "k1", role: "正面" }] });
    assert.equal(ok.success, true);
    assert.equal(canvasOpSchema.safeParse({ type: "subjects_save", name: "x", kind: "robot" }).success, false);
    assert.equal(canvasOpSchema.safeParse({ type: "subjects_save", name: "" }).success, false);
    assert.equal(toolInputSchemas.canvas_subjects_save.safeParse({ name: "x", lockImages: [{ storageKey: "k" }] }).success, true);
    assert.equal(toolInputSchemas.canvas_subjects_save.safeParse({ lockImages: [] }).success, false);
});

test("subjects_save rejects data: image bytes at the schema layer", () => {
    const byUrl = canvasOpSchema.safeParse({ type: "subjects_save", name: "x", lockImages: [{ url: "data:image/png;base64,AAAA" }] });
    assert.equal(byUrl.success, false);
    if (!byUrl.success) assert.match(JSON.stringify(byUrl.error.issues), /只存引用/);
    const byKey = toolInputSchemas.canvas_subjects_save.safeParse({ name: "x", lockImages: [{ storageKey: "data:image/png;base64,AAAA" }] });
    assert.equal(byKey.success, false);
    const plainRef = toolInputSchemas.canvas_subjects_save.safeParse({ name: "x", lockImages: [{ url: "https://example.com/a.png", assetId: "a1" }] });
    assert.equal(plainRef.success, true);
});

test("docs tools are registered in the tool name list", () => {
    for (const name of ["canvas_docs_tree", "canvas_docs_read", "canvas_docs_write", "canvas_docs_delete"] as const) assert.ok(toolNames.includes(name), name);
    assert.doesNotThrow(() => toolInputSchemas.canvas_docs_tree.parse({}));
    assert.doesNotThrow(() => toolInputSchemas.canvas_docs_read.parse({ docId: "d1" }));
});

test("docs_write tool translates into a single docs_write op", () => {
    const ops = opsOf("canvas_docs_write", { title: "第一集剧本", kind: "script", content: "正文", parentId: null });
    assert.equal(ops.length, 1);
    assert.equal(ops[0].type, "docs_write");
    assert.equal(ops[0].title, "第一集剧本");
    assert.equal(ops[0].kind, "script");
    assert.equal(ops[0].parentId, null);
    const update = opsOf("canvas_docs_write", { docId: "d1", content: "新正文", baseRevision: 3 });
    assert.equal(update[0].docId, "d1");
    assert.equal(update[0].baseRevision, 3);
});

test("docs_delete tool translates into a single docs_delete op", () => {
    const ops = opsOf("canvas_docs_delete", { docId: "d1" });
    assert.equal(ops.length, 1);
    assert.deepEqual({ type: ops[0].type, docId: ops[0].docId }, { type: "docs_delete", docId: "d1" });
});

test("docs op schemas enforce the shared caps and kinds", () => {
    assert.equal(canvasOpSchema.safeParse({ type: "docs_write", title: "x", content: "正文" }).success, true);
    assert.equal(canvasOpSchema.safeParse({ type: "docs_write", title: "x", kind: "novel" }).success, false);
    assert.equal(canvasOpSchema.safeParse({ type: "docs_write", title: "x", content: "字".repeat(32_001) }).success, false);
    assert.equal(canvasOpSchema.safeParse({ type: "docs_write", title: "字".repeat(201) }).success, false);
    assert.equal(canvasOpSchema.safeParse({ type: "docs_delete", docId: "d1" }).success, true);
    assert.equal(canvasOpSchema.safeParse({ type: "docs_delete" }).success, false);
    assert.equal(toolInputSchemas.canvas_docs_write.safeParse({ docId: "d1", baseRevision: 0 }).success, false);
    assert.equal(toolInputSchemas.canvas_docs_write.safeParse({ docId: "d1", baseRevision: 2 }).success, true);
});

test("edit_timeline tool translates into a single edit_timeline op; op and tool schemas share the shape", () => {
    assert.ok(toolNames.includes("canvas_edit_timeline"));
    const ops = opsOf("canvas_edit_timeline", { order: ["s2", "s1"], durationsSec: { s1: 8, s2: null }, transitions: { s2: "cut" }, tracks: { s1: 1 } });
    assert.equal(ops.length, 1);
    assert.equal(ops[0].type, "edit_timeline");
    assert.deepEqual(ops[0].order, ["s2", "s1"]);
    assert.deepEqual(ops[0].durationsSec, { s1: 8, s2: null });
    assert.equal(canvasOpSchema.safeParse({ type: "edit_timeline", order: ["s1"], tracks: { s1: 1 } }).success, true);
    assert.equal(canvasOpSchema.safeParse({ type: "edit_timeline", transitions: { s1: "fade" } }).success, false);
    assert.equal(toolInputSchemas.canvas_edit_timeline.safeParse({ tracks: { s1: 99 } }).success, false);
    assert.equal(toolInputSchemas.canvas_edit_timeline.safeParse({ durationsSec: { s1: null } }).success, true);
});
