import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Hash, LoaderCircle, Lock, Plus, Puzzle, RefreshCw, Star, TriangleAlert, X } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { formatBytes } from "@/lib/image-utils";
import { IMAGE_INFO_AUTO_SHOW_MIN_ZOOM, type CanvasLodTier } from "@/lib/canvas/canvas-lod";
import { sanitizeGroupColor } from "@/lib/canvas/group-actions";
import { videoPosterKey } from "@/lib/canvas/video-poster";
import { previewUrlFor, videoPosterUrlFor } from "@/services/image-storage";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { computeKeyboardMoveIds, setKeyboardMovePreview, useKeyboardMovePreview } from "@/lib/canvas/keyboard-move-preview";
import { buildNodeContext } from "@/lib/canvas/plugin-node-context";
import type { ConnectionDragTargetState } from "@/lib/canvas/canvas-node-geometry";
import { getSandboxNodeFields } from "@/lib/canvas/plugin-sandbox-bridge";
import { SandboxNodeFrame } from "@/components/canvas/nodes/sandbox-node-frame";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCopyText } from "@/hooks/use-copy-text";
import { useGenerationTaskStore } from "@/stores/use-generation-task-store";
import { getGenerationQueuePosition } from "@/lib/canvas/generation-scheduler";
import { extractNodeTaskId } from "@/lib/canvas/node-context-actions";
import { nodeStackCount, sanitizeRating } from "@/lib/canvas/result-stack";
import { nodeMediaSize, nodeRunStatus, nodeShotNo } from "@/lib/canvas/canvas-shell-actions";
import { deriveNodeStatusKind } from "@/lib/canvas/node-status";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata, type Position } from "@/types/canvas";
import type { CanvasAudioToolResult, CanvasEmptyAudioAction, CanvasEmptyImageAction, CanvasEmptyTextAction, CanvasNodeContentProps, CanvasNodeContext, CanvasPluginHost } from "@/types/canvas-plugin";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { useTranslation } from "react-i18next";

type ResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

// Arrow-key nudge step in world coordinates. The canvas has no grid snapping for nodes
// (mouse drags are free-form), so keyboard moves use this fixed step, disclosed in the N6 report.
const KEYBOARD_MOVE_STEP = 8;

const ARROW_DELTAS: Record<string, { x: number; y: number }> = {
    ArrowUp: { x: 0, y: -KEYBOARD_MOVE_STEP },
    ArrowDown: { x: 0, y: KEYBOARD_MOVE_STEP },
    ArrowLeft: { x: -KEYBOARD_MOVE_STEP, y: 0 },
    ArrowRight: { x: KEYBOARD_MOVE_STEP, y: 0 },
};

type CanvasNodeProps = {
    data: CanvasNodeData;
    scale: number;
    isSelected: boolean;
    isRelated: boolean;
    isFocusRelated: boolean;
    /** 刚被 Agent 本回合改过：短时 ring 高亮标示来源（面板侧 6 秒后清除）。 */
    isAgentTouched?: boolean;
    isConnectionTarget: boolean;
    isConnecting: boolean;
    /** 拖线期全局分类（#13）：connectable 描边提示可连、blocked 置灰；非拖线期 undefined。 */
    connectionDragState?: ConnectionDragTargetState;
    referenceSelectionState?: "target" | "disabled" | "available";
    showPanel: boolean;
    showImageInfo: boolean;
    /** 节点标题常显开关（N5，用户在工具栏外观设置里按项目开启）；缺省关，维持悬停/选中才显。 */
    showNodeTitles?: boolean;
    /** 当前 LOD 档位（N4，由页面按节点数+缩放统一判定）；缺省按完整档。 */
    lodTier?: CanvasLodTier;
    /** 输入指纹已过期（N5）：产出该结果的源节点输入已变，面上显示「输入已变」徽标。 */
    inputStale?: boolean;
    onRegenerateStale?: (node: CanvasNodeData) => void;
    onDismissStale?: (node: CanvasNodeData) => void;
    mentionReferences?: CanvasResourceReference[];
    pluginHost?: CanvasPluginHost;
    registryVersion?: number;
    renderPanel?: (node: CanvasNodeData) => ReactNode;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    groupChildCount?: number;
    isGroupDropTarget?: boolean;
    batchExpanded?: boolean;
    onMouseDown: (event: React.MouseEvent, nodeId: string) => void;
    onSelectCapture?: (event: React.MouseEvent, nodeId: string) => void;
    onHoverStart: (nodeId: string) => void;
    onHoverEnd: (nodeId: string) => void;
    onConnectStart: (event: React.MouseEvent, nodeId: string, handleType: "source" | "target") => void;
    onResizeStart: (nodeId: string) => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position) => void;
    onResizeEnd: (nodeId: string) => void;
    onContentChange: (nodeId: string, content: string) => void;
    onMetadataChange?: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onTitleChange: (nodeId: string, title: string) => void;
    onToggleBatch?: (nodeId: string) => void;
    onSetBatchPrimary?: (nodeId: string, itemId: string) => void;
    onDuplicateBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onDownloadBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onDownloadBatchText?: (node: CanvasNodeData, textId: string) => void;
    onRetryBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onDeleteBatchImage?: (nodeId: string, imageId: string) => void;
    onRetry?: (node: CanvasNodeData) => void;
    onViewImage?: (node: CanvasNodeData, imageId?: string) => void;
    /** 空状态直达动作（图片/文本）：宿主接线后空节点面才渲染动作行；生音乐门控一并透传。 */
    onEmptyImageAction?: (node: CanvasNodeData, action: CanvasEmptyImageAction) => void;
    onEmptyTextAction?: (node: CanvasNodeData, action: CanvasEmptyTextAction) => void;
    onEmptyAudioAction?: (node: CanvasNodeData, action: CanvasEmptyAudioAction) => void;
    onAudioToolResult?: (node: CanvasNodeData, results: CanvasAudioToolResult[]) => void;
    emptyTextMusicAvailable?: boolean;
    emptyTextMusicUnavailableReason?: string;
    onSelectReference?: (nodeId: string) => void;
    onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
};

// Kept as an alias of the registry-side props type so existing imports keep working.
export type NodeContentRendererProps = CanvasNodeContentProps;

export const CanvasNode = React.memo(function CanvasNode({
    data,
    scale,
    isSelected,
    isRelated,
    isFocusRelated,
    isAgentTouched = false,
    isConnectionTarget,
    isConnecting,
    connectionDragState,
    referenceSelectionState,
    showPanel,
    showImageInfo,
    showNodeTitles = false,
    lodTier = "full",
    inputStale = false,
    onRegenerateStale,
    onDismissStale,
    mentionReferences = [],
    pluginHost,
    renderPanel,
    renderNodeContent,
    groupChildCount = 0,
    isGroupDropTarget = false,
    batchExpanded = false,
    onMouseDown,
    onSelectCapture,
    onHoverStart,
    onHoverEnd,
    onConnectStart,
    onResizeStart,
    onResize,
    onResizeEnd,
    onContentChange,
    onMetadataChange,
    onTitleChange,
    onToggleBatch,
    onSetBatchPrimary,
    onDuplicateBatchImage,
    onDownloadBatchImage,
    onDownloadBatchText,
    onRetryBatchImage,
    onDeleteBatchImage,
    onRetry,
    onViewImage,
    onEmptyImageAction,
    onEmptyTextAction,
    onEmptyAudioAction,
    onAudioToolResult,
    emptyTextMusicAvailable,
    emptyTextMusicUnavailableReason,
    onSelectReference,
    onContextMenu,
}: CanvasNodeProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const [hovered, setHovered] = useState(false);
    const definition = getNodeDefinition(data.type);
    const pluginContext = useMemo<CanvasNodeContext | null>(() => (pluginHost ? buildNodeContext(pluginHost, data, theme, scale, isSelected) : null), [pluginHost, data, theme, scale, isSelected]);
    const [isEditingContent, setIsEditingContent] = useState(false);
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const [titleDraft, setTitleDraft] = useState(data.title || "");
    const hasImageContent = data.type === CanvasNodeType.Image && Boolean(data.metadata?.content);
    const hasVideoContent = data.type === CanvasNodeType.Video && Boolean(data.metadata?.content);
    const hasAudioContent = data.type === CanvasNodeType.Audio && Boolean(data.metadata?.content);
    const isGroup = data.type === CanvasNodeType.Group;
    const groupColor = isGroup ? sanitizeGroupColor(data.metadata?.groupColor) : undefined;
    const batchCount = nodeStackCount(data);
    // 标题行徽标（第二批）：媒体自然尺寸、镜头号、任务 ID 一键复制；无数据不渲染，不编造。
    const mediaSize = nodeMediaSize(data);
    const shotNo = nodeShotNo(data);
    const taskId = extractNodeTaskId(data);
    const copyText = useCopyText();
    // 运行状态条数据：绑定任务记录（metadata.taskId 优先，否则按 nodeId 找进行中任务）+ 调度器队列位置。
    // 选择器只返回原始字符串，任务表变化时未受影响的节点不重渲染。
    const runTaskKey = useGenerationTaskStore((state) => {
        if (data.metadata?.status !== "loading" || data.metadata?.uploading) return "";
        const task = (data.metadata?.taskId && state.tasks.find((item) => item.id === data.metadata?.taskId)) || state.tasks.find((item) => item.nodeId === data.id && (item.status === "queued" || item.status === "running"));
        return task ? `${task.status}:${task.status === "queued" ? getGenerationQueuePosition(task.id) : 0}` : "";
    });
    const [runTaskStatus, runQueuePosition] = runTaskKey ? runTaskKey.split(":") : [undefined, "0"];
    const runStatus = nodeRunStatus(data, runTaskStatus, Number(runQueuePosition) || 0);
    const isBatchRoot = batchCount > 1;
    // 框外标题行状态（预览定版）：图标+名称在节点框外上方左，状态点+文案在右；媒体铺满整卡无内部标题条。
    // 角色图生成中不写 metadata.status（见 types/canvas 注释），框外状态点靠任务表真在跑判定，
    // 与角色卡内 liveGenerating 同口径：残留 generating 无在跑任务不冒充生成中。
    const characterLiveGenerating = useGenerationTaskStore((state) => data.type === CanvasNodeType.Character && data.metadata?.characterImageStatus === "generating" && state.tasks.some((task) => task.id === data.metadata?.taskId && (task.status === "running" || task.status === "queued")));
    // 状态四色全类型（批2）：派生唯一在 lib/canvas/node-status，骨架只映射 kind→色/文案。
    const nodeStatusKind = deriveNodeStatusKind(data, { groupChildCount, characterLiveGenerating });
    const nodeStatus = {
        dot: nodeStatusKind === "uploading" ? theme.status.generating : theme.status[nodeStatusKind],
        label: t(nodeStatusKind === "failed" ? "canvas.node.failed" : nodeStatusKind === "generating" ? "canvas.node.generating" : nodeStatusKind === "uploading" ? "canvas.node.uploading" : nodeStatusKind === "generated" ? "canvas.node.statusGenerated" : "canvas.node.statusPending"),
    };
    const showTitleBadges = showNodeTitles || isSelected || hovered || isEditingTitle;
    // 标题行分类排布（2026-12-24 用户实测字体大面积覆盖）：标题弹性截断占剩余宽，
    // 徽标按节点宽分级显隐（窄节点先藏任务 ID/尺寸，尺寸在图片底部信息条另有分类展示），
    // 状态窄节点只留色点——任何宽度下标题、徽标、状态互不压字、不溢出节点宽。
    const showRatingBadge = data.width >= 260;
    const showMediaSizeBadge = data.width >= 420;
    const showTaskIdBadge = data.width >= 520;
    const showStatusLabel = data.width >= 280;
    // Nodes with the interaction/move toggle ignore content pointer events in move mode and allow interaction in interactive mode.
    // forceInteractive states such as editing stay interactive, as do empty nodes so their upload and generation actions remain usable.
    const supportsInteractionToggle = Boolean(definition?.interactionToggle);
    const forceInteractive = supportsInteractionToggle ? Boolean(definition?.forceInteractive?.(data)) : false;
    const contentInteractive = !supportsInteractionToggle || forceInteractive || !data.metadata?.content ? true : Boolean(data.metadata?.interactive);
    // Transparent nodes such as SVGs blend into the canvas while retaining outlines for selected or related states.
    const transparentBg = Boolean(definition?.transparentBackground);
    const isActive = isConnectionTarget || isSelected || isFocusRelated;
    // LOD（N4）：降档时骨架直接渲染轻量面，不挂完整内容渲染器与媒体元素。正在交互或被关注的节点豁免降档：
    // 选中、连线关联、焦点关联、生成中（与既有「这些节点永远完整」的口径一致），以及悬停、面板打开、
    // 标题/内容编辑中、连线落点与参考图选择模式（这些状态下面板与反馈都依赖完整面）。
    const lodExempt = isSelected || isRelated || isFocusRelated || isConnectionTarget || hovered || isEditingContent || isEditingTitle || showPanel || Boolean(referenceSelectionState) || data.metadata?.status === "loading" || data.metadata?.status === "error";
    const effectiveLodTier: CanvasLodTier = lodExempt ? "full" : lodTier;
    // 选中/焦点关联走细白边（activeStroke，深色白/浅色墨，1.5px）；连线落点走生成蓝
    // 与选中白边区分连线语义（批2 S20/S22）；键盘焦点 outline 同蓝（无障碍）。
    const imageBorderColor = isConnectionTarget ? theme.status.generating : isSelected || isFocusRelated ? theme.node.activeStroke : isRelated ? theme.node.muted : "transparent";
    const nodeRootRef = useRef<HTMLDivElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const titleInputRef = useRef<HTMLInputElement>(null);
    const resizeRef = useRef({
        isResizing: false,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        keepRatio: false,
        ratio: 1,
    });

    useEffect(() => {
        setTitleDraft(data.title || "");
    }, [data.title]);

    useEffect(() => {
        if (!isEditingTitle) return;
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
    }, [isEditingTitle]);

    const finishTitleEditing = useCallback(() => {
        const title = titleDraft.trim() || data.title || t("canvas.node.untitled");
        setTitleDraft(title);
        setIsEditingTitle(false);
        if (title !== data.title) onTitleChange(data.id, title);
    }, [data.id, data.title, onTitleChange, t, titleDraft]);

    useEffect(() => {
        if (!isEditingTitle) return;
        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && titleInputRef.current?.contains(target)) return;
            finishTitleEditing();
        };
        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [finishTitleEditing, isEditingTitle]);

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;

        const handleWheel = (event: WheelEvent) => event.stopPropagation();
        textarea.addEventListener("wheel", handleWheel, { passive: false });
        return () => textarea.removeEventListener("wheel", handleWheel);
    }, [data.type, isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;
        const textarea = textareaRef.current;
        textarea?.focus();
        textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    }, [isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (isEditingContent && textareaRef.current?.contains(target)) return;
            // 文本格式工具栏是编辑面的一部分，点它不退出编辑（capture 监听先于工具栏自身处理）。
            if (target instanceof Element && target.closest("[data-text-rich-toolbar]")) return;

            setIsEditingContent(false);
        };

        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [isEditingContent]);

    const handleResizeMove = useCallback(
        (event: MouseEvent) => {
            if (!resizeRef.current.isResizing) return;

            const dx = (event.clientX - resizeRef.current.startX) / scale;
            const dy = (event.clientY - resizeRef.current.startY) / scale;
            // 文本节点自适应小卡宽 176/高下限 96（text-node-size），手动拖拽下限与之对齐；
            // dx/dy 已除以缩放，宽高全程世界坐标。
            const isText = data.type === CanvasNodeType.Text;
            const minWidth = isText ? 176 : 220;
            const minHeight = isText ? 96 : 160;
            const startRight = resizeRef.current.startLeft + resizeRef.current.startWidth;
            const startBottom = resizeRef.current.startTop + resizeRef.current.startHeight;
            const fromLeft = resizeRef.current.corner.includes("left");
            const fromTop = resizeRef.current.corner.includes("top");
            const rawWidth = Math.max(minWidth, resizeRef.current.startWidth + (fromLeft ? -dx : dx));
            const rawHeight = Math.max(minHeight, resizeRef.current.startHeight + (fromTop ? -dy : dy));
            let width = rawWidth;
            let height = rawHeight;
            if (resizeRef.current.keepRatio) {
                const ratio = resizeRef.current.ratio;
                if (Math.abs(dx) >= Math.abs(dy)) {
                    height = width / ratio;
                } else {
                    width = height * ratio;
                }
                if (height < minHeight) {
                    height = minHeight;
                    width = height * ratio;
                }
                if (width < minWidth) {
                    width = minWidth;
                    height = width / ratio;
                }
            }

            onResize(data.id, width, height, {
                x: fromLeft ? startRight - width : resizeRef.current.startLeft,
                y: fromTop ? startBottom - height : resizeRef.current.startTop,
            });
        },
        [data.id, data.type, onResize, scale],
    );

    const handleResizeUp = useCallback(() => {
        resizeRef.current.isResizing = false;
        window.removeEventListener("mousemove", handleResizeMove);
        window.removeEventListener("mouseup", handleResizeUp);
        onResizeEnd(data.id);
    }, [data.id, handleResizeMove, onResizeEnd]);

    const handleResizeMouseDown = (event: React.MouseEvent, corner: ResizeCorner) => {
        event.stopPropagation();
        event.preventDefault();
        onResizeStart(data.id);
        resizeRef.current = {
            isResizing: true,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: data.position.x,
            startTop: data.position.y,
            startWidth: data.width,
            startHeight: data.height,
            keepRatio: (data.type === CanvasNodeType.Image && !data.metadata?.freeResize) || data.type === CanvasNodeType.Video || Boolean(definition?.keepAspectRatio?.(data)),
            ratio: (data.metadata?.naturalWidth || data.width) / (data.metadata?.naturalHeight || data.height || 1),
        };
        window.addEventListener("mousemove", handleResizeMove);
        window.addEventListener("mouseup", handleResizeUp);
    };

    useEffect(() => {
        return () => {
            window.removeEventListener("mousemove", handleResizeMove);
            window.removeEventListener("mouseup", handleResizeUp);
        };
    }, [handleResizeMove, handleResizeUp]);

    // Keyboard accessibility (phase 1): nodes are Tab-focusable; keyboard focus selects through
    // the same capture path as a plain mouse click, arrow keys nudge, Enter opens the panel via
    // the host path, and Delete is left to the page-level shortcut handler acting on the selection.
    // G2 alignment: an arrow gesture moves the whole selection (plus children of selected
    // groups), matching the mouse-drag move set; the preview offset is shared through
    // keyboard-move-preview so every node in the set renders shifted during the gesture.
    const [keyboardFocused, setKeyboardFocused] = useState(false);
    const pointerFocusRef = useRef(false);
    const keyboardMoveRef = useRef<{ dx: number; dy: number; moveIds: string[]; starts: Map<string, { x: number; y: number }> } | null>(null);
    const movePreview = useKeyboardMovePreview();
    const previewOffset = movePreview && movePreview.moveIds.has(data.id) ? { x: movePreview.dx, y: movePreview.dy } : null;

    const commitKeyboardMove = useCallback(() => {
        const gesture = keyboardMoveRef.current;
        keyboardMoveRef.current = null;
        setKeyboardMovePreview(null);
        if (!gesture || (gesture.dx === 0 && gesture.dy === 0) || !pluginContext) return;
        // One commit per key gesture: key repeats only move the shared preview, positions are
        // committed once on keyup/blur as a single ops batch through the regular ops path
        // (which also refuses locked nodes, matching the second line of defence in canvas-agent-ops).
        const ops = gesture.moveIds.flatMap((id) => {
            const start = gesture.starts.get(id);
            return start ? [{ type: "update_node" as const, id, patch: { position: { x: start.x + gesture.dx, y: start.y + gesture.dy } } }] : [];
        });
        if (ops.length) pluginContext.applyOps(ops);
    }, [pluginContext]);

    // Never leave a stale preview behind if this node unmounts mid-gesture.
    useEffect(() => {
        return () => {
            if (keyboardMoveRef.current) setKeyboardMovePreview(null);
        };
    }, []);

    const handleNodeFocus = (event: React.FocusEvent<HTMLDivElement>) => {
        const fromPointer = pointerFocusRef.current;
        pointerFocusRef.current = false;
        if (event.target !== event.currentTarget || fromPointer) return;
        setKeyboardFocused(true);
        if (!isSelected && onSelectCapture) {
            // Focus carries no mouse event; the capture handler only reads button/modifier
            // fields, so a plain left-button shape routes keyboard focus through the exact
            // mouse selection path (including its pending-selection handoff to drag start).
            onSelectCapture({ button: 0, shiftKey: false, metaKey: false, ctrlKey: false } as unknown as React.MouseEvent, data.id);
        }
    };

    const handleNodeBlur = (event: React.FocusEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget) return;
        setKeyboardFocused(false);
        commitKeyboardMove();
    };

    const handleNodeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (referenceSelectionState || event.target !== event.currentTarget) return;
        if (event.key === "Enter") {
            event.preventDefault();
            // Same gate as the mouse click path: groups and display-only nodes open no panel.
            if (!isGroup && definition && !definition.hidePanel) pluginContext?.openPanel();
            return;
        }
        if (event.key === "Escape" && keyboardMoveRef.current) {
            keyboardMoveRef.current = null;
            setKeyboardMovePreview(null);
            return;
        }
        const delta = ARROW_DELTAS[event.key];
        if (!delta) return;
        if (!isSelected || data.metadata?.locked) return;
        event.preventDefault();
        if (!keyboardMoveRef.current) {
            // Gesture start: snapshot the move set (selection + selected groups' children,
            // minus locked nodes) and each node's start position for the one-shot commit.
            const allNodes = pluginContext?.getNodes() || [data];
            const selected = new Set(pluginContext?.getSelectedNodeIds() || []);
            selected.add(data.id);
            const moveIds = computeKeyboardMoveIds(allNodes, selected, CanvasNodeType.Group);
            const starts = new Map(allNodes.filter((node) => moveIds.includes(node.id)).map((node) => [node.id, { x: node.position.x, y: node.position.y }] as const));
            keyboardMoveRef.current = { dx: 0, dy: 0, moveIds, starts };
        }
        const gesture = keyboardMoveRef.current;
        gesture.dx += delta.x;
        gesture.dy += delta.y;
        setKeyboardMovePreview({ moveIds: new Set(gesture.moveIds), dx: gesture.dx, dy: gesture.dy });
    };

    const handleNodeKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget) return;
        if (event.key.startsWith("Arrow")) commitKeyboardMove();
    };

    return (
        <div
            ref={nodeRootRef}
            data-node-id={data.id}
            data-connection-drag-state={connectionDragState}
            tabIndex={referenceSelectionState ? -1 : 0}
            role="article"
            aria-label={data.title || t("canvas.node.untitled")}
            className={`node-element group/node absolute flex select-none flex-col transition-shadow duration-200 ${isGroup ? "z-[5]" : isEditingContent ? "z-[65]" : isSelected ? "z-50" : "z-10"} ${referenceSelectionState === "available" ? "cursor-pointer" : referenceSelectionState || connectionDragState === "blocked" ? "cursor-not-allowed" : ""}`}
            style={{
                transform: `translate(${data.position.x + (previewOffset?.x || 0)}px, ${data.position.y + (previewOffset?.y || 0)}px)`,
                width: data.width,
                height: data.height,
                transition: "box-shadow 200ms ease, opacity 150ms ease",
                opacity: connectionDragState === "blocked" ? 0.45 : undefined,
                contain: "layout style",
                outline: keyboardFocused ? `2px solid ${theme.status.generating}` : undefined,
                outlineOffset: keyboardFocused ? 3 : undefined,
            }}
            onMouseEnter={() => {
                setHovered(true);
                onHoverStart(data.id);
            }}
            onMouseLeave={() => {
                setHovered(false);
                onHoverEnd(data.id);
            }}
            onMouseDownCapture={(event) => {
                pointerFocusRef.current = true;
                if (!referenceSelectionState) onSelectCapture?.(event, data.id);
            }}
            onFocus={handleNodeFocus}
            onBlur={handleNodeBlur}
            onKeyDown={handleNodeKeyDown}
            onKeyUp={handleNodeKeyUp}
            onContextMenu={(event) => {
                if (referenceSelectionState) event.preventDefault();
                else onContextMenu(event, data.id);
            }}
        >
            {!referenceSelectionState && (
                <div className="absolute inset-x-2 top-[-30px] z-[65] flex min-w-0 items-center gap-1.5 overflow-hidden" data-node-title-row onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                    {definition?.icon ? <span className="grid size-4 shrink-0 place-items-center [&_svg]:size-3.5" style={{ color: theme.node.muted }}>{definition.icon}</span> : null}
                    {isEditingTitle ? (
                        <input
                            ref={titleInputRef}
                            value={titleDraft}
                            maxLength={64}
                            className="h-6 min-w-0 flex-1 border-0 border-b border-dashed bg-transparent px-0 text-left text-xs font-medium outline-none"
                            style={{ borderColor: theme.node.muted, color: theme.node.text }}
                            onChange={(event) => setTitleDraft(event.target.value)}
                            onBlur={finishTitleEditing}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") finishTitleEditing();
                                if (event.key === "Escape") {
                                    setTitleDraft(data.title || "");
                                    setIsEditingTitle(false);
                                }
                            }}
                        />
                    ) : (
                        <button
                            type="button"
                            className="block min-w-0 flex-1 truncate border-b border-dashed border-transparent px-0 py-0.5 text-left text-xs font-medium opacity-75 transition hover:border-current hover:opacity-100"
                            style={{ color: theme.node.text }}
                            title={data.title ? `${data.title} · ${t("canvas.node.renameHint")}` : t("canvas.node.renameHint")}
                            onDoubleClick={(event) => {
                                event.stopPropagation();
                                setIsEditingTitle(true);
                            }}
                        >
                            {data.title || t("canvas.node.untitled")}
                        </button>
                    )}
                    {showTitleBadges && showRatingBadge && sanitizeRating(data.metadata?.rating) ? (
                        <span className="flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none" style={{ background: theme.toolbar.panel, color: theme.selection.stroke, border: `1px solid ${theme.toolbar.border}` }} aria-label={t("canvas.contextMenu.ratingValue", { value: sanitizeRating(data.metadata?.rating), defaultValue: "{{value}} 星" })}>
                            <Star className="size-3" fill="currentColor" />
                            {sanitizeRating(data.metadata?.rating)}
                        </span>
                    ) : null}
                    {showTitleBadges && shotNo !== null ? (
                        <span className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none" style={{ background: theme.node.activeStroke, color: theme.node.panel }}>
                            {t("canvas.shell.shotBadge", { no: shotNo })}
                        </span>
                    ) : null}
                    {showTitleBadges && showMediaSizeBadge && mediaSize ? (
                        <span className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none" style={{ background: theme.toolbar.panel, color: theme.node.muted, border: `1px solid ${theme.toolbar.border}` }}>
                            {mediaSize.width}×{mediaSize.height}
                        </span>
                    ) : null}
                    {showTitleBadges && showTaskIdBadge && taskId ? (
                        <button
                            type="button"
                            className="flex max-w-[132px] min-w-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none transition hover:opacity-80"
                            style={{ background: theme.toolbar.panel, color: theme.node.muted, border: `1px solid ${theme.toolbar.border}` }}
                            title={`${t("canvas.contextMenu.copyTaskId")}: ${taskId}`}
                            aria-label={t("canvas.contextMenu.copyTaskId")}
                            onClick={(event) => {
                                event.stopPropagation();
                                copyText(taskId, t("canvas.contextMenu.copyTaskIdSuccess"));
                            }}
                        >
                            <Hash className="size-3 shrink-0" />
                            <span className="truncate">{taskId}</span>
                        </button>
                    ) : null}
                    <span className="flex shrink-0 items-center gap-1.5 text-[11px] font-medium" style={{ color: theme.node.muted }} data-node-status={nodeStatusKind} title={nodeStatus.label}>
                        <span className="size-2 shrink-0 rounded-full" style={{ background: nodeStatus.dot }} />
                        {showStatusLabel ? <span className="whitespace-nowrap">{nodeStatus.label}</span> : null}
                    </span>
                </div>
            )}

            <div
                className="relative h-full w-full overflow-visible rounded-3xl border-[1.5px]"
                style={{
                    background: isGroup ? (groupColor ? `${groupColor}14` : "transparent") : hasImageContent || hasVideoContent || transparentBg ? "transparent" : theme.node.fill,
                    borderColor: isGroup ? (isGroupDropTarget || isActive ? theme.selection.stroke : groupColor || theme.node.stroke) : imageBorderColor,
                    borderStyle: isGroup ? "dashed" : "solid",
                    boxShadow: isGroupDropTarget ? `0 0 0 2px ${theme.status.generating}66, inset 0 0 0 999px ${theme.status.generating}10` : isConnectionTarget ? `0 0 0 1px ${theme.status.generating}55` : isSelected || isFocusRelated ? `0 12px 32px rgba(0,0,0,.18)` : connectionDragState === "connectable" ? `0 0 0 2px ${theme.status.generating}66` : isRelated ? `0 0 0 1px ${theme.node.muted}55, 0 12px 32px rgba(0,0,0,.12)` : isAgentTouched ? `0 0 0 2px ${theme.node.activeStroke}90` : undefined,
                }}
                onPointerDown={(event) => {
                    // 触摸/笔拖节点（#13）：兼容 mousedown 在触摸期不触发移动，转发同一入口并
                    // preventDefault 抑制兼容鼠标事件防双启动；鼠标指针仍走 onMouseDown。
                    if (event.pointerType === "mouse" || referenceSelectionState) return;
                    event.preventDefault();
                    onMouseDown(event, data.id);
                }}
                onMouseDown={(event) => {
                    if (!referenceSelectionState) onMouseDown(event, data.id);
                    else if (event.button === 0 && referenceSelectionState === "available") {
                        event.stopPropagation();
                        onSelectReference?.(data.id);
                    }
                }}
                onDoubleClick={(event) => {
                    if (referenceSelectionState) {
                        event.stopPropagation();
                        return;
                    }
                    if (definition?.onDoubleClick && pluginContext) {
                        if (definition.onDoubleClick(pluginContext)) event.stopPropagation();
                        return;
                    }
                    if (data.type === CanvasNodeType.Image && hasImageContent) {
                        event.stopPropagation();
                        onViewImage?.(data);
                        return;
                    }
                    if (data.type !== CanvasNodeType.Text) return;
                    event.stopPropagation();
                    setIsEditingContent(true);
                }}
            >
                <div
                    className={`relative flex h-full w-full items-center justify-center rounded-[inherit] ${isBatchRoot || isEditingContent ? "overflow-visible" : "overflow-hidden"}`}
                    style={
                        {
                            background: isGroup ? "transparent" : hasImageContent || hasVideoContent || transparentBg ? "transparent" : theme.node.fill,
                            pointerEvents: contentInteractive ? undefined : "none",
                        } as React.CSSProperties
                    }
                >
                    {effectiveLodTier === "far" ? (
                        <LodFarFace node={data} theme={theme} />
                    ) : effectiveLodTier === "placeholder" ? (
                        <LodPlaceholderFace node={data} theme={theme} />
                    ) : (
                        <NodeContent
                            node={data}
                        theme={theme}
                        isEditingContent={isEditingContent}
                        textareaRef={textareaRef}
                        isBatchRoot={isBatchRoot}
                        batchCount={batchCount}
                        batchExpanded={batchExpanded}
                        scale={scale}
                        renderNodeContent={renderNodeContent}
                        pluginContext={pluginContext}
                        mentionReferences={mentionReferences}
                        onContentChange={onContentChange}
                        onMetadataChange={onMetadataChange}
                        onStopEditing={() => setIsEditingContent(false)}
                        onRetry={onRetry}
                        onToggleBatch={() => onToggleBatch?.(data.id)}
                        onSetBatchPrimary={(itemId) => onSetBatchPrimary?.(data.id, itemId)}
                        onDuplicateBatchImage={(imageId) => onDuplicateBatchImage?.(data, imageId)}
                        onDownloadBatchImage={(imageId) => onDownloadBatchImage?.(data, imageId)}
                        onDownloadBatchText={(textId) => onDownloadBatchText?.(data, textId)}
                        onRetryBatchImage={(imageId) => onRetryBatchImage?.(data, imageId)}
                        onDeleteBatchImage={(imageId) => onDeleteBatchImage?.(data.id, imageId)}
                        onViewBatchImage={(imageId) => onViewImage?.(data, imageId)}
                        onEmptyImageAction={onEmptyImageAction}
                        onEmptyTextAction={onEmptyTextAction}
                        onEmptyAudioAction={onEmptyAudioAction}
                        onAudioToolResult={onAudioToolResult}
                        emptyTextMusicAvailable={emptyTextMusicAvailable}
                        emptyTextMusicUnavailableReason={emptyTextMusicUnavailableReason}
                        groupChildCount={groupChildCount}
                        />
                    )}
                </div>

                {/* 图片信息条（N5）：工具栏开关是显式偏好、打开时常显；未打开时缩放 ≥0.5 自动显示、低缩放自动收起。错误底条出现时让位，避免右下角重叠。 */}
                {hasImageContent && !(data.metadata?.status === "error" && data.metadata?.errorDetails) && (showImageInfo || scale >= IMAGE_INFO_AUTO_SHOW_MIN_ZOOM) ? <ImageInfoBar node={data} /> : null}

                {typeof data.metadata?.gridBadge === "number" ? (
                    <span className="pointer-events-none absolute left-2 top-2 z-[55] grid size-6 place-items-center rounded-full text-[11px] font-semibold tabular-nums shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text }} aria-hidden="true">
                        {data.metadata.gridBadge}
                    </span>
                ) : null}

                {data.metadata?.locked || data.metadata?.finalized ? (
                    <div className={`pointer-events-none absolute right-2 z-[55] flex max-w-[calc(100%-16px)] items-center gap-1 ${isBatchRoot ? "top-12" : "top-2"}`}>
                        {data.metadata?.locked ? (
                            <span className="flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text }}>
                                <Lock className="size-3" />
                                {t("canvas.nodeToolbar.lockedBadge")}
                            </span>
                        ) : null}
                        {data.metadata?.finalized ? (
                            <span className="flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.activeStroke }}>
                                <Star className="size-3" />
                                {t("canvas.nodeToolbar.finalizedBadge")}
                            </span>
                        ) : null}
                    </div>
                ) : null}

                {inputStale ? (
                    <div className="absolute left-2 top-12 z-[55] flex max-w-[calc(100%-16px)] items-center gap-1">
                        <button
                            type="button"
                            className="flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium shadow-sm transition hover:scale-[1.03]"
                            style={{ background: theme.toolbar.panel, color: theme.node.text }}
                            title={t("canvas.node.inputChangedRegenerate")}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                onRegenerateStale?.(data);
                            }}
                        >
                            <RefreshCw className="size-3" />
                            {t("canvas.node.inputChanged")}
                        </button>
                        <button
                            type="button"
                            className="grid size-5 place-items-center rounded-full shadow-sm transition hover:scale-105"
                            style={{ background: theme.toolbar.panel, color: theme.node.text }}
                            title={t("canvas.node.inputChangedDismiss")}
                            aria-label={t("canvas.node.inputChangedDismiss")}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                onDismissStale?.(data);
                            }}
                        >
                            <X className="size-3" />
                        </button>
                    </div>
                ) : null}

                {!isGroup && !hasImageContent && !hasVideoContent && !hasAudioContent ? <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12" style={{ background: `linear-gradient(to top, ${theme.canvas.background}66, transparent)` }} /> : null}

                {/* 错误底条在渐变层之后渲染（不被洗淡）、参考选择 overlay 之前（选择模式下让位）。 */}
                {data.metadata?.status === "error" && data.metadata?.errorDetails ? <NodeErrorBar details={data.metadata.errorDetails} /> : null}

                {/* 运行状态环+状态条（第二批）：生成中环绕描边动画 + 节点内状态条，只显示真实状态（排队位次/生成中/上传中）。 */}
                {runStatus ? (
                    <>
                        <svg className="pointer-events-none absolute -inset-[3px] z-[58] h-[calc(100%+6px)] w-[calc(100%+6px)] overflow-visible" aria-hidden="true">
                            <style>{`@keyframes canvas-node-run-ring { to { stroke-dashoffset: -28; } }`}</style>
                            <rect
                                x="1.5"
                                y="1.5"
                                rx="26"
                                fill="none"
                                stroke={theme.status.generating}
                                strokeWidth="2.5"
                                strokeDasharray="10 6"
                                style={{ width: "calc(100% - 3px)", height: "calc(100% - 3px)", animation: "canvas-node-run-ring 0.9s linear infinite" }}
                            />
                        </svg>
                        <div
                            role="status"
                            className="pointer-events-none absolute left-1/2 top-2 z-[59] flex max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium shadow-sm"
                            style={{ background: theme.toolbar.panel, color: theme.node.text, border: `1px solid ${theme.toolbar.border}` }}
                        >
                            <LoaderCircle className="size-3.5 animate-spin" style={{ color: theme.status.generating }} />
                            <span>
                                {runStatus.kind === "uploading"
                                    ? t("canvas.node.uploading")
                                    : runStatus.kind === "queued"
                                      ? runStatus.ahead === null
                                          ? t("canvas.generationTask.statusQueued")
                                          : runStatus.ahead > 0
                                            ? t("canvas.shell.queuedAhead", { count: runStatus.ahead })
                                            : t("canvas.shell.queuedNext")
                                      : t("canvas.node.generating")}
                            </span>
                        </div>
                    </>
                ) : null}

                {referenceSelectionState && (referenceSelectionState !== "available" || hovered) ? (
                    <div className="pointer-events-none absolute inset-0 z-[60] grid place-items-center rounded-[inherit]" style={{ background: `color-mix(in srgb, ${theme.canvas.background} ${referenceSelectionState === "target" ? 78 : referenceSelectionState === "disabled" ? 60 : 34}%, transparent)`, boxShadow: referenceSelectionState === "available" ? `inset 0 0 0 2px ${theme.selection.stroke}` : undefined }}>
                        {referenceSelectionState !== "disabled" ? <span className="rounded-lg px-3 py-2 text-sm font-medium shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text }}>{t(referenceSelectionState === "target" ? "canvas.references.selecting" : "canvas.references.choose")}</span> : null}
                    </div>
                ) : null}

                {!referenceSelectionState ? <ResizeHandle corner="top-left" onMouseDown={handleResizeMouseDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="top-right" onMouseDown={handleResizeMouseDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="bottom-left" onMouseDown={handleResizeMouseDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="bottom-right" onMouseDown={handleResizeMouseDown} /> : null}
            </div>

            {!referenceSelectionState && !isGroup ? <ConnectionHandleDot side="left" visible={hovered || isSelected || isConnecting || keyboardFocused} onMouseDown={(event) => onConnectStart(event, data.id, "target")} /> : null}
            {!referenceSelectionState && (definition?.hasSourceHandle ?? true) && data.type !== CanvasNodeType.Config ? <ConnectionHandleDot side="right" visible={hovered || isSelected || isConnecting || keyboardFocused} onMouseDown={(event) => onConnectStart(event, data.id, "source")} /> : null}

            {/* 下方宽参数面板（UI 换新泳道 B）：宽约节点 1.6 倍（钳 520–860），counter-scale 保持
                屏幕尺寸恒定；视口钳制 flip/shift 在 NodePanelShell 内按实测 rect 修正，不跳出视口。 */}
            {showPanel && !isGroup && definition && renderPanel ? (
                <NodePanelShell nodeId={data.id} nodeWidth={data.width} scale={scale} positionKey={`${data.position.x},${data.position.y}`} nodeRootRef={nodeRootRef}>
                    {renderPanel(data)}
                </NodePanelShell>
            ) : null}
        </div>
    );
});

function NodeContent(props: NodeContentRendererProps) {
    // All per-type renderers (built-in and plugin) resolve through the node registry; the
    // skeleton only keeps the cross-type dispatch order: host override, batch/text shortcuts,
    // then the shared loading/error states, then the registered renderer.
    const definition = getNodeDefinition(props.node.type);
    const InternalContent = definition?.InternalContent;
    if ((props.node.type === CanvasNodeType.Config || props.node.type === CanvasNodeType.Sequence) && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.isBatchRoot && (props.node.type === CanvasNodeType.Image || props.node.type === CanvasNodeType.Video || props.node.type === CanvasNodeType.Audio) && InternalContent) return <InternalContent {...props} />;
    if (props.node.type === CanvasNodeType.Text && props.node.metadata?.texts?.length && (props.node.metadata.status !== "error" || props.node.metadata.texts.some((text) => text.content)) && InternalContent) return <InternalContent {...props} />;
    // 角色卡自带生成中/失败显形（characterImageStatus/Error）：整面 loading/error 会吞掉
    // 提示词/图/音色与重试入口，恒渲染卡面（存量 status 残留也不整面替换）。
    if (props.node.type === CanvasNodeType.Character && InternalContent) return <InternalContent {...props} />;
    if (props.node.metadata?.status === "loading") return <LoadingContent theme={props.theme} uploading={props.node.metadata?.uploading === true} />;
    if (props.node.metadata?.status === "error") return <ErrorContent node={props.node} theme={props.theme} onRetry={props.onRetry} />;

    if (InternalContent) return <InternalContent {...props} />;

    // B2 sandbox nodes render inside an isolated iframe through the bridge; they never
    // mount plugin code into the host React tree, so this branch precedes Content.
    const sandbox = getSandboxNodeFields(definition);
    if (sandbox && props.pluginContext) {
        return <SandboxNodeFrame ctx={props.pluginContext} sandboxHtml={sandbox.sandboxHtml} />;
    }

    // Render plugin nodes with their registered renderer, or show the missing-plugin placeholder.
    if (definition?.Content && props.pluginContext) {
        const PluginContent = definition.Content;
        return <PluginContent ctx={props.pluginContext} />;
    }
    return <MissingPluginContent theme={props.theme} type={props.node.type} />;
}

function LoadingContent({ theme, uploading = false }: Pick<NodeContentRendererProps, "theme"> & { uploading?: boolean }) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.muted }}>
            <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.status.generating }} />
            <span className="text-[10px] tracking-[0.2em]">{t(uploading ? "canvas.node.uploading" : "canvas.node.generating")}</span>
        </div>
    );
}

// 错误原文统一进骨架层 NodeErrorBar 暗底条（全显形、可滚动、可选中复制）；整面态只留图标+短标签+重试，避免同文案两处。
function ErrorContent({ node, theme, onRetry }: Pick<NodeContentRendererProps, "node" | "theme" | "onRetry">) {
    const { t } = useTranslation();
    return (
        <div className="flex max-w-[260px] flex-col items-center gap-3 px-5 pb-10 text-center">
            <TriangleAlert className="size-7 opacity-60" style={{ color: theme.error.strong }} />
            <div className="text-xs leading-5" style={{ color: theme.error.softText }}>{t("canvas.node.failed")}</div>
            <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onClick={(event) => {
                    event.stopPropagation();
                    onRetry?.(node);
                }}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <RefreshCw className="size-3.5" />
                {t("canvas.node.retry")}
            </button>
        </div>
    );
}

function MissingPluginContent({ theme, type }: Pick<NodeContentRendererProps, "theme"> & { type: string }) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Puzzle className="size-7 opacity-40" />
            <span className="text-sm">{t("canvas.node.missingPlugin")}</span>
            <span className="text-[11px] opacity-70">{t("canvas.node.missingPluginDescription", { type })}</span>
        </div>
    );
}

// LOD 远景面（N4）：只渲染标题 + 类型标识，有现成预览图/视频封面时贴一张静态缩略图；
// 不挂完整内容渲染器、不挂 video/audio 媒体元素。预览不存在时退到图标面，绝不回退到原图（避免全量解码）。
function LodFarFace({ node, theme }: { node: CanvasNodeData; theme: NodeContentRendererProps["theme"] }) {
    const definition = getNodeDefinition(node.type);
    const previewUrl = node.type === CanvasNodeType.Video ? videoPosterUrlFor(videoPosterKey(node.metadata)) : node.metadata?.content ? previewUrlFor(node.metadata?.storageKey) : undefined;
    const typeColor = definition?.minimapColor || theme.node.muted;
    return (
        <div className="pointer-events-none relative h-full w-full overflow-hidden rounded-[inherit]" style={{ background: theme.node.fill }}>
            {previewUrl ? (
                <img src={previewUrl} alt="" draggable={false} decoding="async" className="absolute inset-0 h-full w-full object-cover" />
            ) : (
                <div className="absolute inset-0 grid place-items-center" style={{ color: typeColor }}>
                    <span className="opacity-50 [&>svg]:size-9">{definition?.icon}</span>
                </div>
            )}
            <div className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 px-2.5 py-1.5" style={{ background: previewUrl ? theme.toolbar.panel : "transparent", color: theme.node.text }}>
                <span className="shrink-0" style={{ color: typeColor }}>
                    {definition?.icon}
                </span>
                <span className="min-w-0 truncate text-[11px] font-medium">{node.title || ""}</span>
            </div>
        </div>
    );
}

// LOD 占位面（N4）：只剩按类型着色的色块 + 标题，供最远缩放下辨认节点分布与类型。
function LodPlaceholderFace({ node, theme }: { node: CanvasNodeData; theme: NodeContentRendererProps["theme"] }) {
    const definition = getNodeDefinition(node.type);
    const typeColor = definition?.minimapColor || theme.node.muted;
    return (
        <div className="pointer-events-none relative h-full w-full overflow-hidden rounded-[inherit]" style={{ background: theme.node.fill }}>
            <div className="absolute inset-0" style={{ background: typeColor, opacity: 0.25 }} />
            <div className="absolute inset-x-0 top-0 flex items-center gap-1.5 px-2.5 py-1.5" style={{ color: theme.node.text }}>
                <span className="shrink-0" style={{ color: typeColor }}>
                    {definition?.icon}
                </span>
                <span className="min-w-0 truncate text-[11px] font-medium">{node.title || ""}</span>
            </div>
        </div>
    );
}

// 生成错误暗底条（ComfyReel 小项 #2）：骨架层 overlay，不分节点类型，覆盖 config（绕过整面 error 态）、
// 批量根与单节点。条件必须 status=error && errorDetails——取消路径槽位 errorDetails=canceledUpstreamNote
// 但节点 status=idle，只看 errorDetails 会把取消误报为失败。errorDetails 入内存前已由呈现层入口
// scrubPresentedErrorText 脱敏（services/api/request.ts），此处只渲染、禁止再 scrub 或新造脱敏副本。
// z-[45]：高于 ImageInfoBar(z-40)，低于 resize(z-50)/徽标(z-55)/参考选择 overlay(z-60)——
// 参考选择模式下 overlay 盖住底条让位，退出即恢复。长错误 max-h 封顶 + 纵向滚动 + 可选中复制。
function NodeErrorBar({ details }: { details: string }) {
    return (
        <div
            role="alert"
            className="thin-scrollbar absolute inset-x-0 bottom-0 z-[45] max-h-[45%] select-text overflow-y-auto whitespace-pre-wrap break-words rounded-b-3xl bg-black/55 px-3 py-2 text-left text-[11px] leading-4 text-white backdrop-blur-sm"
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            {details}
        </div>
    );
}

function ImageInfoBar({ node }: { node: CanvasNodeData }) {
    const width = Math.round(node.metadata?.naturalWidth || node.width);
    const height = Math.round(node.metadata?.naturalHeight || node.height);
    const size = formatBytes(node.metadata?.bytes || 0);
    // 分类排布：底部左为工具组（对比/标记/历史/样机），右为尺寸/大小信息；
    // 窄节点同行必撞，信息条上移一行（bottom-12）与工具组分行，互不覆盖。
    const lifted = node.width < 380;
    return (
        <div className={`pointer-events-none absolute right-3 z-40 max-w-[calc(100%-24px)] ${lifted ? "bottom-12" : "bottom-3"}`} data-image-info-bar>
            <span className="block max-w-full truncate rounded-md bg-black/55 px-2 py-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm">
                {width} x {height}
                {size ? ` · ${size}` : ""}
            </span>
        </div>
    );
}

function ResizeHandle({ corner, onMouseDown }: { corner: ResizeCorner; onMouseDown: (event: React.MouseEvent, corner: ResizeCorner) => void }) {
    const positionClass = {
        "top-left": "-left-[14px] -top-[14px] cursor-nwse-resize",
        "top-right": "-right-[14px] -top-[14px] cursor-nesw-resize",
        "bottom-left": "-bottom-[14px] -left-[14px] cursor-nesw-resize",
        "bottom-right": "-bottom-[14px] -right-[14px] cursor-nwse-resize",
    }[corner];

    return <div className={`absolute z-50 size-7 ${positionClass}`} onMouseDown={(event) => onMouseDown(event, corner)} />;
}

function ConnectionHandleDot({ side, visible, onMouseDown }: { side: "left" | "right"; visible: boolean; onMouseDown: (event: React.MouseEvent) => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    // 左右圆形 + 连接点贴节点边外侧；hover/selected/connecting/keyboard-focus 才显形（对标 React Flow 系 handle 显隐：默认隐藏或弱化、悬停/选中/连线中放大显形），拖线逻辑不变。
    return (
        <div
            data-connection-handle={side}
            data-visible={visible}
            className={`absolute top-1/2 z-30 flex size-12 -translate-y-1/2 cursor-crosshair items-center justify-center transition-opacity duration-150 ${
                side === "left" ? "-left-6" : "-right-6"
            } ${visible ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"}`}
            onMouseDown={onMouseDown}
            onPointerDown={(event) => {
                if (event.pointerType === "mouse") return;
                event.preventDefault();
                onMouseDown(event);
            }}
        >
            <div
                className="grid size-7 place-items-center rounded-full border shadow-sm transition-transform hover:scale-110"
                style={{ background: theme.toolbar.activeBg, borderColor: theme.toolbar.border, color: theme.node.text }}
                aria-hidden="true"
            >
                <Plus className="size-4" />
            </div>
        </div>
    );
}

/**
 * 节点下方宽参数面板壳（UI 换新泳道 B）：宽约节点 1.6 倍（钳 520–860 屏幕 px），
 * counter-scale 保持屏幕尺寸恒定。视口钳制：下方空间不足且上方更大时 flip 到节点上方；
 * 横向溢出时 shift 回视口内（边距 12px）；上下都放不下（不 flip）时纵向 shift 上移，
 * 保证面板底边（模型胶囊/数量/生成行）不被视口底边与底部悬浮工具栏盖住
 * （2026-12-23 用户实测遮挡）。判定用节点 rect 的两侧可用空间（防 flip 振荡），
 * shift 用面板实测 rect 增量修正（已含当前 shift，收敛到目标）。面板内容高度变化
 * （展开风格区/警告条）经 ResizeObserver 重测；缩放/节点移动经 scale 与位置依赖重测。
 */
function NodePanelShell({ nodeId, nodeWidth, scale, positionKey, nodeRootRef, children }: { nodeId: string; nodeWidth: number; scale: number; positionKey: string; nodeRootRef: React.RefObject<HTMLDivElement | null>; children: ReactNode }) {
    const panelRef = useRef<HTMLDivElement>(null);
    const [placement, setPlacement] = useState<{ flip: boolean; shiftX: number; shiftY: number }>({ flip: false, shiftX: 0, shiftY: 0 });
    const placementRef = useRef(placement);
    placementRef.current = placement;
    const panelWidth = Math.round(Math.min(860, Math.max(520, nodeWidth * 1.6)));

    useEffect(() => {
        const panel = panelRef.current;
        if (!panel) return;
        const measure = () => {
            const nodeRect = nodeRootRef.current?.getBoundingClientRect();
            const panelRect = panel.getBoundingClientRect();
            if (!nodeRect || !panelRect.height) return;
            const margin = 12;
            // 左侧悬浮左栏+工具竖条共占约 110px（相对画布容器，侧栏打开时容器右移），面板左避让到容器左缘+122。
            const stripRect = document.querySelector<HTMLElement>("[data-canvas-left-toolbar]")?.getBoundingClientRect();
            const leftMargin = (stripRect ? stripRect.left - 62 : 0) + 122;
            const spaceBelow = window.innerHeight - nodeRect.bottom - margin;
            const spaceAbove = nodeRect.top - margin;
            const flip = panelRect.height > spaceBelow && spaceAbove > spaceBelow;
            let shiftX = placementRef.current.shiftX;
            if (panelRect.left < leftMargin) shiftX += leftMargin - panelRect.left;
            else if (panelRect.right > window.innerWidth - margin) shiftX -= panelRect.right - (window.innerWidth - margin);
            // 面板比可用宽度还宽时左对齐避让边距，避免左右来回修正。
            if (panelRect.width > window.innerWidth - leftMargin - margin) shiftX += leftMargin - panelRect.left;
            // 纵向钳制：flip 切换时旧 shiftY 失效先归零重测；底边溢出上移、顶边溢出下移，
            // 面板比视口还高时顶对齐边距（提示词区自身滚动，极端矮视口下底行靠上移钳制优先保底边）。
            let shiftY = flip === placementRef.current.flip ? placementRef.current.shiftY : 0;
            if (flip !== placementRef.current.flip) {
                // 本帧 rect 还是旧 placement 的，归零后下一帧 ResizeObserver/重渲染再钳制。
            } else if (panelRect.height > window.innerHeight - margin * 2) {
                shiftY -= panelRect.bottom - (window.innerHeight - margin);
            } else if (panelRect.bottom > window.innerHeight - margin) {
                shiftY -= panelRect.bottom - (window.innerHeight - margin);
            } else if (panelRect.top < margin) {
                shiftY += margin - panelRect.top;
            }
            if (flip !== placementRef.current.flip || Math.abs(shiftX - placementRef.current.shiftX) > 0.5 || Math.abs(shiftY - placementRef.current.shiftY) > 0.5) setPlacement({ flip, shiftX, shiftY });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(panel);
        window.addEventListener("resize", measure);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", measure);
        };
    }, [nodeRootRef, scale, panelWidth, positionKey]);

    return (
        <div
            ref={panelRef}
            className={`absolute left-1/2 z-[70] ${placement.flip ? "bottom-full pb-4" : "top-full pt-4"}`}
            style={{
                width: panelWidth,
                transform: `translate(calc(-50% + ${placement.shiftX / scale}px), ${placement.shiftY / scale}px) scale(${1 / scale})`,
                transformOrigin: placement.flip ? "bottom center" : "top center",
            }}
            data-node-panel={nodeId}
            data-panel-flip={placement.flip || undefined}
        >
            {children}
        </div>
    );
}
