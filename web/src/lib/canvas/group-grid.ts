/**
 * 分镜组/宫格与分组整理（ComfyReel 第三批泳道 C）：全图片组转宫格（行列≤25 格、
 * 空格填充、序号显隐、转回普通组）、宫格批量生图计划、宫格拼图几何（间距+2K
 * 上限口径）、组内整理布局/成员调序、组内重新生成范围、按序拼接成片（建分镜
 * 镜像节点供时间线消费）、组存工具箱预设（封面/名称/标签/备注，版本化存储+
 * 迁移）。全部纯逻辑：不发请求、不碰 DOM；拼图只算几何，绘制由组件层用
 * canvas 执行并把实际输出尺寸显形。
 *
 * 成员顺序口径：metadata.groupOrder（整数，越小越靠前）；无 groupOrder 的老成员
 * 按节点列表序兜底。调序/整理布局/转宫格都会把顺序写实 groupOrder，后续操作
 * 不再依赖位置猜测。
 */

import { fitGroupFrames } from "./group-actions";
import type { StoryboardMirror } from "./storyboard-mirror";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

// ---------------------------------------------------------------- 宫格状态

export const GRID_MAX_CELLS = 25;

export type StoryboardGridState = {
    version: 1;
    rows: number;
    cols: number;
    /** 空格填充：成员少于 rows*cols 时补空图片节点占位（可后续生图填充）。 */
    fillEmpty: boolean;
    showIndex: boolean;
};

/** 宫格状态消毒：行列钳制 1..25 且总格数 ≤25；结构坏了返回 undefined（当普通组）。 */
export function sanitizeStoryboardGrid(value: unknown): StoryboardGridState | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>;
    if (raw.version !== 1) return undefined;
    const rows = typeof raw.rows === "number" && Number.isFinite(raw.rows) ? Math.round(raw.rows) : NaN;
    const cols = typeof raw.cols === "number" && Number.isFinite(raw.cols) ? Math.round(raw.cols) : NaN;
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 1 || cols < 1 || rows > GRID_MAX_CELLS || cols > GRID_MAX_CELLS) return undefined;
    if (rows * cols > GRID_MAX_CELLS) return undefined;
    return { version: 1, rows, cols, fillEmpty: raw.fillEmpty === true, showIndex: raw.showIndex !== false };
}

/** 按成员数建议宫格行列（尽量方正，总格数 ≤25）。 */
export function suggestGridShape(count: number): { rows: number; cols: number } {
    const cells = Math.min(GRID_MAX_CELLS, Math.max(1, Math.floor(count) || 1));
    const cols = Math.ceil(Math.sqrt(cells));
    const rows = Math.ceil(cells / cols);
    return { rows, cols };
}

export type GroupMembers = { group: CanvasNodeData; members: CanvasNodeData[] };

/** 组成员按 groupOrder（缺省按节点列表序）排序取出；组不存在返回 null。 */
export function orderedGroupMembers(nodes: readonly CanvasNodeData[], groupId: string): GroupMembers | null {
    const group = (nodes || []).find((node) => node?.id === groupId && node.type === CanvasNodeType.Group);
    if (!group) return null;
    const members = (nodes || [])
        .map((node, index) => ({ node, index }))
        .filter(({ node }) => node.type !== CanvasNodeType.Group && node.metadata?.groupId === groupId)
        .sort((a, b) => {
            const orderA = typeof a.node.metadata?.groupOrder === "number" ? a.node.metadata.groupOrder : a.index;
            const orderB = typeof b.node.metadata?.groupOrder === "number" ? b.node.metadata.groupOrder : b.index;
            return orderA - orderB || a.index - b.index;
        })
        .map(({ node }) => node);
    return { group, members };
}

export type GridConvertResult = { nodes: CanvasNodeData[]; error?: "not_found" | "not_all_images" | "too_many" | "empty" };

const GRID_GAP = 16;
const GRID_PADDING = 32;

/**
 * 全图片组转宫格：成员必须全是图片节点且 ≤25 个；按当前成员序排进
 * rows×cols 网格（格尺寸取成员最大宽高，成员等比缩放进格内居中——只改
 * 位置与显示尺寸，不动图片数据），fillEmpty 时补空图片节点占满空格，
 * showIndex 时给成员写 gridBadge 序号。转回普通组走 clearStoryboardGrid。
 */
export function convertGroupToGrid(nodes: readonly CanvasNodeData[], groupId: string, shape: { rows: number; cols: number; fillEmpty: boolean; showIndex: boolean }, createId: () => string, emptyTitle: string): GridConvertResult {
    const found = orderedGroupMembers(nodes, groupId);
    if (!found) return { nodes: nodes as CanvasNodeData[], error: "not_found" };
    const { group, members } = found;
    if (!members.length) return { nodes: nodes as CanvasNodeData[], error: "empty" };
    if (members.some((member) => member.type !== CanvasNodeType.Image)) return { nodes: nodes as CanvasNodeData[], error: "not_all_images" };
    const grid = sanitizeStoryboardGrid({ version: 1, ...shape });
    if (!grid) return { nodes: nodes as CanvasNodeData[], error: "too_many" };
    if (members.length > grid.rows * grid.cols) return { nodes: nodes as CanvasNodeData[], error: "too_many" };

    const cellWidth = Math.max(...members.map((member) => member.width));
    const cellHeight = Math.max(...members.map((member) => member.height));
    const originX = group.position.x + GRID_PADDING;
    const originY = group.position.y + GRID_PADDING;
    const placed = new Map<string, CanvasNodeData>();
    const cellPosition = (index: number) => ({
        x: originX + (index % grid.cols) * (cellWidth + GRID_GAP),
        y: originY + Math.floor(index / grid.cols) * (cellHeight + GRID_GAP),
    });
    members.forEach((member, index) => {
        const cell = cellPosition(index);
        const scale = Math.min(cellWidth / member.width, cellHeight / member.height, 1);
        const width = Math.round(member.width * scale);
        const height = Math.round(member.height * scale);
        placed.set(member.id, {
            ...member,
            position: { x: cell.x + (cellWidth - width) / 2, y: cell.y + (cellHeight - height) / 2 },
            width,
            height,
            metadata: { ...member.metadata, groupOrder: index, gridBadge: grid.showIndex ? index + 1 : undefined },
        });
    });
    const additions: CanvasNodeData[] = [];
    if (grid.fillEmpty) {
        for (let index = members.length; index < grid.rows * grid.cols; index++) {
            const cell = cellPosition(index);
            additions.push({
                id: createId(),
                type: CanvasNodeType.Image,
                title: emptyTitle,
                position: cell,
                width: cellWidth,
                height: cellHeight,
                metadata: { content: "", status: "idle", groupId, groupOrder: index, gridBadge: grid.showIndex ? index + 1 : undefined },
            });
        }
    }
    const next = (nodes as CanvasNodeData[]).map((node) => {
        if (node.id === groupId) return { ...node, metadata: { ...node.metadata, storyboardGrid: grid } };
        return placed.get(node.id) || node;
    });
    return { nodes: fitGroupFrames([...next, ...additions]) };
}

/** 宫格转回普通组：清宫格状态与序号徽标，成员位置/顺序保留。 */
export function clearStoryboardGrid(nodes: readonly CanvasNodeData[], groupId: string): CanvasNodeData[] {
    let changed = false;
    const next = (nodes as CanvasNodeData[]).map((node) => {
        if (node.id === groupId && node.metadata?.storyboardGrid) {
            changed = true;
            return { ...node, metadata: { ...node.metadata, storyboardGrid: undefined } };
        }
        if (node.metadata?.groupId === groupId && node.metadata?.gridBadge !== undefined) {
            changed = true;
            return { ...node, metadata: { ...node.metadata, gridBadge: undefined } };
        }
        return node;
    });
    return changed ? next : (nodes as CanvasNodeData[]);
}

/** 序号显隐切换：只改徽标与 grid.showIndex，不动布局。 */
export function setGridShowIndex(nodes: readonly CanvasNodeData[], groupId: string, showIndex: boolean): CanvasNodeData[] {
    const found = orderedGroupMembers(nodes, groupId);
    if (!found) return nodes as CanvasNodeData[];
    const grid = sanitizeStoryboardGrid(found.group.metadata?.storyboardGrid);
    if (!grid) return nodes as CanvasNodeData[];
    const orderById = new Map(found.members.map((member, index) => [member.id, index]));
    return (nodes as CanvasNodeData[]).map((node) => {
        if (node.id === groupId) return { ...node, metadata: { ...node.metadata, storyboardGrid: { ...grid, showIndex } } };
        const order = orderById.get(node.id);
        if (order === undefined) return node;
        return { ...node, metadata: { ...node.metadata, gridBadge: showIndex ? order + 1 : undefined } };
    });
}

// ---------------------------------------------------------------- 整理布局/调序

export type GroupLayoutKind = "grid" | "horizontal" | "vertical";

/**
 * 组内整理布局：按成员序排宫格（方正）/水平一行/垂直一列，成员尺寸不变，
 * 左上对齐到组框内边距处，组框随成员重算；同时把 groupOrder 写实。
 */
export function layoutGroupMembers(nodes: readonly CanvasNodeData[], groupId: string, kind: GroupLayoutKind): CanvasNodeData[] {
    const found = orderedGroupMembers(nodes, groupId);
    if (!found || !found.members.length) return nodes as CanvasNodeData[];
    const { group, members } = found;
    const originX = group.position.x + GRID_PADDING;
    const originY = group.position.y + GRID_PADDING;
    const cellWidth = Math.max(...members.map((member) => member.width));
    const cellHeight = Math.max(...members.map((member) => member.height));
    const cols = kind === "horizontal" ? members.length : kind === "vertical" ? 1 : Math.ceil(Math.sqrt(members.length));
    const placed = new Map<string, CanvasNodeData>();
    members.forEach((member, index) => {
        const column = index % cols;
        const row = Math.floor(index / cols);
        placed.set(member.id, {
            ...member,
            position: { x: originX + column * (cellWidth + GRID_GAP), y: originY + row * (cellHeight + GRID_GAP) },
            metadata: { ...member.metadata, groupOrder: index },
        });
    });
    return fitGroupFrames((nodes as CanvasNodeData[]).map((node) => placed.get(node.id) || node));
}

/** 成员调序：把成员在组内序中移动 delta 位（钳制到边界），写实全部 groupOrder。 */
export function moveGroupMember(nodes: readonly CanvasNodeData[], groupId: string, memberId: string, delta: number): CanvasNodeData[] {
    const found = orderedGroupMembers(nodes, groupId);
    if (!found) return nodes as CanvasNodeData[];
    const order = found.members.map((member) => member.id);
    const from = order.indexOf(memberId);
    if (from < 0) return nodes as CanvasNodeData[];
    const to = Math.min(order.length - 1, Math.max(0, from + delta));
    if (to === from) return nodes as CanvasNodeData[];
    order.splice(from, 1);
    order.splice(to, 0, memberId);
    const orderById = new Map(order.map((id, index) => [id, index]));
    return (nodes as CanvasNodeData[]).map((node) => {
        const nextOrder = orderById.get(node.id);
        return nextOrder === undefined ? node : { ...node, metadata: { ...node.metadata, groupOrder: nextOrder } };
    });
}

// ---------------------------------------------------------------- 智能排序

export type GroupSortMode = "filename" | "reading" | "created";

/** 文件名自然序：数字段按数值比（镜2 < 镜10），其余按本地化字符串比；标题相同按 id 稳定。 */
export function compareNaturalTitle(a: string, b: string): number {
    const chunks = (value: string) => value.split(/(\d+)/).filter(Boolean);
    const left = chunks(a || "");
    const right = chunks(b || "");
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
        const x = left[index] ?? "";
        const y = right[index] ?? "";
        if (x === y) continue;
        if (/^\d+$/.test(x) && /^\d+$/.test(y)) return Number(x) - Number(y);
        return x.localeCompare(y, "zh-Hans-CN", { numeric: true });
    }
    return 0;
}

/**
 * 位置阅读序：先按行分带（y 差小于两者较小高度的一半视为同一行），
 * 行内按 x 从左到右；同行判定用成员自身高度，避免固定阈值在不同尺寸下失真。
 */
export function compareReadingOrder(a: CanvasNodeData, b: CanvasNodeData): number {
    const band = Math.min(a.height, b.height) / 2;
    if (Math.abs(a.position.y - b.position.y) > band) return a.position.y - b.position.y;
    return a.position.x - b.position.x || a.position.y - b.position.y;
}

/**
 * 智能排序（LibTV 对照补齐）：一键按文件名序/节点位置阅读序/创建时间
 * 重排组内顺序，写实 groupOrder（宫格组同步序号徽标并按新序重排格位）。
 * 创建时间口径：节点无 createdAt 字段，节点列表序即加入画布的先后序，
 * 以此为创建序（与 orderedGroupMembers 老成员兜底同口径），不虚构时间戳。
 */
export function sortGroupMembers(nodes: readonly CanvasNodeData[], groupId: string, mode: GroupSortMode, createId: () => string = () => `grid-fill-${Math.random().toString(36).slice(2, 9)}`, emptyTitle = ""): CanvasNodeData[] {
    const found = orderedGroupMembers(nodes, groupId);
    if (!found || found.members.length < 2) return nodes as CanvasNodeData[];
    const listIndex = new Map((nodes as CanvasNodeData[]).map((node, index) => [node.id, index]));
    const sorted = [...found.members].sort((a, b) => {
        if (mode === "filename") return compareNaturalTitle(a.title || "", b.title || "") || (listIndex.get(a.id) ?? 0) - (listIndex.get(b.id) ?? 0);
        if (mode === "reading") return compareReadingOrder(a, b) || (listIndex.get(a.id) ?? 0) - (listIndex.get(b.id) ?? 0);
        return (listIndex.get(a.id) ?? 0) - (listIndex.get(b.id) ?? 0);
    });
    const orderById = new Map(sorted.map((member, index) => [member.id, index]));
    const grid = sanitizeStoryboardGrid(found.group.metadata?.storyboardGrid);
    const reordered = (nodes as CanvasNodeData[]).map((node) => {
        const order = orderById.get(node.id);
        if (order === undefined) return node;
        return { ...node, metadata: { ...node.metadata, groupOrder: order, ...(grid ? { gridBadge: grid.showIndex ? order + 1 : undefined } : {}) } };
    });
    if (!grid) return reordered;
    // 宫格组：按新序重排格位（不补空格，成员数不变）；重排失败（如成员超格）保留仅顺序的结果并由上层显形。
    const relaid = convertGroupToGrid(reordered, groupId, { rows: grid.rows, cols: grid.cols, fillEmpty: false, showIndex: grid.showIndex }, createId, emptyTitle);
    return relaid.error ? reordered : relaid.nodes;
}

// ---------------------------------------------------------------- 批量生图/重生成范围

export type GroupGenerateScope = "all" | "pending";

export type GroupGenerateItem = { nodeId: string; title: string; mode: "image" | "video" | "text" | "audio"; prompt: string };
export type GroupGeneratePlan = { items: GroupGenerateItem[]; skipped: Array<{ nodeId: string; title: string; reason: "no_prompt" | "already_done" | "not_runnable" }> };

function memberHasMedia(member: CanvasNodeData): boolean {
    return Boolean(member.metadata?.content || member.metadata?.storageKey || member.metadata?.images?.some((image) => image.content || image.storageKey) || member.metadata?.texts?.some((text) => text.content));
}

/**
 * 组内（重新）生成计划：成员里的生成入口（配置节点或带 generationMode 的节点，
 * 与 planGroupRun 同口径）按范围筛选——all 全部、pending 仅未完成（入口自身
 * 无媒体产物或状态 error/idle；已有成功产物的入口在 pending 下跳过并显形）。
 * 无提示词入口两种范围都跳过显形。纯素材成员不进计划也不进 skipped 噪声，
 * 除非宫格语境（见 planGridBatchGenerate）。
 */
export function planGroupRegenerate(nodes: readonly CanvasNodeData[], groupId: string, scope: GroupGenerateScope): GroupGeneratePlan {
    const found = orderedGroupMembers(nodes, groupId);
    const items: GroupGenerateItem[] = [];
    const skipped: GroupGeneratePlan["skipped"] = [];
    if (!found) return { items, skipped };
    for (const member of found.members) {
        const isConfig = member.type === CanvasNodeType.Config;
        const mode = member.metadata?.generationMode;
        if (!isConfig && !mode) continue;
        const prompt = (member.metadata?.composerContent ?? member.metadata?.prompt ?? "").trim();
        if (!prompt) {
            skipped.push({ nodeId: member.id, title: member.title, reason: "no_prompt" });
            continue;
        }
        const done = member.metadata?.status === "success" || memberHasMedia(member);
        if (scope === "pending" && done && member.metadata?.status !== "error") {
            skipped.push({ nodeId: member.id, title: member.title, reason: "already_done" });
            continue;
        }
        items.push({ nodeId: member.id, title: member.title, mode: mode || "image", prompt });
    }
    return { items, skipped };
}

export type GridBatchItem = { nodeId: string; title: string; prompt: string; index: number };
export type GridBatchPlan = { items: GridBatchItem[]; counts: { total: number; pending: number; done: number; failed: number; noPrompt: number } };

/**
 * 分镜组/宫格批量生图计划（宫格语境）：成员图片节点按序，scope=all 生成全部
 * 带提示词的格，scope=pending 仅未生成/失败的格；计数反馈（总格/待生成/
 * 已完成/失败/无提示词）一次算齐。无提示词的格不派发但计入 noPrompt 显形。
 */
export function planGridBatchGenerate(nodes: readonly CanvasNodeData[], groupId: string, scope: GroupGenerateScope): GridBatchPlan {
    const found = orderedGroupMembers(nodes, groupId);
    const members = (found?.members || []).filter((member) => member.type === CanvasNodeType.Image);
    const items: GridBatchItem[] = [];
    const counts = { total: members.length, pending: 0, done: 0, failed: 0, noPrompt: 0 };
    members.forEach((member, index) => {
        const hasMedia = memberHasMedia(member);
        const failed = member.metadata?.status === "error";
        if (failed) counts.failed++;
        else if (hasMedia) counts.done++;
        else counts.pending++;
        const prompt = (member.metadata?.composerContent ?? member.metadata?.prompt ?? "").trim();
        if (!prompt) {
            counts.noPrompt++;
            return;
        }
        if (scope === "pending" && hasMedia && !failed) return;
        items.push({ nodeId: member.id, title: member.title, prompt, index });
    });
    return { items, counts };
}

// ---------------------------------------------------------------- 宫格拼图几何

export const COMPOSE_MAX_EDGE = 2048; // 2K 口径：长边上限 2048px

export type ComposeCell = { nodeId: string; index: number; x: number; y: number; width: number; height: number; sourceWidth: number; sourceHeight: number };
export type ComposeGeometry = {
    rows: number;
    cols: number;
    gap: number;
    /** 实际输出尺寸（已按 2K 长边上限缩放；未超限时为原拼合尺寸）。 */
    width: number;
    height: number;
    /** 未缩放的拼合尺寸（显形口径：达不到/超过 2K 时明示实际值）。 */
    naturalWidth: number;
    naturalHeight: number;
    scale: number;
    cells: ComposeCell[];
};

/**
 * 分镜组/宫格拼成一张图的几何：按行列与间距排格，格尺寸取成员自然尺寸
 * （naturalWidth/Height，缺省用节点显示尺寸）的最大值，成员等比 contain
 * 进格居中；总尺寸长边超 2048 时整体等比缩到 2048（scale<1），实际输出
 * 尺寸与未缩放尺寸都返回供 UI 明示。成员数超过 rows*cols 时只拼前
 * rows*cols 个（调用方应先按宫格状态传参）。
 */
export function composeGridGeometry(members: readonly CanvasNodeData[], shape: { rows: number; cols: number; gap: number }): ComposeGeometry {
    const rows = Math.max(1, Math.floor(shape.rows) || 1);
    const cols = Math.max(1, Math.floor(shape.cols) || 1);
    const gap = Math.max(0, Math.floor(shape.gap) || 0);
    const used = members.slice(0, rows * cols);
    const sourceSize = (member: CanvasNodeData) => ({
        width: member.metadata?.naturalWidth || member.width || 1,
        height: member.metadata?.naturalHeight || member.height || 1,
    });
    const cellWidth = used.length ? Math.max(...used.map((member) => sourceSize(member).width)) : 1;
    const cellHeight = used.length ? Math.max(...used.map((member) => sourceSize(member).height)) : 1;
    const naturalWidth = cols * cellWidth + (cols - 1) * gap;
    const naturalHeight = rows * cellHeight + (rows - 1) * gap;
    const scale = Math.min(1, COMPOSE_MAX_EDGE / Math.max(naturalWidth, naturalHeight));
    const cells = used.map((member, index) => {
        const source = sourceSize(member);
        const fit = Math.min(cellWidth / source.width, cellHeight / source.height);
        const width = source.width * fit * scale;
        const height = source.height * fit * scale;
        const cellX = (index % cols) * (cellWidth + gap) * scale;
        const cellY = Math.floor(index / cols) * (cellHeight + gap) * scale;
        return {
            nodeId: member.id,
            index,
            x: cellX + (cellWidth * scale - width) / 2,
            y: cellY + (cellHeight * scale - height) / 2,
            width,
            height,
            sourceWidth: source.width,
            sourceHeight: source.height,
        };
    });
    return {
        rows,
        cols,
        gap,
        width: Math.round(naturalWidth * scale),
        height: Math.round(naturalHeight * scale),
        naturalWidth,
        naturalHeight,
        scale,
        cells,
    };
}

// ---------------------------------------------------------------- 按序拼接成片

export type SpliceBuildResult = { node: CanvasNodeData; shotCount: number; skipped: Array<{ nodeId: string; title: string; reason: "not_media" | "no_media" }> };

/**
 * 组内片段按序拼接成片：建一个带分镜镜像的文本节点（每镜引用组内视频/图片
 * 成员），既有时间线面板（assembleFilmSequence）与剪映/Premiere 导出直接
 * 消费——不新造剪辑子系统。非媒体成员与无媒体成员跳过并显形。
 */
export function buildSpliceNode(nodes: readonly CanvasNodeData[], groupId: string, options: { title: string; position: { x: number; y: number }; createId: () => string }): SpliceBuildResult | null {
    const found = orderedGroupMembers(nodes, groupId);
    if (!found) return null;
    const skipped: SpliceBuildResult["skipped"] = [];
    const shots: StoryboardMirror["shots"] = [];
    for (const member of found.members) {
        if (member.type !== CanvasNodeType.Video && member.type !== CanvasNodeType.Image) {
            skipped.push({ nodeId: member.id, title: member.title, reason: "not_media" });
            continue;
        }
        if (!memberHasMedia(member)) {
            skipped.push({ nodeId: member.id, title: member.title, reason: "no_media" });
            continue;
        }
        const no = shots.length + 1;
        shots.push({
            id: `splice-${member.id}`,
            no,
            title: member.title,
            duration: member.metadata?.durationMs ? Math.min(15, Math.max(5, Math.round(member.metadata.durationMs / 1000))) : undefined,
            imageNodeId: member.type === CanvasNodeType.Image ? member.id : undefined,
            videoNodeId: member.type === CanvasNodeType.Video ? member.id : undefined,
            state: member.type === CanvasNodeType.Video ? "video_done" : "image_done",
        });
    }
    const node: CanvasNodeData = {
        id: options.createId(),
        type: CanvasNodeType.Text,
        title: options.title,
        position: options.position,
        width: 340,
        height: 240,
        metadata: {
            content: shots.map((shot) => `${shot.no}. ${shot.title || ""}`).join("\n"),
            status: "idle",
            fontSize: 14,
            storyboard: { version: 1, step: 4, confirmedSteps: [], shots },
        },
    };
    return { node, shotCount: shots.length, skipped };
}

// ---------------------------------------------------------------- 组存工具箱预设

export const GROUP_PRESETS_STORAGE_KEY = "xhcy-canvas:group_presets";
export const GROUP_PRESETS_VERSION = 1;
export const MAX_GROUP_PRESETS = 100;

export type GroupPreset = {
    id: string;
    name: string;
    tags: string[];
    note?: string;
    /** 封面：首个有媒体成员的 storageKey/content（引用不复制图片数据）。 */
    coverStorageKey?: string;
    coverContent?: string;
    createdAt: string;
    updatedAt: string;
    /** 组框尺寸与成员快照（相对组框左上的偏移；媒体只存引用）。 */
    group: { title: string; width: number; height: number; groupColor?: string; storyboardGrid?: StoryboardGridState };
    members: Array<{ node: CanvasNodeData; offsetX: number; offsetY: number }>;
    connections: Array<{ fromIndex: number; toIndex: number }>;
};

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const cleanText = (value: unknown, max = 200): string | undefined => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);

/** 把当前组快照成预设（成员深拷贝去 groupId 归属由实例化时重写；连线只收组内边）。 */
export function snapshotGroupPreset(nodes: readonly CanvasNodeData[], connections: readonly CanvasConnection[], groupId: string, meta: { id: string; name: string; tags: string[]; note?: string; now: string }): GroupPreset | null {
    const found = orderedGroupMembers(nodes, groupId);
    if (!found || !found.members.length) return null;
    const { group, members } = found;
    const indexById = new Map(members.map((member, index) => [member.id, index]));
    const cover = members.find((member) => member.metadata?.storageKey || member.metadata?.content);
    return {
        id: meta.id,
        name: meta.name.trim() || group.title,
        tags: [...new Set(meta.tags.map((tag) => tag.trim()).filter(Boolean))].slice(0, 20),
        note: cleanText(meta.note, 500),
        coverStorageKey: cover?.metadata?.storageKey,
        coverContent: cover?.metadata?.content && !cover.metadata.content.startsWith("data:") ? cover.metadata.content : undefined,
        createdAt: meta.now,
        updatedAt: meta.now,
        group: {
            title: group.title,
            width: group.width,
            height: group.height,
            groupColor: group.metadata?.groupColor,
            storyboardGrid: sanitizeStoryboardGrid(group.metadata?.storyboardGrid),
        },
        members: members.map((member) => ({
            node: JSON.parse(JSON.stringify(member)) as CanvasNodeData,
            offsetX: member.position.x - group.position.x,
            offsetY: member.position.y - group.position.y,
        })),
        connections: (connections || []).filter((conn) => indexById.has(conn.fromNodeId) && indexById.has(conn.toNodeId)).map((conn) => ({ fromIndex: indexById.get(conn.fromNodeId)!, toIndex: indexById.get(conn.toNodeId)! })),
    };
}

function sanitizeGroupPreset(raw: unknown): GroupPreset | null {
    if (!isRecord(raw)) return null;
    const id = cleanText(raw.id, 128);
    const name = cleanText(raw.name, 200);
    if (!id || !name || !isRecord(raw.group) || !Array.isArray(raw.members) || !raw.members.length) return null;
    const members: GroupPreset["members"] = [];
    for (const item of raw.members) {
        if (!isRecord(item) || !isRecord(item.node)) return null;
        const node = item.node as unknown as CanvasNodeData;
        if (typeof node.id !== "string" || typeof node.type !== "string" || !isRecord(node.position)) return null;
        members.push({
            node,
            offsetX: typeof item.offsetX === "number" && Number.isFinite(item.offsetX) ? item.offsetX : 0,
            offsetY: typeof item.offsetY === "number" && Number.isFinite(item.offsetY) ? item.offsetY : 0,
        });
    }
    const connections = (Array.isArray(raw.connections) ? raw.connections : []).filter(
        (conn): conn is { fromIndex: number; toIndex: number } =>
            isRecord(conn) &&
            Number.isInteger(conn.fromIndex) &&
            Number.isInteger(conn.toIndex) &&
            (conn.fromIndex as number) >= 0 &&
            (conn.toIndex as number) >= 0 &&
            (conn.fromIndex as number) < members.length &&
            (conn.toIndex as number) < members.length,
    );
    return {
        id,
        name,
        tags: Array.isArray(raw.tags)
            ? raw.tags
                  .filter((tag): tag is string => typeof tag === "string" && Boolean(tag.trim()))
                  .map((tag) => tag.trim())
                  .slice(0, 20)
            : [],
        note: cleanText(raw.note, 500),
        coverStorageKey: cleanText(raw.coverStorageKey, 512),
        coverContent: cleanText(raw.coverContent, 2048),
        createdAt: cleanText(raw.createdAt, 64) || "",
        updatedAt: cleanText(raw.updatedAt, 64) || "",
        group: {
            title: cleanText(raw.group.title, 200) || name,
            width: typeof raw.group.width === "number" && raw.group.width > 0 ? raw.group.width : 760,
            height: typeof raw.group.height === "number" && raw.group.height > 0 ? raw.group.height : 480,
            groupColor: cleanText(raw.group.groupColor, 32),
            storyboardGrid: sanitizeStoryboardGrid(raw.group.storyboardGrid),
        },
        members,
        connections,
    };
}

export type GroupPresetsEnvelope = { version: typeof GROUP_PRESETS_VERSION; presets: GroupPreset[] };
export type GroupPresetsParseResult = { presets: GroupPreset[]; corrupt: boolean; migrated: boolean };

/**
 * 预设存储解析（版本化+迁移）：当前信封 {version:1, presets:[...]}；
 * v0 形态为裸数组（无信封）→ 迁移为 v1；版本不识别/结构损坏整份拒绝
 * （corrupt=true，调用方只读保护原文，不覆盖）；单个预设损坏只丢该条。
 */
export function parseGroupPresets(raw: string | null | undefined): GroupPresetsParseResult {
    if (!raw) return { presets: [], corrupt: false, migrated: false };
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return { presets: [], corrupt: true, migrated: false };
    }
    if (Array.isArray(parsed)) {
        const presets = parsed
            .map(sanitizeGroupPreset)
            .filter((preset): preset is GroupPreset => Boolean(preset))
            .slice(0, MAX_GROUP_PRESETS);
        return { presets, corrupt: false, migrated: true };
    }
    if (!isRecord(parsed) || parsed.version !== GROUP_PRESETS_VERSION || !Array.isArray(parsed.presets)) {
        return { presets: [], corrupt: true, migrated: false };
    }
    const presets = parsed.presets
        .map(sanitizeGroupPreset)
        .filter((preset): preset is GroupPreset => Boolean(preset))
        .slice(0, MAX_GROUP_PRESETS);
    return { presets, corrupt: false, migrated: false };
}

export function serializeGroupPresets(presets: readonly GroupPreset[]): string {
    const envelope: GroupPresetsEnvelope = { version: GROUP_PRESETS_VERSION, presets: presets.slice(0, MAX_GROUP_PRESETS) as GroupPreset[] };
    return JSON.stringify(envelope);
}

/** 预设实例化：新组 id + 成员新 id 落到 origin，groupId/groupOrder 重写，组内连线按下标重连。 */
export function instantiateGroupPreset(
    preset: GroupPreset,
    options: { origin: { x: number; y: number }; createId: (kind: "group" | "member" | "connection", index?: number) => string },
): { nodes: CanvasNodeData[]; connections: CanvasConnection[]; groupId: string } {
    const groupId = options.createId("group");
    const memberIds = preset.members.map((_, index) => options.createId("member", index));
    const nodes: CanvasNodeData[] = [
        {
            id: groupId,
            type: CanvasNodeType.Group,
            title: preset.group.title,
            position: { ...options.origin },
            width: preset.group.width,
            height: preset.group.height,
            metadata: { status: "idle", groupColor: preset.group.groupColor, storyboardGrid: preset.group.storyboardGrid },
        },
        ...preset.members.map((member, index) => ({
            ...member.node,
            id: memberIds[index],
            position: { x: options.origin.x + member.offsetX, y: options.origin.y + member.offsetY },
            metadata: { ...member.node.metadata, groupId, groupOrder: index },
        })),
    ];
    const connections = preset.connections.map((conn, index) => ({
        id: options.createId("connection", index),
        fromNodeId: memberIds[conn.fromIndex],
        toNodeId: memberIds[conn.toIndex],
    }));
    return { nodes: fitGroupFrames(nodes), connections, groupId };
}
