import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { HISTORY_IMAGE_PLACEHOLDER, NativeHistoryStore, stripHistoryImages, type NativeMessage } from "./native-history.js";
import { runNativeTurn } from "./native.js";

/** 测试专用的成本账本目录，避免测试数据写进真实配置目录。 */
const testCostDir = fs.mkdtempSync(path.join(os.tmpdir(), "native-image-cost-"));

const IMAGE_URL = "data:image/png;base64,FAKE_IMAGE_DATA_FOR_TEST";

type SeenRequest = { body: { messages: Array<{ role: string; content?: unknown }> } };

/** 启动一个只回固定文本的假模型服务（SSE 流式），记录每次请求的原始 body。 */
function startTextModelServer(seen: SeenRequest[]) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            seen.push({ body: JSON.parse(raw) });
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

test("stripHistoryImages strips all images from a user message and appends exactly one placeholder line", () => {
    const original: NativeMessage = {
        role: "user",
        content: [
            { type: "text", text: "看这两张图" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } },
            { type: "image_url", image_url: { url: "data:image/jpeg;base64,BBB" } },
            { type: "text", text: "分析一下" },
        ],
    };
    const result = stripHistoryImages([original]);
    const stripped = result[0];
    assert.notEqual(stripped, original);
    assert.equal(stripped.role, "user");
    const parts = (stripped as { content: Array<{ type: string; text?: string }> }).content;
    assert.deepEqual(parts, [
        { type: "text", text: "看这两张图" },
        { type: "text", text: `分析一下\n${HISTORY_IMAGE_PLACEHOLDER}` },
    ]);
    // 占位只出现一次，且原消息未被改动。
    assert.equal(JSON.stringify(result).split(HISTORY_IMAGE_PLACEHOLDER).length - 1, 1);
    assert.equal((original as { content: unknown[] }).content.length, 4);
});

test("stripHistoryImages gives an image-only user message a standalone placeholder text part", () => {
    const original: NativeMessage = { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }] };
    const [stripped] = stripHistoryImages([original]);
    assert.deepEqual((stripped as { content: unknown }).content, [{ type: "text", text: HISTORY_IMAGE_PLACEHOLDER }]);
});

test("stripHistoryImages leaves text-only, imageless, assistant and tool messages untouched (same reference)", () => {
    const plainText: NativeMessage = { role: "user", content: "纯文本提问" };
    const partsNoImage: NativeMessage = { role: "user", content: [{ type: "text", text: "只有文本部分" }] };
    const assistant: NativeMessage = { role: "assistant", content: "回答", tool_calls: [{ id: "c1", type: "function", function: { name: "canvas_get_state", arguments: "{}" } }] };
    const failedAssistant: NativeMessage = { role: "assistant", content: "（上一轮请求失败）", failed: true };
    const tool: NativeMessage = { role: "tool", tool_call_id: "c1", content: "结果" };
    const input = [plainText, partsNoImage, assistant, failedAssistant, tool];
    const result = stripHistoryImages(input);
    assert.notEqual(result, input);
    input.forEach((message, index) => assert.equal(result[index], message));
});

test("runNativeTurn persists history without image data but keeps the image in the current turn's own request", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startTextModelServer(seen);
    const historyDir = fs.mkdtempSync(path.join(os.tmpdir(), "native-image-history-"));
    try {
        const historyStore = new NativeHistoryStore(historyDir);
        const deps = {
            historyStore,
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
            costLedgerDir: testCostDir,
        };
        const emit = () => undefined;

        // 第 1 轮：带一张图片附件，正常完成（假上游只回文本，每轮恰好 1 次请求）。
        await runNativeTurn("看这张产品图", emit, deps, {
            conversationId: "conv-img",
            attachments: [{ name: "产品图.png", type: "image/png", dataUrl: IMAGE_URL }],
        });
        assert.equal(seen.length, 1);
        // (c) 第 1 轮自己发出的请求里含 dataUrl——本轮图片没有被误剥。
        assert.ok(JSON.stringify(seen[0].body).includes(IMAGE_URL));

        // (a) 落盘的存储内容与历史文件里都不含该 dataUrl，但有占位文案。
        const stored = JSON.stringify(historyStore.getEntry("conv-img"));
        assert.ok(!stored.includes(IMAGE_URL), "落盘历史不应含图片 dataUrl");
        assert.ok(stored.includes(HISTORY_IMAGE_PLACEHOLDER), "落盘历史应含图片占位文案");
        const fileText = fs.readFileSync(path.join(historyDir, "native-conversations.json"), "utf8");
        assert.ok(!fileText.includes(IMAGE_URL), "历史文件不应含图片 dataUrl");
        assert.ok(fileText.includes(HISTORY_IMAGE_PLACEHOLDER), "历史文件应含图片占位文案");

        // 第 2 轮：纯文本续问。
        await runNativeTurn("继续", emit, deps, { conversationId: "conv-img" });
        assert.equal(seen.length, 2);
        // (b) 第 2 轮请求里不含第 1 轮的 dataUrl，但含占位文案。
        const secondTurnJson = JSON.stringify(seen[1].body);
        assert.ok(!secondTurnJson.includes(IMAGE_URL), "第 2 轮请求不应重发第 1 轮图片");
        assert.ok(secondTurnJson.includes(HISTORY_IMAGE_PLACEHOLDER), "第 2 轮请求应含图片占位文案");
    } finally {
        server.close();
        fs.rmSync(historyDir, { recursive: true, force: true });
    }
});

test("runNativeTurn defensively strips image data already present in legacy stored history", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startTextModelServer(seen);
    const historyDir = fs.mkdtempSync(path.join(os.tmpdir(), "native-image-legacy-"));
    try {
        const historyStore = new NativeHistoryStore(historyDir);
        // 模拟旧版本落盘的历史：直接经 store.set 写入带 dataUrl 的 user 消息（绕过 runNativeTurn 的落盘剥离）。
        historyStore.set("conv-legacy", [
            { role: "user", content: [{ type: "text", text: "旧图提问" }, { type: "image_url", image_url: { url: IMAGE_URL } }] },
            { role: "assistant", content: "旧回答" },
        ]);
        await runNativeTurn("新一轮提问", () => undefined, {
            historyStore,
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
            costLedgerDir: testCostDir,
        }, { conversationId: "conv-legacy" });
        assert.equal(seen.length, 1);
        const requestJson = JSON.stringify(seen[0].body);
        assert.ok(!requestJson.includes(IMAGE_URL), "旧历史里的 dataUrl 不应再被发给上游");
        assert.ok(requestJson.includes(HISTORY_IMAGE_PLACEHOLDER), "旧历史图片应以占位文案出现在上下文里");
        // 本轮落盘后，存储里的旧 dataUrl 也应被清掉。
        assert.ok(!JSON.stringify(historyStore.getEntry("conv-legacy")).includes(IMAGE_URL));
    } finally {
        server.close();
        fs.rmSync(historyDir, { recursive: true, force: true });
    }
});
