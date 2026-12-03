import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { toolDescriptions, toolInputSchemas, type ToolName } from "../canvas/schemas.js";
import { externalGenerationRefusal, toolsForProfile, type McpProfile } from "../canvas/tool-catalog.js";
import { AGENT_PROMPT, loadConfig, type CanvasAgentConfig, VERSION } from "../config.js";

type CanvasAgentToolResponse = { ok?: boolean; result?: unknown; error?: string };

/** 给外部 MCP 客户端的短 instructions：只讲通道纪律，不带第一方的技能流程（那是 AGENT_PROMPT 的内容）。 */
export const EXTERNAL_MCP_INSTRUCTIONS = [
    "你正在通过 MCP 操作用户的 XHCY Canvas 画布。",
    "- 开始前先调用 canvas_get_state 读取当前画布，按返回的实际节点与连线行动，不要凭猜测操作。",
    "- 所有工具都由用户已打开的画布网页执行；画布网页没有打开或未连接时，工具会报「当前没有已连接画布」，请把这个情况如实告诉用户，不要反复重试同一个调用。",
    "- 回复用户时用节点的标题称呼节点，用用户的话说明你做了什么，不要报工具名和内部字段。",
    "- 生成类工具（生成文本/图片/视频/音频、工作台生成、运行生成节点）受『外部客户端可生成』开关管控；被拒绝时把文案中的开启路径转述给用户，等用户开启后再重新调用，不要换其他方式绕过生成。",
].join("\n");

/**
 * 解析 MCP 运行档位：命令行 --profile=internal|external 优先，其次环境变量 XHCY_MCP_PROFILE，
 * 都没有或值不合法时默认 internal，保证存量第一方拉起方式（不带任何标记）行为与此前一致。
 */
export function resolveMcpProfile(argv: string[] = process.argv, env: NodeJS.ProcessEnv = process.env): McpProfile {
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const value = arg.startsWith("--profile=") ? arg.slice("--profile=".length) : arg === "--profile" ? argv[i + 1] : undefined;
        if (value === "external" || value === "internal") return value;
        if (value !== undefined) break;
    }
    return env.XHCY_MCP_PROFILE === "external" ? "external" : "internal";
}

/** 组装一个 Canvas MCP Server（工具注册与档位门控都在这一处）：stdio 入口与 HTTP 桥（mcp-http.ts）共用，保证两个传输面工具集与口径恒等。 */
export function buildCanvasMcpServer(config: CanvasAgentConfig, profile: McpProfile) {
    const server = new McpServer({ name: "canvas-agent", version: VERSION }, { instructions: profile === "external" ? EXTERNAL_MCP_INSTRUCTIONS : AGENT_PROMPT });
    toolsForProfile(profile).forEach((name) => registerCanvasTool(server, config, name, profile));
    return server;
}

/** 启动通过标准输入输出通信的 MCP 服务。 */
export async function startMcpServer() {
    const config = loadConfig(true);
    const server = buildCanvasMcpServer(config, resolveMcpProfile());
    await server.connect(new StdioServerTransport());
}

/** 向 MCP Server 注册单个 Canvas Agent 工具。 */
function registerCanvasTool(server: McpServer, config: CanvasAgentConfig, name: ToolName, profile: McpProfile) {
    const schema = toolInputSchemas[name];
    server.registerTool(name, { description: toolDescriptions[name], inputSchema: schema.shape }, async (input: unknown) => {
        // 外部生成门控只做在 stdio 档位层：每次调用现读配置，面板改开关不用重启 MCP 进程。
        const refusal = externalGenerationRefusal(name, profile, loadConfig().externalGeneration === true);
        if (refusal) return { content: [{ type: "text" as const, text: refusal }], isError: true };
        const result = await postCanvasAgentTool(config, name, schema.parse(input));
        return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
    });
}

/** 本地 HTTP 转发的超时上限：ask_user 最长要等用户应答 540 秒，上限取 600 秒留出余量（画布类工具在服务端另有 30 秒回执超时，不受影响）。 */
const TOOL_FORWARD_TIMEOUT_MS = 600_000;

/** 将 MCP 工具调用转发到本地 Canvas Agent HTTP 服务。 */
export async function postCanvasAgentTool(config: CanvasAgentConfig, name: ToolName, input: unknown) {
    let res: Response;
    try {
        res = await fetch(`${config.url}/api/tools`, { method: "POST", headers: { "content-type": "application/json", "x-canvas-agent-token": config.token }, body: JSON.stringify({ name, input }), signal: AbortSignal.timeout(TOOL_FORWARD_TIMEOUT_MS) });
    } catch {
        throw new Error(`无法连接本地 Canvas Agent（${config.url}）：服务未启动或已退出。请先启动 Canvas Agent（运行 npx -y @xhcy/canvas-agent@latest，或在本仓库 canvas-agent 目录运行 node dist/index.js），并确认画布网页已连接后再重试。`);
    }
    const body = (await res.json().catch(() => null)) as CanvasAgentToolResponse | null;
    if (!body?.ok) throw new Error(body?.error || `Canvas Agent 工具调用失败（HTTP ${res.status}），请确认 Canvas Agent 版本与画布网页一致后重试。`);
    return body.result;
}
