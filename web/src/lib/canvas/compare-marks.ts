/**
* 对比原图 + 标记点选 + 历史替换纯逻辑（收尾批泳道 A 第 5 项）。
* 原图口径：结果节点 metadata.references[0] 是生成时首个参考（编辑源图在首位，
* 与 dispatch 合并口径一致）；无 references 时退到上游连线图片由接线方传入。
* 标记点相对坐标 0–1 存节点 metadata.markPoints，生成时拼标记清单随提示词发送
* （面板明示，不静默改提示词文本）。历史替换：把历史/批次图片换为节点当前图，
* 旧图进批次槽位保留可回退（不覆盖丢失）。
*/

import { CanvasNodeType, type CanvasMarkPoint, type CanvasNodeData, type CanvasNodeMetadata} from "@/types/canvas";

export const MARK_POINT_LIMIT = 12;

export function sanitizeMarkPoints(value: unknown): CanvasMarkPoint[] {
if (!Array.isArray(value)) return [];
const points: CanvasMarkPoint[] = [];
for (const item of value) {
if (!item || typeof item!== "object") continue;
const { x, y} = item as { x?: unknown; y?: unknown};
if (typeof x!== "number" || typeof y!== "number" ||!Number.isFinite(x) ||!Number.isFinite(y)) continue;
points.push({ x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y))});
if (points.length >= MARK_POINT_LIMIT) break;
}
return points;
}

/** 点选落点：相对坐标钳制；已达上限返回 null（UI 明示，不静默丢弃）。 */
export function addMarkPoint(points: readonly CanvasMarkPoint[], point: CanvasMarkPoint): CanvasMarkPoint[] | null {
if (points.length >= MARK_POINT_LIMIT) return null;
return [...points, { x: Math.min(1, Math.max(0, point.x)), y: Math.min(1, Math.max(0, point.y))}];
}

/** 标记清单文本：编号与图面标记一致，坐标百分比（左上为原点），随提示词发送。 */
export function buildMarkManifest(points: readonly CanvasMarkPoint[], locale: string): string {
if (!points.length) return "";
const en = locale.toLowerCase().startsWith("en");
const lines = points.map((point, index) =>
en
? `Mark ${index + 1}: at ${Math.round(point.x * 100)}% from left, ${Math.round(point.y * 100)}% from top of the image`
: `标记${index + 1}：位于画面左起 ${Math.round(point.x * 100)}%、上起 ${Math.round(point.y * 100)}% 处`,
);
return [en? "[Marked locations on the source image]": "",...lines].join("\n");
}

/** 对比原图地址：references 首项优先；与当前图相同则无对比意义返回 undefined。 */
export function compareOriginalUrl(node: CanvasNodeData, upstreamImageUrl?: string): string | undefined {
const candidate = node.metadata?.references?.[0] || upstreamImageUrl;
if (!candidate || candidate === node.metadata?.content) return undefined;
return candidate;
}

/**
* 历史替换：把选定图片（历史结果/批次槽位）换为节点当前图。
* 当前图若不在批次槽位中，先作为槽位保留（可翻页回退）；目标图设为主槽位并同步镜像。
* 目标无内容时原样返回。
*/
export function replaceWithHistoryImage(node: CanvasNodeData, target: { id: string; content: string; storageKey?: string; mimeType?: string}, createSlotId: () => string): CanvasNodeData {
if (node.type!== CanvasNodeType.Image ||!target.content) return node;
const images = [...(node.metadata?.images || [])];
const current = node.metadata?.content;
if (current &&!images.some((image) => image.content === current)) {
images.push({
id: createSlotId(),
status: "success",
content: current,
storageKey: node.metadata?.storageKey,
naturalWidth: node.metadata?.naturalWidth || 0,
naturalHeight: node.metadata?.naturalHeight || 0,
bytes: node.metadata?.bytes || 0,
mimeType: node.metadata?.mimeType || "image/png",
});
}
let targetSlot = images.find((image) => image.id === target.id || image.content === target.content);
if (!targetSlot) {
targetSlot = { id: target.id || createSlotId(), status: "success", content: target.content, storageKey: target.storageKey, naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: target.mimeType || "image/png"};
images.push(targetSlot);
}
const metadata: CanvasNodeMetadata = {
...node.metadata,
images,
primaryImageId: targetSlot.id,
content: targetSlot.content,
storageKey: targetSlot.storageKey,
mimeType: targetSlot.mimeType,
count: images.length,
status: "success",
errorDetails: undefined,
};
return {...node, metadata};
}
