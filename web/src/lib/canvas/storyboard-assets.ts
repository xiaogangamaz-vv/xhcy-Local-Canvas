/**
 * 剧本资产管理（ComfyReel 剧本 L 项）：从剧本抽取角色/场景/道具资产、资产图锚定
 * 注入提示词、批量生成资产图的编排纯逻辑。
 *
 * 纪律：
 * - 抽取只组装指令与解析模型返回，不发请求：调用方经既有文本渠道
 *   requestImageQuestion 发送（用户明确点击触发），解析结果先给用户编辑确认，
 *   确认后才经 applyAssetImport 落主体库——不自动付费、不静默落库。
 * - 模型返回畸形 JSON 时整体失败显形（ok:false + 原文摘要），绝不部分落脏数据；
 *   单条资产字段不合格时丢弃该条并计数上报，不连坐整批。
 * - 锚定关系存分镜镜像镜头 subjectIds（主体库 id 列表），注入点是提示词组装：
 *   buildAnchoredShotPrompt 把锚定主体的设定与锁定图一致性要求拼进每镜提示词，
 *   anchoredSubjectReferences 给出应随生成下发的锁定图引用清单。
 * - 批量生成资产图只做编排：逐项调用注入的 generate，逐项状态回调、失败显形
 *   且不中断整批；真正的生图与任务登记由调用方接既有任务系统。
 */

import { cleanPromptAssistResult } from "./prompt-assist";
import type { StoryboardShotMirror } from "./storyboard-mirror";
import { createSubject, subjectReferenceList, updateSubject, type Subject, type SubjectKind, type SubjectLockImage, type SubjectReference } from "./subject-library";

/** 可从剧本抽取的资产类型（主体库四类中的三类，other 不抽取）。 */
export type ScriptAssetKind = Extract<SubjectKind, "character" | "scene" | "prop">;
export const SCRIPT_ASSET_KINDS: readonly ScriptAssetKind[] = ["character", "scene", "prop"];

/** 抽取出的资产草稿：落库前可编辑确认的形态，与主体 profile 三段对齐。 */
export type ExtractedAsset = {
    kind: ScriptAssetKind;
    name: string;
    appearance: string;
    outfit: string;
    personality: string;
    /** 资产图提示词草稿（模型给出或用户编辑）；空串表示生成时按设定现拼。 */
    assetPrompt: string;
    /** 在剧本中出现的镜头/场次提示（模型给出，自由文本，仅供核对）。 */
    appearsIn?: string;
};

const KIND_LABEL: Record<ScriptAssetKind, string> = { character: "角色", scene: "场景", prop: "道具" };

/**
 * 组装抽取指令（单条 user 消息，与提示词优化同口径）。existingNames 让模型知道
 * 主体库已有资产，避免同名重复抽取；指令正文是发给模型的内容（中文），界面文案走 i18n。
 */
export function buildAssetExtractionMessages(scriptText: string, existingNames: readonly string[] = []): { role: "user"; content: string }[] {
    const existing = existingNames.filter((name) => name.trim());
    const lines = [
        "请从下面这段剧本中抽取需要做资产图的角色、场景与道具，只抽剧本里明确出现、值得跨镜头保持一致的，不要编造剧本没有的。",
        '只输出一个 JSON 对象，不要解释、不要代码块包裹，格式：{"assets":[{"kind":"character|scene|prop","name":"名称","appearance":"外观/空间/形态要点","outfit":"服装（场景道具可空）","personality":"性格气质（场景道具可空）","assetPrompt":"一张资产图的生成提示词","appearsIn":"出现的场次或镜头提示"}]}',
        "每个资产的 appearance 要写清可视化要点（角色写发型五官体型，场景写空间结构与陈设，道具写形态材质颜色）；assetPrompt 写成可直接生图的完整提示词，要求主体居中、背景简洁、无文字水印。",
    ];
    if (existing.length) lines.push(`主体库已有资产：${existing.join("、")}。与已有同名的不要重复输出，除非剧本给出了明显更完整的设定。`);
    lines.push(`剧本：\n${scriptText.trim()}`);
    return [{ role: "user", content: lines.join("\n") }];
}

export type AssetExtractionResult = { ok: true; assets: ExtractedAsset[]; /** 字段不合格被丢弃的条数（显形用）。 */ dropped: number } | { ok: false; error: string };

const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/**
 * 解析模型抽取返回。容错口径：
 * - 整段代码块围栏先剥（cleanPromptAssistResult 同口径）；
 * - 正文里夹带说明文字时，截取第一个 { 到最后一个 } 再解析；
 * - 解析不出 JSON、或顶层不是 {assets:[...]} / 裸数组 → 整体失败，error 带原文摘要；
 * - 单条 kind 不在三类内或 name 为空 → 丢弃该条并计数；其余文本字段缺失按空串；
 * - 同 kind+name 重复只保留第一条（重复不计入 dropped）。
 */
export function parseAssetExtraction(rawText: string): AssetExtractionResult {
    const cleaned = cleanPromptAssistResult(rawText ?? "");
    if (!cleaned) return { ok: false, error: "文本模型没有返回内容，资产抽取失败，未写入任何数据" };
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    const arrayStart = cleaned.indexOf("[");
    const candidates = [cleaned];
    if (start >= 0 && end > start) candidates.push(cleaned.slice(start, end + 1));
    if (arrayStart >= 0 && cleaned.lastIndexOf("]") > arrayStart) candidates.push(cleaned.slice(arrayStart, cleaned.lastIndexOf("]") + 1));
    let parsed: unknown;
    for (const candidate of candidates) {
        try {
            parsed = JSON.parse(candidate);
            break;
        } catch {
            // 继续试下一个截取候选，全部失败才整体报错。
        }
    }
    if (parsed === undefined) {
        return { ok: false, error: `文本模型返回的不是可解析的 JSON，资产抽取失败，未写入任何数据。返回摘要：${cleaned.slice(0, 200)}` };
    }
    const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray((parsed as { assets?: unknown }).assets) ? ((parsed as { assets: unknown[] }).assets as unknown[]) : null;
    if (!list) {
        return { ok: false, error: `文本模型返回的 JSON 里没有 assets 数组，资产抽取失败，未写入任何数据。返回摘要：${cleaned.slice(0, 200)}` };
    }
    const assets: ExtractedAsset[] = [];
    const seen = new Set<string>();
    let dropped = 0;
    for (const item of list) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
            dropped += 1;
            continue;
        }
        const raw = item as Record<string, unknown>;
        const kind = textOf(raw.kind) as ScriptAssetKind;
        const name = textOf(raw.name);
        if (!SCRIPT_ASSET_KINDS.includes(kind) || !name) {
            dropped += 1;
            continue;
        }
        const key = `${kind}:${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        assets.push({
            kind,
            name,
            appearance: textOf(raw.appearance),
            outfit: textOf(raw.outfit),
            personality: textOf(raw.personality),
            assetPrompt: textOf(raw.assetPrompt),
            appearsIn: textOf(raw.appearsIn) || undefined,
        });
    }
    return { ok: true, assets, dropped };
}

/** 草稿与主体库的对照：同 kind+name 已存在标 existing（确认导入时合并而非新建）。 */
export type AssetImportPlanItem = { draft: ExtractedAsset; existingId?: string };

export function planAssetImport(drafts: readonly ExtractedAsset[], subjects: readonly Subject[]): AssetImportPlanItem[] {
    return drafts.map((draft) => ({
        draft,
        existingId: subjects.find((subject) => subject.kind === draft.kind && subject.name.trim() === draft.name.trim())?.id,
    }));
}

/**
 * 确认导入（用户编辑确认后调用）：新资产走 createSubject 落库；同名同类已有主体
 * 只合并非空设定段与资产提示词（不推翻已有内容、不动锁定图组）。返回新主体列表
 * 与实际新建/合并计数；草稿为空时原样返回入参（同引用，调用方跳过落盘）。
 */
export function applyAssetImport(subjects: Subject[], drafts: readonly ExtractedAsset[], options?: { createId?: () => string; now?: string }): { subjects: Subject[]; created: number; merged: number } {
    const usable = drafts.filter((draft) => draft.name.trim() && SCRIPT_ASSET_KINDS.includes(draft.kind));
    if (!usable.length) return { subjects, created: 0, merged: 0 };
    let next = subjects;
    let created = 0;
    let merged = 0;
    for (const draft of usable) {
        const existing = next.find((subject) => subject.kind === draft.kind && subject.name.trim() === draft.name.trim());
        if (!existing) {
            const subject = createSubject(
                {
                    name: draft.name.trim(),
                    kind: draft.kind,
                    assetPrompt: draft.assetPrompt || undefined,
                    profile: { appearance: draft.appearance, outfit: draft.outfit, personality: draft.personality },
                },
                { id: options?.createId?.(), now: options?.now },
            );
            next = [subject, ...next];
            created += 1;
            continue;
        }
        const profile = {
            appearance: draft.appearance.trim() || existing.profile.appearance,
            outfit: draft.outfit.trim() || existing.profile.outfit,
            personality: draft.personality.trim() || existing.profile.personality,
        };
        next = updateSubject(next, existing.id, { profile, ...(draft.assetPrompt.trim() ? { assetPrompt: draft.assetPrompt } : {}) }, options?.now);
        merged += 1;
    }
    return { subjects: next, created, merged };
}

/**
 * 资产图提示词组装：用户编辑过的 assetPrompt 优先原样使用；缺省按 kind 与设定现拼
 * （角色全身设定图 / 场景空镜 / 道具单品图），统一要求无文字水印。语言口径与设定表一致。
 */
export function buildAssetImagePrompt(subject: Pick<Subject, "name" | "kind" | "profile" | "assetPrompt">, lang: "zh" | "en" = "zh"): string {
    if (subject.assetPrompt?.trim()) return subject.assetPrompt.trim();
    const profile = [subject.profile.appearance, subject.profile.outfit, subject.profile.personality].map((line) => line?.trim()).filter(Boolean);
    if (lang === "en") {
        const head =
            subject.kind === "scene"
                ? `Environment asset image of "${subject.name}": an empty establishing view of the location, no people`
                : subject.kind === "prop"
                  ? `Prop asset image of "${subject.name}": a single object centered on a plain background`
                  : `Character asset image of "${subject.name}": full-body front view, neutral standing pose, plain light background`;
        return [head, ...(profile.length ? [`Details: ${profile.join("; ")}`] : []), "Consistent design for reuse across shots. No text, no labels, no watermark."].join("\n");
    }
    const head =
        subject.kind === "scene"
            ? `场景资产图「${subject.name}」：无人空镜，建立镜头视角看清空间结构与陈设`
            : subject.kind === "prop"
              ? `道具资产图「${subject.name}」：单件道具居中，纯色简洁背景`
              : `角色资产图「${subject.name}」：全身正面，中性站姿，纯色浅背景`;
    return [head, ...(profile.length ? [`设定要点：${profile.join("；")}`] : []), "造型固定，供跨镜头保持一致。画面中不要出现任何文字、标签或水印。"].join("\n");
}

/** 锚定主体解析：按镜头 subjectIds 顺序取主体，查不到的 id 跳过（主体被删不连坐）。 */
export function anchoredSubjects(shot: Pick<StoryboardShotMirror, "subjectIds">, subjects: readonly Subject[]): Subject[] {
    const byId = new Map(subjects.map((subject) => [subject.id, subject]));
    return (shot.subjectIds ?? []).map((id) => byId.get(id)).filter((subject): subject is Subject => Boolean(subject));
}

/**
 * 锚定注入（提示词组装注入点）：基础提示词（分镜图提示词优先，其次画面描述）之后
 * 逐个拼锚定主体的设定行；有锁定图的主体再加一致性句，要求与参考图同一造型。
 * 无锚定时原样返回基础提示词，不改变既有组装结果。basePrompt 供视频派发把同一
 * 注入拼到运动提示词上（缺省仍取分镜图提示词/标题，预览口径不变）。
 */
export function buildAnchoredShotPrompt(shot: Pick<StoryboardShotMirror, "title" | "imagePrompt" | "subjectIds">, subjects: readonly Subject[], lang: "zh" | "en" = "zh", basePrompt?: string): string {
    const base = (basePrompt?.trim() || shot.imagePrompt?.trim() || shot.title?.trim() || "").trim();
    const anchored = anchoredSubjects(shot, subjects);
    if (!anchored.length) return base;
    const lines = anchored.map((subject) => {
        const profile = [subject.profile.appearance, subject.profile.outfit]
            .map((line) => line?.trim())
            .filter(Boolean)
            .join(lang === "en" ? "; " : "；");
        const hasLock = subject.lockImages.some((image) => image.url || image.storageKey);
        if (lang === "en") {
            const kind = subject.kind === "scene" ? "Location" : subject.kind === "prop" ? "Prop" : "Character";
            return `${kind} "${subject.name}"${profile ? `: ${profile}` : ""}${hasLock ? "; keep the exact same design as its reference image" : ""}.`;
        }
        const kind = KIND_LABEL[subject.kind as ScriptAssetKind] ?? "主体";
        return `${kind}「${subject.name}」${profile ? `：${profile}` : ""}${hasLock ? "；造型与参考图保持完全一致，不要重新设计" : ""}。`;
    });
    return [base, ...lines].filter(Boolean).join("\n");
}

/** 锚定主体的锁定图引用清单（生成时随参考图下发，按主体顺序、图内去重沿用主体库口径）。 */
export function anchoredSubjectReferences(shot: Pick<StoryboardShotMirror, "subjectIds">, subjects: readonly Subject[]): (SubjectReference & { subjectId: string; subjectName: string })[] {
    return anchoredSubjects(shot, subjects).flatMap((subject) =>
        subjectReferenceList(subject)
            .filter((reference) => reference.url || reference.storageKey)
            .map((reference) => ({ ...reference, subjectId: subject.id, subjectName: subject.name })),
    );
}

/* ------------------------------------------------------------------ 批量生成资产图 */

export type BatchAssetImageItem = { subject: Subject; prompt: string };
export type BatchAssetImageStatus = "pending" | "running" | "succeeded" | "failed";
export type BatchAssetImageResult = { subjectId: string; name: string; status: Exclude<BatchAssetImageStatus, "pending" | "running">; error?: string };

/**
 * 批量生成资产图编排：顺序逐项执行（避免并发打爆渠道与任务登记错位），每项开始/
 * 结束经 onStatus 回报，单项失败记录原文并继续下一项，整批结束返回逐项结果。
 * generate 由调用方注入（接既有生图渠道 + 任务系统 + 落资产/锁定图），本函数不发请求。
 */
export async function runBatchAssetImages(
    items: readonly BatchAssetImageItem[],
    generate: (item: BatchAssetImageItem) => Promise<SubjectLockImage>,
    onStatus?: (subjectId: string, status: BatchAssetImageStatus, error?: string) => void,
): Promise<{ results: BatchAssetImageResult[]; images: Map<string, SubjectLockImage> }> {
    const results: BatchAssetImageResult[] = [];
    const images = new Map<string, SubjectLockImage>();
    for (const item of items) {
        onStatus?.(item.subject.id, "pending");
    }
    for (const item of items) {
        onStatus?.(item.subject.id, "running");
        try {
            const image = await generate(item);
            images.set(item.subject.id, image);
            results.push({ subjectId: item.subject.id, name: item.subject.name, status: "succeeded" });
            onStatus?.(item.subject.id, "succeeded");
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            results.push({ subjectId: item.subject.id, name: item.subject.name, status: "failed", error: message });
            onStatus?.(item.subject.id, "failed", message);
        }
    }
    return { results, images };
}
