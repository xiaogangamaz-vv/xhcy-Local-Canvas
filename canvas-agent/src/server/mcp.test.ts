import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import type { CanvasAgentConfig } from "../config.js";
import { postCanvasAgentTool } from "./mcp.js";

test("postCanvasAgentTool reports a clear error when the local agent is not running", async () => {
    const config: CanvasAgentConfig = { url: "http://127.0.0.1:1", token: "test-token" };
    await assert.rejects(() => postCanvasAgentTool(config, "canvas_get_state", {}), /无法连接本地 Canvas Agent.*服务未启动/);
});

test("postCanvasAgentTool passes through the agent error message", async () => {
    const server = http.createServer((_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: false, error: "当前没有已连接画布" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
        const { port } = server.address() as { port: number };
        const config: CanvasAgentConfig = { url: `http://127.0.0.1:${port}`, token: "test-token" };
        await assert.rejects(() => postCanvasAgentTool(config, "canvas_get_state", {}), /当前没有已连接画布/);
    } finally {
        server.close();
    }
});

test("postCanvasAgentTool returns the agent result on success", async () => {
    const server = http.createServer((_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true, result: { nodes: [] } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
        const { port } = server.address() as { port: number };
        const config: CanvasAgentConfig = { url: `http://127.0.0.1:${port}`, token: "test-token" };
        assert.deepEqual(await postCanvasAgentTool(config, "canvas_get_state", {}), { nodes: [] });
    } finally {
        server.close();
    }
});
