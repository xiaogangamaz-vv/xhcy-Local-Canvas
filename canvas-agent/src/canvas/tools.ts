import { normalizeAskInput } from "../agent/asks.js";
import { toolInputSchemas, toolNames, type ToolName } from "./schemas.js";
import type { CanvasNode, CanvasSnapshot } from "./types.js";

/** 判断传入名称是否为已注册的画布工具。 */
export function isToolName(name: unknown): name is ToolName {
    return typeof name === "string" && toolNames.includes(name as ToolName);
}

/** 按工具名称校验并解析调用参数。 */
export function parseToolInput(name: ToolName, input: unknown) {
    // ask_user 例外：它的 zod schema 只用于向模型公示形状，实质校验在 agent/asks.ts 的
    // validateAskSpec（非法时给可读的工具级错误）。入参先过 normalizeAskInput 修掉模型
    // 常见的传错形状（整体 JSON 字符串 / 单问题对象 / question 字段），再交给
    // validateAskSpec；若先走 zod parse，畸形入参会被 zod 剥键与 prompt 必填抢先拦下，
    // 容忍层在真实调用链上够不着（PT-040），且抛给模型的是 zod 原始转储而非友好原文。
    if (name === "ask_user") return normalizeAskInput(input ?? {});
    return toolInputSchemas[name].parse(input ?? {});
}

/**
 * 三级分层压缩画布快照（禁止全量 JSON 一次塞给模型）：
 * - 全量档：被选中或被 @ 引用的节点（快照 focusNodeIds），给完整内容（同 canvas_get_node）；
 * - 摘要档：视口内节点，给状态/锁定/定稿标记与正文摘要，大体积字段（images 数组）只给计数；
 * - 聚类档：视口外节点，有分组关系的按分组聚类给计数与标题列表，无分组的只给位置与尺寸瘦身条目。
 * 另附 generationSummary 生成状态摘要段；连线只保留至少一端在全量/摘要档的，其余只给计数。
 * 视口按 1600×1000 屏幕估算世界矩形（viewport 为平移+缩放变换），口径不变。
 */
export function compactCanvasState(state: CanvasSnapshot | null) {
    if (!state) throw new Error("当前没有已连接画布");
    const viewport = state.viewport;
    const view = viewport && viewport.k > 0 ? { left: -viewport.x / viewport.k, top: -viewport.y / viewport.k, right: (-viewport.x + 1600) / viewport.k, bottom: (-viewport.y + 1000) / viewport.k } : null;
    const allNodes = state.nodes || [];
    const focus = new Set([...(state.selectedNodeIds || []), ...(state.focusNodeIds || [])]);
    const groupById = new Map(allNodes.filter((node) => node.type === "group").map((node) => [node.id, node]));
    const visibleIds = new Set<string>();
    const clusters = new Map<string, { groupId: string; groupTitle?: string; titles: string[] }>();
    let distantNodeCount = 0;
    const nodes: unknown[] = [];
    for (const node of allNodes) {
        if (focus.has(node.id)) {
            visibleIds.add(node.id);
            nodes.push(fullCanvasNode(node));
            continue;
        }
        const inView = !view || (node.position.x < view.right && node.position.x + node.width > view.left && node.position.y < view.bottom && node.position.y + node.height > view.top);
        if (inView) {
            visibleIds.add(node.id);
            nodes.push(compactNode(node));
            continue;
        }
        distantNodeCount += 1;
        const groupId = typeof node.metadata?.groupId === "string" ? node.metadata.groupId : "";
        const group = groupId && groupId !== node.id ? groupById.get(groupId) : undefined;
        if (group) {
            let cluster = clusters.get(group.id);
            if (!cluster) clusters.set(group.id, (cluster = { groupId: group.id, groupTitle: group.title, titles: [] }));
            cluster.titles.push(node.title || node.id);
            continue;
        }
        nodes.push({ id: node.id, type: node.type, title: node.title, position: node.position, width: node.width, height: node.height });
    }
    const groups = [...clusters.values()].map((cluster) => ({ groupId: cluster.groupId, groupTitle: cluster.groupTitle, count: cluster.titles.length, titles: cluster.titles.slice(0, 20), ...(cluster.titles.length > 20 ? { remainingTitles: cluster.titles.length - 20 } : {}) }));
    const allConnections = state.connections || [];
    const connections = allConnections.filter((connection) => visibleIds.has(connection.fromNodeId) || visibleIds.has(connection.toNodeId));
    const byStatus = { idle: 0, loading: 0, success: 0, error: 0 };
    const generatingTitles: string[] = [];
    let finalizedCount = 0;
    let lockedCount = 0;
    for (const node of allNodes) {
        const status = node.metadata?.status;
        const key = status === "loading" || status === "success" || status === "error" ? status : "idle";
        byStatus[key] += 1;
        if (key === "loading" && generatingTitles.length < 10) generatingTitles.push(node.title || node.id);
        if (node.metadata?.finalized === true) finalizedCount += 1;
        if (node.metadata?.locked === true) lockedCount += 1;
    }
    const generationSummary = { total: allNodes.length, byStatus, generatingTitles, finalizedCount, lockedCount };
    return {
        ...state,
        nodes,
        connections,
        generationSummary,
        ...(groups.length ? { groups } : {}),
        ...(distantNodeCount ? { distantNodeCount } : {}),
        ...(allConnections.length > connections.length ? { distantConnectionCount: allConnections.length - connections.length } : {}),
    };
}

/**
 * 摘要档：单个视口内节点的摘要。status/locked/finalized 提升为节点级字段（不再放 metadata），
 * 正文沿用既有截断规则；images 数组只保留 imageCount 计数；storyboard 字段只出现在分镜节点上、原样保留；
 * 其余 metadata 字符串字段超 500 字符截断并注明原长度。
 */
export function compactNode(node: CanvasNode) {
    const metadata = { ...(node.metadata || {}) };
    if (typeof metadata.content === "string" && metadata.content.length > 240) metadata.content = `${metadata.content.slice(0, 120)}...`;
    if (Array.isArray(metadata.images)) {
        metadata.imageCount = metadata.images.length;
        delete metadata.images;
    }
    for (const key of Object.keys(metadata)) {
        if (key === "content") continue;
        const value = metadata[key];
        if (typeof value === "string" && value.length > 500) metadata[key] = `${value.slice(0, 500)}…（已截断，原 ${value.length} 字符）`;
    }
    const status = typeof metadata.status === "string" ? metadata.status : "idle";
    const locked = metadata.locked === true;
    const finalized = metadata.finalized === true;
    delete metadata.status;
    delete metadata.locked;
    delete metadata.finalized;
    return { id: node.id, type: node.type, title: node.title, position: node.position, width: node.width, height: node.height, status, locked, finalized, metadata };
}

/** 返回单个画布节点的完整内容（不截断），供 canvas_get_node 读回长文本节点。 */
export function fullCanvasNode(node: CanvasNode) {
    return { id: node.id, type: node.type, title: node.title, position: node.position, width: node.width, height: node.height, metadata: { ...(node.metadata || {}) } };
}

/**
 * 画布读工具的响应总量上限（字节）：借 Toonflow 协议纪律的 64KiB 读预算——单次读响应序列化后不得超过此值，
 * canvas_get_state 超限时按节点分页交付，canvas_get_node 则逐字段截断并点名。
 * （数值出处：Toonflow 协议纪律，立项清单 M3d 明示借用；新增边界值已在变更说明中告知用户。）
 */
export const CANVAS_READ_BUDGET_BYTES = 64 * 1024;

/** canvas_get_node 的单字段截断阈值（字符）：与技能 references 单文件上限 32,000 同口径，阈值内的长文本节点仍可全文读回。 */
export const CANVAS_NODE_FIELD_MAX_CHARS = 32_000;

/** 一条截断记录：字段路径、原长度与截断类别；随回执返回——截断与分页永不静默。 */
export type CanvasReadTruncation = { field: string; originalLength: number; kind: "dataUrl" | "text" };

/** 序列化后的 UTF-8 字节数（读预算按字节计，与 Toonflow 口径一致）。 */
function jsonBytes(value: unknown) {
    return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}

/** fields 投影解析结果：node 是节点级白名单键集合（size 映射条目自带的 width/height）；metadataKeys 为 null 表示 metadata 整段保留，否则只保留点名的子键。 */
export type CanvasReadFields = { node: ReadonlySet<string>; metadataKeys: ReadonlySet<string> | null };

const READ_FIELD_KEYS = new Set(["id", "type", "title", "position", "size", "metadata"]);

/**
 * 防御式解析 fields 入参（字符串数组，每项是节点级键名或 metadata.<子键>）；
 * 参数缺失、不是数组或全是非法键名时返回 null（= 不投影，走原有全量口径）。
 */
export function parseReadFields(raw: unknown): CanvasReadFields | null {
    if (!Array.isArray(raw)) return null;
    const node = new Set<string>();
    let metadataKeys: Set<string> | null = null;
    let wholeMetadata = false;
    for (const item of raw) {
        if (typeof item !== "string") continue;
        const field = item.trim();
        if (READ_FIELD_KEYS.has(field)) {
            node.add(field);
            if (field === "metadata") wholeMetadata = true;
            continue;
        }
        if (field.startsWith("metadata.") && field.length > "metadata.".length) {
            node.add("metadata");
            (metadataKeys ??= new Set()).add(field.slice("metadata.".length));
        }
    }
    if (!node.size) return null;
    return { node, metadataKeys: wholeMetadata ? null : metadataKeys };
}

/** 把 fields 投影应用到一个节点条目（get_state 三档条目与 get_node 全量条目共用）；条目本来没有的键不凭空造。 */
export function projectNodeEntry(entry: Record<string, unknown>, fields: CanvasReadFields): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    if (fields.node.has("id") && "id" in entry) result.id = entry.id;
    if (fields.node.has("type") && "type" in entry) result.type = entry.type;
    if (fields.node.has("title") && "title" in entry) result.title = entry.title;
    if (fields.node.has("position") && "position" in entry) result.position = entry.position;
    if (fields.node.has("size")) {
        if ("width" in entry) result.width = entry.width;
        if ("height" in entry) result.height = entry.height;
    }
    if (fields.node.has("metadata") && entry.metadata && typeof entry.metadata === "object" && !Array.isArray(entry.metadata)) {
        if (!fields.metadataKeys) result.metadata = entry.metadata;
        else {
            const source = entry.metadata as Record<string, unknown>;
            const picked: Record<string, unknown> = {};
            for (const key of fields.metadataKeys) if (key in source) picked[key] = source[key];
            result.metadata = picked;
        }
    }
    return result;
}

const DATA_URL_PATTERN = /^data:([^;,]+)?(;base64)?,/;

/** 判断字符串是否为较长的 data URL（图片原图常以此形态躺在 metadata 里，单条可达 MB 级）；命中返回类型与解码后字节数估算。 */
function dataUrlOf(value: string): { mime: string; bytes: number } | null {
    if (value.length < 256) return null;
    const match = DATA_URL_PATTERN.exec(value);
    if (!match) return null;
    const payload = value.slice(value.indexOf(",") + 1);
    const bytes = match[2] ? Math.max(0, Math.floor((payload.length * 3) / 4) - (payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0)) : Buffer.byteLength(payload, "utf8");
    return { mime: match[1] || "application/octet-stream", bytes };
}

/**
 * 递归保护一个值：data URL 一律换成元信息对象（原图走既有附件通道，不经读工具回传）；
 * truncateText 时再把超阈值的长文本截断并注原长（沿用摘要档的注记文风）。每次截断都按字段路径记进 notes（同字段只记第一条，即原始长度）。
 * 容器一律重建，绝不原地改快照里的数据。
 */
function guardValue(value: unknown, path: string, notes: Map<string, CanvasReadTruncation>, options: { truncateText: boolean; textMax: number }): unknown {
    if (typeof value === "string") {
        const dataUrl = dataUrlOf(value);
        if (dataUrl) {
            if (!notes.has(path)) notes.set(path, { field: path, originalLength: value.length, kind: "dataUrl" });
            return { dataUrlOmitted: true, mimeType: dataUrl.mime, byteLength: dataUrl.bytes };
        }
        if (options.truncateText && value.length > options.textMax) {
            if (!notes.has(path)) notes.set(path, { field: path, originalLength: value.length, kind: "text" });
            return `${value.slice(0, options.textMax)}…（已截断，原 ${value.length} 字符）`;
        }
        return value;
    }
    if (Array.isArray(value)) return value.map((item, index) => guardValue(item, `${path}[${index}]`, notes, options));
    if (value && typeof value === "object") {
        const result: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value)) result[key] = guardValue(item, path ? `${path}.${key}` : key, notes, options);
        return result;
    }
    return value;
}

/** 在（已被 guardValue 重建过的）对象树里找最长的字符串叶子，返回其父容器、键、值与路径；没有字符串时返回 null。 */
function findLongestStringLeaf(root: unknown, rootPath: string): { parent: Record<string | number, unknown>; key: string | number; value: string; path: string } | null {
    let best: { parent: Record<string | number, unknown>; key: string | number; value: string; path: string } | null = null;
    const walk = (value: unknown, parent: Record<string | number, unknown> | null, key: string | number, path: string) => {
        if (typeof value === "string") {
            if (parent && (!best || value.length > best.value.length)) best = { parent, key, value, path };
            return;
        }
        if (Array.isArray(value)) value.forEach((item, index) => walk(item, value as unknown as Record<string | number, unknown>, index, `${path}[${index}]`));
        else if (value && typeof value === "object") Object.entries(value).forEach(([childKey, child]) => walk(child, value as Record<string | number, unknown>, childKey, path ? `${path}.${childKey}` : childKey));
    };
    walk(root, null, "", rootPath);
    return best;
}

/** 反复把最长文本对半截断，直到整个值装进 maxBytes 或没有可截的长文本；每次截断按字段记进 notes。 */
function shrinkToFit<T>(value: T, maxBytes: number, rootPath: string, notes: Map<string, CanvasReadTruncation>): T {
    let guard = 0;
    while (jsonBytes(value) > maxBytes && guard < 24) {
        guard += 1;
        const leaf = findLongestStringLeaf(value, rootPath);
        if (!leaf || leaf.value.length <= 200) break;
        const keep = Math.max(100, Math.floor(leaf.value.length / 2));
        if (!notes.has(leaf.path)) notes.set(leaf.path, { field: leaf.path, originalLength: leaf.value.length, kind: "text" });
        leaf.parent[leaf.key] = `${leaf.value.slice(0, keep)}…（已截断，原 ${leaf.value.length} 字符）`;
    }
    return value;
}

/**
 * canvas_get_node 的受保护读回（有意的行为变更，此前是全量零截断，一个图片节点能回 MB 级 dataUrl 撑爆上下文）：
 * metadata 里的 data URL 只给元信息、超阈值长文本截断注原长、总量仍超读预算时再逐轮压最长文本；
 * 截断清单以 truncations 随回执返回（无截断时不带该字段）。fields 给定时先投影、只保护要交付的部分。
 */
export function protectedCanvasNode(node: CanvasNode, rawFields?: unknown) {
    const fields = parseReadFields(rawFields);
    const full = fullCanvasNode(node) as unknown as Record<string, unknown>;
    const projected = fields ? projectNodeEntry(full, fields) : full;
    const notes = new Map<string, CanvasReadTruncation>();
    const guarded = guardValue(projected, "", notes, { truncateText: true, textMax: CANVAS_NODE_FIELD_MAX_CHARS }) as Record<string, unknown>;
    const fitted = shrinkToFit(guarded, CANVAS_READ_BUDGET_BYTES, "", notes);
    const truncations = [...notes.values()];
    return truncations.length ? { ...fitted, truncations } : fitted;
}

/** 解析分页 cursor（节点下标）：缺省 0；非整数、负数或越界时抛可读错误，不静默钳制。 */
function parseReadCursor(raw: unknown, totalNodes: number): number {
    if (raw === undefined || raw === null || raw === "") return 0;
    const value = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
    if (!Number.isInteger(value) || value < 0 || (totalNodes > 0 && value >= totalNodes)) {
        throw new Error(`canvas_get_state 的 cursor 不合法：${String(raw)}（应为 0 到 ${Math.max(0, totalNodes - 1)} 之间的节点下标；请从不带 cursor 的第一页开始，逐页用回执里的 nextCursor 翻页）`);
    }
    return value;
}

/**
 * canvas_get_state 的预算读回：先按既有三档口径压缩、再套 fields 投影；
 * 序列化后不超读预算时原样返回（形态与此前一致，不带分页字段，老调用零感知）；
 * 超限时按节点分页：cursor 是节点下标（字符串），逐页调用直到 pagination.nextCursor 为 null，
 * 每页（含信封与分页信息）保证不超读预算——单条节点自身就超限时先把其中的 data URL 换成元信息、再逐轮截断最长文本，
 * 截断逐条记进 pagination.truncatedFields，绝不静默。
 */
export function readCanvasState(state: CanvasSnapshot | null, args?: { cursor?: unknown; fields?: unknown }) {
    const compact = compactCanvasState(state) as unknown as Record<string, unknown> & { nodes: unknown[] };
    const fields = parseReadFields(args?.fields);
    const allNodes = (compact.nodes || []).map((entry) => (fields ? projectNodeEntry(entry as Record<string, unknown>, fields) : (entry as Record<string, unknown>)));
    const envelope: Record<string, unknown> = { ...compact };
    delete envelope.nodes;
    const whole = { ...envelope, nodes: allNodes };
    if (jsonBytes(whole) <= CANVAS_READ_BUDGET_BYTES) {
        if (parseReadCursor(args?.cursor, allNodes.length) !== 0) throw new Error("canvas_get_state 的 cursor 超出范围：当前画布状态只有一页，请不带 cursor 重新读取。");
        return whole;
    }
    const totalNodes = allNodes.length;
    const start = parseReadCursor(args?.cursor, totalNodes);
    const notes = new Map<string, CanvasReadTruncation>();
    // 信封（nodes 之外的全部字段）+ 空节点数组 + 分页信息的字节数，作为每页的固定开销预留。
    const baseBytes = jsonBytes({ ...envelope, nodes: [], pagination: { totalNodes, deliveredCount: totalNodes, nextCursor: String(totalNodes), truncatedFields: [] } }) + 256;
    const page: Array<Record<string, unknown>> = [];
    let pageBytes = baseBytes;
    for (let index = start; index < totalNodes; index += 1) {
        let entry = allNodes[index];
        let entryBytes = jsonBytes(entry) + 1;
        if (pageBytes + entryBytes > CANVAS_READ_BUDGET_BYTES) {
            entry = shrinkToFit(guardValue(entry, `nodes[${index}]`, notes, { truncateText: false, textMax: 0 }) as Record<string, unknown>, Math.max(1024, CANVAS_READ_BUDGET_BYTES - pageBytes - 1), `nodes[${index}]`, notes);
            entryBytes = jsonBytes(entry) + 1;
        }
        if (page.length && pageBytes + entryBytes > CANVAS_READ_BUDGET_BYTES) break;
        page.push(entry);
        pageBytes += entryBytes;
    }
    const buildResult = () => {
        const deliveredCount = start + page.length;
        const pagination: { totalNodes: number; deliveredCount: number; nextCursor: string | null; truncatedFields?: CanvasReadTruncation[] } = {
            totalNodes,
            deliveredCount,
            nextCursor: deliveredCount < totalNodes ? String(deliveredCount) : null,
        };
        const truncatedFields = [...notes.values()];
        if (truncatedFields.length) pagination.truncatedFields = truncatedFields;
        return { ...envelope, nodes: page, pagination };
    };
    let result = buildResult();
    // 兜底保证：极端情况下（截断清单本身很长等）逐条退掉页尾节点，直到整页装进预算；至少保留一条。
    while (jsonBytes(result) > CANVAS_READ_BUDGET_BYTES && page.length > 1) {
        page.pop();
        result = buildResult();
    }
    return result;
}

/** 计算新节点在当前画布右侧的默认横坐标。 */
export function nextCanvasX(state: CanvasSnapshot | null) {
    const nodes = state?.nodes || [];
    return nodes.length ? Math.max(...nodes.map((node) => node.position.x + node.width)) + 80 : 0;
}

/** 工具入参硬校验的边界值（已在变更说明中告知用户）：单批 ops 上限、单个数组字段上限、坐标绝对值上限。 */
export const MAX_OPS_PER_BATCH = 100;
export const MAX_TOOL_ARRAY_ITEMS = 50;
export const MAX_CANVAS_COORDINATE = 100_000;

/** 把未知值收成普通对象（非对象返回空对象），供 op/入参字段读取。 */
function recordOf(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** 校验单个坐标值：未提供（undefined）视为合法；不是有限数或绝对值超限时返回带字段名的可读原因。 */
function coordinateError(label: string, value: unknown): string | null {
    if (value === undefined) return null;
    if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > MAX_CANVAS_COORDINATE) {
        return `${label} 不合法：${String(value)}（坐标必须是有限数，且绝对值不超过 ${MAX_CANVAS_COORDINATE}）`;
    }
    return null;
}

/** 校验 position 对象里的 x/y。 */
function positionError(label: string, value: unknown): string | null {
    if (value === undefined) return null;
    const position = recordOf(value);
    return coordinateError(`${label}.x`, position.x) ?? coordinateError(`${label}.y`, position.y);
}

/**
 * 工具入参硬校验（zod 形状校验之后、任何执行之前）：批量上限、坐标合法性、目标节点存在性。
 * 合法返回 null；违规返回一句可读原因，由调用方以工具级错误回给模型（不抛协议错误）。
 * 快照缺失时跳过存在性检查（后续流程会按「没有已连接画布」报错）；同一批 ops 里先 add_node 建出的 id 视为已存在，避免同批「建了又改/连」被误拦。
 */
export function validateToolCall(name: ToolName, input: Record<string, unknown>, snapshot: CanvasSnapshot | null): string | null {
    const nodeIds = snapshot?.nodes ? new Set(snapshot.nodes.map((node) => node.id)) : null;
    const missing: string[] = [];
    const noteTarget = (id: unknown, batchCreated?: Set<string>) => {
        if (!nodeIds || typeof id !== "string" || !id) return;
        if (!nodeIds.has(id) && !batchCreated?.has(id) && !missing.includes(id)) missing.push(id);
    };
    const arrayError = (label: string, value: unknown) => (Array.isArray(value) && value.length > MAX_TOOL_ARRAY_ITEMS
        ? `${label}数量超限：本次 ${value.length} 项，单次上限 ${MAX_TOOL_ARRAY_ITEMS} 项，请拆批执行`
        : null);
    const xyError = (label: string, source: Record<string, unknown>) => coordinateError(`${label}.x`, source.x) ?? coordinateError(`${label}.y`, source.y);

    if (name === "canvas_apply_ops") {
        const ops = Array.isArray(input.ops) ? input.ops : [];
        if (ops.length > MAX_OPS_PER_BATCH) return `批量操作数量超限：本次提交了 ${ops.length} 条 ops，单批上限 ${MAX_OPS_PER_BATCH} 条，请拆批执行`;
        const batchCreated = new Set<string>();
        for (let index = 0; index < ops.length; index++) {
            const op = recordOf(ops[index]);
            const label = `第 ${index + 1} 条 op`;
            const coordError = xyError(label, op) ?? positionError(`${label} 的 position`, op.position)
                ?? (op.type === "update_node" ? positionError(`${label} 的 patch.position`, recordOf(op.patch).position) : null);
            if (coordError) return coordError;
            if (op.type === "add_node") {
                if (typeof op.id === "string" && op.id) batchCreated.add(op.id);
                continue;
            }
            if (op.type === "delete_node" || op.type === "align_nodes" || op.type === "distribute_nodes") {
                const capError = arrayError(`${label} 的 ids `, op.ids);
                if (capError) return capError;
            }
            if (op.type === "update_node" || op.type === "delete_node") noteTarget(op.id, batchCreated);
            if (Array.isArray(op.ids) && ["delete_node", "align_nodes", "distribute_nodes"].includes(String(op.type))) op.ids.forEach((id) => noteTarget(id, batchCreated));
            if (op.type === "connect_nodes" || op.type === "insert_between") {
                noteTarget(op.fromNodeId, batchCreated);
                noteTarget(op.toNodeId, batchCreated);
            }
            if (op.type === "run_generation") noteTarget(op.nodeId, batchCreated);
        }
    } else if (name === "canvas_create_text_nodes") {
        const capError = arrayError("批量创建文本节点的 items ", input.items);
        if (capError) return capError;
        const coordError = xyError("入参", input);
        if (coordError) return coordError;
        const items = Array.isArray(input.items) ? input.items : [];
        for (let index = 0; index < items.length; index++) {
            const itemError = xyError(`第 ${index + 1} 个 item`, recordOf(items[index]));
            if (itemError) return itemError;
        }
    } else if (name === "canvas_delete_nodes") {
        const capError = arrayError("删除的 ids ", input.ids);
        if (capError) return capError;
        if (Array.isArray(input.ids)) input.ids.forEach((id) => noteTarget(id));
    } else if (name === "canvas_move_nodes") {
        const capError = arrayError("移动的 items ", input.items);
        if (capError) return capError;
        const items = Array.isArray(input.items) ? input.items : [];
        for (let index = 0; index < items.length; index++) {
            const item = recordOf(items[index]);
            const itemError = xyError(`第 ${index + 1} 个 item`, item)
                ?? coordinateError(`第 ${index + 1} 个 item.dx`, item.dx) ?? coordinateError(`第 ${index + 1} 个 item.dy`, item.dy);
            if (itemError) return itemError;
            noteTarget(item.id);
        }
    } else if (name === "canvas_connect_nodes") {
        const capError = arrayError("连接的 connections ", input.connections);
        if (capError) return capError;
        const connections = Array.isArray(input.connections) ? input.connections : [];
        connections.forEach((raw) => {
            const connection = recordOf(raw);
            noteTarget(connection.fromNodeId);
            noteTarget(connection.toNodeId);
        });
    } else if (name === "canvas_select_nodes") {
        const capError = arrayError("选中的 ids ", input.ids);
        if (capError) return capError;
    } else if (name === "canvas_create_attachment_nodes") {
        const capError = arrayError("附件 attachmentIds ", input.attachmentIds);
        if (capError) return capError;
        const coordError = xyError("入参", input);
        if (coordError) return coordError;
    } else if (name === "canvas_update_node" || name === "canvas_update_node_text" || name === "canvas_resize_node") {
        noteTarget(input.id);
    } else if (name === "canvas_run_generation") {
        noteTarget(input.nodeId);
    } else if (name === "canvas_director_scene_action" || name === "canvas_director_capture" || name === "canvas_director_render_pass") {
        noteTarget(input.nodeId);
    } else if (name === "canvas_duplicate_nodes" || name === "canvas_group_nodes") {
        const capError = arrayError(name === "canvas_duplicate_nodes" ? "复制的 ids " : "成组/解组的 ids ", input.ids);
        if (capError) return capError;
        if (Array.isArray(input.ids)) input.ids.forEach((id) => noteTarget(id));
    } else if (name === "canvas_get_director_scene") {
        if (input.nodeId !== undefined) noteTarget(input.nodeId);
    } else if (name === "canvas_set_viewport") {
        const viewportError = xyError("viewport", recordOf(input.viewport));
        if (viewportError) return viewportError;
    } else if (["canvas_create_node", "canvas_create_text_node", "canvas_create_config_node", "canvas_create_image_prompt_flow", "canvas_create_generation_flow", "canvas_generate_text", "canvas_generate_image", "canvas_generate_video", "canvas_generate_audio"].includes(name)) {
        const coordError = xyError("入参", input);
        if (coordError) return coordError;
    }
    if (missing.length) return `目标节点不存在：${missing.join("、")}（可能已被删除或 id 有误，请先用 canvas_get_state 确认当前节点后再操作）`;
    return null;
}

/** 会改动既有节点的 op 类型（locked 硬拒绝的判定范围）：改/删/移动对齐/在既有节点上执行生成。新建连线（connect_nodes）与插入新节点（insert_between）不改目标节点本身，不在内。 */
const LOCKED_WRITE_OP_TYPES = new Set(["update_node", "delete_node", "run_generation", "align_nodes", "distribute_nodes", "script_action", "director_scene_action", "duplicate_nodes", "group_nodes"]);

/** 找出 ops 里以 locked 节点为写改目标的节点清单（按出现顺序去重）；快照缺失或无命中返回空数组。 */
export function findLockedTargets(ops: unknown, snapshot: CanvasSnapshot | null): CanvasNode[] {
    if (!Array.isArray(ops) || !snapshot?.nodes?.length) return [];
    const byId = new Map(snapshot.nodes.map((node) => [node.id, node]));
    const found: CanvasNode[] = [];
    const seen = new Set<string>();
    const check = (id: unknown) => {
        if (typeof id !== "string" || seen.has(id)) return;
        const node = byId.get(id);
        if (node?.metadata?.locked === true) {
            seen.add(id);
            found.push(node);
        }
    };
    for (const raw of ops) {
        const op = recordOf(raw);
        if (!LOCKED_WRITE_OP_TYPES.has(String(op.type))) continue;
        if (op.type === "update_node") check(op.id);
        else if (op.type === "run_generation" || op.type === "script_action" || op.type === "director_scene_action") check(op.nodeId);
        else {
            check(op.id);
            if (Array.isArray(op.ids)) op.ids.forEach(check);
        }
    }
    return found;
}

/** 找出 ops 里被删除/覆盖的已定稿（finalized）节点及影响面（关联连线数）；快照缺失或无命中返回空数组。 */
export function findFinalizedTargets(ops: unknown, snapshot: CanvasSnapshot | null): Array<{ node: CanvasNode; action: "删除" | "覆盖"; connectionCount: number }> {
    if (!Array.isArray(ops) || !snapshot?.nodes?.length) return [];
    const byId = new Map(snapshot.nodes.map((node) => [node.id, node]));
    const connections = snapshot.connections || [];
    const found: Array<{ node: CanvasNode; action: "删除" | "覆盖"; connectionCount: number }> = [];
    const seen = new Set<string>();
    const add = (id: unknown, action: "删除" | "覆盖") => {
        if (typeof id !== "string" || seen.has(id)) return;
        const node = byId.get(id);
        if (node?.metadata?.finalized !== true) return;
        seen.add(id);
        found.push({ node, action, connectionCount: connections.filter((connection) => connection.fromNodeId === id || connection.toNodeId === id).length });
    };
    for (const raw of ops) {
        const op = recordOf(raw);
        if (op.type === "delete_node") {
            add(op.id, "删除");
            if (Array.isArray(op.ids)) op.ids.forEach((id) => add(id, "删除"));
        } else if (op.type === "update_node") {
            add(op.id, "覆盖");
        }
    }
    return found;
}
