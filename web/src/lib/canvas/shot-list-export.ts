/**
 * 镜头表 HTML 导出（M2）：把分镜表节点的结构化镜像（storyboard-mirror）组装成一份
 * 自包含、可打印的 HTML 镜头表（缩略图/景别/时长/台词/氛围/状态/质检标记），供场记、
 * 剪辑与配音环节离线对照。借 Toonflow shotList 的字段口径，像素来源换成我们的产物节点。
 *
 * 数据口径：
 * - 核心字段（镜号/标题/景别/时长/状态/产物引用）一律走校验后的镜像（findStoryboardMirrorNodes），
 *   与故事板同一读取入口，不另起解析。
 * - 说话人/台词/氛围不在当前镜像校验字段内（由规则引擎与 Agent 写在原始 shot 记录上，
 *   validateStoryboardMirror 会把未知字段滤掉），故按下标从原始记录容错补读：是字符串才收，
 *   氛围 id 过 atmosphere.ts 的类型守卫才认；缺失即空，不臆造。
 * - 多个分镜表节点时只导出第一个（镜头表是单表交付物；故事板那种多表并列不适用于打印件）。
 */

import { saveAs } from "file-saver";

import { ATMOSPHERE_TIMES, ATMOSPHERE_WEATHERS, LIGHTING_PRESETS, isAtmosphereTimeId, isAtmosphereWeatherId, isLightingPresetId } from "./atmosphere";
import { findStoryboardMirrorNodes, type StoryboardShotMirror } from "./storyboard-mirror";
import type { CanvasNodeData } from "@/types/canvas";

export type ShotListRow = {
    no: number;
    title: string;
    shotSize?: string;
    duration?: number;
    speaker?: string;
    dialogue?: string;
    atmosphereLabel: string;
    thumbnailDataUrl?: string;
    state: string;
    flags: string[];
};

export const SHOT_LIST_FLAG_MISSING_IMAGE = "缺图片产物";
export const SHOT_LIST_FLAG_MISSING_VIDEO = "缺视频产物";
export const SHOT_LIST_FLAG_DIALOGUE_OVERRUN = "台词超时";
export const SHOT_LIST_FLAG_THUMBNAIL_NOT_EMBEDDED = "缩略图未内嵌";

/**
 * 台词时长估算（与规则引擎同一口径）：0.8 秒起步 + 每字 0.25 秒，超过单镜上限 12 秒即标超时。
 * 只做质检提示，不改镜像里的时长字段。
 */
const DIALOGUE_BASE_SECONDS = 0.8;
const DIALOGUE_SECONDS_PER_CHAR = 0.25;
const DIALOGUE_MAX_SECONDS = 12;

type RawShotExtras = {
    speaker?: string;
    dialogue?: string;
    atmosphereLabel: string;
};

/** 从原始 shot 记录容错补读说话人/台词/氛围（按下标与校验后镜像对齐）；氛围 label 按 时间·天气·光照 顺序拼接。 */
function rawShotExtras(mirrorNode: CanvasNodeData, index: number): RawShotExtras {
    const empty: RawShotExtras = { atmosphereLabel: "" };
    const storyboard = (mirrorNode.metadata as { storyboard?: unknown } | undefined)?.storyboard;
    if (!storyboard || typeof storyboard !== "object" || Array.isArray(storyboard)) return empty;
    const shots = (storyboard as { shots?: unknown }).shots;
    if (!Array.isArray(shots)) return empty;
    const raw = shots[index];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
    const record = raw as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

    let atmosphereLabel = "";
    const atmosphere = record.atmosphere;
    if (atmosphere && typeof atmosphere === "object" && !Array.isArray(atmosphere)) {
        const selection = atmosphere as Record<string, unknown>;
        const labels: string[] = [];
        if (isAtmosphereTimeId(selection.timeId)) labels.push(ATMOSPHERE_TIMES.find((entry) => entry.id === selection.timeId)?.label ?? "");
        if (isAtmosphereWeatherId(selection.weatherId)) labels.push(ATMOSPHERE_WEATHERS.find((entry) => entry.id === selection.weatherId)?.label ?? "");
        if (isLightingPresetId(selection.lightingId)) labels.push(LIGHTING_PRESETS.find((entry) => entry.id === selection.lightingId)?.label ?? "");
        atmosphereLabel = labels.filter(Boolean).join(" · ");
    }
    return { speaker: text(record.speaker), dialogue: text(record.dialogue), atmosphereLabel };
}

/** 产物节点的展示内容地址：与故事板 productThumbnail 同口径（图片取主图 content、节点字段兜底；视频取 content）。 */
function productContentUrl(kind: "image" | "video", node: CanvasNodeData | undefined): string | undefined {
    if (!node) return undefined;
    const metadata = node.metadata;
    if (kind === "image") {
        const images = metadata?.images || [];
        const primary = images.find((image) => image.id === (metadata?.primaryImageId || images[0]?.id));
        return primary?.content || metadata?.content || undefined;
    }
    return metadata?.content || undefined;
}

function buildRow(shot: StoryboardShotMirror, index: number, mirrorNode: CanvasNodeData, nodesById: Map<string, CanvasNodeData>): ShotListRow {
    const extras = rawShotExtras(mirrorNode, index);
    const imageNode = shot.imageNodeId ? nodesById.get(shot.imageNodeId) : undefined;
    const videoNode = shot.videoNodeId ? nodesById.get(shot.videoNodeId) : undefined;
    const state = shot.state || "draft";
    const flags: string[] = [];

    // 质检：与故事板 missing 同一口径——镜像里有产物引用、但节点已不在画布上，才标缺产物；
    // 没有引用只说明还没生成（草稿常态），不按状态臆测缺失，避免误报。
    if (shot.imageNodeId && !imageNode) flags.push(SHOT_LIST_FLAG_MISSING_IMAGE);
    if (shot.videoNodeId && !videoNode) flags.push(SHOT_LIST_FLAG_MISSING_VIDEO);

    if (extras.dialogue) {
        const chars = Array.from(extras.dialogue).length;
        if (DIALOGUE_BASE_SECONDS + chars * DIALOGUE_SECONDS_PER_CHAR > DIALOGUE_MAX_SECONDS) flags.push(SHOT_LIST_FLAG_DIALOGUE_OVERRUN);
    }

    /**
     * 缩略图取舍：只内嵌 data:image 地址——镜头表是自包含单文件，http 地址离线/打印时可能加载不到，
     * blob 地址随会话失效，storageKey 只有键没有字节（同步取不到图）。视频优先（与故事板口径一致），
     * 但视频节点的 content 是视频本体、不是静帧，内嵌不了时顺延到图片节点的内容；
     * 两边都没有可内嵌内容但确有产物内容时，标「缩略图未内嵌」让缺图显形，不静默留白。
     */
    const candidates = [productContentUrl("video", videoNode), productContentUrl("image", imageNode)].filter((url): url is string => !!url);
    const thumbnailDataUrl = candidates.find((url) => url.startsWith("data:image/"));
    if (!thumbnailDataUrl && candidates.length) flags.push(SHOT_LIST_FLAG_THUMBNAIL_NOT_EMBEDDED);

    return {
        no: shot.no,
        title: shot.title || "",
        shotSize: shot.shotSize,
        duration: typeof shot.duration === "number" && Number.isFinite(shot.duration) ? shot.duration : undefined,
        speaker: extras.speaker,
        dialogue: extras.dialogue,
        atmosphereLabel: extras.atmosphereLabel,
        thumbnailDataUrl,
        state,
        flags,
    };
}

/** 从画布节点组装镜头表行；没有有效分镜镜像返回 null（调用方据此提示「当前画布没有分镜表」）。 */
export function buildShotListRows(nodes: CanvasNodeData[]): ShotListRow[] | null {
    const found = findStoryboardMirrorNodes(nodes || []);
    if (!found.length) return null;
    const { node, mirror } = found[0];
    const nodesById = new Map((nodes || []).map((item) => [item.id, item]));
    return mirror.shots.map((shot, index) => buildRow(shot, index, node, nodesById));
}

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** 用户文本（台词/标题/说话人/项目名）进 HTML 前一律转义，测试锁定。 */
export function escapeShotListHtml(value: string): string {
    return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

const SHOT_STATE_LABELS: Record<string, string> = {
    draft: "草稿",
    ready: "就绪",
    generating: "生成中",
    image_done: "已出图",
    video_done: "已出片",
    failed: "失败",
};

function formatDuration(seconds: number): string {
    return Number.isInteger(seconds) ? `${seconds}` : seconds.toFixed(1);
}

/** 组装自包含镜头表 HTML：内联样式、打印友好；文件头含项目名、导出时间、总镜数与总时长。 */
export function buildShotListHtml(projectTitle: string, rows: ShotListRow[]): string {
    const title = projectTitle.trim() || "未命名项目";
    const totalDuration = rows.reduce((sum, row) => sum + (row.duration ?? 0), 0);
    const exportedAt = new Date().toLocaleString("zh-CN", { hour12: false });
    const body = rows
        .map((row) => {
            const cells = [
                `<td class="no">${row.no}</td>`,
                `<td class="thumb">${row.thumbnailDataUrl ? `<img src="${escapeShotListHtml(row.thumbnailDataUrl)}" alt="" />` : ""}</td>`,
                `<td>${escapeShotListHtml(row.title)}</td>`,
                `<td>${row.shotSize ? escapeShotListHtml(row.shotSize) : "—"}</td>`,
                `<td class="duration">${row.duration !== undefined ? `${formatDuration(row.duration)} 秒` : "—"}</td>`,
                `<td>${row.speaker ? escapeShotListHtml(row.speaker) : "—"}</td>`,
                `<td class="dialogue">${row.dialogue ? escapeShotListHtml(row.dialogue) : "—"}</td>`,
                `<td>${row.atmosphereLabel ? escapeShotListHtml(row.atmosphereLabel) : "—"}</td>`,
                `<td>${escapeShotListHtml(SHOT_STATE_LABELS[row.state] ?? row.state)}</td>`,
                `<td class="flags">${row.flags.length ? row.flags.map((flag) => `<span class="flag">${escapeShotListHtml(flag)}</span>`).join(" ") : "—"}</td>`,
            ];
            return `<tr>${cells.join("")}</tr>`;
        })
        .join("\n");
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeShotListHtml(title)} - 镜头表</title>
<style>
  body { font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; margin: 24px; color: #1c1917; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .meta { color: #57534e; font-size: 13px; margin-bottom: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border: 1px solid #d6d3d1; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f5f5f4; white-space: nowrap; }
  td.no, td.duration { white-space: nowrap; }
  td.thumb img { display: block; width: 120px; max-width: 120px; height: auto; }
  td.dialogue { min-width: 180px; word-break: break-word; }
  .flag { display: inline-block; padding: 0 6px; border: 1px solid #dc2626; border-radius: 999px; color: #dc2626; font-size: 12px; white-space: nowrap; }
  @media print {
    body { margin: 0; }
    tr { page-break-inside: avoid; }
  }
</style>
</head>
<body>
<h1>${escapeShotListHtml(title)} · 镜头表</h1>
<div class="meta">导出时间：${escapeShotListHtml(exportedAt)} ｜ 总镜数：${rows.length} ｜ 总时长：${formatDuration(totalDuration)} 秒</div>
<table>
<thead>
<tr><th>镜号</th><th>缩略图</th><th>标题</th><th>景别</th><th>时长</th><th>说话人</th><th>台词</th><th>氛围</th><th>状态</th><th>质检标记</th></tr>
</thead>
<tbody>
${body}
</tbody>
</table>
</body>
</html>`;
}

/** 组装并下载镜头表 HTML（与 Premiere 包同一 saveAs 惯例）；无分镜镜像返回 null，不下载任何文件。 */
export function downloadShotListHtml(nodes: CanvasNodeData[], projectTitle: string): { shotCount: number } | null {
    const rows = buildShotListRows(nodes);
    if (!rows) return null;
    const html = buildShotListHtml(projectTitle, rows);
    const base = (projectTitle.trim() || "未命名项目").replace(/[\\/:*?"<>|]/g, "_");
    saveAs(new Blob([html], { type: "text/html;charset=utf-8" }), `${base}-镜头表.html`);
    return { shotCount: rows.length };
}
