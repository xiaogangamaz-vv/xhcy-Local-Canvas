import { getMediaBlob, resolveMediaUrl } from "@/services/file-storage";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

import { nodeMediaSize, resolveSequenceFrame } from "./sequence-frame";
import type { FilmSequence, SequenceTextClip, SequenceTrackState, SequenceTransitionKind } from "./sequence-model";
import { SEQUENCE_TRANSITION_SEC, transitionDurationSec } from "./sequence-transition";

/**
 * 把画布上的一组节点整理成剪映导出用的顺序工程：
 * 视频与图片节点混排成主序列（视频轨，首尾相接），音频节点单独成音频序列（音频轨，从 0 依次排布）。
 * 排序与元数据补齐都在这里完成，写出器（jianying-draft.ts）只吃整理好的工程。
 */

export type JianyingClipKind = "video" | "photo" | "audio";
export type JianyingClip = {
    nodeId: string;
    title: string;
    storageKey: string;
    /** 时间线上的有效时长（已除以倍速）；源范围见 sourceStartSec/sourceDurationSec。 */
    durationSec: number;
    width: number;
    height: number;
    /** 缺省为视频片段；图片片段标 "photo"，音频片段标 "audio"（只出现在 audioClips 里，宽高为 0）。 */
    kind?: JianyingClipKind;
    /** 时间线片段编辑（第四批，来自 sequence-model；节点顺序导出时缺省即原样）。 */
    sourceStartSec?: number;
    sourceDurationSec?: number;
    /** 所选视频实测源长（秒，来自 durationMs）；缺省=时长未核实，严格交付须明示（A5）。 */
    sourceMediaDurationSec?: number;
    /** 镜号（分镜导出时），源区间报告点名用。 */
    shotNo?: number;
    speed?: number;
    volume?: number;
    fadeInSec?: number;
    fadeOutSec?: number;
    muted?: boolean;
    /** 本片段到下一主序列片段的转场（只挂在镜头最后一个启用段上）。 */
    transitionAfter?: SequenceTransitionKind;
    shotKey?: string;
    segmentId?: string;
    /** 显式时间线起点（分离音轨与镜头对齐用）；缺省按顺序首尾相接。 */
    startSec?: number;
    /** 分离音轨条目来源镜头键。 */
    detachedFromShotKey?: string;
};
/** 一条已对齐到主序列片段的台词（字幕轨数据源，见 alignSubtitles）。 */
export type JianyingSubtitle = { clipNodeId: string; text: string; startSec?: number; durationSec?: number; speaker?: string };
/** 导出报告条目：降级/跳过/缺失逐条显形，code 稳定可测，message 为用户可读原文。 */
export type ExportReportEntry = { code: string; message: string };
/**
 * 转场导出时长（秒）：sequence-model 只记转场类型、没有时长字段，导出侧统一取
 * sequence-transition 的默认 0.5 秒并按相邻段长钳制，与预览/MP4 同一口径，
 * 各格式写出器共用 exportTransitionDurationSec，不各写一份钳制。
 */
export const EXPORT_TRANSITION_DURATION_SEC = SEQUENCE_TRANSITION_SEC;

/** 某处转场的导出时长（秒）：与预览窗口 transitionDurationSec 完全一致。 */
export function exportTransitionDurationSec(kind: SequenceTransitionKind, fromDurationSec: number, toDurationSec: number): number {
    return transitionDurationSec(kind, fromDurationSec, toDurationSec);
}

export type ExportTarget = "jianying" | "premiere" | "fcpxml" | "edl";
/**
 * 转场五种 → 各目标软件的映射（唯一口径表，写出器只查表不自创）：
 * cut 不落转场；dissolve 各家都有溶解；fade-black/white 在 Premiere/FCPXML 有对应、
 * EDL 只有溶解标记故降级；pixel-dissolve 仅 Premiere（FCP7 Pixel Dissolve）有对应，
 * 其余降级溶解；剪映草稿的转场素材结构未经真机验证，不编造结构，全部降级硬切并进报告。
 * 返回 mapped 为目标侧名称（null = 不落转场），degraded 表示与原类型不一致、必须进报告。
 */
export function mapTransitionForExport(kind: SequenceTransitionKind, target: ExportTarget): { mapped: string | null; degraded: boolean } {
    if (kind === "cut") return { mapped: null, degraded: false };
    if (target === "jianying") return { mapped: null, degraded: true };
    if (kind === "dissolve") return { mapped: target === "edl" ? "D" : "Cross Dissolve", degraded: false };
    if (kind === "fade-black") {
        if (target === "premiere") return { mapped: "Dip to Black", degraded: false };
        if (target === "fcpxml") return { mapped: "Fade to Black", degraded: false };
        return { mapped: "D", degraded: true };
    }
    if (kind === "fade-white") {
        if (target === "premiere") return { mapped: "Dip to White", degraded: false };
        if (target === "fcpxml") return { mapped: "Fade to White", degraded: false };
        return { mapped: "D", degraded: true };
    }
    // pixel-dissolve
    if (target === "premiere") return { mapped: "Pixel Dissolve", degraded: false };
    return { mapped: target === "edl" ? "D" : "Cross Dissolve", degraded: true };
}

export const TRANSITION_LABEL: Record<SequenceTransitionKind, string> = {
    cut: "硬切",
    dissolve: "溶解",
    "fade-black": "黑场",
    "fade-white": "白场",
    "pixel-dissolve": "像素溶解",
};

/** 某目标下全部转场的降级报告（逐处点名镜头），写出器共用。 */
export function transitionDegradeReport(clips: readonly JianyingClip[], target: ExportTarget, targetLabel: string): ExportReportEntry[] {
    const report: ExportReportEntry[] = [];
    clips.forEach((clip, index) => {
        if (!clip.transitionAfter || index >= clips.length - 1) return;
        const { mapped, degraded } = mapTransitionForExport(clip.transitionAfter, target);
        if (!degraded) return;
        report.push({
            code: "transition-degraded",
            message: `「${clip.title}」后的${TRANSITION_LABEL[clip.transitionAfter]}转场在${targetLabel}中${mapped ? `降级为${mapped === "D" ? "溶解标记" : mapped}` : "无法表达、降级为硬切"}（转场时长按导出默认 ${EXPORT_TRANSITION_DURATION_SEC} 秒）`,
        });
    });
    return report;
}
export type JianyingProject = {
    name: string;
    fps: 30;
    width: number;
    height: number;
    /** 主序列（视频轨）总时长；草稿总时长在写出时取主序列与音频序列两者较大值。 */
    durationSec: number;
    clips: JianyingClip[];
    audioClips?: JianyingClip[];
    /** 与主序列片段对齐的台词（来自文本节点）；没有文本节点时缺省。 */
    subtitles?: JianyingSubtitle[];
    /** 有文本节点但最终没能对齐到任何片段的条数；写出方据此如实降级提示，不静默丢弃。 */
    unalignedSubtitleCount?: number;
    /** 文本系统片段（标题/字幕/标注/片头，来自 sequence-model textClips）。 */
    textClips?: SequenceTextClip[];
    trackStates?: Record<string, SequenceTrackState>;
    /** 素材同步报告（film.missingReport 原样透传，导出前逐条报错清单的数据源）。 */
    missingReport?: FilmSequence["missingReport"];
    /** 组装期报告（停用/隐藏/静音跳过、缺失剔除等），写出器报告与之合并展示。 */
    exportReport?: ExportReportEntry[];
};
export type JianyingSkip = { nodeId: string; title: string; reason: string };

export type SequenceSegment = { clip: JianyingClip; startSec: number; durationSec: number };
export type SequenceLayout = { main: SequenceSegment[]; audio: SequenceSegment[]; totalSec: number };

/**
 * 两个写出器（剪映 jianying-draft.ts、Premiere premiere-export.ts）共用的序列排布：
 * 主序列与音频序列各自从 0 首尾相接，总时长取两者较大值（与剪映草稿既有口径一致）。
 * 镜头排序与元数据补齐仍在 buildJianyingProject，这里只做纯排布，不再各写一份。
 */
export function layoutSequence(project: JianyingProject): SequenceLayout {
    const lay = (clips: JianyingClip[]): SequenceSegment[] => {
        let cursor = 0;
        return clips.map((clip) => {
            // 分离音轨等带显式起点的条目按起点落位，其余首尾相接（既有口径不变）。
            const startSec = typeof clip.startSec === "number" && Number.isFinite(clip.startSec) ? Math.max(0, clip.startSec) : cursor;
            const segment: SequenceSegment = { clip, startSec, durationSec: clip.durationSec };
            cursor = Math.max(cursor, startSec + clip.durationSec);
            return segment;
        });
    };
    const main = lay(project.clips);
    const audio = lay(project.audioClips ?? []);
    const total = (segments: SequenceSegment[]) => segments.reduce((max, segment) => Math.max(max, segment.startSec + segment.durationSec), 0);
    return { main, audio, totalSec: Math.max(total(main), total(audio)) };
}

/**
 * 台词文本与主序列片段的对齐（字幕轨数据源，已拍板口径：文本节点）：
 * 1) 连线优先——文本节点与某主序列片段节点有连线（任一方向）即归该片段；连到多个片段时归序列中最靠前的一个；
 *    多个文本归同一片段时按传入顺序用换行拼接。
 * 2) 顺序兜底——未被连线认领的文本按传入顺序，依次配给还没有台词的片段。
 * 3) 仍配不上的文本计入 unalignedCount，不静默丢弃。
 * texts 须已按导出排序键（sortKey）定序，clips 为主序列顺序。
 */
export function alignSubtitles(clips: JianyingClip[], texts: { nodeId: string; text: string }[], connections: CanvasConnection[]): { subtitles: JianyingSubtitle[]; unalignedCount: number } {
    const order = new Map(clips.map((clip, index) => [clip.nodeId, index]));
    const byClip = new Map<string, string[]>();
    const consumed = new Set<string>();
    const push = (clipNodeId: string, text: string) => byClip.set(clipNodeId, [...(byClip.get(clipNodeId) ?? []), text]);
    for (const item of texts) {
        const linked = connections
            .flatMap((connection) => (connection.fromNodeId === item.nodeId ? [connection.toNodeId] : connection.toNodeId === item.nodeId ? [connection.fromNodeId] : []))
            .filter((id) => order.has(id))
            .sort((a, b) => order.get(a)! - order.get(b)!);
        if (linked.length) {
            push(linked[0], item.text);
            consumed.add(item.nodeId);
        }
    }
    const freeClips = clips.filter((clip) => !byClip.has(clip.nodeId));
    let unalignedCount = 0;
    texts
        .filter((item) => !consumed.has(item.nodeId))
        .forEach((item, index) => {
            const clip = freeClips[index];
            if (clip) push(clip.nodeId, item.text);
            else unalignedCount += 1;
        });
    const subtitles = clips.filter((clip) => byClip.has(clip.nodeId)).map((clip) => ({ clipNodeId: clip.nodeId, text: byClip.get(clip.nodeId)!.join("\n") }));
    return { subtitles, unalignedCount };
}

const FPS = 30 as const;
// 探测单个素材元数据的最长等待：超过就放弃这个镜头，不拖住整次导出。
const PROBE_TIMEOUT_MS = 8000;
/** 图片片段在视频轨上的默认时长（秒），导出弹窗里可逐个修改。 */
export const JIANYING_IMAGE_DURATION_SEC = 3;

/** 同层排序键：标题镜号优先，其次空间阅读序（行桶 → x），最后用 id 保证确定性。 */
function sortKey(node: CanvasNodeData): [number, number, number, string] {
    const match = node.title.match(/\d+/);
    const titleNumber = match ? Number.parseInt(match[0], 10) : Number.POSITIVE_INFINITY;
    return [titleNumber, Math.round(node.position.y / 150), node.position.x, node.id];
}

function compareKey(a: [number, number, number, string], b: [number, number, number, string]) {
    if (a[0] !== b[0]) return a[0] - b[0];
    if (a[1] !== b[1]) return a[1] - b[1];
    if (a[2] !== b[2]) return a[2] - b[2];
    return a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0;
}

const EXPORTABLE_TYPES: ReadonlySet<string> = new Set([CanvasNodeType.Video, CanvasNodeType.Image, CanvasNodeType.Audio]);

/**
 * 只保留可导出的视频/图片/音频节点并定序：连线链优先（Kahn 拓扑，仅取候选集内的连线），
 * 同层可选节点按 sortKey 取最小；有环时剩余节点按同一键追加到末尾。
 */
export function orderCanvasNodesForExport(nodes: CanvasNodeData[], connections: CanvasConnection[]): CanvasNodeData[] {
    const candidates = nodes.filter((node) => EXPORTABLE_TYPES.has(node.type));
    const candidateIds = new Set(candidates.map((node) => node.id));
    const byId = new Map(candidates.map((node) => [node.id, node]));
    const indegree = new Map<string, number>(candidates.map((node) => [node.id, 0]));
    const outgoing = new Map<string, string[]>();
    for (const connection of connections) {
        if (!candidateIds.has(connection.fromNodeId) || !candidateIds.has(connection.toNodeId)) continue;
        if (connection.fromNodeId === connection.toNodeId) continue;
        indegree.set(connection.toNodeId, (indegree.get(connection.toNodeId) || 0) + 1);
        outgoing.set(connection.fromNodeId, [...(outgoing.get(connection.fromNodeId) || []), connection.toNodeId]);
    }

    const keys = new Map(candidates.map((node) => [node.id, sortKey(node)]));
    const available = candidates.filter((node) => (indegree.get(node.id) || 0) === 0);
    const ordered: CanvasNodeData[] = [];
    const placed = new Set<string>();
    while (available.length) {
        available.sort((a, b) => compareKey(keys.get(a.id)!, keys.get(b.id)!));
        const next = available.shift()!;
        ordered.push(next);
        placed.add(next.id);
        for (const targetId of outgoing.get(next.id) || []) {
            const remaining = (indegree.get(targetId) || 0) - 1;
            indegree.set(targetId, remaining);
            if (remaining === 0) available.push(byId.get(targetId)!);
        }
    }
    // 有环时 Kahn 会留下剩余节点：按同一排序键追加，保证结果仍然确定。
    const rest = candidates.filter((node) => !placed.has(node.id)).sort((a, b) => compareKey(keys.get(a.id)!, keys.get(b.id)!));
    return [...ordered, ...rest];
}

type ProbedMeta = { durationSec?: number; width?: number; height?: number };

/** 用 <video> 元素实测一个素材的时长与尺寸；测不到（超时/报错/无 DOM）返回空。 */
function probeVideoMeta(url: string): Promise<ProbedMeta> {
    if (!url || typeof document === "undefined") return Promise.resolve({});
    return new Promise((resolve) => {
        const video = document.createElement("video");
        const timer = window.setTimeout(() => finish({}), PROBE_TIMEOUT_MS);
        const finish = (meta: ProbedMeta) => {
            window.clearTimeout(timer);
            video.removeAttribute("src");
            resolve(meta);
        };
        video.onloadedmetadata = () =>
            finish({
                durationSec: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined,
                width: video.videoWidth || undefined,
                height: video.videoHeight || undefined,
            });
        video.onerror = () => finish({});
        video.preload = "metadata";
        video.src = url;
    });
}

/** 用 <audio> 元素实测一个音频素材的时长；测不到（超时/报错/无 DOM）返回空。 */
function probeAudioMeta(url: string): Promise<ProbedMeta> {
    if (!url || typeof document === "undefined") return Promise.resolve({});
    return new Promise((resolve) => {
        const audio = document.createElement("audio");
        const timer = window.setTimeout(() => finish({}), PROBE_TIMEOUT_MS);
        const finish = (meta: ProbedMeta) => {
            window.clearTimeout(timer);
            audio.removeAttribute("src");
            resolve(meta);
        };
        audio.onloadedmetadata = () => finish({ durationSec: Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : undefined });
        audio.onerror = () => finish({});
        audio.preload = "metadata";
        audio.src = url;
    });
}

/** 用 <img> 元素实测一张图片的原始尺寸；测不到（超时/报错/无 DOM）返回空。 */
function probeImageMeta(url: string): Promise<ProbedMeta> {
    if (!url || typeof document === "undefined") return Promise.resolve({});
    return new Promise((resolve) => {
        const image = document.createElement("img");
        const timer = window.setTimeout(() => finish({}), PROBE_TIMEOUT_MS);
        const finish = (meta: ProbedMeta) => {
            window.clearTimeout(timer);
            image.removeAttribute("src");
            resolve(meta);
        };
        image.onload = () => finish({ width: image.naturalWidth || undefined, height: image.naturalHeight || undefined });
        image.onerror = () => finish({});
        image.src = url;
    });
}

/** 探测用的素材地址：本地 Blob 的 object URL 优先，其次媒体库解析，再次节点内容 URL。 */
async function probeUrlFor(storageKey: string, contentUrl: string): Promise<{ url: string; revoke: boolean }> {
    if (storageKey) {
        try {
            const blob = await getMediaBlob(storageKey);
            if (blob) return { url: URL.createObjectURL(blob), revoke: true };
        } catch {
            // 媒体库不可用时继续走解析兜底。
        }
        try {
            const resolved = await resolveMediaUrl(storageKey, contentUrl);
            if (resolved) return { url: resolved, revoke: false };
        } catch {
            // 落到内容 URL。
        }
    }
    return { url: contentUrl, revoke: false };
}

/** 图片节点的素材取主图（images 里被选中的那张），节点自身字段兜底。 */
function imageSource(node: CanvasNodeData): { storageKey: string; contentUrl: string; width?: number; height?: number } {
    const metadata = node.metadata;
    const images = metadata?.images || [];
    const primary = images.find((image) => image.id === (metadata?.primaryImageId || images[0]?.id));
    return {
        storageKey: primary?.storageKey || metadata?.storageKey || "",
        contentUrl: primary?.content || metadata?.content || "",
        // 尺寸提取与时间线共用 nodeMediaSize，不在此另写一份主图口径。
        ...nodeMediaSize(node),
    };
}

export async function buildJianyingProject(nodes: CanvasNodeData[], connections: CanvasConnection[], projectName: string): Promise<{ project: JianyingProject; skipped: JianyingSkip[] }> {
    const ordered = orderCanvasNodesForExport(nodes, connections);
    const clips: JianyingClip[] = [];
    const audioClips: JianyingClip[] = [];
    const skipped: JianyingSkip[] = [];

    for (const node of ordered) {
        const title = node.title || node.id;

        if (node.type === CanvasNodeType.Audio) {
            const storageKey = node.metadata?.storageKey || "";
            const contentUrl = node.metadata?.content || "";
            if (!storageKey && !contentUrl) {
                skipped.push({ nodeId: node.id, title, reason: "没有可用素材" });
                continue;
            }
            // 音频时长不假定：metadata 没有就实测，测不到就跳过并提示。
            let durationSec = node.metadata?.durationMs ? node.metadata.durationMs / 1000 : undefined;
            if (!durationSec) {
                const { url, revoke } = await probeUrlFor(storageKey, contentUrl);
                const probed = await probeAudioMeta(url);
                if (revoke && url) URL.revokeObjectURL(url);
                durationSec = probed.durationSec;
            }
            if (!durationSec) {
                skipped.push({ nodeId: node.id, title, reason: "缺少时长" });
                continue;
            }
            audioClips.push({ nodeId: node.id, title, storageKey, durationSec, width: 0, height: 0, kind: "audio" });
            continue;
        }

        if (node.type === CanvasNodeType.Image) {
            const source = imageSource(node);
            if (!source.storageKey && !source.contentUrl) {
                skipped.push({ nodeId: node.id, title, reason: "没有可用素材" });
                continue;
            }
            let { width, height } = source;
            if (!width || !height) {
                const { url, revoke } = await probeUrlFor(source.storageKey, source.contentUrl);
                const probed = await probeImageMeta(url);
                if (revoke && url) URL.revokeObjectURL(url);
                width = width ?? probed.width;
                height = height ?? probed.height;
            }
            if (!width || !height) {
                skipped.push({ nodeId: node.id, title, reason: "缺少图片尺寸" });
                continue;
            }
            clips.push({ nodeId: node.id, title, storageKey: source.storageKey, durationSec: JIANYING_IMAGE_DURATION_SEC, width, height, kind: "photo" });
            continue;
        }

        const storageKey = node.metadata?.storageKey || "";
        const contentUrl = node.metadata?.content || "";
        if (!storageKey && !contentUrl) {
            skipped.push({ nodeId: node.id, title, reason: "没有可用素材" });
            continue;
        }
        let durationSec = node.metadata?.durationMs ? node.metadata.durationMs / 1000 : undefined;
        let { width, height } = nodeMediaSize(node);
        if (!durationSec || !width || !height) {
            const { url, revoke } = await probeUrlFor(storageKey, contentUrl);
            const probed = await probeVideoMeta(url);
            if (revoke && url) URL.revokeObjectURL(url);
            durationSec = durationSec ?? probed.durationSec;
            width = width ?? probed.width;
            height = height ?? probed.height;
        }
        if (!durationSec || !width || !height) {
            skipped.push({ nodeId: node.id, title, reason: "缺少时长或尺寸" });
            continue;
        }
        clips.push({ nodeId: node.id, title, storageKey, durationSec, width, height });
    }

    // 字幕轨数据源：文本节点的正文（metadata.content，与 canvas-export 的文本口径一致），
    // 按导出排序键定序后与主序列片段对齐（连线优先、顺序兜底，见 alignSubtitles）。
    const textEntries = nodes
        .filter((node) => node.type === CanvasNodeType.Text)
        .map((node) => ({ node, text: (node.metadata?.content ?? "").trim() }))
        .filter((entry) => entry.text)
        .sort((a, b) => compareKey(sortKey(a.node), sortKey(b.node)))
        .map((entry) => ({ nodeId: entry.node.id, text: entry.text }));
    const { subtitles, unalignedCount } = alignSubtitles(clips, textEntries, connections);

    // 工程画幅整对跟随主素材（resolveSequenceFrame 唯一口径），不拼各片段宽高最大值。
    const frame = resolveSequenceFrame(clips);
    const project: JianyingProject = {
        name: projectName,
        fps: FPS,
        width: frame.width,
        height: frame.height,
        durationSec: clips.reduce((sum, clip) => sum + clip.durationSec, 0),
        clips,
        audioClips,
        ...(subtitles.length ? { subtitles } : {}),
        ...(textEntries.length ? { unalignedSubtitleCount: unalignedCount } : {}),
    };
    return { project, skipped };
}

/** 节点素材 storageKey（图片取主图，与 imageSource 同口径；其余取节点自身）。 */
function nodeStorageKey(node: CanvasNodeData | undefined): string {
    if (!node) return "";
    if (node.type === CanvasNodeType.Image) return imageSource(node).storageKey;
    return node.metadata?.storageKey || "";
}

/**
 * 时间线成片序列 → 导出工程（第四批）：启用段逐段成 clip（源入出点/变速/音量/淡入淡出/静音
 * 全部带上），停用镜头/停用段/隐藏轨跳过并逐条进报告，静音轨片段置静音并报告，
 * 分离音轨按镜头导出位置对齐成音频条目，文本片段与 missingReport 原样透传。
 * 缺失产物（film.missingReport）逐条进报告且对应镜头不落轨——导出前报错清单，
 * 不静默剔除。字幕时间按导出序列重排（停用/缺失镜头不占位），与主序列同轴。
 */
export function buildProjectFromFilmSequence(film: FilmSequence, nodes: readonly CanvasNodeData[], projectName: string): { project: JianyingProject; report: ExportReportEntry[] } {
    const report: ExportReportEntry[] = [];
    const nodesById = new Map((nodes || []).map((node) => [node.id, node]));
    const missingByKey = new Map(film.missingReport.map((item) => [item.key, item]));
    const clips: JianyingClip[] = [];
    const exportedStartByShot = new Map<string, number>();
    const exportedDurationByShot = new Map<string, number>();
    let cursor = 0;
    let skippedDurationSec = 0;

    for (const shot of film.shots) {
        const label = `第 ${shot.no} 镜${shot.title ? `「${shot.title}」` : ""}`;
        const missing = missingByKey.get(shot.key);
        if (missing) {
            report.push({
                code: shot.enabled ? "missing-product" : "missing-product-disabled",
                message: `${label}${missing.reason === "product-missing" ? "的产物节点已被删除" : "还没有产物"}，${shot.enabled ? "无法导出、已从导出序列剔除" : "且该镜已停用，不进入导出"}`,
            });
        }
        if (!shot.enabled) {
            report.push({ code: "shot-disabled", message: `${label}已停用，不进入导出` });
            skippedDurationSec += shot.durationSec;
            continue;
        }
        if (shot.trackHidden) {
            report.push({ code: "track-hidden", message: `${label}所在视频轨 ${shot.track + 1} 已隐藏，跳过导出` });
            skippedDurationSec += shot.durationSec;
            continue;
        }
        if (missing || !shot.productNodeId) {
            skippedDurationSec += shot.durationSec;
            continue;
        }
        const productNode = nodesById.get(shot.productNodeId);
        const storageKey = nodeStorageKey(productNode);
        const size = productNode ? nodeMediaSize(productNode) : {};
        if (!storageKey) {
            report.push({ code: "missing-media", message: `${label}的产物节点没有可读取的素材，已从导出序列剔除` });
            skippedDurationSec += shot.durationSec;
            continue;
        }
        if (!size.width || !size.height) {
            report.push({ code: "missing-size", message: `${label}的产物缺少尺寸信息，已从导出序列剔除（与节点顺序导出同口径）` });
            skippedDurationSec += shot.durationSec;
            continue;
        }
        if (shot.videoProductMissing) {
            report.push({ code: "video-product-missing", message: `${label}的视频产物已被删除，当前只能以静帧进入时间线；视频交付视为缺视频，不能自动用静帧替代` });
        }
        if (shot.referenceImageMissing && shot.productKind === "video") {
            report.push({ code: "reference-image-missing", message: `${label}的参考图不在当前集合中，但视频产物可用，视频照常导出` });
        }
        if (shot.trackMuted) report.push({ code: "track-muted", message: `${label}所在视频轨 ${shot.track + 1} 已静音，该镜声音按静音导出` });
        const enabledSegments = shot.segments.filter((segment) => segment.enabled);
        for (const segment of shot.segments) {
            if (!segment.enabled) report.push({ code: "segment-disabled", message: `${label}片段 ${segment.index + 1} 已停用，不进入导出` });
        }
        if (!enabledSegments.length) {
            report.push({ code: "shot-no-enabled-segment", message: `${label}没有启用片段，不进入导出` });
            skippedDurationSec += shot.durationSec;
            continue;
        }
        exportedStartByShot.set(shot.key, cursor);
        let shotDuration = 0;
        enabledSegments.forEach((segment, index) => {
            clips.push({
                nodeId: shot.productNodeId as string,
                title: enabledSegments.length > 1 ? `${shot.title || label} · 段${segment.index + 1}` : shot.title || label,
                storageKey,
                durationSec: segment.durationSec,
                width: size.width as number,
                height: size.height as number,
                kind: shot.productKind === "image" ? "photo" : "video",
                sourceStartSec: segment.sourceStartSec,
                sourceDurationSec: Math.round((segment.sourceEndSec - segment.sourceStartSec) * 1000) / 1000,
                sourceMediaDurationSec: shot.productKind === "video" && productNode?.metadata?.durationMs ? Math.round(productNode.metadata.durationMs) / 1000 : undefined,
                shotNo: shot.no,
                speed: shot.speed,
                volume: shot.volume,
                fadeInSec: shot.fadeInSec,
                fadeOutSec: shot.fadeOutSec,
                muted: shot.muted || shot.trackMuted,
                transitionAfter: index === enabledSegments.length - 1 ? shot.transitionAfter : undefined,
                shotKey: shot.key,
                segmentId: segment.id,
            });
            shotDuration += segment.durationSec;
            cursor += segment.durationSec;
        });
        exportedDurationByShot.set(shot.key, shotDuration);
    }

    const audioTrackMuted = Boolean(film.trackStates.audio?.muted);
    const audioTrackHidden = Boolean(film.trackStates.audio?.hidden);
    if (audioTrackMuted) report.push({ code: "track-muted", message: "音频轨已静音，全部音频条目按静音导出" });
    if (audioTrackHidden) report.push({ code: "track-hidden", message: "音频轨已隐藏，全部音频条目跳过导出" });
    const audioClips: JianyingClip[] = [];
    if (!audioTrackHidden) {
        for (const audio of film.audioClips) {
            if (audio.detachedFromShotKey) {
                const shot = film.shots.find((item) => item.key === audio.detachedFromShotKey);
                const startSec = exportedStartByShot.get(audio.detachedFromShotKey);
                if (!shot || startSec === undefined || !audio.hasMedia) {
                    report.push({ code: "detached-audio-missing", message: `「${audio.title}」的源镜头未进入导出或无视频产物，分离音轨条目跳过` });
                    continue;
                }
                const storageKey = nodeStorageKey(nodesById.get(shot.productNodeId || ""));
                if (!storageKey) {
                    report.push({ code: "detached-audio-missing", message: `「${audio.title}」的源镜头素材不可读取，分离音轨条目跳过` });
                    continue;
                }
                audioClips.push({
                    nodeId: audio.nodeId,
                    title: audio.title,
                    storageKey,
                    durationSec: exportedDurationByShot.get(shot.key) ?? audio.durationSec ?? shot.durationSec,
                    width: 0,
                    height: 0,
                    kind: "audio",
                    startSec,
                    sourceStartSec: 0,
                    sourceDurationSec: shot.baseDurationSec,
                    sourceMediaDurationSec: nodesById.get(shot.productNodeId || "")?.metadata?.durationMs ? Math.round(nodesById.get(shot.productNodeId || "")!.metadata!.durationMs!) / 1000 : undefined,
                    shotNo: shot.no,
                    speed: shot.speed,
                    volume: audio.volume ?? shot.volume,
                    fadeInSec: shot.fadeInSec,
                    fadeOutSec: shot.fadeOutSec,
                    muted: audioTrackMuted || Boolean(audio.muted),
                    detachedFromShotKey: shot.key,
                });
                continue;
            }
            const node = nodesById.get(audio.nodeId);
            const storageKey = nodeStorageKey(node);
            if (!audio.hasMedia || !storageKey) {
                report.push({ code: "audio-missing-media", message: `音频「${audio.title || audio.nodeId}」没有可用素材，跳过导出` });
                continue;
            }
            if (!audio.durationSec) {
                report.push({ code: "audio-missing-duration", message: `音频「${audio.title || audio.nodeId}」缺少时长，跳过导出（不假定时长）` });
                continue;
            }
            audioClips.push({
                nodeId: audio.nodeId,
                title: audio.title || "音频",
                storageKey,
                durationSec: audio.durationSec,
                width: 0,
                height: 0,
                kind: "audio",
                muted: audioTrackMuted || Boolean(audio.muted),
                volume: audio.volume,
            });
        }
    }

    const subtitleHidden = Boolean(film.trackStates.subtitle?.hidden);
    if (subtitleHidden && film.subtitles.length) report.push({ code: "track-hidden", message: `字幕轨已隐藏，${film.subtitles.length} 条分镜台词不进入导出` });
    const subtitles: JianyingSubtitle[] = subtitleHidden
        ? []
        : film.subtitles.flatMap((cue) => {
              const startSec = exportedStartByShot.get(cue.key);
              const shot = film.shots.find((item) => item.key === cue.key);
              if (startSec === undefined || !shot?.productNodeId) {
                  report.push({ code: "subtitle-shot-skipped", message: `台词「${cue.text.slice(0, 20)}」所属镜头未进入导出，该条字幕跳过` });
                  return [];
              }
              return [{ clipNodeId: shot.productNodeId, text: cue.text, speaker: cue.speaker, startSec, durationSec: exportedDurationByShot.get(cue.key) ?? cue.endSec - cue.startSec }];
          });

    const textHidden = Boolean(film.trackStates.text?.hidden);
    if (textHidden && film.textClips.length) report.push({ code: "track-hidden", message: `文本轨已隐藏，${film.textClips.length} 条文本片段不进入导出` });
    const textClips = textHidden ? [] : film.textClips;
    if (textClips.length && skippedDurationSec > 0) {
        report.push({ code: "text-clip-timing-axis", message: "有镜头被停用/隐藏/剔除，文本片段仍按时间线原始起点导出，位置可能与成片错位，请在目标软件里核对" });
    }

    report.push(...validateExportSourceRanges({ clips, audioClips } as JianyingProject));
    const frame = resolveSequenceFrame(clips);
    const project: JianyingProject = {
        name: projectName,
        fps: FPS,
        width: frame.width,
        height: frame.height,
        durationSec: clips.reduce((sum, clip) => sum + clip.durationSec, 0),
        clips,
        audioClips,
        ...(subtitles.length ? { subtitles } : {}),
        ...(textClips.length ? { textClips } : {}),
        trackStates: film.trackStates,
        missingReport: film.missingReport,
        exportReport: report,
    };
    return { project, report };
}

export function safeExportFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_").trim();
}

function safeResourceTitle(title: string) {
    return safeExportFileName(title).replace(/\s+/g, "_").slice(0, 40) || "clip";
}

/** FNV-1a 32 位哈希十六进制（素材命名短指纹，各导出包共用同一口径）。 */
export function exportHashHex(value: string) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i += 1) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

function mediaExtension(mimeType: string, clip: JianyingClip) {
    const byMime: Record<string, string> = {
        "video/mp4": "mp4",
        "video/webm": "webm",
        "video/quicktime": "mov",
        "audio/mpeg": "mp3",
        "audio/wav": "wav",
        "audio/x-wav": "wav",
        "audio/ogg": "ogg",
        "audio/mp4": "m4a",
        "audio/x-m4a": "m4a",
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/webp": "webp",
        "image/gif": "gif",
    };
    if (byMime[mimeType]) return byMime[mimeType];
    return clip.kind === "audio" ? "mp3" : clip.kind === "photo" ? "png" : "mp4";
}

export type CollectedExportMedia = {
    /** 剔除读不到素材后的重建工程（画幅/时长按保留片段现算）。 */
    project: JianyingProject;
    /** 与 [...project.clips, ...project.audioClips] 一一对应的包内相对路径。 */
    resourcePaths: string[];
    resourceFiles: { name: string; data: Blob }[];
    exported: number;
    droppedTitles: string[];
    droppedMainTitles: string[];
    droppedAudioTitles: string[];
    report: ExportReportEntry[];
};

/**
 * 各导出包共用的素材收集：按 storageKey 逐个取字节，读不到的片段剔除并逐条进报告
 * （不静默丢段），剩余片段重建工程与资源序号；主序列全军覆没时抛错、不产出空包。
 * 同一素材被多段引用时各段各打包一份（与既有剪映/Premiere 包口径一致）。
 */
export async function collectExportMedia(project: JianyingProject): Promise<CollectedExportMedia> {
    if (!project.clips.length) throw new Error("没有可导出的片段");
    const keptMain: { clip: JianyingClip; blob: Blob }[] = [];
    const keptAudio: { clip: JianyingClip; blob: Blob }[] = [];
    const droppedTitles: string[] = [];
    const droppedMainTitles: string[] = [];
    const droppedAudioTitles: string[] = [];
    const report: ExportReportEntry[] = [];
    const collect = async (clips: JianyingClip[], kept: { clip: JianyingClip; blob: Blob }[], dropped: string[]) => {
        for (const clip of clips) {
            let blob: Blob | null = null;
            if (clip.storageKey) {
                try {
                    blob = await getMediaBlob(clip.storageKey);
                } catch {
                    blob = null;
                }
            }
            if (blob) kept.push({ clip, blob });
            else {
                droppedTitles.push(clip.title);
                dropped.push(clip.title);
                report.push({ code: "media-unreadable", message: `「${clip.title}」素材读取失败，已从导出包剔除` });
            }
        }
    };
    await collect(project.clips, keptMain, droppedMainTitles);
    await collect(project.audioClips ?? [], keptAudio, droppedAudioTitles);
    if (!keptMain.length) {
        throw new Error(`全部主序列片段的素材都读取失败，无法导出：${droppedTitles.join("、")}`);
    }
    if (droppedTitles.length && (project.subtitles?.length || project.textClips?.length)) {
        report.push({ code: "timing-shift-after-drop", message: "有片段因素材缺失被剔除，字幕/文本片段的时间仍按剔除前序列导出，可能错位，请在目标软件里核对" });
    }
    const keptClips = keptMain.map((item) => item.clip);
    const frame = resolveSequenceFrame(keptClips);
    const rebuilt: JianyingProject = {
        ...project,
        clips: keptClips,
        audioClips: keptAudio.map((item) => item.clip),
        width: frame.width,
        height: frame.height,
        durationSec: keptClips.reduce((sum, clip) => sum + clip.durationSec, 0),
    };
    const keptAll = [...keptMain, ...keptAudio];
    const resourcePaths = keptAll.map((item, index) => `Resources/${String(index + 1).padStart(2, "0")}-${safeResourceTitle(item.clip.title)}-${exportHashHex(item.clip.storageKey).slice(0, 6)}.${mediaExtension(item.blob.type, item.clip)}`);
    return {
        project: rebuilt,
        resourcePaths,
        resourceFiles: keptAll.map((item, index) => ({ name: resourcePaths[index], data: item.blob })),
        exported: keptAll.length,
        droppedTitles,
        droppedMainTitles,
        droppedAudioTitles,
        report,
    };
}

/**
 * 源区间检查（A5）：源入点+源时长不得大于所选视频实测源长（变速按源范围判断，
 * 不拿目标播放秒数当源长）。无实测值报「时长未核实」，不自动裁掉或补帧。
 * 图片片段无源长概念，跳过。精度沿用现有 round3（毫秒）。
 */
export function validateExportSourceRanges(project: Pick<JianyingProject, "clips" | "audioClips">): ExportReportEntry[] {
    const report: ExportReportEntry[] = [];
    const check = (clip: JianyingClip) => {
        if (clip.kind === "photo") return;
        const label = clip.shotNo ? `第 ${clip.shotNo} 镜「${clip.title}」` : `「${clip.title}」`;
        const sourceStart = clip.sourceStartSec ?? 0;
        const sourceDuration = clip.sourceDurationSec ?? clip.durationSec * (clip.speed ?? 1);
        if (clip.sourceMediaDurationSec === undefined) {
            // 只有分镜导出（带镜号）或显式源范围的片段才要求核实；普通节点顺序导出沿用旧行为不新增拦截。
            if (clip.shotNo !== undefined || clip.sourceDurationSec !== undefined) {
                report.push({ code: "source-duration-unverified", message: `${label}时长未核实（无实测源长），源区间 ${sourceStart}–${Math.round((sourceStart + sourceDuration) * 1000) / 1000} 秒未经核对，请返回修改或确认后再交付` });
            }
            return;
        }
        if (sourceStart + sourceDuration > clip.sourceMediaDurationSec + 0.0015) {
            report.push({ code: "source-out-of-range", message: `${label}源区间越界：需要源 ${sourceStart}–${Math.round((sourceStart + sourceDuration) * 1000) / 1000} 秒，实测源长只有 ${clip.sourceMediaDurationSec} 秒，请返回修改分镜时长或分割点` });
        }
    };
    project.clips.forEach(check);
    (project.audioClips ?? []).filter((clip) => clip.detachedFromShotKey).forEach(check);
    return report;
}
