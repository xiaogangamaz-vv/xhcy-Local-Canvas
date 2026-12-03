import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { seedBundledTeams } from "./config.js";

/** 造一个随包目录：team-a 是完整团队包（TEAM.md + members），not-a-team 缺 TEAM.md 应被跳过。 */
function buildBundledDir() {
    const bundled = fs.mkdtempSync(path.join(os.tmpdir(), "bundled-teams-"));
    const team = path.join(bundled, "team-a");
    fs.mkdirSync(path.join(team, "members"), { recursive: true });
    fs.writeFileSync(path.join(team, "TEAM.md"), "# 团队甲\n");
    fs.writeFileSync(path.join(team, "members", "lead.md"), "---\nname: 队长\n---\n\n你负责统筹。\n");
    fs.mkdirSync(path.join(bundled, "not-a-team"), { recursive: true });
    fs.writeFileSync(path.join(bundled, "not-a-team", "README.md"), "不是团队包\n");
    return bundled;
}

test("seedBundledTeams copies bundled teams into the workspace when missing", () => {
    const bundled = buildBundledDir();
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "teams-workspace-"));
    seedBundledTeams(workspace, bundled);
    const target = path.join(workspace, ".agents", "teams", "team-a");
    assert.equal(fs.readFileSync(path.join(target, "TEAM.md"), "utf8"), "# 团队甲\n");
    assert.ok(fs.readFileSync(path.join(target, "members", "lead.md"), "utf8").includes("你负责统筹。"));
    assert.ok(!fs.existsSync(path.join(workspace, ".agents", "teams", "not-a-team")));
});

test("seedBundledTeams never overwrites a team the user already has", () => {
    const bundled = buildBundledDir();
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "teams-workspace-"));
    const target = path.join(workspace, ".agents", "teams", "team-a");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "TEAM.md"), "# 用户改过的团队\n");
    seedBundledTeams(workspace, bundled);
    assert.equal(fs.readFileSync(path.join(target, "TEAM.md"), "utf8"), "# 用户改过的团队\n");
});

test("seedBundledTeams repairs a leftover team directory that has no TEAM.md", () => {
    const bundled = buildBundledDir();
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "teams-workspace-"));
    const target = path.join(workspace, ".agents", "teams", "team-a");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "stray.txt"), "残留文件\n");
    seedBundledTeams(workspace, bundled);
    assert.equal(fs.readFileSync(path.join(target, "TEAM.md"), "utf8"), "# 团队甲\n");
    assert.ok(fs.existsSync(path.join(target, "members", "lead.md")));
});
