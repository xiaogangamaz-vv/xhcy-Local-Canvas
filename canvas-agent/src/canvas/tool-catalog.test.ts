import assert from "node:assert/strict";
import test from "node:test";

import { GENERATION_TOOL_NAMES } from "../agent/cost-ledger.js";
import { toolNames } from "./schemas.js";
import { EXTERNAL_GENERATION_REFUSAL, externalGenerationRefusal, isGenerationTool, toolCatalog, toolsForIntent, toolsForProfile, type ToolEffect, type ToolGroup } from "./tool-catalog.js";

test("tool catalog covers exactly the 56 schema tools", () => {
    assert.equal(toolNames.length, 56);
    assert.deepEqual(new Set(Object.keys(toolCatalog)), new Set(toolNames));
});

test("only the attachment registry, site navigation, ask_user and run_subagents are internal", () => {
    const internal = toolNames.filter((name) => toolCatalog[name].visibility === "internal");
    assert.deepEqual(new Set(internal), new Set(["canvas_create_attachment_nodes", "site_navigate", "ask_user", "run_subagents"]));
});

test("toolsForProfile hides internal tools from the external profile only", () => {
    const internal = toolsForProfile("internal");
    assert.equal(internal.length, 56);
    assert.deepEqual(new Set(internal), new Set(toolNames));
    const external = toolsForProfile("external");
    assert.equal(external.length, 52);
    assert.ok(!external.includes("canvas_create_attachment_nodes"));
    assert.ok(!external.includes("site_navigate"));
    assert.ok(!external.includes("ask_user"));
    assert.ok(!external.includes("run_subagents"));
    assert.ok(external.includes("canvas_get_state"));
    assert.ok(external.includes("assets_add"));
});

test("ask_user sits in the interact domain, internal and non-generation", () => {
    assert.deepEqual(toolCatalog.ask_user, { domain: "interact", visibility: "internal", group: "task", effect: "readonly" });
    assert.equal(isGenerationTool("ask_user"), false);
    assert.ok(!toolsForProfile("external").includes("ask_user"));
});

test("run_subagents sits in the interact domain, internal and non-generation", () => {
    assert.deepEqual(toolCatalog.run_subagents, { domain: "interact", visibility: "internal", group: "task", effect: "reversible" });
    assert.equal(isGenerationTool("run_subagents"), false);
    assert.ok(!toolsForProfile("external").includes("run_subagents"));
});

test("subjects tools sit in the assets domain, public and non-generation", () => {
    assert.deepEqual(toolCatalog.canvas_subjects_save, { domain: "assets", visibility: "public", group: "canvas", effect: "reversible" });
    assert.deepEqual(toolCatalog.canvas_subjects_list, { domain: "assets", visibility: "public", group: "read", effect: "readonly" });
    assert.equal(isGenerationTool("canvas_subjects_save"), false);
    assert.equal(isGenerationTool("canvas_subjects_list"), false);
    assert.ok(toolsForProfile("external").includes("canvas_subjects_save"));
    assert.ok(toolsForProfile("external").includes("canvas_subjects_list"));
});

test("docs tools: reads in the read domain, writes in the edit domain, all public and non-generation", () => {
    assert.deepEqual(toolCatalog.canvas_docs_tree, { domain: "read", visibility: "public", group: "read", effect: "readonly" });
    assert.deepEqual(toolCatalog.canvas_docs_read, { domain: "read", visibility: "public", group: "read", effect: "readonly" });
    assert.deepEqual(toolCatalog.canvas_docs_write, { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" });
    assert.deepEqual(toolCatalog.canvas_docs_delete, { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" });
    for (const name of ["canvas_docs_tree", "canvas_docs_read", "canvas_docs_write", "canvas_docs_delete"] as const) {
        assert.equal(isGenerationTool(name), false);
        assert.ok(toolsForProfile("external").includes(name));
    }
});

test("project memory tool sits in the memory domain, public and non-generation", () => {
    assert.deepEqual(toolCatalog.project_memory_update, { domain: "memory", visibility: "public", group: "task", effect: "reversible" });
    assert.equal(isGenerationTool("project_memory_update"), false);
    assert.ok(toolsForProfile("external").includes("project_memory_update"));
});

test("isGenerationTool follows the shared generation set, not the catalog domain", () => {
    for (const name of GENERATION_TOOL_NAMES) assert.equal(isGenerationTool(name), true, name);
    assert.equal(isGenerationTool("canvas_get_state"), false);
    // 同属 generation 域的只读工具不在生成集里，门控不许误伤。
    assert.equal(isGenerationTool("generation_get_status"), false);
    assert.equal(isGenerationTool("workbench_image_get_config"), false);
    assert.equal(isGenerationTool("workbench_video_get_config"), false);
});

test("externalGenerationRefusal only refuses external generation calls while the switch is off", () => {
    assert.equal(externalGenerationRefusal("canvas_generate_image", "internal", false), null);
    assert.equal(externalGenerationRefusal("canvas_generate_image", "internal", true), null);
    assert.equal(externalGenerationRefusal("canvas_get_state", "external", false), null);
    assert.equal(externalGenerationRefusal("canvas_generate_image", "external", true), null);
    assert.equal(externalGenerationRefusal("canvas_generate_image", "external", false), EXTERNAL_GENERATION_REFUSAL);
    assert.match(EXTERNAL_GENERATION_REFUSAL, /外部客户端可生成/);
});

test("every tool carries a group and an effect; paid set equals the shared generation set", () => {
    const groups = new Set<ToolGroup>();
    const effects = new Set<ToolEffect>();
    for (const name of toolNames) {
        const entry = toolCatalog[name];
        assert.ok(entry.group, `${name} missing group`);
        assert.ok(entry.effect, `${name} missing effect`);
        groups.add(entry.group);
        effects.add(entry.effect);
    }
    // style 组对应设计中尚未落地的样式工具，本批暂无成员，属预期而非漏登记。
    assert.deepEqual([...groups].sort(), ["canvas", "generation", "layout", "read", "task"]);
    assert.deepEqual([...effects].sort(), ["paid", "readonly", "reversible"]);
    const paid = toolNames.filter((name) => toolCatalog[name].effect === "paid");
    assert.deepEqual(new Set(paid), GENERATION_TOOL_NAMES);
    // 生成组里的只读伴随工具（配置/状态）不得被标成 paid，费用预告不能误伤。
    for (const name of ["generation_get_status", "workbench_image_get_config", "workbench_video_get_config"] as const) {
        assert.equal(toolCatalog[name].group, "generation");
        assert.equal(toolCatalog[name].effect, "readonly");
    }
});

test("toolsForIntent falls back to the full set for missing or unknown intents", () => {
    assert.deepEqual(toolsForIntent(undefined), [...toolNames]);
    assert.deepEqual(toolsForIntent(null), [...toolNames]);
    assert.deepEqual(toolsForIntent("bogus" as never), [...toolNames]);
});

test("toolsForIntent assembles per-intent subsets from group and effect metadata", () => {
    const operate = toolsForIntent("operate");
    assert.ok(operate.includes("canvas_apply_ops"));
    assert.ok(operate.includes("canvas_move_nodes"));
    assert.ok(operate.includes("canvas_get_state"));
    assert.ok(!operate.includes("canvas_generate_image"), "operate must not expose paid generation");
    assert.ok(operate.every((name) => toolCatalog[name].effect !== "paid"));

    const create = toolsForIntent("create");
    assert.deepEqual(new Set(create), new Set(toolNames), "create opens every group, i.e. the full set today");

    const pipeline = toolsForIntent("pipeline");
    assert.ok(pipeline.includes("canvas_run_generation"));
    assert.ok(pipeline.includes("ask_user"));
    assert.ok(!pipeline.includes("canvas_move_nodes"), "pipeline has no layout group");

    const edit = toolsForIntent("edit");
    assert.ok(edit.includes("canvas_generate_image"));
    assert.ok(edit.includes("canvas_resize_node"));

    const ask = toolsForIntent("ask");
    assert.ok(ask.includes("canvas_get_state"));
    assert.ok(ask.includes("ask_user"), "ask_user is readonly and stays available for clarification");
    assert.ok(!ask.includes("run_subagents"), "run_subagents is reversible and must not leak into ask");
    assert.ok(ask.every((name) => toolCatalog[name].effect === "readonly"));
});

test("edit_timeline tool sits in the edit domain, public and non-generation", () => {
    assert.deepEqual(toolCatalog.canvas_edit_timeline, { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" });
    assert.equal(isGenerationTool("canvas_edit_timeline"), false);
    assert.ok(toolsForProfile("external").includes("canvas_edit_timeline"));
});
