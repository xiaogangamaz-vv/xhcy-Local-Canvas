import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import i18n from "@/i18n";
import { validateConnection } from "@/lib/canvas/canvas-node-geometry";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type Position } from "@/types/canvas";

/**
 * 灵感面板落点逻辑（UI 换新泳道 C）：纯函数，宿主（画布页）只负责把结果写回 state 并提示。
 * 数据来源不在这里编造：提示词走既有提示词库（usePromptList）、风格走 STYLE_CHIPS /
 * STYLE_GRADING_PRESETS / 用户自定义风格模板、模板走空画布连线模板，面板组装成
 * InspirationItem 后交到这里决定「填入选中节点」还是「新建文本节点 + 连线」。
 */

export type InspirationCategory = "prompt" | "style" | "template";
export type InspirationLanding = "fill" | "new-node";

export type InspirationItem = {
    id: string;
    category: Exclude<InspirationCategory, "template">;
    title: string;
    /** 落到节点上的文本：提示词全文，或风格片段。 */
    text: string;
    /** prompt 类整段替换；style 类片段追加（已含不重复）。 */
    applyMode: "replace" | "append";
};

export type InspirationApplyRequest = { item: InspirationItem; landing: InspirationLanding };

export type InspirationApplyResult = {
    ok: boolean;
    /** 给用户看的结果说明（失败带原因，不静默）。 */
    message: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    /** 应用后应选中的节点 id（新建时为新节点，填入时为目标节点，失败时为空表示不改选中）。 */
    selectedNodeIds: string[];
    createdNodeId?: string;
    connected: boolean;
};

/** 可填入提示词的节点类型：文本写 content，生成类节点写 prompt/composerContent。 */
const FILL_TARGET_TYPES: ReadonlySet<string> = new Set([CanvasNodeType.Text, CanvasNodeType.Config, CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio]);

export function isInspirationFillTarget(node: CanvasNodeData | null | undefined): node is CanvasNodeData {
    return Boolean(node && FILL_TARGET_TYPES.has(node.type));
}

function appendFragment(existing: string, fragment: string, joiner: string): string {
    if (!existing.trim()) return fragment;
    if (existing.includes(fragment)) return existing;
    return `${existing.trim().replace(/[，,]+$/, "")}${joiner}${fragment}`;
}

function fillNode(node: CanvasNodeData, item: InspirationItem): CanvasNodeData {
    if (node.type === CanvasNodeType.Text) {
        const existing = node.metadata?.content || "";
        const content = item.applyMode === "append" ? appendFragment(existing, item.text, "\n") : item.text;
        const texts = node.metadata?.texts;
        const primaryId = node.metadata?.primaryTextId || texts?.[0]?.id;
        return {
            ...node,
            metadata: {
                ...node.metadata,
                content,
                // 版本表存在时同步主版本，避免翻页把刚填入的内容盖回去。
                ...(texts?.length ? { texts: texts.map((text) => (text.id === primaryId ? { ...text, content } : text)) } : {}),
            },
        };
    }
    const existing = node.metadata?.composerContent ?? node.metadata?.prompt ?? "";
    const prompt = item.applyMode === "append" ? appendFragment(existing, item.text, "，") : item.text;
    // prompt 与 composerContent 双写：提示词面板读 composerContent ?? prompt，只写一处会看不见。
    return { ...node, metadata: { ...node.metadata, prompt, composerContent: prompt } };
}

type Rect = { x: number; y: number; width: number; height: number };

function overlaps(a: Rect, b: Rect, margin: number): boolean {
    return a.x < b.x + b.width + margin && b.x < a.x + a.width + margin && a.y < b.y + b.height + margin && b.y < a.y + a.height + margin;
}

/**
 * 新建节点自动避让：从期望位置出发按网格步长向外扫描（近优先），
 * 找第一个与现有节点不重叠（留 margin 间距）的位置；扫满仍无空位则回期望位置，
 * 由用户手动拖开，不无限搜索。
 */
export function findFreeNodePosition(desired: Position, size: { width: number; height: number }, nodes: readonly CanvasNodeData[], margin = 24): Position {
    const stepX = size.width + margin * 2;
    const stepY = size.height + margin * 2;
    const candidates: Array<{ dx: number; dy: number; dist: number }> = [];
    for (let ring = 0; ring <= 6; ring += 1) {
        for (let gx = -ring; gx <= ring; gx += 1) {
            for (let gy = -ring; gy <= ring; gy += 1) {
                if (Math.max(Math.abs(gx), Math.abs(gy)) !== ring) continue;
                candidates.push({ dx: gx * stepX, dy: gy * stepY, dist: gx * gx + gy * gy });
            }
        }
    }
    candidates.sort((a, b) => a.dist - b.dist);
    for (const candidate of candidates) {
        const rect: Rect = { x: desired.x + candidate.dx, y: desired.y + candidate.dy, width: size.width, height: size.height };
        if (!nodes.some((node) => overlaps(rect, { x: node.position.x, y: node.position.y, width: node.width, height: node.height }, margin))) {
            return { x: rect.x, y: rect.y };
        }
    }
    return desired;
}

export function planInspirationApply({
    nodes,
    connections,
    selectedNodeId,
    center,
    request,
    createId,
}: {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    /** 单选节点 id（多选/未选传 null）。 */
    selectedNodeId: string | null;
    /** 画布中心（世界坐标），无选中节点新建时的期望落点。 */
    center: Position;
    request: InspirationApplyRequest;
    createId: () => string;
}): InspirationApplyResult {
    const { item, landing } = request;
    const selected = selectedNodeId ? nodes.find((node) => node.id === selectedNodeId) || null : null;
    const unchanged = { nodes, connections, selectedNodeIds: [] as string[], connected: false };

    if (!item.text.trim()) return { ...unchanged, ok: false, message: i18n.t("canvas.inspiration.msgEmptyText", { defaultValue: "「{{title}}」没有可填入的文本，未做任何修改", title: item.title }) };

    if (landing === "fill") {
        if (!isInspirationFillTarget(selected)) {
            return { ...unchanged, ok: false, message: i18n.t("canvas.inspiration.msgNoFillTarget", { defaultValue: "未选中可填入提示词的节点（文本/配置/图片/视频/音频），请先选中一个节点，或切换到「新建文本节点」" }) };
        }
        const filled = fillNode(selected, item);
        const before = selected.type === CanvasNodeType.Text ? selected.metadata?.content || "" : (selected.metadata?.composerContent ?? selected.metadata?.prompt ?? "");
        const after = filled.type === CanvasNodeType.Text ? filled.metadata?.content || "" : (filled.metadata?.prompt ?? "");
        if (before === after) return { ...unchanged, ok: true, message: i18n.t("canvas.inspiration.msgAlreadyIncluded", { defaultValue: "「{{title}}」已包含该内容，未重复添加", title: selected.title }), selectedNodeIds: [selected.id] };
        return {
            ok: true,
            message: item.applyMode === "append" ? i18n.t("canvas.inspiration.msgAppended", { defaultValue: "已把「{{item}}」追加到「{{target}}」的提示词", item: item.title, target: selected.title }) : i18n.t("canvas.inspiration.msgFilled", { defaultValue: "已把「{{item}}」填入「{{target}}」", item: item.title, target: selected.title }),
            nodes: nodes.map((node) => (node.id === selected.id ? filled : node)),
            connections,
            selectedNodeIds: [selected.id],
            connected: false,
        };
    }

    // 新建文本节点：有选中节点时落在它左侧（文本作上游喂给选中节点），自动避让；
    // 连线走既有准入 validateConnection，不合法时节点照建、原因明示，不冒充已连线。
    const size = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
    const desired = selected ? { x: selected.position.x - size.width - 96, y: selected.position.y } : { x: center.x - size.width / 2, y: center.y - size.height / 2 };
    const position = findFreeNodePosition(desired, size, nodes);
    const created: CanvasNodeData = {
        id: createId(),
        type: CanvasNodeType.Text,
        title: item.title.slice(0, 40) || size.title,
        position,
        width: size.width,
        height: size.height,
        metadata: { content: item.text, status: "idle", fontSize: 14 },
    };
    const nextNodes = [...nodes, created];
    if (!selected) {
        return { ok: true, message: i18n.t("canvas.inspiration.msgCreatedNoSelection", { defaultValue: "已新建文本节点「{{title}}」（未选中节点，未连线）", title: created.title }), nodes: nextNodes, connections, selectedNodeIds: [created.id], createdNodeId: created.id, connected: false };
    }
    const validation = validateConnection(created.id, selected.id, nextNodes, connections);
    if (!validation.ok) {
        return {
            ok: true,
            message: i18n.t("canvas.inspiration.msgCreatedNotConnected", { defaultValue: "已新建文本节点「{{title}}」，但未与「{{target}}」连线：{{reason}}", title: created.title, target: selected.title, reason: validation.message }),
            nodes: nextNodes,
            connections,
            selectedNodeIds: [created.id],
            createdNodeId: created.id,
            connected: false,
        };
    }
    return {
        ok: true,
        message: i18n.t("canvas.inspiration.msgCreatedConnected", { defaultValue: "已新建文本节点「{{title}}」并连到「{{target}}」", title: created.title, target: selected.title }),
        nodes: nextNodes,
        connections: [...connections, { id: createId(), fromNodeId: created.id, toNodeId: selected.id }],
        selectedNodeIds: [created.id],
        createdNodeId: created.id,
        connected: true,
    };
}
