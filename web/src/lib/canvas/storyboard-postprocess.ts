import type { StoryboardMirror, StoryboardShotMirror } from "./storyboard-mirror";

/**
 * 分镜表确定性后处理层（纯函数）：景别归一、时长解析钳制、镜头 id 稳定继承。
 *
 * 移植自 ComfyReel 的剧本后处理语义（src/script/script.ts）：
 * - 规范景别词表 SHOT_SIZES（12 档，中英对照）；
 * - 时长区间 SHOT_MIN=5 / SHOT_MAX=15（其 storyboard 提示词同样要求 duration_seconds 为 5–15 的整数）；
 * - 内容指纹 signature()（djb2，字段取内容面、不含产物与状态）；
 * - 改稿 regenerated() 按指纹把旧镜头 id 继承给新镜头、产物绑定随 id 存续。
 *
 * 与 ComfyReel 的两点刻意差异（按本项目「不许静默改写」的口径）：
 * - 景别不用模糊相似度匹配、映射不了不回退默认中景：只认整理过的同义词表，
 *   映射不了的保留原值并计数上报；
 * - 时长解析不了不静默回退 5 秒：保留原值（镜像落盘时丢弃该字段）并计数上报。
 * 全部处理只动字段值与 id/产物继承，不增删镜头、不改顺序；输入不被修改。
 */

/** 单镜时长下限（秒）：ComfyReel SHOT_MIN，低于此模型出片稳定性差。 */
export const STORYBOARD_SHOT_DURATION_MIN_SECONDS = 5;
/** 单镜时长上限（秒）：ComfyReel SHOT_MAX，也是当前视频模型的单镜能力上限口径。 */
export const STORYBOARD_SHOT_DURATION_MAX_SECONDS = 15;

/** 规范景别词表（ComfyReel SHOT_SIZES 的中文侧，顺序由远及近）。 */
export const STORYBOARD_SHOT_SIZES: readonly string[] = ["大远景", "远景", "全景", "中远景", "中景", "中近景", "近景", "特写", "大特写", "头肩景", "半身景", "全身景"];

/**
 * 景别同义词表：键是归一化后的写法（小写、分隔符统一为空格、去掉尾缀 shot/镜头），
 * 值是规范词。含规范词本身、技能分镜表的简写（远/全/中/近/特）、ComfyReel 英文规范词
 * 与常见英文同义/缩写（long shot、CU、MS 等；long→远景 与 ComfyReel 的口径一致，
 * 裸 close→近景 与其 close shot 口径一致）。
 */
const SHOT_SIZE_SYNONYMS: Record<string, string> = {
    大远景: "大远景", 远景: "远景", 全景: "全景", 中远景: "中远景", 中景: "中景", 中近景: "中近景",
    近景: "近景", 特写: "特写", 大特写: "大特写", 头肩景: "头肩景", 半身景: "半身景", 全身景: "全身景",
    大远: "大远景", 远: "远景", 全: "全景", 中: "中景", 近: "近景", 特: "特写", 大特: "大特写",
    头肩: "头肩景", 半身: "半身景", 全身: "全身景",
    "extreme wide": "大远景", wide: "远景", full: "全景", "medium wide": "中远景", medium: "中景",
    "medium close up": "中近景", close: "近景", "close up": "特写", "extreme close up": "大特写",
    "head and shoulders": "头肩景", "half body": "半身景", "full body": "全身景",
    long: "远景", "extreme long": "大远景",
    ews: "大远景", xls: "大远景", ws: "远景", ls: "远景", fs: "全景", ms: "中景", mcu: "中近景", cu: "特写", ecu: "大特写",
};

function shotSizeKey(raw: string): string {
    return raw.trim().toLowerCase().replace(/[\s_\-·・]+/g, " ").replace(/ shot$/, "").replace(/镜头$/, "").trim();
}

export type ShotSizeNormalization = { value: string; status: "canonical" | "mapped" | "unmapped" };

/** 景别归一：命中同义词表则返回规范词；映射不了返回原值（status=unmapped），不臆改。 */
export function normalizeStoryboardShotSize(raw: string): ShotSizeNormalization {
    const canonical = SHOT_SIZE_SYNONYMS[shotSizeKey(raw)];
    if (!canonical) return { value: raw, status: "unmapped" };
    return { value: canonical, status: raw === canonical ? "canonical" : "mapped" };
}

/** 从数字或文本（如 "8"、"8s"、"约 8 秒"）里解析秒数；解析不了返回 null。 */
export function parseStoryboardShotDurationSeconds(raw: unknown): number | null {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
    if (typeof raw === "string") {
        const match = raw.match(/\d+(?:\.\d+)?/);
        if (!match) return null;
        const value = Number(match[0]);
        return Number.isFinite(value) ? value : null;
    }
    return null;
}

/** 时长钳制：四舍五入到整数秒并夹到 [MIN, MAX]；0/负数按 ComfyReel 口径回下限。 */
export function clampStoryboardShotDurationSeconds(value: number): number {
    return Math.min(STORYBOARD_SHOT_DURATION_MAX_SECONDS, Math.max(STORYBOARD_SHOT_DURATION_MIN_SECONDS, Math.round(value) || STORYBOARD_SHOT_DURATION_MIN_SECONDS));
}

export type ShotDurationNormalization = { seconds?: number; status: "absent" | "ok" | "adjusted" | "unparsed" };

/**
 * 时长归一：absent=没填；ok=本就是区间内整数秒；adjusted=从文本解析或经钳制/取整发生了变化；
 * unparsed=有值但解析不出秒数（seconds 不给，调用方保留原值并上报，不臆造默认时长）。
 */
export function normalizeStoryboardShotDuration(raw: unknown): ShotDurationNormalization {
    if (raw === undefined || raw === null || raw === "") return { status: "absent" };
    const parsed = parseStoryboardShotDurationSeconds(raw);
    if (parsed === null) return { status: "unparsed" };
    const seconds = clampStoryboardShotDurationSeconds(parsed);
    return { seconds, status: typeof raw === "number" && seconds === raw ? "ok" : "adjusted" };
}

type FingerprintInput = { title?: string; shotSize?: string; duration?: number | string; sceneRef?: string; characterNodeIds?: string[] };

/**
 * 镜头内容指纹（djb2，与 ComfyReel signature() 同算法）：只取内容面
 * （标题、归一后景别、解析后时长、场景引用、角色引用集合），不含镜号、状态与产物引用——
 * 改稿增删镜导致镜号位移时，指纹仍能认出同一个镜头；产物引用本身是被继承的对象，不进指纹。
 */
export function storyboardShotFingerprint(shot: FingerprintInput): string {
    const size = shot.shotSize ? normalizeStoryboardShotSize(shot.shotSize).value : "";
    const seconds = parseStoryboardShotDurationSeconds(shot.duration);
    const characters = [...(Array.isArray(shot.characterNodeIds) ? shot.characterNodeIds : [])].sort().join(",");
    const text = JSON.stringify([shot.title ?? "", size, seconds ?? "", shot.sceneRef ?? "", characters]);
    let hash = 5381;
    for (let i = 0; i < text.length; i++) hash = (hash * 33 + text.charCodeAt(i)) | 0;
    return (hash >>> 0).toString(36);
}

/** 后处理入参镜头：镜像镜头的基础上，时长允许未解析的文本（Agent 原始产出形态）。 */
export type StoryboardShotDraft = Omit<StoryboardShotMirror, "duration"> & { duration?: number | string };

export type StoryboardPostprocessReport = {
    /** 景别被改写成规范词的镜头数。 */
    shotSizesNormalized: number;
    /** 景别映射不了、保留原值的镜头数。 */
    shotSizesUnmapped: number;
    /** 时长经解析/钳制/取整发生变化的镜头数。 */
    durationsAdjusted: number;
    /** 时长有值但解析不出秒数、保留原值的镜头数。 */
    durationsUnparsed: number;
    /** 按内容指纹继承到 id 的镜头数（增删镜导致镜号位移时靠它认人）。 */
    idsInheritedByFingerprint: number;
    /** 按镜号同位继承到 id 的镜头数（原位改稿靠它认人）。 */
    idsInheritedByNumber: number;
    /** 新分配 id 的镜头数（真正的新镜头，或继承到的 id 与他人冲突）。 */
    idsCreated: number;
    /** 从旧镜头补入至少一个产物引用（imageNodeId/videoNodeId）的镜头数。 */
    productsInherited: number;
    /** 旧镜头里没被任何新镜头认领的数量（被删的镜头）。 */
    unmatchedPrevShots: number;
};

export type StoryboardPostprocessOptions = {
    /** 新 id 的生成方式（可注入便于测试/换策略）；默认按内容指纹派生 `s-<指纹>`，冲突时加序号后缀。 */
    createId?: (shot: StoryboardShotDraft, index: number) => string;
};

const emptyReport = (): StoryboardPostprocessReport => ({
    shotSizesNormalized: 0,
    shotSizesUnmapped: 0,
    durationsAdjusted: 0,
    durationsUnparsed: 0,
    idsInheritedByFingerprint: 0,
    idsInheritedByNumber: 0,
    idsCreated: 0,
    productsInherited: 0,
    unmatchedPrevShots: 0,
});

/**
 * 镜头数组后处理：先逐镜归一景别/时长，再把旧镜头的 id 与产物引用继承给新镜头。
 * 继承顺序（稳定键）：已带 id 且与旧镜同 id → 内容指纹 → 镜号同位；
 * 指纹排在镜号前面，是因为增删镜会让后续镜号整体位移，此时镜号恰恰是最不可靠的键，
 * 内容没变的镜头必须先按指纹认领，剩下的原位改稿再按镜号认领。
 * 继承只补空位：新镜头已自带 id/产物引用时不覆盖。仍无 id 的才是新镜头，分配新 id。
 */
export function postprocessStoryboardShots(
    prevShots: readonly StoryboardShotMirror[] | null | undefined,
    nextShots: readonly StoryboardShotDraft[],
    options: StoryboardPostprocessOptions = {},
): { shots: StoryboardShotDraft[]; report: StoryboardPostprocessReport } {
    const report = emptyReport();

    const shots = (nextShots ?? []).map((shot) => {
        const out: StoryboardShotDraft = { ...shot };
        if (typeof shot.shotSize === "string" && shot.shotSize) {
            const size = normalizeStoryboardShotSize(shot.shotSize);
            if (size.status === "mapped") report.shotSizesNormalized += 1;
            if (size.status === "unmapped") report.shotSizesUnmapped += 1;
            out.shotSize = size.value;
        }
        const duration = normalizeStoryboardShotDuration(shot.duration);
        if (duration.status === "adjusted") {
            report.durationsAdjusted += 1;
            out.duration = duration.seconds;
        } else if (duration.status === "ok") {
            out.duration = duration.seconds;
        } else if (duration.status === "unparsed") {
            report.durationsUnparsed += 1;
        }
        return out;
    });

    const prev = (prevShots ?? []).map((shot) => ({ shot, fingerprint: storyboardShotFingerprint(shot), consumed: false }));
    const usedIds = new Set(shots.map((shot) => shot.id).filter((id): id is string => typeof id === "string" && !!id));

    // 人工审片记录（C1）与 confirmedSteps 同纪律：只从匹配到的旧镜继承，
    // 新稿自填的 review 一律忽略——Agent/改稿不得自行确认采用、备注或补拍。
    const matchedShots = new Set<StoryboardShotDraft>();
    const inheritProducts = (out: StoryboardShotDraft, from: StoryboardShotMirror) => {
        matchedShots.add(out);
        if (from.review) out.review = from.review;
        else delete out.review;
        let filled = false;
        if (!out.imageNodeId && from.imageNodeId) {
            out.imageNodeId = from.imageNodeId;
            filled = true;
        }
        if (!out.videoNodeId && from.videoNodeId) {
            out.videoNodeId = from.videoNodeId;
            filled = true;
        }
        if (filled) report.productsInherited += 1;
    };
    const inheritId = (out: StoryboardShotDraft, from: StoryboardShotMirror, by: "fingerprint" | "number") => {
        if (from.id && !usedIds.has(from.id)) {
            out.id = from.id;
            usedIds.add(from.id);
            if (by === "fingerprint") report.idsInheritedByFingerprint += 1;
            else report.idsInheritedByNumber += 1;
        }
    };

    // 第一遍：已带 id 的镜头与同 id 旧镜对齐，只补产物引用（幂等重跑走这条路，结果不变）。
    for (const out of shots) {
        if (!out.id) continue;
        const match = prev.find((entry) => !entry.consumed && entry.shot.id === out.id);
        if (match) {
            match.consumed = true;
            inheritProducts(out, match.shot);
        }
    }
    // 第二遍：内容指纹认领（扛增删镜后的镜号位移）。
    for (const out of shots) {
        if (out.id) continue;
        const fingerprint = storyboardShotFingerprint(out);
        const match = prev.find((entry) => !entry.consumed && entry.fingerprint === fingerprint);
        if (match) {
            match.consumed = true;
            inheritId(out, match.shot, "fingerprint");
            inheritProducts(out, match.shot);
        }
    }
    // 第三遍：镜号同位认领（原位改稿：内容变了、位置没变）。
    for (const out of shots) {
        if (out.id) continue;
        const match = prev.find((entry) => !entry.consumed && entry.shot.no === out.no);
        if (match) {
            match.consumed = true;
            inheritId(out, match.shot, "number");
            inheritProducts(out, match.shot);
        }
    }
    // 仍无 id 的是新镜头：分配新 id；分配结果与已有 id 冲突时加序号后缀，最终做一次去重兜底。
    shots.forEach((out, index) => {
        if (out.id && !shots.slice(0, index).some((other) => other.id === out.id)) return;
        const base = options.createId ? options.createId(out, index) : `s-${storyboardShotFingerprint(out)}`;
        let candidate = base;
        let suffix = 2;
        while (usedIds.has(candidate)) candidate = `${base}-${suffix++}`;
        out.id = candidate;
        usedIds.add(candidate);
        report.idsCreated += 1;
    });

    // 未匹配到旧镜的新镜头不带审片记录（自填忽略，防程序伪造采用）。
    for (const out of shots) if (!matchedShots.has(out)) delete out.review;
    report.unmatchedPrevShots = prev.filter((entry) => !entry.consumed).length;
    return { shots, report };
}

/**
 * 镜像级后处理：step/confirmedSteps 原样保留，只处理 shots。
 * 时长解析不了的镜头在草稿层保留原值，进镜像时按镜像口径（duration 只存数字）丢弃该字段——
 * 丢弃已在 report.durationsUnparsed 里计数，不是静默丢。
 */
export function postprocessStoryboardMirror(
    prev: StoryboardMirror | null | undefined,
    next: { version: 1; step: number; confirmedSteps: number[]; shots: readonly StoryboardShotDraft[] },
    options: StoryboardPostprocessOptions = {},
): { mirror: StoryboardMirror; report: StoryboardPostprocessReport } {
    const { shots, report } = postprocessStoryboardShots(prev?.shots, next.shots, options);
    const mirror: StoryboardMirror = {
        version: 1,
        step: next.step,
        confirmedSteps: next.confirmedSteps,
        shots: shots.map((shot) => ({ ...shot, duration: typeof shot.duration === "number" ? shot.duration : undefined })),
    };
    return { mirror, report };
}
