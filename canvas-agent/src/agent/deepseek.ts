import path from "node:path";

import { CONFIG_DIR } from "../config.js";
import { errorMessage, type JsonRecord } from "../utils/value.js";
import { ACP_SESSION_TIMEOUT_MS, AcpProviderBase, AcpTransport, type AcpCommandResolution, type AcpLaunch, type AcpModelOption } from "./acp.js";
import { canvasAgentMcpCommand } from "./codex-client.js";
import { dshChatCwd, ensureDshProfile, resolveDshCommand, writeDshTurnOverlay } from "./deepseek-runtime.js";
import type { TurnRequest } from "./host.js";

/**
 * DeepSeek Harness provider（id "deepseek"，label 用上游叫法 DeepSeek Harness）：经通用 ACP 基类
 * 接 dsh CLI，实现形状对齐 ComfyReel v1.2.0 的 bot/deepseek_harness.py + deepseek_harness_runtime.py
 * （provider 文件本地克隆与远端逐字一致；runtime 文件以远端 v1.2.0 为准）。
 * 与基类默认行为的差异（均为 dsh 的个性，逐项对应上游）：
 * - 启动前两件个性活：①profile bootstrap——专用 profile「xhcy-canvas-acp」未生成时先跑
 *   `dsh --profile … --from-default-profile acp --dump-config` 生成（见 deepseek-runtime.ts）；
 *   ②per-turn patch overlay——每回合在会话 cwd 写一份 <prefix>-turn-overlay.yml（禁用 31 个
 *   dsh 内置条目 + permission 预设 + 可选的模型路由钉死），启动参数带 --profile/--patch；
 * - 工作目录按会话分：~/.xhcy-canvas/deepseek-harness-home/chats/<会话 id>（上游 home_dir 对应
 *   app_path("bot-home-deepseek-harness")，chat_cwd 同口径）；可用 XHCY_DEEPSEEK_HOME 覆盖（测试用）；
 * - 模型目录不在 models 字段，而在 configOptions 里 id="model" 的条目，options 可带一层
 *   group 分组嵌套；回合中 config_option_update 通知会刷新目录；
 * - 模型值是 JSON 字符串 "[provider, model]"：面板保存的值经 parseModelValue 解析后钉进
 *   overlay 的 acp 条目；选模型走 session/set_config_option（configId="model"）且每回合必发；
 *   没指定模型时默认选 group 为 "deepseek-account" 的第一项（账号模型），目录里没有账号模型
 *   或保存的模型已下架都如实报错，不静默换模型。
 * MCP 注入与基类一致：session/new 的 mcpServers 参数（stdio 形状指向本机 Canvas Agent）。
 */

const MCP_SERVER_NAME = "xhcy-canvas";
/** dsh 账号模型的分组名（上游 ACCOUNT_ROUTE）：未指定模型时的默认选择。 */
const ACCOUNT_ROUTE = "deepseek-account";
/** 本 provider 的 dsh profile 名：<MCP 名>-acp（上游 profile 属性同构）。 */
export const DSH_PROFILE_NAME = `${MCP_SERVER_NAME}-acp`;
const MODEL_GONE_MESSAGE = "之前保存的 DeepSeek Harness 模型已不再提供，请重新选择模型";
const NO_ACCOUNT_MODEL_MESSAGE = "没有可用的 DeepSeek 账号模型：请先登录 DeepSeek Harness 应用，或在模型菜单里选择一个 API-key 模型";

/** DeepSeek 专属 home 目录（会话工作目录的根）。 */
export function deepseekHomeDir(): string {
    return process.env.XHCY_DEEPSEEK_HOME || path.join(CONFIG_DIR, "deepseek-harness-home");
}

/** 解析模型值：合法形状是 JSON 的二元字符串数组 [provider, model]，其余返回 null（上游 parse_model_value）。 */
export function parseModelValue(value: string): [string, string] | null {
    try {
        const parsed = JSON.parse(value || "") as unknown;
        if (Array.isArray(parsed) && parsed.length === 2 && parsed.every((part) => typeof part === "string" && part)) return [parsed[0] as string, parsed[1] as string];
    } catch {
        // 不是 JSON 即非法模型值，落到下方返回 null。
    }
    return null;
}

/** 从 configOptions 的 model 条目提取模型目录：带 group 的条目展开其 options 子数组，group 取条目分组名（上游 model_options_from）。 */
export function deepseekModelOptionsFrom(configOptions: unknown): AcpModelOption[] {
    const entry = (Array.isArray(configOptions) ? configOptions : []).find((raw) => raw !== null && typeof raw === "object" && (raw as JsonRecord).id === "model") as JsonRecord | undefined;
    const rows: AcpModelOption[] = [];
    for (const raw of Array.isArray(entry?.options) ? (entry.options as unknown[]) : []) {
        const item = raw as JsonRecord;
        const nested = "group" in item ? item.options : [item];
        for (const rawOption of Array.isArray(nested) ? nested : []) {
            const option = rawOption as JsonRecord | null;
            if (option && option.value) rows.push({ value: String(option.value), label: String(option.name || option.value), group: String(item.group || "") });
        }
    }
    return rows;
}

/**
 * 定本回合要用的模型（上游 _target_model）：保存值非法或已不在目录里 → 已下架错误；
 * 未指定时取账号分组的第一项，目录里没有账号模型 → 无账号模型错误。
 */
export function deepseekTargetModel(catalog: AcpModelOption[], saved: string): { value: string; error: string } {
    const values = catalog.map((row) => row.value);
    if (saved) {
        if (parseModelValue(saved) === null || (values.length > 0 && !values.includes(saved))) return { value: "", error: MODEL_GONE_MESSAGE };
        return { value: saved, error: "" };
    }
    for (const row of catalog) {
        if (row.group === ACCOUNT_ROUTE) return { value: row.value, error: "" };
    }
    return { value: "", error: NO_ACCOUNT_MODEL_MESSAGE };
}

/** DeepSeek Harness 运行时：ACP 子进程 + 上述变体钩子；回合执行与事件归一全在 AcpProviderBase。 */
export class DeepSeekProvider extends AcpProviderBase {
    readonly id = "deepseek";
    readonly label = "DeepSeek Harness";
    protected override stopReasonErrors: Record<string, string> = {
        max_tokens: "DeepSeek Harness 在本轮输出上限处停止",
        refusal: "DeepSeek Harness 拒绝继续本轮",
        max_turn_requests: "DeepSeek Harness 已达到本轮最大模型请求数",
    };
    /** 最近一次会话/更新给出的模型目录镜像（selectModel 在 opened 不带目录时兜底；上游 self._catalog 同位）。 */
    private mirrorCatalog: AcpModelOption[] = [];

    protected override resolveCommand(): AcpCommandResolution {
        return resolveDshCommand();
    }

    protected override async launch(turn: TurnRequest, argv: string[]): Promise<{ launch: AcpLaunch } | { launch: null; error: string }> {
        const profileError = await ensureDshProfile(argv, DSH_PROFILE_NAME);
        if (profileError) return { launch: null, error: profileError };
        let cwd: string;
        let overlay: string;
        try {
            cwd = dshChatCwd(deepseekHomeDir(), String(turn.conversationId || ""));
            overlay = writeDshTurnOverlay(MCP_SERVER_NAME, cwd, parseModelValue(String(turn.model || "")));
        } catch (error) {
            return { launch: null, error: `DeepSeek Harness 回合准备失败：${errorMessage(error)}` };
        }
        const mcp = canvasAgentMcpCommand();
        return {
            launch: {
                argv: [...argv, "--profile", DSH_PROFILE_NAME, "--patch", overlay],
                cwd,
                sessionCwd: cwd,
                // 与 _cli_common.base_spawn_env 同口径：补 MCP_TOOL_TIMEOUT 默认值（用户已设时尊重）。
                env: { ...process.env, MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT || "600000" },
                mcpServers: [{ name: MCP_SERVER_NAME, command: mcp.command, args: mcp.args, env: [] }],
            },
        };
    }

    protected override catalogFrom(opened: JsonRecord): AcpModelOption[] {
        const rows = deepseekModelOptionsFrom(opened.configOptions);
        if (rows.length) this.mirrorCatalog = rows;
        return rows;
    }

    /** 回合中目录变化走 config_option_update 通知：刷新镜像（上游 _on_extra_update）。 */
    protected override onExtraUpdate(update: JsonRecord): void {
        if (String(update.sessionUpdate || "") !== "config_option_update") return;
        const rows = deepseekModelOptionsFrom(update.configOptions);
        if (rows.length) this.mirrorCatalog = rows;
    }

    /** 选模型每回合必发 session/set_config_option（上游 _select_model）：目标由 deepseekTargetModel 按保存值/账号默认定。 */
    protected override async selectModel(transport: AcpTransport, sessionId: string, turn: TurnRequest, opened: JsonRecord): Promise<string> {
        const rows = deepseekModelOptionsFrom(opened.configOptions);
        const target = deepseekTargetModel(rows.length ? rows : this.mirrorCatalog, String(turn.model || ""));
        if (target.error) return target.error;
        try {
            await transport.request("session/set_config_option", { sessionId, configId: "model", value: target.value }, { timeoutMs: ACP_SESSION_TIMEOUT_MS });
            return "";
        } catch (error) {
            return `DeepSeek Harness 切换模型失败：${errorMessage(error)}`;
        }
    }
}

/** 注册表里的 DeepSeek Harness 单例。 */
export const deepseekProvider = new DeepSeekProvider();

/** 中断正在运行的 DeepSeek Harness 回合（HTTP 中断入口用，与 interruptOpencodeTurn 同口径）。 */
export function interruptDeepseekTurn(conversationId?: string) {
    return deepseekProvider.interruptTurn(conversationId);
}
