import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PORT = 17371;
export const CONFIG_DIR = path.join(os.homedir(), ".xhcy-canvas");
export const CONFIG_FILE = path.join(CONFIG_DIR, "canvas-agent.json");
export const VERSION = readPackageVersion();
export const AGENT_PROMPT = fs.readFileSync(new URL("../agent-instructions.md", import.meta.url), "utf8");
const initializedWorkspaces = new Set<string>();

export type SiteWorkspaceConfig = { workspacePath: string; activeThreadId?: string; pinnedThreadIds?: string[] };
/** Hermes 运行时可选配置：sshHost 非空时走 SSH 远程模式（经 ssh 在远程机跑 hermes，并用 -R 反向隧道带回本机端点）；sshUser 在 sshHost 未含 user@ 时拼到前面；profile 为远程/本地共用的 Hermes profile 名。三项都缺省即本地模式。 */
export type HermesConfig = { sshHost?: string; sshUser?: string; profile?: string };
/** externalGeneration：是否允许外部 MCP 客户端（external 档位）调用生成类工具；缺省 false，第一方通道不受影响。 */
/** canvasGuard：AG-2 画布一致性守卫开关；缺省开启，只有显式 false 才关闭（测试与紧急通道用）。 */
export type CanvasAgentConfig = { url: string; token: string; origins?: string[]; workspace?: SiteWorkspaceConfig; externalGeneration?: boolean; hermes?: HermesConfig; canvasGuard?: boolean };

/** 读取本地 Canvas Agent 配置，不存在时生成默认配置。externalGeneration 归一为布尔：只有显式 true 才开启。 */
export function loadConfig(create = false): CanvasAgentConfig {
    try {
        const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) as CanvasAgentConfig;
        return { ...parsed, externalGeneration: parsed.externalGeneration === true, canvasGuard: parsed.canvasGuard !== false };
    } catch {
        const config: CanvasAgentConfig = { url: `http://127.0.0.1:${Number(process.env.PORT) || DEFAULT_PORT}`, token: crypto.randomBytes(18).toString("hex"), externalGeneration: false };
        if (create) saveConfig(config);
        return config;
    }
}

/** 将 Canvas Agent 配置写入用户配置目录。 */
export function saveConfig(config: CanvasAgentConfig) {
    writeConfigFile(CONFIG_DIR, CONFIG_FILE, config);
}

/** 写入配置并强制目录 0700、文件 0600，包括纠正已有宽松权限。 */
export function writeConfigFile(dir: string, file: string, config: CanvasAgentConfig) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });
    fs.chmodSync(dir, 0o700);
    fs.chmodSync(file, 0o600);
}

/** 确保站点级 Codex 工作空间存在并已初始化。 */
export function ensureSiteWorkspace(config: CanvasAgentConfig) {
    const current = config.workspace;
    if (current?.workspacePath) {
        const workspacePath = resolveWorkspacePath(current.workspacePath);
        initializeWorkspace(workspacePath);
        return { ...current, workspacePath };
    }
    const workspacePath = path.join(CONFIG_DIR, "codex-workspaces", "site");
    config.workspace = { workspacePath };
    initializeWorkspace(workspacePath);
    saveConfig(config);
    return { workspacePath };
}

/** 更新站点级 Codex 工作空间配置。 */
export function updateSiteWorkspace(config: CanvasAgentConfig, patch: Partial<SiteWorkspaceConfig>) {
    const current = ensureSiteWorkspace(config);
    const workspacePath = patch.workspacePath ? resolveWorkspacePath(patch.workspacePath) : current.workspacePath;
    const next = { ...current, ...patch, workspacePath };
    config.workspace = { workspacePath: next.workspacePath, activeThreadId: next.activeThreadId, pinnedThreadIds: next.pinnedThreadIds };
    initializeWorkspace(workspacePath);
    saveConfig(config);
    return config.workspace;
}

/** 创建工作空间目录并写入默认 AGENTS.md。 */
function initializeWorkspace(workspacePath: string) {
    if (initializedWorkspaces.has(workspacePath)) return;
    fs.mkdirSync(workspacePath, { recursive: true });
    const instructionsFile = path.join(workspacePath, "AGENTS.md");
    const current = fs.existsSync(instructionsFile) ? fs.readFileSync(instructionsFile, "utf8") : "";
    if (!current || current.startsWith("# XHCY Canvas Agent")) fs.writeFileSync(instructionsFile, AGENT_PROMPT);
    seedBundledSkills(workspacePath);
    seedBundledTeams(workspacePath);
    initializedWorkspaces.add(workspacePath);
}

/**
 * 把随包发布的内置技能（如电商视觉）种进工作区的 .agents/skills。
 * 完整副本（已有 SKILL.md）不覆盖，保留用户在面板里改过的内容；
 * 目录缺失或残缺（没有 SKILL.md）时补种修复，避免残缺目录让技能永远加载不到。
 * bundledDir 可注入以便测试；默认读包内的 bundled-skills 目录。
 */
export function seedBundledSkills(workspacePath: string, bundledDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bundled-skills")) {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(bundledDir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const source = path.join(bundledDir, entry.name);
        if (!fs.existsSync(path.join(source, "SKILL.md"))) continue;
        const target = path.join(workspacePath, ".agents", "skills", entry.name);
        if (fs.existsSync(path.join(target, "SKILL.md"))) continue;
        fs.cpSync(source, target, { recursive: true, force: true });
    }
}

/**
 * 把随包发布的团队包（M3e，如分镜团队）种进工作区的 .agents/teams，纪律与 seedBundledSkills 相同：
 * 完整副本（已有 TEAM.md）不覆盖；目录缺失或残缺（没有 TEAM.md）时补种修复。
 * bundledDir 可注入以便测试；默认读包内的 bundled-teams 目录。
 */
export function seedBundledTeams(workspacePath: string, bundledDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bundled-teams")) {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(bundledDir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const source = path.join(bundledDir, entry.name);
        if (!fs.existsSync(path.join(source, "TEAM.md"))) continue;
        const target = path.join(workspacePath, ".agents", "teams", entry.name);
        if (fs.existsSync(path.join(target, "TEAM.md"))) continue;
        fs.cpSync(source, target, { recursive: true, force: true });
    }
}

/** 将用户输入的工作空间路径解析为绝对路径。 */
function resolveWorkspacePath(value: string) {
    if (value === "~") return os.homedir();
    if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
    return path.resolve(value);
}

/** 从当前包信息中读取 Canvas Agent 版本号。 */
function readPackageVersion() {
    try {
        const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string };
        return pkg.version || "0.0.0";
    } catch {
        return "0.0.0";
    }
}
