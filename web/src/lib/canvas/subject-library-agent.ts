/**
 * Agent 主体库写入（M3b）：subjects_save op 的执行层。主体库的事实源是网页本地存储
 * （subject-library 的 localForage 单 key + 信封 v1 + 损坏整份拒写），画布节点分发管不到它，
 * 所以面板在调用 applyAgentOps 的那一层把 subjects_save 从 ops 里摘出来走这里：
 * load → 按 name+kind 查（有则更新、无则新建）→ save，全程复用 subject-library 的同一套
 * 写函数与校验，不另立第二份存储口径。锁定图只存引用：入参里出现 data: 开头的图片字节
 * 一律拒绝（canvas-agent 的 zod schema 已先拦一道，这里是回执层的兜底）。
 */

import {
    createSubject,
    findSubject,
    loadSubjectLibrary,
    saveSubjectLibrary,
    updateSubject,
    SUBJECT_KINDS,
    type Subject,
    type SubjectKind,
    type SubjectLibraryLoad,
    type SubjectLockImage,
    type SubjectProfile,
} from "./subject-library";

/** 主体库被 Agent 写入后广播的事件名：主体库面板监听它重新 load 对齐本地状态。 */
export const SUBJECTS_CHANGED_EVENT = "canvas-subjects-changed";

/** subjects_save 的入参（与 canvas-agent op / canvas_subjects_save 工具同形状）。 */
export type SubjectSaveInput = {
    name: string;
    kind?: SubjectKind;
    themeId?: string;
    folder?: string;
    profile?: Partial<SubjectProfile>;
    lockImages?: SubjectLockImage[];
    tags?: string[];
};

export type SubjectSaveOutcome = { subject: Subject; action: "created" | "updated" };

export type SubjectSaveDeps = {
    loadLibrary?: () => Promise<SubjectLibraryLoad>;
    saveLibrary?: (subjects: Subject[]) => Promise<void>;
    /** 测试注入：固定新建主体的 id 与时间戳；缺省走 createSubject 默认（nanoid / 当前时间）。 */
    id?: string;
    now?: string;
};

const DATA_URL_MESSAGE = "主体锁定图只存引用（assetId / storageKey），不接受 data: 开头的图片字节；请先把图片落成画布节点或素材，再传它的引用";

/** 纯校验：合法返回 null，违规返回一句可读原因（面板据此逐条记回执失败，不执行、不落盘）。 */
export function validateSubjectSaveInput(input: unknown): string | null {
    if (!input || typeof input !== "object" || Array.isArray(input)) return "subjects_save 参数不是对象";
    const data = input as Record<string, unknown>;
    if (typeof data.name !== "string" || !data.name.trim()) return "subjects_save 缺少主体名称 name";
    if (data.kind !== undefined && !SUBJECT_KINDS.includes(data.kind as SubjectKind)) return `subjects_save 的 kind 不合法：${String(data.kind)}（仅 character / scene / prop / other）`;
    if (data.themeId !== undefined && typeof data.themeId !== "string") return "subjects_save 的 themeId 必须是字符串";
    if (data.folder !== undefined && typeof data.folder !== "string") return "subjects_save 的 folder 必须是字符串（嵌套路径，如 电商/模特）";
    if (data.profile !== undefined) {
        if (!data.profile || typeof data.profile !== "object" || Array.isArray(data.profile)) return "subjects_save 的 profile 必须是对象";
        for (const field of ["appearance", "outfit", "personality"] as const) {
            const value = (data.profile as Record<string, unknown>)[field];
            if (value !== undefined && typeof value !== "string") return `subjects_save 的 profile.${field} 必须是字符串`;
        }
    }
    if (data.tags !== undefined && (!Array.isArray(data.tags) || data.tags.some((tag) => typeof tag !== "string"))) return "subjects_save 的 tags 必须是字符串数组";
    if (data.lockImages !== undefined) {
        if (!Array.isArray(data.lockImages)) return "subjects_save 的 lockImages 必须是数组";
        for (let index = 0; index < data.lockImages.length; index++) {
            const item: unknown = data.lockImages[index];
            if (!item || typeof item !== "object" || Array.isArray(item)) return `subjects_save 的 lockImages 第 ${index + 1} 张不是对象`;
            const image = item as Record<string, unknown>;
            for (const field of ["assetId", "storageKey", "url", "role", "note"] as const) {
                const value = image[field];
                if (value !== undefined && typeof value !== "string") return `subjects_save 的 lockImages 第 ${index + 1} 张的 ${field} 必须是字符串`;
                if (typeof value === "string" && value.startsWith("data:")) return DATA_URL_MESSAGE;
            }
            if (!image.assetId && !image.storageKey) return `subjects_save 的 lockImages 第 ${index + 1} 张缺少引用：需要 assetId 或 storageKey（只存引用不存图片字节）`;
        }
    }
    return null;
}

/**
 * 执行一次主体存档：按 name + kind 查已有条目——命中则更新（未传的字段保留原值，
 * profile 按段合并），未命中则新建并插到库首。存储已损坏时抛错拒写，绝不覆盖原文。
 */
export async function executeSubjectSave(input: SubjectSaveInput, deps: SubjectSaveDeps = {}): Promise<SubjectSaveOutcome> {
    const invalid = validateSubjectSaveInput(input);
    if (invalid) throw new Error(invalid);
    const loaded = await (deps.loadLibrary ?? loadSubjectLibrary)();
    if (loaded.corrupt) throw new Error("主体库存储已损坏或版本不受支持，拒绝写入，原文未做任何修改");
    const save = deps.saveLibrary ?? saveSubjectLibrary;
    const name = input.name.trim();
    const kind = input.kind && SUBJECT_KINDS.includes(input.kind) ? input.kind : "character";
    const existing = loaded.subjects.find((subject) => subject.name === name && subject.kind === kind);
    if (existing) {
        const profile = input.profile
            ? {
                  appearance: input.profile.appearance ?? existing.profile.appearance,
                  outfit: input.profile.outfit ?? existing.profile.outfit,
                  personality: input.profile.personality ?? existing.profile.personality,
              }
            : existing.profile;
        const next = updateSubject(
            loaded.subjects,
            existing.id,
            {
                name,
                kind,
                themeId: input.themeId !== undefined ? input.themeId : existing.themeId,
                folder: input.folder !== undefined ? input.folder : existing.folder,
                profile,
                lockImages: input.lockImages !== undefined ? input.lockImages : existing.lockImages,
                tags: input.tags !== undefined ? input.tags : existing.tags,
            },
            deps.now,
        );
        await save(next);
        const subject = findSubject(next, existing.id);
        if (!subject) throw new Error("主体存档更新后回读不到该条目");
        return { subject, action: "updated" };
    }
    const subject = createSubject(
        { name, kind, themeId: input.themeId, folder: input.folder, profile: input.profile, lockImages: input.lockImages, tags: input.tags },
        { id: deps.id, now: deps.now },
    );
    await save([subject, ...loaded.subjects]);
    return { subject, action: "created" };
}

export type SubjectSaveOpEntry = { index: number; input: SubjectSaveInput };

export type SubjectOpsOutcome = {
    applied: number;
    failed: Array<{ index: number; type: string; error: string }>;
    subjects: Array<{ id: string; name: string; kind: SubjectKind; action: "created" | "updated" }>;
};

/** 批量执行 subjects_save（逐条串行：每条都重新 load，批内同名条目的后一条会更新前一条）。单条失败不拖垮整批，逐条如实记账。 */
export async function executeSubjectSaveOps(entries: SubjectSaveOpEntry[], deps: SubjectSaveDeps = {}): Promise<SubjectOpsOutcome> {
    const outcome: SubjectOpsOutcome = { applied: 0, failed: [], subjects: [] };
    for (const entry of entries) {
        try {
            const { subject, action } = await executeSubjectSave(entry.input, deps);
            outcome.applied += 1;
            outcome.subjects.push({ id: subject.id, name: subject.name, kind: subject.kind, action });
        } catch (error) {
            outcome.failed.push({ index: entry.index, type: "subjects_save", error: error instanceof Error ? error.message : String(error) });
        }
    }
    return outcome;
}

export type SubjectSummary = { id: string; name: string; kind: SubjectKind; themeId?: string; folder?: string; lockImageCount: number };

/** canvas_subjects_list 的回答：只给条目元信息与锁定图数量，不含任何图片字节。存储损坏时抛错（原文不读不写）。 */
export async function listSubjectSummaries(deps: { loadLibrary?: () => Promise<SubjectLibraryLoad> } = {}): Promise<{ subjects: SubjectSummary[] }> {
    const loaded = await (deps.loadLibrary ?? loadSubjectLibrary)();
    if (loaded.corrupt) throw new Error("主体库存储已损坏或版本不受支持，无法读取，原文未做任何修改");
    return {
        subjects: loaded.subjects.map((subject) => ({
            id: subject.id,
            name: subject.name,
            kind: subject.kind,
            ...(subject.themeId ? { themeId: subject.themeId } : {}),
            ...(subject.folder ? { folder: subject.folder } : {}),
            lockImageCount: subject.lockImages.length,
        })),
    };
}

/** 广播主体库已变更（Agent 写入后调用）：主体库面板监听后重新 load 对齐。无 window 环境（如测试）返回 false 不报错。 */
export function notifySubjectsChanged(target?: { dispatchEvent: (event: Event) => boolean }): boolean {
    const resolved = target ?? (typeof window !== "undefined" ? window : undefined);
    if (!resolved) return false;
    resolved.dispatchEvent(new CustomEvent(SUBJECTS_CHANGED_EVENT));
    return true;
}
