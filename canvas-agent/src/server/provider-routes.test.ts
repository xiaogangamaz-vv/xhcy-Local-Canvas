import assert from "node:assert/strict";
import fs from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import express from "express";

import { registerProviderTurnRoutes } from "./http.js";

/** 假 qwen CLI：--version 应答；普通回合输出一行正文 + result；prompt 含 HANG 时只发 init 后挂起（供中断测试）。 */
const FAKE_QWEN = `#!/usr/bin/env node
const fs = require("fs");
const argv = process.argv.slice(2);
if (argv.indexOf("--version") !== -1) { process.stdout.write("9.9.9\\n"); process.exit(0); }
if (process.env.FAKE_QWEN_ARGV_FILE) fs.appendFileSync(process.env.FAKE_QWEN_ARGV_FILE, JSON.stringify(argv) + "\\n");
function line(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
const pIdx = argv.indexOf("-p");
const prompt = pIdx >= 0 ? String(argv[pIdx + 1] || "") : "";
line({ type: "system", subtype: "init", session_id: "route-sess" });
if (prompt.indexOf("HANG") !== -1) { setInterval(() => {}, 1000); }
else {
    line({ type: "assistant", message: { content: [{ type: "text", text: "路由回合完成" }] } });
    line({ type: "result", subtype: "success", is_error: false, session_id: "route-sess", usage: { input_tokens: 10, output_tokens: 5 } });
}
`;

type CapturedEvent = { type: string; payload: Record<string, unknown> };

const events: CapturedEvent[] = [];
const emit = (type: string, payload: unknown) => {
    events.push({ type, payload: payload as Record<string, unknown> });
};

let fakeDir = "";
let server: Server;
let baseUrl = "";
let originalPath: string | undefined;
let originalQwenHome: string | undefined;

async function post(route: string, body: Record<string, unknown>) {
    const response = await fetch(`${baseUrl}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function waitFor(check: () => boolean, timeoutMs = 8000) {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > timeoutMs) throw new Error("等待路由回合事件超时");
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

function doneCount(agent: string) {
    return events.filter((event) => event.type === "agent_done" && event.payload.agent === agent).length;
}

before(async () => {
    fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhcy-fake-qwen-route-"));
    fs.writeFileSync(path.join(fakeDir, "qwen"), FAKE_QWEN, { mode: 0o755 });
    fs.writeFileSync(path.join(fakeDir, "qwen.cmd"), "@node \"%~dp0qwen\" %*\r\n");
    originalPath = process.env.PATH;
    process.env.PATH = `${fakeDir}${path.delimiter}${originalPath || ""}`;
    process.env.FAKE_QWEN_ARGV_FILE = path.join(fakeDir, "argv.jsonl");
    originalQwenHome = process.env.XHCY_QWEN_HOME;
    process.env.XHCY_QWEN_HOME = path.join(fakeDir, "qwen-home");
    const app = express();
    app.use(express.json());
    registerProviderTurnRoutes(app, emit);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalQwenHome === undefined) delete process.env.XHCY_QWEN_HOME;
    else process.env.XHCY_QWEN_HOME = originalQwenHome;
    delete process.env.FAKE_QWEN_ARGV_FILE;
    fs.rmSync(fakeDir, { recursive: true, force: true });
});

test("provider-turn 未知 provider 回 404，空 prompt 回 400", async () => {
    const unknown = await post("/agent/provider-turn", { providerId: "nope", prompt: "你好" });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.ok, false);
    const empty = await post("/agent/provider-turn", { providerId: "qwen", prompt: "  " });
    assert.equal(empty.status, 400);
    const unknownInterrupt = await post("/agent/provider-interrupt", { providerId: "nope" });
    assert.equal(unknownInterrupt.status, 404);
});

test("provider-turn 分发到 qwen：200 且事件流带 agent=qwen", async () => {
    const before = doneCount("qwen");
    const res = await post("/agent/provider-turn", { providerId: "qwen", prompt: "你好", conversationId: "route-basic" });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    await waitFor(() => doneCount("qwen") > before);
    const itemEvent = events.find((event) => event.type === "agent_event" && event.payload.agent === "qwen");
    assert.ok(itemEvent);
});

test("provider-turn 对 attachments=false 的 qwen 带附件回 400", async () => {
    const res = await post("/agent/provider-turn", { providerId: "qwen", prompt: "看图", attachments: [{ name: "a.png", type: "image/png", dataUrl: "data:image/png;base64,QUJD" }] });
    assert.equal(res.status, 400);
    assert.match(String(res.body.error || ""), /不支持附件/);
});

test("provider-interrupt 无在途回合回 409，能停掉在途的 qwen 回合", async () => {
    const none = await post("/agent/provider-interrupt", { providerId: "qwen", conversationId: "route-basic" });
    assert.equal(none.status, 409);

    const before = doneCount("qwen");
    const started = await post("/agent/provider-turn", { providerId: "qwen", prompt: "HANG 请久一点", conversationId: "route-hang" });
    assert.equal(started.status, 200);
    await waitFor(() => events.some((event) => event.type === "agent_event" || event.type === "agent_log") || fs.existsSync(path.join(fakeDir, "argv.jsonl")) && fs.readFileSync(path.join(fakeDir, "argv.jsonl"), "utf8").includes("HANG"));
    const stopped = await post("/agent/provider-interrupt", { providerId: "qwen", conversationId: "route-hang" });
    assert.equal(stopped.status, 200);
    assert.equal(stopped.body.ok, true);
    await waitFor(() => doneCount("qwen") > before);
    const again = await post("/agent/provider-interrupt", { providerId: "qwen", conversationId: "route-hang" });
    assert.equal(again.status, 409);
});
