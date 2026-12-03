/**
 * 角色工作室（D2）：在主体库（D1）之上补的角色生产流纯逻辑——视图槽位、一键落画布的
 * 节点编排、角色一致性引用统计。存储仍是主体库的 Subject（锁定图只存引用），本模块不落盘。
 *
 * 槽位只是组织口径：锁定图的 role 是自由文本，槽位由 role 关键词派生展示；给某张图改槽位
 * 就是把它的 role 改写成该槽位的规范标签，不新增存储字段、不改变引用的本质。
 *
 * 落画布与主体库「用于生成」（project.tsx 的 applySubjectToCanvas）同构：设定落文本节点、
 * 锁定图逐张落图片节点；工作室的差异只是成套编排——多一个角色节点作中心件（角色卡的
 * content = 主锁定图、prompt = 设定文本，是既有节点形态）。不建连线：角色节点按连线准入
 * （canvas-node-geometry 的 kind 表）不接受任何输入，硬连会造出生成侧必然丢弃的非法边。
 */

import { nanoid } from "nanoid";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

import { subjectReferenceList, type Subject, type SubjectLockImage, type SubjectReference } from "./subject-library";

/* ------------------------------------------------------------------ 视图槽位 */

export type CharacterViewSlotId = "front" | "side" | "back" | "closeup" | "other";

/** 槽位定义：roleLabel 是写入存储的规范 role 文本（other 无规范标签，见 setLockImageSlot）。 */
export const CHARACTER_VIEW_SLOTS: readonly { id: CharacterViewSlotId; roleLabel: string }[] = [
    { id: "front", roleLabel: "正面" },
    { id: "side", roleLabel: "侧面" },
    { id: "back", roleLabel: "背面" },
    { id: "closeup", roleLabel: "特写" },
    { id: "other", roleLabel: "" },
];

const SLOT_KEYWORDS: readonly { slot: Exclude<CharacterViewSlotId, "other">; keywords: readonly string[] }[] = [
    { slot: "back", keywords: ["背", "back", "rear"] },
    { slot: "side", keywords: ["侧", "side", "profile"] },
    { slot: "closeup", keywords: ["特写", "面部", "脸", "closeup", "close-up", "face"] },
    { slot: "front", keywords: ["正", "front"] },
];

/** 由 role 自由文本派生槽位：按 背→侧→特写→正 的顺序匹配关键词（「正面特写」归特写），都不中归 other。 */
export function viewSlotOfRole(role?: string): CharacterViewSlotId {
    const text = (role ?? "").trim().toLowerCase();
    if (!text) return "other";
    for (const { slot, keywords } of SLOT_KEYWORDS) {
        if (keywords.some((keyword) => text.includes(keyword))) return slot;
    }
    return "other";
}

export type SlottedLockImage = { image: SubjectLockImage; index: number; slot: CharacterViewSlotId };

/** 把锁定图组按槽位分组（保持原序），供工作室槽位区展示。 */
export function groupLockImagesBySlot(images: readonly SubjectLockImage[]): Record<CharacterViewSlotId, SlottedLockImage[]> {
    const groups: Record<CharacterViewSlotId, SlottedLockImage[]> = { front: [], side: [], back: [], closeup: [], other: [] };
    images.forEach((image, index) => {
        const slot = viewSlotOfRole(image.role);
        groups[slot].push({ image, index, slot });
    });
    return groups;
}

/**
 * 给第 index 张锁定图改槽位（不可变）：写规范 role 标签；改到 other 时，若原 role 本就派生自
 * 已知槽位则清掉 role（显式移出槽位），原 role 是自定义文本（如「三视图」）则原样保留。
 */
export function setLockImageSlot(images: readonly SubjectLockImage[], index: number, slot: CharacterViewSlotId): SubjectLockImage[] {
    return images.map((image, i) => {
        if (i !== index) return image;
        if (slot === "other") return viewSlotOfRole(image.role) === "other" ? image : { ...image, role: undefined };
        const label = CHARACTER_VIEW_SLOTS.find((item) => item.id === slot)?.roleLabel;
        return { ...image, role: label || undefined };
    });
}

/** 主锁定图：正面槽第一张可用图，其次任意第一张可用图；可用 = 有 url 或 storageKey（与「用于生成」同过滤口径）。 */
export function primaryLockReference(subject: Subject): SubjectReference | undefined {
    const usable = subjectReferenceList(subject).filter((reference) => reference.url || reference.storageKey);
    return usable.find((reference) => viewSlotOfRole(reference.role) === "front") ?? usable[0];
}

/* ------------------------------------------------------------------ 一键落画布 */

export type CharacterDeployment = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    /** 实际落下的锁定图张数（可用引用数）。 */
    imageCount: number;
};

/**
 * 角色成套编排（纯函数）：角色节点居中、设定文本节点在左、锁定图节点在右成行。
 * origin 是角色节点的左上角。无任何可用锁定图时返回 null（与「用于生成」的空引用早退同口径）。
 * createId 可注入（测试用），缺省 nanoid——与 applySubjectToCanvas 的落法一致。
 */
export function buildCharacterDeployment(subject: Subject, origin: { x: number; y: number }, createId: () => string = nanoid): CharacterDeployment | null {
    const usable = subjectReferenceList(subject).filter((reference) => reference.url || reference.storageKey);
    if (!usable.length) return null;
    const primary = primaryLockReference(subject);
    if (!primary) return null;
    const profileText = [subject.profile.appearance, subject.profile.outfit, subject.profile.personality].filter((line) => line?.trim()).join("\n");
    const characterSize = NODE_DEFAULT_SIZE[CanvasNodeType.Character];
    const imageSize = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const nodes: CanvasNodeData[] = [];

    if (profileText) {
        nodes.push({
            id: createId(),
            type: CanvasNodeType.Text,
            title: subject.name,
            position: { x: origin.x - 320 - 56, y: origin.y },
            width: 320,
            height: 240,
            metadata: { content: `${subject.name}\n${profileText}` },
        });
    }
    nodes.push({
        id: createId(),
        type: CanvasNodeType.Character,
        title: subject.name,
        position: { x: origin.x, y: origin.y },
        width: characterSize.width,
        height: characterSize.height,
        metadata: { content: primary.url, storageKey: primary.storageKey, prompt: profileText, status: "idle" },
    });
    usable.forEach((reference, index) => {
        nodes.push({
            id: createId(),
            type: CanvasNodeType.Image,
            title: reference.label,
            position: { x: origin.x + characterSize.width + 56 + index * (imageSize.width + 24), y: origin.y },
            width: imageSize.width,
            height: imageSize.height,
            metadata: { content: reference.url, storageKey: reference.storageKey, mimeType: "image/png" },
        });
    });
    return { nodes, connections: [], imageCount: usable.length };
}

/* ------------------------------------------------------------------ 一致性检查 */

/** 统计输入的最小结构（useCanvasStore 的 CanvasProject 天然满足）。 */
export type CharacterUsageProjectInput = {
    id: string;
    title: string;
    nodes: readonly CanvasNodeData[];
    connections: readonly CanvasConnection[];
};

export type CharacterUsageCategory = "anchor" | "reference" | "owned" | "downstream";

export type CharacterUsageProjectSummary = {
    projectId: string;
    projectTitle: string;
    /** 锚点：本身就是锁定图的节点（图片/角色节点持有锁定图的 storageKey 或地址）。 */
    anchors: { nodeId: string; title: string }[];
    /** 生成引用：产物节点的 references 记录里带了锁定图地址（生成时把它当了参考图）。 */
    referenceUses: { nodeId: string; title: string }[];
    /** 派生结果：inputOwnerId 指向锚点节点的结果（以角色/锁定图为生成入口产出）。 */
    ownedResults: { nodeId: string; title: string }[];
    /** 连线下游：从锚点沿连线可达的其余节点（只记个数与标题，不重复计入上面三类）。 */
    downstream: { nodeId: string; title: string }[];
};

export type CharacterUsageSummary = {
    projects: CharacterUsageProjectSummary[];
    totals: Record<CharacterUsageCategory, number>;
};

/**
 * 角色一致性引用统计（纯函数）：在全部已保存项目里按节点 metadata 与连线查该角色的引用。
 * 可查范围（如实）：匹配只认 storageKey 相等、节点 content 与锁定图 url 相等、批量图子项的
 * storageKey、产物 references 里记录的参考图 url、结果节点的 inputOwnerId；查不到的形态
 * （如参考图被转存后换了新 storageKey、引用只留在未保存的画布状态里）不在统计内。
 * 每个节点只归一类，优先级 anchor > reference > owned > downstream。
 */
export function summarizeCharacterUsage(subject: Subject, projects: readonly CharacterUsageProjectInput[]): CharacterUsageSummary {
    const lockKeys = new Set(subject.lockImages.map((image) => image.storageKey).filter((key): key is string => !!key));
    const lockUrls = new Set(subject.lockImages.map((image) => image.url).filter((url): url is string => !!url));
    const totals: Record<CharacterUsageCategory, number> = { anchor: 0, reference: 0, owned: 0, downstream: 0 };
    const summaries: CharacterUsageProjectSummary[] = [];

    const nodeMatchesLock = (node: CanvasNodeData): boolean => {
        const metadata = node.metadata;
        if (!metadata) return false;
        if (metadata.storageKey && lockKeys.has(metadata.storageKey)) return true;
        if (metadata.content && lockUrls.has(metadata.content)) return true;
        return (metadata.images ?? []).some((image) => !!image.storageKey && lockKeys.has(image.storageKey));
    };

    for (const project of projects) {
        const categorized = new Set<string>();
        const pick = (nodes: CanvasNodeData[]) => nodes.map((node) => ({ nodeId: node.id, title: node.title }));

        const anchors = project.nodes.filter(nodeMatchesLock);
        anchors.forEach((node) => categorized.add(node.id));

        const referenceUses = project.nodes.filter((node) => !categorized.has(node.id) && (node.metadata?.references ?? []).some((reference) => lockUrls.has(reference)));
        referenceUses.forEach((node) => categorized.add(node.id));

        const anchorIds = new Set(anchors.map((node) => node.id));
        const ownedResults = project.nodes.filter((node) => !categorized.has(node.id) && !!node.metadata?.inputOwnerId && anchorIds.has(node.metadata.inputOwnerId));
        ownedResults.forEach((node) => categorized.add(node.id));

        const downstream: CanvasNodeData[] = [];
        const queue = [...anchorIds];
        const visited = new Set(queue);
        while (queue.length) {
            const current = queue.shift()!;
            for (const connection of project.connections) {
                if (connection.fromNodeId !== current || visited.has(connection.toNodeId)) continue;
                visited.add(connection.toNodeId);
                queue.push(connection.toNodeId);
                if (!categorized.has(connection.toNodeId)) {
                    const node = project.nodes.find((item) => item.id === connection.toNodeId);
                    if (node) downstream.push(node);
                }
            }
        }

        const summary: CharacterUsageProjectSummary = {
            projectId: project.id,
            projectTitle: project.title,
            anchors: pick(anchors),
            referenceUses: pick(referenceUses),
            ownedResults: pick(ownedResults),
            downstream: pick(downstream),
        };
        totals.anchor += anchors.length;
        totals.reference += referenceUses.length;
        totals.owned += ownedResults.length;
        totals.downstream += downstream.length;
        if (anchors.length || referenceUses.length || ownedResults.length || downstream.length) summaries.push(summary);
    }
    return { projects: summaries, totals };
}
