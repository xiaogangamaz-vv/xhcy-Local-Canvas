import assert from "node:assert/strict";
import test from "node:test";

import { GENERATION_TOOL_NAMES } from "../agent/cost-ledger.js";
import { toolNames } from "./schemas.js";
import { EXTERNAL_GENERATION_REFUSAL, externalGenerationRefusal, isGenerationTool, toolCatalog, toolsForProfile } from "./tool-catalog.js";

test("tool catalog covers exactly the 44 schema tools", () => {
    assert.equal(toolNames.length, 44);
    assert.deepEqual(new Set(Object.keys(toolCatalog)), new Set(toolNames));
});

test("only the attachment registry, site navigation, ask_user and run_subagents are internal", () => {
    const internal = toolNames.filter((name) => toolCatalog[name].visibility === "internal");
    assert.deepEqual(new Set(internal), new Set(["canvas_create_attachment_nodes", "site_navigate", "ask_user", "run_subagents"]));
});

test("toolsForProfile hides internal tools from the external profile only", () => {
    const internal = toolsForProfile("internal");
    assert.equal(internal.length, 44);
    assert.deepEqual(new Set(internal), new Set(toolNames));
    const external = toolsForProfile("external");
    assert.equal(external.length, 40);
    assert.ok(!external.includes("canvas_create_attachment_nodes"));
    assert.ok(!external.includes("site_navigate"));
    assert.ok(!external.includes("ask_user"));
    assert.ok(!external.includes("run_subagents"));
    assert.ok(external.includes("canvas_get_state"));
    assert.ok(external.includes("assets_add"));
});

test("ask_user sits in the interact domain, internal and non-generation", () => {
    assert.deepEqual(toolCatalog.ask_user, { domain: "interact", visibility: "internal" });
    assert.equal(isGenerationTool("ask_user"), false);
    assert.ok(!toolsForProfile("external").includes("ask_user"));
});

test("run_subagents sits in the interact domain, internal and non-generation", () => {
    assert.deepEqual(toolCatalog.run_subagents, { domain: "interact", visibility: "internal" });
    assert.equal(isGenerationTool("run_subagents"), false);
    assert.ok(!toolsForProfile("external").includes("run_subagents"));
});

test("subjects tools sit in the assets domain, public and non-generation", () => {
    assert.deepEqual(toolCatalog.canvas_subjects_save, { domain: "assets", visibility: "public" });
    assert.deepEqual(toolCatalog.canvas_subjects_list, { domain: "assets", visibility: "public" });
    assert.equal(isGenerationTool("canvas_subjects_save"), false);
    assert.equal(isGenerationTool("canvas_subjects_list"), false);
    assert.ok(toolsForProfile("external").includes("canvas_subjects_save"));
    assert.ok(toolsForProfile("external").includes("canvas_subjects_list"));
});

test("docs tools: reads in the read domain, writes in the edit domain, all public and non-generation", () => {
    assert.deepEqual(toolCatalog.canvas_docs_tree, { domain: "read", visibility: "public" });
    assert.deepEqual(toolCatalog.canvas_docs_read, { domain: "read", visibility: "public" });
    assert.deepEqual(toolCatalog.canvas_docs_write, { domain: "edit", visibility: "public" });
    assert.deepEqual(toolCatalog.canvas_docs_delete, { domain: "edit", visibility: "public" });
    for (const name of ["canvas_docs_tree", "canvas_docs_read", "canvas_docs_write", "canvas_docs_delete"] as const) {
        assert.equal(isGenerationTool(name), false);
        assert.ok(toolsForProfile("external").includes(name));
    }
});

test("project memory tool sits in the memory domain, public and non-generation", () => {
    assert.deepEqual(toolCatalog.project_memory_update, { domain: "memory", visibility: "public" });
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
