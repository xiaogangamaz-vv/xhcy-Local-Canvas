/**
 * 主体库（D1）：在资产体系之上加的角色/主体维度，独立于单个画布项目存储，跨项目复用。
 * 主体只引用资产/存储键，不复制图片字节：锁定图组里存的是图片资产的 id 与 storageKey，
 * 字节仍归资产库与媒体存储管。落盘格式带 version 字段，损坏或未知版本整份拒绝（返回 corrupt 标记），
 * 不静默裁剪、不覆盖原文——与 storyboard-mirror 的存储纪律一致。
 * 借 ComfyReel library 的 Subject 组织（独立列表 + kind/tags/多视图图组），字段按我们的资产口径收敛。
 */

import { nanoid } from "nanoid";

import { localForageStorage } from "@/lib/localforage-storage";

import { buildSceneSubjectDraft, getSceneTheme, listSceneThemes, type SceneTheme } from "./scene-themes";

export const SUBJECT_LIBRARY_STORAGE_KEY = "xhcy-canvas:subject_library";
export const SUBJECT_LIBRARY_VERSION = 1;

export type SubjectKind = "character" | "scene" | "prop" | "other";
export const SUBJECT_KINDS: readonly SubjectKind[] = ["character", "scene", "prop", "other"];

/** 一张锁定图：只存引用（资产 id / 媒体存储键）与可选的展示地址快照，不存图片字节。 */
export type SubjectLockImage = {
    assetId?: string;
    storageKey?: string;
    /** 展示用地址快照（资产的 dataUrl/url）；消费方应优先按 storageKey 重新解析，缺省也可。 */
    url?: string;
    /** 视图角色（自由文本，如 正面 / 背面 / 面部特写 / 三视图）。 */
    role?: string;
    note?: string;
};

/** 设定文本：外观 / 服装 / 性格要点，分开存便于拼提示词时按需取用。 */
export type SubjectProfile = {
    appearance: string;
    outfit: string;
    personality: string;
};

export type Subject = {
    id: string;
    name: string;
    kind: SubjectKind;
    /**
     * 场景主题来源标记（scene-themes 的主题 id），仅「从主题新建场景」写入，手工新建的主体无此字段。
     * 兼容性判断：这是可选字段，version 1 的存量数据没有该字段、缺失即 undefined，不构成版本
     * 不兼容，故信封 version 保持 1、不做迁移；只有字段存在但类型损坏（非字符串）时才按整份
     * 拒绝纪律处理（见 parseSubject）。
     */
    themeId?: string;
    /**
     * 素材文件夹路径（ComfyReel 小项 #4）：以 "/" 分隔的嵌套路径，如 "电商/模特"；
     * 缺失 = 未分类（根目录）。文件夹不单独落盘成实体，由主体身上的路径派生出树
     * （见 listSubjectFolders），空文件夹随最后一个主体移走而消失。与 themeId 同口径：
     * 可选字段、version 保持 1；存在但非字符串视为损坏，整份拒绝（见 parseSubject）。
     */
    folder?: string;
    /**
     * 资产图生成提示词（剧本资产管理批）：用户可编辑，批量生成资产图时优先用它，
     * 缺省按 profile 现拼（见 storyboard-assets 的 buildAssetImagePrompt）。与 themeId
     * 同口径：可选字段、version 保持 1；存在但非字符串视为损坏，整份拒绝。
     */
    assetPrompt?: string;
    profile: SubjectProfile;
    lockImages: SubjectLockImage[];
    tags: string[];
    createdAt: string;
    updatedAt: string;
};

export type NewSubject = {
    name: string;
    kind?: SubjectKind;
    themeId?: string;
    folder?: string;
    assetPrompt?: string;
    profile?: Partial<SubjectProfile>;
    lockImages?: SubjectLockImage[];
    tags?: string[];
};

/** 拼给生成侧的参考图引用清单条目：引用原样带出，label 是给人看的标签。 */
export type SubjectReference = {
    assetId?: string;
    storageKey?: string;
    url?: string;
    role: string;
    label: string;
};

const emptyProfile = (profile?: Partial<SubjectProfile>): SubjectProfile => ({
    appearance: profile?.appearance ?? "",
    outfit: profile?.outfit ?? "",
    personality: profile?.personality ?? "",
});

const cleanTags = (tags: unknown): string[] => (Array.isArray(tags) ? [...new Set(tags.filter((tag): tag is string => typeof tag === "string" && !!tag.trim()).map((tag) => tag.trim()))] : []);

/** 规范化文件夹路径：逐段 trim、丢空段（含首尾/连续斜杠），全空返回 undefined（未分类）。 */
export function normalizeSubjectFolder(folder: unknown): string | undefined {
    if (typeof folder !== "string") return undefined;
    const segments = folder
        .split("/")
        .map((segment) => segment.trim())
        .filter(Boolean);
    return segments.length ? segments.join("/") : undefined;
}

export type SubjectFolderNode = {
    /** 完整路径，如 "电商/模特"。 */
    path: string;
    /** 末段名，如 "模特"。 */
    name: string;
    /** 嵌套深度，顶层为 0。 */
    depth: number;
    /** 角标计数：本文件夹 + 全部子文件夹里的主体数（ComfyReel 12-04 口径）。 */
    count: number;
    /** 直接放在本文件夹（不含子文件夹）的主体数。 */
    directCount: number;
};

/**
 * 由主体身上的 folder 路径派生文件夹树（扁平列表，父在子前、同层按路径字典序）。
 * 中间层即使没有直属主体也出现（如只有 "电商/模特" 时 "电商" 也在列，计数含嵌套）。
 */
export function listSubjectFolders(subjects: readonly Subject[]): SubjectFolderNode[] {
    const direct = new Map<string, number>();
    for (const subject of subjects) {
        const folder = normalizeSubjectFolder(subject.folder);
        if (!folder) continue;
        const segments = folder.split("/");
        for (let depth = 1; depth <= segments.length; depth++) {
            const path = segments.slice(0, depth).join("/");
            if (!direct.has(path)) direct.set(path, 0);
        }
        direct.set(folder, (direct.get(folder) ?? 0) + 1);
    }
    const bySegments = (a: string, b: string) => {
        const left = a.split("/");
        const right = b.split("/");
        for (let index = 0; index < Math.min(left.length, right.length); index++) {
            if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
        }
        return left.length - right.length;
    };
    return [...direct.keys()].sort(bySegments).map((path) => {
        const prefix = `${path}/`;
        let count = 0;
        for (const [candidate, directCount] of direct) {
            if (candidate === path || candidate.startsWith(prefix)) count += directCount;
        }
        const segments = path.split("/");
        return { path, name: segments[segments.length - 1], depth: segments.length - 1, count, directCount: direct.get(path) ?? 0 };
    });
}

/** 主体是否落在某文件夹内（含子文件夹）；folder 为 undefined 表示未分类（无 folder 字段）。 */
export function subjectInFolder(subject: Subject, folder: string | undefined): boolean {
    const own = normalizeSubjectFolder(subject.folder);
    if (folder === undefined) return own === undefined;
    return own === folder || (own?.startsWith(`${folder}/`) ?? false);
}

const cleanLockImages = (images: unknown): SubjectLockImage[] | null => {
    if (!Array.isArray(images)) return null;
    const cleaned: SubjectLockImage[] = [];
    for (const item of images) {
        if (!item || typeof item !== "object" || Array.isArray(item)) return null;
        const image = item as Record<string, unknown>;
        const assetId = typeof image.assetId === "string" && image.assetId ? image.assetId : undefined;
        const storageKey = typeof image.storageKey === "string" && image.storageKey ? image.storageKey : undefined;
        if (!assetId && !storageKey) return null;
        cleaned.push({
            assetId,
            storageKey,
            url: typeof image.url === "string" && image.url ? image.url : undefined,
            role: typeof image.role === "string" && image.role ? image.role : undefined,
            note: typeof image.note === "string" && image.note ? image.note : undefined,
        });
    }
    return cleaned;
};

export function createSubject(input: NewSubject, options?: { id?: string; now?: string }): Subject {
    const now = options?.now ?? new Date().toISOString();
    // 写路径宽容：无任何引用的锁定图条目直接丢弃（落盘解析路径则整份拒绝，见 parseSubjectLibrary）。
    const referenced = (input.lockImages ?? []).filter((image) => image && (image.assetId || image.storageKey));
    return {
        id: options?.id ?? nanoid(),
        name: input.name,
        kind: input.kind && SUBJECT_KINDS.includes(input.kind) ? input.kind : "character",
        themeId: typeof input.themeId === "string" && input.themeId ? input.themeId : undefined,
        folder: normalizeSubjectFolder(input.folder),
        assetPrompt: typeof input.assetPrompt === "string" && input.assetPrompt.trim() ? input.assetPrompt : undefined,
        profile: emptyProfile(input.profile),
        lockImages: cleanLockImages(referenced) ?? [],
        tags: cleanTags(input.tags ?? []),
        createdAt: now,
        updatedAt: now,
    };
}

/** 不可变更新：命中才换新数组并刷新 updatedAt；未命中原样返回入参（同引用，调用方据此跳过落盘）。 */
export function updateSubject(subjects: Subject[], id: string, patch: Partial<Omit<Subject, "id" | "createdAt">>, now?: string): Subject[] {
    if (!subjects.some((subject) => subject.id === id)) return subjects;
    return subjects.map((subject) =>
        subject.id === id
            ? {
                  ...subject,
                  ...patch,
                  // patch 带 folder 键（含 undefined/空串）即按规范化结果落位，空 = 移回未分类；不带键保留原文件夹。
                  folder: "folder" in patch ? normalizeSubjectFolder(patch.folder) : subject.folder,
                  assetPrompt: "assetPrompt" in patch ? (typeof patch.assetPrompt === "string" && patch.assetPrompt.trim() ? patch.assetPrompt : undefined) : subject.assetPrompt,
                  profile: patch.profile ? emptyProfile(patch.profile) : subject.profile,
                  lockImages: patch.lockImages ? (cleanLockImages(patch.lockImages) ?? subject.lockImages) : subject.lockImages,
                  tags: patch.tags ? cleanTags(patch.tags) : subject.tags,
                  id: subject.id,
                  createdAt: subject.createdAt,
                  updatedAt: now ?? new Date().toISOString(),
              }
            : subject,
    );
}

export function removeSubject(subjects: Subject[], id: string): Subject[] {
    return subjects.some((subject) => subject.id === id) ? subjects.filter((subject) => subject.id !== id) : subjects;
}

export function findSubject(subjects: Subject[], id: string): Subject | undefined {
    return subjects.find((subject) => subject.id === id);
}

/**
 * 从主体拼参考图引用清单：按 assetId/storageKey 去重（同一张图多视图条目只算不同 role 时才都保留——
 * 去重键含 role，避免正面/背面共用一张三视图时被误杀），保持锁定图组原序。
 */
export function subjectReferenceList(subject: Subject): SubjectReference[] {
    const seen = new Set<string>();
    const references: SubjectReference[] = [];
    for (const image of subject.lockImages) {
        const key = `${image.assetId ?? image.storageKey ?? ""}|${image.role ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        references.push({
            assetId: image.assetId,
            storageKey: image.storageKey,
            url: image.url,
            role: image.role ?? "",
            label: image.role || `${subject.name} 参考图 ${references.length + 1}`,
        });
    }
    return references;
}

export function serializeSubjectLibrary(subjects: Subject[]): string {
    return JSON.stringify({ version: SUBJECT_LIBRARY_VERSION, subjects });
}

function parseSubject(value: unknown): Subject | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    if (typeof raw.id !== "string" || !raw.id) return null;
    if (typeof raw.name !== "string") return null;
    if (!SUBJECT_KINDS.includes(raw.kind as SubjectKind)) return null;
    if (typeof raw.createdAt !== "string" || typeof raw.updatedAt !== "string") return null;
    // themeId 可选：缺失（version 1 存量数据）正常放行；存在但非字符串视为损坏，整份拒绝。
    if (raw.themeId !== undefined && typeof raw.themeId !== "string") return null;
    if (raw.folder !== undefined && typeof raw.folder !== "string") return null;
    if (raw.assetPrompt !== undefined && typeof raw.assetPrompt !== "string") return null;
    const profileRaw = (raw.profile && typeof raw.profile === "object" && !Array.isArray(raw.profile) ? raw.profile : {}) as Record<string, unknown>;
    for (const field of ["appearance", "outfit", "personality"] as const) {
        if (profileRaw[field] !== undefined && typeof profileRaw[field] !== "string") return null;
    }
    const lockImages = cleanLockImages(raw.lockImages ?? []);
    if (!lockImages) return null;
    return {
        id: raw.id,
        name: raw.name,
        kind: raw.kind as SubjectKind,
        themeId: typeof raw.themeId === "string" && raw.themeId ? raw.themeId : undefined,
        folder: normalizeSubjectFolder(raw.folder),
        assetPrompt: typeof raw.assetPrompt === "string" && raw.assetPrompt ? raw.assetPrompt : undefined,
        profile: emptyProfile(profileRaw as Partial<SubjectProfile>),
        lockImages,
        tags: cleanTags(raw.tags ?? []),
        createdAt: raw.createdAt,
        updatedAt: raw.updatedAt,
    };
}

/** 解析落盘内容：接受字符串或已解析对象；版本不对、结构损坏任一条不过 → 整份返回 null（拒绝，不部分接受）。 */
export function parseSubjectLibrary(raw: unknown): Subject[] | null {
    let value: unknown = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const file = value as Record<string, unknown>;
    if (file.version !== SUBJECT_LIBRARY_VERSION) return null;
    if (!Array.isArray(file.subjects)) return null;
    const subjects: Subject[] = [];
    for (const item of file.subjects) {
        const subject = parseSubject(item);
        if (!subject) return null;
        subjects.push(subject);
    }
    return subjects;
}

export type SubjectLibraryLoad = {
    subjects: Subject[];
    /** true = 存储里有内容但解析不过（损坏/未知版本）；此时调用方应只读展示、禁止落盘覆盖原文。 */
    corrupt: boolean;
};

export async function loadSubjectLibrary(): Promise<SubjectLibraryLoad> {
    const raw = await localForageStorage.getItem(SUBJECT_LIBRARY_STORAGE_KEY);
    if (!raw) return { subjects: [], corrupt: false };
    const subjects = parseSubjectLibrary(raw);
    return subjects ? { subjects, corrupt: false } : { subjects: [], corrupt: true };
}

export async function saveSubjectLibrary(subjects: Subject[]): Promise<void> {
    await localForageStorage.setItem(SUBJECT_LIBRARY_STORAGE_KEY, serializeSubjectLibrary(subjects));
}

/**
 * 场景主题（scene-themes 契约）：主题包提供场景的拆解知识与风格模板，
 * buildSceneSubjectDraft(theme) 给出可直接落库的主体草稿。本模块只消费契约的三个函数，
 * 主题对象除 id/name 外整包透传给 buildSceneSubjectDraft，故这里只镜像这两个字段。
 */
export type SceneThemeLike = {
    id: string;
    name: string;
    [key: string]: unknown;
};

type SceneThemesContract = {
    getSceneTheme: (id: string) => SceneThemeLike | undefined;
    listSceneThemes: () => SceneThemeLike[];
    buildSceneSubjectDraft: (theme: SceneThemeLike) => NewSubject;
};

export type CreateSubjectFromThemeDeps = {
    getSceneTheme?: SceneThemesContract["getSceneTheme"];
    listSceneThemes?: SceneThemesContract["listSceneThemes"];
    buildSceneSubjectDraft?: SceneThemesContract["buildSceneSubjectDraft"];
    loadLibrary?: () => Promise<SubjectLibraryLoad>;
    saveLibrary?: (subjects: Subject[]) => Promise<void>;
    /** 测试注入：固定新主体的 id 与时间戳；缺省走 createSubject 默认（nanoid / 当前时间）。 */
    id?: string;
    now?: string;
};

// 契约模块 ./scene-themes 已落地（M1 集成时由变量说明符动态 import 改为顶部静态 import）。
async function loadSceneThemesContract(): Promise<SceneThemesContract> {
    return {
        getSceneTheme: (id) => getSceneTheme(id),
        listSceneThemes: () => listSceneThemes(),
        buildSceneSubjectDraft: (theme) => buildSceneSubjectDraft(theme as unknown as SceneTheme),
    };
}

/** 列出可用场景主题（面板的「从主题新建场景」入口用）；契约模块未就绪时调用方应捕获异常并隐藏入口。 */
export async function loadAvailableSceneThemes(deps?: CreateSubjectFromThemeDeps): Promise<SceneThemeLike[]> {
    if (deps?.listSceneThemes) return deps.listSceneThemes();
    return (await loadSceneThemesContract()).listSceneThemes();
}

/**
 * 从场景主题新建主体并落库：查主题 → 取草稿 → 走 createSubject 同一写路径（同一校验、
 * 同一落盘）插到库首并保存，返回新建主体。同名主体已存在时的语义与 createSubject 一致：
 * 不做同名去重，每次调用都新建一份（新 id），是否保留副本由用户在面板里删改。
 * 主题不存在、或存储已损坏（按全库纪律拒写，绝不覆盖原文）时抛错，不写任何数据。
 */
export async function createSubjectFromTheme(themeId: string, deps: CreateSubjectFromThemeDeps = {}): Promise<Subject> {
    let getSceneTheme = deps.getSceneTheme;
    let buildDraft = deps.buildSceneSubjectDraft;
    if (!getSceneTheme || !buildDraft) {
        const contract = await loadSceneThemesContract();
        getSceneTheme ??= contract.getSceneTheme;
        buildDraft ??= contract.buildSceneSubjectDraft;
    }
    const theme = getSceneTheme(themeId);
    if (!theme) throw new Error(`场景主题不存在：${themeId}`);
    const loaded = await (deps.loadLibrary ?? loadSubjectLibrary)();
    if (loaded.corrupt) throw new Error("主体库存储已损坏，拒绝从主题新建主体");
    const subject = createSubject({ ...buildDraft(theme), themeId }, { id: deps.id, now: deps.now });
    await (deps.saveLibrary ?? saveSubjectLibrary)([subject, ...loaded.subjects]);
    return subject;
}
