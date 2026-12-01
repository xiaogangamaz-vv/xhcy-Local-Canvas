import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasExportFile } from "@/types/canvas-export";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

/**
 * 项目数据消毒与导入文件校验（纯函数，可单测）。
 *
 * 消毒口径（能修则修并计数，修不了才丢弃并计数）：
 * - 节点：id 缺失/非字符串、type 缺失/非字符串、id 重复（保留首个）→ 丢弃；
 *   position 缺失或坐标非有限数 → 修复为 {x:0,y:0}；width/height 非有限数或 ≤0 → 修复为默认值；
 *   title 非字符串 → 修复为 ""；metadata 非对象 → 丢弃该字段。被修复过的节点计 repairedNodes（每节点至多计 1 次）。
 * - 连线：id/fromNodeId/toNodeId 缺失或非字符串、id 重复、端点不在保留节点集合内（悬空）→ 丢弃，计 droppedConnections。
 * - viewport 非法 → 修复为 {x:0,y:0,k:1}（不计入节点计数）。
 * - nodes/connections/chatSessions 非数组 → 视为空数组。
 */

export const SANITIZED_NODE_DEFAULT_WIDTH = 320;
export const SANITIZED_NODE_DEFAULT_HEIGHT = 200;

export type SanitizeReport = {
    repairedNodes: number;
    droppedNodes: number;
    droppedConnections: number;
};

export type SanitizeResult = {
    project: Partial<CanvasProject>;
    report: SanitizeReport;
};

const emptyReport = (): SanitizeReport => ({ repairedNodes: 0, droppedNodes: 0, droppedConnections: 0 });

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

export function sanitizeProjectData(source: Partial<CanvasProject> | unknown): SanitizeResult {
    const report = emptyReport();
    const input: Record<string, unknown> = isRecord(source) ? (source as Record<string, unknown>) : {};
    const rawNodes = Array.isArray(input.nodes) ? input.nodes : [];
    const seenNodeIds = new Set<string>();
    const nodes: CanvasNodeData[] = [];

    for (const raw of rawNodes) {
        if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id || typeof raw.type !== "string" || !raw.type || seenNodeIds.has(raw.id)) {
            report.droppedNodes += 1;
            continue;
        }
        seenNodeIds.add(raw.id);
        let repaired = false;
        let position = raw.position;
        if (!isRecord(position) || !isFiniteNumber(position.x) || !isFiniteNumber(position.y)) {
            position = { x: 0, y: 0 };
            repaired = true;
        }
        let width = raw.width;
        if (!isFiniteNumber(width) || width <= 0) {
            width = SANITIZED_NODE_DEFAULT_WIDTH;
            repaired = true;
        }
        let height = raw.height;
        if (!isFiniteNumber(height) || height <= 0) {
            height = SANITIZED_NODE_DEFAULT_HEIGHT;
            repaired = true;
        }
        let title = raw.title;
        if (typeof title !== "string") {
            title = "";
            repaired = true;
        }
        let metadata = raw.metadata;
        if (metadata !== undefined && !isRecord(metadata)) {
            metadata = undefined;
            repaired = true;
        }
        if (repaired) report.repairedNodes += 1;
        nodes.push({ ...(raw as unknown as CanvasNodeData), id: raw.id, type: raw.type as CanvasNodeData["type"], title: title as string, position: position as CanvasNodeData["position"], width: width as number, height: height as number, metadata: metadata as CanvasNodeData["metadata"] });
    }

    const rawConnections = Array.isArray(input.connections) ? input.connections : [];
    const seenConnectionIds = new Set<string>();
    const connections: CanvasConnection[] = [];
    for (const raw of rawConnections) {
        if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id || typeof raw.fromNodeId !== "string" || typeof raw.toNodeId !== "string" || seenConnectionIds.has(raw.id) || !seenNodeIds.has(raw.fromNodeId) || !seenNodeIds.has(raw.toNodeId)) {
            report.droppedConnections += 1;
            continue;
        }
        seenConnectionIds.add(raw.id);
        connections.push(raw as unknown as CanvasConnection);
    }

    const viewport = isRecord(input.viewport) && isFiniteNumber(input.viewport.x) && isFiniteNumber(input.viewport.y) && isFiniteNumber(input.viewport.k) ? input.viewport : { x: 0, y: 0, k: 1 };

    const project: Partial<CanvasProject> = {
        ...(input as Partial<CanvasProject>),
        nodes,
        connections,
        chatSessions: Array.isArray(input.chatSessions) ? (input.chatSessions as CanvasProject["chatSessions"]) : [],
        viewport: viewport as CanvasProject["viewport"],
    };
    return { project, report };
}

export type CanvasExportValidation = { ok: true; file: CanvasExportFile } | { ok: false; reason: string };

/** 导入端三重校验：app 标识 + version + 结构，与 config-file.ts 配置导入的严格程度对齐。 */
export function validateCanvasExportFile(data: unknown): CanvasExportValidation {
    if (!isRecord(data)) return { ok: false, reason: "文件内容不是有效的画布导出数据" };
    if (data.app !== "xhcy-canvas") return { ok: false, reason: "不是星火画布导出的文件（app 标识不符）" };
    if (data.version !== 3) return { ok: false, reason: `导出格式版本不支持（version=${String(data.version)}，需要 3）` };
    if (!Array.isArray(data.projects)) return { ok: false, reason: "缺少 projects 列表" };
    for (const [index, item] of data.projects.entries()) {
        if (!isRecord(item) || !isRecord(item.project)) return { ok: false, reason: `第 ${index + 1} 个项目缺少 project 数据` };
        if (!Array.isArray(item.files)) return { ok: false, reason: `第 ${index + 1} 个项目缺少 files 清单` };
        for (const file of item.files as unknown[]) {
            if (!isRecord(file) || typeof file.storageKey !== "string" || typeof file.path !== "string") return { ok: false, reason: `第 ${index + 1} 个项目的 files 清单不完整` };
        }
    }
    return { ok: true, file: data as unknown as CanvasExportFile };
}

/** 把多份消毒报告汇总成一句给用户看的导入结果说明；无修复/丢弃时返回空串。 */
export function summarizeSanitizeReports(reports: SanitizeReport[]): string {
    const total = reports.reduce<SanitizeReport>((acc, item) => ({ repairedNodes: acc.repairedNodes + item.repairedNodes, droppedNodes: acc.droppedNodes + item.droppedNodes, droppedConnections: acc.droppedConnections + item.droppedConnections }), emptyReport());
    const parts: string[] = [];
    if (total.repairedNodes) parts.push(`修复 ${total.repairedNodes} 个节点`);
    if (total.droppedNodes) parts.push(`丢弃 ${total.droppedNodes} 个坏节点`);
    if (total.droppedConnections) parts.push(`丢弃 ${total.droppedConnections} 条坏连线`);
    return parts.join("，");
}
