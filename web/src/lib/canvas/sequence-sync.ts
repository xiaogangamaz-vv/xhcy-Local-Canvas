/**
 * 素材自动同步报告（第四批 C 泳道）：逐镜核对成片引用与画布现状是否对得上，
 * 源缺失明确报错，不静默剔除。导出前检查与时间线面板警告共用同一份报告。
 *
 * 分级口径：
 * - error = 源缺失/引用断裂：产物节点已被删除、产物节点不在当前画布、产物类型
 *   与引用不一致、产物/音频节点无媒体内容、分离音轨源已断、导出目标节点已删。
 *   有 error 时 ok=false，导出应拦截或要求用户确认（由调用方决定，不在此拦截）。
 * - warning = 待生成/软上限：镜头尚无产物（no-product）、停用镜的源缺失
 *   （不进成片，降级提醒）、启用片段数超过软上限。
 * - 与 film.missingReport 同口径：missingReport 每条都在 issues 里出现
 *   （product-missing / no-product），本报告在此之上补媒体内容、类型、音频与
 *   导出目标的核对，不另造一套缺失定义。
 * - 媒体有无口径与故事板缩略图一致：图片看主图（images 主图优先，节点字段兜底），
 *   视频/音频看节点 metadata.content / storageKey。
 */

import type { FilmSequence } from "./sequence-model";
import { SEQUENCE_CLIP_SOFT_LIMIT } from "./sequence-model";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export type SequenceSyncIssueLevel = "error" | "warning";

export type SequenceSyncIssue = {
    /** 所属镜头 shotKey；非镜头问题（音频节点/导出目标/片段上限）缺省。 */
    shotKey?: string;
    /** 所属镜号；非镜头问题缺省。 */
    no?: number;
    level: SequenceSyncIssueLevel;
    /** 稳定问题码，调用方按码分流/计数，不靠解析 message。 */
    code: "product-missing" | "no-product" | "product-node-absent" | "product-kind-mismatch" | "product-no-media" | "audio-node-absent" | "audio-kind-mismatch" | "audio-no-media" | "detached-audio-broken" | "export-target-absent" | "over-clip-limit";
    /** 中文原文，可直接展示/复制。 */
    message: string;
};

export type SequenceSyncReport = {
    /** 无 error 即 true（warning 不拦导出）。 */
    ok: boolean;
    errorCount: number;
    warningCount: number;
    issues: SequenceSyncIssue[];
};

/** 节点媒体引用（与 storyboard-view-model productThumbnail 同口径）。 */
export function sequenceNodeMedia(node: CanvasNodeData | undefined): { storageKey?: string; contentUrl?: string } {
    const metadata = node?.metadata;
    if (!metadata) return {};
    if (node?.type === CanvasNodeType.Image) {
        const images = metadata.images || [];
        const primary = images.find((image) => image.id === (metadata.primaryImageId || images[0]?.id));
        return { storageKey: primary?.storageKey || metadata.storageKey || undefined, contentUrl: primary?.content || metadata.content || undefined };
    }
    return { storageKey: metadata.storageKey || undefined, contentUrl: metadata.content || undefined };
}

const hasMedia = (node: CanvasNodeData | undefined) => {
    const media = sequenceNodeMedia(node);
    return Boolean(media.storageKey || media.contentUrl);
};

const statusHint = (node: CanvasNodeData) => {
    const status = node.metadata?.status;
    const error = node.metadata?.errorDetails;
    if (status === "loading") return "（节点仍在生成/上传中）";
    if (status === "error") return error ? `（节点生成失败：${error}）` : "（节点生成失败）";
    return "";
};

/** 逐镜核对产物/音频/导出目标，产出同步报告（纯函数）。 */
export function deriveSequenceSyncReport(film: FilmSequence, nodes: readonly CanvasNodeData[]): SequenceSyncReport {
    const nodesById = new Map((nodes || []).map((node) => [node.id, node]));
    const issues: SequenceSyncIssue[] = [];
    const missingByKey = new Map(film.missingReport.map((entry) => [entry.key, entry.reason]));

    for (const shot of film.shots) {
        const level: SequenceSyncIssueLevel = shot.enabled ? "error" : "warning";
        const disabledHint = shot.enabled ? "" : "（该镜已停用，不进成片）";
        const missingReason = missingByKey.get(shot.key);
        if (missingReason === "product-missing" || shot.productMissing) {
            issues.push({
                shotKey: shot.key,
                no: shot.no,
                level,
                code: "product-missing",
                message: `第 ${shot.no} 镜引用的产物节点已被删除（源缺失），预览与导出将以占位/缺失处理${disabledHint}`,
            });
            continue;
        }
        if (missingReason === "no-product" || !shot.productNodeId) {
            issues.push({
                shotKey: shot.key,
                no: shot.no,
                level: "warning",
                code: "no-product",
                message: `第 ${shot.no} 镜尚无产物，待生成${disabledHint}`,
            });
            continue;
        }
        const node = nodesById.get(shot.productNodeId);
        if (!node) {
            issues.push({
                shotKey: shot.key,
                no: shot.no,
                level,
                code: "product-node-absent",
                message: `第 ${shot.no} 镜的产物节点不在当前画布（可能已被删除或序列数据过期），源缺失${disabledHint}`,
            });
            continue;
        }
        const expectedType = shot.productKind === "video" ? CanvasNodeType.Video : shot.productKind === "image" ? CanvasNodeType.Image : undefined;
        if (expectedType && node.type !== expectedType) {
            issues.push({
                shotKey: shot.key,
                no: shot.no,
                level,
                code: "product-kind-mismatch",
                message: `第 ${shot.no} 镜引用的是${shot.productKind === "video" ? "视频" : "图片"}产物，但节点「${node.title || node.id}」的类型是 ${node.type}，引用与产物类型不一致${disabledHint}`,
            });
            continue;
        }
        if (!hasMedia(node)) {
            issues.push({
                shotKey: shot.key,
                no: shot.no,
                level,
                code: "product-no-media",
                message: `第 ${shot.no} 镜的产物节点「${node.title || node.id}」存在但无媒体内容${statusHint(node)}，源缺失${disabledHint}`,
            });
        }
    }

    const shotByKey = new Map(film.shots.map((shot) => [shot.key, shot]));
    for (const clip of film.audioClips) {
        if (clip.detachedFromShotKey) {
            const shot = shotByKey.get(clip.detachedFromShotKey);
            if (!clip.hasMedia) {
                issues.push({
                    shotKey: clip.detachedFromShotKey,
                    no: shot?.no,
                    level: shot && !shot.enabled ? "warning" : "error",
                    code: "detached-audio-broken",
                    message: `第 ${shot?.no ?? "?"} 镜的分离音轨源已断（源镜无可用视频产物），该音轨无声${shot && !shot.enabled ? "（该镜已停用，不进成片）" : ""}`,
                });
            }
            continue;
        }
        const node = nodesById.get(clip.nodeId);
        if (!node) {
            issues.push({ level: "error", code: "audio-node-absent", message: `音频条目「${clip.title || clip.nodeId}」的节点不在当前画布，源缺失` });
            continue;
        }
        if (node.type !== CanvasNodeType.Audio) {
            issues.push({ level: "error", code: "audio-kind-mismatch", message: `音频条目「${clip.title || clip.nodeId}」的节点类型是 ${node.type}，不是音频节点` });
            continue;
        }
        if (!clip.hasMedia || !hasMedia(node)) {
            issues.push({ level: "error", code: "audio-no-media", message: `音频节点「${node.title || node.id}」无媒体内容${statusHint(node)}，该条目无声` });
        }
    }

    if (film.exportTargetNodeId && !nodesById.has(film.exportTargetNodeId)) {
        issues.push({ level: "error", code: "export-target-absent", message: "智能剪辑导出目标节点已被删除，请重新指定落点节点" });
    }
    if (film.overClipLimit) {
        issues.push({ level: "warning", code: "over-clip-limit", message: `启用片段数 ${film.enabledSegmentCount} 超过软上限 ${SEQUENCE_CLIP_SOFT_LIMIT}，只警告不拦截` });
    }

    const errorCount = issues.filter((issue) => issue.level === "error").length;
    const warningCount = issues.length - errorCount;
    return { ok: errorCount === 0, errorCount, warningCount, issues };
}

/** 可复制的中文报告文本（导出前检查与面板警告共用）。 */
export function formatSyncReport(report: SequenceSyncReport): string {
    const lines = [report.ok ? `素材同步检查：通过（${report.warningCount} 个警告）` : `素材同步检查：未通过（${report.errorCount} 个错误，${report.warningCount} 个警告）`];
    if (!report.issues.length) {
        lines.push("全部镜头产物、音频与导出目标齐全。");
        return lines.join("\n");
    }
    for (const issue of report.issues) {
        lines.push(`${issue.level === "error" ? "[错误]" : "[警告]"} ${issue.message}`);
    }
    return lines.join("\n");
}
