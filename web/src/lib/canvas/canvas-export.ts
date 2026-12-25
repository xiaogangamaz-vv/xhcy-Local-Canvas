import { saveAs } from "file-saver";

import i18n from "@/i18n";
import { createZip } from "@/lib/zip";
import { getMediaBlob } from "@/services/file-storage";
import { getImageBlob } from "@/services/image-storage";
import type { CanvasExportAsset, CanvasExportFile } from "@/types/canvas-export";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { primarySlot } from "@/lib/canvas/result-stack";
import { readNodeStoryboardMirror } from "@/lib/canvas/storyboard-mirror";
import { diffDeliveryManifests, type DeliveryDiffEntry, type DeliveryManifest } from "@/lib/canvas/delivery-manifest";

export type CanvasExportMissingItem = { projectTitle: string; storageKey: string };

export type ProjectArchiveStats = { fileCount: number; totalBytes: number; missingCount: number };

/**
 * B5 全项目归档构建（不下载）：含全部候选槽的 storageKey，文件按项目/存储键
 * 确定性排序，路径碰撞显式改名不覆盖；缺失逐条点名。原片交包只含确认选择，
 * 与全项目归档分开。deps 供测试注入假存储。
 */
export async function buildCanvasProjectsArchive(
    projects: CanvasProject[],
    deps: { getBlob?: (storageKey: string) => Promise<Blob | null>; createZip?: typeof createZip } = {},
): Promise<{ zip: Blob; missing: CanvasExportMissingItem[]; stats: ProjectArchiveStats }> {
    const getBlob = deps.getBlob || ((key: string) => (key.startsWith("image:") ? getImageBlob(key) : getMediaBlob(key)));
    const missing: CanvasExportMissingItem[] = [];
    const zipFiles: { name: string; data: BlobPart }[] = [];
    const usedPaths = new Set<string>(["projects.json"]);
    const exportedProjects = [];
    for (const project of projects) {
        const files: CanvasExportAsset[] = [];
        const keys = collectStorageKeys(project).sort();
        const blobs = await Promise.all(keys.map(async (storageKey) => ({ storageKey, blob: await getBlob(storageKey) })));
        for (const { storageKey, blob } of blobs) {
            if (!blob) {
                missing.push({ projectTitle: project.title || project.id, storageKey });
                continue;
            }
            const ext = fileExtension(blob.type, storageKey);
            let path = `projects/${project.id}/files/${safeFileName(storageKey)}.${ext}`;
            for (let i = 1; usedPaths.has(path); i += 1) path = `projects/${project.id}/files/${safeFileName(storageKey)}-${i}.${ext}`;
            usedPaths.add(path);
            files.push({ storageKey, path, mimeType: blob.type || "application/octet-stream", bytes: blob.size });
            zipFiles.push({ name: path, data: blob });
        }
        exportedProjects.push({ project, files });
    }
    const data: CanvasExportFile = { app: "xhcy-canvas", version: 3, exportedAt: new Date().toISOString(), projects: exportedProjects };
    const zip = await (deps.createZip || createZip)([{ name: "projects.json", data: JSON.stringify(data, null, 2) }, ...zipFiles]);
    const stats = { fileCount: zipFiles.length, totalBytes: zipFiles.reduce((sum, file) => sum + new Blob([file.data]).size, 0), missingCount: missing.length };
    return { zip, missing, stats };
}

/** 返回取不到 blob 的媒体缺失清单（storageKey + 所属项目），调用方据此向用户提示哪些素材没能打包。 */
export async function exportCanvasProjects(projects: CanvasProject[], fileName = i18n.t("canvas.export.defaultProjectName")): Promise<{ missing: CanvasExportMissingItem[]; stats: ProjectArchiveStats }> {
    const { zip, missing, stats } = await buildCanvasProjectsArchive(projects);
    saveAs(zip, `${safeFileName(fileName)}.zip`);
    return { missing, stats };
}

/**
 * 节点批量 ZIP（侧栏导出与分组 ZIP 共用）：返回实际打包数与媒体读不到、只落了
 * 节点 JSON 的成员标题清单，调用方必须把缺失显形，不许假报全量成功。
 * 空清单直接抛错，不生成空 ZIP。
 */
export async function exportCanvasNodes(nodes: CanvasNodeData[], fileName = i18n.t("canvas.export.defaultNodesName")): Promise<{ packed: number; missingMedia: string[] }> {
    if (!nodes.length) throw new Error(i18n.t("canvas.groupActions.zipEmpty"));
    const missingMedia: string[] = [];
    // A4：结果按所选顺序收集，同名文件归属不由异步完成顺序决定。
    const resolved = await Promise.all(
        nodes.map(async (node): Promise<{ title: string; ext: string; data: BlobPart } | null> => {
            const title = node.title || node.type;
            const storageKey = node.metadata?.storageKey || "";
            if (storageKey) {
                const blob = storageKey.startsWith("image:") ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
                if (blob) return { title, ext: fileExtension(blob.type, storageKey), data: blob };
                missingMedia.push(title);
            }
            if (node.type === CanvasNodeType.Text) return { title, ext: "txt", data: node.metadata?.content || node.metadata?.prompt || "" };
            const content = node.metadata?.content;
            if (content && content.startsWith("data:")) {
                const blob = await (await fetch(content)).blob();
                return { title, ext: fileExtension(blob.type, storageKey), data: blob };
            }
            return { title, ext: "json", data: JSON.stringify(node, null, 2) };
        }),
    );
    const used = new Set<string>();
    const zipFiles = resolved.filter(Boolean).map((item) => {
        const safe = safeFileName(item!.title) || i18n.t("canvas.export.item");
        let name = `${safe}.${item!.ext}`;
        for (let i = 1; used.has(name); i += 1) name = `${safe}-${i}.${item!.ext}`;
        used.add(name);
        return { name, data: item!.data };
    });
    const zip = await createZip(zipFiles);
    saveAs(zip, `${safeFileName(fileName)}.zip`);
    return { packed: zipFiles.length, missingMedia };
}

// ---------------------------------------------------------------- A4 原片包

export type RawClipSkipReason = "missing_blob" | "dead_url" | "not_video" | "external_unreachable" | "no_media";
export type RawClipManifestEntry = { nodeId: string; shotId?: string; shotNo?: number; slotId?: string; file: string; durationMs?: number };
export type RawClipSkipped = { nodeId: string; shotId?: string; shotNo?: number; title: string; reason: RawClipSkipReason; detail?: string };
export type RawVideoManifest = { version: 1; exportedAt: string; clips: RawClipManifestEntry[]; skipped: RawClipSkipped[] };
export type RawVideoExportDeps = {
    getBlob?: (storageKey: string) => Promise<Blob | null>;
    fetchBlob?: (url: string) => Promise<Blob>;
    /** videoNodeId -> 镜头引用（分镜表关联）；缺省从节点 metadata.shotId 取，再缺省标记未关联。 */
    shotByNodeId?: ReadonlyMap<string, { shotId: string; shotNo?: number }>;
};

/** 从全项目分镜镜像建 videoNodeId -> 镜头引用，供原片 manifest 逐镜对账。 */
export function shotRefsByVideoNode(nodes: readonly CanvasNodeData[]): Map<string, { shotId: string; shotNo?: number }> {
    const map = new Map<string, { shotId: string; shotNo?: number }>();
    for (const node of nodes) {
        const mirror = readNodeStoryboardMirror(node);
        if (!mirror) continue;
        for (const shot of mirror.shots) {
            if (shot.videoNodeId && shot.id && !map.has(shot.videoNodeId)) map.set(shot.videoNodeId, { shotId: shot.id, shotNo: shot.no });
        }
    }
    return map;
}

/** B5 按场原片：只取所选分镜表镜头的视频产物（按镜序），同名 shotId 跨表不串。 */
export function boardRawVideoNodes(nodes: readonly CanvasNodeData[], boardNodeId: string): { nodes: CanvasNodeData[]; shotByNodeId: Map<string, { shotId: string; shotNo?: number }> } {
    const board = nodes.find((node) => node.id === boardNodeId);
    const mirror = board ? readNodeStoryboardMirror(board) : null;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const selected: CanvasNodeData[] = [];
    const shotByNodeId = new Map<string, { shotId: string; shotNo?: number }>();
    for (const shot of mirror?.shots || []) {
        if (!shot.videoNodeId) continue;
        const node = byId.get(shot.videoNodeId);
        if (!node || node.type !== CanvasNodeType.Video) continue;
        selected.push(node);
        if (shot.id) shotByNodeId.set(node.id, { shotId: shot.id, shotNo: shot.no });
    }
    return { nodes: selected, shotByNodeId };
}

function isVideoBlob(blob: Blob, storageKey: string): boolean {
    if (blob.type.startsWith("video/")) return true;
    if (blob.type && blob.type !== "application/octet-stream") return false;
    return /\.(mp4|webm|mov|mkv|m4v)$/i.test(storageKey);
}

/**
 * 纯视频原片包构建（A4）：先固定所选顺序与每节点当前版本（主槽），再读文件；
 * 同名文件按所选顺序定名，不按异步完成顺序。只计有效视频文件；取不到的逐条
 * 进 skipped（镜号/节点/原因），不以 JSON 元数据冒充原片。manifest 不含密钥、
 * 完整请求、签名 URL 或本地绝对路径。
 */
export async function buildRawVideoExport(nodes: readonly CanvasNodeData[], deps: RawVideoExportDeps = {}): Promise<{ files: { name: string; data: Blob }[]; manifest: RawVideoManifest; stats: { fileCount: number; totalBytes: number; skippedCount: number } }> {
    const getBlob = deps.getBlob || ((key: string) => getMediaBlob(key));
    const fetchBlob = deps.fetchBlob || (async (url: string) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.blob();
    });
    // 固定顺序与版本快照。
    const plan = nodes.map((node) => {
        const slot = primarySlot(node);
        const shot = deps.shotByNodeId?.get(node.id) || (node.metadata?.shotId ? { shotId: node.metadata.shotId } : undefined);
        return {
            node,
            shot,
            slotId: slot?.id,
            storageKey: slot?.storageKey || node.metadata?.storageKey || "",
            content: slot?.content || node.metadata?.content || "",
            durationMs: slot?.durationMs ?? node.metadata?.durationMs,
        };
    });
    const results = await Promise.all(plan.map(async (item): Promise<{ blob: Blob } | { skipped: RawClipSkipped }> => {
        const skip = (reason: RawClipSkipReason, detail?: string): { skipped: RawClipSkipped } => ({
            skipped: { nodeId: item.node.id, shotId: item.shot?.shotId, shotNo: item.shot?.shotNo, title: item.node.title || item.node.id, reason, detail },
        });
        try {
            if (item.storageKey) {
                const blob = await getBlob(item.storageKey);
                if (!blob) return skip("missing_blob", item.storageKey);
                if (!isVideoBlob(blob, item.storageKey)) return skip("not_video", blob.type || item.storageKey);
                return { blob };
            }
            if (!item.content) return skip("no_media");
            if (item.content.startsWith("blob:")) return skip("dead_url");
            const blob = await fetchBlob(item.content);
            if (!isVideoBlob(blob, item.content)) return skip("not_video", blob.type);
            return { blob };
        } catch (error) {
            return skip(item.storageKey ? "missing_blob" : "external_unreachable", error instanceof Error ? error.message : String(error));
        }
    }));
    const used = new Set<string>(["manifest.json"]);
    const files: { name: string; data: Blob }[] = [];
    const clips: RawClipManifestEntry[] = [];
    const skipped: RawClipSkipped[] = [];
    results.forEach((result, index) => {
        const item = plan[index];
        if ("skipped" in result) return void skipped.push(result.skipped);
        const ext = fileExtension(result.blob.type, item.storageKey || item.content);
        const base = safeFileName(item.node.title || item.node.id) || i18n.t("canvas.export.item");
        let name = `${base}.${ext === "bin" ? "mp4" : ext}`;
        for (let i = 1; used.has(name); i += 1) name = `${base}-${i}.${ext === "bin" ? "mp4" : ext}`;
        used.add(name);
        files.push({ name, data: result.blob });
        clips.push({ nodeId: item.node.id, shotId: item.shot?.shotId, shotNo: item.shot?.shotNo, slotId: item.slotId, file: name, durationMs: item.durationMs });
    });
    return { files, manifest: { version: 1, exportedAt: new Date().toISOString(), clips, skipped }, stats: { fileCount: files.length, totalBytes: files.reduce((sum, file) => sum + file.data.size, 0), skippedCount: skipped.length } };
}

export type RawVideoExportResult = { status: "exported" | "exported_partial" | "needs_confirmation" | "all_failed"; manifest: RawVideoManifest };

/**
 * 原片包导出（A4）：有跳过且未明确允许部分导出时不下载，返回清单供取消/确认；
 * 全部失败不下载；成功包内附 manifest.json 逐镜对账。
 */
export async function exportRawVideos(nodes: readonly CanvasNodeData[], fileName: string, options: RawVideoExportDeps & { allowPartial?: boolean; save?: (zip: Blob, name: string) => void; createZip?: typeof createZip } = {}): Promise<RawVideoExportResult> {
    const { files, manifest } = await buildRawVideoExport(nodes, options);
    if (!files.length) return { status: "all_failed", manifest };
    if (manifest.skipped.length && !options.allowPartial) return { status: "needs_confirmation", manifest };
    const zip = await (options.createZip || createZip)([...files, { name: "manifest.json", data: JSON.stringify(manifest, null, 2) }]);
    const name = `${safeFileName(fileName)}.zip`;
    if (options.save) options.save(zip, name);
    else saveAs(zip, name);
    return { status: manifest.skipped.length ? "exported_partial" : "exported", manifest };
}

function collectStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return [...keys];
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.includes(":")) keys.add(value.storageKey);
    Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectStorageKeys(child, keys)) : collectStorageKeys(item, keys)));
    return [...keys];
}

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_");
}

function fileExtension(mimeType: string, storageKey: string) {
    if (mimeType.includes("png")) return "png";
    if (mimeType.includes("jpeg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    if (mimeType.includes("mp4")) return "mp4";
    if (mimeType.includes("webm")) return "webm";
    if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
    if (mimeType.includes("wav")) return "wav";
    if (mimeType.includes("ogg")) return "ogg";
    return storageKey.startsWith("image:") ? "png" : "bin";
}

// ---------------------------------------------------------------- C3 交付已采用镜头

export type AdoptedDeliveryResult = {
    status: "exported" | "exported_partial" | "needs_confirmation" | "all_failed";
    manifest: DeliveryManifest;
    diff: DeliveryDiffEntry[];
    /** 实际打包的文件路径（补交模式只含变化文件 + 完整更新清单）。 */
    packedPaths: string[];
    skipped: { shotNo: number; path: string; reason: string }[];
};

/**
 * 「交付已采用镜头」原片包（C3）：只使用清单里明确采用的素材，路径/顺序与
 * delivery-manifest.json 逐一对应；补交模式（changes）只打包新增/换版文件并附
 * 完整更新清单与差异，删除项仅记录。生成包不等于已交接——本函数不推进基线，
 * 基线只由用户确认（confirmDeliveryBaseline）。有问题/缺文件且未明确允许
 * 部分导出时不下载。
 */
export async function exportAdoptedDelivery(
    manifest: DeliveryManifest,
    fileName: string,
    options: {
        mode?: "full" | "changes";
        baseline?: DeliveryManifest | null;
        allowPartial?: boolean;
        getBlob?: (storageKey: string) => Promise<Blob | null>;
        save?: (zip: Blob, name: string) => void;
        createZip?: typeof createZip;
    } = {},
): Promise<AdoptedDeliveryResult> {
    const mode = options.mode || "full";
    const diff = diffDeliveryManifests(options.baseline, manifest);
    const getBlob = options.getBlob || ((key: string) => getMediaBlob(key));
    const wanted = mode === "changes" ? manifest.rows.filter((row) => diff.some((entry) => entry.shotId === row.shotId && entry.needsFile)) : manifest.rows;
    const resolved = await Promise.all(
        wanted.map(async (row) => {
            const blob = await getBlob(row.storageKey).catch(() => null);
            if (!blob) return { row, skipped: { shotNo: row.shotNo, path: row.path, reason: "missing_blob" } };
            if (!isVideoBlob(blob, row.storageKey)) return { row, skipped: { shotNo: row.shotNo, path: row.path, reason: "not_video" } };
            return { row, blob };
        }),
    );
    const files = resolved.filter((item) => item.blob).map((item) => ({ name: item.row.path, data: item.blob as Blob }));
    const skipped = resolved.flatMap((item) => (item.skipped ? [item.skipped] : []));
    const incomplete = manifest.problems.length > 0 || skipped.length > 0;
    if (!files.length && mode === "full") return { status: "all_failed", manifest, diff, packedPaths: [], skipped };
    if (incomplete && !options.allowPartial) return { status: "needs_confirmation", manifest, diff, packedPaths: [], skipped };
    const zipFiles: { name: string; data: BlobPart }[] = [
        ...files,
        { name: "delivery-manifest.json", data: JSON.stringify(manifest, null, 2) },
    ];
    if (mode === "changes") zipFiles.push({ name: "delivery-diff.json", data: JSON.stringify({ baselineGeneratedAt: options.baseline?.generatedAt ?? null, diff }, null, 2) });
    const zip = await (options.createZip || createZip)(zipFiles);
    const name = `${safeFileName(fileName)}.zip`;
    if (options.save) options.save(zip, name);
    else saveAs(zip, name);
    return {
        status: incomplete ? "exported_partial" : "exported",
        manifest,
        diff,
        packedPaths: zipFiles.map((file) => file.name),
        skipped,
    };
}
