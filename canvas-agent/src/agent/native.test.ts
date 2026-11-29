import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";

import { runNativeTurn } from "./native.js";

type SeenRequest = { authorization?: string; body: { stream?: boolean; tools?: unknown[]; messages: Array<{ role: string; content?: unknown }> } };

/** 启动一个假的 OpenAI 兼容服务：首轮返回工具调用，次轮返回最终文本。 */
function startFakeModelServer(seen: SeenRequest[]) {
    const server: Server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
            const body = JSON.parse(raw);
            seen.push({ authorization: req.headers.authorization, body });
            res.writeHead(200, { "content-type": "text/event-stream" });
            const hasToolResult = body.messages.some((message: { role: string }) => message.role === "tool");
            if (!hasToolResult) {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "canvas_get_state", arguments: "{}" } }] } }] })}\n\n`);
                res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
                return;
            }
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "画布已读取" } }] })}\n\n`);
            res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "，任务完成" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
        });
    });
    return new Promise<{ server: Server; baseUrl: string }>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}` });
        });
    });
}

test("runNativeTurn executes tool calls and streams the final reply", async () => {
    const seen: SeenRequest[] = [];
    const { server, baseUrl } = await startFakeModelServer(seen);
    try {
        const toolCalls: Array<{ name: unknown; input: unknown }> = [];
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("看看画布上有什么", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async (name, input) => {
                toolCalls.push({ name, input });
                return { nodes: [] };
            },
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
        });

        assert.equal(toolCalls.length, 1);
        assert.equal(toolCalls[0].name, "canvas_get_state");
        assert.equal(seen.length, 2);
        assert.equal(seen[0].authorization, "Bearer test-key");
        assert.equal(seen[0].body.stream, true);
        assert.equal(seen[0].body.tools?.length, 34);
        const toolMessage = seen[1].body.messages.find((message) => message.role === "tool");
        assert.equal(toolMessage?.content, JSON.stringify({ nodes: [] }));

        const agentEvents = events.filter((event) => event.type === "agent_event").map((event) => event.payload);
        const deltas = agentEvents.filter((event) => event.type === "item.updated").map((event) => (event.item as { delta?: string }).delta || "");
        assert.equal(deltas.join(""), "画布已读取，任务完成");
        const completed = agentEvents.find((event) => event.type === "item.completed" && (event.item as { type?: string }).type === "agent_message");
        assert.equal((completed?.item as { text?: string }).text, "画布已读取，任务完成");
        const toolCompleted = agentEvents.find((event) => event.type === "item.completed" && (event.item as { type?: string }).type === "mcp_tool_call");
        assert.equal((toolCompleted?.item as { tool?: string }).tool, "canvas_get_state");
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 0 } });
        assert.equal(events.some((event) => event.type === "agent_error"), false);
    } finally {
        server.close();
    }
});

test("runNativeTurn reports model errors via agent_error", async () => {
    const server = createServer((_req, res) => {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "boom" } }));
    });
    const baseUrl = await new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
    try {
        const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
        await runNativeTurn("你好", (type, payload) => events.push({ type, payload: payload as Record<string, unknown> }), {
            callTool: async () => ({}),
            modelConfig: { baseUrl, apiKey: "test-key", model: "test-model" },
        });
        const error = events.find((event) => event.type === "agent_error");
        assert.match(String(error?.payload.message || ""), /HTTP 500/);
        assert.deepEqual(events.at(-1), { type: "agent_done", payload: { agent: "native", code: 1 } });
    } finally {
        server.close();
    }
});
