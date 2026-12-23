import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

/**
 * 节点状态色四色口径（批2，差距表 S12–S17/N7）：全部节点类型共用一处派生，
 * 骨架（canvas-node 标题行状态点/运行环/整面 loading）只消费 kind 不再各自判类型。
 * - failed 红：metadata.status=error，或角色图 characterImageStatus=error
 * - generating 蓝：metadata.status=loading；角色图生成中不写 status（骨架整面替换会吞卡面），
 *   由 characterImageStatus=generating 且任务真在跑（characterLiveGenerating，骨架查任务表传入）判定，
 *   刷新后残留的 generating 无在跑任务不冒充生成中（与角色卡内口径一致）
 * - uploading 蓝：loading + uploading（文案区分，色同生成中）
 * - generated 绿：status=success，或已有产物内容（content/多结果槽位/分组有成员/风格有勾选）
 * - pending 灰：其余（空节点、未运行的配置/插件/缺失插件占位）
 */
export type NodeStatusKind = "pending" | "generating" | "uploading" | "generated" | "failed";

export function deriveNodeStatusKind(node: CanvasNodeData, options: { groupChildCount?: number; characterLiveGenerating?: boolean } = {}): NodeStatusKind {
    const metadata = node.metadata;
    if (metadata?.status === "error" || metadata?.characterImageStatus === "error") return "failed";
    if (metadata?.status === "loading") return metadata.uploading ? "uploading" : "generating";
    if (node.type === CanvasNodeType.Character && metadata?.characterImageStatus === "generating" && options.characterLiveGenerating) return "generating";
    if (metadata?.status === "success" || hasNodeOutput(node, options.groupChildCount)) return "generated";
    return "pending";
}

function hasNodeOutput(node: CanvasNodeData, groupChildCount = 0): boolean {
    const metadata = node.metadata;
    if (!metadata) return node.type === CanvasNodeType.Group && groupChildCount > 0;
    if (metadata.content?.trim()) return true;
    if (metadata.images?.some((item) => item.content) || metadata.videos?.some((item) => item.content) || metadata.audios?.some((item) => item.content) || metadata.texts?.some((item) => item.content?.trim())) return true;
    if (node.type === CanvasNodeType.Group) return groupChildCount > 0;
    if (node.type === CanvasNodeType.Style) return Boolean(metadata.directorSelections?.length || metadata.stylePalette?.length);
    return false;
}
