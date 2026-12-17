import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { writeConfigFile, type CanvasAgentConfig } from "./config.js";

const sample: CanvasAgentConfig = { url: "http://127.0.0.1:17371", token: "test-token" };

function makeTempBase(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), "canvas-agent-config-test-"));
}

// POSIX-only: chmod semantics differ on Windows, where these modes are advisory.
const posix = process.platform === "win32" ? { skip: true } : {};

test("writeConfigFile creates directory 0700 and file 0600", posix, () => {
    const base = makeTempBase();
    const dir = path.join(base, "nested-config");
    const file = path.join(dir, "canvas-agent.json");
    try {
        writeConfigFile(dir, file, sample);
        assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
        assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    } finally {
        fs.rmSync(base, { recursive: true, force: true });
    }
});

test("writeConfigFile tightens existing loose permissions", posix, () => {
    const base = makeTempBase();
    const dir = path.join(base, "existing-config");
    const file = path.join(dir, "canvas-agent.json");
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
    fs.writeFileSync(file, "{}", { mode: 0o644 });
    try {
        writeConfigFile(dir, file, sample);
        assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
        assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    } finally {
        fs.rmSync(base, { recursive: true, force: true });
    }
});

test("writeConfigFile persists the config content", () => {
    const base = makeTempBase();
    const file = path.join(base, "canvas-agent.json");
    try {
        writeConfigFile(base, file, sample);
        assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), sample);
    } finally {
        fs.rmSync(base, { recursive: true, force: true });
    }
});

test("seedBundledSkills copies bundled skills into the workspace when missing", async () => {
    const { seedBundledSkills } = await import("./config.js");
    const base = makeTempBase();
    const workspace = path.join(base, "workspace");
    const bundled = path.join(base, "bundled-skills");
    fs.mkdirSync(path.join(bundled, "demo-skill"), { recursive: true });
    fs.writeFileSync(path.join(bundled, "demo-skill", "SKILL.md"), "# demo");
    fs.mkdirSync(path.join(bundled, "not-a-skill"), { recursive: true });
    try {
        seedBundledSkills(workspace, bundled);
        assert.equal(fs.readFileSync(path.join(workspace, ".agents", "skills", "demo-skill", "SKILL.md"), "utf8"), "# demo");
        assert.equal(fs.existsSync(path.join(workspace, ".agents", "skills", "not-a-skill")), false);
    } finally {
        fs.rmSync(base, { recursive: true, force: true });
    }
});

test("seedBundledSkills repairs a leftover skill directory that has no SKILL.md", async () => {
    const { seedBundledSkills } = await import("./config.js");
    const base = makeTempBase();
    const workspace = path.join(base, "workspace");
    const bundled = path.join(base, "bundled-skills");
    fs.mkdirSync(path.join(bundled, "demo-skill"), { recursive: true });
    fs.writeFileSync(path.join(bundled, "demo-skill", "SKILL.md"), "# bundled");
    const leftover = path.join(workspace, ".agents", "skills", "demo-skill");
    fs.mkdirSync(leftover, { recursive: true });
    fs.writeFileSync(path.join(leftover, "stale.txt"), "stale");
    try {
        seedBundledSkills(workspace, bundled);
        assert.equal(fs.readFileSync(path.join(leftover, "SKILL.md"), "utf8"), "# bundled");
    } finally {
        fs.rmSync(base, { recursive: true, force: true });
    }
});

test("seedBundledSkills never overwrites a skill the user already has", async () => {
    const { seedBundledSkills } = await import("./config.js");
    const base = makeTempBase();
    const workspace = path.join(base, "workspace");
    const bundled = path.join(base, "bundled-skills");
    fs.mkdirSync(path.join(bundled, "demo-skill"), { recursive: true });
    fs.writeFileSync(path.join(bundled, "demo-skill", "SKILL.md"), "# bundled");
    const existing = path.join(workspace, ".agents", "skills", "demo-skill");
    fs.mkdirSync(existing, { recursive: true });
    fs.writeFileSync(path.join(existing, "SKILL.md"), "# user edited");
    try {
        seedBundledSkills(workspace, bundled);
        assert.equal(fs.readFileSync(path.join(existing, "SKILL.md"), "utf8"), "# user edited");
    } finally {
        fs.rmSync(base, { recursive: true, force: true });
    }
});

test("seedBundledSkills seeds the complete Kling director skill", async () => {
    const { seedBundledSkills } = await import("./config.js");
    const base = makeTempBase();
    const workspace = path.join(base, "workspace");
    try {
        seedBundledSkills(workspace);
        const skillDir = path.join(workspace, ".agents", "skills", "kling-4-5-preview-director");
        const files = fs.readdirSync(skillDir, { recursive: true })
            .filter((entry) => fs.statSync(path.join(skillDir, entry)).isFile())
            .sort();
        assert.deepEqual(files, [
            "SKILL.md",
            path.join("agents", "openai.yaml"),
            path.join("assets", "icon.svg"),
            path.join("references", "case-divine-calamity.md"),
            path.join("references", "case-wanwujiemo.md"),
            path.join("references", "case-yilifuren.md"),
            path.join("references", "creative-method.md"),
            path.join("references", "evaluation.md"),
            path.join("references", "model-guide.md"),
            path.join("references", "performance-and-dialogue.md"),
            path.join("references", "visual-language.md"),
            path.join("references", "xhcy-canvas-adaptation.md"),
        ].sort());
        const skill = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
        assert.match(skill, /精准控制/);
        assert.match(skill, /自由导演/);
        assert.match(skill, /极限创作/);
        assert.match(skill, /优先尝试纯文生视频/);
        const adaptation = fs.readFileSync(path.join(skillDir, "references", "xhcy-canvas-adaptation.md"), "utf8");
        assert.match(adaptation, /没有写死 Kling 4\.5 Preview/);
    } finally {
        fs.rmSync(base, { recursive: true, force: true });
    }
});
