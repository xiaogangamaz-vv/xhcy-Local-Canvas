import type { ReactNode } from "react";
import { Camera, Download, FolderPlus, Info, MessageSquare, Scissors, Trash2, Video, Volume2, VolumeX } from "lucide-react";

import i18n from "@/i18n";
import type { CanvasNodeData } from "@/types/canvas";
import { planVideoSplit, type VideoAudioPresence } from "./video-split";

/**
 * 视频节点工具栏自定义与禁用原因（ComfyReel 第二批泳道C，仿第一批图片工具栏
 * canvas-image-toolbar-tools 的勾选显隐/排序/恢复默认/持久化口径）。
 * 本模块只给定义与纯函数；悬停工具栏（canvas-node-hover-toolbar）由协调员接线渲染，
 * 禁用工具保留显示并以 title/tooltip 给出原因，不静默消失。
 */

export type VideoQuickToolId = "info" | "delete" | "saveAsset" | "download" | "captureFrame" | "cropVideo" | "splitAudio" | "muteVideo" | "edit" | "uploadVideo";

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
];

export const defaultVideoQuickToolIds: VideoQuickToolId[] = videoToolDefinitions.filter((tool) => tool.defaultVisible).map((tool) => tool.id);

/**
 * 逐工具禁用原因（i18n key；null=可用）：
 * 无内容时媒体类工具禁用；无音轨时拆音轨/去音轨禁用（原因不同）；
 * 超实时分离上限时拆音轨/去音轨禁用并提示先裁剪（裁剪本身无此上限，不禁用）。
 */
export function videoToolDisabledReasonKey(id: VideoQuickToolId, state: VideoToolState): string | null {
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
    return { ids: [...defaultVideoQuickToolIds], showLabels: true };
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
    };
}

