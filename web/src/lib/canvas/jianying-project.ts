import { getMediaBlob, resolveMediaUrl } from "@/services/file-storage";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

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
    durationSec: number;
    width: number;
    height: number;
    /** 缺省为视频片段；图片片段标 "photo"，音频片段标 "audio"（只出现在 audioClips 里，宽高为 0）。 */
    kind?: JianyingClipKind;
};
export type JianyingProject = {
    name: string;
    fps: 30;
    width: number;
    height: number;
    /** 主序列（视频轨）总时长；草稿总时长在写出时取主序列与音频序列两者较大值。 */
    durationSec: number;
    clips: JianyingClip[];
    audioClips?: JianyingClip[];
};
export type JianyingSkip = { nodeId: string; title: string; reason: string };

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
        width: primary?.naturalWidth || metadata?.naturalWidth || undefined,
        height: primary?.naturalHeight || metadata?.naturalHeight || undefined,
    };
}

export async function buildJianyingProject(
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
    projectName: string,
): Promise<{ project: JianyingProject; skipped: JianyingSkip[] }> {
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
        let width = node.metadata?.naturalWidth || undefined;
        let height = node.metadata?.naturalHeight || undefined;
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

    const project: JianyingProject = {
        name: projectName,
        fps: FPS,
        width: clips.reduce((max, clip) => Math.max(max, clip.width), 0),
        height: clips.reduce((max, clip) => Math.max(max, clip.height), 0),
        durationSec: clips.reduce((sum, clip) => sum + clip.durationSec, 0),
        clips,
        audioClips,
    };
    return { project, skipped };
}
