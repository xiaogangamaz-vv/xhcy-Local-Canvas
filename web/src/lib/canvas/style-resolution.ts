import { sanitizeDirectorSelections, type DirectorDimension, type DirectorSelection } from "@/lib/canvas/director-presets";
import { getStyleGradingPreset, sanitizeStylePalette } from "@/lib/canvas/style-palette";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

/**
 * 风格来源解析（泳道 B：风格节点组内连线生效 + 冲突优先级可视化）。
 *
 * 此前风格只认「直连到生成节点的风格节点」+ 配置节点自有勾选；风格节点放进分组后
 * 对组内生成节点不生效（差距表 7.3「风格节点形态（只认直连）」）。本模块统一解析
 * 三档来源，优先级从低到高（后者同维度覆盖前者，与 buildDirectorPrompt 既有口径一致）：
 *   1. own   配置节点自有勾选/配色/调色（仅配置节点）；
 *   2. group 组内风格节点：与生成节点同组（metadata.groupId 相同）的风格节点，
 *            以及连到生成节点所在分组节点的风格节点；组内生成节点自动继承，
 *            无需逐个连线；
 *   3. direct 直连风格节点：连线直达生成节点，最具体、优先级最高。
 * 同档内按连线/节点列表顺序，后者覆盖前者。同一风格节点多路命中只算一次，
 * 取最高档位置（直连 > 组内），避免重复拼后缀。
 *
 * 返回 sources 供界面可视化冲突：每档来源的标题、档位、贡献维度，
 * 以及被更高档覆盖的维度（overriddenDimensions），用户能看出谁压了谁。
 */

export type StyleSourceTier = "own" | "group" | "direct";

export type StyleSource = {
    nodeId: string;
    title: string;
    tier: StyleSourceTier;
    selections: DirectorSelection[];
    palette: string[];
    gradingId?: string;
    /** 该来源贡献的导演维度（去重）。 */
    dimensions: DirectorDimension[];
    /** 被更高优先级来源同维度覆盖的维度（本来源这些维度不生效）。 */
    overriddenDimensions: DirectorDimension[];
    /** 配色是否被更高优先级来源覆盖。 */
    paletteOverridden: boolean;
    /** 调色分级是否被更高优先级来源覆盖。 */
    gradingOverridden: boolean;
};

export type StyleResolution = {
    /** 按优先级从低到高排列的来源（拼后缀时按此顺序合并）。 */
    sources: StyleSource[];
    /** 合并后的导演勾选（own → group → direct，同维度后者胜）。 */
    selections: DirectorSelection[];
    /** 生效自建配色（最后一个有定义的来源）。 */
    palette: string[];
    /** 生效调色分级 id（最后一个有定义的来源）。 */
    gradingId?: string;
};

function sourceOf(node: CanvasNodeData, tier: StyleSourceTier): StyleSource {
    const selections = sanitizeDirectorSelections(node.metadata?.directorSelections);
    const dimensions = Array.from(new Set(selections.flatMap((selection) => selection.dimensions)));
    return {
        nodeId: node.id,
        title: node.title || node.id,
        tier,
        selections,
        palette: sanitizeStylePalette(node.metadata?.stylePalette),
        gradingId: getStyleGradingPreset(node.metadata?.styleGrading) ? (node.metadata?.styleGrading as string) : undefined,
        dimensions,
        overriddenDimensions: [],
        paletteOverridden: false,
        gradingOverridden: false,
    };
}

function hasStyle(source: StyleSource): boolean {
    return Boolean(source.selections.length || source.palette.length || source.gradingId);
}

/**
 * 解析某生成节点的全部风格来源。
 * 非配置的生成节点（图片/视频/音频/文本）自身 metadata 勾选不生效（与旧口径一致，
 * 防结果节点留痕字段误触发），只认组内与直连风格节点。
 */
export function resolveStyleSources(sourceNode: CanvasNodeData, nodes: readonly CanvasNodeData[], connections: readonly CanvasConnection[]): StyleResolution {
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const directIds: string[] = [];
    for (const conn of connections) {
        if (conn.toNodeId !== sourceNode.id) continue;
        const from = nodeById.get(conn.fromNodeId);
        if (from?.type === CanvasNodeType.Style && !directIds.includes(from.id)) directIds.push(from.id);
    }
    const groupIds: string[] = [];
    const groupId = sourceNode.metadata?.groupId;
    if (groupId) {
        // 同组成员风格节点（节点列表序）。
        for (const node of nodes) {
            if (node.type === CanvasNodeType.Style && node.id !== sourceNode.id && node.metadata?.groupId === groupId && !groupIds.includes(node.id)) groupIds.push(node.id);
        }
        // 连到分组节点的风格节点（连线序）。
        for (const conn of connections) {
            if (conn.toNodeId !== groupId) continue;
            const from = nodeById.get(conn.fromNodeId);
            if (from?.type === CanvasNodeType.Style && !groupIds.includes(from.id)) groupIds.push(from.id);
        }
    }
    const sources: StyleSource[] = [];
    if (sourceNode.type === CanvasNodeType.Config) {
        const own = sourceOf(sourceNode, "own");
        if (hasStyle(own)) sources.push(own);
    }
    for (const id of groupIds) {
        if (directIds.includes(id)) continue; // 多路命中取最高档（direct），不重复计
        const node = nodeById.get(id);
        if (!node) continue;
        const source = sourceOf(node, "group");
        if (hasStyle(source)) sources.push(source);
    }
    for (const id of directIds) {
        const node = nodeById.get(id);
        if (!node) continue;
        const source = sourceOf(node, "direct");
        if (hasStyle(source)) sources.push(source);
    }
    // 冲突标注：某维度的最终胜者是最后一个贡献该维度的来源，其余贡献者记被覆盖。
    const winnerByDimension = new Map<DirectorDimension, number>();
    sources.forEach((source, index) => source.dimensions.forEach((dimension) => winnerByDimension.set(dimension, index)));
    let paletteWinner = -1;
    let gradingWinner = -1;
    sources.forEach((source, index) => {
        if (source.palette.length) paletteWinner = index;
        if (source.gradingId) gradingWinner = index;
    });
    sources.forEach((source, index) => {
        source.overriddenDimensions = source.dimensions.filter((dimension) => winnerByDimension.get(dimension) !== index);
        source.paletteOverridden = Boolean(source.palette.length) && paletteWinner !== index;
        source.gradingOverridden = Boolean(source.gradingId) && gradingWinner !== index;
    });
    return {
        sources,
        selections: sources.flatMap((source) => source.selections),
        palette: paletteWinner >= 0 ? sources[paletteWinner].palette : [],
        gradingId: gradingWinner >= 0 ? sources[gradingWinner].gradingId : undefined,
    };
}

/**
 * 某风格节点当前影响的生成节点（界面可视化用）：
 * 直连的生成节点 + 同组生成节点 + 连到分组时该组全部生成成员。
 * 生成节点口径：配置节点，或带 generationMode 的图片/视频/音频/文本节点。
 */
export function styleNodeAudience(styleNode: CanvasNodeData, nodes: readonly CanvasNodeData[], connections: readonly CanvasConnection[]): Array<{ nodeId: string; title: string; via: "direct" | "group" }> {
    const isGeneration = (node: CanvasNodeData) => node.type === CanvasNodeType.Config || Boolean(node.metadata?.generationMode);
    const audience = new Map<string, { nodeId: string; title: string; via: "direct" | "group" }>();
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    for (const conn of connections) {
        if (conn.fromNodeId !== styleNode.id) continue;
        const target = nodeById.get(conn.toNodeId);
        if (!target) continue;
        if (target.type === CanvasNodeType.Group) {
            for (const member of nodes) {
                if (member.metadata?.groupId === target.id && isGeneration(member) && !audience.has(member.id)) audience.set(member.id, { nodeId: member.id, title: member.title || member.id, via: "group" });
            }
        } else if (isGeneration(target)) {
            audience.set(target.id, { nodeId: target.id, title: target.title || target.id, via: "direct" });
        }
    }
    const groupId = styleNode.metadata?.groupId;
    if (groupId) {
        for (const member of nodes) {
            if (member.id !== styleNode.id && member.metadata?.groupId === groupId && isGeneration(member) && !audience.has(member.id)) {
                audience.set(member.id, { nodeId: member.id, title: member.title || member.id, via: "group" });
            }
        }
    }
    return [...audience.values()];
}
