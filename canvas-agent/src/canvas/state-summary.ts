import crypto from "node:crypto";

import { stableStringify} from "./operations.js";
import type { CanvasNode, CanvasSnapshot} from "./types.js";

/**
* L0 结构摘要的字符上限（AG-3 WP3.1）：摘要每轮注入原生运行时上下文，必须给上下文预算让路；
* 超限时按「选区/焦点 → 视口内 → 其余」优先序裁剪并明示被裁数量，不静默截断。
* （新增边界值，已在变更说明中告知用户。）
*/
export const CANVAS_SUMMARY_MAX_CHARS = 6000;

/**
* 画布状态版本：节点+边内容的稳定哈希（键序无关，同一份内容永远同一版本）。
* 快照本身没有 revision 字段（文档树的 revision 是另一套），故以内容哈希充当：
* 摘要把它带给模型，ops 请求把它回带并记入操作审计——AG-2 的版本校验守卫在此之上做拒绝逻辑。
* 视口与选区不进哈希：它们是观察位置不是内容，纯粹移动视角/点选不应让版本号跳动。
*/
export function computeCanvasVersion(state: CanvasSnapshot | null): string | null {
if (!state) return null;
const projection = {
nodes: (state.nodes || []).map((node) => ({
id: node.id,
type: node.type,
title: node.title?? "",
position: node.position,
width: node.width,
height: node.height,
metadata: node.metadata?? {},
})),
connections: (state.connections || []).map((connection) => ({ id: connection.id, fromNodeId: connection.fromNodeId, toNodeId: connection.toNodeId})),
};
return crypto.createHash("sha256").update(stableStringify(projection)).digest("hex").slice(0, 16);
}

/** 标题压平与截断：摘要是给模型看的紧凑文本，标题里的换行/长串不能撑爆单行。 */
function shortTitle(title: string | undefined, fallback: string) {
const flat = (title || "").replace(/\s+/g, " ").trim();
if (!flat) return fallback;
return flat.length > 40? `${flat.slice(0, 40)}…`: flat;
}

/** 单个节点的摘要行：id、类型、标题、位置、尺寸，锁定/定稿/非空闲状态以短标记跟在后面。 */
function nodeLine(node: CanvasNode) {
const locked = node.metadata?.locked === true;
const finalized = node.metadata?.finalized === true;
const status = typeof node.metadata?.status === "string"? node.metadata.status: "idle";
return `- ${node.id} ${node.type} 「${shortTitle(node.title, "未命名")}」 @(${Math.round(node.position.x)},${Math.round(node.position.y)}) ${Math.round(node.width)}×${Math.round(node.height)}${locked? " 锁定": ""}${finalized? " 已定稿": ""}${status!== "idle"? ` 状态:${status}`: ""}`;
}

/**
* 构建 L0 结构摘要（模型友好的紧凑文本）：版本、计数、选区、节点清单、边关系。
* 节点排序优先序：选区/焦点节点 → 视口内节点（视口按 1600×1000 屏幕估算，与 compactCanvasState 同口径）→ 其余原序；
* 快照不带每节点的操作时间，「最近操作」以选区/焦点近似（用户与 Agent 刚动过的节点通常在选区或焦点里）。
* 总长不超过 maxChars：节点逐行累加到放不下为止，剩余只报计数并注明裁剪；边只列两端都在已列节点内的，超预算同样只报计数。
*/
export function buildCanvasStateSummary(state: CanvasSnapshot | null, maxChars: number = CANVAS_SUMMARY_MAX_CHARS): string | null {
if (!state) return null;
const version = computeCanvasVersion(state);
const nodes = state.nodes || [];
const connections = state.connections || [];
const selectedIds = state.selectedNodeIds || [];
const focus = new Set([...selectedIds,...(state.focusNodeIds || [])]);
const byId = new Map(nodes.map((node) => [node.id, node]));
const viewport = state.viewport;
const view = viewport && viewport.k > 0? { left: -viewport.x / viewport.k, top: -viewport.y / viewport.k, right: (-viewport.x + 1600) / viewport.k, bottom: (-viewport.y + 1000) / viewport.k}: null;
const inView = (node: CanvasNode) =>!view || (node.position.x < view.right && node.position.x + node.width > view.left && node.position.y < view.bottom && node.position.y + node.height > view.top);
const ordered = [
...nodes.filter((node) => focus.has(node.id)),
...nodes.filter((node) =>!focus.has(node.id) && inView(node)),
...nodes.filter((node) =>!focus.has(node.id) &&!inView(node)),
];

const lines: string[] = [
`【画布状态摘要】版本 ${version}｜项目 ${state.projectId || "未命名"}｜节点 ${nodes.length}｜连线 ${connections.length}｜选区 ${selectedIds.length}`,
...(selectedIds.length? [`选区：${selectedIds.map((id) => `「${shortTitle(byId.get(id)?.title, id)}」(${id})`).join("、")}`]: []),
"节点：",
];
let used = lines.join("\n").length;
const listed = new Set<string>();
for (const node of ordered) {
const line = nodeLine(node);
// 预留页脚空间（裁剪说明一行），放不下就停，剩余节点计入裁剪数。
if (used + line.length + 1 > maxChars - 170) break;
lines.push(line);
listed.add(node.id);
used += line.length + 1;
}
const omittedNodes = ordered.length - listed.size;

const visibleConnections = connections.filter((connection) => listed.has(connection.fromNodeId) && listed.has(connection.toNodeId));
let listedConnections = 0;
if (visibleConnections.length && used + 4 <= maxChars - 170) {
lines.push("连线：");
used += 4;
for (const connection of visibleConnections) {
const line = `- ${connection.fromNodeId} → ${connection.toNodeId}`;
if (used + line.length + 1 > maxChars - 170) break;
lines.push(line);
listedConnections += 1;
used += line.length + 1;
}
}

const notes: string[] = [];
if (omittedNodes > 0) notes.push(`节点过多已裁剪：共 ${nodes.length} 个，仅列 ${listed.size} 个（优先选区/焦点/视口内），其余请用 canvas_get_state 查看`);
if (listedConnections < connections.length) notes.push(`连线共 ${connections.length} 条，仅列已列节点之间的 ${listedConnections} 条，其余未列`);
if (notes.length) lines.push(`（${notes.join("；")}）`);
return lines.join("\n");
}
