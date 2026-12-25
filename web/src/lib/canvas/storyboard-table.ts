/**
 * 分镜表表格编辑（ComfyReel 剧本 L 项）：字段可见性、筛选、分页与表格直编写回的纯逻辑。
 *
 * 写回口径（与 Agent 写入/确认位规则不冲突）：
 * - 直编只改镜头字段，step/confirmedSteps 原样保留——确认位仍只能由用户确认事件
 *   经 storyboard-mirror 的唯一写入 API 修改，表格编辑不碰它；
 * - 写回过与 Agent 写路径相同的后处理层（景别归一、时长钳制、id/产物继承）；
 * - 画面描述（title）不许清空（每镜必须有描述，与故事板重排校验同源），只拦
 *   被编辑的这一镜——其它镜缺描述不连坐，用户才能逐镜补齐；
 * - 失败返回原节点数组（同引用）+ 可读 error，调用方必须显形。
 *
 * 大表性能口径：分页渲染，每页 STORYBOARD_TABLE_PAGE_SIZE 行，筛选后重置到第一页
 * 由调用方负责；不做虚拟滚动（行高含展开详情不固定，分页口径更可预期）。
 */

import { readNodeStoryboardMirror, type StoryboardShotMirror, type StoryboardShotState } from "./storyboard-mirror";
import { postprocessStoryboardMirror } from "./storyboard-postprocess";
import { storyboardShotKey, type StoryboardEditResult } from "./storyboard-board-edit";
import type { CanvasNodeData } from "@/types/canvas";

export const STORYBOARD_TABLE_PAGE_SIZE = 50;

/** 表格列定义：id 与镜头字段对应，defaultVisible 决定初始可见性开关状态。 */
export type StoryboardTableColumnId = "no" | "title" | "shotSize" | "duration" | "sceneRef" | "speaker" | "dialogue" | "state" | "subjects" | "imagePrompt" | "motionPrompt" | "composition" | "narrative" | "cameraMovement" | "action" | "audioNote" | "production";

export const STORYBOARD_TABLE_COLUMNS: readonly { id: StoryboardTableColumnId; defaultVisible: boolean }[] = [
    { id: "no", defaultVisible: true },
    { id: "title", defaultVisible: true },
    { id: "shotSize", defaultVisible: true },
    { id: "duration", defaultVisible: true },
    { id: "sceneRef", defaultVisible: true },
    { id: "speaker", defaultVisible: false },
    { id: "dialogue", defaultVisible: false },
    { id: "state", defaultVisible: true },
    { id: "production", defaultVisible: true },
    { id: "subjects", defaultVisible: true },
    { id: "imagePrompt", defaultVisible: false },
    { id: "motionPrompt", defaultVisible: false },
    // 拉片多维分析列（泳道 B）：默认隐藏，勾选后可见可直编。
    { id: "composition", defaultVisible: false },
    { id: "narrative", defaultVisible: false },
    { id: "cameraMovement", defaultVisible: false },
    { id: "action", defaultVisible: false },
    { id: "audioNote", defaultVisible: false },
];

export function defaultVisibleColumns(): Set<StoryboardTableColumnId> {
    return new Set(STORYBOARD_TABLE_COLUMNS.filter((column) => column.defaultVisible).map((column) => column.id));
}

export type StoryboardTableFilter = {
    /** 关键词：匹配画面描述/场景/说话人/台词（大小写不敏感）。 */
    query?: string;
    state?: StoryboardShotState | "all";
    sceneRef?: string | "all";
    /** 只看缺合成提示词（分镜图/运动任一缺失）的镜头。 */
    onlyMissingPrompt?: boolean;
    /** 只看未锚定任何资产的镜头。 */
    onlyUnanchored?: boolean;
};

export function filterStoryboardShots(shots: readonly StoryboardShotMirror[], filter: StoryboardTableFilter): StoryboardShotMirror[] {
    const query = filter.query?.trim().toLowerCase();
    return (shots ?? []).filter((shot) => {
        if (filter.state && filter.state !== "all" && shot.state !== filter.state) return false;
        if (filter.sceneRef && filter.sceneRef !== "all" && (shot.sceneRef ?? "") !== filter.sceneRef) return false;
        if (filter.onlyMissingPrompt && shot.imagePrompt?.trim() && shot.motionPrompt?.trim()) return false;
        if (filter.onlyUnanchored && (shot.subjectIds?.length ?? 0) > 0) return false;
        if (query) {
            const haystack = [shot.title, shot.sceneRef, shot.speaker, shot.dialogue, shot.composition, shot.narrative, shot.cameraMovement, shot.action].filter(Boolean).join("\n").toLowerCase();
            if (!haystack.includes(query)) return false;
        }
        return true;
    });
}

/** 表格里出现过的场景引用（去重、保序），供筛选下拉。 */
export function listStoryboardSceneRefs(shots: readonly StoryboardShotMirror[]): string[] {
    return [...new Set((shots ?? []).map((shot) => shot.sceneRef?.trim()).filter((ref): ref is string => Boolean(ref)))];
}

export type StoryboardTablePage = { rows: StoryboardShotMirror[]; page: number; pageCount: number; total: number };

/** 分页切片：page 从 1 起并夹到合法范围；空表 pageCount 为 1。 */
export function paginateStoryboardShots(shots: readonly StoryboardShotMirror[], page: number, pageSize: number = STORYBOARD_TABLE_PAGE_SIZE): StoryboardTablePage {
    const total = shots?.length ?? 0;
    const size = Math.max(1, Math.floor(pageSize) || STORYBOARD_TABLE_PAGE_SIZE);
    const pageCount = Math.max(1, Math.ceil(total / size));
    const clamped = Math.min(pageCount, Math.max(1, Math.floor(page) || 1));
    return { rows: (shots ?? []).slice((clamped - 1) * size, clamped * size), page: clamped, pageCount, total };
}

/** 可在表格里直编的镜头字段（no 由重排管理、产物引用由填充/生成管理，不开放直编）。 */
export type StoryboardEditableField = "title" | "shotSize" | "duration" | "sceneRef" | "speaker" | "dialogue" | "state" | "imagePrompt" | "motionPrompt" | "composition" | "narrative" | "cameraMovement" | "action" | "audioNote" | "production";

const SHOT_STATES: readonly StoryboardShotState[] = ["draft", "ready", "generating", "image_done", "video_done", "failed"];

function findBoard(nodes: readonly CanvasNodeData[], boardNodeId: string) {
    const index = (nodes || []).findIndex((node) => node?.id === boardNodeId);
    if (index < 0) return null;
    const mirror = readNodeStoryboardMirror(nodes[index]);
    if (!mirror) return null;
    return { index, node: nodes[index], mirror };
}

function writeShots(nodes: readonly CanvasNodeData[], board: NonNullable<ReturnType<typeof findBoard>>, shots: StoryboardShotMirror[]): CanvasNodeData[] {
    const { mirror } = postprocessStoryboardMirror(board.mirror, {
        version: 1,
        step: board.mirror.step,
        confirmedSteps: board.mirror.confirmedSteps,
        shots,
    });
    const copy = [...nodes];
    copy[board.index] = { ...board.node, metadata: { ...board.node.metadata, storyboard: mirror } };
    return copy;
}

/**
 * 表格直编一格：value 为字符串（duration 允许文本秒数，后处理解析钳制）。
 * 空串语义：可选文本字段清空即移除该字段；title 清空拒绝（每镜必须有描述）；
 * state 必须是合法状态。值无变化时原样返回（同引用，调用方跳过写回）。
 */
export function updateStoryboardShotField(nodes: readonly CanvasNodeData[], boardNodeId: string, shotKey: string, field: StoryboardEditableField, value: string): StoryboardEditResult {
    const board = findBoard(nodes, boardNodeId);
    if (!board) return { nodes: nodes as CanvasNodeData[], error: "分镜表节点不存在或镜像无效，无法编辑" };
    const shots = board.mirror.shots;
    const targetIndex = shots.findIndex((shot, index) => storyboardShotKey(shot, index) === shotKey);
    if (targetIndex < 0) return { nodes: nodes as CanvasNodeData[], error: "镜头不存在（可能已被删除），请刷新后重试" };
    const target = shots[targetIndex];
    const trimmed = value.trim();
    if (field === "title" && !trimmed) {
        return { nodes: nodes as CanvasNodeData[], error: `第 ${target.no} 镜的画面描述不能为空（每镜必须有描述）` };
    }
    if (field === "state" && !SHOT_STATES.includes(trimmed as StoryboardShotState)) {
        return { nodes: nodes as CanvasNodeData[], error: `镜头状态不合法：${value}` };
    }
    const nextShot: StoryboardShotMirror = { ...target };
    if (field === "duration") {
        if (!trimmed) nextShot.duration = undefined;
        else {
            const seconds = Number(trimmed.replace(/[^0-9.]/g, ""));
            if (!Number.isFinite(seconds) || seconds <= 0) return { nodes: nodes as CanvasNodeData[], error: `时长无法解析：${value}（填秒数，如 8）` };
            nextShot.duration = seconds;
        }
    } else if (field === "state") {
        nextShot.state = trimmed as StoryboardShotState;
    } else {
        nextShot[field] = trimmed || undefined;
    }
    if (JSON.stringify(nextShot) === JSON.stringify(target)) return { nodes: nodes as CanvasNodeData[] };
    const nextShots = shots.map((shot, index) => (index === targetIndex ? nextShot : shot));
    return { nodes: writeShots(nodes, board, nextShots) };
}

/**
 * 锚定/取消锚定一个主体到某镜（资产图锚定关系的写入点）：subjectIds 去重保序，
 * 取消最后一个锚定时整字段移除。无变化原样返回（同引用）。
 */
export function setStoryboardShotSubjectAnchor(nodes: readonly CanvasNodeData[], boardNodeId: string, shotKey: string, subjectId: string, anchored: boolean): StoryboardEditResult {
    const board = findBoard(nodes, boardNodeId);
    if (!board) return { nodes: nodes as CanvasNodeData[], error: "分镜表节点不存在或镜像无效，无法锚定资产" };
    if (!subjectId.trim()) return { nodes: nodes as CanvasNodeData[], error: "主体 id 为空，无法锚定" };
    const shots = board.mirror.shots;
    const targetIndex = shots.findIndex((shot, index) => storyboardShotKey(shot, index) === shotKey);
    if (targetIndex < 0) return { nodes: nodes as CanvasNodeData[], error: "镜头不存在（可能已被删除），请刷新后重试" };
    const current = shots[targetIndex].subjectIds ?? [];
    const next = anchored ? [...new Set([...current, subjectId])] : current.filter((id) => id !== subjectId);
    if (next.length === current.length && next.every((id, index) => id === current[index])) return { nodes: nodes as CanvasNodeData[] };
    const nextShots = shots.map((shot, index) => (index === targetIndex ? { ...shot, subjectIds: next.length ? next : undefined } : shot));
    return { nodes: writeShots(nodes, board, nextShots) };
}
