import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { NativeHistoryStore, turnStartIndices, type NativeMessage } from "./native-history.js";

function tmpDir(prefix: string) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const userMsg = (text: string): NativeMessage => ({ role: "user", content: text });
const assistantMsg = (text: string): NativeMessage => ({ role: "assistant", content: text });
const toolCallMsg = (ids: string[]): NativeMessage => ({ role: "assistant", content: null, tool_calls: ids.map((id) => ({ id, type: "function" as const, function: { name: "canvas_get_state", arguments: "{}" } })) });
const toolResultMsg = (id: string): NativeMessage => ({ role: "tool", tool_call_id: id, content: "结果" });

test("turnStartIndices marks each user message as a turn start", () => {
    const messages: NativeMessage[] = [userMsg("一"), assistantMsg("答一"), toolCallMsg(["c1"]), toolResultMsg("c1"), userMsg("二"), assistantMsg("答二")];
    assert.deepEqual(turnStartIndices(messages), [0, 4]);
    assert.deepEqual(turnStartIndices([]), []);
});

test("rewind to a middle turn truncates there and returns that turn's user text", () => {
    const dir = tmpDir("native-message-ops-");
    try {
        const store = new NativeHistoryStore(dir);
        const imageTurn: NativeMessage = { role: "user", content: [{ type: "text", text: "看这张图" }, { type: "image_url", image_url: { url: "data:image/png;base64,xx" } }, { type: "text", text: "分析一下" }] };
        store.set("conv", [userMsg("第一问"), assistantMsg("第一答"), imageTurn, assistantMsg("第二答"), userMsg("第三问"), assistantMsg("第三答")]);

        const result = store.rewind("conv", 1);
        assert.deepEqual(result, { userText: "看这张图分析一下", deleted: false });
        assert.deepEqual(store.get("conv"), [userMsg("第一问"), assistantMsg("第一答")]);
        assert.equal(store.list().find((item) => item.id === "conv")?.turns, 1);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("rewind to turn 0 without a summary deletes the whole conversation", () => {
    const dir = tmpDir("native-message-ops-");
    try {
        const store = new NativeHistoryStore(dir);
        store.set("conv", [userMsg("唯一问"), assistantMsg("唯一答")]);

        const result = store.rewind("conv", 0);
        assert.deepEqual(result, { userText: "唯一问", deleted: true });
        assert.equal(store.getEntry("conv"), undefined);
        assert.equal(store.list().length, 0);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("rewind to turn 0 with a summary keeps the conversation and its summary", () => {
    const dir = tmpDir("native-message-ops-");
    try {
        const store = new NativeHistoryStore(dir);
        store.set("conv", [userMsg("问"), assistantMsg("答")]);
        store.compact("conv", [userMsg("问"), assistantMsg("答")], { text: "早期摘要", coversMessages: 4, updatedAt: 1 });

        const result = store.rewind("conv", 0);
        assert.deepEqual(result, { userText: "问", deleted: false });
        const entry = store.getEntry("conv");
        assert.deepEqual(entry?.messages, []);
        assert.equal(entry?.summary?.text, "早期摘要");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("rewind returns undefined for a missing conversation or an out-of-range turn", () => {
    const dir = tmpDir("native-message-ops-");
    try {
        const store = new NativeHistoryStore(dir);
        store.set("conv", [userMsg("问"), assistantMsg("答")]);
        assert.equal(store.rewind("missing", 0), undefined);
        assert.equal(store.rewind("conv", 1), undefined);
        assert.equal(store.rewind("conv", -1), undefined);
        assert.deepEqual(store.get("conv"), [userMsg("问"), assistantMsg("答")]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("rewind drops an incomplete tool round at the cut point instead of leaving orphan tool messages", () => {
    const dir = tmpDir("native-message-ops-");
    try {
        const store = new NativeHistoryStore(dir);
        // 第一轮的工具往返只回了一个结果（回合中途被打断后又发了新消息的残形），回退到第二轮时不应留下孤儿。
        store.set("conv", [userMsg("查一下"), toolCallMsg(["c1", "c2"]), toolResultMsg("c1"), userMsg("继续"), assistantMsg("好的")]);

        const result = store.rewind("conv", 1);
        assert.deepEqual(result, { userText: "继续", deleted: false });
        const kept = store.get("conv");
        assert.deepEqual(kept, [userMsg("查一下")]);
        assert.ok(kept.every((message) => message.role !== "tool"));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("fork copies turns 0..toTurn inclusive, records forkedFrom and titles the copy with （分叉）", () => {
    const dir = tmpDir("native-message-ops-");
    try {
        const store = new NativeHistoryStore(dir);
        const messages: NativeMessage[] = [userMsg("第一问"), assistantMsg("第一答"), userMsg("第二问"), assistantMsg("第二答"), userMsg("第三问"), assistantMsg("第三答")];
        store.set("conv", messages, { model: "test-model" });

        const newId = store.fork("conv", 1);
        assert.ok(newId);
        assert.notEqual(newId, "conv");
        const entry = store.getEntry(newId);
        assert.deepEqual(entry?.messages, messages.slice(0, 4));
        assert.equal(entry?.forkedFrom, "conv");
        assert.equal(entry?.model, "test-model");
        const summary = store.list().find((item) => item.id === newId);
        assert.equal(summary?.title, "第一问（分叉）");
        assert.equal(summary?.turns, 2);
        // 源会话不受影响。
        assert.deepEqual(store.get("conv"), messages);
        assert.equal(store.getEntry("conv")?.forkedFrom, undefined);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("fork returns undefined for a missing conversation or an out-of-range turn", () => {
    const dir = tmpDir("native-message-ops-");
    try {
        const store = new NativeHistoryStore(dir);
        store.set("conv", [userMsg("问"), assistantMsg("答")]);
        assert.equal(store.fork("missing", 0), undefined);
        assert.equal(store.fork("conv", 3), undefined);
        assert.equal(store.list().length, 1);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("forkedFrom survives a disk round-trip and later set/compact writes", () => {
    const dir = tmpDir("native-message-ops-");
    try {
        const store = new NativeHistoryStore(dir);
        store.set("conv", [userMsg("问"), assistantMsg("答")]);
        const newId = store.fork("conv", 0);
        assert.ok(newId);

        const restored = new NativeHistoryStore(dir);
        assert.equal(restored.getEntry(newId)?.forkedFrom, "conv");
        assert.equal(restored.list().find((item) => item.id === newId)?.title, "问（分叉）");

        restored.set(newId, [userMsg("问"), assistantMsg("答"), userMsg("追问"), assistantMsg("答复")]);
        assert.equal(restored.getEntry(newId)?.forkedFrom, "conv");
        restored.compact(newId, [userMsg("追问"), assistantMsg("答复")], { text: "摘要", coversMessages: 2, updatedAt: 2 });
        assert.equal(restored.getEntry(newId)?.forkedFrom, "conv");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
