import type { ReactNode } from "react";
import { Bone, Camera, CaptionsOff, Download, FolderPlus, Gauge, Info, MessageSquare, Scissors, Trash2, Video, Volume2, VolumeX, WandSparkles } from "lucide-react";

import i18n from "@/i18n";
import type { CanvasNodeData } from "@/types/canvas";
import { planVideoSplit, type VideoAudioPresence } from "./video-split";

/**
 * 视频节点工具栏自定义与禁用原因（ComfyReel 第二批泳道C，仿第一批图片工具栏
 * canvas-image-toolbar-tools 的勾选显隐/排序/恢复默认/持久化口径）。
 * 本模块只给定义与纯函数；悬停工具栏（canvas-node-hover-toolbar）由协调员接线渲染，
 * 禁用工具保留显示并以 title/tooltip 给出原因，不静默消失。
 */

export type VideoQuickToolId =
    | "info"
    | "delete"
    | "saveAsset"
    | "download"
    | "captureFrame"
    | "cropVideo"
    | "splitAudio"
    | "muteVideo"
    | "edit"
    | "uploadVideo"
    // 模型门控明示项（LibTV 对照泳道 B）：平台无对应模型契约，恒禁用 + 原因，
    // 不做假入口假装能用；契约登记后才接真实现并解除禁用。
    | "gatedReshoot"
    | "gatedSubtitleErase"
    | "gatedFpsBoost"
    | "gatedDepthSkeleton";

/** 门控工具 id 集（恒禁用）；存量工具栏配置迁移时补入，保证明示可见。 */
export const VIDEO_GATED_TOOL_IDS: readonly VideoQuickToolId[] = ["gatedReshoot", "gatedSubtitleErase", "gatedFpsBoost", "gatedDepthSkeleton"];

/** 本批新增工具（存量 localStorage 配置缺失时由宿主补入，与图片工具栏 NEW_TOOL_IDS 同口径）。 */
export const VIDEO_QUICK_TOOLS_NEW_TOOL_IDS: readonly VideoQuickToolId[] = VIDEO_GATED_TOOL_IDS;

export type VideoToolHandlers = {
    onInfo: (node: CanvasNodeData) => void;
    onDelete: (node: CanvasNodeData) => void;
    onSaveAsset: (node: CanvasNodeData) => void;
    onDownload: (node: CanvasNodeData) => void;
    onCaptureFrame: (node: CanvasNodeData) => void;
    onCropVideo: (node: CanvasNodeData) => void;
    onSplitAudio: (node: CanvasNodeData) => void;
    onMuteVideo: (node: CanvasNodeData) => void;
    onToggleDialog: (node: CanvasNodeData) => void;
    onUpload: (node: CanvasNodeData) => void;
};

export type VideoToolState = {
    hasContent: boolean;
    /** 音轨探针结论；未探针为 "unknown"（不禁用，弹窗内再验并显形）。 */
    audio: VideoAudioPresence;
    durationSec: number | null;
};

export type VideoToolDefinition = {
    id: VideoQuickToolId;
    defaultVisible: boolean;
    label: (node: CanvasNodeData) => string;
    title: (node: CanvasNodeData) => string;
    icon: () => ReactNode;
    run: (node: CanvasNodeData, handlers: VideoToolHandlers) => void;
};

export type VideoQuickToolsConfig = {
    ids: VideoQuickToolId[];
    showLabels: boolean;
    /** 已向用户展示过的新增工具 id：迁移补入只补未见的，用户隐藏后不再强补。 */
    seenNewToolIds?: VideoQuickToolId[];
};

/** 小配置走 localStorage（与图片工具栏同口径）。 */
export const VIDEO_QUICK_TOOLS_STORAGE_KEY = "canvas-video-quick-tools-v1";

export const videoToolDefinitions: VideoToolDefinition[] = [
    { id: "info", defaultVisible: true, label: () => i18n.t("canvas.nodeToolbar.info"), title: () => i18n.t("canvas.nodeToolbar.infoTitle"), icon: () => <Info className="size-4" />, run: (node, handlers) => handlers.onInfo(node) },
    { id: "delete", defaultVisible: true, label: () => i18n.t("common.delete"), title: () => i18n.t("canvas.nodeToolbar.removeTitle"), icon: () => <Trash2 className="size-4" />, run: (node, handlers) => handlers.onDelete(node) },
    { id: "saveAsset", defaultVisible: true, label: () => i18n.t("canvas.nodeToolbar.saveAsset"), title: () => i18n.t("common.addToAssets"), icon: () => <FolderPlus className="size-4" />, run: (node, handlers) => handlers.onSaveAsset(node) },
    { id: "download", defaultVisible: true, label: () => i18n.t("common.download"), title: () => i18n.t("canvas.nodeToolbar.downloadVideo"), icon: () => <Download className="size-4" />, run: (node, handlers) => handlers.onDownload(node) },
    { id: "captureFrame", defaultVisible: true, label: () => i18n.t("canvas.videoFrames.current"), title: () => i18n.t("canvas.videoFrames.current"), icon: () => <Camera className="size-4" />, run: (node, handlers) => handlers.onCaptureFrame(node) },
    { id: "cropVideo", defaultVisible: true, label: () => i18n.t("canvas.videoCrop.toolbar"), title: () => i18n.t("canvas.videoCrop.toolbarTitle"), icon: () => <Scissors className="size-4" />, run: (node, handlers) => handlers.onCropVideo(node) },
    { id: "splitAudio", defaultVisible: true, label: () => i18n.t("canvas.videoTools.splitAudio"), title: () => i18n.t("canvas.videoTools.splitAudioTitle"), icon: () => <Volume2 className="size-4" />, run: (node, handlers) => handlers.onSplitAudio(node) },
    { id: "muteVideo", defaultVisible: true, label: () => i18n.t("canvas.videoTools.muteVideo"), title: () => i18n.t("canvas.videoTools.muteVideoTitle"), icon: () => <VolumeX className="size-4" />, run: (node, handlers) => handlers.onMuteVideo(node) },
    { id: "edit", defaultVisible: true, label: () => i18n.t("common.edit"), title: () => i18n.t("common.edit"), icon: () => <MessageSquare className="size-4" />, run: (node, handlers) => handlers.onToggleDialog(node) },
    {
        id: "uploadVideo",
        defaultVisible: true,
        label: (node) => i18n.t(node.metadata?.content ? "canvas.nodeToolbar.replaceVideo" : "canvas.nodeToolbar.uploadVideo"),
        title: (node) => i18n.t(node.metadata?.content ? "canvas.nodeToolbar.replaceVideo" : "canvas.nodeToolbar.uploadVideo"),
        icon: () => <Video className="size-4" />,
        run: (node, handlers) => handlers.onUpload(node),
    },
    // 门控明示项：run 永不触发（buildVideoToolbarTools 对禁用项不调用），
    // title 即门控原因；保留在工具栏设置里可勾选显隐，默认可见。
    { id: "gatedReshoot", defaultVisible: true, label: () => i18n.t("canvas.videoGated.reshoot"), title: () => i18n.t("canvas.videoGated.reshootReason"), icon: () => <WandSparkles className="size-4" />, run: () => undefined },
    { id: "gatedSubtitleErase", defaultVisible: true, label: () => i18n.t("canvas.videoGated.subtitleErase"), title: () => i18n.t("canvas.videoGated.subtitleEraseReason"), icon: () => <CaptionsOff className="size-4" />, run: () => undefined },
    { id: "gatedFpsBoost", defaultVisible: true, label: () => i18n.t("canvas.videoGated.fpsBoost"), title: () => i18n.t("canvas.videoGated.fpsBoostReason"), icon: () => <Gauge className="size-4" />, run: () => undefined },
    { id: "gatedDepthSkeleton", defaultVisible: true, label: () => i18n.t("canvas.videoGated.depthSkeleton"), title: () => i18n.t("canvas.videoGated.depthSkeletonReason"), icon: () => <Bone className="size-4" />, run: () => undefined },
];

export const defaultVideoQuickToolIds: VideoQuickToolId[] = videoToolDefinitions.filter((tool) => tool.defaultVisible).map((tool) => tool.id);

/**
 * 逐工具禁用原因（i18n key；null=可用）：
 * 无内容时媒体类工具禁用；无音轨时拆音轨/去音轨禁用（原因不同）；
 * 超实时分离上限时拆音轨/去音轨禁用并提示先裁剪（裁剪本身无此上限，不禁用）。
 */
export function videoToolDisabledReasonKey(id: VideoQuickToolId, state: VideoToolState): string | null {
    // 门控项恒禁用，原因 key 与定义 title 同源（平台无对应模型契约）。
    if (id === "gatedReshoot") return "canvas.videoGated.reshootReason";
    if (id === "gatedSubtitleErase") return "canvas.videoGated.subtitleEraseReason";
    if (id === "gatedFpsBoost") return "canvas.videoGated.fpsBoostReason";
    if (id === "gatedDepthSkeleton") return "canvas.videoGated.depthSkeletonReason";
    const mediaTools: VideoQuickToolId[] = ["saveAsset", "download", "captureFrame", "cropVideo", "splitAudio", "muteVideo"];
    if (!state.hasContent && mediaTools.includes(id)) return "canvas.videoTools.disabledNoContent";
    if (id === "splitAudio" && state.audio === "none") return "canvas.videoTools.disabledNoAudio";
    if (id === "muteVideo" && state.audio === "none") return "canvas.videoTools.disabledAlreadySilent";
    if ((id === "splitAudio" || id === "muteVideo") && planVideoSplit(state.durationSec).tooLong) return "canvas.videoTools.disabledTooLong";
    return null;
}

export function buildVideoToolbarTools(node: CanvasNodeData, handlers: VideoToolHandlers, state: VideoToolState) {
    return videoToolDefinitions.map((tool) => {
        const disabledReasonKey = videoToolDisabledReasonKey(tool.id, state);
        return {
            id: tool.id,
            label: tool.label(node),
            title: disabledReasonKey ? i18n.t(disabledReasonKey) : tool.title(node),
            icon: tool.icon(),
            danger: tool.id === "delete",
            disabled: Boolean(disabledReasonKey),
            disabledReasonKey,
            onClick: () => {
                if (!disabledReasonKey) tool.run(node, handlers);
            },
        };
    });
}

/** 顺序口径同图片工具栏：保留存量顺序、去重、过滤未知 id，缺失工具不自动补入。 */
export function normalizeVideoQuickToolIds(value: unknown[]): VideoQuickToolId[] {
    const known = new Set<VideoQuickToolId>(videoToolDefinitions.map((tool) => tool.id));
    const seen = new Set<VideoQuickToolId>();
    const result: VideoQuickToolId[] = [];
    for (const item of value) {
        if (typeof item !== "string") continue;
        const id = item as VideoQuickToolId;
        if (!known.has(id) || seen.has(id)) continue;
        seen.add(id);
        result.push(id);
    }
    return result;
}

export function moveVideoQuickToolId(ids: VideoQuickToolId[], id: VideoQuickToolId, direction: -1 | 1): VideoQuickToolId[] {
    const index = ids.indexOf(id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= ids.length) return ids;
    const next = [...ids];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
}

export function setVideoQuickToolVisible(ids: VideoQuickToolId[], id: VideoQuickToolId, visible: boolean): VideoQuickToolId[] {
    const present = ids.includes(id);
    if (visible === present) return ids;
    return visible ? [...ids, id] : ids.filter((item) => item !== id);
}

export function resetVideoQuickToolsConfig(): VideoQuickToolsConfig {
    return { ids: [...defaultVideoQuickToolIds], showLabels: true, seenNewToolIds: [...VIDEO_QUICK_TOOLS_NEW_TOOL_IDS] };
}

/** 存量配置迁移：补入未见的新增工具并标记已见；已见的（哪怕被用户隐藏）不强补。 */
export function migrateVideoQuickToolsConfig(config: VideoQuickToolsConfig): VideoQuickToolsConfig {
    const seen = new Set(config.seenNewToolIds || []);
    const unseen = VIDEO_QUICK_TOOLS_NEW_TOOL_IDS.filter((id) => !seen.has(id) && !config.ids.includes(id));
    return { ...config, ids: [...config.ids, ...unseen], seenNewToolIds: [...new Set([...seen, ...VIDEO_QUICK_TOOLS_NEW_TOOL_IDS])] };
}

export function sortByVideoQuickToolOrder<T extends { id: string }>(tools: T[], ids: VideoQuickToolId[]): T[] {
    const order = new Map<string, number>(ids.map((id, index) => [id, index]));
    return [...tools].sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER));
}

export function readVideoQuickToolsConfig(value: unknown): VideoQuickToolsConfig {
    if (Array.isArray(value)) return { ids: normalizeVideoQuickToolIds(value), showLabels: true };
    if (!value || typeof value !== "object") return resetVideoQuickToolsConfig();
    const data = value as Partial<VideoQuickToolsConfig>;
    return {
        ids: Array.isArray(data.ids) ? normalizeVideoQuickToolIds(data.ids) : [...defaultVideoQuickToolIds],
        showLabels: data.showLabels !== false,
        seenNewToolIds: Array.isArray(data.seenNewToolIds) ? normalizeVideoQuickToolIds(data.seenNewToolIds) : undefined,
    };
}

