import fs from "node:fs";
import path from "node:path";

import { CONFIG_DIR } from "../config.js";
import { logger } from "../utils/logger.js";

/**
 * 项目记忆条目：label 在同一项目内标识一类长期事实（如《项目状态》、卖点库、已确认决策）。
 * invalidatedAt 非空表示该条目已被推翻失效——保留在文件里备查，但不参与注入与对外清单。
 */
export type ProjectMemoryEntry = { label: string; content: string; updatedAt: string; invalidatedAt: string | null };

/** 对外（HTTP/工具/注入）可见的条目形态：只含有效条目，不带失效标记字段。 */
export type ProjectMemoryPublicEntry = { label: string; content: string; updatedAt: string };

/** 项目记忆文件格式版本；与历史文件、通信协议版本独立管理，升级时先备份再迁移。 */
export const PROJECT_MEMORY_VERSION = 1;

/** 每个项目最多保留的失效条目数：超出后删最旧的失效条目（有效条目永不因这条上限被删）。 */
export const MAX_INVALIDATED_ENTRIES_PER_PROJECT = 50;

/** 项目记忆注入上下文的字符上限：条目按 label 排序逐条拼入，超出即截断并在末尾注明。 */
export const PROJECT_MEMORY_INJECTION_MAX_CHARS = 8000;

const PROJECT_MEMORY_FILE_NAME = "project-memory.json";

type ProjectMemoryFile = { version: number; projects: Record<string, { entries: ProjectMemoryEntry[] }> };

/**
 * 项目记忆存储：按画布 projectId 分组保存项目级长期事实，落盘到配置目录的 project-memory.json。
 * 存储纪律与 NativeHistoryStore 对齐：临时文件 + rename 原子替换；首次覆盖进程启动时已存在的文件前先备份为 .bak；
 * 文件损坏或版本未知时拒绝覆盖原文件，降级为纯内存模式并置 degraded 标记对外可见。
 */
export class ProjectMemoryStore {
    /** 是否可落盘；文件损坏/版本未知时为 false（纯内存模式）。 */
    readonly persistent: boolean;
    private readonly filePath: string;
    private readonly projects = new Map<string, { entries: ProjectMemoryEntry[] }>();
    private hadFileAtLoad = false;
    private backedUp = false;
    private degradedFlag = false;

    constructor(dir: string) {
        this.filePath = path.join(dir, PROJECT_MEMORY_FILE_NAME);
        this.persistent = this.load();
    }

    /** 是否已降级为纯内存模式（文件损坏/版本未知）；供 diagnostics 如实上报。 */
    get degraded() {
        return this.degradedFlag;
    }

    /** 列出某项目的有效条目（已失效的不返回），按 label 排序，形态与 HTTP/工具返回一致。 */
    listActive(projectId: string): ProjectMemoryPublicEntry[] {
        const project = this.projects.get(projectId);
        if (!project) return [];
        return project.entries
            .filter((entry) => entry.invalidatedAt === null)
            .map((entry) => ({ label: entry.label, content: entry.content, updatedAt: entry.updatedAt }))
            .sort((a, b) => a.label.localeCompare(b.label));
    }

    /** 新增或更新一条有效条目：同 label 已有有效条目时原地更新内容与时间，否则追加新条目（同 label 的失效条目保留备查）。返回更新后的有效条目清单。 */
    upsert(projectId: string, label: string, content: string): ProjectMemoryPublicEntry[] {
        const project = this.projects.get(projectId) ?? { entries: [] };
        const now = new Date().toISOString();
        const active = project.entries.find((entry) => entry.label === label && entry.invalidatedAt === null);
        if (active) {
            active.content = content;
            active.updatedAt = now;
        } else {
            project.entries.push({ label, content, updatedAt: now, invalidatedAt: null });
        }
        this.projects.set(projectId, project);
        this.save();
        return this.listActive(projectId);
    }

    /** 把某 label 的有效条目标记失效：条目保留在文件里备查，但不再出现在有效清单与注入中。没有该条目时只返回现状。返回操作后的有效条目清单。 */
    invalidate(projectId: string, label: string): ProjectMemoryPublicEntry[] {
        const project = this.projects.get(projectId);
        if (!project) return [];
        const active = project.entries.find((entry) => entry.label === label && entry.invalidatedAt === null);
        if (active) {
            active.invalidatedAt = new Date().toISOString();
            this.pruneInvalidated(project);
            this.save();
        }
        return this.listActive(projectId);
    }

    /** 失效条目保留上限：超过 MAX_INVALIDATED_ENTRIES_PER_PROJECT 时按失效时间删最旧的，控制文件体积。 */
    private pruneInvalidated(project: { entries: ProjectMemoryEntry[] }) {
        const invalidated = project.entries.filter((entry) => entry.invalidatedAt !== null);
        if (invalidated.length <= MAX_INVALIDATED_ENTRIES_PER_PROJECT) return;
        const oldestFirst = [...invalidated].sort((a, b) => String(a.invalidatedAt).localeCompare(String(b.invalidatedAt)));
        const drop = new Set(oldestFirst.slice(0, invalidated.length - MAX_INVALIDATED_ENTRIES_PER_PROJECT));
        project.entries = project.entries.filter((entry) => !drop.has(entry));
    }

    /** 启动时加载已有项目记忆文件；文件不存在视为空，损坏/版本未知则降级并拒绝覆盖。 */
    private load() {
        let raw: string;
        try {
            raw = fs.readFileSync(this.filePath, "utf8");
        } catch {
            return true;
        }
        this.hadFileAtLoad = true;
        try {
            const data = JSON.parse(raw) as ProjectMemoryFile;
            if (!data || typeof data !== "object" || data.version !== PROJECT_MEMORY_VERSION || !data.projects || typeof data.projects !== "object") {
                throw new Error("项目记忆文件结构或版本不受支持");
            }
            for (const [projectId, project] of Object.entries(data.projects)) {
                if (!project || !Array.isArray(project.entries)) continue;
                const entries = project.entries.flatMap((entry) => {
                    if (!entry || typeof entry.label !== "string" || !entry.label || typeof entry.content !== "string") return [];
                    return [{ label: entry.label, content: entry.content, updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "", invalidatedAt: typeof entry.invalidatedAt === "string" ? entry.invalidatedAt : null }];
                });
                this.projects.set(projectId, { entries });
            }
            return true;
        } catch (error) {
            logger.warn("项目记忆文件损坏或版本未知，已降级为纯内存模式，原文件不会被覆盖", { file: this.filePath, error });
            this.projects.clear();
            this.degradedFlag = true;
            return false;
        }
    }

    /** 原子落盘：先写临时文件再 rename 替换；覆盖旧文件前先备份一份 .bak。 */
    private save() {
        if (!this.persistent) return;
        try {
            fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
            if (!this.backedUp && this.hadFileAtLoad && fs.existsSync(this.filePath)) {
                fs.copyFileSync(this.filePath, `${this.filePath}.bak`);
                this.backedUp = true;
            }
            const data: ProjectMemoryFile = { version: PROJECT_MEMORY_VERSION, projects: Object.fromEntries(this.projects) };
            const tmpPath = `${this.filePath}.tmp-${process.pid}`;
            fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
            fs.renameSync(tmpPath, this.filePath);
        } catch (error) {
            logger.warn("项目记忆落盘失败，只保留在内存中", { file: this.filePath, error });
        }
    }
}

let defaultStore: ProjectMemoryStore | null = null;

/** 默认项目记忆存储（配置目录）；首次调用时加载已有文件。 */
export function getDefaultProjectMemoryStore() {
    defaultStore ??= new ProjectMemoryStore(CONFIG_DIR);
    return defaultStore;
}

/**
 * 把某项目的有效条目编译成开局注入的一节系统提示：条目按 label 排序（listActive 已排序），逐条以「## label + 正文」拼入；
 * 总长上限 PROJECT_MEMORY_INJECTION_MAX_CHARS 个字符，超出按顺序截断并在末尾注明已截断。
 * 没有有效条目时返回 null（调用方不注入，行为与无项目记忆时一致）。
 */
export function buildProjectMemoryInjection(store: ProjectMemoryStore, projectId: string): string | null {
    const entries = store.listActive(projectId);
    if (!entries.length) return null;
    let text = `项目记忆（项目 id: ${projectId}）：\n以下是这个画布项目的长期记忆，记录了已确认的决策、卖点库、角色设定、风格约束与项目状态。按它继续工作，不要重复向用户确认已记录的事项；记忆需要更新时，调用 project_memory_update 并带上这个 projectId 同步（关键确认、定版、卖点定稿后应立即同步；旧条目被推翻时先用同一工具把它标失效，再写新条目）。`;
    let truncated = false;
    for (const entry of entries) {
        const block = `\n\n## ${entry.label}\n${entry.content}`;
        if (text.length + block.length > PROJECT_MEMORY_INJECTION_MAX_CHARS) {
            truncated = true;
            break;
        }
        text += block;
    }
    if (truncated) text += "\n\n（项目记忆条目较多，已按 label 顺序截断，后面的条目本轮未注入。）";
    return text;
}
