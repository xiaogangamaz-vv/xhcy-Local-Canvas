import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { isCompactionExempt, markStructuredState, partitionCompactionExempt, structuredStateKind} from "./compaction-exemptions.js";
import { NativeHistoryStore, toModelContextMessages, type NativeMessage} from "./native-history.js";

test("markStructuredState tags a copy and leaves the original untouched", () => {
const original: NativeMessage = { role: "assistant", content: "计划正文"};
const marked = markStructuredState(original, "plan");
assert.equal(structuredStateKind(marked), "plan");
assert.equal(isCompactionExempt(marked), true);
assert.equal(structuredStateKind(original), null);
assert.equal(isCompactionExempt(original), false);
});

test("structuredStateKind ignores unknown marker values and non-text roles", () => {
const bogus = { role: "assistant", content: "x", structuredState: "nonsense"} as unknown as NativeMessage;
assert.equal(structuredStateKind(bogus), null);
assert.equal(isCompactionExempt(bogus), false);
const toolMessage: NativeMessage = { role: "tool", tool_call_id: "c1", content: "结果"};
assert.equal(structuredStateKind(toolMessage), null);
});

test("partitionCompactionExempt keeps marked messages verbatim and preserves order in both parts", () => {
const plan = markStructuredState({ role: "assistant", content: "【计划】先建节点"} as NativeMessage, "plan");
const checklist = markStructuredState({ role: "user", content: "保真清单：红领口、白太阳"} as NativeMessage, "fidelity-checklist");
const messages: NativeMessage[] = [
{ role: "user", content: "第一轮"},
plan,
{ role: "assistant", content: "普通回复"},
checklist,
{ role: "user", content: "第二轮"},
];
const { exempt, rest} = partitionCompactionExempt(messages);
assert.deepEqual(exempt, [plan, checklist]);
assert.deepEqual(rest.map((message) => message.content), ["第一轮", "普通回复", "第二轮"]);
});

test("partitionCompactionExempt never splits a tool round-trip", () => {
const markedCall: NativeMessage = {
role: "assistant",
content: null,
tool_calls: [{ id: "call-1", type: "function", function: { name: "canvas_apply_ops", arguments: "{}"}}],
structuredState: "pending-confirmation",
};
const toolResult: NativeMessage = { role: "tool", tool_call_id: "call-1", content: "{\"ok\":true}"};
const messages: NativeMessage[] = [{ role: "user", content: "开始"}, markedCall, toolResult, { role: "assistant", content: "完成"}];
const { exempt, rest} = partitionCompactionExempt(messages);
// 被豁免的 assistant 带 tool_calls 时，它的 tool 结果必须同行，否则保留下来的调用没有结果会被上游拒绝。
assert.deepEqual(exempt, [markedCall, toolResult]);
assert.deepEqual(rest.map((message) => message.role), ["user", "assistant"]);
});

test("a lone tool result is never exempt on its own", () => {
const messages: NativeMessage[] = [
{ role: "assistant", content: null, tool_calls: [{ id: "call-9", type: "function", function: { name: "canvas_get_state", arguments: "{}"}}]},
{ role: "tool", tool_call_id: "call-9", content: "{}"},
];
const { exempt, rest} = partitionCompactionExempt(messages);
assert.equal(exempt.length, 0);
assert.equal(rest.length, 2);
});

test("toModelContextMessages strips the storage-only marker before anything goes upstream", () => {
const marked = markStructuredState({ role: "assistant", content: "计划正文", tool_calls: [{ id: "c1", type: "function", function: { name: "x", arguments: "{}"}}]} as NativeMessage, "plan");
const [converted] = toModelContextMessages([marked]);
assert.ok(converted);
assert.equal("structuredState" in converted, false);
assert.equal(converted.role, "assistant");
if (converted.role === "assistant") assert.equal(converted.tool_calls?.[0]?.id, "c1");
// 原消息不被改动（存储层还要靠标记继续豁免下一轮压缩）。
assert.equal(structuredStateKind(marked), "plan");
});

test("the marker survives a history store persistence round-trip", () => {
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-exempt-store-"));
try {
const marked = markStructuredState({ role: "assistant", content: "保真清单正文"} as NativeMessage, "fidelity-checklist");
const store = new NativeHistoryStore(dir);
store.set("conv-exempt", [{ role: "user", content: "开始"}, marked]);
const reloaded = new NativeHistoryStore(dir);
const messages = reloaded.get("conv-exempt");
assert.equal(messages.length, 2);
assert.equal(structuredStateKind(messages[1] as NativeMessage), "fidelity-checklist");
} finally {
fs.rmSync(dir, { recursive: true, force: true});
}
});
