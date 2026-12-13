import localforage from "localforage";

import { isGenerationTaskTerminal, type GenerationTaskRecord } from "@/stores/use-generation-task-store";

/**
 * 生成历史的统一读模型：系统里有三套互不相通的生成记录——任务中心的任务记录
 * （use-generation-task-store）、生图工作台日志（image_generation_logs）、视频创作台日志
 * （video_generation_logs）。本模块只做读取与归一：把三处记录映射成同一种条目供任务中心
 * 统一展示；三处的写路径、存储结构与各自页面的历史面板都不动。
 *
 * 已知口径差（有意保留，不在此抹平）：
 * - 任务记录的状态有 queued/running/cancelled/submission_unknown，工作台日志只有成败
 *   （视频日志另有 pending=已提交未取回，统一映射为 unknown，只在「全部」下显示）。
 * - Agent 派发的工作台批次同时存在任务记录与工作台日志：生图日志自本批起带 taskRecordId
 *   戳，可与任务记录精确去重；更早的日志与视频日志没有该戳，同一批次可能在统一历史里
 *   出现两行（任务行 + 工作台行），这是读模型能做到的上限，写路径合并另行评估。
 */

export type UnifiedHistoryStatus = "succeeded" | "failed" | "unknown";
export type UnifiedHistorySource = "task" | "image-workbench" | "video-workbench";

export type UnifiedGenerationHistoryEntry = {
    id: string;
    source: UnifiedHistorySource;
    kind: GenerationTaskRecord["kind"];
    status: UnifiedHistoryStatus;
    title: string;
    promptSummary?: string;
    model?: string;
    /** ISO 时间字符串。 */
    createdAt: string;
    successCount?: number;
    failCount?: number;
    error?: string;
    /** 生成耗时（毫秒，工作台日志 durationMs；任务记录由 createdAt→finishedAt 推导，推不出不记）。 */
    durationMs?: number;
    /** 历史详情查看器的预览媒体（工作台日志首个产出）；任务记录不存媒体，详情里靠定位节点看。 */
    preview?: { kind: "image" | "video"; url?: string; storageKey?: string };
};

export type WorkbenchHistoryEntry = UnifiedGenerationHistoryEntry & {
    source: "image-workbench" | "video-workbench";
    /** 该日志对应的任务记录 id（仅新写入的生图日志带戳）；统一合并时据此去重。 */
    taskRecordId?: string;
};

const imageLogStore = localforage.createInstance({ name: "xhcy-canvas", storeName: "image_generation_logs" });
const videoLogStore = localforage.createInstance({ name: "xhcy-canvas", storeName: "video_generation_logs" });

export function taskToHistoryEntry(task: GenerationTaskRecord): UnifiedGenerationHistoryEntry {
    const finishedMs = task.finishedAt ? Date.parse(task.finishedAt) : NaN;
    const createdMs = Date.parse(task.createdAt);
    const durationMs = Number.isFinite(finishedMs) && Number.isFinite(createdMs) && finishedMs > createdMs ? finishedMs - createdMs : undefined;
    return {
        id: task.id,
        source: "task",
        kind: task.kind,
        status: task.status === "succeeded" ? "succeeded" : task.status === "submission_unknown" ? "unknown" : "failed",
        title: task.promptSummary || task.model || task.kind,
        promptSummary: task.promptSummary,
        model: task.model,
        createdAt: task.createdAt,
        successCount: task.successCount,
        failCount: task.failCount,
        error: task.error,
        durationMs,
    };
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
    return typeof record[key] === "string" && record[key] ? (record[key] as string) : undefined;
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
    return typeof record[key] === "number" && Number.isFinite(record[key]) ? (record[key] as number) : undefined;
}

function isoFromMs(ms: number | undefined): string | undefined {
    if (ms === undefined) return undefined;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** 生图工作台日志 → 统一条目；结构不合规（缺 id/时间/状态）返回 null，坏条目跳过不拖垮整表。 */
export function imageLogToHistoryEntry(raw: unknown): WorkbenchHistoryEntry | null {
    const record = asRecord(raw);
    if (!record) return null;
    const id = stringField(record, "id");
    const createdAt = isoFromMs(numberField(record, "createdAt"));
    const status = record.status === "success" ? "succeeded" : record.status === "failed" ? "failed" : null;
    if (!id || !createdAt || !status) return null;
    const prompt = stringField(record, "prompt");
    const firstImage = Array.isArray(record.images) ? asRecord(record.images[0]) : null;
    const previewUrl = firstImage ? stringField(firstImage, "dataUrl") : undefined;
    const previewKey = firstImage ? stringField(firstImage, "storageKey") : undefined;
    return {
        id,
        source: "image-workbench",
        kind: "image",
        status,
        title: stringField(record, "title") || prompt || "",
        promptSummary: prompt,
        model: stringField(record, "model"),
        createdAt,
        successCount: numberField(record, "successCount"),
        failCount: numberField(record, "failCount"),
        taskRecordId: stringField(record, "taskRecordId"),
        durationMs: numberField(record, "durationMs"),
        preview: previewUrl || previewKey ? { kind: "image" as const, url: previewUrl, storageKey: previewKey } : undefined,
    };
}

/** 视频创作台日志 → 统一条目；pending（已提交、结果未取回）映射为 unknown，不冒充成败。 */
export function videoLogToHistoryEntry(raw: unknown): WorkbenchHistoryEntry | null {
    const record = asRecord(raw);
    if (!record) return null;
    const id = stringField(record, "id");
    const createdAt = isoFromMs(numberField(record, "createdAt"));
    const status = record.status === "success" ? "succeeded" : record.status === "failed" ? "failed" : record.status === "pending" ? "unknown" : null;
    if (!id || !createdAt || !status) return null;
    const prompt = stringField(record, "prompt");
    const video = asRecord(record.video);
    const previewUrl = video ? stringField(video, "url") : undefined;
    const previewKey = video ? stringField(video, "storageKey") : undefined;
    return {
        id,
        source: "video-workbench",
        kind: "video",
        status,
        title: stringField(record, "title") || prompt || "",
        promptSummary: prompt,
        model: stringField(record, "model"),
        createdAt,
        error: stringField(record, "error"),
        durationMs: numberField(record, "durationMs"),
        preview: previewUrl || previewKey ? { kind: "video" as const, url: previewUrl, storageKey: previewKey } : undefined,
    };
}

/** 读取两套工作台日志并归一；任一库读取失败只丢该库结果，不让整个统一历史空白。 */
export async function readWorkbenchHistoryEntries(): Promise<WorkbenchHistoryEntry[]> {
    const entries: WorkbenchHistoryEntry[] = [];
    const collect = async (store: LocalForage, map: (raw: unknown) => WorkbenchHistoryEntry | null) => {
        try {
            await store.iterate((value) => {
                const entry = map(value);
                if (entry) entries.push(entry);
            });
        } catch {
            // 单库失败不拖垮统一历史；工作台页自身的日志面板仍可读到原始记录。
        }
    };
    await Promise.all([collect(imageLogStore, imageLogToHistoryEntry), collect(videoLogStore, videoLogToHistoryEntry)]);
    return entries;
}

/**
 * 合并任务记录与工作台条目为一条按时间倒序的统一历史：
 * 带 taskRecordId 戳且戳命中的工作台条目被任务记录行取代（去重），其余原样并入。
 */
export function mergeGenerationHistory(tasks: GenerationTaskRecord[], workbenchEntries: WorkbenchHistoryEntry[]): UnifiedGenerationHistoryEntry[] {
    const taskIds = new Set(tasks.map((task) => task.id));
    const merged: UnifiedGenerationHistoryEntry[] = [
        // 统一历史只收已结束的任务记录；进行中/排队中的任务由任务中心的上半区负责展示。
        ...tasks.filter((task) => isGenerationTaskTerminal(task.status)).map(taskToHistoryEntry),
        ...workbenchEntries.filter((entry) => !entry.taskRecordId || !taskIds.has(entry.taskRecordId)),
    ];
    return merged.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
