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
