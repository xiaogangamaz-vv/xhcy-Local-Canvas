/**
 * 参考图条来源与角色交换纯逻辑（收尾批泳道 A 第 3 项）：
 * 历史（工作台日志预览媒体）/ 主体库（锁定图）/ 我的素材 → 统一参考添加载荷；
 * 首尾帧一键交换（顺序 + 角色同步交换）；两张参考图角色互换。
 * 本模块不建节点、不读存储：载荷由接线方落节点并连线，content 为空但有 storageKey 时
 * 接线方先解析本地媒体 URL，解析不到必须显形报错，不建空参考冒充成功。
 */

import type { UnifiedGenerationHistoryEntry } from "./generation-history";
import type { ReferenceRole } from "./reference-roles";
import type { Subject } from "./subject-library";

export type ReferenceAddPayload = {
    kind: "image" | "video" | "audio" | "text";
    title: string;
    /** 媒体 URL/dataUrl 或文本正文；仅有 storageKey 时为空串，接线方解析。 */
    content: string;
    storageKey?: string;
};

/** 历史条目 → 参考载荷：只有带预览媒体的成功条目可直加，其余返回 null（UI 明示不可加原因）。 */
export function historyEntryToReference(entry: UnifiedGenerationHistoryEntry): ReferenceAddPayload | null {
    if (entry.status !== "succeeded" || !entry.preview) return null;
    const { kind, url, storageKey } = entry.preview;
    if (!url && !storageKey) return null;
    return { kind, title: entry.title || entry.promptSummary || "历史结果", content: url || "", storageKey };
}

/** 主体 → 参考载荷：取首张锁定图；无锁定图返回 null。 */
export function subjectToReference(subject: Subject): ReferenceAddPayload | null {
    const lock = subject.lockImages.find((image) => image.storageKey || image.url);
    if (!lock) return null;
    return { kind: "image", title: subject.name, content: lock.url || "", storageKey: lock.storageKey };
}

/**
 * 首尾帧一键交换：effectiveImageIds 为当前有效顺序的图片参考 id（首=首帧、次=尾帧，
 * 与生成侧 frames 模式取 [0]/[1] 同口径）。交换两者在持久化 order 中的位置，
 * 并同步交换两者的角色标注（角色跟着图走还是跟着位置走？首尾帧语义在位置，
 * 角色标注描述图本身用途，故角色随图交换位置后保持与图绑定——即 roles 不变）。
 * 不足 2 张返回 null。
 */
export function swapFirstLastFrame(order: readonly string[], effectiveImageIds: readonly string[]): string[] | null {
    if (effectiveImageIds.length < 2) return null;
    const [first, second] = effectiveImageIds;
    const next = [...order];
    for (const id of [first, second]) if (!next.includes(id)) next.push(id);
    const firstIndex = next.indexOf(first);
    const secondIndex = next.indexOf(second);
    [next[firstIndex], next[secondIndex]] = [next[secondIndex], next[firstIndex]];
    return next;
}

/** 两张参考图角色互换：一方无角色时等价于把角色挪给另一方；同 id 原样返回。 */
export function swapReferenceRoles(roles: Readonly<Record<string, ReferenceRole>>, a: string, b: string): Record<string, ReferenceRole> {
    if (a === b) return { ...roles };
    const next = { ...roles };
    const roleA = roles[a];
    const roleB = roles[b];
    if (roleB) next[a] = roleB;
    else delete next[a];
    if (roleA) next[b] = roleA;
    else delete next[b];
    return next;
}
