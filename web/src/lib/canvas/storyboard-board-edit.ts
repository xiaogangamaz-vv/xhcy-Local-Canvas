/**
 * 故事板编辑层（ComfyReel 中项 #19）：分镜格拖拽重排、空格从历史填充、故事板组内拖图让位。
 * 全部纯函数：入参节点列表不被修改，成功返回新数组（只替换受影响节点，其余同引用），
 * 失败返回原数组（同引用）+ 可读 error，调用方必须把 error 显形，不许静默吞掉。
 *
 * 纪律：
 * - 重排只改镜头顺序与镜号（按新顺序 1..N 重编），镜头全部字段原样保留；写回前过
 *   批 C #11 的每镜描述校验（validateRuleDraft 的 missing-description），缺描述直接拒绝
 *   并点名镜号——重排不许绕过校验，也不许顺手把描述改掉。
 * - 分镜表节点的标题（自定义组名）与其它 metadata 一律不碰，重排/填充后组名保留。
 * - 填充只认画布上已有的图片/视频产物节点（历史产物），不触发任何生成。
 */

import { readNodeStoryboardMirror, type StoryboardMirror, type StoryboardShotMirror } from "./storyboard-mirror";
import { postprocessStoryboardMirror } from "./storyboard-postprocess";
import { validateRuleDraft } from "./storyboard-rule-engine";
import { sequenceShotKey } from "./sequence-model";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export type StoryboardEditResult = {
    nodes: CanvasNodeData[];
    /** 失败原因（中文原文，调用方直接显形）；成功时缺省。 */
    error?: string;
};

/** 镜头稳定键（与故事板卡片 key / 时间线 shotKey 同口径）。 */
export function storyboardShotKey(shot: Pick<StoryboardShotMirror, "id" | "no">, index: number): string {
    return sequenceShotKey(shot, index);
}

function findBoard(nodes: readonly CanvasNodeData[], boardNodeId: string): { index: number; node: CanvasNodeData; mirror: StoryboardMirror } | null {
    const index = (nodes || []).findIndex((node) => node?.id === boardNodeId);
    if (index < 0) return null;
    const mirror = readNodeStoryboardMirror(nodes[index]);
    if (!mirror) return null;
    return { index, node: nodes[index], mirror };
}

function replaceMirror(nodes: readonly CanvasNodeData[], index: number, mirror: StoryboardMirror): CanvasNodeData[] {
    const copy = [...nodes];
    const node = copy[index];
    // 只替换 metadata.storyboard：标题（自定义组名）与其它 metadata 字段原样保留。
    copy[index] = { ...node, metadata: { ...node.metadata, storyboard: mirror } };
    return copy;
}

/**
 * 每镜描述校验（批 C #11 同一真源）：返回缺描述的镜号列表（按当前顺序）。
 * 故事板重排/填充写回前都过这一道，缺描述时拒绝写入并点名。
 */
export function missingDescriptionShotNos(shots: readonly StoryboardShotMirror[]): number[] {
    return validateRuleDraft((shots || []).map((shot) => ({ sceneIndex: 0, no: shot.no, title: shot.title })))
        .filter((issue) => issue.code === "missing-description")
        .map((issue) => issue.shotNo ?? 0);
}

/**
 * 分镜格重排：orderedKeys 必须是当前全部镜头键的一个排列（不多不少不重复），
 * 否则拒绝并说明。顺序无变化时原样返回（同引用，调用方跳过写回）。
 * 成功时镜号按新顺序重编 1..N，并过后处理层（id/产物继承口径与 Agent 写路径一致）。
 */
export function reorderStoryboardShots(nodes: readonly CanvasNodeData[], boardNodeId: string, orderedKeys: readonly string[]): StoryboardEditResult {
    const board = findBoard(nodes, boardNodeId);
    if (!board) return { nodes: nodes as CanvasNodeData[], error: "分镜表节点不存在或镜像无效，无法重排" };
    const shots = board.mirror.shots;
    const keyed = shots.map((shot, index) => ({ shot, key: storyboardShotKey(shot, index) }));
    const byKey = new Map(keyed.map((item) => [item.key, item.shot]));
    if (orderedKeys.length !== shots.length || new Set(orderedKeys).size !== orderedKeys.length || orderedKeys.some((key) => !byKey.has(key))) {
        return { nodes: nodes as CanvasNodeData[], error: "重排清单与当前镜头不一致（镜头已被增删），请刷新后重试" };
    }
    if (orderedKeys.every((key, index) => key === keyed[index].key)) return { nodes: nodes as CanvasNodeData[] };
    const missing = missingDescriptionShotNos(shots);
    if (missing.length) {
        return { nodes: nodes as CanvasNodeData[], error: `第 ${missing.join("、")} 镜缺少画面描述，补齐描述后再重排（每镜必须有描述）` };
    }
    const reordered = orderedKeys.map((key, index) => ({ ...byKey.get(key)!, no: index + 1 }));
    const { mirror } = postprocessStoryboardMirror(board.mirror, { version: 1, step: board.mirror.step, confirmedSteps: board.mirror.confirmedSteps, shots: reordered });
    return { nodes: replaceMirror(nodes, board.index, mirror) };
}

/** 历史填充候选：画布上未被任何分镜镜头引用的图片/视频产物节点（按节点列表顺序）。 */
export function listStoryboardHistoryCandidates(nodes: readonly CanvasNodeData[]): CanvasNodeData[] {
    const referenced = new Set<string>();
    for (const node of nodes || []) {
        const mirror = readNodeStoryboardMirror(node);
        if (!mirror) continue;
        for (const shot of mirror.shots) {
            if (shot.imageNodeId) referenced.add(shot.imageNodeId);
            if (shot.videoNodeId) referenced.add(shot.videoNodeId);
        }
    }
    return (nodes || []).filter(
        (node) => (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video) && !referenced.has(node.id) && Boolean(node.metadata?.content || node.metadata?.storageKey),
    );
}

/**
 * 空格从历史填充：把已有产物节点绑到某镜（图片绑 imageNodeId、视频绑 videoNodeId），
 * 状态推进到 image_done / video_done（已 video_done 的镜头绑图不回退）。
 * 产物已被其它镜头引用、类型不对、镜头不存在都拒绝并说明，不静默覆盖。
 */
export function fillStoryboardShotFromHistory(nodes: readonly CanvasNodeData[], boardNodeId: string, shotKey: string, productNodeId: string): StoryboardEditResult {
    const board = findBoard(nodes, boardNodeId);
    if (!board) return { nodes: nodes as CanvasNodeData[], error: "分镜表节点不存在或镜像无效，无法填充" };
    const product = (nodes || []).find((node) => node.id === productNodeId);
    if (!product) return { nodes: nodes as CanvasNodeData[], error: `产物节点不存在：${productNodeId}` };
    if (product.type !== CanvasNodeType.Image && product.type !== CanvasNodeType.Video) {
        return { nodes: nodes as CanvasNodeData[], error: "只能用图片或视频产物填充镜头" };
    }
    const shots = board.mirror.shots;
    const targetIndex = shots.findIndex((shot, index) => storyboardShotKey(shot, index) === shotKey);
    if (targetIndex < 0) return { nodes: nodes as CanvasNodeData[], error: "镜头不存在（可能已被删除），请刷新后重试" };
    const usedBy = shots.findIndex((shot, index) => index !== targetIndex && (shot.imageNodeId === productNodeId || shot.videoNodeId === productNodeId));
    if (usedBy >= 0) return { nodes: nodes as CanvasNodeData[], error: `该产物已被第 ${shots[usedBy].no} 镜引用，不能重复填充` };
    const missing = missingDescriptionShotNos(shots);
    if (missing.length) {
        return { nodes: nodes as CanvasNodeData[], error: `第 ${missing.join("、")} 镜缺少画面描述，补齐描述后再填充（每镜必须有描述）` };
    }
    const isVideo = product.type === CanvasNodeType.Video;
    const nextShots = shots.map((shot, index) => {
        if (index !== targetIndex) return shot;
        const next: StoryboardShotMirror = { ...shot };
        if (isVideo) {
            next.videoNodeId = productNodeId;
            next.state = "video_done";
        } else {
            next.imageNodeId = productNodeId;
            if (next.state !== "video_done") next.state = "image_done";
        }
        return next;
    });
    const { mirror } = postprocessStoryboardMirror(board.mirror, { version: 1, step: board.mirror.step, confirmedSteps: board.mirror.confirmedSteps, shots: nextShots });
    return { nodes: replaceMirror(nodes, board.index, mirror) };
}

/** 改故事板组名（分镜表节点标题）：空名拒绝；重排/填充不碰标题，自定义组名由此保留。 */
export function renameStoryboardBoard(nodes: readonly CanvasNodeData[], boardNodeId: string, title: string): StoryboardEditResult {
    const index = (nodes || []).findIndex((node) => node?.id === boardNodeId);
    if (index < 0 || !readNodeStoryboardMirror(nodes[index])) return { nodes: nodes as CanvasNodeData[], error: "分镜表节点不存在或镜像无效，无法改名" };
    const nextTitle = title.trim();
    if (!nextTitle) return { nodes: nodes as CanvasNodeData[], error: "组名不能为空" };
    if (nodes[index].title === nextTitle) return { nodes: nodes as CanvasNodeData[] };
    const copy = [...nodes];
    copy[index] = { ...copy[index], title: nextTitle };
    return { nodes: copy };
}

/**
 * 故事板组内拖图让位：把组内子节点按 orderedChildIds 的新顺序重新落位——
 * 位置槽位取子节点当前阅读序（先上后下、再左后右）的位置集合，逐个让位互换，
 * 组节点标题（自定义组名）、成员关系、节点尺寸一律不碰。
 * orderedChildIds 必须是该组全部子节点的一个排列，否则拒绝并说明。
 */
export function reorderGroupChildren(nodes: readonly CanvasNodeData[], groupId: string, orderedChildIds: readonly string[]): StoryboardEditResult {
    const group = (nodes || []).find((node) => node.id === groupId && node.type === CanvasNodeType.Group);
    if (!group) return { nodes: nodes as CanvasNodeData[], error: "分组节点不存在，无法组内重排" };
    const children = (nodes || []).filter((node) => node.metadata?.groupId === groupId);
    const childIds = new Set(children.map((node) => node.id));
    if (orderedChildIds.length !== children.length || new Set(orderedChildIds).size !== orderedChildIds.length || orderedChildIds.some((id) => !childIds.has(id))) {
        return { nodes: nodes as CanvasNodeData[], error: "组内重排清单与当前成员不一致（成员已被增删），请刷新后重试" };
    }
    const slots = [...children].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x).map((node) => ({ ...node.position }));
    const currentOrder = [...children].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x).map((node) => node.id);
    if (orderedChildIds.every((id, index) => id === currentOrder[index])) return { nodes: nodes as CanvasNodeData[] };
    const positionOf = new Map(orderedChildIds.map((id, index) => [id, slots[index]]));
    return {
        nodes: (nodes || []).map((node) => {
            const position = positionOf.get(node.id);
            return position ? { ...node, position } : node;
        }),
    };
}
