import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";

import type { AcpCommandResolution } from "./acp.js";

/**
 * DeepSeek Harness（dsh CLI）的运行时支撑：命令解析、profile bootstrap、每回合 patch overlay 生成。
 * 逐项对齐 ComfyReel 远端 v1.2.0 的 bot/deepseek_harness_runtime.py（本地克隆是 v1.0.2，该文件与
 * 远端有差异——远端多了「从用户其它 profile 的 cordis.patch.yml 收集 llm-pi-ai providers 注入
 * overlay」一段，以远端为准，本文件按远端实现）。
 */

/** macOS 上 DeepSeek Harness 应用包内的 dsh 落点（上游 MAC_APP_COMMAND）。 */
const MAC_APP_COMMAND = "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh";
/** profile bootstrap 的模板 profile 名（上游 TEMPLATE_PROFILE）。 */
export const DSH_TEMPLATE_PROFILE = "acp";
/** profile bootstrap 超时：60 秒（上游 PROFILE_BOOT_TIMEOUT_S）。 */
export const DSH_PROFILE_BOOT_TIMEOUT_MS = 60_000;
const NOT_FOUND_MESSAGE = "未找到 dsh 命令：请在 DeepSeek Harness 应用里使用「Manage dsh Command…」，或运行 npm install -g @deepseek-ai/dsh 安装";

/**
 * patch overlay 里被禁用的内置条目 id（上游 DISABLED_ENTRY_IDS，共 31 个，逐字摘自
 * deepseek_harness_runtime.py）：关掉 dsh 自带的 shell/文件/技能/子代理/工作流/待办/联网/
 * 插件管理/提问/计划模式等面，只留 ACP + 本机画布 MCP 这条路。
 */
export const DSH_DISABLED_ENTRY_IDS = [
    "tool-bash", "tool-pwsh", "tool-jobs", "tool-fs", "tool-fs-search",
    "tool-skill", "skill", "skill-filesystem", "skill-badge",
    "tool-subagent", "tool-subagent-fork", "tool-subagent-control",
    "tool-subagent-list-agents", "subagent", "subagent-spawn-in-process",
    "subagent-fork-in-process", "agent-team", "tool-agent-team",
    "tool-workflow", "workflow-ptc", "ptc-runtime",
    "tool-todo", "tool-goal", "tool-ralph",
    "tool-web", "web-search-deepseek",
    "tool-plugin-manager", "plugin-manager",
    "user-questions", "plan-mode", "agent-instructions",
] as const;

/** 在 PATH 中找可执行文件（win32 按 PATHEXT 试扩展名）；找不到返回 null。 */
function findOnPath(name: string): string | null {
    const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    const exts = process.platform === "win32" ? ["", ...(process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean)] : [""];
    for (const dir of dirs) {
        for (const ext of exts) {
            for (const variant of [ext, ext.toLowerCase()]) {
                const candidate = path.join(dir, name + variant);
                if (fs.existsSync(candidate)) return candidate;
            }
        }
    }
    return null;
}

/** win32 的 .cmd/.bat 垫片改走 cmd.exe 调用（上游 cmd_shim_argv）；其余平台/文件原样。 */
function argvFor(file: string): string[] {
    if (process.platform === "win32" && /\.(cmd|bat)$/i.test(file)) return ["cmd.exe", "/d", "/c", "call", file];
    return [file];
}

/** 解析 dsh 命令（与上游 resolve_command 同序：PATH 的 dsh → macOS 应用包内落点）。 */
export function resolveDshCommand(): AcpCommandResolution {
    const found = findOnPath("dsh");
    if (found) return { argv: argvFor(found), reason: "" };
    if (process.platform === "darwin" && fs.existsSync(MAC_APP_COMMAND)) return { argv: [MAC_APP_COMMAND], reason: "" };
    return { argv: null, reason: NOT_FOUND_MESSAGE };
}

/** profile 目录：$DSH_HOME/profiles/<profile>，DSH_HOME 未设时 ~/.dsh（上游 profile_dir）。 */
export function dshProfileDir(profile: string): string {
    const home = process.env.DSH_HOME;
    const root = home ? expandHome(home) : path.join(os.homedir(), ".dsh");
    return path.join(root, "profiles", profile);
}

function expandHome(value: string): string {
    if (value === "~") return os.homedir();
    if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
    return path.resolve(value);
}

/** 每会话一个工作目录：<home>/chats/<清洗后的会话 id>，不存在则建（上游 chat_cwd）。 */
export function dshChatCwd(homeDir: string, chatId: string): string {
    const safe = (chatId || "default").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "default";
    const dir = path.join(homeDir, "chats", safe);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

/* ---------- patch overlay ---------- */

const PROVIDERS_ENTRY_ID = "llm-pi-ai";

/** 值是否全是纯 JSON 形状（对象键为字符串、叶子为 string/number/boolean/null）；上游 _plain 同口径。 */
function isPlain(value: unknown): boolean {
    if (value !== null && typeof value === "object") {
        if (Array.isArray(value)) return value.every(isPlain);
        return Object.entries(value as Record<string, unknown>).every(([key, item]) => typeof key === "string" && isPlain(item));
    }
    return value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** 从一个 cordis.patch.yml 里读 llm-pi-ai 条目的 providers 配置；读不到/解析失败返回空对象（上游 _providers_in）。 */
function providersInPatch(patchFile: string): Record<string, unknown> {
    let entries: unknown;
    try {
        entries = parseYaml(fs.readFileSync(patchFile, "utf8"));
    } catch {
        return {};
    }
    for (const raw of Array.isArray(entries) ? entries : []) {
        const entry = raw as Record<string, unknown> | null;
        if (!entry || typeof entry !== "object" || entry.id !== PROVIDERS_ENTRY_ID) continue;
        const config = entry.config as Record<string, unknown> | null;
        const providers = config && typeof config === "object" ? config.providers : null;
        return providers && typeof providers === "object" && !Array.isArray(providers) ? (providers as Record<string, unknown>) : {};
    }
    return {};
}

/**
 * 收集用户其它 dsh profile 的自定义 providers（上游 user_providers）：扫 profiles 根下除
 * ownProfile 外各 profile 的 cordis.patch.yml，按文件修改时间升序合并（后者覆盖同名），
 * 只收值全为纯 JSON 形状的 provider 配置。overlay 生成时把它们带上，用户在 dsh 里配的
 * API-key 渠道才能在本回合生效。
 */
export function dshUserProviders(ownProfile: string): Record<string, unknown> {
    const root = path.dirname(dshProfileDir(ownProfile));
    let names: string[];
    try {
        names = fs.readdirSync(root);
    } catch {
        return {};
    }
    const patches = names
        .filter((name) => name !== ownProfile)
        .map((name) => path.join(root, name, "cordis.patch.yml"))
        .filter((file) => fs.existsSync(file))
        .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
    const found: Record<string, unknown> = {};
    for (const patch of patches) {
        for (const [name, config] of Object.entries(providersInPatch(patch))) {
            if (config && typeof config === "object" && !Array.isArray(config) && isPlain(config)) found[name] = config;
        }
    }
    return found;
}

/**
 * 组装一回合的 patch overlay 条目（上游 overlay_entries）：可选的 llm-pi-ai providers 条目在最前，
 * 然后是 permission 预设（<prefix>-mcp-only：danger-full-access 沙箱 + approval never，设为默认），
 * 然后逐个禁用 DSH_DISABLED_ENTRY_IDS，选了模型路由时最后追加 acp 条目钉住 provider/model。
 */
export function dshOverlayEntries(prefix: string, route: [string, string] | null, providers?: Record<string, unknown>): unknown[] {
    const preset = `${prefix}-mcp-only`;
    const entries: unknown[] = [];
    if (providers && Object.keys(providers).length) entries.push({ id: PROVIDERS_ENTRY_ID, config: { providers } });
    entries.push({
        id: "permission",
        config: {
            presets: { [preset]: { sandbox: "danger-full-access", approval: "never" } },
            defaultPreset: preset,
        },
    });
    for (const id of DSH_DISABLED_ENTRY_IDS) entries.push({ id, disabled: true });
    if (route) entries.push({ id: "acp", config: { provider: route[0], model: route[1] } });
    return entries;
}

/**
 * 把本回合 overlay 写进会话 cwd 的 <prefix>-turn-overlay.yml（内容是 JSON——YAML 的子集，
 * 上游同做法），返回文件路径。providers 每次现扫用户 profile（ownProfile 为 <prefix>-acp）。
 */
export function writeDshTurnOverlay(prefix: string, cwd: string, route: [string, string] | null): string {
    const target = path.join(cwd, `${prefix}-turn-overlay.yml`);
    const entries = dshOverlayEntries(prefix, route, dshUserProviders(`${prefix}-${DSH_TEMPLATE_PROFILE}`));
    fs.writeFileSync(target, JSON.stringify(entries, null, 2), "utf8");
    return target;
}

/* ---------- profile bootstrap ---------- */

/**
 * 确保 profile 已生成（上游 ensure_profile）：profile 目录里有 package.json 即视为就绪；
 * 否则跑 `dsh --profile <profile> --from-default-profile acp --dump-config` 生成（60 秒超时，
 * stdout 丢弃、stderr 留作失败详情尾部），跑完再查一次 package.json 判定成败。
 * 返回空串表示就绪，非空为给用户的失败文案。
 */
export function ensureDshProfile(argv: string[], profile: string): Promise<string> {
    if (fs.existsSync(path.join(dshProfileDir(profile), "package.json"))) return Promise.resolve("");
    return new Promise((resolve) => {
        execFile(
            argv[0],
            [...argv.slice(1), "--profile", profile, "--from-default-profile", DSH_TEMPLATE_PROFILE, "--dump-config"],
            {
                timeout: DSH_PROFILE_BOOT_TIMEOUT_MS,
                windowsHide: true,
                maxBuffer: 4 * 1024 * 1024,
                // 与 _cli_common.base_spawn_env 同口径：补 MCP_TOOL_TIMEOUT 默认值（用户已设时尊重）。
                env: { ...process.env, MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT || "600000" },
            },
            (error, _stdout, stderr) => {
                if (fs.existsSync(path.join(dshProfileDir(profile), "package.json"))) {
                    resolve("");
                    return;
                }
                const detail = String(stderr || "").trim().slice(-400) || (error ? error.message : "");
                resolve(`无法创建 DeepSeek Harness 的 ${profile} profile${detail ? `：${detail}` : ""}`);
            },
        );
    });
}
