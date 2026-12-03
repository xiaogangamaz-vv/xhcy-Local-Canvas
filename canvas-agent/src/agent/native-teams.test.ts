import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { NativeHistoryStore } from "./native-history.js";
import { loadTeamPack, parseTeamMember, runNativeTurn } from "./native.js";

type SeenMessage = { role: string; content?: unknown };
type SeenRequest = { body: { tools?: unknown[]; messages: SeenMessage[] } };

type RoutedReply = { text: string } | { tool: string; args: unknown };

/** 启动一个按请求内容路由应答的假模型服务（与 native.test.ts 的子任务脚手架同款）：route 决定回文本还是工具调用。 */
function startRoutedModelServer(seen: SeenRequest[], route: (body: SeenRequest["body"]) => RoutedReply) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            const body = JSON.parse(raw) as SeenRequest["body"];
            seen.push({ body });
            const reply = route(body);
            res.writeHead(200, { "content-type": "text/event-stream" });
            if ("tool" in reply) {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call-${seen.length}`, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }] } }] })}\n\n`);
                res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
                return;
            }
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.text } }] })}\n\n`);
            res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
        });
    });
    return new Promise<{ server: Server; baseUrl: string }>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}` });
        });
    });
}

function firstUserText(body: SeenRequest["body"]) {
    const user = body.messages.find((message) => message.role === "user");
    return typeof user?.content === "string" ? user.content : "";
}

function toolResultsOf(body: SeenRequest["body"]) {
    return body.messages.filter((message) => message.role === "tool");
}

function allTextOf(body: SeenRequest["body"]) {
    return body.messages.map((message) => (typeof message.content === "string" ? message.content : "")).join("\n");
}

/** 造一个带 demo 团队包与 demo-skill 的临时工作区：队长声明了技能，执行者没有。 */
function buildWorkspace() {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "native-teams-"));
    const teamDir = path.join(workspace, ".agents", "teams", "demo");
    fs.mkdirSync(path.join(teamDir, "members"), { recursive: true });
    fs.writeFileSync(path.join(teamDir, "TEAM.md"), "---\nname: 演示团队\ndescription: 测试用团队包\n---\n\n# 演示团队\n");
    fs.writeFileSync(path.join(teamDir, "members", "lead.md"), "---\nname: 队长\nskill: demo-skill\n---\n\n你负责统筹规划。\n");
    fs.writeFileSync(path.join(teamDir, "members", "worker.md"), "---\nname: 执行者\n---\n\n你负责具体执行。\n");
    const skillDir = path.join(workspace, ".agents", "skills", "demo-skill");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# 演示技能\n\n演示技能正文标记。\n");
    return workspace;
}

function turnDeps(baseUrl: string, workspacePath: string) {
    return {
        callTool: async () => ({}),
        modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
        costLedgerDir: fs.mkdtempSync(path.join(os.tmpdir(), "native-teams-cost-")),
        historyStore: new NativeHistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), "native-teams-history-"))),
        workspacePath,
    };
}

const silentEmit = () => {};

test("parseTeamMember reads frontmatter name/skill and the role prompt body", () => {
    assert.deepEqual(parseTeamMember("lead", "---\nname: 队长\nskill: demo-skill\n---\n\n你负责统筹规划。\n"), { id: "lead", name: "队长", skillName: "demo-skill", prompt: "你负责统筹规划。" });
    assert.deepEqual(parseTeamMember("worker", "你负责具体执行。"), { id: "worker", name: "worker", prompt: "你负责具体执行。" });
    assert.equal(parseTeamMember("empty", "---\nname: 空\n---\n"), null);
});

test("loadTeamPack loads TEAM.md and members; missing or memberless packs return null", async () => {
    const workspace = buildWorkspace();
    const pack = await loadTeamPack(workspace, "demo", silentEmit);
    assert.equal(pack?.name, "演示团队");
    assert.equal(pack?.description, "测试用团队包");
    assert.deepEqual(pack?.members.map((member) => [member.id, member.name, member.skillName]), [
        ["lead", "队长", "demo-skill"],
        ["worker", "执行者", undefined],
    ]);
    assert.equal(await loadTeamPack(workspace, "nope", silentEmit), null);
    const emptyDir = path.join(workspace, ".agents", "teams", "empty");
    fs.mkdirSync(emptyDir, { recursive: true });
    fs.writeFileSync(path.join(emptyDir, "TEAM.md"), "# 空包\n");
    assert.equal(await loadTeamPack(workspace, "empty", silentEmit), null);
});

test("run_subagents with team/preset composes member prompt + guide + task and switches skills per member", async () => {
    const workspace = buildWorkspace();
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startRoutedModelServer(seen, (body) => {
        const firstUser = firstUserText(body);
        if (firstUser.startsWith("请用团队分发")) {
            if (!toolResultsOf(body).length) return { tool: "run_subagents", args: { team: "demo", guide: "共同背景", tasks: [{ name: "统筹", preset: "lead", task: "做规划" }, { preset: "执行者", task: "做执行" }] } };
            return { text: "汇总完成" };
        }
        if (firstUser.includes("你负责统筹规划")) return { text: "规划结论" };
        if (firstUser.includes("你负责具体执行")) return { text: "执行结论" };
        return { text: "兜底回复" };
    });
    try {
        await runNativeTurn("请用团队分发两件活", silentEmit, turnDeps(baseUrl, workspace), {});
        const parentSecond = seen.find((request) => firstUserText(request.body).startsWith("请用团队分发") && toolResultsOf(request.body).length);
        const summary = JSON.parse(String(toolResultsOf(parentSecond!.body)[0].content)) as { results: Array<Record<string, unknown>> };
        assert.deepEqual(summary.results, [
            { name: "统筹", member: "队长", status: "done", reply: "规划结论", toolCalls: 0 },
            { name: "执行者", member: "执行者", status: "done", reply: "执行结论", toolCalls: 0 },
        ]);
        const leadRequest = seen.find((request) => firstUserText(request.body).includes("你负责统筹规划"));
        const workerRequest = seen.find((request) => firstUserText(request.body).includes("你负责具体执行"));
        // 子回合用户消息 = 成员角色提示词 + guide + task；preset 按文件名（lead）与显示名（执行者）都能命中。
        assert.equal(firstUserText(leadRequest!.body), "你负责统筹规划。\n\n共同背景\n\n做规划");
        assert.equal(firstUserText(workerRequest!.body), "你负责具体执行。\n\n共同背景\n\n做执行");
        // 技能按成员声明切换：队长的子回合注入了 demo-skill 正文，执行者没声明技能、父回合也没技能，不注入。
        assert.ok(allTextOf(leadRequest!.body).includes("演示技能正文标记"));
        assert.ok(!allTextOf(workerRequest!.body).includes("演示技能正文标记"));
    } finally {
        server.close();
    }
});

test("run_subagents reports an explicit error for unknown team, preset without team, and unknown preset", async () => {
    const workspace = buildWorkspace();
    const cases: Array<{ args: unknown; expect: string; childMarker: string }> = [
        { args: { team: "nope", tasks: [{ task: "随便干点啥" }] }, expect: "找不到团队包「nope」", childMarker: "随便干点啥" },
        { args: { tasks: [{ task: "没队活儿", preset: "lead" }] }, expect: "preset 却没有指定 team", childMarker: "没队活儿" },
        { args: { team: "demo", tasks: [{ task: "幽灵活儿", preset: "ghost" }] }, expect: "没有成员「ghost」", childMarker: "幽灵活儿" },
    ];
    for (const { args, expect, childMarker } of cases) {
        const seen: SeenRequest[] = [];
        const { server, baseUrl } = await startRoutedModelServer(seen, (body) => {
            const firstUser = firstUserText(body);
            if (firstUser.startsWith("请分发")) {
                if (!toolResultsOf(body).length) return { tool: "run_subagents", args };
                return { text: "已收到错误" };
            }
            return { text: "不应出现的子回合" };
        });
        try {
            await runNativeTurn("请分发一次", silentEmit, turnDeps(baseUrl, workspace), {});
            const parentSecond = seen.find((request) => firstUserText(request.body).startsWith("请分发") && toolResultsOf(request.body).length);
            const content = String(toolResultsOf(parentSecond!.body)[0].content);
            assert.ok(content.includes(expect), `expected the tool result to mention ${expect}, got: ${content}`);
            // 报错即止：没有任何子回合被真正分发出去。
            assert.ok(!seen.some((request) => firstUserText(request.body) === childMarker));
        } finally {
            server.close();
        }
    }
});

test("run_subagents without team/preset keeps the legacy composition and result shape", async () => {
    const workspace = buildWorkspace();
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startRoutedModelServer(seen, (body) => {
        const firstUser = firstUserText(body);
        if (firstUser.startsWith("请分发")) {
            if (!toolResultsOf(body).length) return { tool: "run_subagents", args: { guide: "背景", tasks: [{ name: "甲", task: "任务甲" }] } };
            return { text: "汇总完成" };
        }
        if (firstUser.includes("任务甲")) return { text: "甲结论" };
        return { text: "兜底回复" };
    });
    try {
        await runNativeTurn("请分发老式任务", silentEmit, turnDeps(baseUrl, workspace), {});
        const child = seen.find((request) => firstUserText(request.body).includes("任务甲"));
        assert.equal(firstUserText(child!.body), "背景\n\n任务甲");
        const parentSecond = seen.find((request) => firstUserText(request.body).startsWith("请分发") && toolResultsOf(request.body).length);
        const summary = JSON.parse(String(toolResultsOf(parentSecond!.body)[0].content)) as { results: Array<Record<string, unknown>> };
        assert.deepEqual(summary.results, [{ name: "甲", status: "done", reply: "甲结论", toolCalls: 0 }]);
        assert.ok(!("member" in summary.results[0]));
    } finally {
        server.close();
    }
});
