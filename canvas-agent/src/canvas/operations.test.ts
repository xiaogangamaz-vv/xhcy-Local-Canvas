import assert from "node:assert/strict";
import { test } from "node:test";

import { buildCanvasToolRequest } from "./operations.js";
import { GENERATION_TOOL_NAMES } from "../agent/cost-ledger.js";
import { canvasOpSchema, toolDescriptions, toolInputSchemas, toolNames } from "./schemas.js";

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

test("script tools translate into create_script / script_action / episode_check ops with shared schemas", () => {
    for (const name of ["canvas_create_script", "canvas_script_action", "canvas_episode_check"] as const) assert.ok(toolNames.includes(name));
    const created = opsOf("canvas_create_script", { episodeNo: 1, shots: [{ title: "开场", shotSize: "远景", duration: 5 }] });
    assert.equal(created.length, 1);
    assert.equal(created[0].type, "create_script");
    assert.equal(typeof created[0].id, "string");
    // 同入参重放派生同 id（幂等建剧本）。
    const replay = opsOf("canvas_create_script", { episodeNo: 1, shots: [{ title: "开场", shotSize: "远景", duration: 5 }] });
    assert.equal(replay[0].id, created[0].id);
    const acted = opsOf("canvas_script_action", { nodeId: "sb1", action: "append_shots", shots: [{ title: "新镜" }] });
    assert.deepEqual(acted, [{ type: "script_action", nodeId: "sb1", action: "append_shots", shots: [{ title: "新镜" }], shotId: undefined, shotNo: undefined, patch: undefined, step: undefined }]);
    const checked = opsOf("canvas_episode_check", {});
    assert.deepEqual(checked, [{ type: "episode_check", nodeId: undefined }]);
    // schema 口径：确认位不在入参形状里、动作枚举与上限受控。
    assert.equal(toolInputSchemas.canvas_script_action.safeParse({ nodeId: "sb1", action: "confirm" }).success, false);
    assert.equal(toolInputSchemas.canvas_script_action.safeParse({ nodeId: "sb1", action: "set_step", step: 9 }).success, false);
    assert.equal(toolInputSchemas.canvas_create_script.safeParse({ shots: Array.from({ length: 201 }, () => ({})) }).success, false);
    assert.equal(canvasOpSchema.safeParse({ type: "create_script", episodeNo: 1, shots: [{ title: "开场" }] }).success, true);
    assert.equal(canvasOpSchema.safeParse({ type: "episode_check" }).success, true);
    assert.equal(canvasOpSchema.safeParse({ type: "script_action", nodeId: "sb1", action: "remove_shots", shotNo: 2 }).success, true);
});

test("director tools translate into director_scene / director_scene_action / director_capture ops with shared schemas", () => {
    for (const name of ["canvas_get_director_scene", "canvas_director_scene_action", "canvas_director_capture", "canvas_list_custom_actions", "canvas_run_custom_action"] as const) assert.ok(toolNames.includes(name));
    assert.deepEqual(opsOf("canvas_get_director_scene", {}), [{ type: "director_scene", nodeId: undefined }]);
    assert.deepEqual(opsOf("canvas_get_director_scene", { nodeId: "d1" }), [{ type: "director_scene", nodeId: "d1" }]);
    const acted = opsOf("canvas_director_scene_action", { nodeId: "d1", action: "add_object", object: { kind: "light", name: "路灯", position: [2, 3, 0] } });
    assert.equal(acted.length, 1);
    assert.equal(acted[0].type, "director_scene_action");
    assert.equal(acted[0].action, "add_object");
    assert.deepEqual(acted[0].object, { kind: "light", name: "路灯", position: [2, 3, 0] });
    assert.deepEqual(opsOf("canvas_director_capture", { nodeId: "d1" }), [{ type: "director_capture", nodeId: "d1", cameraId: undefined }]);
    // schema 口径：action 枚举受控、物体字段 strict 拒未知键、position 必须是三元组。
    assert.equal(toolInputSchemas.canvas_director_scene_action.safeParse({ nodeId: "d1", action: "teleport" }).success, false);
    assert.equal(toolInputSchemas.canvas_director_scene_action.safeParse({ nodeId: "d1", action: "add_object", object: { kind: "box", bogus: 1 } }).success, false);
    assert.equal(toolInputSchemas.canvas_director_scene_action.safeParse({ nodeId: "d1", action: "add_object", object: { kind: "box", position: [1, 2] } }).success, false);
    assert.equal(toolInputSchemas.canvas_director_scene_action.safeParse({ nodeId: "d1", action: "update_object", objectId: "o1", patch: { pose: { armRightPitch: -1.2 } } }).success, true);
    assert.equal(toolInputSchemas.canvas_director_scene_action.safeParse({ nodeId: "d1", action: "set_panorama", panorama: null }).success, true);
    assert.equal(canvasOpSchema.safeParse({ type: "director_scene_action", nodeId: "d1", action: "set_active_camera", cameraId: "c1" }).success, true);
    assert.equal(canvasOpSchema.safeParse({ type: "director_scene" }).success, true);
    assert.equal(canvasOpSchema.safeParse({ type: "director_capture", nodeId: "d1" }).success, true);
    // 自定义动作工具 schema：params record 透传、id/name 可选。
    assert.equal(toolInputSchemas.canvas_run_custom_action.safeParse({ name: "生图", params: { 主体: "橘猫" } }).success, true);
    assert.equal(toolInputSchemas.canvas_run_custom_action.safeParse({ params: "橘猫" }).success, false);
    assert.equal(toolInputSchemas.canvas_list_custom_actions.safeParse({}).success, true);
});

test("render pass / duplicate / group tools translate into ops with shared schemas", () => {
    assert.deepEqual(opsOf("canvas_director_render_pass", { nodeId: "d1", pass: "depth" }), [{ type: "director_render_pass", nodeId: "d1", pass: "depth" }]);
    assert.deepEqual(opsOf("canvas_duplicate_nodes", { ids: ["a", "b"] }), [{ type: "duplicate_nodes", ids: ["a", "b"], offset: undefined }]);
    assert.deepEqual(opsOf("canvas_group_nodes", { action: "group", ids: ["a", "b"], title: "镜头组" }), [{ type: "group_nodes", action: "group", ids: ["a", "b"], title: "镜头组" }]);
    assert.equal(toolInputSchemas.canvas_director_render_pass.safeParse({ nodeId: "d1", pass: "wireframe" }).success, false);
    assert.equal(toolInputSchemas.canvas_duplicate_nodes.safeParse({ ids: [] }).success, false);
    assert.equal(toolInputSchemas.canvas_group_nodes.safeParse({ action: "merge", ids: ["a"] }).success, false);
    assert.equal(canvasOpSchema.safeParse({ type: "director_render_pass", nodeId: "d1", pass: "line" }).success, true);
    assert.equal(canvasOpSchema.safeParse({ type: "duplicate_nodes", ids: ["a"] }).success, true);
    assert.equal(canvasOpSchema.safeParse({ type: "group_nodes", action: "ungroup", ids: ["g1"] }).success, true);
});

test("paid generation tool descriptions carry the paid guard wording", () => {
    for (const name of GENERATION_TOOL_NAMES) {
        assert.match(toolDescriptions[name as keyof typeof toolDescriptions], /【付费】/, name);
    }
    // 非付费新工具不得误标付费（截图/通道/复制/成组均本地执行不扣费）。
    for (const name of ["canvas_director_capture", "canvas_director_render_pass", "canvas_duplicate_nodes", "canvas_group_nodes"] as const) {
        assert.doesNotMatch(toolDescriptions[name], /【付费】/, name);
        assert.match(toolDescriptions[name], /不扣费/, name);
    }
});
