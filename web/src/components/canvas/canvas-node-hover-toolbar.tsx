import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { App, Modal, Segmented, Tooltip } from "antd";
import { Camera, Copy, Download, Ellipsis, FolderPlus, Frame, Grid2x2, Hash, Image as ImageIcon, Info, Layers, MessageSquare, Minus, Music2, Plus, RefreshCw, Scissors, Settings2, Trash2, Ungroup, Upload, Video } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { GROUP_COLORS, sanitizeGroupColor } from "@/lib/canvas/group-actions";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { formatBytes, getDataUrlByteSize } from "@/lib/image-utils";
import { extractNodeTaskId } from "@/lib/canvas/node-context-actions";
import { useCopyText } from "@/hooks/use-copy-text";
import { useGenerationTaskStore } from "@/stores/use-generation-task-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "@/types/canvas";
import type { CanvasNodeToolbarItem } from "@/types/canvas-plugin";
import { ImageToolSettingsModal, type ImageToolbarSettingsTool } from "./canvas-image-toolbar-settings-modal";
import { VideoToolSettingsModal } from "./canvas-video-toolbar-settings-modal";
import { VIDEO_QUICK_TOOLS_NEW_TOOL_IDS, VIDEO_QUICK_TOOLS_STORAGE_KEY, migrateVideoQuickToolsConfig, buildVideoToolbarTools, defaultVideoQuickToolIds, moveVideoQuickToolId, readVideoQuickToolsConfig, resetVideoQuickToolsConfig, setVideoQuickToolVisible, sortByVideoQuickToolOrder, type VideoQuickToolId } from "@/lib/canvas/video-toolbar-tools";
import { probeVideoSource, type VideoAudioPresence } from "@/lib/canvas/video-split";
import { useViewportClamp } from "./use-viewport-clamp";
import { IMAGE_QUICK_TOOLS_LEGACY_STORAGE_KEY, IMAGE_QUICK_TOOLS_NEW_TOOL_IDS, IMAGE_QUICK_TOOLS_STORAGE_KEY, buildImageToolbarTools, defaultImageQuickToolIds, moveImageQuickToolId, readImageQuickToolsConfig, resetImageQuickToolsConfig, setImageQuickToolVisible, sortByImageQuickToolOrder, type ImageQuickToolId } from "./canvas-image-toolbar-tools";

type CanvasNodeHoverToolbarProps = {
    node: CanvasNodeData | null;
    viewport: ViewportTransform;
    onKeep: (nodeId: string) => void;
    onLeave: () => void;
    onInfo: (node: CanvasNodeData) => void;
    onDecreaseFont: (node: CanvasNodeData) => void;
    onIncreaseFont: (node: CanvasNodeData) => void;
    onToggleDialog: (node: CanvasNodeData) => void;
    onGenerateImage: (node: CanvasNodeData) => void;
    onUpload: (node: CanvasNodeData) => void;
    onDownload: (node: CanvasNodeData) => void;
    onCopyImage: (node: CanvasNodeData) => void;
    onCaptureFrame: (node: CanvasNodeData) => void;
    onSaveAsset: (node: CanvasNodeData) => void;
    onMaskEdit: (node: CanvasNodeData) => void;
    onCrop: (node: CanvasNodeData) => void;
    onCropVideo: (node: CanvasNodeData) => void;
    onSplit: (node: CanvasNodeData) => void;
    onUpscale: (node: CanvasNodeData) => void;
    onSuperResolve: (node: CanvasNodeData) => void;
    onAngle: (node: CanvasNodeData) => void;
    onViewImage: (node: CanvasNodeData) => void;
    onReversePrompt: (node: CanvasNodeData) => void;
    onRemoveBackground: (node: CanvasNodeData) => void;
    onOutpaint: (node: CanvasNodeData) => void;
    onErase: (node: CanvasNodeData) => void;
    onAnnotate: (node: CanvasNodeData) => void;
    onTransform: (node: CanvasNodeData) => void;
    onImagePresets: (node: CanvasNodeData) => void;
    onSoundtrack: (node: CanvasNodeData) => void;
    onLayerDecompose: (node: CanvasNodeData) => void;
    onVectorize: (node: CanvasNodeData) => void;
    onFocusEdit: (node: CanvasNodeData) => void;
    onLensFocus: (node: CanvasNodeData) => void;
    onRetry: (node: CanvasNodeData) => void;
    onToggleFreeResize: (node: CanvasNodeData) => void;
    /** 文本节点手动尺寸后恢复自适应（泳道 D）；未接线时不渲染该项。 */
    onRestoreTextAutoSize?: (node: CanvasNodeData) => void;
    onDelete: (node: CanvasNodeData) => void;
    onUngroup?: (node: CanvasNodeData) => void;
    onGroupRun?: (node: CanvasNodeData) => void;
    onGroupZip?: (node: CanvasNodeData) => void;
    onGroupColor?: (node: CanvasNodeData, color: string | undefined) => void;
    /** 分组工具面板（第三批泳道 C）：布局/宫格/批量/拼图/拼接/预设。 */
    onGroupTools?: (node: CanvasNodeData) => void;
    /** 拆音轨/去音轨（第二批泳道C）：未接线时视频工具栏不渲染这两项的宿主动作，整条走旧工具集。 */
    onSplitAudio?: (node: CanvasNodeData) => void;
    onMuteVideo?: (node: CanvasNodeData) => void;
    extraTools?: CanvasNodeToolbarItem[];
};

type ToolbarTool = {
    id: string;
    title: string;
    label: string;
    icon: ReactNode;
    onClick: () => void;
    active?: boolean;
    danger?: boolean;
    disabled?: boolean;
};

export function CanvasNodeHoverToolbar({
    node,
    viewport,
    onKeep,
    onLeave,
    onInfo,
    onDecreaseFont,
    onIncreaseFont,
    onToggleDialog,
    onGenerateImage,
    onUpload,
    onDownload,
    onCopyImage,
    onCaptureFrame,
    onSaveAsset,
    onMaskEdit,
    onCrop,
    onCropVideo,
    onSplit,
    onUpscale,
    onSuperResolve,
    onAngle,
    onViewImage,
    onReversePrompt,
    onRemoveBackground,
    onOutpaint,
    onErase,
    onAnnotate,
    onTransform,
    onImagePresets,
    onSoundtrack,
    onLayerDecompose,
    onVectorize,
    onFocusEdit,
    onLensFocus,
    onRetry,
    onToggleFreeResize,
    onRestoreTextAutoSize,
    onDelete,
    onUngroup,
    onGroupRun,
    onGroupZip,
    onGroupColor,
    onGroupTools,
    onSplitAudio,
    onMuteVideo,
    extraTools = [],
}: CanvasNodeHoverToolbarProps) {
    const [quickImageToolIds, setQuickImageToolIds] = useState<ImageQuickToolId[]>(defaultImageQuickToolIds);
    const [showImageToolLabels, setShowImageToolLabels] = useState(false);
    const [draftImageToolIds, setDraftImageToolIds] = useState<ImageQuickToolId[]>(defaultImageQuickToolIds);
    const [draftShowImageToolLabels, setDraftShowImageToolLabels] = useState(false);
    const [imageToolSettingsOpen, setImageToolSettingsOpen] = useState(false);
    const [quickVideoToolIds, setQuickVideoToolIds] = useState<VideoQuickToolId[]>(defaultVideoQuickToolIds);
    const [showVideoToolLabels, setShowVideoToolLabels] = useState(true);
    const [draftVideoToolIds, setDraftVideoToolIds] = useState<VideoQuickToolId[]>(defaultVideoQuickToolIds);
    const [draftShowVideoToolLabels, setDraftShowVideoToolLabels] = useState(true);
    const [videoToolSettingsOpen, setVideoToolSettingsOpen] = useState(false);
    // 音轨探针缓存（key=node.id+content）：探针失败记 unknown，不误禁用拆/去音轨。
    const [videoAudioProbe, setVideoAudioProbe] = useState<Record<string, VideoAudioPresence>>({});
    const { message, modal } = App.useApp();
    const { t } = useTranslation();
    const copyText = useCopyText();
    const boundTaskStatus = useGenerationTaskStore((state) => (node?.metadata?.taskId ? state.tasks.find((task) => task.id === node.metadata?.taskId)?.status : undefined));
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [barRef, clampOffset] = useViewportClamp<HTMLDivElement>([node?.id, node?.position.x, node?.position.y, viewport.x, viewport.y, viewport.k]);
    // 宽面板避让：面板打开时（尤其翻到节点上方）工具条不得横切面板、盖住底行
    // 模型胶囊/生成按钮。实测面板 rect 与工具条 rect 重叠时把工具条移到面板
    // 上方 8px；上方空间不足则移到面板下方 8px。面板尺寸/位置变化持续重测。
    const [panelAvoidY, setPanelAvoidY] = useState(0);
    const panelAvoidRef = useRef(0);
    panelAvoidRef.current = panelAvoidY;
    useLayoutEffect(() => {
        setPanelAvoidY(0);
    }, [node?.id]);
    useEffect(() => {
        if (!node) return;
        let raf = 0;
        const measure = () => {
            const bar = barRef.current;
            const panel = document.querySelector<HTMLElement>(`[data-node-panel="${CSS.escape(node.id)}"]`);
            if (!bar) return;
            if (!panel) {
                if (panelAvoidRef.current !== 0) setPanelAvoidY(0);
                return;
            }
            const barRect = bar.getBoundingClientRect();
            const panelRect = panel.getBoundingClientRect();
            const overlapX = barRect.left < panelRect.right && barRect.right > panelRect.left;
            const overlapY = barRect.top < panelRect.bottom && barRect.bottom > panelRect.top;
            if (!overlapX || !overlapY) return;
            const shiftUp = panelRect.top - 8 - barRect.bottom;
            const next = barRect.top + shiftUp >= 12 ? panelAvoidRef.current + shiftUp : panelAvoidRef.current + (panelRect.bottom + 8 - barRect.top);
            if (Math.abs(next - panelAvoidRef.current) > 0.5) setPanelAvoidY(next);
        };
        measure();
        raf = requestAnimationFrame(measure);
        const panel = document.querySelector<HTMLElement>(`[data-node-panel="${CSS.escape(node.id)}"]`);
        const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
        if (observer && panel) observer.observe(panel);
        if (observer && barRef.current) observer.observe(barRef.current);
        window.addEventListener("resize", measure);
        const interval = window.setInterval(measure, 400);
        return () => {
            cancelAnimationFrame(raf);
            observer?.disconnect();
            window.removeEventListener("resize", measure);
            window.clearInterval(interval);
        };
    }, [node, viewport.x, viewport.y, viewport.k, barRef]);

    useEffect(() => {
        try {
            const stored = window.localStorage.getItem(IMAGE_QUICK_TOOLS_STORAGE_KEY);
            if (!stored) {
                const legacy = window.localStorage.getItem(IMAGE_QUICK_TOOLS_LEGACY_STORAGE_KEY);
                if (!legacy) return;
                const migrated = readImageQuickToolsConfig(JSON.parse(legacy) as unknown);
                const ids = [...migrated.ids, ...IMAGE_QUICK_TOOLS_NEW_TOOL_IDS.filter((id) => !migrated.ids.includes(id))];
                window.localStorage.setItem(IMAGE_QUICK_TOOLS_STORAGE_KEY, JSON.stringify({ ids, showLabels: migrated.showLabels }));
                setQuickImageToolIds(ids);
                setShowImageToolLabels(migrated.showLabels);
                return;
            }
            const parsed = JSON.parse(stored) as unknown;
            const config = readImageQuickToolsConfig(parsed);
            setQuickImageToolIds(config.ids);
            setShowImageToolLabels(config.showLabels);
        } catch {
            window.localStorage.removeItem(IMAGE_QUICK_TOOLS_STORAGE_KEY);
        }
    }, []);

    useEffect(() => {
        setImageToolSettingsOpen(false);
        setVideoToolSettingsOpen(false);
    }, [node?.id]);

    useEffect(() => {
        try {
            const stored = window.localStorage.getItem(VIDEO_QUICK_TOOLS_STORAGE_KEY);
            if (!stored) return;
            const config = migrateVideoQuickToolsConfig(readVideoQuickToolsConfig(JSON.parse(stored) as unknown));
            window.localStorage.setItem(VIDEO_QUICK_TOOLS_STORAGE_KEY, JSON.stringify(config));
            setQuickVideoToolIds(config.ids);
            setShowVideoToolLabels(config.showLabels);
        } catch {
            window.localStorage.removeItem(VIDEO_QUICK_TOOLS_STORAGE_KEY);
        }
    }, []);

    const probeKey = node?.type === CanvasNodeType.Video && node.metadata?.content ? `${node.id}\n${node.metadata.content}` : null;
    useEffect(() => {
        if (!probeKey || videoAudioProbe[probeKey]) return;
        const src = probeKey.slice(probeKey.indexOf("\n") + 1);
        let cancelled = false;
        probeVideoSource(src)
            .then((result) => {
                if (!cancelled) setVideoAudioProbe((prev) => ({ ...prev, [probeKey]: result.audio }));
            })
            .catch(() => {
                if (!cancelled) setVideoAudioProbe((prev) => ({ ...prev, [probeKey]: "unknown" }));
            });
        return () => {
            cancelled = true;
        };
    }, [probeKey, videoAudioProbe]);

    if (!node) return null;

    const activeNode = node;
    const left = viewport.x + (node.position.x + node.width / 2) * viewport.k;
    // 避让框外标题行（批2 H03）：标题/状态行在节点上方 -30 世界 px，工具条底边落在标题行
    // 上方 8 屏幕 px，不再遮标题/状态；贴视口顶时靠钳制下移保可见（此时才可能压标题）。
    const top = viewport.y + (node.position.y - 30) * viewport.k - 8;
    const isImage = node.type === CanvasNodeType.Image;
    const isVideo = node.type === CanvasNodeType.Video;
    const isAudio = node.type === CanvasNodeType.Audio;
    const hasImage = isImage && Boolean(node.metadata?.content);
    const hasVideo = isVideo && Boolean(node.metadata?.content);
    const hasAudio = isAudio && Boolean(node.metadata?.content);
    const isText = node.type === CanvasNodeType.Text;
    const hasText = isText && Boolean(node.metadata?.content || node.metadata?.texts?.some((text) => text.content));
    const isConfig = node.type === CanvasNodeType.Config;
    const canRetry = node.metadata?.status === "error" && !(isVideo && Boolean(node.metadata?.videoTaskId) && !hasVideo);
    const canQueryVideoTask = isVideo && Boolean(node.metadata?.videoTaskId) && !hasVideo && node.metadata?.status !== "loading";
    // A submission_unknown task may already have been charged upstream; warn before paying again.
    const handleRetry = () => {
        if (boundTaskStatus === "submission_unknown") {
            modal.confirm({
                title: t("canvas.generation.retryUnknownTitle"),
                content: t("canvas.generation.retryUnknownContent"),
                okText: t("canvas.node.retry"),
                cancelText: t("common.cancel"),
                onOk: () => onRetry(node),
            });
            return;
        }
        onRetry(node);
    };
    const quickImageToolIdSet = new Set(quickImageToolIds);
    const copyImagePrompt = (target: CanvasNodeData) => {
        const prompt = target.metadata?.prompt?.trim();
        if (!prompt) {
            message.warning(t("canvas.nodeToolbar.noPrompt"));
            return;
        }
        copyText(prompt, t("common.promptCopied"));
    };
    const imageTools = buildImageToolbarTools(node, { onUpload, onToggleFreeResize, onMaskEdit, onCrop, onSplit, onUpscale, onSuperResolve, onAngle, onViewImage, onCopyPrompt: copyImagePrompt, onReversePrompt, onRemoveBackground, onOutpaint, onErase, onAnnotate, onTransform, onImagePresets, onSoundtrack, onLayerDecompose, onVectorize, onFocusEdit, onLensFocus });

    function openImageToolSettings() {
        onKeep(activeNode.id);
        setDraftImageToolIds(quickImageToolIds);
        setDraftShowImageToolLabels(showImageToolLabels);
        setImageToolSettingsOpen(true);
    }

    const baseToolbarTools: ToolbarTool[] = [
        { id: "info", title: t("canvas.nodeToolbar.infoTitle"), label: t("canvas.nodeToolbar.info"), icon: <Info className="size-4" />, onClick: () => onInfo(node) },
        ...(node.type === CanvasNodeType.Group && onGroupRun ? [{ id: "groupRun", title: t("canvas.nodeToolbar.groupRunTitle"), label: t("canvas.nodeToolbar.groupRun"), icon: <Layers className="size-4" />, onClick: () => onGroupRun(node) }] : []),
        ...(node.type === CanvasNodeType.Group && onGroupZip ? [{ id: "groupZip", title: t("canvas.nodeToolbar.groupZipTitle"), label: t("canvas.nodeToolbar.groupZip"), icon: <Download className="size-4" />, onClick: () => onGroupZip(node) }] : []),
        ...(node.type === CanvasNodeType.Group && onGroupTools ? [{ id: "groupTools", title: t("canvas.nodeToolbar.groupToolsTitle"), label: t("canvas.nodeToolbar.groupTools"), icon: <Grid2x2 className="size-4" />, onClick: () => onGroupTools(node) }] : []),
        ...(node.type === CanvasNodeType.Group && onUngroup ? [{ id: "ungroup", title: t("canvas.nodeToolbar.ungroupTitle"), label: t("canvas.nodeToolbar.ungroup"), icon: <Ungroup className="size-4" />, onClick: () => onUngroup(node) }] : []),
        { id: "delete", title: t("canvas.nodeToolbar.removeTitle"), label: t("common.delete"), icon: <Trash2 className="size-4" />, onClick: () => onDelete(node), danger: true },
    ];
    const nodeToolbarTools: ToolbarTool[] = [
        ...(canQueryVideoTask ? [{ id: "queryVideoTask", title: t("canvas.nodeToolbar.queryVideoTaskTitle"), label: t("canvas.nodeToolbar.queryVideoTask"), icon: <RefreshCw className="size-4" />, onClick: () => onRetry(node) }] : []),
        ...(canRetry ? [{ id: "retry", title: t("canvas.nodeToolbar.retryTitle"), label: t("canvas.node.retry"), icon: <RefreshCw className="size-4" />, onClick: handleRetry }] : []),
        ...(hasImage || hasVideo || hasAudio || isText ? [{ id: "saveAsset", title: t("common.addToAssets"), label: t("canvas.nodeToolbar.saveAsset"), icon: <FolderPlus className="size-4" />, onClick: () => onSaveAsset(node) }] : []),
        ...(hasImage || hasVideo || hasAudio || hasText ? [{ id: "download", title: t(hasText ? "canvas.nodeToolbar.downloadText" : hasAudio ? "canvas.nodeToolbar.downloadAudio" : hasVideo ? "canvas.nodeToolbar.downloadVideo" : "canvas.nodeToolbar.downloadImage"), label: t("common.download"), icon: <Download className="size-4" />, onClick: () => onDownload(node) }] : []),
        ...(hasImage ? [{ id: "copyImage", title: t("canvas.nodeToolbar.copyImageTitle"), label: t("canvas.controls.copyImage"), icon: <Copy className="size-4" />, onClick: () => onCopyImage(node) }] : []),
        ...(hasVideo ? [{ id: "captureFrame", title: t("canvas.videoFrames.current"), label: t("canvas.videoFrames.current"), icon: <Camera className="size-4" />, onClick: () => onCaptureFrame(node) }] : []),
        ...(hasVideo ? [{ id: "cropVideo", title: t("canvas.videoCrop.toolbarTitle"), label: t("canvas.videoCrop.toolbar"), icon: <Scissors className="size-4" />, onClick: () => onCropVideo(node) }] : []),
        ...(isVideo ? [{ id: "edit", title: t("common.edit"), label: t("common.edit"), icon: <MessageSquare className="size-4" />, onClick: () => onToggleDialog(node) }] : []),
        ...(isText ? [{ id: "generateImage", title: t("canvas.node.generateImage"), label: t("canvas.node.generate"), icon: <ImageIcon className="size-4" />, onClick: () => onGenerateImage(node) }] : []),
        ...(isConfig ? [{ id: "config", title: t("canvas.configNode.title"), label: t("canvas.configNode.title"), icon: <Settings2 className="size-4" />, onClick: () => onToggleDialog(node) }] : []),
        ...(isText ? [{ id: "decreaseFont", title: t("canvas.nodeToolbar.decreaseFont"), label: t("canvas.nodeToolbar.zoomOut"), icon: <Minus className="size-4" />, onClick: () => onDecreaseFont(node) }] : []),
        ...(isText ? [{ id: "increaseFont", title: t("canvas.nodeToolbar.increaseFont"), label: t("canvas.nodeToolbar.zoomIn"), icon: <Plus className="size-4" />, onClick: () => onIncreaseFont(node) }] : []),
        // 手动拖拽改过尺寸的文本节点才出现：点后尺寸重新按标题+正文自适应。
        ...(isText && node.metadata?.textAutoSize === false && onRestoreTextAutoSize ? [{ id: "restoreTextAutoSize", title: t("canvas.nodeToolbar.restoreTextAutoSizeTitle", { defaultValue: "恢复自适应尺寸（按文字多少自动调整宽高）" }), label: t("canvas.nodeToolbar.restoreTextAutoSize", { defaultValue: "恢复自适应" }), icon: <Frame className="size-4" />, onClick: () => onRestoreTextAutoSize(node) }] : []),
        ...(isImage && !hasImage ? [{ id: "uploadImage", title: t("canvas.nodeToolbar.uploadImage"), label: t("canvas.nodeToolbar.uploadImage"), icon: <Upload className="size-4" />, onClick: () => onUpload(node) }] : []),
        ...(isVideo ? [{ id: "uploadVideo", title: t(hasVideo ? "canvas.nodeToolbar.replaceVideo" : "canvas.nodeToolbar.uploadVideo"), label: t(hasVideo ? "canvas.nodeToolbar.replaceVideo" : "canvas.nodeToolbar.uploadVideo"), icon: <Video className="size-4" />, onClick: () => onUpload(node) }] : []),
        ...(isAudio ? [{ id: "uploadAudio", title: t(hasAudio ? "canvas.nodeToolbar.replaceAudio" : "canvas.nodeToolbar.uploadAudio"), label: t(hasAudio ? "canvas.nodeToolbar.replaceAudio" : "canvas.nodeToolbar.uploadAudio"), icon: <Music2 className="size-4" />, onClick: () => onUpload(node) }] : []),
        ...(hasImage ? imageTools.map((tool) => ({ id: tool.id, title: tool.title, label: tool.label, icon: tool.icon, active: tool.active, disabled: tool.disabled, onClick: tool.onClick })) : []),
    ];
    // TaskID 一键复制（第二批）：有任务 ID 才出现；图片工具栏走用户排序过滤，此项不进排序配置、始终缀在末尾保证可达。
    const nodeTaskId = extractNodeTaskId(node);
    const copyTaskIdTool: ToolbarTool[] = nodeTaskId
        ? [{ id: "copyTaskId", title: `${t("canvas.contextMenu.copyTaskId")}: ${nodeTaskId}`, label: t("canvas.shell.taskId"), icon: <Hash className="size-4" />, onClick: () => copyText(nodeTaskId, t("canvas.contextMenu.copyTaskIdSuccess")) }]
        : [];
    // 视频工具栏（第二批泳道C）：工具集/禁用原因/排序走 video-toolbar-tools，宿主动作由 project 传；
    // retry/queryVideoTask 不在自定义集内，始终缀在后面保证可达（与图片 copyTaskId 同口径）。
    const videoTools =
        isVideo && onSplitAudio && onMuteVideo
            ? buildVideoToolbarTools(
                  node,
                  { onInfo, onDelete, onSaveAsset, onDownload, onCaptureFrame, onCropVideo, onSplitAudio, onMuteVideo, onToggleDialog, onUpload },
                  { hasContent: hasVideo, audio: probeKey ? (videoAudioProbe[probeKey] ?? "unknown") : "unknown", durationSec: node.metadata?.durationMs ? node.metadata.durationMs / 1000 : null },
              )
            : null;
    const quickVideoToolIdSet = new Set(quickVideoToolIds);
    const videoRetryTools = nodeToolbarTools.filter((tool) => tool.id === "retry" || tool.id === "queryVideoTask");
    // 图片工具栏按用户已选顺序渲染（quickImageToolIds 序），不再是工具定义序。
    const toolbarTools = hasImage
        ? [...sortByImageQuickToolOrder([...baseToolbarTools, ...nodeToolbarTools].filter((tool) => quickImageToolIdSet.has(tool.id as ImageQuickToolId)), quickImageToolIds), ...extraTools, ...copyTaskIdTool]
        : videoTools
          ? [...sortByVideoQuickToolOrder(videoTools.filter((tool) => quickVideoToolIdSet.has(tool.id)), quickVideoToolIds), ...videoRetryTools, ...extraTools, ...copyTaskIdTool]
          : [...baseToolbarTools, ...nodeToolbarTools, ...extraTools, ...copyTaskIdTool];
    const selectableImageToolbarTools = [...baseToolbarTools, ...nodeToolbarTools].filter((tool) => tool.id !== "retry") as ImageToolbarSettingsTool[];

    const closeImageToolSettings = () => {
        setImageToolSettingsOpen(false);
        onLeave();
    };

    const setDraftImageToolVisible = (id: ImageQuickToolId, visible: boolean) => {
        setDraftImageToolIds((current) => setImageQuickToolVisible(current, id, visible));
    };

    const moveDraftImageTool = (id: ImageQuickToolId, direction: -1 | 1) => {
        setDraftImageToolIds((current) => moveImageQuickToolId(current, id, direction));
    };

    const resetDraftImageTools = () => {
        const config = resetImageQuickToolsConfig();
        setDraftImageToolIds(config.ids);
        setDraftShowImageToolLabels(config.showLabels);
    };

    function openVideoToolSettings() {
        onKeep(activeNode.id);
        setDraftVideoToolIds(quickVideoToolIds);
        setDraftShowVideoToolLabels(showVideoToolLabels);
        setVideoToolSettingsOpen(true);
    }

    const closeVideoToolSettings = () => {
        setVideoToolSettingsOpen(false);
        onLeave();
    };

    const saveVideoToolSettings = () => {
        const config = { ids: draftVideoToolIds, showLabels: draftShowVideoToolLabels, seenNewToolIds: [...VIDEO_QUICK_TOOLS_NEW_TOOL_IDS] };
        setQuickVideoToolIds(config.ids);
        setShowVideoToolLabels(config.showLabels);
        window.localStorage.setItem(VIDEO_QUICK_TOOLS_STORAGE_KEY, JSON.stringify(config));
        closeVideoToolSettings();
    };

    const saveImageToolSettings = () => {
        const config = { ids: draftImageToolIds, showLabels: draftShowImageToolLabels };
        setQuickImageToolIds(config.ids);
        setShowImageToolLabels(config.showLabels);
        window.localStorage.setItem(IMAGE_QUICK_TOOLS_STORAGE_KEY, JSON.stringify(config));
        closeImageToolSettings();
    };

    return (
        <>
            <div
                ref={barRef}
                className="thin-scrollbar absolute z-[70] flex h-12 max-w-[calc(100vw-24px)] -translate-x-1/2 -translate-y-full items-center overflow-x-auto overflow-y-visible rounded-[18px] border text-[15px]"
                data-node-toolbar={node.id}
                style={{ left, top, marginLeft: clampOffset.x, marginTop: clampOffset.y + panelAvoidY, background: theme.toolbar.surface, color: theme.toolbar.surfaceText, borderColor: theme.toolbar.surfaceBorder, boxShadow: theme.toolbar.surfaceShadow, "--xhcy-surface-hover": theme.toolbar.surfaceHover } as CSSProperties}
                onMouseEnter={() => onKeep(node.id)}
                onMouseLeave={() => {
                    if (!imageToolSettingsOpen && !videoToolSettingsOpen) onLeave();
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                {toolbarTools.map((tool) => (
                    <ToolbarAction key={tool.id} {...tool} showLabel={isImage ? showImageToolLabels : videoTools ? showVideoToolLabels : true} />
                ))}
                {hasImage ? <ToolbarAction id="more" title={t("canvas.imageTools.configure")} label={t("canvas.imageTools.more")} icon={<Ellipsis className="size-4" />} active={imageToolSettingsOpen} onClick={openImageToolSettings} showLabel={showImageToolLabels} /> : null}
                {videoTools ? <ToolbarAction id="moreVideo" title={t("canvas.videoTools.configure")} label={t("canvas.imageTools.more")} icon={<Ellipsis className="size-4" />} active={videoToolSettingsOpen} onClick={openVideoToolSettings} showLabel={showVideoToolLabels} /> : null}
            </div>
            {node.type === CanvasNodeType.Group && onGroupColor ? (
                <div
                    className="absolute z-[70] flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-2.5 py-1.5"
                    style={{ left, top: viewport.y + node.position.y * viewport.k + 8, background: theme.toolbar.surface, borderColor: theme.toolbar.surfaceBorder, boxShadow: theme.toolbar.surfaceShadow }}
                    role="group"
                    aria-label={t("canvas.nodeToolbar.groupColor")}
                    onMouseEnter={() => onKeep(node.id)}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <button
                        type="button"
                        title={t("canvas.nodeToolbar.groupColorClear")}
                        aria-label={t("canvas.nodeToolbar.groupColorClear")}
                        className="size-4 rounded-full border border-dashed"
                        style={{ borderColor: theme.node.muted, outline: sanitizeGroupColor(node.metadata?.groupColor) ? undefined : `2px solid ${theme.selection.stroke}`, outlineOffset: 1 }}
                        onClick={() => onGroupColor(node, undefined)}
                    />
                    {GROUP_COLORS.map((color) => (
                        <button
                            key={color}
                            type="button"
                            title={color}
                            aria-label={`${t("canvas.nodeToolbar.groupColor")} ${color}`}
                            data-group-color={color}
                            className="size-4 rounded-full"
                            style={{ background: color, outline: sanitizeGroupColor(node.metadata?.groupColor) === color ? `2px solid ${theme.selection.stroke}` : undefined, outlineOffset: 1 }}
                            onClick={() => onGroupColor(node, color)}
                        />
                    ))}
                </div>
            ) : null}
            {videoTools ? (
                <VideoToolSettingsModal
                    open={videoToolSettingsOpen}
                    tools={videoTools}
                    selectedIds={draftVideoToolIds}
                    showLabels={draftShowVideoToolLabels}
                    onToggle={(id, visible) => setDraftVideoToolIds((current) => setVideoQuickToolVisible(current, id, visible))}
                    onMove={(id, direction) => setDraftVideoToolIds((current) => moveVideoQuickToolId(current, id, direction))}
                    onResetDefault={() => {
                        const config = resetVideoQuickToolsConfig();
                        setDraftVideoToolIds(config.ids);
                        setDraftShowVideoToolLabels(config.showLabels);
                    }}
                    onShowLabelsChange={setDraftShowVideoToolLabels}
                    onCancel={closeVideoToolSettings}
                    onSave={saveVideoToolSettings}
                />
            ) : null}
            {hasImage ? (
                <ImageToolSettingsModal
                    open={imageToolSettingsOpen}
                    tools={selectableImageToolbarTools}
                    selectedIds={draftImageToolIds}
                    showLabels={draftShowImageToolLabels}
                    onToggle={setDraftImageToolVisible}
                    onMove={moveDraftImageTool}
                    onResetDefault={resetDraftImageTools}
                    onShowLabelsChange={setDraftShowImageToolLabels}
                    onCancel={closeImageToolSettings}
                    onSave={saveImageToolSettings}
                />
            ) : null}
        </>
    );
}

export function CanvasNodeInfoModal({ node, open, onClose }: { node: CanvasNodeData | null; open: boolean; onClose: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const [view, setView] = useState<"info" | "json">("info");
    const imageBytes = node?.type === CanvasNodeType.Image && node.metadata?.content ? getDataUrlByteSize(node.metadata.content) : 0;
    const batchCount = node?.type === CanvasNodeType.Image ? node.metadata?.images?.length || 0 : 0;
    const json = useMemo(() => {
        if (!node) return "";
        return JSON.stringify(
            node,
            (key, value) => {
                if (key === "content" && typeof value === "string" && value.startsWith("data:image/")) {
                    return "[base64 image]";
                }
                return value;
            },
            2,
        );
    }, [node]);

    useEffect(() => {
        if (open) setView("info");
    }, [node?.id, open]);

    const title = (
        <div className="flex items-center justify-between gap-4 pr-12">
            <span>{t("canvas.nodeToolbar.nodeInfo")}</span>
            <Segmented
                size="small"
                value={view}
                onChange={(value) => setView(value as "info" | "json")}
                options={[
                    { label: t("canvas.nodeToolbar.info"), value: "info" },
                    { label: "JSON", value: "json" },
                ]}
            />
        </div>
    );

    return (
        <Modal className="canvas-node-info-modal" title={title} open={open && Boolean(node)} centered footer={null} onCancel={onClose}>
            {node ? (
                <div className="h-[56vh] min-h-[360px] select-text text-sm" data-canvas-shortcuts-ignore>
                    {view === "info" ? (
                        <div className="thin-scrollbar h-full space-y-3 overflow-auto pr-1">
                            <InfoRow label="ID" value={node.id} />
                            <InfoRow label={t("canvas.nodeToolbar.name")} value={node.title || t("canvas.node.untitled")} />
                            <InfoRow label={t("canvas.nodeToolbar.type")} value={node.type === CanvasNodeType.Group ? t("canvas.node.group") : node.type === CanvasNodeType.Config ? t("canvas.configNode.title") : [CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio, CanvasNodeType.Text].includes(node.type as CanvasNodeType) ? t(`assets.kinds.${node.type}`) : getNodeDefinition(node.type)?.title || node.type} />
                            <InfoRow label={t("canvas.nodeToolbar.size")} value={`${Math.round(node.width)} x ${Math.round(node.height)}`} />
                            <InfoRow label={t("canvas.nodeToolbar.position")} value={`${Math.round(node.position.x)}, ${Math.round(node.position.y)}`} />
                            <InfoRow label={t("canvas.nodeToolbar.status")} value={node.metadata?.status || "idle"} />
                            {batchCount > 1 ? <InfoRow label={t("canvas.nodeToolbar.imageGroup")} value={t("canvas.configNode.images", { count: batchCount })} /> : null}
                            {node.metadata?.prompt ? <InfoRow label={t("canvas.configNode.prompt")} value={node.metadata.prompt} /> : null}
                            {node.metadata?.videoTaskId ? <InfoRow label={t("canvas.nodeToolbar.videoTaskId")} value={node.metadata.videoTaskId} /> : null}
                            {imageBytes ? <InfoRow label={t("canvas.nodeToolbar.imageSize")} value={formatBytes(imageBytes)} /> : null}
                            {node.metadata?.errorDetails ? (
                                <div className="rounded-lg border p-3" style={{ borderColor: theme.node.stroke, color: theme.error.text }}>
                                    {node.metadata.errorDetails}
                                </div>
                            ) : null}
                        </div>
                    ) : (
                        <pre className="thin-scrollbar h-full overflow-auto rounded-lg border p-3 text-xs leading-5" style={{ background: theme.node.fill, borderColor: theme.node.stroke, color: theme.node.text }}>
                            {json}
                        </pre>
                    )}
                </div>
            ) : null}
        </Modal>
    );
}

function ToolbarAction({ title, label, icon, onClick, showLabel, active = false, danger = false, disabled = false }: ToolbarTool & { showLabel: boolean }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const hasText = showLabel && Boolean(label);
    return (
        <Tooltip title={title} placement="top" mouseEnterDelay={0.2} color={theme.toolbar.surface} styles={{ root: { color: theme.toolbar.surfaceText, boxShadow: theme.toolbar.tooltipShadow, fontSize: 13, fontWeight: 500 } }}>
            <button type="button" disabled={disabled} className={`group relative flex h-12 items-center whitespace-nowrap px-1.5 ${disabled ? "cursor-not-allowed opacity-40" : ""}`} style={danger && !disabled ? { color: theme.error.strong } : undefined} onClick={disabled ? undefined : onClick} aria-label={title} aria-disabled={disabled || undefined}>
                <span className={`flex h-9 items-center ${hasText ? "gap-2 px-2.5" : "justify-center px-2"} rounded-lg transition group-hover:[background-color:var(--xhcy-surface-hover)]`} style={active ? { backgroundColor: theme.toolbar.surfaceActive } : undefined}>
                    {icon}
                    {hasText ? <span>{label}</span> : null}
                </span>
            </button>
        </Tooltip>
    );
}

function InfoRow({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-3">
            <span className="opacity-50">{label}</span>
            <span className="min-w-0 whitespace-pre-wrap break-words">{value}</span>
        </div>
    );
}
