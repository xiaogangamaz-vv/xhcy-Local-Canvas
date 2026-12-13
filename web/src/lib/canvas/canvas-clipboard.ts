import { localForageStorage } from "@/lib/localforage-storage";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

/**
 * 系统剪贴板读取（画布 Ctrl+V 粘贴外部图片/文字）：权限被拒（NotAllowedError）或接口
 * 异常统一落成 denied 结果，不把异常抛给调用方变成未捕获 rejection；调用方据此给
 * 用户可见提示。图片优先于文字，与既有粘贴行为一致。
 */
export type SystemClipboardRead =
    | { kind: "image"; file: File }
    | { kind: "text"; text: string }
    | { kind: "empty" }
    | { kind: "denied" }
    | { kind: "unavailable" };

export async function readSystemClipboard(): Promise<SystemClipboardRead> {
    if (typeof navigator === "undefined" || !navigator.clipboard?.read) return { kind: "unavailable" };
    try {
        const items = await navigator.clipboard.read();
        const imageItem = items.find((item) => item.types.some((type) => type.startsWith("image/")));
        const imageType = imageItem?.types.find((type) => type.startsWith("image/"));
        if (imageItem && imageType) {
            const blob = await imageItem.getType(imageType);
            return { kind: "image", file: new File([blob], "clipboard-image.png", { type: imageType }) };
        }
        const text = await navigator.clipboard.readText();
        return text ? { kind: "text", text } : { kind: "empty" };
    } catch {
        return { kind: "denied" };
    }
}

/**
 * 跨画布 / 跨标签粘贴节点（ComfyReel #8）：复制的节点除内存一份外，再落一份到
 * 本地存储（localforage，与主体库/待发消息同口径，不用 localStorage 存大 JSON），
 * 换画布、换标签页、刷新后 Ctrl+V 仍能粘。粘贴时内存优先（本页刚复制的最新），
 * 内存为空才回读存储；存储内容逐字段校验，损坏/超限一律当没有，不把坏数据落进画布。
 * 边界值：最多 1000 个节点、序列化后最多 8MB（节点元数据可能带 dataUrl 大图，
 * 超限时只保留内存复制并由调用方明示跨画布不可用，不静默假装已保存）。
 */
export const COPIED_NODES_STORAGE_KEY = "xhcy-canvas:copied_nodes";
export const COPIED_NODES_MAX_COUNT = 1000;
export const COPIED_NODES_MAX_BYTES = 8 * 1024 * 1024;

export type CopiedNodesPayload = { version: 1; copiedAt: number; nodes: CanvasNodeData[]; connections: CanvasConnection[] };
export type CopiedNodesSaveResult = { ok: true } | { ok: false; reason: "too-large" | "unavailable"; message: string };

type CopiedNodesStorage = Pick<typeof localForageStorage, "getItem" | "setItem" | "removeItem">;

function isFiniteNumber(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

export function parseCopiedNodesPayload(raw: string | null): CopiedNodesPayload | null {
    if (!raw) return null;
    let data: unknown;
    try {
        data = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!data || typeof data !== "object") return null;
    const payload = data as Partial<CopiedNodesPayload>;
    if (payload.version !== 1 || !Array.isArray(payload.nodes) || !Array.isArray(payload.connections)) return null;
    if (!payload.nodes.length || payload.nodes.length > COPIED_NODES_MAX_COUNT) return null;
    for (const node of payload.nodes) {
        if (!node || typeof node !== "object") return null;
        const item = node as Partial<CanvasNodeData>;
        if (typeof item.id !== "string" || !item.id || typeof item.type !== "string" || !item.type) return null;
        if (!item.position || !isFiniteNumber(item.position.x) || !isFiniteNumber(item.position.y)) return null;
        if (!isFiniteNumber(item.width) || !isFiniteNumber(item.height) || item.width <= 0 || item.height <= 0) return null;
    }
    for (const connection of payload.connections) {
        if (!connection || typeof connection !== "object") return null;
        const item = connection as Partial<CanvasConnection>;
        if (typeof item.fromNodeId !== "string" || typeof item.toNodeId !== "string") return null;
    }
    return { version: 1, copiedAt: isFiniteNumber(payload.copiedAt) ? payload.copiedAt : 0, nodes: payload.nodes, connections: payload.connections };
}

export async function saveCopiedNodes(nodes: CanvasNodeData[], connections: CanvasConnection[], storage: CopiedNodesStorage = localForageStorage): Promise<CopiedNodesSaveResult> {
    if (nodes.length > COPIED_NODES_MAX_COUNT) return { ok: false, reason: "too-large", message: `复制了 ${nodes.length} 个节点，超过跨画布粘贴上限 ${COPIED_NODES_MAX_COUNT} 个` };
    let raw: string;
    try {
        raw = JSON.stringify({ version: 1, copiedAt: Date.now(), nodes, connections } satisfies CopiedNodesPayload);
    } catch (error) {
        return { ok: false, reason: "unavailable", message: error instanceof Error ? error.message : String(error) };
    }
    if (raw.length > COPIED_NODES_MAX_BYTES) return { ok: false, reason: "too-large", message: `复制内容约 ${(raw.length / 1024 / 1024).toFixed(1)}MB，超过跨画布粘贴上限 8MB` };
    try {
        await storage.setItem(COPIED_NODES_STORAGE_KEY, raw);
        return { ok: true };
    } catch (error) {
        return { ok: false, reason: "unavailable", message: error instanceof Error ? error.message : String(error) };
    }
}

export async function loadCopiedNodes(storage: CopiedNodesStorage = localForageStorage): Promise<CopiedNodesPayload | null> {
    try {
        return parseCopiedNodesPayload(await storage.getItem(COPIED_NODES_STORAGE_KEY));
    } catch {
        return null;
    }
}
