/**
 * 交付快照与补交差异（C3）：用 C1 人工采用记录生成逐镜交付清单，
 * 原片包与剪映草稿共享同一份已选数据（adoptedNodesView 把采用槽镜像为
 * 节点主槽后走既有 A4/A5 链路），不依赖当前预览主槽。
 * 「已生成包」与「用户确认已交接」分开：只有 confirmDeliveryBaseline 能推进基线，
 * 下载触发、取消、写入失败、未确认部分包都不更新上次完整交付基线。
 * 清单不含密钥、签名 URL、临时 blob 地址或本地绝对路径。
 */

import { readNodeStoryboardMirror, type AdoptedTake } from "./storyboard-mirror";
import { assembleFilmSequence, type SequenceEdits } from "./sequence-model";
import { setStackPrimary } from "./result-stack";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export type ShotRef = { projectId: string; boardNodeId: string; shotId: string };

export type DeliveryRow = ShotRef &
    AdoptedTake & {
        /** 镜号（展示/点名用，身份以 shotId 为准）。 */
        shotNo: number;
        title?: string;
        /** 交付顺序（0 起，按分镜/时间线序）。 */
        order: number;
        /** 包内相对路径（生成时固定，同名去重）。 */
        path: string;
        /** 采用素材实测时长（毫秒）；0 = 未核实，严格交付须拦截。 */
        durationMs: number;
        /** 剪辑区间（源时长口径毫秒，分割段逐段列）。 */
        segments: { startMs: number; endMs: number }[];
    };

export type DeliveryManifest = {
    version: 1;
    projectId: string;
    boardNodeId: string;
    boardTitle?: string;
    generatedAt: string;
    rows: DeliveryRow[];
    /** 未采用/采用失效/缺素材的镜头逐条点名（完整交付时必须为空）。 */
    problems: { shotId?: string; shotNo: number; reason: "not_adopted" | "adopted_invalid" | "missing_shot_id" | "duplicate_shot_id" | "segment_out_of_range" | "duration_unverified"; detail: string }[];
    /** 同一素材被多个镜头有意复用时的提示（不判重复镜号）。 */
    sharedMedia: { storageKey: string; shotNos: number[] }[];
};

export const deliveryShotKey = (row: ShotRef) => JSON.stringify([row.projectId, row.boardNodeId, row.shotId]);

function safeName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_").trim() || "clip";
}

function extOf(storageKey: string, mimeType?: string) {
    if (mimeType?.includes("webm")) return "webm";
    if (mimeType?.includes("quicktime")) return "mov";
    const match = storageKey.match(/\.(mp4|webm|mov|mkv|m4v)$/i);
    return match ? match[1].toLowerCase() : "mp4";
}

/**
 * 生成交付清单快照：只收明确采用且素材身份仍有效的镜头；其余逐条进 problems。
 * 顺序与剪辑区间取时间线组装（sequenceEdits）结果，与草稿同源；停用镜头不进交付。
 */
export function buildDeliveryManifest(input: {
    projectId: string;
    boardNodeId: string;
    nodes: readonly CanvasNodeData[];
    sequenceEdits?: SequenceEdits;
    generatedAt?: string;
}): DeliveryManifest {
    const { projectId, boardNodeId, nodes } = input;
    const board = nodes.find((node) => node.id === boardNodeId);
    const mirror = board ? readNodeStoryboardMirror(board) : null;
    const problems: DeliveryManifest["problems"] = [];
    const rows: DeliveryRow[] = [];
    if (!mirror) {
        return { version: 1, projectId, boardNodeId, generatedAt: input.generatedAt || new Date().toISOString(), rows, problems: [{ shotNo: 0, reason: "adopted_invalid", detail: "分镜表不存在或镜像无效" }], sharedMedia: [] };
    }
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    const seenShotIds = new Set<string>();
    for (const shot of mirror.shots) {
        if (!shot.id) problems.push({ shotNo: shot.no, reason: "missing_shot_id", detail: `第 ${shot.no} 镜缺少稳定 id，无法逐镜对账` });
        else if (seenShotIds.has(shot.id)) problems.push({ shotId: shot.id, shotNo: shot.no, reason: "duplicate_shot_id", detail: `第 ${shot.no} 镜与同表另一镜共用 shotId ${shot.id}` });
        else seenShotIds.add(shot.id);
    }
    // 时间线序与分割区间：组装失败（多表归属不明等）时回落镜像序、整段区间，并在 problems 明示。
    const film = assembleFilmSequence(nodes, input.sequenceEdits, boardNodeId);
    const filmShotById = new Map((film?.shots || []).filter((shot) => shot.shotId).map((shot) => [shot.shotId as string, shot]));
    // 按时间线序稳定排序镜像镜头（重复 shotId 的两镜都保留并逐条点名，不被组装去重吞掉）。
    const filmOrder = new Map((film?.shots || []).map((filmShot, index) => [filmShot.key, index]));
    const orderedShots = film
        ? mirror.shots.map((shot, index) => ({ shot, index })).sort((a, b) => (filmOrder.get(a.shot.id || "") ?? a.index) - (filmOrder.get(b.shot.id || "") ?? b.index) || a.index - b.index).map((item) => item.shot)
        : mirror.shots;
    const usedPaths = new Set<string>(["delivery-manifest.json", "manifest.json"]);
    for (const shot of orderedShots) {
        const filmShot = shot.id ? filmShotById.get(shot.id) : undefined;
        if (filmShot && !filmShot.enabled) continue;
        const adopted = shot.review?.adopted;
        if (!shot.id) continue;
        if (!adopted) {
            problems.push({ shotId: shot.id, shotNo: shot.no, reason: "not_adopted", detail: `第 ${shot.no} 镜尚未人工采用任何版本` });
            continue;
        }
        const node = nodesById.get(adopted.nodeId);
        const slot = adopted.slotId ? node?.metadata?.videos?.find((item) => item.id === adopted.slotId) : undefined;
        const valid = Boolean(node) && (adopted.slotId ? slot?.storageKey === adopted.storageKey && slot.status !== "error" : node?.metadata?.storageKey === adopted.storageKey);
        if (!valid) {
            problems.push({ shotId: shot.id, shotNo: shot.no, reason: "adopted_invalid", detail: `第 ${shot.no} 镜采用版素材已失效（节点/候选槽/存储键对不上），未自动换版` });
            continue;
        }
        const durationMs = Math.round(slot?.durationMs ?? node?.metadata?.durationMs ?? 0);
        if (!durationMs) problems.push({ shotId: shot.id, shotNo: shot.no, reason: "duration_unverified", detail: `第 ${shot.no} 镜采用版时长未核实（无实测 durationMs）` });
        const segments = filmShot
            ? filmShot.segments.filter((segment) => segment.enabled).map((segment) => ({ startMs: Math.round(segment.sourceStartSec * 1000), endMs: Math.round(segment.sourceEndSec * 1000) }))
            : [{ startMs: 0, endMs: durationMs }];
        for (const segment of segments) {
            if (!(segment.startMs >= 0 && segment.startMs < segment.endMs && (durationMs === 0 || segment.endMs <= durationMs))) {
                problems.push({ shotId: shot.id, shotNo: shot.no, reason: "segment_out_of_range", detail: `第 ${shot.no} 镜剪辑区间 ${segment.startMs}–${segment.endMs}ms 超出采用素材时长 ${durationMs}ms` });
            }
        }
        const base = `${String(shot.no).padStart(3, "0")}-${safeName(shot.title || `镜${shot.no}`)}`;
        const ext = extOf(adopted.storageKey, slot?.mimeType || node?.metadata?.mimeType);
        let path = `${base}.${ext}`;
        for (let i = 1; usedPaths.has(path); i += 1) path = `${base}-${i}.${ext}`;
        usedPaths.add(path);
        rows.push({
            projectId,
            boardNodeId,
            shotId: shot.id,
            shotNo: shot.no,
            title: shot.title,
            order: rows.length,
            nodeId: adopted.nodeId,
            slotId: adopted.slotId,
            storageKey: adopted.storageKey,
            path,
            durationMs,
            segments,
        });
    }
    const byStorage = new Map<string, number[]>();
    for (const row of rows) byStorage.set(row.storageKey, [...(byStorage.get(row.storageKey) || []), row.shotNo]);
    const sharedMedia = [...byStorage.entries()].filter(([, shotNos]) => shotNos.length > 1).map(([storageKey, shotNos]) => ({ storageKey, shotNos }));
    return { version: 1, projectId, boardNodeId, boardTitle: board?.title, generatedAt: input.generatedAt || new Date().toISOString(), rows, problems, sharedMedia };
}

export type DeliveryDiffEntry = {
    kind: "added" | "version_changed" | "removed" | "reordered" | "segments_changed";
    shotId: string;
    shotNo: number;
    detail: string;
    /** 补交时是否需要重发该文件（调序/剪点变化不重发原片，只更新清单）。 */
    needsFile: boolean;
};

/** 与上次已确认基线比对：新增/换版/移除/调序/剪点变化逐条报；删除只记录，绝不删剪辑目录文件。 */
export function diffDeliveryManifests(previous: DeliveryManifest | null | undefined, next: DeliveryManifest): DeliveryDiffEntry[] {
    const prevByKey = new Map((previous?.rows || []).map((row) => [deliveryShotKey(row), row]));
    const nextKeys = new Set(next.rows.map(deliveryShotKey));
    const diff: DeliveryDiffEntry[] = [];
    for (const row of next.rows) {
        const prev = prevByKey.get(deliveryShotKey(row));
        if (!prev) {
            diff.push({ kind: "added", shotId: row.shotId, shotNo: row.shotNo, detail: `第 ${row.shotNo} 镜新增交付（${row.path}）`, needsFile: true });
            continue;
        }
        if (prev.storageKey !== row.storageKey || prev.slotId !== row.slotId || prev.nodeId !== row.nodeId) {
            diff.push({ kind: "version_changed", shotId: row.shotId, shotNo: row.shotNo, detail: `第 ${row.shotNo} 镜换版（${prev.path} → ${row.path}）`, needsFile: true });
            continue;
        }
        if (JSON.stringify(prev.segments) !== JSON.stringify(row.segments)) {
            diff.push({ kind: "segments_changed", shotId: row.shotId, shotNo: row.shotNo, detail: `第 ${row.shotNo} 镜剪点变化（原片不变，只更新清单/草稿）`, needsFile: false });
        } else if (prev.order !== row.order) {
            diff.push({ kind: "reordered", shotId: row.shotId, shotNo: row.shotNo, detail: `第 ${row.shotNo} 镜顺序 ${prev.order + 1} → ${row.order + 1}（原片不重发）`, needsFile: false });
        }
    }
    for (const row of previous?.rows || []) {
        if (!nextKeys.has(deliveryShotKey(row))) {
            diff.push({ kind: "removed", shotId: row.shotId, shotNo: row.shotNo, detail: `第 ${row.shotNo} 镜已移出交付（仅记录，不删除剪辑目录内已有文件 ${row.path}）`, needsFile: false });
        }
    }
    return diff.sort((a, b) => a.shotNo - b.shotNo);
}

/**
 * 采用版节点视图：克隆节点列表，把每镜采用槽镜像为该视频节点主槽、
 * 分镜镜像 videoNodeId 指向采用节点。原片导出（A4）与剪映组装（A5/B4）
 * 共用此视图，保证同源且不依赖当前预览；原节点列表不被修改。
 */
export function adoptedNodesView(nodes: readonly CanvasNodeData[], manifest: DeliveryManifest): CanvasNodeData[] {
    const rowByShotId = new Map(manifest.rows.map((row) => [row.shotId, row]));
    return nodes.map((node) => {
        if (node.id === manifest.boardNodeId) {
            const mirror = readNodeStoryboardMirror(node);
            if (!mirror) return node;
            const shots = mirror.shots.map((shot) => {
                const row = shot.id ? rowByShotId.get(shot.id) : undefined;
                return row ? { ...shot, videoNodeId: row.nodeId } : shot;
            });
            return { ...node, metadata: { ...node.metadata, storyboard: { ...mirror, shots } } };
        }
        const row = manifest.rows.find((item) => item.nodeId === node.id);
        if (!row || node.type !== CanvasNodeType.Video) return node;
        if (row.slotId) {
            const switched = setStackPrimary(node, row.slotId);
            // 采用槽 content 可能已失效但 storageKey 有效：导出按 storageKey 读文件，
            // 镜像字段以采用槽为准（setStackPrimary 要求 content 非空，空时手工镜像）。
            if (switched !== node) return switched;
            const slot = node.metadata?.videos?.find((item) => item.id === row.slotId);
            if (!slot) return node;
            return {
                ...node,
                metadata: {
                    ...node.metadata,
                    content: slot.content || "",
                    storageKey: slot.storageKey,
                    mimeType: slot.mimeType,
                    bytes: slot.bytes,
                    durationMs: slot.durationMs,
                    naturalWidth: slot.naturalWidth,
                    naturalHeight: slot.naturalHeight,
                    primaryVideoId: slot.id,
                },
            };
        }
        return node;
    });
}

/** 消毒项目数据里的交付基线（按 boardNodeId 索引）；结构不对整份丢弃，行级脏数据逐行丢。 */
export function sanitizeDeliveryBaselines(value: unknown): Record<string, DeliveryManifest> | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const result: Record<string, DeliveryManifest> = {};
    for (const [boardNodeId, raw] of Object.entries(value as Record<string, unknown>)) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const manifest = raw as Record<string, unknown>;
        if (manifest.version !== 1 || typeof manifest.projectId !== "string" || manifest.boardNodeId !== boardNodeId || !Array.isArray(manifest.rows)) continue;
        const rows: DeliveryRow[] = [];
        for (const item of manifest.rows) {
            if (!item || typeof item !== "object" || Array.isArray(item)) continue;
            const row = item as Record<string, unknown>;
            if (typeof row.shotId !== "string" || typeof row.nodeId !== "string" || typeof row.storageKey !== "string" || typeof row.path !== "string") continue;
            const segments = Array.isArray(row.segments)
                ? row.segments.filter((segment): segment is { startMs: number; endMs: number } => Boolean(segment) && typeof segment === "object" && typeof (segment as { startMs?: unknown }).startMs === "number" && typeof (segment as { endMs?: unknown }).endMs === "number")
                : [];
            rows.push({
                projectId: manifest.projectId,
                boardNodeId,
                shotId: row.shotId,
                shotNo: typeof row.shotNo === "number" ? row.shotNo : rows.length + 1,
                title: typeof row.title === "string" ? row.title : undefined,
                order: typeof row.order === "number" ? row.order : rows.length,
                nodeId: row.nodeId,
                slotId: typeof row.slotId === "string" ? row.slotId : undefined,
                storageKey: row.storageKey,
                path: row.path,
                durationMs: typeof row.durationMs === "number" ? row.durationMs : 0,
                segments,
            });
        }
        result[boardNodeId] = {
            version: 1,
            projectId: manifest.projectId,
            boardNodeId,
            boardTitle: typeof manifest.boardTitle === "string" ? manifest.boardTitle : undefined,
            generatedAt: typeof manifest.generatedAt === "string" ? manifest.generatedAt : "",
            rows,
            problems: [],
            sharedMedia: [],
        };
    }
    return Object.keys(result).length ? result : undefined;
}

/**
 * 确认已交接（用户明确确认后调用）：完整清单（problems 为空）才推进基线；
 * 部分包/有问题清单确认也不推进完整基线，返回 error 显形。
 */
export function confirmDeliveryBaseline(
    baselines: Record<string, DeliveryManifest> | undefined,
    manifest: DeliveryManifest,
): { baselines: Record<string, DeliveryManifest>; error?: string } {
    if (manifest.problems.length) {
        return { baselines: baselines || {}, error: `清单有 ${manifest.problems.length} 条问题（${manifest.problems.map((item) => item.detail).join("；")}），不能确认完整交接，基线未更新` };
    }
    if (!manifest.rows.length) return { baselines: baselines || {}, error: "交付清单为空，不能确认交接，基线未更新" };
    return { baselines: { ...(baselines || {}), [manifest.boardNodeId]: manifest } };
}
