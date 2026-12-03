import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import express from "express";

import type { CanvasAgentConfig } from "../config.js";
import { createCanvasMcpHttpHandler } from "./mcp-http.js";

/**
 * F5 桥的协议级验证（B 级证据：真实 MCP 客户端 ↔ 真实 MCP-over-HTTP 服务端，
 * 工具后端用假 /api/tools 端点代替真实画布会话——桥的转发目标本来就是它）。
 * 场景即 Hermes 远程模式的回连形状：远程端拿着端点 URL + token 头连进来，
 * initialize → tools/list → tools/call canvas_get_state 应拿到画布状态。
 */
test("MCP-over-HTTP 桥：真实 MCP 客户端可列工具并调用 canvas_get_state，转发带 token 头", async (t) => {
    const forwardedAuth: string[] = [];
    const toolBackend = http.createServer((req, res) => {
        forwardedAuth.push(String(req.headers["x-canvas-agent-token"] || ""));
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
            const parsed = JSON.parse(body || "{}") as { name?: string };
            res.setHeader("content-type", "application/json");
            if (parsed.name === "canvas_get_state") {
                res.end(JSON.stringify({ ok: true, result: { projectId: "proj-f5", title: "F5 测试画布", nodes: [], connections: [] } }));
            } else {
                res.end(JSON.stringify({ ok: false, error: `未预期的工具：${parsed.name}` }));
            }
        });
    });
    await new Promise<void>((resolve) => toolBackend.listen(0, "127.0.0.1", resolve));
    t.after(() => toolBackend.close());
    const backendPort = (toolBackend.address() as AddressInfo).port;
    const config: CanvasAgentConfig = { url: `http://127.0.0.1:${backendPort}`, token: "bridge-token" };

    const app = express();
    app.use(express.json({ limit: "30mb" }));
    app.all("/mcp", createCanvasMcpHttpHandler(() => config));
    const bridge = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => bridge.on("listening", resolve));
    t.after(() => bridge.close());
    const bridgePort = (bridge.address() as AddressInfo).port;

    const client = new Client({ name: "f5-test-client", version: "0.0.1" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${bridgePort}/mcp`), { requestInit: { headers: { "x-canvas-agent-token": "bridge-token" } } });
    await client.connect(transport);
    t.after(() => void client.close().catch(() => {}));

    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name);
    assert.ok(names.includes("canvas_get_state"), `工具清单应含 canvas_get_state，实际：${names.slice(0, 5).join(",")}…`);

    const called = await client.callTool({ name: "canvas_get_state", arguments: {} });
    const content = (called.content as Array<{ type: string; text?: string }>)[0];
    assert.equal(content.type, "text");
    const result = JSON.parse(content.text || "{}") as { projectId?: string; title?: string };
    assert.equal(result.projectId, "proj-f5");
    assert.equal(result.title, "F5 测试画布");
    // 工具执行经桥内部转发到 /api/tools 时带上了配置里的 token（与 stdio 入口同一套转发）。
    assert.ok(forwardedAuth.includes("bridge-token"));
});
