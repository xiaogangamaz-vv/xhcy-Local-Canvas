import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CanvasSession } from "../canvas/session.js";
import { NativeHistoryStore } from "./native-history.js";
import { runNativeTurn } from "./native.js";
import { buildProjectMemoryInjection, MAX_INVALIDATED_ENTRIES_PER_PROJECT, ProjectMemoryStore, type ProjectMemoryEntry } from "./project-memory.js";

/** 测试专用的成本账本目录，避免测试数据写进真实配置目录。 */
const testCostDir = fs.mkdtempSync(path.join(os.tmpdir(), "project-memory-cost-"));

function tmpDir(prefix: string) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readFileEntries(dir: string, projectId: string): ProjectMemoryEntry[] {
    const data = JSON.parse(fs.readFileSync(path.join(dir, "project-memory.json"), "utf8")) as { version: number; projects: Record<string, { entries: ProjectMemoryEntry[] }> };
    assert.equal(data.version, 1);
    return data.projects[projectId]?.entries || [];
}

test("project memory upserts, updates in place, sorts by label and persists across instances", () => {
    const dir = tmpDir("project-memory-");
    try {
        const store = new ProjectMemoryStore(dir);
        store.upsert("p1", "卖点库", "卖点一：静音");
        store.upsert("p1", "《项目状态》", "当前步骤：Step 4");
        const entries = store.upsert("p1", "卖点库", "卖点一：静音 22dB（已定稿）");
        assert.equal(entries.length, 2);
        assert.deepEqual(entries.map((entry) => entry.label), ["《项目状态》", "卖点库"]);
        assert.equal(entries.find((entry) => entry.label === "卖点库")?.content, "卖点一：静音 22dB（已定稿）");
        assert.equal(readFileEntries(dir, "p1").length, 2);

        const restored = new ProjectMemoryStore(dir);
        assert.deepEqual(restored.listActive("p1"), entries);
        assert.deepEqual(restored.listActive("other-project"), []);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("invalidate hides the entry from the active list but keeps it on disk; a later upsert revives the label", () => {
    const dir = tmpDir("project-memory-");
    try {
        const store = new ProjectMemoryStore(dir);
        store.upsert("p1", "已确认决策", "主图用白底");
        const after = store.invalidate("p1", "已确认决策");
        assert.deepEqual(after, []);
        const onDisk = readFileEntries(dir, "p1");
        assert.equal(onDisk.length, 1);
        assert.equal(typeof onDisk[0].invalidatedAt, "string");

        const revived = store.upsert("p1", "已确认决策", "主图改用场景图");
        assert.equal(revived.length, 1);
        assert.equal(revived[0].content, "主图改用场景图");
        assert.equal(readFileEntries(dir, "p1").length, 2);
        assert.equal(readFileEntries(dir, "p1").filter((entry) => entry.invalidatedAt === null).length, 1);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("invalidated entries are pruned to the per-project cap, oldest first", () => {
    const dir = tmpDir("project-memory-");
    try {
        const store = new ProjectMemoryStore(dir);
        const total = MAX_INVALIDATED_ENTRIES_PER_PROJECT + 5;
        for (let i = 0; i < total; i++) {
            store.upsert("p1", `条目${String(i).padStart(2, "0")}`, `内容${i}`);
            store.invalidate("p1", `条目${String(i).padStart(2, "0")}`);
        }
        const onDisk = readFileEntries(dir, "p1");
        assert.equal(onDisk.length, MAX_INVALIDATED_ENTRIES_PER_PROJECT);
        assert.equal(onDisk.every((entry) => entry.invalidatedAt !== null), true);
        // 最旧的 5 条失效条目已被删，保留的是较新的。
        assert.equal(onDisk.some((entry) => entry.label === "条目00"), false);
        assert.equal(onDisk.some((entry) => entry.label === `条目${String(total - 1).padStart(2, "0")}`), true);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("a corrupt project memory file degrades to memory-only with the degraded flag and is never overwritten", () => {
    const dir = tmpDir("project-memory-");
    try {
        const filePath = path.join(dir, "project-memory.json");
        fs.writeFileSync(filePath, "not-json{{{", "utf8");
        const store = new ProjectMemoryStore(dir);
        assert.equal(store.persistent, false);
        assert.equal(store.degraded, true);
        store.upsert("p1", "卖点库", "只在内存里");
        assert.equal(store.listActive("p1").length, 1);
        assert.equal(fs.readFileSync(filePath, "utf8"), "not-json{{{");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("injection compiles sorted entries with the update instruction and truncates past the cap", () => {
    const dir = tmpDir("project-memory-");
    try {
        const store = new ProjectMemoryStore(dir);
        assert.equal(buildProjectMemoryInjection(store, "p1"), null);
        store.upsert("p1", "卖点库", "卖点一：静音");
        store.upsert("p1", "《项目状态》", "当前步骤：Step 4");
        const section = buildProjectMemoryInjection(store, "p1");
        assert.ok(section);
        assert.match(section, /项目记忆（项目 id: p1）/);
        assert.match(section, /project_memory_update/);
        assert.ok(section.indexOf("## 《项目状态》") < section.indexOf("## 卖点库"));
        assert.match(section, /卖点一：静音/);

        store.upsert("p1", "长条目", "长".repeat(9000));
        const truncated = buildProjectMemoryInjection(store, "p1");
        assert.ok(truncated);
        assert.match(truncated, /已按 label 顺序截断/);
        assert.equal(truncated.includes("长".repeat(9000)), false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("project_memory_update is answered by the agent session itself and validates content", async () => {
    const dir = tmpDir("project-memory-");
    try {
        const store = new ProjectMemoryStore(dir);
        const session = new CanvasSession("", store);
        const created = await session.callTool("project_memory_update", { projectId: "p1", label: "角色设定", content: "主角：黑衣蓝眼" }) as { ok: boolean; entries: Array<{ label: string; content: string }> };
        assert.equal(created.ok, true);
        assert.deepEqual(created.entries.map((entry) => [entry.label, entry.content]), [["角色设定", "主角：黑衣蓝眼"]]);

        const invalidated = await session.callTool("project_memory_update", { projectId: "p1", label: "角色设定", invalidate: true }) as { entries: unknown[] };
        assert.deepEqual(invalidated.entries, []);

        await assert.rejects(session.callTool("project_memory_update", { projectId: "p1", label: "卖点库" }), /content/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** 启动一个记录请求体的假模型服务（SSE 流式回固定文本）。 */
function startCapturingTextModelServer(seen: Array<{ messages: Array<{ role: string; content?: unknown }> }>) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            seen.push(JSON.parse(raw));
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "好的" } }] })}\n\n`);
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

test("a native turn with projectId injects the project memory section; without projectId nothing changes", async () => {
    const dir = tmpDir("project-memory-");
    const seen: Array<{ messages: Array<{ role: string; content?: unknown }> }> = [];
    const { server, baseUrl } = await startCapturingTextModelServer(seen);
    try {
        const memory = new ProjectMemoryStore(dir);
        memory.upsert("canvas-9", "已确认决策", "主图用场景图，不用白底");
        const deps = {
            historyStore: new NativeHistoryStore(dir),
            projectMemoryStore: memory,
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
            costLedgerDir: testCostDir,
            retryDelaysMs: [] as number[],
        };
        await runNativeTurn("继续做主图", () => undefined, deps, { conversationId: "conv-mem", projectId: "canvas-9" });
        const withMemory = seen.at(-1)!.messages.filter((message) => message.role === "system").map((message) => String(message.content));
        assert.ok(withMemory.some((text) => text.includes("项目记忆（项目 id: canvas-9）") && text.includes("主图用场景图，不用白底")));

        await runNativeTurn("继续做主图", () => undefined, deps, { conversationId: "conv-mem-2" });
        const withoutMemory = seen.at(-1)!.messages.filter((message) => message.role === "system").map((message) => String(message.content));
        // 基础指令里本身会提到项目记忆机制，这里只断言本项目的注入节（项目 id 与条目内容）没有出现。
        assert.equal(withoutMemory.some((text) => text.includes("项目 id: canvas-9") || text.includes("主图用场景图，不用白底")), false);
    } finally {
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
