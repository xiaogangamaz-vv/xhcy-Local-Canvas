import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { appendCostEntry, readCostSummary, type CostLedgerEntry } from "./cost-ledger.js";
import { NativeHistoryStore, toDisplayMessages, type NativeMessage } from "./native-history.js";
import { runNativeTurn } from "./native.js";

function tmpDir(prefix: string) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const userMsg = (text: string): NativeMessage => ({ role: "user", content: text });
const assistantMsg = (text: string): NativeMessage => ({ role: "assistant", content: text });

test("history store persists to disk and a new instance restores conversations", () => {
    const dir = tmpDir("native-history-");
    try {
        const first = new NativeHistoryStore(dir);
        first.set("conv-1", [userMsg("你好"), assistantMsg("您好，请问需要什么？")]);
        const filePath = path.join(dir, "native-conversations.json");
        const saved = JSON.parse(fs.readFileSync(filePath, "utf8")) as { version: number; conversations: Record<string, { messages: NativeMessage[] }> };
        assert.equal(saved.version, 2);
        assert.equal(saved.conversations["conv-1"].messages.length, 2);

        const restored = new NativeHistoryStore(dir);
        assert.equal(restored.persistent, true);
        assert.deepEqual(restored.get("conv-1"), [userMsg("你好"), assistantMsg("您好，请问需要什么？")]);
        assert.deepEqual(restored.get("missing"), []);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("history store backs up the pre-existing file before the first overwrite", () => {
    const dir = tmpDir("native-history-");
    try {
        const filePath = path.join(dir, "native-conversations.json");
        // 旧会话以 assistant 结尾（已收尾的正常会话）；以裸 user 结尾的会话会被启动恢复扫描补中断占位，不属本用例范围。
        const original = JSON.stringify({ version: 1, conversations: { old: { updatedAt: 1, messages: [userMsg("旧会话"), assistantMsg("旧回复")] } } });
        fs.writeFileSync(filePath, original, "utf8");

        const store = new NativeHistoryStore(dir);
        assert.deepEqual(store.get("old"), [userMsg("旧会话"), assistantMsg("旧回复")]);
        store.set("new", [userMsg("新会话")]);

        assert.equal(fs.readFileSync(`${filePath}.bak`, "utf8"), original);
        const saved = JSON.parse(fs.readFileSync(filePath, "utf8")) as { conversations: Record<string, unknown> };
        assert.ok(saved.conversations.old);
        assert.ok(saved.conversations.new);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("history store refuses to overwrite a corrupt or unknown-version file and degrades to memory", () => {
    for (const badContent of ["not-json{{{", JSON.stringify({ version: 99, conversations: {} })]) {
        const dir = tmpDir("native-history-");
        try {
            const filePath = path.join(dir, "native-conversations.json");
            fs.writeFileSync(filePath, badContent, "utf8");

            const store = new NativeHistoryStore(dir);
            assert.equal(store.persistent, false);
            store.set("conv-1", [userMsg("只在内存里")]);
            assert.deepEqual(store.get("conv-1"), [userMsg("只在内存里")]);
            assert.equal(fs.readFileSync(filePath, "utf8"), badContent);
            assert.equal(fs.existsSync(`${filePath}.bak`), false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

test("history store trims to 20 messages without orphan tool heads and caps conversations at 50", () => {
    const dir = tmpDir("native-history-");
    try {
        const store = new NativeHistoryStore(dir);
        const messages: NativeMessage[] = [];
        for (let i = 0; i < 9; i++) messages.push(userMsg(`问题${i}`), assistantMsg(`回答${i}`));
        // 共 39 条：assistant(tool_calls) 在第 19 条，后面跟两条 tool；裁剪到最近 20 条时切点正好落在 tool 上。
        messages.push({ role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "canvas_get_state", arguments: "{}" } }] });
        messages.push({ role: "tool", tool_call_id: "c1", content: "{}" });
        messages.push({ role: "tool", tool_call_id: "c2", content: "{}" });
        for (let i = 0; i < 9; i++) messages.push(userMsg(`后续${i}`), assistantMsg(`回复${i}`));
        assert.equal(messages.length, 39);
        store.set("conv-trim", messages);
        const trimmed = store.get("conv-trim");
        assert.equal(trimmed.length, 18);
        assert.deepEqual(trimmed[0], userMsg("后续0"));

        for (let i = 0; i < 55; i++) store.set(`conv-${i}`, [userMsg("x")]);
        assert.equal(store.size, 50);
        assert.deepEqual(store.get("conv-54"), [userMsg("x")]);
        assert.deepEqual(store.get("conv-0"), []);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("cost summary aggregates today and total from call and turn rows", () => {
    const dir = tmpDir("native-cost-");
    try {
        const now = new Date();
        const yesterday = new Date(now.getTime() - 24 * 3600 * 1000);
        const base = { conversationId: "conv-1", model: "m1" };
        appendCostEntry({ ...base, type: "call", ts: now.toISOString(), promptTokens: 10, completionTokens: 5, toolCalls: 1, generationCalls: 1 }, dir);
        appendCostEntry({ ...base, type: "call", ts: now.toISOString(), promptTokens: null, completionTokens: null, toolCalls: 0, generationCalls: 0 }, dir);
        appendCostEntry({ ...base, type: "turn", ts: now.toISOString(), promptTokens: 10, completionTokens: 5, toolCalls: 1, generationCalls: 1 }, dir);
        appendCostEntry({ ...base, type: "turn", ts: yesterday.toISOString(), promptTokens: 100, completionTokens: 50, toolCalls: 3, generationCalls: 2 }, dir);
        fs.appendFileSync(path.join(dir, "cost-ledger.jsonl"), "broken-line\n", "utf8");

        const summary = readCostSummary(dir, now);
        assert.deepEqual(summary.today, { turns: 1, modelCalls: 2, promptTokens: 10, completionTokens: 5, toolCalls: 1, generationCalls: 1 });
        // turn 行只计轮次，其自带的 100/50 汇总不重复计入 token；总计的数字只来自 call 行。
        assert.deepEqual(summary.total, { turns: 2, modelCalls: 2, promptTokens: 10, completionTokens: 5, toolCalls: 1, generationCalls: 1 });

        const missing = readCostSummary(path.join(dir, "nope"), now);
        assert.deepEqual(missing.total, { turns: 0, modelCalls: 0, promptTokens: 0, completionTokens: 0, toolCalls: 0, generationCalls: 0 });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** 启动一个非流式假模型服务：首轮要求调用 canvas_run_generation，次轮返回最终文本，两轮都带 usage。 */
function startUsageModelServer() {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            const body = JSON.parse(raw);
            const hasToolResult = body.messages.some((message: { role: string }) => message.role === "tool");
            res.writeHead(200, { "content-type": "application/json" });
            if (!hasToolResult) {
                res.end(JSON.stringify({
                    choices: [{ message: { content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "canvas_run_generation", arguments: "{}" } }] } }],
                    usage: { prompt_tokens: 10, completion_tokens: 5 },
                }));
                return;
            }
            res.end(JSON.stringify({ choices: [{ message: { content: "生成已提交" } }], usage: { prompt_tokens: 8, completion_tokens: 4 } }));
        });
    });
    return new Promise<{ server: Server; baseUrl: string }>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}` });
        });
    });
}

test("runNativeTurn writes cost rows without secrets and history survives a store restart", async () => {
    const dir = tmpDir("native-e2e-");
    const { server, baseUrl } = await startUsageModelServer();
    try {
        const deps = {
            callTool: async () => ({ taskId: "t1" }),
            modelConfig: { baseUrl, apiKey: "test-key-secret", model: "m1" },
            historyStore: new NativeHistoryStore(dir),
            costLedgerDir: dir,
            skipGenerationApproval: true,
        };
        await runNativeTurn("帮我生成这张图", () => undefined, deps, { conversationId: "conv-cost" });

        const ledgerRaw = fs.readFileSync(path.join(dir, "cost-ledger.jsonl"), "utf8");
        assert.equal(ledgerRaw.includes("test-key-secret"), false);
        assert.equal(ledgerRaw.includes("帮我生成这张图"), false);
        const rows = ledgerRaw.trim().split("\n").map((line) => JSON.parse(line) as CostLedgerEntry);
        assert.equal(rows.length, 3);
        const calls = rows.filter((row) => row.type === "call");
        const turn = rows.find((row) => row.type === "turn");
        assert.equal(calls.length, 2);
        assert.equal(calls[0].promptTokens, 10);
        assert.equal(calls[0].toolCalls, 1);
        assert.equal(calls[0].generationCalls, 1);
        assert.deepEqual(
            { promptTokens: turn?.promptTokens, completionTokens: turn?.completionTokens, toolCalls: turn?.toolCalls, generationCalls: turn?.generationCalls },
            { promptTokens: 18, completionTokens: 9, toolCalls: 1, generationCalls: 1 },
        );
        const summary = readCostSummary(dir);
        assert.equal(summary.total.turns, 1);
        assert.equal(summary.total.modelCalls, 2);
        assert.equal(summary.total.generationCalls, 1);

        const restored = new NativeHistoryStore(dir);
        const history = restored.get("conv-cost");
        assert.equal(history.length, 4);
        assert.equal(history[0].role, "user");
        assert.equal(history.at(-1)?.role, "assistant");
    } finally {
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("history store lists conversations with derived titles and deletes them", () => {
    const dir = tmpDir("native-history-list-");
    try {
        const store = new NativeHistoryStore(dir);
        store.set("conv-a", [userMsg("我要做一套电商图，先做产品和数据分析，给我卖点库，先不要出图。"), assistantMsg("好的，先分析。")]);
        store.set("conv-b", [userMsg("你好"), assistantMsg("你好！")]);
        const list = store.list();
        assert.equal(list.length, 2);
        const a = list.find((item) => item.id === "conv-a");
        assert.equal(a?.turns, 1);
        assert.match(a?.title || "", /^我要做一套电商图/);
        assert.ok((a?.title || "").length <= 41);
        assert.equal(store.delete("conv-a"), true);
        assert.equal(store.delete("conv-a"), false);
        assert.deepEqual(store.list().map((item) => item.id), ["conv-b"]);
        const restored = new NativeHistoryStore(dir);
        assert.deepEqual(restored.list().map((item) => item.id), ["conv-b"]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("toDisplayMessages keeps user and assistant text and summarizes tool calls", () => {
    const messages: NativeMessage[] = [
        userMsg("帮我看画布"),
        { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "canvas_get_state", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c1", content: "{\"nodes\":[]}" },
        assistantMsg("画布是空的"),
    ];
    assert.deepEqual(toDisplayMessages(messages), [
        { role: "user", text: "帮我看画布" },
        { role: "tool", text: "canvas_get_state" },
        { role: "assistant", text: "画布是空的" },
    ]);
});

test("history store migrates a v1 file to v2 and remembers the conversation model", () => {
    const dir = tmpDir("native-history-");
    try {
        const filePath = path.join(dir, "native-conversations.json");
        fs.writeFileSync(filePath, JSON.stringify({ version: 1, conversations: { old: { updatedAt: 1, messages: [userMsg("旧会话")] } } }), "utf8");
        const store = new NativeHistoryStore(dir);
        assert.equal(store.persistent, true);
        store.set("old", [userMsg("旧会话"), assistantMsg("在的")], { model: "deepseek-v4-pro" });
        const saved = JSON.parse(fs.readFileSync(filePath, "utf8")) as { version: number; conversations: Record<string, { model?: string }> };
        assert.equal(saved.version, 2);
        assert.equal(saved.conversations.old.model, "deepseek-v4-pro");
        const restored = new NativeHistoryStore(dir);
        assert.equal(restored.list().find((item) => item.id === "old")?.model, "deepseek-v4-pro");
        restored.set("old", [userMsg("旧会话"), assistantMsg("在的"), userMsg("继续")]);
        assert.equal(restored.list().find((item) => item.id === "old")?.model, "deepseek-v4-pro");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
