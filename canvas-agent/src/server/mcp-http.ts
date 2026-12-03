import type { Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import type { CanvasAgentConfig } from "../config.js";
import { buildCanvasMcpServer } from "./mcp.js";

/**
 * F5 MCP-over-HTTP 桥：把画布工具面以标准 MCP Streamable HTTP 协议挂在 Canvas Agent 的
 * HTTP 服务上（路由 POST/GET/DELETE /mcp，注册在 http.ts 的 token 中间件之后，鉴权与
 * /api/tools 同一套 x-canvas-agent-token）。用途是 Hermes 的 SSH 远程模式：远程进程经
 * ssh -R 反向隧道回连本机 127.0.0.1 的这个端点（隧道只在远程机绑定 127.0.0.1，公网不可达），
 * 远程回合自此能真实调用 canvas_get_state 等工具——此前远程 mcpServers 指向的是只有
 * /api/tools 自定义 JSON 的基础地址，协议不通、工具面是断的。
 * 传输取无状态模式（sessionIdGenerator 缺省）：每个请求现建一台 McpServer（internal 档位，
 * 与本地 stdio 第一方入口同工具集），请求结束即释放，不在服务端留会话状态；
 * 工具执行仍经 buildCanvasMcpServer 内部的 /api/tools 转发，画布连接与门控口径不变。
 */
export function createCanvasMcpHttpHandler(getConfig: () => CanvasAgentConfig) {
    return async (req: Request, res: Response) => {
        const server = buildCanvasMcpServer(getConfig(), "internal");
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on("close", () => {
            void transport.close().catch(() => {});
            void server.close().catch(() => {});
        });
        try {
            await server.connect(transport);
            await transport.handleRequest(req, res, req.body);
        } catch (error) {
            if (!res.headersSent) {
                res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: error instanceof Error ? error.message : String(error) }, id: null });
            }
        }
    };
}
