import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent as ReactChangeEvent, DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Group, Video } from "lucide-react";
import { saveAs } from "file-saver";
import { useTranslation } from "react-i18next";

import { requestEdit } from "@/services/api/image";
import { scrubPresentedErrorText } from "@/services/api/request";
import { defaultConfig, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { ensureImagePreview, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { getMediaBlob, resolveMediaUrl, uploadMediaFile } from "@/services/file-storage";
import type { ReferenceAddPayload } from "@/lib/canvas/reference-sources";
import { loadVideoPlayback } from "@/services/video-playback-storage";
import { playbackPositionForCapture, videoPlaybackFingerprint } from "@/lib/canvas/video-playback";
import { nanoid } from "nanoid";
import { getDataUrlByteSize, readImageMeta } from "@/lib/image-utils";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { findDuplicateAsset, useAssetStore, type NewAsset } from "@/stores/use-asset-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { cropDataUrl, filterSplitPieces, splitDataUrl, upscaleDataUrl } from "@/lib/canvas/canvas-image-data";
import { copyNodeImageToClipboard, primaryImageSource } from "@/lib/canvas/canvas-copy-image";
import { loadCopiedNodes, readSystemClipboard, saveCopiedNodes } from "@/lib/canvas/canvas-clipboard";
import { layoutCanvasTidy, layoutWorkflowTidy } from "@/lib/canvas/canvas-tidy-layout";
import { convertGroupToGrid, suggestGridShape } from "@/lib/canvas/group-grid";
import { computeSnapOffset, type SnapGuide } from "@/lib/canvas/canvas-snap";
import { fitNodeSize, nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { captureVideoFrame, type VideoFramePosition } from "@/lib/canvas/canvas-video-frame";
import { App, Button, Modal } from "antd";
import { NODE_DEFAULT_SIZE, getNodeSpec } from "@/constant/canvas";
import { ActiveConnectionPath, ConnectionPath, ConnectionPortRing } from "@/components/canvas/canvas-connections";
import { CanvasConfigComposer } from "@/components/canvas/canvas-config-composer";
import { CanvasConfigNodePanel } from "@/components/canvas/canvas-config-node-panel";
import { CanvasBlankContextMenu, CanvasConnectionContextMenu, CanvasNodeContextMenu, CanvasNodeSearchBox, CanvasPortConnectMenu } from "@/components/canvas/canvas-context-menu";
import { CanvasGroupRunProgress, type GroupRunProgressState } from "@/components/canvas/canvas-group-run-progress";
import { CanvasVideoEditChainDialog } from "@/components/canvas/canvas-video-edit-chain-dialog";
import { CanvasNodeAngleDialog, type CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import { CanvasNodeFocusDialog, type FocusDialogConfirm, type FocusDialogMode } from "@/components/canvas/canvas-node-focus-dialog";
import { CanvasNodeOutpaintDialog, type OutpaintDialogConfirm } from "@/components/canvas/canvas-node-outpaint-dialog";
import { appendCameraPrompt, applyLocalFocusEdit, applyLocalLensFocus, buildDirectionalOutpaintPads, buildFocusEditPrompt, buildLensFocusPrompt, validateCustomOutpaintPads } from "@/lib/canvas/lane-a-image-tools";
import { CanvasNodeCropDialog, type CanvasImageCropRect } from "@/components/canvas/canvas-node-crop-dialog";
import { CanvasImageViewerDialog } from "@/components/canvas/canvas-image-viewer-dialog";
import { buildImageViewerItems, resolveImageViewerIndex } from "@/lib/canvas/image-viewer-items";
import { CanvasNodeVideoCropDialog, type VideoCropResult } from "@/components/canvas/canvas-node-video-crop-dialog";
import { CanvasVideoSplitDialog, type VideoSplitMode, type VideoSplitResult } from "@/components/canvas/canvas-video-split-dialog";
import { historyEntryToNodeDraft } from "@/lib/canvas/create-menu-search";
import { buildEmptyCanvasTemplate, type EmptyCanvasTemplateId } from "@/lib/canvas/empty-canvas-templates";
import type { UnifiedGenerationHistoryEntry } from "@/lib/canvas/generation-history";
import { MEMO_NODE_TYPE, PANORAMA_NODE_TYPE, registerPreinstalledNodes } from "@/lib/canvas/preinstalled-nodes";
import { importTextDocument, textImportRecovery, TEXT_IMPORT_ACCEPT, TEXT_IMPORT_MAX_BYTES } from "@/lib/canvas/text-document-import";
import { CanvasNodeMaskEditDialog, type CanvasImageMaskEditPayload } from "@/components/canvas/canvas-node-mask-edit-dialog";
import { CanvasNodeSplitDialog, type CanvasImageSplitParams } from "@/components/canvas/canvas-node-split-dialog";
import { CanvasNodeUpscaleDialog, type CanvasImageUpscaleParams } from "@/components/canvas/canvas-node-upscale-dialog";
import { CanvasNodeAnnotateDialog } from "@/components/canvas/canvas-node-annotate-dialog";
import { CanvasNodeTransformDialog, type CanvasImageTransformResult } from "@/components/canvas/canvas-node-transform-dialog";
import { CanvasImagePresetDialog } from "@/components/canvas/canvas-image-preset-dialog";
import { CanvasImageSoundtrackDialog } from "@/components/canvas/canvas-image-soundtrack-dialog";
import { buildNodeGenerationInputs, type NodeGenerationInput } from "@/components/canvas/canvas-node-generation";
import { CanvasNodeHoverToolbar, CanvasNodeInfoModal } from "@/components/canvas/canvas-node-hover-toolbar";
import { CanvasSelectionToolbar } from "@/components/canvas/canvas-selection-toolbar";
import { beginCanvasInteraction, endCanvasInteraction, InfiniteCanvas } from "@/components/canvas/xhcy-canvas";
import { Minimap } from "@/components/canvas/canvas-mini-map";
import { CanvasNode } from "@/components/canvas/canvas-node";
import { CanvasNodePromptPanel, type CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import { CanvasToolbar } from "@/components/canvas/canvas-toolbar";
import { AssetPickerModal, type InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import { CanvasSidePanel } from "@/components/canvas/canvas-side-panel";
import { CanvasZoomControls } from "@/components/canvas/canvas-zoom-controls";
import { GenerationTaskPanel } from "@/components/canvas/generation-task-panel";
import { StoryboardStagePanel } from "@/components/canvas/storyboard-stage-panel";
import { StoryboardBoard } from "@/components/canvas/storyboard-board";
import { CanvasGroupToolsPanel } from "@/components/canvas/canvas-group-tools-panel";
import { SubjectLibraryPanel } from "@/components/canvas/subject-library-panel";
import { ProjectHistoryPanel } from "@/components/canvas/project-history-panel";
import { SequenceTimelinePanel } from "@/components/canvas/sequence-timeline-panel";
import { SequenceFullscreenEditor } from "@/components/canvas/sequence-fullscreen-editor";
import { SequenceNodeCard } from "@/components/canvas/nodes/sequence-node-card";
import { requestImageQuestion, requestLayerDecomposition } from "@/services/api/image";
import { checkDataUrlAlpha, checkLayerDecompositionInput, decideElementEditChain } from "@/lib/canvas/image-layer-tools";
import { vectorizeDataUrl } from "@/lib/canvas/image-vectorize";
import { isLayerDecompositionModel, LAYER_DECOMPOSITION_MODEL_IDS, normalizeLayerSizeTier } from "@/services/api/image-platform-compat";
import { resolveModelForCapability } from "@/stores/use-config-store";
import { DocumentWorkspacePanel } from "@/components/canvas/document-workspace-panel";
import { assembleFilmSequence, sanitizeSequenceEdits, type SequenceEdits } from "@/lib/canvas/sequence-model";
import { sanitizeDeliveryBaselines, type DeliveryManifest } from "@/lib/canvas/delivery-manifest";
import { planVideoRecovery } from "@/lib/canvas/video-recovery";
import { addProjectToTrash, createProjectSnapshot, type ProjectSnapshotEntry, type ProjectTrashEntry } from "@/lib/canvas/project-versions";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { buildErasePrompt, runErase, runImageToolEdit, runOutpaint, runRemoveBackground, toImageToolReference, type ImageToolSource } from "@/lib/canvas/image-tools";
import { expandBatchPlan, extractNodeCopyText, extractNodeTaskId, nodeJsonForCopy, primaryBatchImage, saveImageNodeAsSubject } from "@/lib/canvas/node-context-actions";
import { deleteStackSlot, keepOnlyPrimaryResult, setStackPrimary, stackSlots } from "@/lib/canvas/result-stack";
import type { ImagePresetId, ImagePresetValues } from "@/lib/canvas/image-presets";
import { useCopyText } from "@/hooks/use-copy-text";
import type { CanvasAudioToolResult, CanvasEmptyAudioAction, CanvasEmptyImageAction, CanvasEmptyTextAction } from "@/types/canvas-plugin";
import type { Subject, SubjectReference } from "@/lib/canvas/subject-library";
import { buildCharacterDeployment, buildCharacterSheetDeployment, type CharacterSheetKind } from "@/lib/canvas/character-studio";
import { useAgentStore } from "@/stores/use-agent-store";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useAgentBridge } from "@/pages/canvas/hooks/use-agent-bridge";
import { useGenerationDispatch } from "@/pages/canvas/hooks/use-generation-dispatch";
import { usePluginHost } from "@/pages/canvas/hooks/use-plugin-host";
import { buildAllNodeMentionReferences, buildConnectedNodesByNodeId, buildNodeMentionReferences, getGroupResourceNodes, isCanvasReferenceNode, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { exportCanvasNodes, exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { fitGroupFrames, planGroupRun, planSelectionConnections, runGroupLayers } from "@/lib/canvas/group-actions";
import { classifyShellShortcut, connectionTaskId, duplicateSelection, mergeGroups, planMentionRewriteAfterConnectionRemoval, portConnectCandidates, searchCanvasNodes } from "@/lib/canvas/canvas-shell-actions";
import { sanitizeProjectData } from "@/lib/canvas/canvas-project-sanitize";
import { applyNodeConfigPatch, audioMetadata, buildImageGenerationMetadata, createCanvasNode, imageMetadata, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import { applyGroupSelection, applyUngroupSelection, canGroupSelectedNodes, canUngroupSelectedNodes, classifyConnectionTargets, collectGroupMemberNodes, findContainingGroupId, findGroupDropTarget, fitViewportToNodes, getConnectionTargetAnchor, getGroupWrapRect, nodeBounds, normalizeConnection, resolveConnectionPair, snapNodesIntoGroup, stableFocusViewportForNode, validateConnection, viewportForContainerOriginChange, type ConnectionDragTargetState, type ConnectionRejectDetail, type ConnectionRejectReason, type ConnectionValidation } from "@/lib/canvas/canvas-node-geometry";
import { applyDragOffset, shouldAutoShowMinimap } from "@/lib/canvas/canvas-drag-preview";
import { applyTextAutoSizes, manualTextNodeResize } from "@/lib/canvas/text-node-size";
import { resolveCanvasLodTier, type CanvasLodTier } from "@/lib/canvas/canvas-lod";
import { buildNodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import { currentInputFingerprints, generationModeForResultNode, isInputStale, resolveInputOwner } from "@/lib/canvas/input-fingerprint";
import {
    audioExtension,
    buildAngleLabel,
    buildAnglePrompt,
    buildGenerationConfig,
    getGenerationCount,
    getInputSummary,
    hasResumableVideoTask,
    hydrateAssistantImages,
    hydrateCanvasImages,
    imageExtension,
    isAudioFile,
    isGenerationCanceled,
    resetInterruptedGeneration,
    NODE_STATUS_ERROR,
    NODE_STATUS_IDLE,
    NODE_STATUS_LOADING,
    NODE_STATUS_SUCCESS,
    VIDEO_NODE_MAX_HEIGHT,
    VIDEO_NODE_MAX_WIDTH,
    applyGeneratedVideo,
} from "@/lib/canvas/canvas-generation-helpers";
import { getNodeDefinition, isBuiltinNodeType as isBuiltinType, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { registerBuiltinNodes } from "@/components/canvas/nodes/builtin-nodes";
import { CanvasPluginManagerModal } from "@/components/canvas/canvas-plugin-manager-modal";
import { CanvasCustomActionsModal } from "@/components/canvas/canvas-custom-actions-modal";
import { CanvasCustomActionRunDialog } from "@/components/canvas/canvas-custom-action-run-dialog";
import { useCustomActionStore, useCustomActions, type CustomAction } from "@/lib/canvas/custom-actions";
import { CanvasRefreshShell } from "@/components/canvas/canvas-refresh-shell";
import { CanvasTopBar } from "@/components/canvas/canvas-top-bar";
import { CanvasLeftRail } from "@/components/canvas/canvas-left-rail";
import { CanvasInspirationPanel } from "@/components/canvas/canvas-inspiration-panel";
import { CanvasCommandPalette, type CanvasCommand } from "@/components/canvas/canvas-command-palette";
import { CanvasEmptyState } from "@/components/canvas/canvas-empty-state";
import { CanvasShortcutsDialog } from "@/components/canvas/canvas-shortcuts-dialog";
import type { CommandPaletteIconId } from "@/lib/canvas/canvas-command-palette";
import { useCanvasSidePanelStore } from "@/stores/use-canvas-side-panel-store";
import { planInspirationApply, type InspirationApplyRequest } from "@/lib/canvas/inspiration";
import { useCanvasChromeStore } from "@/stores/use-canvas-chrome-store";
import { CANVAS_SIDE_PANEL_MOTION_MS } from "@/stores/use-canvas-side-panel-store";
import { useCanvasPreferencesStore } from "@/stores/use-canvas-preferences-store";
import { useGenerationTaskStore } from "@/stores/use-generation-task-store";
import { ConnectionCreateMenu, NodeCreateMenu, type PendingConnectionCreate } from "@/components/canvas/canvas-create-menus";
import {
    CanvasNodeType,
    type CanvasAssistantImage,
    type CanvasAssistantSession,
    type CanvasConnection,
    type CanvasNodeData,
    type CanvasNodeMetadata,
    type CanvasNodeTypeId,
    type ConnectionHandle,
    type ContextMenuState,
    type Position,
    type SelectionBox,
    type ViewportTransform,
} from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";

// Register built-in nodes in the shared registry once when the module loads.
registerBuiltinNodes();
// 预装等价节点（便利贴/全景，第二批泳道B）同步注册，防首帧添加菜单闪烁；已安装同名插件随后覆盖。
registerPreinstalledNodes();


type CanvasClipboard = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
};

type ConnectionDropTarget = {
    /** 优先级最高的合法落点；无合法落点时为 null。 */
    nodeId: string | null;
    isNearNode: boolean;
    /** 优先级最高且压过合法落点的非法候选（用于端口染色与松手时报具体原因）；没有时为 null。 */
    invalidNodeId: string | null;
    invalidReason: ConnectionRejectReason | null;
    invalidDetail: ConnectionRejectDetail | null;
};

type ConnectionReconnectParams = {
    connectionId: string;
    end: "from" | "to";
};

type CanvasHistoryEntry = Pick<CanvasClipboard, "nodes" | "connections"> & {
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    showNodeTitles: boolean;
    /** 成片序列时间线编辑（B1）：与项目数据同口径进历史快照，时间线操作可撤销。 */
    sequence?: SequenceEdits;
};

// Stable empty reference array prevents `... || []` from invalidating CanvasNode's React.memo on every render.
const EMPTY_REFERENCES: CanvasResourceReference[] = [];
const CONNECTION_HANDLE_HIT_RADIUS = 40;
const CONNECTION_NODE_HIT_PADDING = 32;


export default function CanvasPage() {
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        setMounted(true);
    }, []);

    if (!mounted) return <CanvasRefreshShell />;

    return <InfiniteCanvasPage />;
}

function measureFocusFrame(container: HTMLDivElement | null, nodeId: string) {
    if (!container) return {};
    const nodeRect = container.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`)?.getBoundingClientRect();
    const panelRect = container.querySelector<HTMLElement>(`[data-node-id="${nodeId}"] [data-node-panel]`)?.getBoundingClientRect();
    const toolbarRect = document.querySelector<HTMLElement>(`[data-node-toolbar="${nodeId}"]`)?.getBoundingClientRect();
    const below = nodeRect && panelRect ? panelRect.bottom - nodeRect.bottom : 0;
    const above = nodeRect && toolbarRect ? nodeRect.top - toolbarRect.top : 0;
    // 工具条已悬浮左侧竖排，底部不再遮挡节点面板，bottomInset 归零。
    return { above, below, bottomInset: 0 };
}

function InfiniteCanvasPage() {
    const { message, modal } = App.useApp();
    const { t, i18n } = useTranslation();
    // Subscribe to the registry version so plugin registration changes rerender the canvas.
    const nodeRegistryVersion = useNodeRegistryVersion((state) => state.version);
    const params = useParams<{ id: string }>();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const projectId = params.id || "";
    const localAgentConnected = useAgentStore((state) => state.connected);
    const localAgentActivity = useAgentStore((state) => state.activity);
    const localAgentEnabled = useAgentStore((state) => state.enabled);
    const fragmentBootstrap = useAgentStore((state) => state.fragmentBootstrap);
    const agentPanelOpen = useAgentStore((state) => state.panelOpen);
    // 本回合被 Agent 改过的节点：渲染短时 ring 高亮，每批刷新后 6 秒自动清除（单个定时器随集合变化重置）。
    const agentTouchedNodeIds = useAgentStore((state) => state.agentTouchedNodeIds);
    const agentTouchedNodeIdSet = useMemo(() => new Set(agentTouchedNodeIds), [agentTouchedNodeIds]);
    useEffect(() => {
        if (!agentTouchedNodeIds.length) return;
        const timer = setTimeout(() => useAgentStore.setState({ agentTouchedNodeIds: [] }), 6000);
        return () => clearTimeout(timer);
    }, [agentTouchedNodeIds]);
    // 面板互斥总线（批1）：Agent 开关也走总线，打开时关其他浮层/时间线（钉住豁免被关）。
    const toggleAgentPanel = useCanvasChromeStore((state) => state.toggleAgentPanel);
    const openAgentPanel = useCanvasChromeStore((state) => state.openAgentPanel);
    const agentPanelPinned = useAgentStore((state) => state.panelPinned);
    const sidePanelOpen = useCanvasSidePanelStore((state) => state.panelOpen);
    const chromeActivePanel = useCanvasChromeStore((state) => state.activePanel);
    const chromeTogglePanel = useCanvasChromeStore((state) => state.togglePanel);
    const chromeClosePanel = useCanvasChromeStore((state) => state.closePanel);
    const chromeTimelineOpen = useCanvasChromeStore((state) => state.timelineOpen);
    const chromeSetTimelineOpen = useCanvasChromeStore((state) => state.setTimelineOpen);
    const chromeToggleTimeline = useCanvasChromeStore((state) => state.toggleTimeline);
    const inspirationOpen = useCanvasChromeStore((state) => state.inspirationOpen);
    const openInspiration = useCanvasChromeStore((state) => state.openInspiration);
    const commandPaletteOpen = useCanvasChromeStore((state) => state.commandPaletteOpen);
    const toggleCommandPalette = useCanvasChromeStore((state) => state.toggleCommandPalette);
    const closeCommandPalette = useCanvasChromeStore((state) => state.closeCommandPalette);
    const openShortcuts = useCanvasChromeStore((state) => state.openShortcuts);
    const closeFloatingPanels = useCanvasChromeStore((state) => state.closeFloatingPanels);
    const dismissFloatingForLayoutOpen = useCanvasChromeStore((state) => state.dismissFloatingForLayoutOpen);
    const generationTasks = useGenerationTaskStore((state) => state.tasks);
    // Top-bar task badge mirrors the task panel's own pill counts: in-flight tasks plus
    // failed / submission-unknown tasks from the last hour (RECENT_WINDOW_MS in generation-task-panel).
    const taskBadge = useMemo(() => {
        const now = Date.now();
        let count = 0;
        for (const task of generationTasks) {
            if (task.status === "queued" || task.status === "running") count += 1;
            else if ((task.status === "failed" || task.status === "submission_unknown") && now - new Date(task.updatedAt).getTime() < 60 * 60 * 1000) count += 1;
        }
        return count;
    }, [generationTasks]);
    const containerRef = useRef<HTMLDivElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const uploadTargetRef = useRef<{ nodeId?: string; position?: Position } | null>(null);
    // 空图片节点「素材库」入口（UI 换新泳道 B）：选中的图片填入该节点而非新建；关弹窗即清。
    const assetTargetRef = useRef<string | null>(null);
    const clipboardRef = useRef<CanvasClipboard | null>(null);
    const historyRef = useRef<{ past: CanvasHistoryEntry[]; future: CanvasHistoryEntry[] }>({ past: [], future: [] });
    const lastHistoryRef = useRef<CanvasHistoryEntry | null>(null);
    const historyCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const viewportSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const applyingHistoryRef = useRef(false);
    const historyPausedRef = useRef(false);
    const rafRef = useRef<number | null>(null);
    const nodeDraggingRef = useRef(false);
    const dragRef = useRef<{
        isDraggingNode: boolean;
        hasMoved: boolean;
        startX: number;
        startY: number;
        // Keyed by node id so drag frames look positions up in O(1) instead of scanning the array per node.
        initialSelectedNodes: Map<string, { x: number; y: number }>;
        movedIds: Set<string>;
        altKey: boolean;
        /** Alt 按下起拖：真正拖动后才复制选区并改拖副本（Alt 单击不复制）。 */
        altDuplicate: boolean;
        altDuplicated: boolean;
    }>({
        isDraggingNode: false,
        hasMoved: false,
        startX: 0,
        startY: 0,
        initialSelectedNodes: new Map(),
        movedIds: new Set(),
        altKey: false,
        altDuplicate: false,
        altDuplicated: false,
    });
    // 拖动预览：拖动中只更新这份轻量偏移状态驱动渲染层（renderNodes），nodes 正式状态只在松手时提交一次。
    const [dragPreview, setDragPreview] = useState<{ dx: number; dy: number } | null>(null);
    // 拖拽对齐吸附辅助线（ComfyReel #7）：拖动中与邻近节点边/中心吸附时显示，松手清除。
    const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
    // rAF 里算好的预览数组缓存：渲染层优先用它（按 nodes 引用命中），避免同一帧重复全量 map。
    const dragPreviewCacheRef = useRef<{ base: CanvasNodeData[]; nodes: CanvasNodeData[]; dx: number; dy: number } | null>(null);

    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const addAsset = useAssetStore((state) => state.addAsset);
    const cleanupAssetImages = useAssetStore((state) => state.cleanupImages);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const saveError = useCanvasStore((state) => state.saveError);
    const saveConflict = useCanvasStore((state) => state.saveConflict);
    const resolveSaveConflict = useCanvasStore((state) => state.resolveSaveConflict);
    const createProject = useCanvasStore((state) => state.createProject);
    const openProject = useCanvasStore((state) => state.openProject);
    const updateProject = useCanvasStore((state) => state.updateProject);
    const renameProject = useCanvasStore((state) => state.renameProject);
    const deleteProjects = useCanvasStore((state) => state.deleteProjects);
    const currentProject = useCanvasStore((state) => state.projects.find((project) => project.id === projectId));
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [nodes, setNodes] = useState<CanvasNodeData[]>([]);
    const [connections, setConnections] = useState<CanvasConnection[]>([]);
    const [chatSessions, setChatSessions] = useState<CanvasAssistantSession[]>([]);
    const [activeChatId, setActiveChatId] = useState<string | null>(null);
    const [viewport, setViewport] = useState<ViewportTransform>({ x: 0, y: 0, k: 1 });
    const [canvasTool, setCanvasTool] = useState<"select" | "pan">(() => useCanvasPreferencesStore.getState().defaultCanvasTool);
    const [size, setSize] = useState({ width: 1200, height: 720 });
    const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
    const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [connectingParams, setConnectingParams] = useState<ConnectionHandle | null>(null);
    // 拖加号连整个选区（#17）：拖拽中记选区快照，松手时逐节点过连线准入。
    const [selectionConnectIds, setSelectionConnectIds] = useState<Set<string> | null>(null);
    const selectionConnectIdsRef = useRef<Set<string> | null>(null);
    const [connectionTargetNodeId, setConnectionTargetNodeId] = useState<string | null>(null);
    const [connectionInvalidTarget, setConnectionInvalidTarget] = useState<{ nodeId: string; reason: ConnectionRejectReason } | null>(null);
    const [reconnectParams, setReconnectParams] = useState<ConnectionReconnectParams | null>(null);
    const [pendingConnectionCreate, setPendingConnectionCreate] = useState<PendingConnectionCreate | null>(null);
    const [mouseWorld, setMouseWorld] = useState<Position>({ x: 0, y: 0 });
    const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const [groupRunProgress, setGroupRunProgress] = useState<GroupRunProgressState | null>(null);
    const groupRunStopRef = useRef(false);
    const [videoEditChainSourceId, setVideoEditChainSourceId] = useState<string | null>(null);
    // 画布壳浮层（第二批泳道A）：空白右键菜单、连线右键菜单、点端口连线菜单、节点搜索、键盘连线模式。
    const [blankMenu, setBlankMenu] = useState<{ x: number; y: number; world: Position } | null>(null);
    const [connectionMenu, setConnectionMenu] = useState<{ x: number; y: number; connectionId: string } | null>(null);
    const [portMenu, setPortMenu] = useState<{ x: number; y: number; handle: ConnectionHandle } | null>(null);
    const [nodeSearchOpen, setNodeSearchOpen] = useState(false);
    const [nodeSearchQuery, setNodeSearchQuery] = useState("");
    const [commandQuery, setCommandQuery] = useState("");
    const [keyboardConnectNodeId, setKeyboardConnectNodeId] = useState<string | null>(null);
    // 端口按下记录：区分「单击端口弹菜单」与「拖线」；鼠标世界坐标供 Tab 新建落点。
    const connectStartRef = useRef<{ x: number; y: number; at: number; handle: ConnectionHandle } | null>(null);
    const lastMouseWorldRef = useRef<Position | null>(null);
    const spacePanRef = useRef<{ held: boolean; panning: { startX: number; startY: number; viewportX: number; viewportY: number } | null }>({ held: false, panning: null });
    const [nodeCreatePosition, setNodeCreatePosition] = useState<Position | null>(null);
    const [runningNodeId, setRunningNodeId] = useState<string | null>(null);
    // 小地图显隐没有持久化偏好：用户未手动动过开关时按阈值自动显示；一旦手动开/关，本次会话内以手动为准（手动关掉后不再自动弹）。
    const [miniMapManualOpen, setMiniMapManualOpen] = useState<boolean | null>(null);
    const isMiniMapOpen = miniMapManualOpen ?? shouldAutoShowMinimap(nodes.length, viewport.k);
    // LOD 档位（N4）：只随节点数与缩放变化（带滞回的纯函数判定），拖动/平移不改变这两者、不会抖档。
    const [lodTier, setLodTier] = useState<CanvasLodTier>("full");
    useEffect(() => {
        setLodTier((current) => resolveCanvasLodTier(nodes.length, viewport.k, current));
    }, [nodes.length, viewport.k]);
    const [backgroundMode, setBackgroundMode] = useState<CanvasBackgroundMode>("lines");
    const [showImageInfo, setShowImageInfo] = useState(false);
    // 节点标题常显开关（N5）：与 showImageInfo 同口径按项目持久化，默认关（维持悬停显示）。
    const [showNodeTitles, setShowNodeTitles] = useState(false);
    // 成片序列时间线编辑（B1）：与 showNodeTitles 同口径按项目持久化并进历史快照，undefined = 未编辑。
    const [sequence, setSequence] = useState<SequenceEdits | undefined>(undefined);
    // C3 已确认交接的交付基线（按分镜表索引）：随项目持久化，不进历史快照（交接确认不可撤销回滚）。
    const [deliveryBaselines, setDeliveryBaselines] = useState<Record<string, DeliveryManifest> | undefined>(undefined);
    const [sequenceEditorNodeId, setSequenceEditorNodeId] = useState<string | null>(null);
    const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const [projectLoaded, setProjectLoaded] = useState(false);
    const [toolbarNodeId, setToolbarNodeId] = useState<string | null>(null);
    const [nodeImageSettingsOpen, setNodeImageSettingsOpen] = useState(false);
    const [dialogNodeId, setDialogNodeId] = useState<string | null>(null);
    const [infoNodeId, setInfoNodeId] = useState<string | null>(null);
    const [pluginManagerOpen, setPluginManagerOpen] = useState(false);
    const [customActionsOpen, setCustomActionsOpen] = useState(false);
    const [cropNodeId, setCropNodeId] = useState<string | null>(null);
    const [videoCropNodeId, setVideoCropNodeId] = useState<string | null>(null);
    const [videoSplit, setVideoSplit] = useState<{ nodeId: string; mode: VideoSplitMode } | null>(null);
    const [maskEditNodeId, setMaskEditNodeId] = useState<string | null>(null);
    const [maskEditPurpose, setMaskEditPurpose] = useState<"edit" | "erase">("edit");
    const [outpaintNodeId, setOutpaintNodeId] = useState<string | null>(null);
    const [splitNodeId, setSplitNodeId] = useState<string | null>(null);
    const [upscaleNodeId, setUpscaleNodeId] = useState<string | null>(null);
    const [superResolveNodeId, setSuperResolveNodeId] = useState<string | null>(null);
    const [angleNodeId, setAngleNodeId] = useState<string | null>(null);
    const [focusDialog, setFocusDialog] = useState<{ nodeId: string; mode: FocusDialogMode } | null>(null);
    const [annotateNodeId, setAnnotateNodeId] = useState<string | null>(null);
    const [transformNodeId, setTransformNodeId] = useState<string | null>(null);
    const [presetNodeId, setPresetNodeId] = useState<string | null>(null);
    const [soundtrackNodeId, setSoundtrackNodeId] = useState<string | null>(null);
    const [groupToolsNodeId, setGroupToolsNodeId] = useState<string | null>(null);
    // 空状态直达动作的选图拦截：进入参考选择模式后，点选已有图片不走普通连线，
    // 按动作语义消费（高清=复制进本节点再打开放大；反推=复用本文本节点组装反推配置）。
    const [emptyActionPicker, setEmptyActionPicker] = useState<{ nodeId: string; action: "upscale" | "reversePrompt" } | null>(null);
    const importTextTargetRef = useRef<string | null>(null);
    const importTextInputRef = useRef<HTMLInputElement | null>(null);
    const copyText = useCopyText();
    const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
    const [hoverPreviewNodeId, setHoverPreviewNodeId] = useState<string | null>(null);
    const [previewImageId, setPreviewImageId] = useState<string | null>(null);
    const [titleEditing, setTitleEditing] = useState(false);
    const [titleDraft, setTitleDraft] = useState("");
    const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
    const [expandedBatchNodeIds, setExpandedBatchNodeIds] = useState<Set<string>>(new Set());
    const [isNodeDragging, setIsNodeDragging] = useState(false);
    const [isNodeResizing, setIsNodeResizing] = useState(false);
    const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null);
    const [referencePickerNodeId, setReferencePickerNodeId] = useState<string | null>(null);

    const nodesRef = useRef(nodes);
    const connectionsRef = useRef(connections);
    const selectedNodeIdsRef = useRef(selectedNodeIds);
    const viewportRef = useRef(viewport);
    const sequenceRef = useRef(sequence);
    const focusAnimRef = useRef<number | null>(null);
    const generateNodeRef = useRef<((nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => Promise<void>) | null>(null);
    const connectingParamsRef = useRef(connectingParams);
    const connectionTargetNodeIdRef = useRef(connectionTargetNodeId);
    const reconnectParamsRef = useRef(reconnectParams);
    const selectionBoxRef = useRef(selectionBox);
    const pendingConnectionCreateRef = useRef(pendingConnectionCreate);

    const createHistoryEntry = useCallback(
        (): CanvasHistoryEntry => ({
            nodes: nodesRef.current,
            connections: connectionsRef.current,
            chatSessions,
            activeChatId,
            backgroundMode,
            showImageInfo,
            showNodeTitles,
            sequence,
        }),
        [activeChatId, backgroundMode, chatSessions, sequence, showImageInfo, showNodeTitles],
    );

    const cleanupCanvasFiles = useCallback(
        (extra?: unknown) => {
            cleanupAssetImages({ extra, history: historyRef.current, lastHistory: lastHistoryRef.current });
        },
        [cleanupAssetImages],
    );

    const { startGenerationRequest, finishGenerationRequest, pollVideoNodeTask, confirmStopGeneration, handleGenerateNode, handleRetryNode } = useGenerationDispatch({
        projectId,
        nodesRef,
        connectionsRef,
        effectiveConfig,
        isAiConfigReady,
        openConfigDialog,
        setNodes,
        setConnections,
        setRunningNodeId,
        setDialogNodeId,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setExpandedBatchNodeIds,
        generateNodeRef,
    });

    useEffect(() => {
        if (!hydrated) return;
        setProjectLoaded(false);
        const project = openProject(projectId);
        if (!project) {
            navigate("/canvas", { replace: true });
            return;
        }

        const restore = async () => {
            // restore 消毒兜底：store rehydrate 已消毒一遍，这里再过一遍防会话内替换进来的坏数据进渲染层。
            const cleanProject = sanitizeProjectData(project).project;
            const restoredNodes = await hydrateCanvasImages(resetInterruptedGeneration(cleanProject.nodes || []));
            const restoredSessions = await hydrateAssistantImages(project.chatSessions || []);
            setNodes(restoredNodes);
            setConnections(cleanProject.connections || []);
            setChatSessions(restoredSessions);
            setActiveChatId(project.activeChatId || null);
            setBackgroundMode(project.backgroundMode);
            setShowImageInfo(project.showImageInfo || false);
            setShowNodeTitles(project.showNodeTitles || false);
            const restoredSequence = sanitizeSequenceEdits(project.sequence);
            setSequence(restoredSequence);
            setDeliveryBaselines(sanitizeDeliveryBaselines(project.deliveryBaselines));
            setViewport(project.viewport);
            historyRef.current = { past: [], future: [] };
            if (historyCommitTimerRef.current) {
                clearTimeout(historyCommitTimerRef.current);
                historyCommitTimerRef.current = null;
            }
            lastHistoryRef.current = {
                nodes: restoredNodes,
                connections: cleanProject.connections || [],
                chatSessions: restoredSessions,
                activeChatId: project.activeChatId || null,
                backgroundMode: project.backgroundMode,
                showImageInfo: project.showImageInfo || false,
                showNodeTitles: project.showNodeTitles || false,
                sequence: restoredSequence,
            };
            setHistoryState({ canUndo: false, canRedo: false });
            setProjectLoaded(true);
            // 打开项目时自动存档一份版本快照（与最新快照内容一致时库内自动去重，不占额；失败不拦打开，面板里会显形）。
            void createProjectSnapshot(project, { kind: "auto" }).catch(() => undefined);
        };
        void restore();
    }, [hydrated, navigate, openProject, projectId]);

    // 领养扫描的补跑触发口径：项目打开时跑一次；之后任一渠道的地址/密钥/模型名单实际变化时再补跑一次
    // （字符串签名只随这些内容变，不随配置对象身份抖动）。已在轮询或已完成的节点会被 pollVideoNodeTask
    // 的守卫跳过，补跑不会造成重复轮询；配置从未就绪变就绪时，先前静默跳过的节点在这里被重新领养。
    const channelReadinessSignature = useMemo(
        () => effectiveConfig.channels.map((channel) => `${channel.id}:${channel.baseUrl.trim() ? 1 : 0}:${channel.apiKey.trim() ? 1 : 0}:${channel.models.map((model) => model.name).join(",")}`).join("|"),
        [effectiveConfig.channels],
    );
    useEffect(() => {
        if (!projectLoaded) return;
        // B2：按候选恢复计划只续查已受理槽位（备槽亦可），未提交不重发、待核实保留。
        const recoveryNodes = nodesRef.current;
        planVideoRecovery(recoveryNodes, useGenerationTaskStore.getState().tasks, { projectId })
            .filter((entry) => entry.action === "poll")
            .forEach((entry) => {
                const node = recoveryNodes.find((item) => item.id === entry.nodeId);
                if (node) void pollVideoNodeTask(node, true, entry);
            });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [projectLoaded, channelReadinessSignature]);

    useEffect(() => {
        if (!projectLoaded || !["new", "recent", "choose"].includes(searchParams.get("mode") || "")) return;
        if (!searchParams.has("agentUrl") && !localAgentEnabled && !fragmentBootstrap) openAgentPanel();
    }, [fragmentBootstrap, localAgentEnabled, openAgentPanel, projectLoaded, searchParams]);

    // Chrome shortcuts: Ctrl/Cmd+J toggles the Agent dock (TapNow convention);
    // Ctrl/Cmd+K toggles the command palette (even while typing, except inside
    // antd modal/popover/dropdown layers which own the keyboard);
    // Esc closes exactly the top floating panel (mutex bus), never while typing
    // or inside a modal — those layers handle their own Esc first.
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "j") {
                event.preventDefault();
                toggleAgentPanel();
            } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
                if (target?.closest(".ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown")) return;
                event.preventDefault();
                toggleCommandPalette();
            }
        };
        const onEscapeCapture = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            const target = event.target instanceof Element ? event.target : null;
            if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) return;
            if (target?.closest("[contenteditable='true'],.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown")) return;
            if (referencePickerNodeId) return;
            if (useCanvasChromeStore.getState().shortcutsOpen) return;
            if (nodeSearchOpen) {
                event.preventDefault();
                event.stopPropagation();
                setNodeSearchOpen(false);
                return;
            }
            if (useCanvasChromeStore.getState().closeTopFloatingPanel()) {
                event.preventDefault();
                event.stopPropagation();
            }
        };
        window.addEventListener("keydown", onKey);
        window.addEventListener("keydown", onEscapeCapture, true);
        return () => {
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("keydown", onEscapeCapture, true);
        };
    }, [toggleAgentPanel, toggleCommandPalette, nodeSearchOpen, referencePickerNodeId]);

    // 布局层展开收浮层（批1互斥）：侧栏展开、Agent 打开（含主体库等旁路直开）
    // 或 Agent 钉住时，收起其他浮层；Agent 钉住/侧栏本身永不被浮层关闭。
    const prevSidePanelOpenRef = useRef(sidePanelOpen);
    useEffect(() => {
        if (sidePanelOpen && !prevSidePanelOpenRef.current) dismissFloatingForLayoutOpen();
        prevSidePanelOpenRef.current = sidePanelOpen;
    }, [sidePanelOpen, dismissFloatingForLayoutOpen]);
    const prevAgentPanelOpenRef = useRef(agentPanelOpen);
    const prevAgentPinnedRef = useRef(agentPanelPinned);
    useEffect(() => {
        const agentOpened = agentPanelOpen && !prevAgentPanelOpenRef.current;
        const agentPinnedNow = agentPanelOpen && agentPanelPinned && !prevAgentPinnedRef.current;
        if (agentOpened || agentPinnedNow) {
            dismissFloatingForLayoutOpen();
            if (agentOpened && !agentPanelPinned) chromeSetTimelineOpen(false);
        }
        prevAgentPanelOpenRef.current = agentPanelOpen;
        prevAgentPinnedRef.current = agentPanelPinned;
    }, [agentPanelOpen, agentPanelPinned, dismissFloatingForLayoutOpen, chromeSetTimelineOpen]);

    // 命令面板每次打开清空查询；任一浮层打开时节点搜索让位（同为顶部浮层，不叠放）。
    useEffect(() => {
        if (commandPaletteOpen) setCommandQuery("");
    }, [commandPaletteOpen]);
    useEffect(() => {
        if (commandPaletteOpen || inspirationOpen || chromeActivePanel || agentPanelOpen) setNodeSearchOpen(false);
    }, [commandPaletteOpen, inspirationOpen, chromeActivePanel, agentPanelOpen]);

    useEffect(() => {
        if (!projectLoaded || applyingHistoryRef.current || historyPausedRef.current) return;
        const next = createHistoryEntry();
        const previous = lastHistoryRef.current;
        if (
            previous?.nodes === next.nodes &&
            previous.connections === next.connections &&
            previous.chatSessions === next.chatSessions &&
            previous.activeChatId === next.activeChatId &&
            previous.backgroundMode === next.backgroundMode &&
            previous.showImageInfo === next.showImageInfo &&
            previous.showNodeTitles === next.showNodeTitles &&
            previous.sequence === next.sequence
        )
            return;

        if (historyCommitTimerRef.current) clearTimeout(historyCommitTimerRef.current);
        historyCommitTimerRef.current = setTimeout(() => {
            const current = createHistoryEntry();
            const last = lastHistoryRef.current;
            if (!last) return;
            historyRef.current.past = [...historyRef.current.past.slice(-49), last];
            historyRef.current.future = [];
            setHistoryState({ canUndo: true, canRedo: false });
            lastHistoryRef.current = current;
            historyCommitTimerRef.current = null;
        }, 180);

        return () => {
            if (historyCommitTimerRef.current) {
                clearTimeout(historyCommitTimerRef.current);
                historyCommitTimerRef.current = null;
            }
        };
    }, [activeChatId, backgroundMode, chatSessions, connections, createHistoryEntry, nodes, projectLoaded, sequence, showImageInfo, showNodeTitles]);

    useEffect(() => {
        if (!projectLoaded || historyPausedRef.current) return;
        updateProject(projectId, { nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo, showNodeTitles, sequence, deliveryBaselines });
    }, [activeChatId, backgroundMode, chatSessions, connections, deliveryBaselines, nodes, projectId, projectLoaded, sequence, showImageInfo, showNodeTitles, updateProject]);

    useEffect(() => {
        if (!dialogNodeId) setNodeImageSettingsOpen(false);
    }, [dialogNodeId]);

    useEffect(() => {
        if (!projectLoaded) return;
        if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current);
        viewportSaveTimerRef.current = setTimeout(() => {
            updateProject(projectId, { viewport: viewportRef.current });
            viewportSaveTimerRef.current = null;
        }, 500);
        return () => {
            if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current);
        };
    }, [projectId, projectLoaded, updateProject, viewport]);

    useLayoutEffect(() => {
        nodesRef.current = nodes;
        connectionsRef.current = connections;
        selectedNodeIdsRef.current = selectedNodeIds;
        viewportRef.current = viewport;
        sequenceRef.current = sequence;
        connectingParamsRef.current = connectingParams;
        connectionTargetNodeIdRef.current = connectionTargetNodeId;
        pendingConnectionCreateRef.current = pendingConnectionCreate;
    }, [nodes, connections, selectedNodeIds, viewport, sequence, connectingParams, connectionTargetNodeId, pendingConnectionCreate]);

    useLayoutEffect(() => {
        selectionBoxRef.current = selectionBox;
    }, [selectionBox]);

    // 文本节点自适应尺寸的统一收敛口（泳道 D）：尺寸由标题+正文派生，凡是改了节点数据
    // 的路径（双击编辑、Agent 改文本、导入、版本翻页、字号、撤销重做、项目载入）都在
    // 绘制前对齐一次，连线端点/连接点/下方编辑面板都读同一份 node.width/height 随之同步。
    // 只测身份变化过的节点、无变化不 setNodes，不触发整画布重渲染；手动尺寸
    // （metadata.textAutoSize=false）不接管。分组内成员变尺寸时分组框同批重算。
    const textAutoSizePrevRef = useRef<CanvasNodeData[]>([]);
    useLayoutEffect(() => {
        const previous = textAutoSizePrevRef.current;
        textAutoSizePrevRef.current = nodes;
        const fitted = applyTextAutoSizes(nodes, previous);
        if (fitted !== nodes) setNodes(fitGroupFrames(fitted));
    }, [nodes]);

    useEffect(() => {
        if (!projectLoaded) return;
        const el = containerRef.current;
        if (!el) return;

        // 视图稳定性（#18）：抽屉开合会移动容器左缘、把画布整体挤走；按原点位移反向补偿
        // viewport，世界点在屏幕上不动。首帧只记基准（项目载入的 viewport 已是保存值，不补偿）。
        // 载入后的侧栏挂载动画（宽 0→面板宽）同样移动容器左缘，但那不是抽屉开合：动画期间
        // 只更新基准不补偿，否则每次打开项目 viewport 都被左移一个面板宽并落盘、逐次漂移。
        let prevOrigin: { left: number; top: number } | null = null;
        const settleUntil = performance.now() + CANVAS_SIDE_PANEL_MOTION_MS + 150;
        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            setSize({ width: rect.width, height: rect.height });
            const origin = { left: rect.left, top: rect.top };
            if (prevOrigin && performance.now() >= settleUntil) {
                const compensated = viewportForContainerOriginChange(viewportRef.current, prevOrigin, origin);
                if (compensated !== viewportRef.current) {
                    viewportRef.current = compensated;
                    setViewport(compensated);
                }
            }
            prevOrigin = origin;
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(el);
        return () => resizeObserver.disconnect();
    }, [projectLoaded]);

    const screenToCanvas = useCallback((clientX: number, clientY: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        const currentViewport = viewportRef.current;
        const localX = clientX - (rect?.left || 0);
        const localY = clientY - (rect?.top || 0);

        return {
            x: (localX - currentViewport.x) / currentViewport.k,
            y: (localY - currentViewport.y) / currentViewport.k,
        };
    }, []);

    const getCanvasCenter = useCallback(() => {
        const rect = containerRef.current?.getBoundingClientRect();
        return screenToCanvas((rect?.left || 0) + (rect?.width || size.width) / 2, (rect?.top || 0) + (rect?.height || size.height) / 2);
    }, [screenToCanvas, size.height, size.width]);

    const setConnecting = useCallback((next: ConnectionHandle | null) => {
        connectingParamsRef.current = next;
        setConnectingParams(next);
        if (!next) {
            setKeyboardConnectNodeId(null);
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
            setConnectionInvalidTarget(null);
        }
    }, []);

    const setReconnect = useCallback((next: ConnectionReconnectParams | null) => {
        reconnectParamsRef.current = next;
        setReconnectParams(next);
        if (!next) {
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
            setConnectionInvalidTarget(null);
        }
    }, []);

    // 拖线悬停在非法候选上时，光标给出禁止语义；环与线本身的染色在 SVG 层（canvas-connections）。
    useEffect(() => {
        const container = containerRef.current;
        if (container) container.style.cursor = connectionInvalidTarget ? "not-allowed" : "";
    }, [connectionInvalidTarget]);

    const warnConnectionReason = useCallback(
        (reason: ConnectionRejectReason, detail?: ConnectionRejectDetail | null) => {
            const key =
                detail === "style_target"
                    ? "canvas.projectPage.connection.styleTarget"
                    : detail === "style_input"
                      ? "canvas.projectPage.connection.styleInput"
                      : detail === "video_writing"
                        ? "canvas.projectPage.connection.videoWriting"
                        : detail === "sequence_source"
                          ? "canvas.projectPage.connection.sequenceSource"
                          : detail === "sequence_input"
                            ? "canvas.projectPage.connection.sequenceInput"
                        :
                reason === "config_to_config"
                    ? "canvas.projectPage.configConnection"
                    : reason === "node_not_found"
                      ? "canvas.projectPage.connection.nodeNotFound"
                      : reason === "self_loop"
                        ? "canvas.projectPage.connection.selfLoop"
                        : reason === "target_group"
                          ? "canvas.projectPage.connection.targetGroup"
                          : reason === "duplicate"
                            ? "canvas.projectPage.connection.duplicate"
                            : reason === "kind_not_accepted"
                              ? "canvas.projectPage.connection.kindNotAccepted"
                              : "canvas.projectPage.connection.cycle";
            message.warning(t(key));
        },
        [message, t],
    );

    const warnConnectionRejected = useCallback(
        (validation: Extract<ConnectionValidation, { ok: false }>) => warnConnectionReason(validation.reason, validation.detail),
        [warnConnectionReason],
    );

    const keepNodeToolbar = useCallback(
        (nodeId: string) => {
            if (nodeDraggingRef.current || nodeImageSettingsOpen || !selectedNodeIdsRef.current.has(nodeId)) return;
            setToolbarNodeId(nodeId);
        },
        [nodeImageSettingsOpen],
    );

    const hideNodeToolbar = useCallback(() => {}, []);

    const connectNodes = useCallback(
        (current: ConnectionHandle, targetNodeId: string) => {
            if (current.nodeId === targetNodeId) return;

            const pair = resolveConnectionPair(current.nodeId, targetNodeId, nodesRef.current, current.handleType);
            if (!pair) {
                message.warning(t("canvas.projectPage.connection.nodeNotFound"));
                return;
            }
            // 与 ops 的 connect_nodes 共用同一份准入（validateConnection），重复边也在其中判定，不再单独查 exists。
            const validation = validateConnection(pair.fromNodeId, pair.toNodeId, nodesRef.current, connectionsRef.current);
            if (!validation.ok) {
                warnConnectionRejected(validation);
                return;
            }
            setConnections((prev) => [...prev, { id: `conn-${Date.now()}`, fromNodeId: validation.fromNodeId, toNodeId: validation.toNodeId }]);
            setContextMenu(null);
        },
        [message, t, warnConnectionRejected],
    );

    const createConnectedNode = useCallback(
        (type: CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.Config | CanvasNodeType.Video | CanvasNodeType.Audio | CanvasNodeType.Character | CanvasNodeType.Style, pending: PendingConnectionCreate) => {
            const metadata = type === CanvasNodeType.Config ? { model: effectiveConfig.imageModel || effectiveConfig.model, size: effectiveConfig.size, count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count) } : undefined;
            const newNode = createCanvasNode(type, pending.position, metadata);
            const connection = normalizeConnection(pending.connection.nodeId, newNode.id, [...nodesRef.current, newNode], pending.connection.handleType);
            if (!connection) {
                message.warning(t("canvas.projectPage.configConnection"));
                return;
            }
            setNodes((prev) => [...prev, newNode]);
            setConnections((prev) => [...prev, { id: nanoid(), ...connection }]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            if (type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio) setDialogNodeId(newNode.id);
            setPendingConnectionCreate(null);
            setConnecting(null);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, message, setConnecting, t],
    );

    const cancelPendingConnectionCreate = useCallback(() => {
        setPendingConnectionCreate(null);
        setConnecting(null);
    }, [setConnecting]);

    const getConnectionDropTarget = useCallback(
        (clientX: number, clientY: number, current: ConnectionHandle, excludeConnectionId?: string): ConnectionDropTarget => {
            const world = screenToCanvas(clientX, clientY);
            const scale = Math.max(viewportRef.current.k, 0.05);
            const padding = CONNECTION_NODE_HIT_PADDING / scale;
            const handleRadius = CONNECTION_HANDLE_HIT_RADIUS / scale;
            let isNearNode = false;
            let bestValid: { nodeId: string; priority: number } | null = null;
            let bestInvalid: { nodeId: string; priority: number; reason: ConnectionRejectReason; detail?: ConnectionRejectDetail } | null = null;

            for (const node of [...nodesRef.current].reverse()) {
                const anchor = getConnectionTargetAnchor(node, current);
                const dx = world.x - anchor.x;
                const dy = world.y - anchor.y;
                const hitsHandle = dx * dx + dy * dy <= handleRadius * handleRadius;
                const hitsInside = world.x >= node.position.x && world.x <= node.position.x + node.width && world.y >= node.position.y && world.y <= node.position.y + node.height;
                const hitsExpanded = world.x >= node.position.x - padding && world.x <= node.position.x + node.width + padding && world.y >= node.position.y - padding && world.y <= node.position.y + node.height + padding;

                if (!hitsHandle && !hitsInside && !hitsExpanded) continue;
                isNearNode = true;
                if (node.id === current.nodeId) continue;

                // 每个几何命中候选都跑完整准入：合法的参与落点竞争，非法的记下来源供端口染色与松手报错。
                const pair = resolveConnectionPair(current.nodeId, node.id, nodesRef.current, current.handleType);
                if (!pair) continue;
                const validation = validateConnection(pair.fromNodeId, pair.toNodeId, nodesRef.current, connectionsRef.current, { excludeConnectionId });
                const priority = hitsInside ? 0 : hitsHandle ? 1 : 2;
                if (validation.ok) {
                    if (!bestValid || priority < bestValid.priority) bestValid = { nodeId: node.id, priority };
                } else if (!bestInvalid || priority < bestInvalid.priority) {
                    bestInvalid = { nodeId: node.id, priority, reason: validation.reason, detail: validation.detail };
                }
            }

            // 非法候选只有在压过合法落点（优先级更高）或根本没有合法落点时才作为反馈目标，避免挡住身后可连的节点。
            const showInvalid = bestInvalid && (!bestValid || bestInvalid.priority < bestValid.priority) ? bestInvalid : null;
            return { nodeId: bestValid?.nodeId ?? null, isNearNode, invalidNodeId: showInvalid?.nodeId ?? null, invalidReason: showInvalid?.reason ?? null, invalidDetail: showInvalid?.detail ?? null };
        },
        [screenToCanvas],
    );

    // 重连拖拽的固定端：拖 to 端时固定 from 节点（等价于从它的 source 端口出发拖线），拖 from 端时反之。
    const getReconnectHandle = useCallback((params: ConnectionReconnectParams): ConnectionHandle | null => {
        const connection = connectionsRef.current.find((conn) => conn.id === params.connectionId);
        if (!connection) return null;
        return params.end === "to" ? { nodeId: connection.fromNodeId, handleType: "source" } : { nodeId: connection.toNodeId, handleType: "target" };
    }, []);

    const viewBounds = useMemo(() => {
        const padding = 280;
        const rect = containerRef.current?.getBoundingClientRect();
        const width = rect?.width || size.width;
        const height = rect?.height || size.height;
        const left = -viewport.x / viewport.k - padding;
        const top = -viewport.y / viewport.k - padding;
        return { left, top, right: left + width / viewport.k + padding * 2, bottom: top + height / viewport.k + padding * 2 };
        // Bounds depend only on viewport + container size (kept fresh by the ResizeObserver behind `size`),
        // never on nodes: node drags and other node changes must not recompute the culling bounds.
    }, [size.height, size.width, viewport.k, viewport.x, viewport.y]);

    // 拖动中的渲染位置：被拖节点是偏移副本、其余节点保持原引用；nodes 正式状态不动，
    // 所以节点组件靠 memo 跳过未拖节点，连线几何从同一份渲染位置推导、拖动中实时跟随，松手提交后位置一致无跳变。
    const renderNodes = useMemo(() => {
        if (!dragPreview) return nodes;
        const cache = dragPreviewCacheRef.current;
        if (cache && cache.base === nodes) return cache.nodes;
        return applyDragOffset(nodes, dragRef.current.initialSelectedNodes, dragPreview.dx, dragPreview.dy);
    }, [nodes, dragPreview]);

    const visibleNodes = useMemo(
        () => renderNodes.filter((node) => node.position.x + node.width > viewBounds.left && node.position.x < viewBounds.right && node.position.y + node.height > viewBounds.top && node.position.y < viewBounds.bottom),
        [renderNodes, viewBounds],
    );

    const nodeById = useMemo(() => new Map(renderNodes.map((node) => [node.id, node])), [renderNodes]);

    // 输入过期集合（N5）：带指纹的结果节点按其 owner 的当前输入重算比对，过期者面上出徽标。
    // 只在 nodes/connections/配置变化时重算（拖动走 dragPreview、不动 nodes），不进逐帧渲染路径。
    const staleInputNodeIds = useMemo(() => {
        const stale = new Set<string>();
        for (const node of nodes) {
            if (node.metadata?.inputFingerprint && isInputStale(node, nodes, connections, effectiveConfig, buildNodeGenerationContext)) stale.add(node.id);
        }
        return stale;
    }, [nodes, connections, effectiveConfig]);

    // Connections are culled like nodes; a cubic curve stays inside its control-point hull, so endpoint bounds widened by the curvature is a safe test.
    const visibleConnections = useMemo(
        () =>
            connections.flatMap((connection) => {
                const from = nodeById.get(connection.fromNodeId);
                const to = nodeById.get(connection.toNodeId);
                if (!from || !to) return [];
                const startX = from.position.x + from.width;
                const startY = from.position.y + from.height / 2;
                const endX = to.position.x;
                const endY = to.position.y + to.height / 2;
                const curvature = Math.max(Math.abs(endX - startX) * 0.5, 50);
                const inView =
                    Math.max(startX + curvature, endX) > viewBounds.left && Math.min(startX, endX - curvature) < viewBounds.right && Math.max(startY, endY) > viewBounds.top && Math.min(startY, endY) < viewBounds.bottom;
                return inView ? [{ connection, from, to }] : [];
            }),
        [connections, nodeById, viewBounds],
    );
    // 重连拖拽的固定端 handle（渲染拖拽线用；状态机里走 getReconnectHandle，两处口径一致）。
    const reconnectConnection = reconnectParams ? connections.find((connection) => connection.id === reconnectParams.connectionId) : undefined;
    // 记忆化：拖线分类 useMemo 以 dragHandle 为依赖，内联新建对象会让分类在拖拽每帧重算。
    const reconnectHandle: ConnectionHandle | null = useMemo(
        () =>
            reconnectConnection && reconnectParams
                ? reconnectParams.end === "to"
                    ? { nodeId: reconnectConnection.fromNodeId, handleType: "source" as const }
                    : { nodeId: reconnectConnection.toNodeId, handleType: "target" as const }
                : null,
        [reconnectConnection, reconnectParams],
    );
    // 拖线/重连共用的端口环锚点：优先非法候选（红环），否则合法落点（激活色环）。
    const dragHandle = connectingParams || reconnectHandle;
    const dragFeedbackNodeId = connectionInvalidTarget?.nodeId ?? connectionTargetNodeId;
    const dragFeedbackNode = dragFeedbackNodeId ? nodeById.get(dragFeedbackNodeId) : undefined;
    const dragFeedbackAnchor = dragFeedbackNode && dragHandle ? getConnectionTargetAnchor(dragFeedbackNode, dragHandle) : null;
    // 拖线期全局可连/被阻分类（#13）：拖线一开始全节点显形，不等悬停；判定与落点共用同一准入。
    const connectionDragStates = useMemo(() => {
        if (!dragHandle) return null;
        const states = new Map<string, ConnectionDragTargetState>();
        classifyConnectionTargets(dragHandle, nodes, connections, reconnectParams?.connectionId).forEach((target, nodeId) => states.set(nodeId, target.state));
        return states;
    }, [connections, dragHandle, nodes, reconnectParams?.connectionId]);
    // The toolbar follows a single selected node selected by click, creation, marquee, or keyboard.
    // It stays hidden for multi-selection and while isNodeDragging is true.
    const singleSelectedNodeId = selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null;
    const toolbarNode = (toolbarNodeId ? nodeById.get(toolbarNodeId) || null : null) || (singleSelectedNodeId ? nodeById.get(singleSelectedNodeId) || null : null);
    const infoNode = infoNodeId ? nodeById.get(infoNodeId) || null : null;
    const cropNode = cropNodeId ? nodeById.get(cropNodeId) || null : null;
    const videoCropNode = videoCropNodeId ? nodeById.get(videoCropNodeId) || null : null;
    const videoSplitNode = videoSplit ? nodeById.get(videoSplit.nodeId) || null : null;
    const maskEditNode = maskEditNodeId ? nodeById.get(maskEditNodeId) || null : null;
    const splitNode = splitNodeId ? nodeById.get(splitNodeId) || null : null;
    const upscaleNode = upscaleNodeId ? nodeById.get(upscaleNodeId) || null : null;
    const outpaintNode = outpaintNodeId ? nodeById.get(outpaintNodeId) || null : null;
    const superResolveNode = superResolveNodeId ? nodeById.get(superResolveNodeId) || null : null;
    const angleNode = angleNodeId ? nodeById.get(angleNodeId) || null : null;
    const annotateNode = annotateNodeId ? nodeById.get(annotateNodeId) || null : null;
    const transformNode = transformNodeId ? nodeById.get(transformNodeId) || null : null;
    const presetNode = presetNodeId ? nodeById.get(presetNodeId) || null : null;
    const contextMenuNode = contextMenu?.type === "node" ? nodeById.get(contextMenu.nodeId) || null : null;
    const previewNode = previewNodeId ? nodeById.get(previewNodeId) || null : null;
    // 全屏查看步进序列与定位：按节点 ID（批量图带主图 ID）精确命中点开的那张，
    // 查不到返回 -1 不打开——旧定位批量图无 imageId 时查不到被钳成 0，打开画布第一张（串图）。
    const viewerItems = useMemo(() => buildImageViewerItems(nodes), [nodes]);
    const viewerIndex = resolveImageViewerIndex(viewerItems, previewNodeId, previewImageId, previewNode?.metadata?.primaryImageId);
    const hasMultipleSelectedNodes = selectedNodeIds.size > 1;
    const selectedNodes = useMemo(() => nodes.filter((node) => selectedNodeIds.has(node.id)), [nodes, selectedNodeIds]);
    const canGroupSelection = canGroupSelectedNodes(selectedNodeIds, nodes);
    // 一键直转分镜组入口条件：选中 ≥2 且全是未入组的图片、≤25 张（宫格上限）。
    const canStoryboardGroupSelection = (() => {
        const selected = nodes.filter((node) => selectedNodeIds.has(node.id));
        return selected.length >= 2 && selected.length <= 25 && selected.every((node) => node.type === CanvasNodeType.Image && !node.metadata?.groupId);
    })();
    const canUngroupSelection = canUngroupSelectedNodes(selectedNodeIds, nodes);
    const activeNodeId = hasMultipleSelectedNodes ? null : hoveredNodeId || (selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null);
    const groupChildCountById = useMemo(() => {
        const map = new Map<string, number>();
        nodes.forEach((node) => {
            const groupId = node.metadata?.groupId;
            if (groupId) map.set(groupId, (map.get(groupId) || 0) + 1);
        });
        return map;
    }, [nodes]);
    const relatedHighlight = useMemo(() => {
        const nodeIds = new Set<string>();
        const connectionIds = new Set<string>();

        if (!activeNodeId) return { nodeIds, connectionIds };

        const addNode = (nodeId: string) => {
            nodeIds.add(nodeId);
            if (nodeById.get(nodeId)?.type === CanvasNodeType.Group) nodes.forEach((node) => node.metadata?.groupId === nodeId && nodeIds.add(node.id));
        };
        addNode(activeNodeId);
        connections.forEach((connection) => {
            if (connection.fromNodeId !== activeNodeId && connection.toNodeId !== activeNodeId) return;
            connectionIds.add(connection.id);
            addNode(connection.fromNodeId);
            addNode(connection.toNodeId);
        });

        return { nodeIds, connectionIds };
    }, [activeNodeId, connections, nodeById, nodes]);

    const configInputsById = useMemo(() => {
        const map = new Map<string, NodeGenerationInput[]>();
        nodes.forEach((node) => {
            if (node.type !== CanvasNodeType.Config) return;
            map.set(node.id, buildNodeGenerationInputs(node.id, nodes, connections));
        });
        return map;
    }, [connections, nodes]);
    // 单遍索引 + 引用复用（内容不变复用旧数组）：拖动/平移等不改 nodes 的帧不重算，
    // 编辑帧里未受影响节点的 mentionReferences/connectedNodes 引用保持稳定，不打穿 CanvasNode memo。
    // connected 只依赖正式状态 nodes（不含拖动预览位置）：面板不需要拖动中的实时位置。
    const mentionReferencesPrevRef = useRef<Map<string, CanvasResourceReference[]> | undefined>(undefined);
    const mentionReferencesByNodeId = useMemo(() => {
        const map = buildAllNodeMentionReferences(nodes, connections, mentionReferencesPrevRef.current);
        mentionReferencesPrevRef.current = map;
        return map;
    }, [connections, nodes]);
    const connectedNodesPrevRef = useRef<Map<string, CanvasNodeData[]> | undefined>(undefined);
    const connectedNodesByNodeId = useMemo(() => {
        const map = buildConnectedNodesByNodeId(nodes, connections, connectedNodesPrevRef.current);
        connectedNodesPrevRef.current = map;
        return map;
    }, [connections, nodes]);
    const referenceConnectedNodeIds = useMemo(() => new Set([referencePickerNodeId, ...(referencePickerNodeId ? connectedNodesByNodeId.get(referencePickerNodeId)?.flatMap((node) => node.type === CanvasNodeType.Group ? [node.id, ...getGroupResourceNodes(node.id, nodes).map((child) => child.id)] : [node.id]) || [] : [])].filter((id): id is string => Boolean(id))), [connectedNodesByNodeId, nodes, referencePickerNodeId]);
    const { applyAgentOps } = useAgentBridge({
        projectId,
        title: currentProject?.title,
        nodes,
        connections,
        selectedNodeIds,
        viewport,
        nodesRef,
        connectionsRef,
        selectedNodeIdsRef,
        viewportRef,
        generateNodeRef,
        setNodes,
        setConnections,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setViewport,
        setContextMenu,
        sequence,
        sequenceRef,
        setSequence,
    });

    const { pluginHost, renderPluginPanel, buildNodeToolbarItems } = usePluginHost({
        effectiveConfig,
        isAiConfigReady,
        openConfigDialog,
        theme,
        nodesRef,
        connectionsRef,
        selectedNodeIdsRef,
        viewportRef,
        setNodes,
        setDialogNodeId,
        applyAgentOps,
    });
    // Custom actions (G2): definitions live in their own store; running one resolves its
    // steps to ops and executes them through the same plugin host ops surface as everything else.
    const { actions: customActions } = useCustomActions();
    const [customActionRunTarget, setCustomActionRunTarget] = useState<CustomAction | null>(null);
    const handleRunCustomAction = useCallback(
        (actionId: string) => {
            const action = useCustomActionStore.getState().actions.find((item) => item.id === actionId);
            if (!action) {
                // 引用已删/未绑定动作的入口显形，不静默无反应。
                message.error(t("canvas.customActions.errors.actionGone", { defaultValue: "该自定义动作已被删除或未绑定，无法运行" }));
                return;
            }
            setCustomActionRunTarget(action);
        },
        [message, t],
    );
    const createNode = useCallback(
        (type: CanvasNodeTypeId, position?: Position) => {
            const targetPosition = position || getCanvasCenter();
            const configMetadata =
                type === CanvasNodeType.Config
                    ? {
                          model: effectiveConfig.imageModel || effectiveConfig.model,
                          size: effectiveConfig.size,
                          count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                      }
                    : undefined;
            const newNode = createCanvasNode(type, targetPosition, configMetadata);

            setNodes((prev) => [...prev, newNode]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            const definition = getNodeDefinition(type);
            // Display-only plugin nodes with hidePanel do not open a panel; custom Panels require autoOpenPanel on creation.
            // Plugin nodes declaring useBuiltinPanel open the built-in generation panel on creation, like image nodes.
            // Built-in image, video, and config nodes retain their existing open-on-create behavior.
            const wantsPanel = definition?.hidePanel
                ? false
                : definition?.Panel
                  ? Boolean(definition.autoOpenPanel)
                  : definition?.useBuiltinPanel
                    ? true
                    : isBuiltinType(type) && type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio && type !== CanvasNodeType.Group;
            if (wantsPanel) setDialogNodeId(newNode.id);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, getCanvasCenter],
    );

    // @ 删线自动改写 mention（第二批）：删线/重连换端/删节点带走连线时，下游提示词里
    // 指向被删上游的 @ 芯片与标签同步清理、剩余标签重编号（纯逻辑见 canvas-shell-actions）。
    const applyMentionRewrite = useCallback((removedEdges: Array<{ fromNodeId: string; toNodeId: string }>, connectionsAfter: CanvasConnection[]) => {
        const patches = planMentionRewriteAfterConnectionRemoval(nodesRef.current, connectionsRef.current, connectionsAfter, removedEdges, buildNodeMentionReferences);
        if (!patches.size) return;
        setNodes((prev) =>
            prev.map((node) => {
                const patch = patches.get(node.id);
                return patch ? { ...node, metadata: { ...node.metadata, ...patch } } : node;
            }),
        );
    }, []);

    const deleteNodes = useCallback(
        (ids: Set<string>) => {
            if (!ids.size) return;
            const allIds = new Set(ids);
            setNodes((prev) => {
                const next = prev.filter((node) => !allIds.has(node.id));
                // 成员删除后分组框随剩余成员收缩（#17）。
                return fitGroupFrames(
                    next.map((node) => {
                        const groupId = node.metadata?.groupId;
                        if (groupId && allIds.has(groupId)) return { ...node, metadata: { ...node.metadata, groupId: undefined } };
                        return node;
                    }),
                );
            });
            const survivingConnections = connectionsRef.current.filter((conn) => !allIds.has(conn.fromNodeId) && !allIds.has(conn.toNodeId));
            applyMentionRewrite(
                connectionsRef.current.filter((conn) => allIds.has(conn.fromNodeId) && !allIds.has(conn.toNodeId)),
                survivingConnections,
            );
            setConnections(survivingConnections);
            setSelectedNodeIds(new Set());
            setSelectedConnectionId(null);
            setHoveredNodeId((current) => (current && allIds.has(current) ? null : current));
            setToolbarNodeId((current) => (current && allIds.has(current) ? null : current));
            setDialogNodeId((current) => (current && allIds.has(current) ? null : current));
            setInfoNodeId((current) => (current && allIds.has(current) ? null : current));
            setCropNodeId((current) => (current && allIds.has(current) ? null : current));
            setMaskEditNodeId((current) => (current && allIds.has(current) ? null : current));
            setAngleNodeId((current) => (current && allIds.has(current) ? null : current));
            setPreviewNodeId((current) => (current && allIds.has(current) ? null : current));
            setRunningNodeId((current) => (current && allIds.has(current) ? null : current));
            setReferencePickerNodeId((current) => (current && allIds.has(current) ? null : current));
            setExpandedBatchNodeIds((current) => new Set([...current].filter((nodeId) => !allIds.has(nodeId))));
            setContextMenu((current) => (current?.type === "node" && allIds.has(current.nodeId) ? null : current));
            setConnectionMenu(null);
            setPortMenu(null);
            cleanupCanvasFiles({ projectId, nodes: nodesRef.current.filter((node) => !allIds.has(node.id)), chatSessions });
        },
        [applyMentionRewrite, chatSessions, cleanupCanvasFiles, projectId],
    );

    // 删除节点不弹确认框（用户 2026-12-21 明确要求去掉提醒）：Delete 键、节点右键、
    // 悬停工具栏、底部工具栏删除入口统一直接删，误删靠 Ctrl/Cmd+Z 撤销恢复。
    const requestDeleteNodes = useCallback(
        (ids: Set<string>) => {
            if (!ids.size) return;
            deleteNodes(ids);
        },
        [deleteNodes],
    );

    const groupSelection = useCallback(() => {
        const selectedIds = selectedNodeIdsRef.current;
        const members = collectGroupMemberNodes(selectedIds, nodesRef.current);
        if (members.length < 2) return;
        const rect = getGroupWrapRect(members);
        const created = createCanvasNode(CanvasNodeType.Group, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
        const result = applyGroupSelection(selectedIds, nodesRef.current, connectionsRef.current, { ...created, position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height });
        if (!result) return;
        setNodes(result.nodes);
        setConnections(result.connections);
        setSelectedNodeIds(new Set(result.selectedIds));
        setSelectedConnectionId(null);
        setToolbarNodeId(result.selectedIds[0] || null);
        setDialogNodeId(null);
        setContextMenu(null);
    }, []);

    const ungroupSelection = useCallback((ids?: Set<string>) => {
        const result = applyUngroupSelection(ids || selectedNodeIdsRef.current, nodesRef.current, connectionsRef.current);
        if (!result) return;
        setNodes(result.nodes);
        setConnections(result.connections);
        setSelectedNodeIds(new Set(result.selectedIds));
        setSelectedConnectionId(null);
        setToolbarNodeId(result.selectedIds.length === 1 ? result.selectedIds[0] : null);
        setDialogNodeId(null);
        setContextMenu(null);
    }, []);

    // 分组颜色（#17）：只写分组节点自身 metadata，成员不记。
    const handleGroupColor = useCallback((node: CanvasNodeData, color: string | undefined) => {
        setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, groupColor: color } } : item)));
    }, []);

    // 分组 ZIP 下载（#17）：成员打包走既有 exportCanvasNodes，缺失媒体逐个显形。
    const handleGroupZip = useCallback(
        async (node: CanvasNodeData) => {
            const members = nodesRef.current.filter((item) => item.type !== CanvasNodeType.Group && item.metadata?.groupId === node.id);
            if (!members.length) {
                message.warning(t("canvas.groupActions.zipEmpty"));
                return;
            }
            try {
                const { packed, missingMedia } = await exportCanvasNodes(members, node.title || t("canvas.node.group"));
                if (missingMedia.length) message.warning(t("canvas.groupActions.zipMissing", { count: missingMedia.length, names: missingMedia.join("、") }));
                else message.success(t("canvas.groupActions.zipDone", { count: packed }));
            } catch (error) {
                message.error(t("canvas.groupActions.zipFailed", { message: error instanceof Error ? error.message : String(error) }));
            }
        },
        [message, t],
    );

    // 分组逐层运行（#17）：先出计划并经用户确认（真实生成计费），再逐层派发既有生成路径；
    // 某层失败停在该层，下游不跑。无入口/成环/无提示词都先显形，不静默。
    const handleGroupRun = useCallback(
        (node: CanvasNodeData) => {
            const plan = planGroupRun(node.id, nodesRef.current, connectionsRef.current);
            const total = plan.layers.reduce((sum, layer) => sum + layer.length, 0);
            if (plan.cyclic.length) {
                const names = plan.cyclic.map((id) => nodesRef.current.find((item) => item.id === id)?.title || id).join("、");
                message.warning(t("canvas.groupActions.runCyclic", { count: plan.cyclic.length, names }));
            }
            if (!total) {
                message.warning(t("canvas.groupActions.runNone"));
                return;
            }
            const perLayer = plan.layers.map((layer) => layer.length).join(" + ");
            modal.confirm({
                title: t("canvas.groupActions.runConfirmTitle", { name: node.title || t("canvas.node.group") }),
                content: (
                    <div className="space-y-2">
                        <p>{t("canvas.groupActions.runConfirmBody", { count: total, layers: plan.layers.length, perLayer })}</p>
                        {plan.skipped.length ? <p>{t("canvas.groupActions.runSkipped", { count: plan.skipped.length, names: plan.skipped.map((item) => item.title).join("、") })}</p> : null}
                    </div>
                ),
                okText: t("canvas.nodeToolbar.groupRun"),
                cancelText: t("common.cancel"),
                onOk: async () => {
                    // handleGenerateNode 内部吞错误（落节点 status=error + 任务记录），不抛；
                    // 逐层调度必须在每项跑完后回读节点状态判定成败，否则下游会拿失败输入继续扣费。
                    // 进度浮层逐项汇总，停止整批只停派发（在途单项自然跑完），失败点名可定位。
                    groupRunStopRef.current = false;
                    const groupTitle = node.title || t("canvas.node.group");
                    setGroupRunProgress({ groupTitle, total, settled: 0, succeeded: 0, failed: [], currentLayer: 0, layerCount: plan.layers.length, running: true });
                    const outcome = await runGroupLayers(
                        plan.layers,
                        async (item) => {
                            await handleGenerateNode(item.nodeId, item.mode, item.prompt);
                            const entry = nodesRef.current.find((candidate) => candidate.id === item.nodeId);
                            if (entry?.metadata?.status === "error") throw new Error(entry.metadata.errorDetails || t("canvas.projectPage.generationFailed"));
                            if (entry?.metadata?.status === "loading") throw new Error(t("canvas.projectPage.generationFailed"));
                        },
                        {
                            shouldStop: () => groupRunStopRef.current,
                            onProgress: (progress) => setGroupRunProgress({ groupTitle, ...progress, running: true, stoppedByUser: groupRunStopRef.current }),
                        },
                    );
                    setGroupRunProgress((current) => (current ? { ...current, running: false, stoppedByUser: outcome.stoppedByUser } : current));
                    if (outcome.stoppedAtLayer === null) {
                        message.success(t("canvas.groupActions.runDone", { count: total }));
                        return;
                    }
                    if (outcome.stoppedByUser) {
                        message.warning(t("canvas.groupRun.stoppedToast", { defaultValue: "已停止整批派发，失败/未派发项见进度浮层，可点击定位" }));
                        return;
                    }
                    const failedLayer = outcome.layers[outcome.stoppedAtLayer];
                    message.error(
                        t("canvas.groupActions.runFailed", {
                            layer: outcome.stoppedAtLayer + 1,
                            count: failedLayer.failed.length,
                            message: failedLayer.failed.map((item) => item.message).join("；"),
                        }),
                    );
                },
            });
        },
        [handleGenerateNode, message, modal, t],
    );

    // 编排派发（第三批泳道 C）：handleGenerateNode 吞错误落节点状态，批量派发需回读
    // 状态判成败并抛原文（与 handleGroupRun 同口径），供分镜批量/组内重生成逐项显形。
    const handleGenerateNodeChecked = useCallback(
        async (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => {
            // A3：派发前快照下游产物及其任务标识，完成后只认本次新建/任务标识变化的产物，
            // 不再"找第一条有内容的出边"（旧产物/别镜产物会被误绑）。
            const beforeOps = new Map(nodesRef.current.map((entry) => [entry.id, entry.metadata?.taskClientOperationId]));
            await handleGenerateNode(nodeId, mode, prompt);
            const node = nodesRef.current.find((entry) => entry.id === nodeId);
            if (node?.metadata?.status === "error") throw new Error(node.metadata.errorDetails || t("canvas.projectPage.generationFailed"));
            if (node?.metadata?.status === "loading") throw new Error(t("canvas.projectPage.generationFailed"));
            const hasMedia = (entry: CanvasNodeData | undefined) => Boolean(entry?.metadata?.content || entry?.metadata?.storageKey || entry?.metadata?.images?.some((image) => image.content || image.storageKey));
            const candidates = connectionsRef.current
                .filter((conn) => conn.fromNodeId === nodeId)
                .map((conn) => nodesRef.current.find((entry) => entry.id === conn.toNodeId))
                .filter((entry): entry is CanvasNodeData => hasMedia(entry));
            const fresh = candidates.filter((entry) => !beforeOps.has(entry.id) || (entry.metadata?.taskClientOperationId && entry.metadata.taskClientOperationId !== beforeOps.get(entry.id)));
            if (fresh.length === 1) return fresh[0].id;
            if (fresh.length > 1) return undefined;
            // 复用既有产物节点且任务标识未变化时无法确定归属：返回 undefined，由调用方按未回绑显形。
            return candidates.length === 1 && !beforeOps.has(candidates[0].id) ? candidates[0].id : undefined;
        },
        [handleGenerateNode, t],
    );

    const deleteConnection = useCallback(
        (connectionId: string) => {
            const removed = connectionsRef.current.find((conn) => conn.id === connectionId);
            const after = connectionsRef.current.filter((conn) => conn.id !== connectionId);
            if (removed) applyMentionRewrite([{ fromNodeId: removed.fromNodeId, toNodeId: removed.toNodeId }], after);
            setConnections(after);
            setSelectedConnectionId((current) => (current === connectionId ? null : current));
            setContextMenu((current) => (current?.type === "connection" && current.connectionId === connectionId ? null : current));
            setConnectionMenu((current) => (current?.connectionId === connectionId ? null : current));
        },
        [applyMentionRewrite],
    );

    const disconnectNodeReference = useCallback(
        (fromNodeId: string, toNodeId: string) => {
            const after = connectionsRef.current.filter((connection) => connection.fromNodeId !== fromNodeId || connection.toNodeId !== toNodeId);
            if (after.length !== connectionsRef.current.length) applyMentionRewrite([{ fromNodeId, toNodeId }], after);
            setConnections(after);
        },
        [applyMentionRewrite],
    );

    // AutoLink 智能引用（LibTV 对照补齐）：命中素材真建连线，返回提及 token 供面板追加到提示词尾。
    // 连线目标与提及表口径一致：节点已连生成配置时连进配置（提及表展开的是配置输入），
    // 配置节点自身连进自己；标签按建线后的提及表计算，算不到就不引用（不塞假芯片）。
    const autoLinkConnectTarget = useCallback((targetNodeId: string) => {
        const target = nodesRef.current.find((item) => item.id === targetNodeId);
        if (!target || target.type === CanvasNodeType.Config) return targetNodeId;
        const configConnection = connectionsRef.current.find((connection) => connection.fromNodeId === targetNodeId && nodesRef.current.find((item) => item.id === connection.toNodeId)?.type === CanvasNodeType.Config);
        return configConnection?.toNodeId || targetNodeId;
    }, []);
    const autoLinkReference = useCallback(
        (targetNodeId: string, sourceNodeId: string): string | null => {
            const target = nodesRef.current.find((item) => item.id === targetNodeId);
            const source = nodesRef.current.find((item) => item.id === sourceNodeId);
            if (!target || !source || target.id === source.id) return null;
            const connectTo = autoLinkConnectTarget(targetNodeId);
            const exists = connectionsRef.current.some((connection) => connection.fromNodeId === sourceNodeId && connection.toNodeId === connectTo);
            const nextConnections = exists ? connectionsRef.current : [...connectionsRef.current, { id: nanoid(), fromNodeId: sourceNodeId, toNodeId: connectTo }];
            if (target.type === CanvasNodeType.Config) {
                if (!exists) setConnections(nextConnections);
                return `@[node:${sourceNodeId}]`;
            }
            const reference = buildNodeMentionReferences(target, nodesRef.current, nextConnections).find((item) => item.nodeId === sourceNodeId);
            if (!reference) return null;
            if (!exists) setConnections(nextConnections);
            return reference.label;
        },
        [autoLinkConnectTarget],
    );
    const autoLinkRemove = useCallback(
        (targetNodeId: string, sourceNodeId: string) => {
            disconnectNodeReference(sourceNodeId, autoLinkConnectTarget(targetNodeId));
        },
        [autoLinkConnectTarget, disconnectNodeReference],
    );

    // 多选图片一键直转分镜组（LibTV 对照补齐）：省「先打组再转组」一步，
    // 打组后立即按建议行列转宫格；非全图片/超 25/已在组内时入口不出现（canStoryboardGroup）。
    const storyboardGroupSelection = useCallback(() => {
        const selectedIds = selectedNodeIdsRef.current;
        const members = collectGroupMemberNodes(selectedIds, nodesRef.current);
        if (members.length < 2) return;
        const rect = getGroupWrapRect(members);
        const created = createCanvasNode(CanvasNodeType.Group, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
        const grouped = applyGroupSelection(selectedIds, nodesRef.current, connectionsRef.current, { ...created, position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height });
        if (!grouped) return;
        const groupId = grouped.selectedIds[0];
        const shape = suggestGridShape(members.length);
        const converted = convertGroupToGrid(grouped.nodes, groupId, { ...shape, fillEmpty: false, showIndex: true }, () => nanoid(), t("canvas.groupTools.gridEmptyCell"));
        setNodes(converted.error ? grouped.nodes : converted.nodes);
        setConnections(grouped.connections);
        setSelectedNodeIds(new Set(grouped.selectedIds));
        setSelectedConnectionId(null);
        setToolbarNodeId(groupId || null);
        setDialogNodeId(null);
        setContextMenu(null);
        if (converted.error) message.warning(t("canvas.storyboardGroup.convertFailed", { defaultValue: "已打组，但转分镜组失败，可在分组工具里重试" }));
        else message.success(t("canvas.storyboardGroup.created", { count: members.length, rows: shape.rows, cols: shape.cols, defaultValue: "{{count}} 张图片已直转分镜组（{{rows}}×{{cols}}）" }));
    }, [message, t]);

    // 参考来源直加（收尾批泳道 A）：历史/主体库/素材载荷落为新节点并连入目标节点；
    // 只有 storageKey 时先解析本地媒体，解析不到显形报错，不建空参考。
    const addReferenceFromSource = useCallback(
        async (targetNodeId: string, payload: ReferenceAddPayload) => {
            const target = nodesRef.current.find((item) => item.id === targetNodeId);
            if (!target) return;
            let content = payload.content;
            if (!content && payload.storageKey) {
                content = payload.kind === "image" ? await resolveImageUrl(payload.storageKey) : await resolveMediaUrl(payload.storageKey);
            }
            if (!content) {
                message.error(t("canvas.references.sourceResolveFailed", { title: payload.title, defaultValue: "「{{title}}」的媒体已不在本地存储，无法添加为参考" }));
                return;
            }
            const type = payload.kind === "video" ? CanvasNodeType.Video : payload.kind === "audio" ? CanvasNodeType.Audio : payload.kind === "text" ? CanvasNodeType.Text : CanvasNodeType.Image;
            const spec = NODE_DEFAULT_SIZE[type];
            const id = nanoid();
            const node: CanvasNodeData = {
                id,
                type,
                title: payload.title,
                position: { x: target.position.x - spec.width - 96, y: target.position.y },
                width: spec.width,
                height: spec.height,
                metadata: { content, storageKey: payload.storageKey, status: NODE_STATUS_SUCCESS },
            };
            setNodes((prev) => [...prev, node]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: id, toNodeId: targetNodeId }]);
            message.success(t("canvas.references.sourceAdded", { title: payload.title, defaultValue: "已添加参考「{{title}}」" }));
        },
        [message, t],
    );

    const startNodeReferenceSelection = useCallback((nodeId: string) => {
        setReferencePickerNodeId(nodeId);
        setSelectedNodeIds(new Set([nodeId]));
        setSelectedConnectionId(null);
        setDialogNodeId(null);
    }, []);

    const exitNodeReferenceSelection = useCallback(() => {
        if (!referencePickerNodeId) return;
        setSelectedNodeIds(new Set([referencePickerNodeId]));
        setDialogNodeId(referencePickerNodeId);
        setReferencePickerNodeId(null);
        setEmptyActionPicker(null);
    }, [referencePickerNodeId]);

    const selectNodeReference = useCallback((fromNodeId: string) => {
        if (!referencePickerNodeId || referenceConnectedNodeIds.has(fromNodeId)) return;
        const source = nodesRef.current.find((node) => node.id === fromNodeId);
        if (!source || !isCanvasReferenceNode(source, nodesRef.current)) return;
        // 空状态直达选图拦截：不走普通连线，按动作消费选中的图片节点。
        if (emptyActionPicker && emptyActionPicker.nodeId === referencePickerNodeId) {
            const target = nodesRef.current.find((node) => node.id === referencePickerNodeId);
            const primary = source.type === CanvasNodeType.Image ? primaryBatchImage(source) : undefined;
            const content = primary?.content || source.metadata?.content || "";
            if (!target || source.type !== CanvasNodeType.Image || !content) {
                message.warning(t("canvas.node.emptyPickImageOnly"));
                return;
            }
            setEmptyActionPicker(null);
            setReferencePickerNodeId(null);
            if (emptyActionPicker.action === "upscale") {
                const size = fitNodeSize(primary?.naturalWidth || source.metadata?.naturalWidth || target.width, primary?.naturalHeight || source.metadata?.naturalHeight || target.height);
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === target.id
                            ? {
                                  ...node,
                                  width: size.width,
                                  height: size.height,
                                  metadata: {
                                      ...node.metadata,
                                      content,
                                      storageKey: primary?.storageKey || source.metadata?.storageKey,
                                      naturalWidth: primary?.naturalWidth || source.metadata?.naturalWidth,
                                      naturalHeight: primary?.naturalHeight || source.metadata?.naturalHeight,
                                      bytes: primary?.bytes || source.metadata?.bytes,
                                      mimeType: primary?.mimeType || source.metadata?.mimeType,
                                      status: NODE_STATUS_SUCCESS,
                                      errorDetails: undefined,
                                  },
                              }
                            : node,
                    ),
                );
                setSelectedNodeIds(new Set([target.id]));
                setSelectedConnectionId(null);
                setUpscaleNodeId(target.id);
                return;
            }
            // reversePrompt：本文本节点填反推预设，建 text 配置节点，图片与文本连入配置。
            const configSpec = getNodeSpec(CanvasNodeType.Config);
            const configNode = {
                ...createCanvasNode(
                    CanvasNodeType.Config,
                    { x: target.position.x + target.width + 96 + configSpec.width / 2, y: target.position.y + target.height / 2 },
                    {
                        generationMode: "text",
                        model: effectiveConfig.textModel || effectiveConfig.model || defaultConfig.textModel,
                        count: 1,
                        composerContent: t("canvas.reverseComposer", { imageId: source.id, textId: target.id }),
                    },
                ),
                title: t("canvas.projectPage.reverseConfigTitle"),
            };
            setNodes((prev) => [
                ...prev.map((node) => (node.id === target.id ? { ...node, metadata: { ...node.metadata, content: t("canvas.projectPage.reversePreset"), prompt: t("canvas.projectPage.reversePreset"), status: NODE_STATUS_SUCCESS } } : node)),
                configNode,
            ]);
            setConnections((prev) => [
                ...prev,
                { id: nanoid(), fromNodeId: source.id, toNodeId: configNode.id },
                { id: nanoid(), fromNodeId: target.id, toNodeId: configNode.id },
            ]);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
            return;
        }
        // 参考图选择器与手动建线共用同一份准入：选参考的语义与准入冲突时（自环、目标不消费
        // 该类输入、成环等）按准入拒绝并把原因弹给用户，不许绕过准入静默连上。
        const validation = validateConnection(fromNodeId, referencePickerNodeId, nodesRef.current, connectionsRef.current);
        if (!validation.ok) {
            warnConnectionRejected(validation);
            return;
        }
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: validation.fromNodeId, toNodeId: validation.toNodeId }]);
    }, [effectiveConfig.model, effectiveConfig.textModel, emptyActionPicker, message, referenceConnectedNodeIds, referencePickerNodeId, t, warnConnectionRejected]);

    useEffect(() => {
        if (!referencePickerNodeId) return;
        const exit = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopImmediatePropagation();
            exitNodeReferenceSelection();
        };
        window.addEventListener("keydown", exit, true);
        return () => window.removeEventListener("keydown", exit, true);
    }, [exitNodeReferenceSelection, referencePickerNodeId]);

    const deselectCanvas = useCallback(() => {
        cancelPendingConnectionCreate();
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setSelectionBox(null);
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setDialogNodeId(null);
    }, [cancelPendingConnectionCreate]);

    const clearCanvas = useCallback(() => {
        setNodes([]);
        setConnections([]);
        setInfoNodeId(null);
        setCropNodeId(null);
        setMaskEditNodeId(null);
        setAngleNodeId(null);
        setPreviewNodeId(null);
        setRunningNodeId(null);
        deselectCanvas();
        setClearConfirmOpen(false);
        cleanupCanvasFiles({ projectId, nodes: [], chatSessions: [] });
    }, [cleanupCanvasFiles, deselectCanvas, projectId]);

    const duplicateNode = useCallback((nodeId: string) => {
        const source = nodesRef.current.find((node) => node.id === nodeId);
        if (!source) return;

        const id = `${source.type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const next: CanvasNodeData = {
            ...source,
            id,
            title: `${source.title} Copy`,
            position: { x: source.position.x + 36, y: source.position.y + 36 },
        };
        const referenceConnections = connectionsRef.current.filter((connection) => connection.toNodeId === nodeId).map((connection) => ({ ...connection, id: nanoid(), toNodeId: id }));

        setNodes((prev) => [...prev, next]);
        setConnections((prev) => [...prev, ...referenceConnections]);
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        if (next.type !== CanvasNodeType.Group) setDialogNodeId(id);
    }, []);

    // 复制选区节点和连线（第二批 Ctrl/Cmd+D；Alt 拖动复制走同一纯逻辑、offset 为 0 后拖副本）。
    const duplicateSelectedNodes = useCallback((offset: { x: number; y: number } = { x: 36, y: 36 }, selectedIds: ReadonlySet<string> = selectedNodeIdsRef.current) => {
        const result = duplicateSelection(
            nodesRef.current,
            connectionsRef.current,
            selectedIds,
            (node) => `${node.type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            () => nanoid(),
            offset,
        );
        if (!result) return null;
        const nextNodes = [...nodesRef.current, ...result.nodes];
        const nextConnections = [...connectionsRef.current, ...result.connections];
        nodesRef.current = nextNodes;
        connectionsRef.current = nextConnections;
        setNodes(nextNodes);
        setConnections(nextConnections);
        setSelectedNodeIds(new Set(result.selectedIds));
        selectedNodeIdsRef.current = new Set(result.selectedIds);
        setSelectedConnectionId(null);
        setContextMenu(null);
        return result;
    }, []);

    // 多组合并（第二批 Ctrl/Cmd+Alt+G）：选中至少两个组才合并，否则明示原因不静默。
    const mergeSelectedGroups = useCallback(() => {
        const result = mergeGroups(nodesRef.current, connectionsRef.current, selectedNodeIdsRef.current);
        if (!result) {
            message.warning(t("canvas.shell.mergeGroupsNeedTwo"));
            return;
        }
        setNodes(result.nodes);
        setConnections(result.connections);
        setSelectedNodeIds(new Set([result.groupId]));
        setSelectedConnectionId(null);
        setContextMenu(null);
        message.success(t("canvas.shell.mergeGroupsDone", { groups: result.mergedGroupCount + 1, members: result.mergedMemberCount }));
    }, [message, t]);

    // 键盘连线模式（第二批 Ctrl/Cmd+L）：选中单节点进入连线模式，点下一个节点即连线（Esc 取消）。
    // 配置节点没有输出端口，按 target 进入（下一个被点节点连入配置）。
    const startKeyboardConnect = useCallback(() => {
        const selected = [...selectedNodeIdsRef.current];
        if (selected.length !== 1) {
            message.warning(t("canvas.shell.connectModeNeedOne"));
            return;
        }
        const node = nodesRef.current.find((item) => item.id === selected[0]);
        if (!node) return;
        setReconnect(null);
        setConnecting({ nodeId: node.id, handleType: node.type === CanvasNodeType.Config ? "target" : "source" });
        setKeyboardConnectNodeId(node.id);
        setMouseWorld({ x: node.position.x + node.width, y: node.position.y + node.height / 2 });
    }, [message, setConnecting, setReconnect, t]);

    const copySelectedNodes = useCallback(() => {
        const selectedIds = selectedNodeIdsRef.current;
        if (!selectedIds.size) return;

        const copiedNodes = nodesRef.current
            .filter((node) => selectedIds.has(node.id))
            .map((node) => ({
                ...node,
                position: { ...node.position },
                metadata: node.metadata ? { ...node.metadata } : undefined,
            }));

        if (!copiedNodes.length) return;

        const copiedConnections = connectionsRef.current.filter((connection) => selectedIds.has(connection.toNodeId)).map((connection) => ({ ...connection }));
        clipboardRef.current = { nodes: copiedNodes, connections: copiedConnections };
        // 跨画布/跨标签粘贴（ComfyReel #8）：再落一份本地存储；超限/失败明示，不假装已保存。
        void saveCopiedNodes(copiedNodes, copiedConnections).then((result) => {
            if (!result.ok) message.warning(t("canvas.projectPage.copyCrossCanvasUnavailable", { reason: result.message }));
        });
    }, [message, t]);

    const pasteCopiedNodes = useCallback(async (centerOverride?: Position) => {
        // 内存优先（本页刚复制的最新）；内存为空时回读本地存储，跨画布/跨标签/刷新后仍可粘。
        const clipboard = clipboardRef.current?.nodes.length ? clipboardRef.current : await loadCopiedNodes();
        if (!clipboard?.nodes.length) return false;

        const center = centerOverride || getCanvasCenter();
        const bounds = clipboard.nodes.reduce(
            (acc, node) => ({
                left: Math.min(acc.left, node.position.x),
                top: Math.min(acc.top, node.position.y),
                right: Math.max(acc.right, node.position.x + node.width),
                bottom: Math.max(acc.bottom, node.position.y + node.height),
            }),
            { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
        );
        const dx = center.x - (bounds.left + bounds.right) / 2;
        const dy = center.y - (bounds.top + bounds.bottom) / 2;
        const idMap = new Map<string, string>();
        const nextNodes = clipboard.nodes.map((node, index) => {
            const id = `${node.type}-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`;
            idMap.set(node.id, id);
            return {
                ...node,
                id,
                title: node.title.endsWith(" Copy") ? node.title : `${node.title} Copy`,
                position: {
                    x: node.position.x + dx,
                    y: node.position.y + dy,
                },
                metadata: node.metadata ? { ...node.metadata } : undefined,
            };
        });

        const pastedNodes = nextNodes.map((node) => {
            const groupId = node.metadata?.groupId;
            if (!groupId) return node;
            return { ...node, metadata: { ...node.metadata, groupId: idMap.get(groupId) } };
        });

        const nextConnections = clipboard.connections.flatMap((connection, index) => {
            const toNodeId = idMap.get(connection.toNodeId);
            if (!toNodeId) return [];
            return [
                {
                    ...connection,
                    id: `conn-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`,
                    fromNodeId: idMap.get(connection.fromNodeId) ?? connection.fromNodeId,
                    toNodeId,
                },
            ];
        });

        setNodes((prev) => [...prev, ...pastedNodes]);
        setConnections((prev) => [...prev, ...nextConnections]);
        setSelectedNodeIds(new Set(pastedNodes.map((node) => node.id)));
        setSelectedConnectionId(null);
        setContextMenu(null);
        setDialogNodeId(pastedNodes[0]?.type === CanvasNodeType.Group ? null : pastedNodes[0]?.id || null);
        return true;
    }, [getCanvasCenter]);

    // 一键整理（ComfyReel #7）：工作流成块分层 + 散节点网格；只改位置，进撤销栈（与拖拽同口径）。
    const applyTidyLayout = useCallback(
        (placed: Map<string, { x: number; y: number }>, emptyMessage: string) => {
            let moved = 0;
            setNodes((prev) =>
                prev.map((node) => {
                    const position = placed.get(node.id);
                    if (!position || (position.x === node.position.x && position.y === node.position.y)) return node;
                    moved += 1;
                    return { ...node, position };
                }),
            );
            setContextMenu(null);
            if (!placed.size) message.info(emptyMessage);
            else message.success(t("canvas.projectPage.tidyDone", { count: moved }));
        },
        [message, t],
    );
    const tidyCanvas = useCallback(() => {
        applyTidyLayout(layoutCanvasTidy(nodesRef.current, connectionsRef.current), t("canvas.projectPage.tidyNothing"));
    }, [applyTidyLayout, t]);
    const tidyWorkflow = useCallback(
        (nodeId: string) => {
            applyTidyLayout(layoutWorkflowTidy(nodesRef.current, connectionsRef.current, nodeId), t("canvas.projectPage.tidyWorkflowNothing"));
        },
        [applyTidyLayout, t],
    );

    const resetViewport = useCallback(() => {
        // NB-5: reset-view fits all nodes on screen (empty canvas keeps origin-centered k=1).
        setViewport(fitViewportToNodes(nodesRef.current, size));
        setContextMenu(null);
    }, [size.height, size.width]);

    const focusNode = useCallback(
        (nodeId: string) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node) return;
            setHoverPreviewNodeId(null);
            const target = stableFocusViewportForNode(node, size, viewportRef.current, measureFocusFrame(containerRef.current, nodeId));
            setSelectedNodeIds(new Set([nodeId]));
            setSelectedConnectionId(null);
            setContextMenu(null);

            if (focusAnimRef.current) cancelAnimationFrame(focusAnimRef.current);
            // 统一焦点规则：节点已完整可见时 stableFocus 返回当前 viewport 同一引用，画布完全不动。
            if (target === viewportRef.current) return;
            const start = { ...viewportRef.current };
            const duration = 450;
            const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
            let startTime: number | null = null;
            const step = (now: number) => {
                if (startTime === null) startTime = now;
                const progress = Math.min((now - startTime) / duration, 1);
                const t = easeOutCubic(progress);
                setViewport({ x: start.x + (target.x - start.x) * t, y: start.y + (target.y - start.y) * t, k: start.k + (target.k - start.k) * t });
                focusAnimRef.current = progress < 1 ? requestAnimationFrame(step) : null;
            };
            focusAnimRef.current = requestAnimationFrame(step);
        },
        [size.height, size.width],
    );

    const focusNodeRef = useRef(focusNode);
    useEffect(() => {
        focusNodeRef.current = focusNode;
    }, [focusNode]);

    const focusSelectedNode = useCallback(() => {
        const nodeId = selectedNodeIdsRef.current.values().next().value;
        if (nodeId) focusNode(nodeId);
    }, [focusNode]);

    useEffect(() => () => void (focusAnimRef.current && cancelAnimationFrame(focusAnimRef.current)), []);

    const setZoomScale = useCallback(
        (scale: number) => {
            const nextScale = Math.min(Math.max(scale, 0.05), 5);
            setViewport((prev) => ({
                x: size.width / 2 - ((size.width / 2 - prev.x) / prev.k) * nextScale,
                y: size.height / 2 - ((size.height / 2 - prev.y) / prev.k) * nextScale,
                k: nextScale,
            }));
            setContextMenu(null);
        },
        [size.height, size.width],
    );

    const applyHistory = useCallback((entry: CanvasHistoryEntry) => {
        if (historyCommitTimerRef.current) {
            clearTimeout(historyCommitTimerRef.current);
            historyCommitTimerRef.current = null;
        }
        applyingHistoryRef.current = true;
        setNodes(entry.nodes);
        setConnections(entry.connections);
        setChatSessions(entry.chatSessions);
        setActiveChatId(entry.activeChatId);
        setBackgroundMode(entry.backgroundMode);
        setShowImageInfo(entry.showImageInfo);
        setShowNodeTitles(entry.showNodeTitles);
        setSequence(entry.sequence);
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setTimeout(() => {
            lastHistoryRef.current = entry;
            applyingHistoryRef.current = false;
            setHistoryState({ canUndo: historyRef.current.past.length > 0, canRedo: historyRef.current.future.length > 0 });
        });
    }, []);

    const undoCanvas = useCallback(() => {
        const previous = historyRef.current.past.pop();
        const current = lastHistoryRef.current;
        if (!previous || !current) return;
        historyRef.current.future.push(current);
        applyHistory(previous);
    }, [applyHistory]);

    const redoCanvas = useCallback(() => {
        const next = historyRef.current.future.pop();
        const current = lastHistoryRef.current;
        if (!next || !current) return;
        historyRef.current.past.push(current);
        applyHistory(next);
    }, [applyHistory]);

    const createAndOpenProject = useCallback(() => {
        const id = createProject(t("canvas.defaultTitle", { count: useCanvasStore.getState().projects.length + 1 }));
        navigate(`/canvas/${id}`);
    }, [createProject, navigate, t]);

    const deleteCurrentProject = useCallback(async () => {
        // 删除先进回收站（30 天内可恢复）；写回收站失败时中断删除，不先删后写丢数据。
        const project = useCanvasStore.getState().projects.find((item) => item.id === projectId);
        if (project) {
            try {
                await addProjectToTrash(project);
            } catch (error) {
                message.error(t("history.error.operationFailed", { message: error instanceof Error ? error.message : String(error) }));
                return;
            }
        }
        deleteProjects([projectId]);
        cleanupAssetImages();
        navigate("/canvas");
    }, [cleanupAssetImages, deleteProjects, message, navigate, projectId, t]);

    const exportCurrentProject = useCallback(async () => {
        const project = useCanvasStore.getState().projects.find((item) => item.id === projectId);
        if (!project) return message.error(t("canvas.projectPage.notFound"));
        const hide = message.loading(t("canvas.projectPage.exporting"), 0);
        try {
            const { missing } = await exportCanvasProjects([project], project.title || t("canvas.title"));
            if (missing.length) message.warning(`导出完成，但有 ${missing.length} 个媒体文件读取不到、未打包：${missing.map((item) => item.storageKey).join("、")}`);
            else message.success(t("canvas.projectPage.exported"));
        } catch (error) {
            console.error(error);
            message.error(t("canvas.sidePanel.exportFailed"));
        } finally {
            hide();
        }
    }, [message, projectId, t]);

    const handleCanvasMouseDown = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            setContextMenu(null);
            setBlankMenu(null);
            setConnectionMenu(null);
            setPortMenu(null);
            setNodeCreatePosition(null);
            setHoveredNodeId(null);
            setToolbarNodeId(null);
            setDialogNodeId(null);
            if (pendingConnectionCreateRef.current) cancelPendingConnectionCreate();
            if (event.button !== 0) return;

            const world = screenToCanvas(event.clientX, event.clientY);
            const nextSelectionBox = {
                startWorldX: world.x,
                startWorldY: world.y,
                currentWorldX: world.x,
                currentWorldY: world.y,
                additive: event.shiftKey,
                initialSelectedNodeIds: event.shiftKey ? Array.from(selectedNodeIdsRef.current) : [],
            };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            if (!event.shiftKey) {
                setSelectedNodeIds(new Set());
            }

            setSelectedConnectionId(null);
        },
        [cancelPendingConnectionCreate, screenToCanvas],
    );

    // Selection-only logic shared by the bubbling drag entry point and outer capture handler.
    // Returns the single target ID after the click, or null for multi-selection or deselection, to sync the toolbar.
    const selectNodeByEvent = useCallback((event: Pick<ReactMouseEvent, "shiftKey" | "metaKey" | "ctrlKey">, nodeId: string) => {
        const nextSelected = new Set(selectedNodeIdsRef.current);
        if (event.shiftKey || event.metaKey || event.ctrlKey) {
            if (nextSelected.has(nodeId)) nextSelected.delete(nodeId);
            else nextSelected.add(nodeId);
        } else if (!nextSelected.has(nodeId)) {
            nextSelected.clear();
            nextSelected.add(nodeId);
        }
        setSelectedNodeIds(nextSelected);
        const soloId = nextSelected.size === 1 && nextSelected.has(nodeId) ? nodeId : null;
        setToolbarNodeId(soloId);
        return { nextSelected, soloId };
    }, []);

    // Capture-phase selection lets any inner element, including textarea or iframe, select the node and show its toolbar.
    // It only selects; body onMouseDown still starts dragging, so text selection inside editors does not drag the node.
    // Cache the capture result for the following bubbling drag handler to avoid applying shift-selection twice.
    const pendingSelectionRef = useRef<Set<string> | null>(null);
    const handleNodeSelectCapture = useCallback(
        (event: ReactMouseEvent, nodeId: string) => {
            if (event.button !== 0) return;
            setContextMenu(null);
            setHoveredNodeId(null);
            setSelectedConnectionId(null);
            const { nextSelected } = selectNodeByEvent(event, nodeId);
            pendingSelectionRef.current = nextSelected;
        },
        [selectNodeByEvent],
    );

    // 拖拽启动的共用路径：节点本体拖拽与整选区按框移动（#17）都走这里，
    // 选中分组时成员一并进拖拽集的口径只此一份。
    const startDragWithSelection = useCallback((event: ReactMouseEvent, nextSelected: Set<string>) => {
        const currentNodes = nodesRef.current;
        const dragIds = new Set(nextSelected);
        currentNodes.forEach((node) => {
            if (!nextSelected.has(node.id)) return;
            if (node.type === CanvasNodeType.Group) {
                currentNodes.forEach((child) => {
                    if (child.metadata?.groupId === node.id) dragIds.add(child.id);
                });
            }
        });
        const initialSelectedNodes = new Map(currentNodes.filter((node) => dragIds.has(node.id)).map((node): [string, { x: number; y: number }] => [node.id, { x: node.position.x, y: node.position.y }]));
        dragRef.current = {
            isDraggingNode: true,
            hasMoved: false,
            startX: event.clientX,
            startY: event.clientY,
            initialSelectedNodes,
            movedIds: new Set(initialSelectedNodes.keys()),
            // Alt 起拖的语义是复制（第二批），不再兼任关吸附；非 Alt 起拖后按住 Alt 仍关吸附（原口径）。
            altKey: false,
            altDuplicate: event.altKey,
            altDuplicated: false,
        };
        dragPreviewCacheRef.current = null;
        setDragPreview(null);
        historyPausedRef.current = true;
        nodeDraggingRef.current = true;
        setIsNodeDragging(true);
    }, []);

    // 拖拽对齐吸附（ComfyReel #7）：移动集合包围盒边/中心与静止节点锚线在 6 屏幕像素内吸附；
    // 按住 Alt 临时关闭。预览与松手落点共用同一计算，避免松手跳位。
    const snapDragOffset = useCallback((dx: number, dy: number) => {
        if (dragRef.current.altKey) return { dx, dy, guides: [] as SnapGuide[] };
        const initialPositions = dragRef.current.initialSelectedNodes;
        const moving: Array<{ x: number; y: number; width: number; height: number }> = [];
        const statics: Array<{ x: number; y: number; width: number; height: number }> = [];
        for (const node of nodesRef.current) {
            const initial = initialPositions.get(node.id);
            if (initial) moving.push({ x: initial.x, y: initial.y, width: node.width, height: node.height });
            else statics.push({ x: node.position.x, y: node.position.y, width: node.width, height: node.height });
        }
        return computeSnapOffset(moving, statics, dx, dy, 6 / viewportRef.current.k);
    }, []);

    const handleNodeMouseDown = useCallback(
        (event: ReactMouseEvent, nodeId: string) => {
            event.stopPropagation();
            // Interactive controls keep their native behavior, so pressing them must not start dragging the node.
            // Plugin nodes mark their own controls with [data-canvas-no-drag] when they are not native form elements.
            const target = event.target as HTMLElement | null;
            if (target?.closest("input,textarea,select,button,a,label,[contenteditable='true'],[data-canvas-no-drag]")) return;
            // Capture already selected the node; this only starts dragging, with a fallback selection if capture did not run.
            const nextSelected = pendingSelectionRef.current ?? selectNodeByEvent(event, nodeId).nextSelected;
            pendingSelectionRef.current = null;
            startDragWithSelection(event, nextSelected);
        },
        [selectNodeByEvent, startDragWithSelection],
    );

    // 整选区按框移动（#17）：拖选区框边缘 = 拖整个选区，不改变选中集。
    const handleSelectionFrameDragStart = useCallback(
        (event: ReactMouseEvent) => {
            if (event.button !== 0) return;
            startDragWithSelection(event, new Set(selectedNodeIdsRef.current));
        },
        [startDragWithSelection],
    );

    // 拖加号连整个选区（#17）：按下记选区快照，拖拽线跟随鼠标，松手落点逐节点过准入。
    const handleSelectionConnectStart = useCallback(
        (event: ReactMouseEvent) => {
            if (event.button !== 0) return;
            const ids = new Set(selectedNodeIdsRef.current);
            if (!ids.size) return;
            selectionConnectIdsRef.current = ids;
            setSelectionConnectIds(ids);
            setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            setSelectedConnectionId(null);
        },
        [screenToCanvas],
    );

    // 选区连线落点：光标下最上层、且不在选区内的节点（几何命中，准入在松手时逐节点判定）。
    const getSelectionConnectTarget = useCallback(
        (clientX: number, clientY: number, selectedIds: Set<string>) => {
            const world = screenToCanvas(clientX, clientY);
            for (let index = nodesRef.current.length - 1; index >= 0; index -= 1) {
                const node = nodesRef.current[index];
                if (selectedIds.has(node.id)) continue;
                if (world.x >= node.position.x && world.x <= node.position.x + node.width && world.y >= node.position.y && world.y <= node.position.y + node.height) return node;
            }
            return null;
        },
        [screenToCanvas],
    );

    const finishNodeDrag = useCallback((clientX?: number, clientY?: number) => {
        if (rafRef.current) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
        if (!dragRef.current.isDraggingNode) return;

        // 无坐标的结束路径（blur/pointercancel）退回最后一帧预览偏移提交，落点与此前逐帧写入时一致。
        const lastPreviewOffset = dragPreviewCacheRef.current;
        dragPreviewCacheRef.current = null;
        setDragPreview(null);
        const wasClick = !dragRef.current.hasMoved && dragRef.current.initialSelectedNodes.size === 1;
        const clickedNodeId = dragRef.current.initialSelectedNodes.keys().next().value;
        const currentViewport = viewportRef.current;
        const rawDx = clientX == null ? (lastPreviewOffset?.dx ?? 0) : (clientX - dragRef.current.startX) / currentViewport.k;
        const rawDy = clientY == null ? (lastPreviewOffset?.dy ?? 0) : (clientY - dragRef.current.startY) / currentViewport.k;
        // 松手落点按同一吸附口径现算（Alt 状态由拖动中记录），与预览辅助线一致、不跳位。
        const { dx, dy } = snapDragOffset(rawDx, rawDy);
        setSnapGuides([]);
        const initialPositions = dragRef.current.initialSelectedNodes;
        const movedIds = dragRef.current.movedIds;

        historyPausedRef.current = false;
        nodeDraggingRef.current = false;
        setIsNodeDragging(false);
        setDropTargetGroupId(null);
        if (dragRef.current.hasMoved && ((clientX != null && clientY != null) || lastPreviewOffset)) {
            setNodes((prev) => {
                const moved = prev.map((node) => {
                    const initial = initialPositions.get(node.id);
                    return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
                });
                const targetGroup = findGroupDropTarget(movedIds, moved);
                // 分组框随成员（#17）：落位/归组定稿后统一重算框，成员拖出后原框收缩、拖入后新框长大。
                if (targetGroup) return fitGroupFrames(snapNodesIntoGroup(movedIds, moved, targetGroup));
                return fitGroupFrames(
                    moved.map((node) => {
                        if (!movedIds.has(node.id) || node.type === CanvasNodeType.Group) return node;
                        const groupId = findContainingGroupId(node, moved);
                        if (node.metadata?.groupId === groupId) return node;
                        return { ...node, metadata: { ...node.metadata, groupId } };
                    }),
                );
            });
        }

        dragRef.current.isDraggingNode = false;
        dragRef.current.hasMoved = false;
        dragRef.current.initialSelectedNodes = new Map();
        dragRef.current.movedIds = new Set();
        if (wasClick && clickedNodeId && !connectingParamsRef.current) {
            const clickedNode = nodesRef.current.find((node) => node.id === clickedNodeId);
            const clickedDefinition = clickedNode ? getNodeDefinition(clickedNode.type) : undefined;
            if (clickedDefinition?.hidePanel) {
                // Clicking a display-only plugin node selects it without opening a lower panel.
                setDialogNodeId((current) => (current === clickedNodeId ? current : null));
            } else if (clickedNode && clickedDefinition && clickedNode.type !== CanvasNodeType.Group) {
                setDialogNodeId(clickedNodeId);
                if (useConfigStore.getState().config.autoFocusOnSelect) {
                    // Wait for the generation panel to render so centering accounts for it.
                    requestAnimationFrame(() => focusNodeRef.current(clickedNodeId));
                }
            }
        }
    }, [snapDragOffset]);

    const handleGlobalMouseMove = useCallback(
        (event: MouseEvent) => {
            const currentViewport = viewportRef.current;

            if (dragRef.current.isDraggingNode) {
                dragRef.current.altKey = event.altKey && !dragRef.current.altDuplicate && !dragRef.current.altDuplicated;
                if (dragRef.current.altDuplicate && (Math.abs(event.clientX - dragRef.current.startX) > 3 || Math.abs(event.clientY - dragRef.current.startY) > 3)) {
                    // Alt 拖动复制：原地复制整个拖拽集，之后拖的是副本、原节点留在原地。
                    const result = duplicateSelectedNodes({ x: 0, y: 0 }, new Set(dragRef.current.initialSelectedNodes.keys()));
                    dragRef.current.altDuplicate = false;
                    dragRef.current.altDuplicated = true;
                    if (result) {
                        dragRef.current.initialSelectedNodes = new Map(result.nodes.map((node) => [node.id, { x: node.position.x, y: node.position.y }]));
                        dragRef.current.movedIds = new Set(result.selectedIds);
                    }
                }
                const rawDx = (event.clientX - dragRef.current.startX) / currentViewport.k;
                const rawDy = (event.clientY - dragRef.current.startY) / currentViewport.k;
                const { dx, dy, guides } = snapDragOffset(rawDx, rawDy);
                const initialPositions = dragRef.current.initialSelectedNodes;
                const movedIds = dragRef.current.movedIds;
                if (Math.abs(event.clientX - dragRef.current.startX) > 3 || Math.abs(event.clientY - dragRef.current.startY) > 3) {
                    dragRef.current.hasMoved = true;
                }

                // Drop-target detection and the drag preview both run once per frame; mousemove can fire far more often than the display refreshes.
                // The preview only feeds the render layer (renderNodes) and the drop-target check; nodes state is committed once on mouse-up.
                if (rafRef.current) cancelAnimationFrame(rafRef.current);
                rafRef.current = requestAnimationFrame(() => {
                    const base = nodesRef.current;
                    const previewNodes = applyDragOffset(base, initialPositions, dx, dy);
                    dragPreviewCacheRef.current = { base, nodes: previewNodes, dx, dy };
                    setDropTargetGroupId(findGroupDropTarget(movedIds, previewNodes)?.id || null);
                    setSnapGuides(guides);
                    setDragPreview({ dx, dy });
                    rafRef.current = null;
                });
                return;
            }

            if (selectionConnectIdsRef.current) {
                setMouseWorld(screenToCanvas(event.clientX, event.clientY));
                return;
            }

            if (connectingParamsRef.current && !pendingConnectionCreateRef.current) {
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, connectingParamsRef.current);
                connectionTargetNodeIdRef.current = dropTarget.nodeId;
                setConnectionTargetNodeId(dropTarget.nodeId);
                setConnectionInvalidTarget(dropTarget.invalidNodeId && dropTarget.invalidReason ? { nodeId: dropTarget.invalidNodeId, reason: dropTarget.invalidReason } : null);
                setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            }

            if (reconnectParamsRef.current && !pendingConnectionCreateRef.current) {
                const handle = getReconnectHandle(reconnectParamsRef.current);
                if (handle) {
                    const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, handle, reconnectParamsRef.current.connectionId);
                    connectionTargetNodeIdRef.current = dropTarget.nodeId;
                    setConnectionTargetNodeId(dropTarget.nodeId);
                    setConnectionInvalidTarget(dropTarget.invalidNodeId && dropTarget.invalidReason ? { nodeId: dropTarget.invalidNodeId, reason: dropTarget.invalidReason } : null);
                    setMouseWorld(screenToCanvas(event.clientX, event.clientY));
                }
            }
        },
        [duplicateSelectedNodes, finishNodeDrag, getConnectionDropTarget, getReconnectHandle, screenToCanvas, snapDragOffset],
    );

    const handleGlobalPointerMove = useCallback(
        (event: PointerEvent) => {
            const currentSelection = selectionBoxRef.current;
            if (!currentSelection) return;

            if (event.buttons === 0) {
                selectionBoxRef.current = null;
                setSelectionBox(null);
                return;
            }

            const world = screenToCanvas(event.clientX, event.clientY);
            const rectX = Math.min(currentSelection.startWorldX, world.x);
            const rectY = Math.min(currentSelection.startWorldY, world.y);
            const rectW = Math.abs(world.x - currentSelection.startWorldX);
            const rectH = Math.abs(world.y - currentSelection.startWorldY);
            const nextSelected = new Set<string>(currentSelection.additive ? currentSelection.initialSelectedNodeIds : []);

            nodesRef.current
                .forEach((node) => {
                    const intersects = rectX < node.position.x + node.width && rectX + rectW > node.position.x && rectY < node.position.y + node.height && rectY + rectH > node.position.y;

                    if (intersects) nextSelected.add(node.id);
                });

            const nextSelectionBox = { ...currentSelection, currentWorldX: world.x, currentWorldY: world.y };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            setSelectedNodeIds(nextSelected);
        },
        [screenToCanvas],
    );

    const handleGlobalMouseUp = useCallback(
        (event: MouseEvent) => {
            finishNodeDrag(event.clientX, event.clientY);

            selectionBoxRef.current = null;
            setSelectionBox(null);

            if (pendingConnectionCreateRef.current) return;

            if (selectionConnectIdsRef.current) {
                const selectedIds = selectionConnectIdsRef.current;
                selectionConnectIdsRef.current = null;
                setSelectionConnectIds(null);
                const target = getSelectionConnectTarget(event.clientX, event.clientY, selectedIds);
                if (target) {
                    const plan = planSelectionConnections(selectedIds, target.id, nodesRef.current, connectionsRef.current);
                    if (plan.add.length) {
                        setConnections((prev) => [...prev, ...plan.add.map((edge) => ({ id: nanoid(), ...edge }))]);
                    }
                    if (plan.add.length && plan.skipped.length) {
                        message.warning(t("canvas.groupActions.connectPartial", { added: plan.add.length, skipped: plan.skipped.length, message: plan.skipped[0].message }));
                    } else if (plan.add.length) {
                        message.success(t("canvas.groupActions.connectDone", { count: plan.add.length }));
                    } else {
                        message.warning(t("canvas.groupActions.connectNone", { message: plan.skipped[0]?.message || "" }));
                    }
                }
                return;
            }

            const currentReconnect = reconnectParamsRef.current;
            if (currentReconnect) {
                const handle = getReconnectHandle(currentReconnect);
                if (handle) {
                    const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, handle, currentReconnect.connectionId);
                    if (dropTarget.nodeId) {
                        const pair = resolveConnectionPair(handle.nodeId, dropTarget.nodeId, nodesRef.current, handle.handleType);
                        const validation = pair ? validateConnection(pair.fromNodeId, pair.toNodeId, nodesRef.current, connectionsRef.current, { excludeConnectionId: currentReconnect.connectionId }) : null;
                        if (validation?.ok) {
                            // 重连只换端点、保留原连线 id：选中态、引用顺序等按节点 id 的引用都不受影响，变更面最小。
                            const after = connectionsRef.current.map((conn) => (conn.id === currentReconnect.connectionId ? { ...conn, fromNodeId: validation.fromNodeId, toNodeId: validation.toNodeId } : conn));
                            const old = connectionsRef.current.find((conn) => conn.id === currentReconnect.connectionId);
                            if (old && (old.fromNodeId !== validation.fromNodeId || old.toNodeId !== validation.toNodeId)) {
                                applyMentionRewrite([{ fromNodeId: old.fromNodeId, toNodeId: old.toNodeId }], after);
                            }
                            setConnections(after);
                        } else if (validation) {
                            warnConnectionRejected(validation);
                        }
                    } else if (dropTarget.invalidNodeId && dropTarget.invalidReason) {
                        warnConnectionReason(dropTarget.invalidReason, dropTarget.invalidDetail);
                    }
                    // 落空或非法都回弹：不改任何连线，拖拽线随状态清空消失。
                }
                setReconnect(null);
                return;
            }

            const currentConnection = connectingParamsRef.current;
            if (currentConnection) {
                // 单击端口（未拖动）弹菜单选连节点；拖动仍走原拖线落点逻辑。
                const press = connectStartRef.current;
                connectStartRef.current = null;
                if (press && press.handle.nodeId === currentConnection.nodeId && press.handle.handleType === currentConnection.handleType && Math.hypot(event.clientX - press.x, event.clientY - press.y) < 6 && Date.now() - press.at < 600) {
                    setPortMenu({ x: event.clientX, y: event.clientY, handle: currentConnection });
                    setConnecting(null);
                    return;
                }
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, currentConnection);
                if (dropTarget.nodeId) {
                    connectNodes(currentConnection, dropTarget.nodeId);
                    setConnecting(null);
                } else if (dropTarget.invalidNodeId && dropTarget.invalidReason) {
                    warnConnectionReason(dropTarget.invalidReason, dropTarget.invalidDetail);
                    setConnecting(null);
                } else if (dropTarget.isNearNode) {
                    setConnecting(null);
                } else {
                    setMouseWorld(screenToCanvas(event.clientX, event.clientY));
                    setPendingConnectionCreate({ connection: currentConnection, position: screenToCanvas(event.clientX, event.clientY) });
                }
            }
        },
        [applyMentionRewrite, connectNodes, finishNodeDrag, getConnectionDropTarget, getReconnectHandle, getSelectionConnectTarget, message, screenToCanvas, setConnecting, setReconnect, t, warnConnectionReason, warnConnectionRejected],
    );

    useEffect(() => {
        const handlePointerUp = (event: PointerEvent) => finishNodeDrag(event.clientX, event.clientY);
        const cancelNodeDrag = () => {
            finishNodeDrag();
            // 触摸被系统手势打断（pointercancel）时框选也要收尾，不留悬空选框。
            selectionBoxRef.current = null;
            setSelectionBox(null);
        };
        window.addEventListener("mousemove", handleGlobalMouseMove);
        window.addEventListener("mouseup", handleGlobalMouseUp);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", cancelNodeDrag);
        window.addEventListener("blur", cancelNodeDrag);
        window.addEventListener("pointermove", handleGlobalPointerMove);
        // 触摸/笔（#13 触摸框选与拖拽）：兼容鼠标事件在触摸移动期不触发，把非鼠标指针的
        // move/up 转给同一套拖节点/拖线/框选收尾逻辑；鼠标指针走原 mousemove/mouseup，不双触发。
        const handleTouchPointerMove = (event: PointerEvent) => {
            if (event.pointerType !== "mouse") handleGlobalMouseMove(event);
        };
        const handleTouchPointerUp = (event: PointerEvent) => {
            if (event.pointerType !== "mouse") handleGlobalMouseUp(event);
        };
        window.addEventListener("pointermove", handleTouchPointerMove);
        window.addEventListener("pointerup", handleTouchPointerUp);
        return () => {
            window.removeEventListener("mousemove", handleGlobalMouseMove);
            window.removeEventListener("mouseup", handleGlobalMouseUp);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", cancelNodeDrag);
            window.removeEventListener("blur", cancelNodeDrag);
            window.removeEventListener("pointermove", handleGlobalPointerMove);
            window.removeEventListener("pointermove", handleTouchPointerMove);
            window.removeEventListener("pointerup", handleTouchPointerUp);
        };
    }, [finishNodeDrag, handleGlobalMouseMove, handleGlobalMouseUp, handleGlobalPointerMove]);

    // 上传立即占位（ComfyReel #8）：文件一选定就落 loading 节点（标题=文件名、面上「上传中」），
    // 上传完成原地替换内容/尺寸（中心不变），失败节点转 error 态带原文 + toast，不再静默无节点。
    const insertUploadPlaceholder = useCallback((type: CanvasNodeType.Image | CanvasNodeType.Video | CanvasNodeType.Audio, file: File, position: Position) => {
        const spec = NODE_DEFAULT_SIZE[type];
        const id = `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        setNodes((prev) => [
            ...prev,
            {
                id,
                type,
                title: file.name,
                position: { x: position.x - spec.width / 2, y: position.y - spec.height / 2 },
                width: spec.width,
                height: spec.height,
                metadata: { status: NODE_STATUS_LOADING, uploading: true },
            },
        ]);
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        return id;
    }, []);
    const failUploadPlaceholder = useCallback(
        (id: string, file: File, error: unknown) => {
            const detail = scrubPresentedErrorText(error instanceof Error ? error.message : String(error));
            setNodes((prev) => prev.map((node) => (node.id === id ? { ...node, metadata: { ...node.metadata, status: node.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, uploading: undefined, errorDetails: detail } } : node)));
            message.error(t("canvas.projectPage.uploadFailed", { name: file.name, error: detail }));
        },
        [message, t],
    );

    const createImageFileNode = useCallback(
        async (file: File, position: Position) => {
            const id = insertUploadPlaceholder(CanvasNodeType.Image, file, position);
            try {
                const image = await uploadImage(file);
                const size = fitNodeSize(image.width, image.height);
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === id
                            ? { ...node, position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 }, width: size.width, height: size.height, metadata: imageMetadata(image) }
                            : node,
                    ),
                );
                setDialogNodeId(id);
                return true;
            } catch (error) {
                failUploadPlaceholder(id, file, error);
                return false;
            }
        },
        [failUploadPlaceholder, insertUploadPlaceholder],
    );

    const createVideoFileNode = useCallback(
        async (file: File, position: Position) => {
            const id = insertUploadPlaceholder(CanvasNodeType.Video, file, position);
            try {
                const video = await uploadMediaFile(file, "video");
                const size = fitNodeSize(video.width || 1280, video.height || 720, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === id
                            ? { ...node, position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 }, width: size.width, height: size.height, metadata: videoMetadata(video) }
                            : node,
                    ),
                );
                setDialogNodeId(id);
                return true;
            } catch (error) {
                failUploadPlaceholder(id, file, error);
                return false;
            }
        },
        [failUploadPlaceholder, insertUploadPlaceholder],
    );

    const createAudioFileNode = useCallback(
        async (file: File, position: Position) => {
            const id = insertUploadPlaceholder(CanvasNodeType.Audio, file, position);
            try {
                const audio = await uploadMediaFile(file, "audio");
                setNodes((prev) => prev.map((node) => (node.id === id ? { ...node, metadata: audioMetadata(audio) } : node)));
                return true;
            } catch (error) {
                failUploadPlaceholder(id, file, error);
                return false;
            }
        },
        [failUploadPlaceholder, insertUploadPlaceholder],
    );

    const createTextNodeFromClipboard = useCallback(
        (text: string) => {
            const trimmed = text.trim();
            if (!trimmed) return false;

            const node = {
                ...createCanvasNode(CanvasNodeType.Text, getCanvasCenter(), { content: trimmed, status: NODE_STATUS_SUCCESS }),
                title: trimmed.slice(0, 32) || t("canvas.projectPage.clipboardText"),
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
            setContextMenu(null);
            setDialogNodeId(node.id);
            return true;
        },
        [getCanvasCenter, t],
    );

    const pasteSystemClipboard = useCallback(async () => {
        // 读取失败（权限被拒等）由 readSystemClipboard 落成 denied 结果，这里给可见提示，不留未捕获异常。
        // 返回是否已处理（粘贴成功或已显形提示）；空剪贴板返回 false 由调用方提示，不静默无反应。
        const result = await readSystemClipboard();
        if (result.kind === "image") {
            // 占位节点立即上画布；成功提示等上传真完成，失败由占位节点 error 态 + toast 显形。
            if (await createImageFileNode(result.file, getCanvasCenter())) message.success(t("canvas.projectPage.clipboardImageAdded"));
            return true;
        }
        if (result.kind === "text") {
            if (createTextNodeFromClipboard(result.text)) message.success(t("canvas.projectPage.clipboardTextAdded"));
            return true;
        }
        if (result.kind === "denied") {
            message.warning(t("canvas.projectPage.clipboardReadDenied"));
            return true;
        }
        return false;
    }, [createImageFileNode, createTextNodeFromClipboard, getCanvasCenter, message, t]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || target?.closest("[contenteditable='true'],[data-canvas-no-zoom],[data-canvas-shortcuts-ignore],.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown")) return;

            const key = event.key.toLowerCase();
            const isModifierShortcut = event.metaKey || event.ctrlKey;

            if (isModifierShortcut && key === "c" && window.getSelection()?.toString()) return;

            if (isModifierShortcut && !event.altKey && key === "z") {
                event.preventDefault();
                if (event.shiftKey) redoCanvas();
                else undoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "y") {
                event.preventDefault();
                redoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "a") {
                event.preventDefault();
                setSelectedNodeIds(new Set(nodesRef.current.map((node) => node.id)));
                setSelectedConnectionId(null);
                setContextMenu(null);
                setSelectionBox(null);
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "g") {
                if (event.shiftKey) {
                    if (canUngroupSelectedNodes(selectedNodeIdsRef.current, nodesRef.current)) {
                        event.preventDefault();
                        ungroupSelection();
                    }
                    return;
                }
                if (canGroupSelectedNodes(selectedNodeIdsRef.current, nodesRef.current)) {
                    event.preventDefault();
                    groupSelection();
                }
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "c") {
                event.preventDefault();
                copySelectedNodes();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "v") {
                event.preventDefault();
                void pasteCopiedNodes().then(async (pasted) => {
                    if (!pasted && !(await pasteSystemClipboard())) message.info(t("canvas.shell.pasteEmpty"));
                });
                return;
            }

            // 第二批新增快捷键（Tab 新建/Ctrl+D 复制/Ctrl+Alt+G 合并组/Ctrl+L 连线/Ctrl+F 搜索/
            // V/H 工具/Ctrl+0 适应画布/. 适应选中）：分类在 canvas-shell-actions，与上方既有分支互斥。
            const shellAction = classifyShellShortcut(event);
            if (shellAction) {
                event.preventDefault();
                if (shellAction === "createNode") {
                    setBlankMenu(null);
                    setNodeCreatePosition(lastMouseWorldRef.current || getCanvasCenter());
                } else if (shellAction === "duplicateSelection") {
                    if (selectedNodeIdsRef.current.size) duplicateSelectedNodes();
                    else message.warning(t("canvas.shell.duplicateNeedSelection"));
                } else if (shellAction === "mergeGroups") {
                    mergeSelectedGroups();
                } else if (shellAction === "connectMode") {
                    startKeyboardConnect();
                } else if (shellAction === "searchNodes") {
                    closeFloatingPanels();
                    if (useAgentStore.getState().panelOpen && !useAgentStore.getState().panelPinned) toggleAgentPanel();
                    setNodeSearchQuery("");
                    setNodeSearchOpen(true);
                } else if (shellAction === "toolSelect") {
                    setCanvasTool("select");
                } else if (shellAction === "toolPan") {
                    setCanvasTool("pan");
                } else if (shellAction === "fitCanvas") {
                    resetViewport();
                } else if (shellAction === "tidyCanvas") {
                    tidyCanvas();
                } else if (shellAction === "fitSelection") {
                    const selected = nodesRef.current.filter((node) => selectedNodeIdsRef.current.has(node.id));
                    if (selected.length) setViewport(fitViewportToNodes(selected, size));
                    else message.info(t("canvas.shell.fitSelectionNeedSelection"));
                }
                return;
            }

            if (event.key === "Delete" || event.key === "Backspace") {
                if (selectedNodeIdsRef.current.size) {
                    requestDeleteNodes(new Set(selectedNodeIdsRef.current));
                } else if (selectedConnectionId) {
                    deleteConnection(selectedConnectionId);
                }
            }

            if (event.key === "Escape") {
                setSelectedNodeIds(new Set());
                setSelectedConnectionId(null);
                setContextMenu(null);
                setNodeCreatePosition(null);
                setSelectionBox(null);
                setConnecting(null);
                setReconnect(null);
                setHoveredNodeId(null);
                setToolbarNodeId(null);
                setDialogNodeId(null);
                setInfoNodeId(null);
                setCropNodeId(null);
                setMaskEditNodeId(null);
                setPendingConnectionCreate(null);
                setBlankMenu(null);
                setConnectionMenu(null);
                setPortMenu(null);
                setNodeSearchOpen(false);
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [closeFloatingPanels, copySelectedNodes, deleteConnection, duplicateSelectedNodes, getCanvasCenter, groupSelection, mergeSelectedGroups, message, pasteCopiedNodes, pasteSystemClipboard, redoCanvas, requestDeleteNodes, resetViewport, selectedConnectionId, setConnecting, setReconnect, size, startKeyboardConnect, t, tidyCanvas, toggleAgentPanel, undoCanvas, ungroupSelection]);

    // Space 按住平移（第二批）：捕获阶段接管画布内左键拖动（含节点上方），不触发节点拖拽/框选；
    // 面板、菜单、输入控件内不接管。xhcy-canvas 的背景 Space 平移被 stopPropagation 挡住，不会双重平移。
    useEffect(() => {
        // 空格平移的 rAF 合并：pointermove 只记最新 viewport，帧内多次移动只 setViewport 一次。
        let panFrame: number | null = null;
        let pendingViewport: ViewportTransform | null = null;
        const flushPendingViewport = () => {
            if (panFrame !== null) {
                cancelAnimationFrame(panFrame);
                panFrame = null;
            }
            if (pendingViewport) {
                setViewport(pendingViewport);
                pendingViewport = null;
            }
        };
        const isEditableTarget = (target: EventTarget | null) => {
            const element = target instanceof Element ? target : null;
            return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || Boolean(element?.closest("[contenteditable='true'],.ant-modal,.ant-popover,.ant-dropdown"));
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.code !== "Space" || isEditableTarget(event.target)) return;
            event.preventDefault();
            spacePanRef.current.held = true;
        };
        const onKeyUp = (event: KeyboardEvent) => {
            if (event.code === "Space") spacePanRef.current.held = false;
        };
        const onPointerDown = (event: PointerEvent) => {
            if (!spacePanRef.current.held || event.button !== 0) return;
            const container = containerRef.current;
            const target = event.target instanceof Element ? event.target : null;
            if (!container || !target || !container.contains(target)) return;
            if (target.closest("[data-node-panel],[data-canvas-no-zoom],[data-canvas-shortcuts-ignore],input,textarea,select,button,a,[contenteditable='true']")) return;
            event.preventDefault();
            event.stopPropagation();
            spacePanRef.current.panning = { startX: event.clientX, startY: event.clientY, viewportX: viewportRef.current.x, viewportY: viewportRef.current.y };
            beginCanvasInteraction();
            setContextMenu(null);
            setBlankMenu(null);
            setConnectionMenu(null);
            setPortMenu(null);
            document.body.style.cursor = "grabbing";
        };
        const onPointerMove = (event: PointerEvent) => {
            const panning = spacePanRef.current.panning;
            if (!panning) return;
            const next = { ...viewportRef.current, x: panning.viewportX + event.clientX - panning.startX, y: panning.viewportY + event.clientY - panning.startY };
            viewportRef.current = next;
            pendingViewport = next;
            if (panFrame === null) {
                panFrame = requestAnimationFrame(() => {
                    panFrame = null;
                    if (pendingViewport) {
                        setViewport(pendingViewport);
                        pendingViewport = null;
                    }
                });
            }
        };
        const endPan = () => {
            if (!spacePanRef.current.panning) return;
            spacePanRef.current.panning = null;
            // 松手时同步落最后一帧位置，不等 rAF，避免平移终点丢一帧。
            flushPendingViewport();
            endCanvasInteraction();
            document.body.style.cursor = "";
        };
        const onBlur = () => {
            spacePanRef.current.held = false;
            endPan();
        };
        window.addEventListener("keydown", onKeyDown);
        window.addEventListener("keyup", onKeyUp);
        window.addEventListener("pointerdown", onPointerDown, true);
        window.addEventListener("pointermove", onPointerMove, true);
        window.addEventListener("pointerup", endPan, true);
        window.addEventListener("pointercancel", endPan, true);
        window.addEventListener("blur", onBlur);
        return () => {
            if (panFrame !== null) cancelAnimationFrame(panFrame);
            if (spacePanRef.current.panning) {
                spacePanRef.current.panning = null;
                endCanvasInteraction();
            }
            window.removeEventListener("keydown", onKeyDown);
            window.removeEventListener("keyup", onKeyUp);
            window.removeEventListener("pointerdown", onPointerDown, true);
            window.removeEventListener("pointermove", onPointerMove, true);
            window.removeEventListener("pointerup", endPan, true);
            window.removeEventListener("pointercancel", endPan, true);
            window.removeEventListener("blur", onBlur);
        };
    }, []);

    const handleConnectStart = useCallback(
        (event: ReactMouseEvent, nodeId: string, handleType: "source" | "target") => {
            event.stopPropagation();
            connectStartRef.current = { x: event.clientX, y: event.clientY, at: Date.now(), handle: { nodeId, handleType } };
            setPortMenu(null);
            setBlankMenu(null);
            setConnectionMenu(null);
            setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            setReconnect(null);
            setConnecting({ nodeId, handleType });
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
            setSelectedConnectionId(null);
        },
        [screenToCanvas, setConnecting, setReconnect],
    );

    const handleReconnectStart = useCallback(
        (event: ReactMouseEvent, connectionId: string, end: "from" | "to") => {
            event.stopPropagation();
            setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            setConnecting(null);
            setReconnect({ connectionId, end });
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
            setSelectedConnectionId(connectionId);
            setSelectedNodeIds(new Set());
            setContextMenu(null);
        },
        [screenToCanvas, setConnecting, setReconnect],
    );

    // resize 的 rAF 合并：mousemove 只记最新尺寸，帧内多次移动只 setNodes 一次；
    // 松手（handleNodeResizeEnd）同步落最后一帧再重算分组框，终点尺寸不丢。
    const pendingResizeRef = useRef(new Map<string, { width: number; height: number; position?: Position }>());
    const resizeFrameRef = useRef<number | null>(null);
    const flushPendingResize = useCallback(() => {
        if (resizeFrameRef.current !== null) {
            cancelAnimationFrame(resizeFrameRef.current);
            resizeFrameRef.current = null;
        }
        if (!pendingResizeRef.current.size) return;
        const pending = new Map(pendingResizeRef.current);
        pendingResizeRef.current.clear();
        setNodes((prev) =>
            prev.map((node) => {
                const next = pending.get(node.id);
                if (!next) return node;
                // 文本节点手动拖拽 = 用户尺寸：关自适应，之后编辑/外部更新都不再改尺寸，
                // 直到悬停工具栏「恢复自适应」（restoreTextAutoSize）。
                return node.type === CanvasNodeType.Text ? manualTextNodeResize(node, next.width, next.height, next.position) : { ...node, width: next.width, height: next.height, position: next.position || node.position };
            }),
        );
    }, []);
    const handleNodeResize = useCallback(
        (nodeId: string, width: number, height: number, position?: Position) => {
            pendingResizeRef.current.set(nodeId, { width, height, position });
            if (resizeFrameRef.current === null) {
                resizeFrameRef.current = requestAnimationFrame(() => {
                    resizeFrameRef.current = null;
                    flushPendingResize();
                });
            }
        },
        [flushPendingResize],
    );

    const handleNodeResizeStart = useCallback(() => {
        setIsNodeResizing(true);
    }, []);
    const handleNodeResizeEnd = useCallback(() => {
        flushPendingResize();
        setIsNodeResizing(false);
        // 成员缩放后分组框随成员重算（#17）。
        setNodes((prev) => fitGroupFrames(prev));
    }, [flushPendingResize]);

    const toggleNodeFreeResize = useCallback((nodeId: string) => {
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                const freeResize = !node.metadata?.freeResize;
                if (freeResize || node.type !== CanvasNodeType.Image) return { ...node, metadata: { ...node.metadata, freeResize } };
                const ratio = (node.metadata?.naturalWidth || node.width) / (node.metadata?.naturalHeight || node.height || 1);
                const height = node.width / ratio;
                return { ...node, height, position: { x: node.position.x, y: node.position.y + node.height / 2 - height / 2 }, metadata: { ...node.metadata, freeResize } };
            }),
        );
    }, []);

    // 恢复文本自适应：只写回开关，尺寸由 textAutoSize 收敛 effect 按当前内容同帧对齐。
    const restoreTextAutoSize = useCallback((nodeId: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId && node.type === CanvasNodeType.Text ? { ...node, metadata: { ...node.metadata, textAutoSize: true } } : node)));
    }, []);

    const handleNodeContentChange = useCallback((nodeId: string, content: string) => {
        setNodes((prev) =>
            prev.map((node) =>
                node.id === nodeId
                    ? { ...node, metadata: { ...node.metadata, content, texts: node.metadata?.texts?.map((text) => (text.id === node.metadata?.primaryTextId ? { ...text, content } : text)) } }
                    : node,
            ),
        );
    }, []);

    const handleNodeMetadataChange = useCallback((nodeId: string, patch: Partial<CanvasNodeMetadata>) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...patch } } : node)));
    }, []);

    // 「输入已变」徽标的一键重生成（N5）：回到产出该结果的 owner，按其当前输入走既有生成路径重新生成。
    const handleRegenerateStaleNode = useCallback(
        (node: CanvasNodeData) => {
            const owner = resolveInputOwner(node, nodesRef.current, connectionsRef.current);
            const prompt = (owner.metadata?.composerContent ?? owner.metadata?.prompt ?? "").trim();
            void handleGenerateNode(owner.id, generationModeForResultNode(node), prompt);
        },
        [handleGenerateNode],
    );

    // 「输入已变」徽标的忽略（N5）：以当前输入为新基线写回指纹，徽标即灭；之后输入再变仍会重新亮起。
    const handleDismissStaleNode = useCallback(
        (node: CanvasNodeData) => {
            const [current] = currentInputFingerprints(node, nodesRef.current, connectionsRef.current, effectiveConfig, buildNodeGenerationContext);
            if (current) handleNodeMetadataChange(node.id, { inputFingerprint: current });
        },
        [effectiveConfig, handleNodeMetadataChange],
    );

    const handleNodeTitleChange = useCallback((nodeId: string, title: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, title } : node)));
    }, []);

    const toggleBatchExpanded = useCallback((nodeId: string) => {
        setExpandedBatchNodeIds((current) => {
            const next = new Set(current);
            if (next.has(nodeId)) next.delete(nodeId);
            else next.add(nodeId);
            return next;
        });
    }, []);

    const setBatchPrimary = useCallback((nodeId: string, itemId: string) => {
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                if (node.type === CanvasNodeType.Text) {
                    const text = node.metadata?.texts?.find((item) => item.id === itemId);
                    return text?.content ? { ...node, metadata: { ...node.metadata, content: text.content, primaryTextId: text.id } } : node;
                }
                if (node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) return setStackPrimary(node, itemId);
                const image = node.metadata?.images?.find((item) => item.id === itemId);
                if (!image?.content) return node;
                const edge = Math.max(node.width, node.height);
                const size = node.metadata?.freeResize ? { width: node.width, height: node.height } : fitNodeSize(image.naturalWidth, image.naturalHeight, edge, edge);
                return {
                    ...node,
                    position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 },
                    ...size,
                    metadata: {
                        ...node.metadata,
                        content: image.content,
                        storageKey: image.storageKey,
                        naturalWidth: image.naturalWidth,
                        naturalHeight: image.naturalHeight,
                        bytes: image.bytes,
                        mimeType: image.mimeType,
                        primaryImageId: image.id,
                    },
                };
            }),
        );
    }, []);

    const duplicateBatchImage = useCallback((node: CanvasNodeData, imageId: string) => {
        // 视频/音频堆叠槽位复制为独立节点（与图片批次复制同口径）。
        if (node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) {
            const slot = stackSlots(node).find((item) => item.id === imageId);
            if (!slot?.content) return;
            const id = nanoid();
            const copy: CanvasNodeData = {
                id,
                type: node.type,
                title: node.title,
                position: { x: node.position.x + node.width * 2 + 96, y: node.position.y },
                width: node.width,
                height: node.height,
                metadata: { content: slot.content, storageKey: slot.storageKey, mimeType: slot.mimeType, bytes: slot.bytes, durationMs: slot.durationMs, status: NODE_STATUS_SUCCESS, prompt: node.metadata?.prompt, model: node.metadata?.model },
            };
            setNodes((prev) => [...prev, copy]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(id);
            return;
        }
        const image = node.metadata?.images?.find((item) => item.id === imageId);
        if (!image?.content) return;
        const id = nanoid();
        const edge = Math.max(node.width, node.height);
        const size = fitNodeSize(image.naturalWidth, image.naturalHeight, edge, edge);
        const copy: CanvasNodeData = {
            id,
            type: CanvasNodeType.Image,
            title: node.title,
            position: { x: node.position.x + node.width * 2 + 96, y: node.position.y + node.height / 2 - size.height / 2 },
            ...size,
            metadata: {
                content: image.content,
                storageKey: image.storageKey,
                naturalWidth: image.naturalWidth,
                naturalHeight: image.naturalHeight,
                bytes: image.bytes,
                mimeType: image.mimeType,
                status: NODE_STATUS_SUCCESS,
                prompt: node.metadata?.prompt,
                generationType: node.metadata?.generationType,
                model: node.metadata?.model,
                size: node.metadata?.size,
                quality: node.metadata?.quality,
                background: node.metadata?.background,
                references: node.metadata?.references,
            },
        };
        setNodes((prev) => [...prev, copy]);
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        setDialogNodeId(id);
    }, []);

    const handleNodePromptChange = useCallback((nodeId: string, prompt: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt } } : node)));
    }, []);

    const handleConfigNodeChange = useCallback((nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? applyNodeConfigPatch(node, patch) : node)));
    }, []);

    const downloadNodeImage = useCallback(
        (node: CanvasNodeData) => {
            // 文本节点可下载（#23）：主文本（批量时取 primary）落 .txt；空文本显形报错，不静默无反应。
            if (node.type === CanvasNodeType.Text) {
                const texts = node.metadata?.texts || [];
                const primary = texts.find((text) => text.id === (node.metadata?.primaryTextId || texts[0]?.id));
                const content = primary?.content || node.metadata?.content || "";
                if (!content) return message.error(t("canvas.projectPage.noTextToSave"));
                saveAs(new Blob([content], { type: "text/plain;charset=utf-8" }), `canvas-text-${node.id}.txt`);
                return;
            }
            if ((node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio) || !node.metadata?.content) return;
            saveAs(node.metadata.content, `canvas-${node.type}-${node.id}.${node.type === CanvasNodeType.Video ? "mp4" : node.type === CanvasNodeType.Audio ? audioExtension(node.metadata.mimeType) : imageExtension(node.metadata.content)}`);
        },
        [message, t],
    );

    const downloadBatchText = useCallback(
        (node: CanvasNodeData, textId: string) => {
            const text = node.metadata?.texts?.find((item) => item.id === textId);
            if (!text?.content) return message.error(t("canvas.projectPage.noTextToSave"));
            saveAs(new Blob([text.content], { type: "text/plain;charset=utf-8" }), `canvas-text-${node.id}-${text.id}.txt`);
        },
        [message, t],
    );

    const downloadBatchImage = useCallback((node: CanvasNodeData, imageId: string) => {
        if (node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) {
            const slot = stackSlots(node).find((item) => item.id === imageId);
            if (!slot?.content) return;
            saveAs(slot.content, `canvas-${node.type}-${node.id}-${slot.id}.${node.type === CanvasNodeType.Video ? "mp4" : audioExtension(slot.mimeType)}`);
            return;
        }
        const image = node.metadata?.images?.find((item) => item.id === imageId);
        if (!image?.content) return;
        saveAs(image.content, `canvas-image-${node.id}-${image.id}.${imageExtension(image.content)}`);
    }, []);

    const copyNodeImage = useCallback(
        async (node: CanvasNodeData) => {
            try {
                await copyNodeImageToClipboard(node);
                message.success(t("canvas.projectPage.imageCopied"));
            } catch (error) {
                message.error(error instanceof Error ? error.message : String(error));
            }
        },
        [message, t],
    );

    const captureVideoNodeFrame = useCallback(
        async (nodeId: string, position: VideoFramePosition) => {
            setContextMenu(null);
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (node?.type !== CanvasNodeType.Video || !node.metadata?.content) return message.error(t("canvas.videoFrames.failed"));
            // 海报态没有挂载的 video 元素（旧实现因此在海报态截帧必失败）：当前帧位置优先取
            // 已挂载播放器的 currentTime，否则取该节点记住的播放位置，再否则 0。
            const video = Array.from(containerRef.current?.querySelectorAll<HTMLVideoElement>("video[data-canvas-video]") ?? []).find((item) => item.dataset.canvasVideo === nodeId);
            const currentTime = video ? video.currentTime : playbackPositionForCapture(await loadVideoPlayback(nodeId), videoPlaybackFingerprint(node.metadata));
            // 本地媒体先从 media 库取 Blob 生成临时对象 URL 再截帧，避免节点 content 里的
            // 对象 URL 已被回收（与封面抽取 requestVideoPoster 同口径）；临时 URL 用完即回收。
            let source = node.metadata.content;
            let revokeSource: string | undefined;
            if (node.metadata.storageKey) {
                const blob = await getMediaBlob(node.metadata.storageKey).catch(() => null);
                if (blob) {
                    source = URL.createObjectURL(blob);
                    revokeSource = source;
                }
            }
            try {
                const image = await uploadImage(await captureVideoFrame(source, position, currentTime));
                const size = fitNodeSize(image.width, image.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                const id = nanoid();
                const x = node.position.x + node.width + 96;
                let y = node.position.y + node.height / 2 - size.height / 2;
                while (nodesRef.current.some((item) => item.id !== node.id && item.position.x < x + size.width && item.position.x + item.width > x && item.position.y < y + size.height && item.position.y + item.height > y)) y += size.height + 24;
                const child: CanvasNodeData = {
                    id,
                    type: CanvasNodeType.Image,
                    title: t(`canvas.videoFrames.${position}Title`, { name: node.title || t("assets.kinds.video") }),
                    position: { x, y },
                    ...size,
                    metadata: imageMetadata(image),
                };
                setNodes((prev) => [...prev, child]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: id }]);
                setSelectedNodeIds(new Set([id]));
                setSelectedConnectionId(null);
                setDialogNodeId(id);
                message.success(t("canvas.videoFrames.captured"));
            } catch (error) {
                // 失败带原文显形（跨域污染/源站无 CORS/超时/无帧各有原文），不静默吞成一句重试。
                message.error(`${t("canvas.videoFrames.failed")}：${error instanceof Error ? error.message : String(error)}`);
            } finally {
                if (revokeSource) URL.revokeObjectURL(revokeSource);
            }
        },
        [message, t],
    );

    const saveNodeAsset = useCallback(
        async (node: CanvasNodeData) => {
            const saveAsset = (candidate: NewAsset) => {
                if (findDuplicateAsset(useAssetStore.getState().assets, candidate)) {
                    message.info(t("common.alreadyInAssets"));
                    return;
                }
                addAsset(candidate);
                message.success(t("common.addedToAssets"));
            };
            if (node.type === CanvasNodeType.Text) {
                const content = node.metadata?.content?.trim();
                if (!content) return message.error(t("canvas.projectPage.noTextToSave"));
                saveAsset({ kind: "text", title: node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasText"), coverUrl: "", tags: [], source: "Canvas", data: { content }, metadata: { source: "canvas", nodeId: node.id } });
                return;
            }
            if (node.type === CanvasNodeType.Video) {
                if (!node.metadata?.content) return message.error(t("canvas.projectPage.noVideoToSave"));
                saveAsset({
                    kind: "video",
                    title: node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasVideo"),
                    coverUrl: "",
                    tags: [],
                    source: "Canvas",
                    data: { url: node.metadata.content, storageKey: node.metadata.storageKey, width: node.width, height: node.height, bytes: node.metadata.bytes || 0, mimeType: node.metadata.mimeType || "video/mp4", durationMs: node.metadata.durationMs },
                    metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
                });
                return;
            }
            if (node.type === CanvasNodeType.Audio) {
                if (!node.metadata?.content) return message.error(t("canvas.projectPage.noAudioToSave"));
                saveAsset({
                    kind: "audio",
                    title: node.metadata?.prompt?.slice(0, 24) || node.title || t("canvas.projectPage.canvasAudio"),
                    coverUrl: "",
                    tags: [],
                    source: "Canvas",
                    data: { url: node.metadata.content, storageKey: node.metadata.storageKey, bytes: node.metadata.bytes || 0, mimeType: node.metadata.mimeType || "audio/mpeg", durationMs: node.metadata.durationMs },
                    metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
                });
                return;
            }
            if (!node.metadata?.content) return message.error(t("canvas.projectPage.noImageToSave"));
            const dataUrl = node.metadata.storageKey ? "" : node.metadata.content;
            saveAsset({
                kind: "image",
                title: node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasImage"),
                coverUrl: node.metadata.content,
                tags: [],
                source: "Canvas",
                data: {
                    dataUrl,
                    storageKey: node.metadata.storageKey,
                    width: node.metadata.naturalWidth || node.width,
                    height: node.metadata.naturalHeight || node.height,
                    bytes: node.metadata.bytes || getDataUrlByteSize(dataUrl),
                    mimeType: node.metadata.mimeType || "image/png",
                },
                metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
            });
        },
        [addAsset, message, t],
    );

    const createImageReversePromptNodes = useCallback(
        (node: CanvasNodeData) => {
            if (node.type !== CanvasNodeType.Image || !node.metadata?.content) {
                message.warning(t("canvas.projectPage.emptyReverse"));
                return;
            }

            const gap = 96;
            const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
            const configSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Config];
            const centerY = node.position.y + node.height / 2;
            const textNode = {
                ...createCanvasNode(CanvasNodeType.Text, { x: node.position.x + node.width + gap + textSpec.width / 2, y: centerY }, { content: t("canvas.projectPage.reversePreset"), prompt: t("canvas.projectPage.reversePreset"), status: NODE_STATUS_SUCCESS, fontSize: 14 }),
                title: t("canvas.projectPage.reverseTitle"),
            };
            const configNode = {
                ...createCanvasNode(
                    CanvasNodeType.Config,
                    { x: textNode.position.x + textNode.width + gap + configSpec.width / 2, y: centerY },
                    {
                        generationMode: "text",
                        model: effectiveConfig.textModel || effectiveConfig.model || defaultConfig.textModel,
                        count: 1,
                        composerContent: t("canvas.reverseComposer", { imageId: node.id, textId: textNode.id }),
                    },
                ),
                title: t("canvas.projectPage.reverseConfigTitle"),
            };

            setNodes((prev) => [...prev, textNode, configNode]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: configNode.id }, { id: nanoid(), fromNodeId: textNode.id, toNodeId: configNode.id }]);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
            setContextMenu(null);
        },
        [effectiveConfig.model, effectiveConfig.textModel, message, t],
    );

    const cropImageNode = useCallback(
        async (node: CanvasNodeData, crop: CanvasImageCropRect, sourceContent?: string) => {
            const content = sourceContent || node.metadata?.content;
            if (!content) return;
            try {
                const cropped = await cropDataUrl(content, crop);
                const image = await uploadImage(cropped);
                const width = Math.min(node.width, Math.max(220, image.width));
                const childId = nanoid();
                const child: CanvasNodeData = {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title: t("canvas.editors.croppedTitle"),
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width,
                    height: width * (image.height / image.width),
                    metadata: {
                        ...imageMetadata(image),
                        prompt: node.metadata?.prompt,
                    },
                };
                setNodes((prev) => [...prev, child]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
                setSelectedNodeIds(new Set([childId]));
                setDialogNodeId(childId);
                setCropNodeId(null);
            } catch (error) {
                // 裁剪失败显形带原文，不静默吞掉（此前无 try/catch，失败只剩未处理拒绝）。
                message.error(`${t("canvas.editors.cropFailed")}：${error instanceof Error ? error.message : String(error)}`);
            }
        },
        [message, t],
    );

    // 视频裁剪落点与图片裁剪一致：新节点 + 连线 + 选中；存储走 uploadMediaFile（与上传/生成视频同口径）。
    const cropVideoNode = useCallback(
        async (node: CanvasNodeData, result: VideoCropResult) => {
            try {
                const uploaded = await uploadMediaFile(result.blob, "video");
                const width = Math.min(Math.max(node.width, 220), Math.max(220, result.width));
                const childId = nanoid();
                const child: CanvasNodeData = {
                    id: childId,
                    type: CanvasNodeType.Video,
                    title: t("canvas.videoCrop.nodeTitle"),
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width,
                    height: width * (result.height / Math.max(1, result.width)),
                    metadata: { ...videoMetadata(uploaded), naturalWidth: result.width, naturalHeight: result.height, durationMs: result.durationMs, prompt: node.metadata?.prompt },
                };
                setNodes((prev) => [...prev, child]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
                setSelectedNodeIds(new Set([childId]));
                setVideoCropNodeId(null);
                message.success(t(result.hasAudio ? "canvas.videoCrop.success" : "canvas.videoCrop.successSilent"));
            } catch (error) {
                message.error(`${t("canvas.videoCrop.failed")}：${error instanceof Error ? error.message : String(error)}`);
            }
        },
        [message, t],
    );

    // 拆音轨/去音轨落地（第二批泳道C，仿 cropVideoNode）：产物落存储后旁建节点+连线+选中；
    // 处理失败已在弹窗内显形，这里只处理落地失败并带原文提示。
    const landVideoSplitResult = useCallback(
        async (node: CanvasNodeData, result: VideoSplitResult) => {
            try {
                if (result.mode === "extractAudio") {
                    const uploaded = await uploadMediaFile(result.blob, "audio");
                    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                    const childId = nanoid();
                    const child: CanvasNodeData = {
                        id: childId,
                        type: CanvasNodeType.Audio,
                        title: t("canvas.videoSplit.audioNodeTitle"),
                        position: { x: node.position.x + node.width + 96, y: node.position.y },
                        width: spec.width,
                        height: spec.height,
                        metadata: { ...audioMetadata(uploaded), durationMs: result.durationMs, prompt: node.metadata?.prompt },
                    };
                    setNodes((prev) => [...prev, child]);
                    setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
                    setSelectedNodeIds(new Set([childId]));
                    message.success(t("canvas.videoSplit.successExtract"));
                } else {
                    const uploaded = await uploadMediaFile(result.blob, "video");
                    const width = Math.min(Math.max(node.width, 220), Math.max(220, result.width));
                    const childId = nanoid();
                    const child: CanvasNodeData = {
                        id: childId,
                        type: CanvasNodeType.Video,
                        title: t("canvas.videoSplit.mutedNodeTitle"),
                        position: { x: node.position.x + node.width + 96, y: node.position.y },
                        width,
                        height: width * (result.height / Math.max(1, result.width)),
                        metadata: { ...videoMetadata(uploaded), naturalWidth: result.width, naturalHeight: result.height, durationMs: result.durationMs, prompt: node.metadata?.prompt },
                    };
                    setNodes((prev) => [...prev, child]);
                    setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
                    setSelectedNodeIds(new Set([childId]));
                    message.success(t("canvas.videoSplit.successMute"));
                }
                setVideoSplit(null);
            } catch (error) {
                message.error(`${t("canvas.videoSplit.failed")}：${error instanceof Error ? error.message : String(error)}`);
            }
        },
        [message, t],
    );

    // 从生成历史添加（第二批泳道B）：草稿映射在 create-menu-search；落点由调用方给（左轨=画布中心，菜单=菜单位置）。
    const addNodeFromHistory = useCallback(
        (entry: UnifiedGenerationHistoryEntry, position?: Position) => {
            const draft = historyEntryToNodeDraft(entry);
            if (!draft) {
                message.warning(t(entry.status === "failed" ? "canvas.createMenu.historyFailed" : "canvas.createMenu.historyNoPreview"));
                return;
            }
            const node = createCanvasNode(draft.type, position || getCanvasCenter(), draft.metadata);
            if (draft.title) node.title = draft.title;
            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
        },
        [getCanvasCenter, message, t],
    );

    // 连线模板插入（第二批泳道B）：labels 按当前语言组装，整组平移到画布中心，唯一 seed 防撞 id；不自动生成。
    const addEmptyCanvasTemplate = useCallback(
        (templateId: EmptyCanvasTemplateId) => {
            const built = buildEmptyCanvasTemplate(
                templateId,
                {
                    ideaText: t("canvas.emptyTemplates.nodes.ideaText"),
                    imageConfig: t("canvas.emptyTemplates.nodes.imageConfig"),
                    sourceImage: t("canvas.emptyTemplates.nodes.sourceImage"),
                    videoConfig: t("canvas.emptyTemplates.nodes.videoConfig"),
                    reverseText: t("canvas.emptyTemplates.nodes.reverseText"),
                    audioConfig: t("canvas.emptyTemplates.nodes.audioConfig"),
                    soundtrackPrompt: t("canvas.emptyTemplates.nodes.soundtrackPrompt"),
                    clipGroup: t("canvas.emptyTemplates.nodes.clipGroup"),
                    clip: t("canvas.emptyTemplates.nodes.clip"),
                    documentText: t("canvas.emptyTemplates.nodes.documentText"),
                },
                `${templateId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            );
            const minX = Math.min(...built.nodes.map((node) => node.position.x));
            const minY = Math.min(...built.nodes.map((node) => node.position.y));
            const maxX = Math.max(...built.nodes.map((node) => node.position.x + node.width));
            const maxY = Math.max(...built.nodes.map((node) => node.position.y + node.height));
            const center = getCanvasCenter();
            const offsetX = center.x - (minX + maxX) / 2;
            const offsetY = center.y - (minY + maxY) / 2;
            const placed = built.nodes.map((node) => ({ ...node, position: { x: node.position.x + offsetX, y: node.position.y + offsetY } }));
            setNodes((prev) => [...prev, ...placed]);
            setConnections((prev) => [...prev, ...built.connections]);
            setSelectedNodeIds(new Set(placed.map((node) => node.id)));
            setSelectedConnectionId(null);
        },
        [getCanvasCenter, t],
    );

    // 灵感面板落点（UI 换新泳道 C）：纯逻辑 planInspirationApply 决定填入/新建+避让+连线，
    // 这里只把结果写回 state 并显形提示（成功/未连线原因/失败原因都不静默）。
    const applyInspiration = useCallback(
        (request: InspirationApplyRequest) => {
            const selectedIds = selectedNodeIdsRef.current;
            const result = planInspirationApply({
                nodes: nodesRef.current,
                connections: connectionsRef.current,
                selectedNodeId: selectedIds.size === 1 ? Array.from(selectedIds)[0] : null,
                center: getCanvasCenter(),
                request,
                createId: () => nanoid(),
            });
            if (!result.ok) {
                message.warning(result.message);
                return result;
            }
            setNodes(result.nodes);
            setConnections(result.connections);
            if (result.selectedNodeIds.length) {
                setSelectedNodeIds(new Set(result.selectedNodeIds));
                setSelectedConnectionId(null);
            }
            if (result.createdNodeId && !result.connected && selectedIds.size === 1) message.warning(result.message);
            else message.success(result.message);
            return result;
        },
        [getCanvasCenter, message],
    );

    // 音频工具产物落地（第二批泳道D）：WAV 落存储后旁建音频节点，切分多条纵向排开，源→结果连线。
    const landAudioToolResults = useCallback(
        async (node: CanvasNodeData, results: CanvasAudioToolResult[]) => {
            try {
                const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                const children: CanvasNodeData[] = [];
                for (const [index, result] of results.entries()) {
                    const uploaded = await uploadMediaFile(result.blob, "audio");
                    children.push({
                        id: nanoid(),
                        type: CanvasNodeType.Audio,
                        title: result.title,
                        position: { x: node.position.x + node.width + 96, y: node.position.y + index * (spec.height + 32) },
                        width: spec.width,
                        height: spec.height,
                        metadata: { ...audioMetadata(uploaded), durationMs: result.durationMs, prompt: node.metadata?.prompt },
                    });
                }
                if (!children.length) return;
                setNodes((prev) => [...prev, ...children]);
                setConnections((prev) => [...prev, ...children.map((child) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: child.id }))]);
                setSelectedNodeIds(new Set(children.map((child) => child.id)));
                message.success(t("canvas.audioTools.resultCreated", { count: children.length }));
            } catch (error) {
                message.error(`${t("canvas.audioTools.resultFailed")}：${error instanceof Error ? error.message : String(error)}`);
            }
        },
        [message, t],
    );

    const splitImageNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageSplitParams) => {
            if (!node.metadata?.content) return;
            setSplitNodeId(null);
            // 宫格格子送画布：params.cell 给定时只送该格；格子不存在显形报错，不静默无事发生。
            const pieces = filterSplitPieces(await splitDataUrl(node.metadata.content, params), params.cell);
            if (!pieces.length) {
                message.error(t("canvas.editors.hdCellMissing"));
                return;
            }
            const gap = 16;
            const cellWidth = node.width / params.columns;
            const cellHeight = node.height / params.rows;
            const startX = node.position.x + node.width + 96;
            const startY = node.position.y;
            const childNodes = await Promise.all(
                pieces.map(async (piece) => {
                    const image = await uploadImage(piece.dataUrl);
                    const id = nanoid();
                    return {
                        id,
                        type: CanvasNodeType.Image,
                        title: t("canvas.projectPage.splitTitle", { name: node.title || t("assets.kinds.image"), row: piece.row + 1, column: piece.column + 1 }),
                        position: { x: startX + piece.column * (cellWidth + gap), y: startY + piece.row * (cellHeight + gap) },
                        width: cellWidth,
                        height: cellHeight,
                        metadata: {
                            ...imageMetadata(image),
                            prompt: node.metadata?.prompt,
                        },
                    } satisfies CanvasNodeData;
                }),
            );
            // 宫格 HD 从倍率菜单启动：只组装入口——单格节点旁建超分配置节点并连线预填提示词，
            // 不自动生成（真生成冻结口径），用户核对模型/渠道后自行点生成。
            const hdNodes: CanvasNodeData[] = [];
            const hdConnections: { id: string; fromNodeId: string; toNodeId: string }[] = [];
            if (params.hdMultiplier && childNodes.length === 1) {
                const cellNode = childNodes[0];
                const configSpec = getNodeSpec(CanvasNodeType.Config);
                const prompt = t("canvas.projectPage.hdPrompt", { multiplier: params.hdMultiplier });
                const configNode = createCanvasNode(
                    CanvasNodeType.Config,
                    { x: cellNode.position.x + cellNode.width + 96 + configSpec.width / 2, y: cellNode.position.y + cellNode.height / 2 },
                    { prompt, composerContent: prompt, generationMode: "image", model: effectiveConfig.imageModel || effectiveConfig.model, count: 1 },
                );
                configNode.title = t("canvas.projectPage.hdTitle", { name: cellNode.title, multiplier: params.hdMultiplier });
                hdNodes.push(configNode);
                hdConnections.push({ id: nanoid(), fromNodeId: cellNode.id, toNodeId: configNode.id });
            }
            // 宫格切分直创分镜组（LibTV 对照补齐）：整图切分勾选后，切片直接打组转宫格，
            // 行列与切分一致、顺序为阅读序；转组失败保留散切片并显形，不假装已成组。
            let storyboardGroupId: string | null = null;
            let storyboardFailed = false;
            if (params.createStoryboardGroup && !params.cell && childNodes.length > 1 && childNodes.length <= 25) {
                const rect = getGroupWrapRect(childNodes);
                const groupNode = { ...createCanvasNode(CanvasNodeType.Group, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }), position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height };
                groupNode.title = t("canvas.storyboardGroup.splitGroupTitle", { name: node.title || t("assets.kinds.image"), defaultValue: "{{name}} 分镜组" });
                const members = childNodes.map((child, index) => ({ ...child, metadata: { ...child.metadata, groupId: groupNode.id, groupOrder: index } }));
                const converted = convertGroupToGrid([...nodesRef.current, groupNode, ...members], groupNode.id, { rows: params.rows, cols: params.columns, fillEmpty: false, showIndex: true }, () => nanoid(), t("canvas.groupTools.gridEmptyCell"));
                if (converted.error) {
                    storyboardFailed = true;
                    setNodes((prev) => [...prev, ...childNodes, ...hdNodes]);
                } else {
                    storyboardGroupId = groupNode.id;
                    const convertedById = new Map(converted.nodes.map((item) => [item.id, item]));
                    setNodes((prev) => [...prev, convertedById.get(groupNode.id) || groupNode, ...members.map((member) => convertedById.get(member.id) || member), ...hdNodes]);
                }
            } else {
                setNodes((prev) => [...prev, ...childNodes, ...hdNodes]);
            }
            setConnections((prev) => [...prev, ...childNodes.map((child) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: child.id })), ...hdConnections]);
            setSelectedNodeIds(new Set(storyboardGroupId ? [storyboardGroupId] : hdNodes.length ? hdNodes.map((item) => item.id) : childNodes.map((child) => child.id)));
            setSelectedConnectionId(null);
            setDialogNodeId(hdNodes[0]?.id ?? null);
            if (storyboardFailed) message.warning(t("canvas.storyboardGroup.splitConvertFailed", { count: childNodes.length, defaultValue: "已切出 {{count}} 张，但直创分镜组失败，可多选后右键「转为分镜组」" }));
            else if (storyboardGroupId) message.success(t("canvas.storyboardGroup.splitCreated", { count: childNodes.length, rows: params.rows, cols: params.columns, defaultValue: "已切分并创建分镜组（{{rows}}×{{cols}}，共 {{count}} 格）" }));
            else message.success(params.hdMultiplier ? t("canvas.projectPage.hdAssembled", { multiplier: params.hdMultiplier }) : t("canvas.projectPage.splitSuccess", { count: childNodes.length }));
        },
        [effectiveConfig.imageModel, effectiveConfig.model, message, t],
    );

    const maskEditImageNode = useCallback(
        async (node: CanvasNodeData, payload: CanvasImageMaskEditPayload) => {
            if (!node.metadata?.content) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1", size: node.metadata?.size || "auto" };
            if (payload.generate && !isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const userPrompt = payload.prompt.trim();
            const prompt = t("canvas.projectPage.maskPrompt", { source: imageReferenceLabel(0), mask: imageReferenceLabel(1), prompt: userPrompt });
            setMaskEditNodeId(null);
            const maskImage = await uploadImage(payload.maskDataUrl);
            const maskNodeId = nanoid();
            const childId = nanoid();
            const source = { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey };
            const maskSource = { id: maskNodeId, name: "mask.png", type: maskImage.mimeType || "image/png", dataUrl: maskImage.url, storageKey: maskImage.storageKey };
            const references = [source, maskSource];
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, references);
            const childMetadata = payload.generate ? { prompt, status: NODE_STATUS_LOADING, ...generationMetadata } : { prompt };
            setNodes((prev) => [
                ...prev,
                {
                    id: maskNodeId,
                    type: CanvasNodeType.Image,
                    title: t("canvas.projectPage.maskNodeTitle"),
                    position: { x: node.position.x, y: node.position.y + node.height + 96 },
                    width: node.width,
                    height: node.height,
                    metadata: imageMetadata(maskImage),
                },
                {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title: userPrompt.slice(0, 32) || t("canvas.projectPage.maskResult"),
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: node.width,
                    height: node.height,
                    metadata: childMetadata,
                },
            ]);
            setConnections((prev) => [
                ...prev,
                { id: nanoid(), fromNodeId: node.id, toNodeId: childId },
                { id: nanoid(), fromNodeId: maskNodeId, toNodeId: childId },
            ]);
            setSelectedNodeIds(new Set([childId]));
            setSelectedConnectionId(null);
            setDialogNodeId(childId);
            if (!payload.generate) return;
            setRunningNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            try {
                const image = await requestEdit(generationConfig, prompt, references, { signal: controller.signal }).then((items) => items[0]);
                const uploaded = await uploadImage(image.dataUrl, { signal: controller.signal });
                const size = fitNodeSize(uploaded.width, uploaded.height, node.width, node.height);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded), prompt, ...generationMetadata } } : item)));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.maskFailed"));
                message.error(errorDetails);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        },
        [effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, startGenerationRequest, t],
    );

    const upscaleImageNode = useCallback(async (node: CanvasNodeData, params: CanvasImageUpscaleParams) => {
        if (!node.metadata?.content) return;
        setUpscaleNodeId(null);
        const upscaled = await upscaleDataUrl(node.metadata.content, params);
        const image = await uploadImage(upscaled);
        const size = fitNodeSize(image.width, image.height);
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: "Upscaled Image",
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width: size.width,
            height: size.height,
            metadata: {
                ...imageMetadata(image),
                prompt: node.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
    }, []);

    const generateAngleNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageAngleParams) => {
            if (!node.metadata?.content) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const childId = nanoid();
            const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const title = buildAngleLabel(params);
            const prompt = params.camera ? appendCameraPrompt(buildAnglePrompt(params), params.camera) : buildAnglePrompt(params);
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, [
                { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey },
            ]);
            setAngleNodeId(null);
            setRunningNodeId(childId);
            setNodes((prev) => [
                ...prev,
                {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title,
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: imageConfig.width,
                    height: imageConfig.height,
                    metadata: { prompt, status: NODE_STATUS_LOADING, ...generationMetadata },
                },
            ]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setDialogNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            try {
                const image = await requestEdit(
                    generationConfig,
                    prompt,
                    [{ id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey }],
                    { signal: controller.signal },
                ).then((items) => items[0]);
                const uploaded = await uploadImage(image.dataUrl, { signal: controller.signal });
                const size = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded), prompt, ...generationMetadata } } : item)));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        },
        [effectiveConfig, finishGenerationRequest, openConfigDialog, startGenerationRequest, t],
    );

    const imageToolSource = useCallback(
        (node: CanvasNodeData): ImageToolSource => ({
            dataUrl: node.metadata?.content || "",
            name: `${node.title || node.id}.png`,
            type: node.metadata?.mimeType || "image/png",
            storageKey: node.metadata?.storageKey,
        }),
        [],
    );

    // 图像工具（去背景/扩图）共用骨架：建 loading 子节点 → 跑工具 → 回填或标错，与多角度生成的口径一致。
    const runImageToolOnNode = useCallback(
        async (node: CanvasNodeData, title: string, run: (config: ReturnType<typeof buildGenerationConfig>, signal: AbortSignal) => Promise<string>) => {
            if (!node.metadata?.content) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const childId = nanoid();
            const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            setRunningNodeId(childId);
            setNodes((prev) => [
                ...prev,
                {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title,
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: imageConfig.width,
                    height: imageConfig.height,
                    metadata: { status: NODE_STATUS_LOADING },
                },
            ]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setDialogNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            try {
                const dataUrl = await run(generationConfig, controller.signal);
                const uploaded = await uploadImage(dataUrl, { signal: controller.signal });
                const size = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded) } } : item)));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                message.error(errorDetails);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        },
        [effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, startGenerationRequest, t],
    );

    const removeBackgroundImageNode = useCallback(
        async (node: CanvasNodeData) => {
            let routeMode: string | undefined;
            let alphaWarning: string | undefined;
            await runImageToolOnNode(node, t("canvas.imageTools.removeBackground"), async (config, signal) => {
                const result = await runRemoveBackground(config, imageToolSource(node), { signal });
                routeMode = result.route.mode;
                // 真透明底契约接线 + alpha 检查：声明能出透明也要验结果，假透明必须明示，
                // 付费实测前不宣称通过。检查本身失败不吞结果，带原文提示。
                if (routeMode === "native-transparent") {
                    try {
                        const alpha = await checkDataUrlAlpha(result.dataUrl);
                        if (!alpha.hasTransparency) alphaWarning = t("canvas.imageTools.alphaCheckFailed", { defaultValue: "抠图结果 alpha 检查未检出透明像素：这是实底图，不是真透明底，请换已声明透明底的模型重试" });
                    } catch (alphaError) {
                        alphaWarning = t("canvas.imageTools.alphaCheckError", { defaultValue: "抠图结果透明通道检查失败：{{error}}", error: alphaError instanceof Error ? alphaError.message : String(alphaError) });
                    }
                }
                return result.dataUrl;
            });
            // 平台/Gemini 渠道出不了透明底：如实提示这是白底图，不冒充抠图。
            if (routeMode === "prompt-only") message.warning(t("canvas.imageTools.whiteBackgroundNotice"));
            if (alphaWarning) message.warning(alphaWarning);
        },
        [imageToolSource, message, runImageToolOnNode, t],
    );

    // 图层分离（泳道 E）：预检契约 → 平台图层模型 → 底图+透明图层多节点落点，逐层 alpha 检查。
    const layerDecomposeImageNode = useCallback(
        async (node: CanvasNodeData) => {
            if (!node.metadata?.content) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
            const layerModel = isLayerDecompositionModel(generationConfig.model) ? generationConfig.model : LAYER_DECOMPOSITION_MODEL_IDS[0];
            if (!isAiConfigReady(generationConfig, layerModel)) {
                openConfigDialog(true);
                return;
            }
            const meta = await readImageMeta(node.metadata.content).catch(() => null);
            if (!meta) {
                message.error(t("canvas.imageTools.layerMetaFailed", { defaultValue: "读不到源图尺寸，无法做图层分离预检" }));
                return;
            }
            const check = checkLayerDecompositionInput({ width: meta.width, height: meta.height, mimeType: node.metadata.mimeType, byteSize: getDataUrlByteSize(node.metadata.content) });
            if (!check.ok) {
                message.error(check.message);
                return;
            }
            const placeholderId = nanoid();
            const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            setNodes((prev) => [...prev, { id: placeholderId, type: CanvasNodeType.Image, title: t("canvas.imageTools.layerDecompose", { defaultValue: "图层分离" }), position: { x: node.position.x + node.width + 96, y: node.position.y }, width: imageConfig.width, height: imageConfig.height, metadata: { status: NODE_STATUS_LOADING } }]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: placeholderId }]);
            const controller = startGenerationRequest(placeholderId, node.id, placeholderId);
            try {
                const layers = await requestLayerDecomposition(generationConfig, node.metadata.content, { model: layerModel, sizeTier: normalizeLayerSizeTier(generationConfig.layerSizeTier), signal: controller.signal });
                const startX = node.position.x + node.width + 96;
                const columns = Math.min(4, layers.length);
                const childNodes: CanvasNodeData[] = [];
                let opaqueLayers = 0;
                for (const [index, layer] of layers.entries()) {
                    const uploaded = await uploadImage(layer.source, { signal: controller.signal });
                    if (!layer.isBase) {
                        const alpha = await checkDataUrlAlpha(uploaded.url).catch(() => null);
                        if (alpha && !alpha.hasTransparency) opaqueLayers += 1;
                    }
                    const size = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                    childNodes.push({
                        id: index === 0 ? placeholderId : nanoid(),
                        type: CanvasNodeType.Image,
                        title: layer.isBase ? t("canvas.imageTools.layerBase", { defaultValue: "底图" }) : layer.name || t("canvas.imageTools.layerName", { defaultValue: "图层 {{index}}", index: layer.zIndex }),
                        position: { x: startX + (index % columns) * (imageConfig.width + 24), y: node.position.y + Math.floor(index / columns) * (imageConfig.height + 24) },
                        width: size.width,
                        height: size.height,
                        metadata: { ...imageMetadata(uploaded), prompt: layer.description || node.metadata?.prompt },
                    });
                }
                setNodes((prev) => [...prev.filter((item) => item.id !== placeholderId), ...childNodes]);
                setConnections((prev) => [...prev, ...childNodes.slice(1).map((child) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: child.id }))]);
                setSelectedNodeIds(new Set(childNodes.map((child) => child.id)));
                message.success(t("canvas.imageTools.layerSuccess", { defaultValue: "图层分离完成：底图 + {{count}} 个图层", count: layers.length - 1 }));
                if (opaqueLayers) message.warning(t("canvas.imageTools.layerAlphaWarning", { defaultValue: "{{count}} 个图层 alpha 检查未检出透明像素，可能不是真透明图层", count: opaqueLayers }));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                message.error(errorDetails);
                setNodes((prev) => prev.map((item) => (item.id === placeholderId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(placeholderId, controller);
            }
        },
        [effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, startGenerationRequest, t],
    );

    const outpaintImageNode = useCallback(
        async (node: CanvasNodeData, payload: OutpaintDialogConfirm) => {
            setOutpaintNodeId(null);
            // 单方向/自定义边距先在本地校验几何，非法（如全零边距）带原文报错、不发请求。
            let pads: { left: number; top: number; right: number; bottom: number } | undefined;
            try {
                if (payload.kind === "custom") pads = validateCustomOutpaintPads(payload.pads);
                if (payload.kind === "direction") {
                    const meta = await readImageMeta(node.metadata?.content || "");
                    pads = buildDirectionalOutpaintPads(meta.width, meta.height, payload.direction, payload.percent);
                }
            } catch (error) {
                message.error(error instanceof Error ? error.message : String(error));
                return;
            }
            await runImageToolOnNode(node, t("canvas.imageTools.outpaint"), (config, signal) =>
                runOutpaint(config, imageToolSource(node), payload.kind === "ratio" ? { targetRatio: payload.ratio, signal } : { pads, signal }).then((result) => result.dataUrl),
            );
        },
        [imageToolSource, message, runImageToolOnNode, t],
    );

    // 焦点编辑 / 镜头聚焦（泳道 A）：本地档零调用落新节点；AI 档走 runImageToolOnNode 骨架。
    const focusImageNode = useCallback(
        async (node: CanvasNodeData, payload: FocusDialogConfirm) => {
            setFocusDialog(null);
            if (!node.metadata?.content) return;
            const title = t(payload.kind === "focus" ? "canvas.laneA.focusResult" : "canvas.laneA.lensResult");
            if (payload.execution === "ai") {
                const prompt = payload.kind === "focus" ? buildFocusEditPrompt(payload.params) : buildLensFocusPrompt(payload.params, payload.subject);
                await runImageToolOnNode(node, title, (config, signal) =>
                    runImageToolEdit(config, { prompt, references: [toImageToolReference(imageToolSource(node), "source.png")], configOverrides: { count: "1", size: "auto" } }, { signal }),
                );
                return;
            }
            try {
                const dataUrl = payload.kind === "focus" ? await applyLocalFocusEdit(node.metadata.content, payload.params) : await applyLocalLensFocus(node.metadata.content, payload.params);
                const image = await uploadImage(dataUrl);
                const size = fitNodeSize(image.width, image.height);
                const childId = nanoid();
                setNodes((prev) => [
                    ...prev,
                    {
                        id: childId,
                        type: CanvasNodeType.Image,
                        title,
                        position: { x: node.position.x + node.width + 96, y: node.position.y },
                        width: size.width,
                        height: size.height,
                        metadata: { ...imageMetadata(image), prompt: node.metadata?.prompt },
                    },
                ]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
                setSelectedNodeIds(new Set([childId]));
                setDialogNodeId(childId);
            } catch (error) {
                message.error(t(payload.kind === "focus" ? "canvas.laneA.focusFailed" : "canvas.laneA.lensFailed", { error: error instanceof Error ? error.message : String(error) }));
            }
        },
        [imageToolSource, message, runImageToolOnNode, t],
    );

    // 擦除：与局部编辑同一套节点骨架（标注图节点 + 结果节点），生成调用换成 image-tools 的 runErase（原图+标注图+擦除提示词）。
    const eraseImageNode = useCallback(
        async (node: CanvasNodeData, payload: CanvasImageMaskEditPayload) => {
            if (!node.metadata?.content) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1", size: node.metadata?.size || "auto" };
            if (payload.generate && !isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const target = payload.prompt.trim() || undefined;
            const prompt = buildErasePrompt(target);
            setMaskEditNodeId(null);
            const maskImage = await uploadImage(payload.maskDataUrl);
            const maskNodeId = nanoid();
            const childId = nanoid();
            const source = { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey };
            const maskSource = { id: maskNodeId, name: "mask.png", type: maskImage.mimeType || "image/png", dataUrl: maskImage.url, storageKey: maskImage.storageKey };
            const references = [source, maskSource];
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, references);
            const childMetadata = payload.generate ? { prompt, status: NODE_STATUS_LOADING, ...generationMetadata } : { prompt };
            setNodes((prev) => [
                ...prev,
                {
                    id: maskNodeId,
                    type: CanvasNodeType.Image,
                    title: t("canvas.projectPage.maskNodeTitle"),
                    position: { x: node.position.x, y: node.position.y + node.height + 96 },
                    width: node.width,
                    height: node.height,
                    metadata: imageMetadata(maskImage),
                },
                {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title: target?.slice(0, 32) || t("canvas.imageTools.erase"),
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: node.width,
                    height: node.height,
                    metadata: childMetadata,
                },
            ]);
            setConnections((prev) => [
                ...prev,
                { id: nanoid(), fromNodeId: node.id, toNodeId: childId },
                { id: nanoid(), fromNodeId: maskNodeId, toNodeId: childId },
            ]);
            setSelectedNodeIds(new Set([childId]));
            setSelectedConnectionId(null);
            setDialogNodeId(childId);
            if (!payload.generate) return;
            setRunningNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            try {
                const dataUrl = await runErase(generationConfig, imageToolSource(node), payload.maskDataUrl, { target, signal: controller.signal });
                const uploaded = await uploadImage(dataUrl, { signal: controller.signal });
                const size = fitNodeSize(uploaded.width, uploaded.height, node.width, node.height);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded), prompt, ...generationMetadata } } : item)));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = scrubPresentedErrorText(error instanceof Error ? error.message : t("canvas.projectPage.maskFailed"));
                message.error(errorDetails);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        },
        [effectiveConfig, finishGenerationRequest, imageToolSource, isAiConfigReady, message, openConfigDialog, startGenerationRequest, t],
    );

    // 本地图片工具落点（标注/旋转镜像）：与裁剪/放大同口径——新节点 + 连线 + 选中，失败显形带原文。
    const placeLocalImageResult = useCallback(
        async (node: CanvasNodeData, dataUrl: string, title: string) => {
            const image = await uploadImage(dataUrl);
            const size = fitNodeSize(image.width, image.height);
            const childId = nanoid();
            const child: CanvasNodeData = {
                id: childId,
                type: CanvasNodeType.Image,
                title,
                position: { x: node.position.x + node.width + 96, y: node.position.y },
                width: size.width,
                height: size.height,
                metadata: { ...imageMetadata(image), prompt: node.metadata?.prompt },
            };
            setNodes((prev) => [...prev, child]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setSelectedConnectionId(null);
            setDialogNodeId(childId);
        },
        [],
    );

    // 快速描摹矢量化（泳道 E）：浏览器端非模型算法，免费本地处理，明示非 AI 矢量。
    const vectorizeImageNode = useCallback(
        async (node: CanvasNodeData) => {
            if (!node.metadata?.content) return;
            try {
                const result = await vectorizeDataUrl(node.metadata.content);
                await placeLocalImageResult(node, result.dataUrl, t("canvas.imageTools.vectorizeResult", { defaultValue: "快速描摹 SVG" }));
                message.success(t("canvas.imageTools.vectorizeSuccess", { defaultValue: "快速描摹完成（非 AI 矢量）：{{paths}} 条路径，约 {{kb}}KB", paths: result.pathCount, kb: Math.max(1, Math.round(result.byteSize / 1024)) }));
            } catch (error) {
                message.error(error instanceof Error ? error.message : String(error));
            }
        },
        [message, placeLocalImageResult, t],
    );

    const annotateImageNode = useCallback(
        async (node: CanvasNodeData, dataUrl: string) => {
            setAnnotateNodeId(null);
            try {
                await placeLocalImageResult(node, dataUrl, t("canvas.annotate.resultTitle"));
            } catch (error) {
                message.error(`${t("canvas.annotate.failed")}：${error instanceof Error ? error.message : String(error)}`);
            }
        },
        [message, placeLocalImageResult, t],
    );

    const transformImageNode = useCallback(
        async (node: CanvasNodeData, dataUrl: string, _size: CanvasImageTransformResult) => {
            setTransformNodeId(null);
            try {
                await placeLocalImageResult(node, dataUrl, t("canvas.transform.resultTitle"));
            } catch (error) {
                message.error(`${t("canvas.transform.failed")}：${error instanceof Error ? error.message : String(error)}`);
            }
        },
        [message, placeLocalImageResult, t],
    );

    // 图片预设 6 项：弹窗组装提示词、确认后走现有编辑渠道（原图作参考），与去背景同骨架。
    const runImagePresetOnNode = useCallback(
        async (node: CanvasNodeData, presetId: ImagePresetId, prompt: string, values?: ImagePresetValues) => {
            setPresetNodeId(null);
            const title = t(`canvas.imagePresets.preset.${presetId}.name`);
            // 元素编辑候选链（泳道 E）：先图层分离定位目标图层，命中只编辑该层；
            // 失败/未命中回退提示词预设并明示非真分割（弹窗已提示额外计费）。
            if (presetId === "elementEdit" && node.metadata?.content) {
                const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
                const layerModel = isLayerDecompositionModel(generationConfig.model) ? generationConfig.model : LAYER_DECOMPOSITION_MODEL_IDS[0];
                const target = typeof values?.target === "string" ? values.target : undefined;
                let decision;
                try {
                    const layers = await requestLayerDecomposition(generationConfig, node.metadata.content, { model: layerModel, sizeTier: normalizeLayerSizeTier(generationConfig.layerSizeTier), prompt: target ? `把「${target}」单独拆为一个透明图层，其余内容保留在底图。` : undefined });
                    decision = decideElementEditChain({ target, layers });
                } catch (layerError) {
                    decision = decideElementEditChain({ target, layerError: layerError instanceof Error ? layerError.message : String(layerError) });
                }
                if (decision.route === "layer") {
                    message.success(decision.notice);
                    await runImageToolOnNode(node, title, (config, signal) =>
                        runImageToolEdit(
                            config,
                            { prompt, references: [toImageToolReference({ dataUrl: decision.layer.source, name: "layer.png", type: "image/png" }, "layer.png")], configOverrides: { count: "1", size: "auto", background: "transparent" } },
                            { signal },
                        ),
                    );
                    return;
                }
                message.warning(decision.notice);
            }
            await runImageToolOnNode(node, title, (config, signal) =>
                runImageToolEdit(
                    config,
                    { prompt, references: [toImageToolReference(imageToolSource(node), "source.png")], configOverrides: { count: "1", size: node.metadata?.size || "auto" } },
                    { signal },
                ),
            );
        },
        [effectiveConfig, imageToolSource, message, runImageToolOnNode, t],
    );

    // 节点右键电商高频子集（创建主体/展开全部/复制文本/下载/复制 JSON/复制任务 ID）。
    const createSubjectFromNode = useCallback(
        async (node: CanvasNodeData) => {
            setContextMenu(null);
            try {
                const subject = await saveImageNodeAsSubject(node, {
                    ensureStorageKey: async (content) => (await uploadImage(content)).storageKey,
                });
                message.success(t("canvas.contextMenu.createSubjectSuccess", { name: subject.name }));
            } catch (error) {
                message.error(error instanceof Error ? error.message : String(error));
            }
        },
        [message, t],
    );

    const expandAllBatchNode = useCallback(
        (node: CanvasNodeData) => {
            setContextMenu(null);
            const plan = expandBatchPlan(node);
            if (!plan.length) {
                message.warning(t("canvas.contextMenu.expandAllEmpty"));
                return;
            }
            const children: CanvasNodeData[] = plan.map((item) => ({
                id: nanoid(),
                type: item.kind === "image" ? CanvasNodeType.Image : item.kind === "video" ? CanvasNodeType.Video : item.kind === "audio" ? CanvasNodeType.Audio : CanvasNodeType.Text,
                title: item.title,
                position: item.position,
                width: item.width,
                height: item.height,
                metadata: item.metadata,
            }));
            setNodes((prev) => [...prev, ...children]);
            setConnections((prev) => [...prev, ...children.map((child) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: child.id }))]);
            setSelectedNodeIds(new Set(children.map((child) => child.id)));
            setSelectedConnectionId(null);
            message.success(t("canvas.contextMenu.expandAllSuccess", { count: children.length }));
        },
        [message, t],
    );

    // 右键补齐（收尾批泳道 A）：评分星级 / 删除其他结果（确认后只留主结果）/ 全景查看（建全景节点连线承接原图）。
    const rateContextNode = useCallback((node: CanvasNodeData, rating: number | undefined) => {
        setContextMenu(null);
        setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, rating } } : item)));
    }, []);

    const deleteOtherResults = useCallback(
        (node: CanvasNodeData) => {
            setContextMenu(null);
            modal.confirm({
                title: t("canvas.contextMenu.deleteOtherResults", { defaultValue: "删除其他结果（只留主结果）" }),
                content: t("canvas.contextMenu.deleteOtherResultsBody", { defaultValue: "将删除该节点除主结果外的全部堆叠结果，此操作不可撤销。确定继续？" }),
                okText: t("common.delete"),
                okButtonProps: { danger: true },
                cancelText: t("common.cancel"),
                onOk: () => {
                    setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== node.id)));
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? keepOnlyPrimaryResult(item) : item)));
                },
            });
        },
        [modal, t],
    );

    const panoramaViewNode = useCallback(
        (node: CanvasNodeData) => {
            setContextMenu(null);
            const id = nanoid();
            const panorama: CanvasNodeData = {
                id,
                type: PANORAMA_NODE_TYPE,
                title: t("canvas.contextMenu.panoramaTitle", { name: node.title || t("assets.kinds.image"), defaultValue: "{{name}} · 全景" }),
                position: { x: node.position.x + node.width + 96, y: node.position.y },
                width: 480,
                height: 300,
                metadata: {},
            };
            setNodes((prev) => [...prev, panorama]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: id }]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
        },
        [t],
    );

    const copyNodeText = useCallback(
        (node: CanvasNodeData) => {
            setContextMenu(null);
            const text = extractNodeCopyText(node);
            if (!text.trim()) return message.warning(t("canvas.contextMenu.copyTextEmpty"));
            copyText(text, t("canvas.contextMenu.copyTextSuccess"));
        },
        [copyText, message, t],
    );

    const downloadContextNode = useCallback(
        (node: CanvasNodeData) => {
            setContextMenu(null);
            const primary = node.type === CanvasNodeType.Image ? primaryBatchImage(node) : undefined;
            const target = primary?.content && !node.metadata?.content ? { ...node, metadata: { ...node.metadata, content: primary.content, mimeType: primary.mimeType } } : node;
            downloadNodeImage(target);
        },
        [downloadNodeImage],
    );

    const copyNodeJson = useCallback(
        (node: CanvasNodeData) => {
            setContextMenu(null);
            copyText(nodeJsonForCopy(node), t("canvas.contextMenu.copyJsonSuccess"));
        },
        [copyText, t],
    );

    const copyNodeTaskId = useCallback(
        (node: CanvasNodeData) => {
            setContextMenu(null);
            const taskId = extractNodeTaskId(node);
            if (!taskId) return message.warning(t("canvas.contextMenu.copyTaskIdEmpty"));
            copyText(taskId, t("canvas.contextMenu.copyTaskIdSuccess"));
        },
        [copyText, message, t],
    );

    // 主体库「用于生成」：把主体设定落成一个文本节点、锁定图逐张落成图片节点，排在当前视口中心附近。
    const applySubjectToCanvas = useCallback(
        (subject: Subject, references: SubjectReference[]) => {
            const usable = references.filter((reference) => reference.url || reference.storageKey);
            if (!usable.length) return;
            const center = getCanvasCenter();
            const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const profileText = [subject.profile.appearance, subject.profile.outfit, subject.profile.personality].filter((line) => line?.trim()).join("\n");
            const created: CanvasNodeData[] = [];
            if (profileText) {
                created.push({
                    id: nanoid(),
                    type: CanvasNodeType.Text,
                    title: subject.name,
                    position: { x: center.x - imageConfig.width - 56, y: center.y - 120 },
                    width: 320,
                    height: 240,
                    metadata: { content: `${subject.name}\n${profileText}` },
                });
            }
            usable.forEach((reference, index) => {
                created.push({
                    id: nanoid(),
                    type: CanvasNodeType.Image,
                    title: reference.label,
                    position: { x: center.x + index * (imageConfig.width + 24), y: center.y - 120 },
                    width: imageConfig.width,
                    height: imageConfig.height,
                    metadata: { content: reference.url, storageKey: reference.storageKey, mimeType: "image/png" },
                });
            });
            setNodes((prev) => [...prev, ...created]);
            setSelectedNodeIds(new Set(created.map((item) => item.id)));
            message.success(t("subjects.applied", { name: subject.name, count: usable.length }));
        },
        [getCanvasCenter, message, t],
    );

    // 文档工作区「落成文本节点」（M4）：单向把文档标题+正文落成一个画布文本节点，不做双向同步——
    // 文档的事实源在文档树里，落下来的节点之后怎么改都与文档无关。
    const applyDocumentToCanvas = useCallback(
        (doc: { title: string; content: string }) => {
            const center = getCanvasCenter();
            const node: CanvasNodeData = {
                id: nanoid(),
                type: CanvasNodeType.Text,
                title: doc.title,
                position: { x: center.x - 160, y: center.y - 120 },
                width: 320,
                height: 240,
                metadata: { content: doc.content, status: "success" },
            };
            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            message.success(t("documents.sentToCanvas", { name: doc.title }));
        },
        [getCanvasCenter, message, t],
    );

    // 角色工作室「一键落画布」（D2）：成套编排在 character-studio 的纯构造器里（角色节点为中心件，
    // 设定文本在左、锁定图在右成行，不建连线），这里只负责按视口中心落位与选中呈现。
    const applyCharacterStudioToCanvas = useCallback(
        (subject: Subject) => {
            const center = getCanvasCenter();
            const deployment = buildCharacterDeployment(subject, { x: center.x - NODE_DEFAULT_SIZE[CanvasNodeType.Character].width / 2, y: center.y - 180 });
            if (!deployment) return;
            setNodes((prev) => [...prev, ...deployment.nodes]);
            setSelectedNodeIds(new Set(deployment.nodes.map((item) => item.id)));
            message.success(t("subjects.studio.deployed", { name: subject.name, count: deployment.imageCount }));
        },
        [getCanvasCenter, message, t],
    );

    // 角色工作室「表情表/三视图一键派生」（ComfyReel 小项 #9）：只组装——锁定图落参考图节点、
    // 预填提示词的生成配置节点连线就绪并打开面板，用户核对后自行点生成；绝不在此发真实生成调用。
    // 无可用锁定图（组装器返回 null）或渠道未配置时都明示，不静默。
    const deriveCharacterSheetToCanvas = useCallback(
        (subject: Subject, kind: CharacterSheetKind) => {
            const center = getCanvasCenter();
            const model = effectiveConfig.imageModel || effectiveConfig.model;
            const deployment = buildCharacterSheetDeployment(
                subject,
                kind,
                { x: center.x - NODE_DEFAULT_SIZE[CanvasNodeType.Image].width / 2, y: center.y - 260 },
                { title: t(kind === "expression" ? "subjects.studio.sheetExpressionTitle" : "subjects.studio.sheetTurnaroundTitle", { name: subject.name }), model, lang: i18n.language?.startsWith("en") ? "en" : "zh" },
            );
            if (!deployment) {
                message.warning(t("subjects.studio.sheetNeedImage"));
                return;
            }
            setNodes((prev) => [...prev, ...deployment.nodes]);
            setConnections((prev) => [...prev, ...deployment.connections]);
            setSelectedNodeIds(new Set([deployment.configNodeId]));
            setSelectedConnectionId(null);
            setDialogNodeId(deployment.configNodeId);
            if (!isAiConfigReady(effectiveConfig, model)) message.warning(t("subjects.studio.sheetChannelHint"));
            else message.success(t("subjects.studio.sheetDerived", { name: subject.name, count: deployment.referenceCount }));
        },
        [effectiveConfig, getCanvasCenter, i18n.language, isAiConfigReady, message, t],
    );

    // 把一份完整项目数据应用到当前画布（快照恢复用，与打开项目时的 restore 同口径）。
    const applyProjectDataToCanvas = useCallback(async (data: CanvasProject) => {
        const cleanProject = sanitizeProjectData(data).project;
        const restoredNodes = await hydrateCanvasImages(resetInterruptedGeneration(cleanProject.nodes || []));
        const restoredSessions = await hydrateAssistantImages(cleanProject.chatSessions || []);
        setNodes(restoredNodes);
        setConnections(cleanProject.connections || []);
        setChatSessions(restoredSessions);
        setActiveChatId(cleanProject.activeChatId || null);
        setBackgroundMode(data.backgroundMode);
        setShowImageInfo(data.showImageInfo || false);
        setShowNodeTitles(data.showNodeTitles || false);
        setViewport(data.viewport);
        historyRef.current = { past: [], future: [] };
        if (historyCommitTimerRef.current) {
            clearTimeout(historyCommitTimerRef.current);
            historyCommitTimerRef.current = null;
        }
        lastHistoryRef.current = {
            nodes: restoredNodes,
            connections: cleanProject.connections || [],
            chatSessions: restoredSessions,
            activeChatId: cleanProject.activeChatId || null,
            backgroundMode: data.backgroundMode,
            showImageInfo: data.showImageInfo || false,
            showNodeTitles: data.showNodeTitles || false,
        };
        setHistoryState({ canUndo: false, canRedo: false });
    }, []);

    const handleRestoreSnapshot = useCallback(
        async (entry: ProjectSnapshotEntry) => {
            const state = useCanvasStore.getState();
            const current = state.projects.find((item) => item.id === projectId);
            if (current) {
                // 恢复前先给当前状态存一份自动快照，让恢复本身可回退；存档失败不拦恢复。
                try {
                    await createProjectSnapshot(current, { kind: "auto", label: t("history.snapshot.beforeRestore") });
                } catch {
                    console.warn("snapshot before restore failed");
                }
            }
            state.replaceProjects(
                state.projects.map((item) => (item.id === projectId ? entry.data : item)),
                state.deletedProjects,
            );
            await applyProjectDataToCanvas(entry.data);
            message.success(t("history.snapshot.restoreDone"));
        },
        [applyProjectDataToCanvas, message, projectId, t],
    );

    const handleRestoreTrashProject = useCallback((entry: ProjectTrashEntry) => {
        const state = useCanvasStore.getState();
        if (state.projects.some((item) => item.id === entry.projectId)) return;
        state.replaceProjects([...state.projects, entry.data], state.deletedProjects.filter((item) => item.id !== entry.projectId));
    }, []);

    const handleFontSizeChange = useCallback((nodeId: string, fontSize: number) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, fontSize } } : node)));
    }, []);

    const handleUploadRequest = useCallback((nodeId?: string, position?: Position) => {
        uploadTargetRef.current = { nodeId, position };
        imageInputRef.current?.click();
    }, []);

    // 音频空状态直达（第二批泳道D）：上传走既有上传替换；配音打开本节点音频生成面板（不自动生成）。
    const handleEmptyAudioAction = useCallback(
        (node: CanvasNodeData, action: CanvasEmptyAudioAction) => {
            if (action === "upload") {
                handleUploadRequest(node.id);
                return;
            }
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(node.id);
        },
        [handleUploadRequest],
    );


    const handleImageInputChange = useCallback(
        async (event: ReactChangeEvent<HTMLInputElement>) => {
            const files = Array.from(event.target.files || []).filter(
                (f) => f.type.startsWith("image/") || f.type.startsWith("video/") || isAudioFile(f),
            );
            if (!files.length) {
                uploadTargetRef.current = null;
                event.target.value = "";
                return;
            }

            const target = uploadTargetRef.current;
            const basePosition =
                target?.position ||
                screenToCanvas(
                    (containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2,
                    (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2,
                );
            const STAGGER = 40; // Offset between multiple imported files.

            // When replacing a target node, use the first file as the replacement and create the rest nearby.
            if (target?.nodeId) {
                const [first, ...rest] = files;

                // 替换上传同样立即占位显形：目标节点先转「上传中」，失败 toast + errorDetails 带原文（旧内容保留）。
                setNodes((prev) => prev.map((node) => (node.id === target.nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_LOADING, uploading: true } } : node)));
                try {
                // Replace the target node with the first file.
                if (isAudioFile(first)) {
                    const audio = await uploadMediaFile(first, "audio");
                    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === target.nodeId
                                ? {
                                      ...node,
                                      type: CanvasNodeType.Audio,
                                      title: first.name,
                                      position: { x: node.position.x + node.width / 2 - spec.width / 2, y: node.position.y + node.height / 2 - spec.height / 2 },
                                      width: spec.width,
                                      height: spec.height,
                                      metadata: { ...node.metadata, ...audioMetadata(audio), errorDetails: undefined, uploading: undefined },
                                  }
                                : node,
                        ),
                    );
                    setSelectedNodeIds(new Set([target.nodeId]));
                    setSelectedConnectionId(null);
                } else if (first.type.startsWith("video/")) {
                    const video = await uploadMediaFile(first, "video");
                    const nextSize = fitNodeSize(video.width || 1280, video.height || 720, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === target.nodeId
                                ? {
                                      ...node,
                                      type: CanvasNodeType.Video,
                                      title: first.name,
                                      position: { x: node.position.x + node.width / 2 - nextSize.width / 2, y: node.position.y + node.height / 2 - nextSize.height / 2 },
                                      width: nextSize.width,
                                      height: nextSize.height,
                                      metadata: { ...node.metadata, ...videoMetadata(video), errorDetails: undefined, uploading: undefined },
                                  }
                                : node,
                        ),
                    );
                    setSelectedNodeIds(new Set([target.nodeId]));
                    setSelectedConnectionId(null);
                } else {
                    const image = await uploadImage(first);
                    const s = fitNodeSize(image.width, image.height);
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === target.nodeId
                                ? {
                                      ...node,
                                      type: CanvasNodeType.Image,
                                      title: first.name,
                                      width: s.width,
                                      height: s.height,
                                      metadata: {
                                          ...node.metadata,
                                          ...imageMetadata(image),
                                          errorDetails: undefined,
                                          uploading: undefined,
                                          freeResize: false,
                                          images: undefined,
                                          generationType: undefined,
                                          model: undefined,
                                          size: undefined,
                                          quality: undefined,
                                          count: undefined,
                                          references: undefined,
                                          primaryImageId: undefined,
                                      },
                                  }
                                : node,
                        ),
                    );
                    setSelectedNodeIds(new Set([target.nodeId]));
                    setSelectedConnectionId(null);
                }
                } catch (error) {
                    failUploadPlaceholder(target.nodeId, first, error);
                }

                // Create the remaining files near the target node.
                for (let i = 0; i < rest.length; i++) {
                    const offsetPos = { x: basePosition.x + (i + 1) * STAGGER, y: basePosition.y + (i + 1) * STAGGER };
                    const f = rest[i];
                    if (isAudioFile(f)) {
                        void createAudioFileNode(f, offsetPos);
                    } else if (f.type.startsWith("video/")) {
                        void createVideoFileNode(f, offsetPos);
                    } else {
                        void createImageFileNode(f, offsetPos);
                    }
                }
            } else {
                // Without a replacement target, create all files near the canvas center.
                for (let i = 0; i < files.length; i++) {
                    const offsetPos = { x: basePosition.x + i * STAGGER, y: basePosition.y + i * STAGGER };
                    const f = files[i];
                    if (isAudioFile(f)) {
                        void createAudioFileNode(f, offsetPos);
                    } else if (f.type.startsWith("video/")) {
                        void createVideoFileNode(f, offsetPos);
                    } else {
                        void createImageFileNode(f, offsetPos);
                    }
                }
            }

            uploadTargetRef.current = null;
            event.target.value = "";
        },
        [createAudioFileNode, createImageFileNode, createVideoFileNode, failUploadPlaceholder, screenToCanvas, size.height, size.width],
    );

    const handleDrop = useCallback(
        (event: ReactDragEvent<HTMLDivElement>) => {
            event.preventDefault();
            const files = Array.from(event.dataTransfer.files).filter(
                (item) => item.type.startsWith("image/") || item.type.startsWith("video/") || isAudioFile(item),
            );
            if (!files.length) return;

            const basePos = screenToCanvas(event.clientX, event.clientY);
            const STAGGER = 40;
            for (let i = 0; i < files.length; i++) {
                const pos = { x: basePos.x + i * STAGGER, y: basePos.y + i * STAGGER };
                const f = files[i];
                if (isAudioFile(f)) {
                    void createAudioFileNode(f, pos);
                } else if (f.type.startsWith("video/")) {
                    void createVideoFileNode(f, pos);
                } else {
                    void createImageFileNode(f, pos);
                }
            }
        },
        [createAudioFileNode, createImageFileNode, createVideoFileNode, screenToCanvas],
    );

    const startTitleEditing = useCallback(() => {
        setTitleDraft(currentProject?.title || t("canvas.projectPage.untitledCanvas"));
        setTitleEditing(true);
    }, [currentProject?.title, t]);

    const finishTitleEditing = useCallback(() => {
        const nextTitle = titleDraft.trim();
        if (nextTitle) renameProject(projectId, nextTitle);
        setTitleEditing(false);
    }, [projectId, renameProject, titleDraft]);

    // 画布空白右键菜单（第二批）：节点右键由节点自身处理、连线右键由连线路径处理（均 stopPropagation），
    // 到这里的都是空白处右键。
    const handleCanvasBlankContextMenu = useCallback(
        (event: ReactMouseEvent) => {
            const target = event.target as HTMLElement;
            if (target.closest("[data-node-id],[data-node-panel]")) return;
            event.preventDefault();
            const connectionId = target.closest<HTMLElement>("[data-connection-id]")?.dataset.connectionId;
            if (connectionId) {
                setSelectedConnectionId(connectionId);
                setSelectedNodeIds(new Set());
                setContextMenu(null);
                setBlankMenu(null);
                setPortMenu(null);
                setConnectionMenu({ x: event.clientX, y: event.clientY, connectionId });
                return;
            }
            if (target.closest("[data-canvas-no-zoom]")) return;
            setContextMenu(null);
            setConnectionMenu(null);
            setPortMenu(null);
            setBlankMenu({ x: event.clientX, y: event.clientY, world: screenToCanvas(event.clientX, event.clientY) });
        },
        [screenToCanvas],
    );




    const deleteBatchImage = useCallback((nodeId: string, imageId: string) => {
        const node = nodesRef.current.find((item) => item.id === nodeId);
        const stackCount = node ? stackSlots(node).length : 0;
        if ((node?.metadata?.images?.length || stackCount) <= 2) setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== nodeId)));
        setNodes((prev) =>
            prev.map((item) => {
                if (item.id !== nodeId) return item;
                if (item.type === CanvasNodeType.Video || item.type === CanvasNodeType.Audio) return deleteStackSlot(item, imageId);
                const images = item.metadata?.images?.filter((image) => image.id !== imageId) || [];
                return { ...item, metadata: { ...item.metadata, images, count: images.length, primaryImageId: item.metadata?.primaryImageId === imageId ? images[0]?.id : item.metadata?.primaryImageId } };
            }),
        );
    }, []);

    const retryBatchImage = useCallback((node: CanvasNodeData, imageId: string) => void handleRetryNode(node, imageId), [handleRetryNode]);

    const generateImageFromTextNode = useCallback(
        (node: CanvasNodeData) => {
            const prompt = (node.metadata?.content || node.metadata?.prompt || "").trim();
            if (!prompt) {
                message.warning(t("canvas.projectPage.emptyTextImage"));
                return;
            }
            const sourceNode = nodesRef.current.find((item) => item.id === node.id);
            if (!sourceNode) return;
            const nodeSize = getNodeSpec(CanvasNodeType.Config);
            const configNode = createCanvasNode(
                CanvasNodeType.Config,
                {
                    x: sourceNode.position.x + sourceNode.width + 96 + nodeSize.width / 2,
                    y: sourceNode.position.y + sourceNode.height / 2,
                },
                {
                    prompt: "",
                    model: effectiveConfig.imageModel || effectiveConfig.model,
                    size: effectiveConfig.size,
                    count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                },
            );
            const connection = { id: nanoid(), fromNodeId: sourceNode.id, toNodeId: configNode.id };
            const nextNodes = nodesRef.current.map((item) => (item.id === sourceNode.id ? { ...item, metadata: { ...item.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS } } : item)).concat(configNode);
            const nextConnections = [...connectionsRef.current, connection];
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, message, t],
    );

    // 空状态直达动作（图片）：上传走既有上传替换；图生图选图进入参考选择连入本节点；
    // 高清选图进入选图拦截，选中图片复制进本节点后打开放大弹窗（不留空孤儿节点）。
    const handleEmptyImageAction = useCallback(
        (node: CanvasNodeData, action: CanvasEmptyImageAction) => {
            if (action === "upload") {
                handleUploadRequest(node.id);
                return;
            }
            if (action === "assets") {
                assetTargetRef.current = node.id;
                setAssetPickerOpen(true);
                return;
            }
            if (action === "upscale") setEmptyActionPicker({ nodeId: node.id, action: "upscale" });
            startNodeReferenceSelection(node.id);
        },
        [handleUploadRequest, startNodeReferenceSelection],
    );

    // 空状态直达动作（文本）：文生视频/生音乐建下游配置节点连线并打开面板（不自动生成）；
    // 反推进入选图拦截复用本文本节点；导入文本读本地 .txt/.md/.docx/.pdf（≤20MB）填入本节点。
    const handleEmptyTextAction = useCallback(
        (node: CanvasNodeData, action: CanvasEmptyTextAction) => {
            if (action === "importText") {
                importTextTargetRef.current = node.id;
                importTextInputRef.current?.click();
                return;
            }
            if (action === "reversePrompt") {
                setEmptyActionPicker({ nodeId: node.id, action: "reversePrompt" });
                startNodeReferenceSelection(node.id);
                return;
            }
            const mode = action === "textToVideo" ? "video" : "audio";
            const configSpec = getNodeSpec(CanvasNodeType.Config);
            const configNode = {
                ...createCanvasNode(
                    CanvasNodeType.Config,
                    { x: node.position.x + node.width + 96 + configSpec.width / 2, y: node.position.y + node.height / 2 },
                    {
                        generationMode: mode,
                        model: mode === "video" ? effectiveConfig.videoModel || effectiveConfig.model : effectiveConfig.audioModel || effectiveConfig.model,
                        count: 1,
                    },
                ),
                title: t(mode === "video" ? "canvas.node.emptyTextToVideo" : "canvas.node.emptyTextMusic"),
            };
            setNodes((prev) => [...prev, configNode]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: configNode.id }]);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
        },
        [effectiveConfig.audioModel, effectiveConfig.model, effectiveConfig.videoModel, startNodeReferenceSelection, t],
    );

    const handleImportTextFile = useCallback(
        async (event: ReactChangeEvent<HTMLInputElement>) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            const targetId = importTextTargetRef.current;
            importTextTargetRef.current = null;
            if (!file || !targetId) return;
            try {
                // docx/pdf/md/txt 本机解析（≤20MB）；失败明示原因，绝不把乱码/半成品填进节点。
                const result = importTextDocument(file.name, new Uint8Array(await file.arrayBuffer()));
                if (!result.ok) {
                    if (result.code === "empty") message.warning(t("canvas.node.emptyTextImportEmpty"));
                    else if (result.code === "tooLarge") message.error(t("canvas.node.importTooLarge", { size: result.detail || "", max: TEXT_IMPORT_MAX_BYTES / 1024 / 1024 }));
                    else if (result.code === "unsupported") message.error(t("canvas.node.importUnsupported"));
                    else if (result.code === "pdfNoText") message.error(t("canvas.node.importPdfNoText"));
                    else if (result.code === "pdfEncrypted") message.error(t("canvas.node.importPdfEncrypted"));
                    // 泳道 B：扫描版/乱码/不支持过滤器细化形态 + 可恢复路径（文案 key 由集成补，defaultValue 先行）。
                    else if (result.code === "pdfScanned" || result.code === "pdfGarbled" || result.code === "pdfUnsupportedFilter")
                        message.error(t(`canvas.node.import${result.code[0].toUpperCase()}${result.code.slice(1)}`, { defaultValue: textImportRecovery(result.code).hint }));
                    else message.error(`${t("canvas.node.importCorrupt")}${result.detail ? `：${result.detail}` : ""}`);
                    return;
                }
                const content = result.text;
                setNodes((prev) => prev.map((node) => (node.id === targetId ? { ...node, metadata: { ...node.metadata, content, prompt: content, richText: result.rich, status: NODE_STATUS_SUCCESS } } : node)));
                message.success(t("canvas.node.emptyTextImportSuccess", { name: file.name }));
                result.warnings?.forEach((warning) => message.warning(warning));
            } catch (error) {
                message.error(`${t("canvas.node.emptyTextImportFailed")}：${error instanceof Error ? error.message : String(error)}`);
            }
        },
        [message, t],
    );

    const insertAssistantImage = useCallback(
        async (image: CanvasAssistantImage) => {
            const storedImage = image.storageKey ? { url: image.dataUrl, storageKey: image.storageKey, width: 1, height: 1, bytes: 0, mimeType: "image/png" } : await uploadImage(image.dataUrl);
            await ensureImagePreview(storedImage.storageKey);
            const meta = storedImage.width === 1 && storedImage.height === 1 ? await readImageMeta(storedImage.url) : storedImage;
            const config = fitNodeSize(meta.width, meta.height);
            const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const node: CanvasNodeData = {
                id,
                type: CanvasNodeType.Image,
                title: image.prompt.slice(0, 32) || "Generated Image",
                position: { x: center.x - config.width / 2, y: center.y - config.height / 2 },
                width: config.width,
                height: config.height,
                metadata: { ...imageMetadata({ ...storedImage, width: meta.width, height: meta.height }), prompt: image.prompt },
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(id);
        },
        [screenToCanvas, size.height, size.width],
    );

    const insertAssistantText = useCallback(
        (text: string, title?: string) => {
            const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            const node = {
                ...createCanvasNode(CanvasNodeType.Text, center, { content: text, status: NODE_STATUS_SUCCESS }),
                title: title || text.slice(0, 32) || "Assistant Text",
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
        },
        [screenToCanvas, size.height, size.width],
    );

    const handleAssetInsert = useCallback(
        (payload: InsertAssetPayload) => {
            // 空图片节点素材库入口：图片填入目标节点（中心保持、按原比例 fit，与上传替换同口径）；
            // 选了非图片素材则不填入、走原新建逻辑并明示，避免素材落点与预期不符。
            const assetTargetId = assetTargetRef.current;
            assetTargetRef.current = null;
            if (assetTargetId && payload.kind === "image") {
                void (async () => {
                    const storedImage = payload.storageKey ? { url: payload.dataUrl, storageKey: payload.storageKey, width: 1, height: 1, bytes: 0, mimeType: "image/png" } : await uploadImage(payload.dataUrl);
                    await ensureImagePreview(storedImage.storageKey);
                    const meta = storedImage.width === 1 && storedImage.height === 1 ? await readImageMeta(storedImage.url) : storedImage;
                    const size = fitNodeSize(meta.width, meta.height);
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === assetTargetId
                                ? { ...node, position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 }, width: size.width, height: size.height, metadata: { ...node.metadata, ...imageMetadata({ ...storedImage, width: meta.width, height: meta.height }) } }
                                : node,
                        ),
                    );
                    setSelectedNodeIds(new Set([assetTargetId]));
                })();
                setAssetPickerOpen(false);
                return;
            }
            if (assetTargetId) message.info(t("canvas.node.emptyImageAssetsNonImage", { defaultValue: "所选素材不是图片，已按新建节点插入，未填入空图片节点" }));
            if (payload.kind === "text") {
                insertAssistantText(payload.content, payload.title);
            } else if (payload.kind === "video") {
                const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
                const id = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                const nextSize = fitNodeSize(payload.width || spec.width, payload.height || spec.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                setNodes((prev) => [
                    ...prev,
                    {
                        id,
                        type: CanvasNodeType.Video,
                        title: payload.title,
                        position: { x: center.x - nextSize.width / 2, y: center.y - nextSize.height / 2 },
                        width: nextSize.width,
                        height: nextSize.height,
                        metadata: { content: payload.url, storageKey: payload.storageKey, status: NODE_STATUS_SUCCESS, naturalWidth: payload.width, naturalHeight: payload.height },
                    },
                ]);
                setSelectedNodeIds(new Set([id]));
            } else if (payload.kind === "audio") {
                const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
                const id = `audio-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                setNodes((prev) => [
                    ...prev,
                    {
                        id,
                        type: CanvasNodeType.Audio,
                        title: payload.title,
                        position: { x: center.x - spec.width / 2, y: center.y - spec.height / 2 },
                        width: spec.width,
                        height: spec.height,
                        metadata: { content: payload.url, storageKey: payload.storageKey, status: NODE_STATUS_SUCCESS, bytes: payload.bytes || 0, mimeType: payload.mimeType || "audio/mpeg", durationMs: payload.durationMs },
                    },
                ]);
                setSelectedNodeIds(new Set([id]));
            } else {
                insertAssistantImage({ id: `asset-${Date.now()}`, prompt: payload.title, dataUrl: payload.dataUrl, storageKey: payload.storageKey });
            }
            setAssetPickerOpen(false);
        },
        [insertAssistantImage, insertAssistantText, message, screenToCanvas, size.height, size.width, t],
    );

    // Memoize every callback and render function passed to CanvasNode.
    // CanvasNode uses React.memo, but new prop references would invalidate it on every render and rerender every node
    // during click, hover, or viewport changes, which is especially expensive for Markdown. These useCallback values
    // and their memoized map/handler dependencies remain stable during interaction, so unchanged nodes do not rerender.
    const handleNodeHoverStart = useCallback((nodeId: string) => {
        if (nodeDraggingRef.current) return;
        setHoveredNodeId(nodeId);
    }, []);
    const handleNodeHoverEnd = useCallback((nodeId: string) => {
        setHoveredNodeId((current) => (current === nodeId ? null : current));
    }, []);
    const handleNodeViewImage = useCallback((node: CanvasNodeData, imageId?: string) => {
        setPreviewNodeId(node.id);
        setPreviewImageId(imageId || null);
    }, []);
    const handleNodeRetry = useCallback(
        (node: CanvasNodeData) => {
            if (node.type === CanvasNodeType.Text && (node.metadata?.textCount || 1) > 1) {
                void generateNodeRef.current?.(node.id, "text", node.metadata?.prompt || "");
                return;
            }
            void handleRetryNode(node);
        },
        [handleRetryNode],
    );
    const handleNodeContextMenu = useCallback((event: ReactMouseEvent, nodeId: string) => {
        event.preventDefault();
        event.stopPropagation();
        setSelectedNodeIds((current) => (current.has(nodeId) ? current : new Set([nodeId])));
        setSelectedConnectionId(null);
        setBlankMenu(null);
        setConnectionMenu(null);
        setPortMenu(null);
        setContextMenu({ type: "node", x: event.clientX, y: event.clientY, nodeId });
    }, []);

    // 壳层/画布层稳定回调：内联箭头会打穿 CanvasNode/ConnectionPath 的 memo，
    // 并让 xhcy-canvas 的 window 监听 effect 每帧解绑重绑（onViewportChange/onCanvasDeselect）。
    const handleAudioToolResult = useCallback((node: CanvasNodeData, results: CanvasAudioToolResult[]) => void landAudioToolResults(node, results), [landAudioToolResults]);
    const handleCanvasViewportChange = useCallback((next: ViewportTransform) => {
        setViewport(next);
        setContextMenu(null);
        setBlankMenu(null);
        setConnectionMenu(null);
        setPortMenu(null);
    }, []);
    const handleCanvasMouseDownShell = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            // 空白按下关浮层（Agent 浮层豁免：对话中点选节点是正常工作流）。
            closeFloatingPanels();
            if (!referencePickerNodeId) handleCanvasMouseDown(event);
        },
        [closeFloatingPanels, handleCanvasMouseDown, referencePickerNodeId],
    );
    const handleCanvasDeselectShell = useCallback(() => {
        closeFloatingPanels();
        deselectCanvas();
    }, [closeFloatingPanels, deselectCanvas]);
    const handleCanvasDoubleClickShell = useCallback(
        (event: ReactMouseEvent<HTMLDivElement>) => {
            if (referencePickerNodeId) return;
            setContextMenu(null);
            setNodeCreatePosition(screenToCanvas(event.clientX, event.clientY));
        },
        [referencePickerNodeId, screenToCanvas],
    );
    const handleConnectionSelect = useCallback((connectionId: string) => {
        setSelectedConnectionId(connectionId);
        setSelectedNodeIds(new Set());
        setContextMenu(null);
    }, []);
    const handleConnectionContextMenu = useCallback((event: ReactMouseEvent<SVGPathElement>, connectionId: string) => {
        setSelectedConnectionId(connectionId);
        setSelectedNodeIds(new Set());
        setContextMenu(null);
        setBlankMenu(null);
        setPortMenu(null);
        setConnectionMenu({ x: event.clientX, y: event.clientY, connectionId });
    }, []);
    const handleCancelTitleEditing = useCallback(() => setTitleEditing(false), []);
    const handleGoHome = useCallback(() => navigate("/"), [navigate]);
    const handleGoProjects = useCallback(() => navigate("/canvas"), [navigate]);
    const handleUploadFromShell = useCallback(() => handleUploadRequest(), [handleUploadRequest]);
    const handleOpenPlugins = useCallback(() => setPluginManagerOpen(true), []);
    const handleOpenTasks = useCallback(() => chromeTogglePanel("tasks"), [chromeTogglePanel]);
    const compactAgentStatus = useMemo(
        () => ({ connected: localAgentConnected, enabled: localAgentEnabled, activity: localAgentActivity }),
        [localAgentActivity, localAgentConnected, localAgentEnabled],
    );
    const minimapStyle = useMemo(() => ({ left: 68, bottom: chromeTimelineOpen ? 252 : undefined }), [chromeTimelineOpen]);
    const zoomControlsStyle = useMemo(() => ({ left: 64, bottom: chromeTimelineOpen ? 252 : undefined }), [chromeTimelineOpen]);
    const handleToggleMiniMap = useCallback(() => setMiniMapManualOpen(!isMiniMapOpen), [isMiniMapOpen]);

    const renderNodePanel = useCallback(
        (panelNode: CanvasNodeData) =>
            getNodeDefinition(panelNode.type)?.Panel ? (
                renderPluginPanel(panelNode)
            ) : panelNode.type === CanvasNodeType.Config ? (
                <CanvasConfigComposer
                    nodeId={panelNode.id}
                    nodes={nodes}
                    connections={connections}
                    value={panelNode.metadata?.composerContent ?? panelNode.metadata?.prompt ?? ""}
                    inputs={configInputsById.get(panelNode.id) || []}
                    connectedNodes={connectedNodesByNodeId.get(panelNode.id) || []}
                    onChange={(composerContent) => handleConfigNodeChange(panelNode.id, { composerContent })}
                    directorSelections={panelNode.metadata?.directorSelections}
                    onDirectorSelectionsChange={(selections) => handleConfigNodeChange(panelNode.id, { directorSelections: selections })}
                    stylePalette={panelNode.metadata?.stylePalette}
                    styleGrading={panelNode.metadata?.styleGrading}
                    onStylePaletteChange={(palette) => handleConfigNodeChange(panelNode.id, { stylePalette: palette })}
                    onStyleGradingChange={(gradingId) => handleConfigNodeChange(panelNode.id, { styleGrading: gradingId })}
                    referenceRoles={panelNode.metadata?.referenceRoles}
                    referenceOrder={panelNode.metadata?.referenceOrder}
                    onReferenceRolesChange={(roles) => handleConfigNodeChange(panelNode.id, { referenceRoles: roles })}
                    onReferenceOrderChange={(order) => handleConfigNodeChange(panelNode.id, { referenceOrder: order })}
                    mode={panelNode.metadata?.generationMode || "image"}
                    onFocusNode={focusNode}
                    onClose={() => setDialogNodeId(null)}
                    onDisconnectReference={disconnectNodeReference}
                    onStartReferenceSelection={startNodeReferenceSelection}
                    onAddReference={(payload) => void addReferenceFromSource(panelNode.id, payload)}
                    onAutoLinkReference={autoLinkReference}
                    onAutoLinkRemove={autoLinkRemove}
                    onSlashConfigPatch={(patch) => handleConfigNodeChange(panelNode.id, patch)}
                    node={panelNode}
                    isRunning={runningNodeId === panelNode.id}
                    canGenerate={Boolean((panelNode.metadata?.composerContent ?? panelNode.metadata?.prompt ?? "").trim()) || ((panelNode.metadata?.generationMode || "image") === "audio" ? (configInputsById.get(panelNode.id) || []).some((input) => input.type === "text") : (configInputsById.get(panelNode.id) || []).length > 0)}
                    onConfigChange={handleConfigNodeChange}
                    onStop={confirmStopGeneration}
                    onGenerate={(nodeId) => {
                        const target = nodesRef.current.find((item) => item.id === nodeId);
                        void handleGenerateNode(nodeId, target?.metadata?.generationMode || "image", target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "");
                    }}
                />
            ) : (
                <CanvasNodePromptPanel
                    node={panelNode}
                    nodes={nodes}
                    connections={connections}
                    isRunning={runningNodeId === panelNode.id}
                    mentionReferences={mentionReferencesByNodeId.get(panelNode.id) || EMPTY_REFERENCES}
                    connectedNodes={connectedNodesByNodeId.get(panelNode.id) || []}
                    onPromptChange={handleNodePromptChange}
                    onConfigChange={handleConfigNodeChange}
                    onGenerate={handleGenerateNode}
                    onStop={confirmStopGeneration}
                    onDisconnectReference={disconnectNodeReference}
                    onStartReferenceSelection={startNodeReferenceSelection}
                    onAddReference={(payload) => void addReferenceFromSource(panelNode.id, payload)}
                    onAutoLinkReference={autoLinkReference}
                    onAutoLinkRemove={autoLinkRemove}
                    onFocusNode={focusNode}
                    onClose={() => setDialogNodeId(null)}
                    onPanoramaView={panoramaViewNode}
                    modeOverride={getNodeDefinition(panelNode.type)?.useBuiltinPanel?.mode}
                    onImageSettingsOpenChange={(open) => {
                        setNodeImageSettingsOpen(open);
                        if (open) setToolbarNodeId(null);
                    }}
                />
            ),
        [addReferenceFromSource, autoLinkReference, autoLinkRemove, configInputsById, confirmStopGeneration, connectedNodesByNodeId, connections, disconnectNodeReference, focusNode, handleConfigNodeChange, handleGenerateNode, handleNodePromptChange, mentionReferencesByNodeId, nodes, panoramaViewNode, renderPluginPanel, runningNodeId, startNodeReferenceSelection],
    );

    // AI 剪辑文本通道：与提示词优化同口径（text 能力模型 + requestImageQuestion），空返回占位文案拦截抛错。
    const callSequenceTextModel = useCallback(
        async (prompt: string) => {
            const textConfig = { ...effectiveConfig, model: resolveModelForCapability(effectiveConfig, undefined, "text") };
            if (!isAiConfigReady(textConfig, textConfig.model)) throw new Error(t("canvas.promptPanel.assistTextModelNotReady"));
            const answer = await requestImageQuestion(textConfig, [{ role: "user", content: prompt }], () => undefined);
            if (!answer.trim() || answer.trim() === t("apiErrors.noContent")) throw new Error(t("canvas.promptPanel.assistEmptyResult"));
            return answer;
        },
        [effectiveConfig, isAiConfigReady, t],
    );
    const currentBoardNodeId = useCanvasChromeStore((state) => state.currentBoardNodeId);
    const sequenceFilm = useMemo(() => assembleFilmSequence(nodes, sequence, currentBoardNodeId || undefined), [nodes, sequence, currentBoardNodeId]);

    const renderNodeContentPanel = useCallback(
        (contentNode: CanvasNodeData) =>
            contentNode.type === CanvasNodeType.Sequence ? (
                <SequenceNodeCard node={contentNode} film={sequenceFilm} theme={theme} onOpenEditor={(node) => setSequenceEditorNodeId(node.id)} />
            ) : (
                <CanvasConfigNodePanel
                node={contentNode}
                isRunning={runningNodeId === contentNode.id}
                inputSummary={getInputSummary(configInputsById.get(contentNode.id) || [])}
                onConfigChange={handleConfigNodeChange}
                onComposerToggle={() => setDialogNodeId((current) => (current === contentNode.id ? null : contentNode.id))}
                onStop={confirmStopGeneration}
                onGenerate={(nodeId) => {
                    const target = nodesRef.current.find((item) => item.id === nodeId);
                    void handleGenerateNode(nodeId, target?.metadata?.generationMode || "image", target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "");
                }}
                />
            ),
        [configInputsById, confirmStopGeneration, handleConfigNodeChange, handleGenerateNode, runningNodeId, sequenceFilm, theme],
    );

    const hoverPreviewNode = hoverPreviewNodeId ? nodeById.get(hoverPreviewNodeId) || null : null;
    const hoverPreviewMedia =
        hoverPreviewNode && (hoverPreviewNode.type === CanvasNodeType.Image || hoverPreviewNode.type === CanvasNodeType.Video) && hoverPreviewNode.metadata?.content
            ? {
                  video: hoverPreviewNode.type === CanvasNodeType.Video,
                  src: hoverPreviewNode.metadata.content,
                  width: hoverPreviewNode.metadata.naturalWidth || hoverPreviewNode.width,
                  height: hoverPreviewNode.metadata.naturalHeight || hoverPreviewNode.height,
              }
            : null;
    const showHoverPreview = Boolean(hoverPreviewMedia);
    const retainedPreviewRef = useRef<{ video: boolean; src: string; title: string; width: number; height: number } | null>(null);
    // Written during render on purpose: the overlay stays mounted while it fades out, so the last preview has to be
    // retained after the hovered node clears. Sizing reuses the measured container size instead of reading layout here.
    if (hoverPreviewMedia) {
        const previewSize = fitNodeSize(hoverPreviewMedia.width, hoverPreviewMedia.height, size.width * 0.9, size.height * 0.9);
        retainedPreviewRef.current = { video: hoverPreviewMedia.video, src: hoverPreviewMedia.src, title: hoverPreviewNode?.title || "", width: previewSize.width, height: previewSize.height };
    }
    const retainedPreview = retainedPreviewRef.current;

    // 画布壳浮层派生数据（第二批）：连线菜单的任务 ID、端口菜单候选、节点搜索结果、键盘连线源节点名。
    const shellNodeTypeLabel = (node: CanvasNodeData) => (isBuiltinType(node.type) ? t(`canvas.nodeTypes.${node.type}`) : getNodeDefinition(node.type)?.title || node.type);
    const connectionMenuConnection = connectionMenu ? connections.find((connection) => connection.id === connectionMenu.connectionId) : undefined;
    const connectionMenuTaskId = connectionMenuConnection ? connectionTaskId(connectionMenuConnection, nodes) : "";
    const portMenuCandidates = portMenu ? portConnectCandidates(portMenu.handle, nodes, connections).map((node) => ({ id: node.id, title: node.title || t("canvas.node.untitled"), typeLabel: shellNodeTypeLabel(node) })) : [];
    const nodeSearchResults = nodeSearchOpen ? searchCanvasNodes(nodes, nodeSearchQuery).map((match) => ({ id: match.node.id, title: match.node.title || t("canvas.node.untitled"), typeLabel: shellNodeTypeLabel(match.node) })) : [];
    const keyboardConnectNode = keyboardConnectNodeId ? nodeById.get(keyboardConnectNodeId) : undefined;

    // 命令面板条目（批1，差距表 M14）：打开面板/设置、新建节点、动作、定位节点，
    // 全部接真实动作不摆假入口；定位节点复用 Ctrl+F 的 searchCanvasNodes 数据。
    const commandNodeIcon = (type: CanvasNodeTypeId): CommandPaletteIconId =>
        type === CanvasNodeType.Image
            ? "image"
            : type === CanvasNodeType.Video
              ? "video"
              : type === CanvasNodeType.Audio
                ? "audio"
                : type === CanvasNodeType.Text
                  ? "text"
                  : type === CanvasNodeType.Config
                    ? "config"
                    : type === CanvasNodeType.Group
                      ? "group"
                      : type === CanvasNodeType.Character
                        ? "character"
                        : type === CanvasNodeType.Director3d
                          ? "director3d"
                          : type === CanvasNodeType.Style
                            ? "style"
                            : type === CanvasNodeType.Sequence
                              ? "sequence"
                              : type === MEMO_NODE_TYPE
                                ? "memo"
                                : type === PANORAMA_NODE_TYPE
                                  ? "panorama"
                                  : "node";
    const panelCommand = (id: "tasks" | "stage" | "board" | "subjects" | "docs" | "history", name: string, icon: CommandPaletteIconId, keywords: string): CanvasCommand => ({
        id: `open-${id}`,
        group: t("canvas.commandPalette.groupOpen"),
        title: t(chromeActivePanel === id ? "canvas.commandPalette.closePanel" : "canvas.commandPalette.openPanel", { name }),
        keywords,
        icon,
        run: () => chromeTogglePanel(id),
    });
    const createCommand = (type: CanvasNodeTypeId, name: string, keywords: string): CanvasCommand => ({
        id: `create-${type}`,
        group: t("canvas.commandPalette.groupCreate"),
        title: t("canvas.commandPalette.createNode", { name }),
        keywords,
        icon: commandNodeIcon(type),
        run: () => createNode(type),
    });
    const canvasCommands: CanvasCommand[] = commandPaletteOpen
        ? [
              panelCommand("tasks", t("canvas.generationTask.title"), "tasks", "tasks renwu shengcheng"),
              panelCommand("stage", t("canvas.storyboardPanel.title"), "stage", "storyboard stage fenjing jieduan"),
              panelCommand("board", t("storyboard.board.title"), "board", "storyboard board kanban fenjing"),
              panelCommand("subjects", t("subjects.title"), "subjects", "subjects zhuti juese"),
              panelCommand("docs", t("documents.title"), "docs", "documents wendang"),
              panelCommand("history", t("history.title"), "history", "history lishi kuaizhao"),
              {
                  id: "open-inspiration",
                  group: t("canvas.commandPalette.groupOpen"),
                  title: t(inspirationOpen ? "canvas.commandPalette.closePanel" : "canvas.commandPalette.openPanel", { name: t("canvas.inspiration.title") }),
                  keywords: "inspiration linggan tishici fengge moban",
                  icon: "inspiration",
                  run: () => useCanvasChromeStore.getState().toggleInspiration(),
              },
              {
                  id: "open-agent",
                  group: t("canvas.commandPalette.groupOpen"),
                  title: t(agentPanelOpen ? "canvas.commandPalette.closePanel" : "canvas.commandPalette.openPanel", { name: "Agent" }),
                  hint: "Ctrl J",
                  keywords: "agent codex claude duihua",
                  icon: "agent",
                  run: toggleAgentPanel,
              },
              {
                  id: "toggle-timeline",
                  group: t("canvas.commandPalette.groupOpen"),
                  title: t(chromeTimelineOpen ? "canvas.commandPalette.closePanel" : "canvas.commandPalette.openPanel", { name: t("canvas.shell.timelineTab") }),
                  keywords: "timeline shijianxian jianji",
                  icon: "timeline",
                  run: chromeToggleTimeline,
              },
              {
                  id: "toggle-sidebar",
                  group: t("canvas.commandPalette.groupOpen"),
                  title: t(sidePanelOpen ? "canvas.commandPalette.closePanel" : "canvas.commandPalette.openPanel", { name: t("canvas.commandPalette.sidebarName") }),
                  keywords: "sidebar cebianlan yuansu",
                  icon: "sidebar",
                  run: () => useCanvasSidePanelStore.getState().togglePanel(),
              },
              {
                  id: "toggle-minimap",
                  group: t("canvas.commandPalette.groupOpen"),
                  title: t(isMiniMapOpen ? "canvas.commandPalette.closePanel" : "canvas.commandPalette.openPanel", { name: t("canvas.miniMapTitle") }),
                  keywords: "minimap xiaoditu",
                  icon: "minimap",
                  run: handleToggleMiniMap,
              },
              {
                  id: "open-settings",
                  group: t("canvas.commandPalette.groupOpen"),
                  title: t("canvas.commandPalette.openPanel", { name: t("navigation.config") }),
                  keywords: "settings config shezhi qudao miyao",
                  icon: "settings",
                  run: () => openConfigDialog(false),
              },
              {
                  id: "open-plugins",
                  group: t("canvas.commandPalette.groupOpen"),
                  title: t("canvas.commandPalette.openPanel", { name: t("topNav.plugins") }),
                  keywords: "plugins chajian",
                  icon: "plugins",
                  run: handleOpenPlugins,
              },
              {
                  id: "open-custom-actions",
                  group: t("canvas.commandPalette.groupOpen"),
                  title: t("canvas.commandPalette.openPanel", { name: t("canvas.customActions.title") }),
                  keywords: "custom actions zidongyi dongzuo",
                  icon: "customActions",
                  run: () => setCustomActionsOpen(true),
              },
              {
                  id: "open-shortcuts",
                  group: t("canvas.commandPalette.groupOpen"),
                  title: t("canvas.commandPalette.openPanel", { name: t("canvas.shortcuts") }),
                  keywords: "shortcuts kuaijiejian",
                  icon: "shortcuts",
                  run: openShortcuts,
              },
              {
                  id: "search-nodes",
                  group: t("canvas.commandPalette.groupOpen"),
                  title: t("canvas.shortcut.searchNodes"),
                  hint: "Ctrl F",
                  keywords: "search sousuo jiedian",
                  icon: "search",
                  run: () => {
                      setNodeSearchQuery("");
                      setNodeSearchOpen(true);
                  },
              },
              createCommand(CanvasNodeType.Image, t("canvas.toolbar.image"), "image tupian shengtu"),
              createCommand(CanvasNodeType.Video, t("canvas.toolbar.video"), "video shipin shengshipin"),
              createCommand(CanvasNodeType.Audio, t("canvas.toolbar.audio"), "audio yinpin peiyin"),
              createCommand(CanvasNodeType.Text, t("canvas.toolbar.text"), "text wenben juben"),
              createCommand(CanvasNodeType.Config, t("canvas.toolbar.config"), "config peizhi shengcheng"),
              createCommand(CanvasNodeType.Group, t("canvas.toolbar.group"), "group fenzu"),
              createCommand(CanvasNodeType.Character, t("canvas.nodeTypes.character"), "character juese"),
              createCommand(CanvasNodeType.Director3d, t("canvas.nodeTypes.director3d"), "director 3d daoyan"),
              createCommand(CanvasNodeType.Style, t("canvas.nodeTypes.style"), "style fengge peise"),
              createCommand(CanvasNodeType.Sequence, t("timeline4e.nodeTitle"), "sequence timeline jianji chengpian"),
              createCommand(MEMO_NODE_TYPE, t("canvas.memo.title"), "memo sticky note bianlitie beizhu"),
              createCommand(PANORAMA_NODE_TYPE, t("canvas.panorama.title"), "panorama 360 quanjing"),
              {
                  id: "undo",
                  group: t("canvas.commandPalette.groupAction"),
                  title: t("canvas.undo"),
                  hint: "Ctrl Z",
                  keywords: "undo chexiao",
                  icon: "undo",
                  disabled: !historyState.canUndo,
                  disabledReason: t("canvas.commandPalette.noUndo"),
                  run: undoCanvas,
              },
              {
                  id: "redo",
                  group: t("canvas.commandPalette.groupAction"),
                  title: t("canvas.redo"),
                  hint: "Ctrl Shift Z",
                  keywords: "redo chongzuo huifu",
                  icon: "redo",
                  disabled: !historyState.canRedo,
                  disabledReason: t("canvas.commandPalette.noRedo"),
                  run: redoCanvas,
              },
              { id: "tidy", group: t("canvas.commandPalette.groupAction"), title: t("canvas.toolbar.tidy"), hint: "Shift Alt F", keywords: "tidy zhengli pailie", icon: "tidy", run: tidyCanvas },
              { id: "fit-canvas", group: t("canvas.commandPalette.groupAction"), title: t("canvas.resetView"), hint: "Ctrl 0", keywords: "fit view shiying quantu", icon: "fit", run: resetViewport },
              {
                  id: "fit-selection",
                  group: t("canvas.commandPalette.groupAction"),
                  title: t("canvas.shortcut.fitSelection"),
                  hint: ".",
                  keywords: "fit selection shiying xuanzhong",
                  icon: "fit",
                  disabled: !selectedNodeIds.size,
                  disabledReason: t("canvas.commandPalette.needSelection"),
                  run: () => {
                      const selected = nodes.filter((node) => selectedNodeIds.has(node.id));
                      if (selected.length) setViewport(fitViewportToNodes(selected, size));
                  },
              },
              {
                  id: "duplicate-selection",
                  group: t("canvas.commandPalette.groupAction"),
                  title: t("canvas.shortcut.duplicate"),
                  hint: "Ctrl D",
                  keywords: "duplicate fuzhi",
                  icon: "duplicate",
                  disabled: !selectedNodeIds.size,
                  disabledReason: t("canvas.commandPalette.needSelection"),
                  run: () => duplicateSelectedNodes(),
              },
              {
                  id: "tool-select",
                  group: t("canvas.commandPalette.groupAction"),
                  title: `${t("canvas.toolbar.select")} · ${t("canvas.shortcut.toolSelect")}`,
                  hint: "V",
                  keywords: "select xuanze gongju",
                  icon: "toolSelect",
                  run: () => setCanvasTool("select"),
              },
              { id: "tool-pan", group: t("canvas.commandPalette.groupAction"), title: `${t("canvas.toolbar.pan")} · ${t("canvas.shortcut.toolPan")}`, hint: "H", keywords: "pan move yidong tuodong", icon: "toolPan", run: () => setCanvasTool("pan") },
              { id: "upload", group: t("canvas.commandPalette.groupAction"), title: t("canvas.importAsset"), keywords: "upload import shangchuan daoru", icon: "upload", run: handleUploadFromShell },
              { id: "export", group: t("canvas.commandPalette.groupAction"), title: t("canvas.exportCurrent"), keywords: "export daochu", icon: "export", run: () => void exportCurrentProject() },
              ...searchCanvasNodes(nodes, commandQuery, commandQuery.trim() ? 30 : 8).map(
                  (match): CanvasCommand => ({
                      id: `node-${match.node.id}`,
                      group: t("canvas.commandPalette.groupNode"),
                      title: match.node.title || t("canvas.node.untitled"),
                      hint: shellNodeTypeLabel(match.node),
                      keywords: shellNodeTypeLabel(match.node),
                      icon: commandNodeIcon(match.node.type),
                      preMatched: true,
                      run: () => focusNode(match.node.id),
                  }),
              ),
          ]
        : [];


    if (!projectLoaded) return <CanvasRefreshShell />;

    return (
        <main className="flex h-full min-h-0 overflow-hidden" style={{ background: theme.canvas.background, color: theme.node.text }}>
            <CanvasSidePanel nodes={nodes} selectedNodeIds={selectedNodeIds} onFocusNode={focusNode} onPreviewNode={(nodeId) => { setPreviewNodeId(nodeId); setPreviewImageId(null); }} onHoverNode={setHoverPreviewNodeId} onInsertAsset={handleAssetInsert} onNodesChange={setNodes} sequenceEdits={sequence} projectId={projectId} deliveryBaselines={deliveryBaselines} onConfirmDelivery={setDeliveryBaselines} />
            <section
                className="relative min-w-0 flex-1 overflow-hidden"
                onMouseMoveCapture={(event) => {
                    const rect = containerRef.current?.getBoundingClientRect();
                    if (rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) {
                        lastMouseWorldRef.current = screenToCanvas(event.clientX, event.clientY);
                    }
                }}
            >
                <CanvasTopBar
                    title={currentProject?.title || t("canvas.projectPage.untitledCanvas")}
                    titleDraft={titleDraft}
                    isTitleEditing={titleEditing}
                    onTitleDraftChange={setTitleDraft}
                    onStartTitleEditing={startTitleEditing}
                    onFinishTitleEditing={finishTitleEditing}
                    onCancelTitleEditing={handleCancelTitleEditing}
                    canUndo={historyState.canUndo}
                    canRedo={historyState.canRedo}
                    onHome={handleGoHome}
                    onProjects={handleGoProjects}
                    onCreateProject={createAndOpenProject}
                    onDeleteProject={deleteCurrentProject}
                    onExportProject={exportCurrentProject}
                    onImportImage={handleUploadFromShell}
                    onOpenPlugins={handleOpenPlugins}
                    onUndo={undoCanvas}
                    onRedo={redoCanvas}
                    agentOpen={agentPanelOpen}
                    compactAgentStatus={compactAgentStatus}
                    onToggleAgent={toggleAgentPanel}
                    taskBadge={taskBadge}
                    tasksActive={chromeActivePanel === "tasks"}
                    onOpenTasks={handleOpenTasks}
                />

                <CanvasLeftRail activePanel={chromeActivePanel} onTogglePanel={chromeTogglePanel} timelineOpen={chromeTimelineOpen} onToggleTimeline={chromeToggleTimeline} onAddNode={createNode} onUpload={handleUploadFromShell} onAddFromHistory={addNodeFromHistory} onAddTemplate={addEmptyCanvasTemplate} />
                {/* 灵感入口与顶栏居中组同轴，紧贴其下方；Agent 入口只保留顶栏胶囊一个。 */}
                <div className="absolute left-1/2 top-[52px] z-50 flex -translate-x-1/2 items-center gap-2">
                    <CanvasInspirationPanel
                        selectedNode={singleSelectedNodeId ? nodeById.get(singleSelectedNodeId) || null : null}
                        onApply={applyInspiration}
                        onInsertTemplate={(templateId) => {
                            addEmptyCanvasTemplate(templateId);
                            message.success(t("canvas.inspiration.templateInserted", { defaultValue: "已插入连线模板，节点已选中；不会自动生成，确认后手动生成" }));
                        }}
                    />
                </div>

                <InfiniteCanvas
                    containerRef={containerRef}
                    viewport={viewport}
                    tool={canvasTool}
                    backgroundMode={backgroundMode}
                    onViewportChange={handleCanvasViewportChange}
                    onCanvasMouseDown={handleCanvasMouseDownShell}
                    onCanvasDeselect={referencePickerNodeId ? undefined : handleCanvasDeselectShell}
                    onCanvasDoubleClick={handleCanvasDoubleClickShell}
                    onContextMenu={handleCanvasBlankContextMenu}
                    onDrop={handleDrop}
                >
                    <svg className="absolute left-0 top-0 h-[10000px] w-[10000px] overflow-visible" style={{ pointerEvents: "none", transform: "translateZ(0)", zIndex: 0 }}>
                        {visibleConnections.map(({ connection, from, to }) => (
                            <ConnectionPath
                                key={connection.id}
                                connection={connection}
                                from={from}
                                to={to}
                                active={selectedConnectionId === connection.id || relatedHighlight.connectionIds.has(connection.id)}
                                selected={selectedConnectionId === connection.id}
                                reconnecting={reconnectParams?.connectionId === connection.id}
                                endpointRadius={8 / viewport.k}
                                onReconnectStart={handleReconnectStart}
                                onSelect={handleConnectionSelect}
                                onContextMenu={handleConnectionContextMenu}
                            />
                        ))}
                        {connectingParams ? <ActiveConnectionPath node={nodeById.get(connectingParams.nodeId)} handle={connectingParams} mouseWorld={mouseWorld} target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined} invalid={Boolean(connectionInvalidTarget)} /> : null}
                        {reconnectHandle ? <ActiveConnectionPath node={nodeById.get(reconnectHandle.nodeId)} handle={reconnectHandle} mouseWorld={mouseWorld} target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined} invalid={Boolean(connectionInvalidTarget)} /> : null}
                        {selectionConnectIds && selectedNodes.length ? (
                            <path
                                d={(() => {
                                    const bounds = nodeBounds(selectedNodes);
                                    const startX = bounds.right + 14 / viewport.k;
                                    const startY = (bounds.top + bounds.bottom) / 2;
                                    const bend = Math.max(Math.abs(mouseWorld.x - startX) * 0.5, 50);
                                    return `M ${startX} ${startY} C ${startX + bend} ${startY}, ${mouseWorld.x - bend} ${mouseWorld.y}, ${mouseWorld.x} ${mouseWorld.y}`;
                                })()}
                                fill="none"
                                stroke={theme.canvas.selectionStroke}
                                strokeWidth={2 / viewport.k}
                                strokeDasharray={`${6 / viewport.k} ${4 / viewport.k}`}
                            />
                        ) : null}
                        {dragFeedbackAnchor ? <ConnectionPortRing x={dragFeedbackAnchor.x} y={dragFeedbackAnchor.y} radius={10 / viewport.k} invalid={Boolean(connectionInvalidTarget)} /> : null}
                        {snapGuides.map((guide, index) =>
                            guide.orientation === "vertical" ? (
                                <line key={index} data-snap-guide="vertical" x1={guide.position} y1={guide.from} x2={guide.position} y2={guide.to} stroke="#0891b2" strokeWidth={1 / viewport.k} strokeDasharray={`${6 / viewport.k} ${4 / viewport.k}`} />
                            ) : (
                                <line key={index} data-snap-guide="horizontal" x1={guide.from} y1={guide.position} x2={guide.to} y2={guide.position} stroke="#0891b2" strokeWidth={1 / viewport.k} strokeDasharray={`${6 / viewport.k} ${4 / viewport.k}`} />
                            ),
                        )}
                    </svg>

                    {visibleNodes.map((node) => (
                        <CanvasNode
                            key={node.id}
                            data={node}
                            scale={viewport.k}
                            isSelected={selectedNodeIds.has(node.id)}
                            isRelated={relatedHighlight.nodeIds.has(node.id)}
                            isFocusRelated={activeNodeId === node.id}
                            isAgentTouched={agentTouchedNodeIdSet.has(node.id)}
                            isConnectionTarget={connectionTargetNodeId === node.id}
                            isConnecting={Boolean(dragHandle)}
                            connectionDragState={connectionDragStates?.get(node.id)}
                            referenceSelectionState={!referencePickerNodeId ? undefined : node.id === referencePickerNodeId ? "target" : referenceConnectedNodeIds.has(node.id) || !isCanvasReferenceNode(node, nodes) ? "disabled" : "available"}
                            showPanel={!isNodeResizing && dialogNodeId === node.id && !selectionBox && (!getNodeDefinition(node.type)?.hidePanel || Boolean(getNodeDefinition(node.type)?.useBuiltinPanel || getNodeDefinition(node.type)?.Panel))}
                            groupChildCount={groupChildCountById.get(node.id) || 0}
                            isGroupDropTarget={dropTargetGroupId === node.id}
                            batchExpanded={expandedBatchNodeIds.has(node.id)}
                            lodTier={lodTier}
                            showImageInfo={showImageInfo}
                            showNodeTitles={showNodeTitles}
                            inputStale={staleInputNodeIds.has(node.id)}
                            onRegenerateStale={handleRegenerateStaleNode}
                            onDismissStale={handleDismissStaleNode}
                            mentionReferences={mentionReferencesByNodeId.get(node.id) || EMPTY_REFERENCES}
                            pluginHost={pluginHost}
                            registryVersion={nodeRegistryVersion}
                            renderPanel={renderNodePanel}
                            renderNodeContent={renderNodeContentPanel}
                            onMouseDown={handleNodeMouseDown}
                            onSelectCapture={handleNodeSelectCapture}
                            onHoverStart={handleNodeHoverStart}
                            onHoverEnd={handleNodeHoverEnd}
                            onConnectStart={handleConnectStart}
                            onResizeStart={handleNodeResizeStart}
                            onResize={handleNodeResize}
                            onResizeEnd={handleNodeResizeEnd}
                            onContentChange={handleNodeContentChange}
                            onMetadataChange={handleNodeMetadataChange}
                            onTitleChange={handleNodeTitleChange}
                            onToggleBatch={toggleBatchExpanded}
                            onSetBatchPrimary={setBatchPrimary}
                            onDuplicateBatchImage={duplicateBatchImage}
                            onDownloadBatchImage={downloadBatchImage}
                            onDownloadBatchText={downloadBatchText}
                            onRetryBatchImage={retryBatchImage}
                            onDeleteBatchImage={deleteBatchImage}
                            onRetry={handleNodeRetry}
                            onViewImage={handleNodeViewImage}
                            onSelectReference={selectNodeReference}
                            onContextMenu={handleNodeContextMenu}
                            onEmptyImageAction={handleEmptyImageAction}
                            onEmptyTextAction={handleEmptyTextAction}
                            onEmptyAudioAction={handleEmptyAudioAction}
                            onAudioToolResult={handleAudioToolResult}
                            emptyTextMusicAvailable={false}
                        />
                    ))}

                    {selectionBox ? (
                        <svg
                            className="pointer-events-none absolute z-[100] overflow-visible"
                            style={{
                                left: Math.min(selectionBox.startWorldX, selectionBox.currentWorldX),
                                top: Math.min(selectionBox.startWorldY, selectionBox.currentWorldY),
                                width: Math.abs(selectionBox.currentWorldX - selectionBox.startWorldX),
                                height: Math.abs(selectionBox.currentWorldY - selectionBox.startWorldY),
                            }}
                        >
                            <rect width="100%" height="100%" fill={theme.canvas.selectionFill} stroke={theme.canvas.selectionStroke} strokeOpacity={0.55} strokeWidth={1 / viewport.k} strokeDasharray={`${6 / viewport.k} ${4 / viewport.k}`} />
                        </svg>
                    ) : null}
                    {pendingConnectionCreate ? <ConnectionCreateMenu pending={pendingConnectionCreate} scale={viewport.k} onCreate={(type) => createConnectedNode(type, pendingConnectionCreate)} onClose={cancelPendingConnectionCreate} /> : null}
                    {nodeCreatePosition ? (
                        <NodeCreateMenu
                            position={nodeCreatePosition}
                            scale={viewport.k}
                            onCreate={(type) => {
                                createNode(type, nodeCreatePosition);
                                setNodeCreatePosition(null);
                            }}
                            onAddFromHistory={(entry) => {
                                addNodeFromHistory(entry, nodeCreatePosition);
                                setNodeCreatePosition(null);
                            }}
                            customActions={customActions}
                            onRunCustomAction={(actionId) => {
                                setNodeCreatePosition(null);
                                handleRunCustomAction(actionId);
                            }}
                            onClose={() => setNodeCreatePosition(null)}
                        />
                    ) : null}
                </InfiniteCanvas>

                {nodes.length === 0 && !chromeTimelineOpen ? <CanvasEmptyState onCreateNode={createNode} onOpenInspiration={openInspiration} onOpenShortcuts={openShortcuts} /> : null}

                {referencePickerNodeId ? <button type="button" className="absolute left-1/2 top-4 z-[90] -translate-x-1/2 rounded-full border px-4 py-2 text-sm font-medium shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} onClick={exitNodeReferenceSelection}>{t(emptyActionPicker ? (emptyActionPicker.action === "upscale" ? "canvas.node.emptyPickUpscaleHint" : "canvas.node.emptyPickReverseHint") : "canvas.references.selectingHint")}</button> : null}

                {keyboardConnectNode ? (
                    <div role="status" className="absolute left-1/2 top-4 z-[90] -translate-x-1/2 whitespace-nowrap rounded-full border px-4 py-2 text-sm font-medium shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}>
                        {t("canvas.shell.connectModeHint", { name: keyboardConnectNode.title || t("canvas.node.untitled") })}
                    </div>
                ) : null}

                {commandPaletteOpen ? <CanvasCommandPalette commands={canvasCommands} query={commandQuery} onQueryChange={setCommandQuery} onClose={closeCommandPalette} /> : null}

                {nodeSearchOpen ? (
                    <CanvasNodeSearchBox
                        results={nodeSearchResults}
                        query={nodeSearchQuery}
                        onQueryChange={setNodeSearchQuery}
                        onPick={(nodeId) => {
                            setNodeSearchOpen(false);
                            focusNode(nodeId);
                        }}
                        onClose={() => setNodeSearchOpen(false)}
                    />
                ) : null}

                {saveError ? (
                    <div role="alert" className="absolute left-1/2 top-4 z-[90] flex max-w-[86%] -translate-x-1/2 items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}>
                        {`保存失败：最近的修改未保存（${saveError}）`}
                        <button type="button" className="ml-3 shrink-0 rounded-full border px-3 py-1 text-xs font-semibold" style={{ borderColor: theme.error.strong, color: theme.error.strong }} onClick={() => void exportCanvasProjects(useCanvasStore.getState().projects, "救援副本-未保存项目")}>
                            导出救援副本
                        </button>
                    </div>
                ) : null}

                {saveConflict ? (
                    <div role="alert" className="absolute left-1/2 top-[52px] z-[90] flex max-w-[86%] -translate-x-1/2 items-center gap-3 rounded-full border px-4 py-2 text-sm font-medium shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}>
                        <span>{`保存冲突：项目「${saveConflict.titles.join("、")}」已被另一个标签页修改，本页的修改尚未保存，继续保存将覆盖对方的版本。`}</span>
                        <button type="button" className="shrink-0 rounded-full border px-3 py-1 text-xs font-semibold" style={{ borderColor: theme.error.strong, color: theme.error.strong }} onClick={() => resolveSaveConflict("overwrite")}>
                            仍然覆盖保存
                        </button>
                        <button type="button" className="shrink-0 rounded-full border px-3 py-1 text-xs font-semibold" style={{ borderColor: theme.toolbar.border, color: theme.node.text }} onClick={() => resolveSaveConflict("reload")}>
                            放弃本页修改并重新加载
                        </button>
                    </div>
                ) : null}

                <div
                    className="pointer-events-none absolute inset-0 z-[80] flex items-center justify-center transition-opacity duration-200 ease-out"
                    style={{ background: `color-mix(in srgb, ${theme.canvas.background} 76%, transparent)`, opacity: showHoverPreview ? 1 : 0 }}
                >
                    <div
                        className="flex flex-col overflow-hidden rounded-2xl border transition-transform duration-200 ease-out"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, boxShadow: "0 24px 60px rgba(0,0,0,.32)", transform: showHoverPreview ? "scale(1)" : "scale(0.95)" }}
                    >
                        {retainedPreview ? (
                            <>
                                <div className="max-w-full truncate px-3.5 py-2 text-sm font-medium" style={{ color: theme.node.text }}>
                                    {retainedPreview.title || t(retainedPreview.video ? "assets.kinds.video" : "assets.kinds.image")}
                                </div>
                                <div className="overflow-hidden" style={{ width: retainedPreview.width, height: retainedPreview.height }}>
                                    {retainedPreview.video ? <video src={retainedPreview.src} muted playsInline preload="metadata" className="size-full object-contain" /> : <img src={retainedPreview.src} alt={retainedPreview.title} className="size-full object-contain" />}
                                </div>
                            </>
                        ) : null}
                    </div>
                </div>

                <CanvasNodeHoverToolbar
                    node={isNodeDragging || isNodeResizing || nodeImageSettingsOpen || Boolean(referencePickerNodeId) || expandedBatchNodeIds.has(toolbarNode?.id || "") ? null : toolbarNode}
                    viewport={viewport}
                    extraTools={toolbarNode ? buildNodeToolbarItems(toolbarNode) : undefined}
                    onKeep={keepNodeToolbar}
                    onLeave={hideNodeToolbar}
                    onInfo={(node) => setInfoNodeId(node.id)}
                    onDecreaseFont={(node) => handleFontSizeChange(node.id, Math.max(10, (node.metadata?.fontSize || 14) - 2))}
                    onIncreaseFont={(node) => handleFontSizeChange(node.id, Math.min(32, (node.metadata?.fontSize || 14) + 2))}
                    onToggleDialog={(node) => setDialogNodeId((current) => (current === node.id ? null : node.id))}
                    onGenerateImage={generateImageFromTextNode}
                    onUpload={(node) => handleUploadRequest(node.id)}
                    onDownload={downloadNodeImage}
                    onCopyImage={copyNodeImage}
                    onCaptureFrame={(node) => void captureVideoNodeFrame(node.id, "current")}
                    onSaveAsset={(node) => void saveNodeAsset(node)}
                    onMaskEdit={(node) => {
                        setMaskEditPurpose("edit");
                        setMaskEditNodeId(node.id);
                    }}
                    onRemoveBackground={(node) => void removeBackgroundImageNode(node)}
                    onOutpaint={(node) => setOutpaintNodeId(node.id)}
                    onErase={(node) => {
                        setMaskEditPurpose("erase");
                        setMaskEditNodeId(node.id);
                    }}
                    onCrop={(node) => setCropNodeId(node.id)}
                    onCropVideo={(node) => setVideoCropNodeId(node.id)}
                    onSplitAudio={(node) => setVideoSplit({ nodeId: node.id, mode: "extractAudio" })}
                    onMuteVideo={(node) => setVideoSplit({ nodeId: node.id, mode: "mute" })}
                    onSplit={(node) => setSplitNodeId(node.id)}
                    onUpscale={(node) => setUpscaleNodeId(node.id)}
                    onSuperResolve={(node) => setSuperResolveNodeId(node.id)}
                    onAngle={(node) => setAngleNodeId(node.id)}
                    onAnnotate={(node) => setAnnotateNodeId(node.id)}
                    onTransform={(node) => setTransformNodeId(node.id)}
                    onImagePresets={(node) => setPresetNodeId(node.id)}
                    onSoundtrack={(node) => (node.metadata?.content ? setSoundtrackNodeId(node.id) : message.warning(t("canvas.soundtrack.noImage")))}
                    onLayerDecompose={(node) => void layerDecomposeImageNode(node)}
                    onVectorize={(node) => void vectorizeImageNode(node)}
                    onFocusEdit={(node) => setFocusDialog({ nodeId: node.id, mode: "focus" })}
                    onLensFocus={(node) => setFocusDialog({ nodeId: node.id, mode: "lens" })}
                    onViewImage={handleNodeViewImage}
                    onReversePrompt={createImageReversePromptNodes}
                    onRetry={(node) => void handleRetryNode(node)}
                    onToggleFreeResize={(node) => toggleNodeFreeResize(node.id)}
                    onRestoreTextAutoSize={(node) => restoreTextAutoSize(node.id)}
                    onDelete={(node) => requestDeleteNodes(new Set([node.id]))}
                    onUngroup={(node) => ungroupSelection(new Set([node.id]))}
                    onGroupRun={handleGroupRun}
                    onGroupZip={(node) => void handleGroupZip(node)}
                    onGroupColor={handleGroupColor}
                    onGroupTools={(node) => setGroupToolsNodeId(node.id)}
                />

                {hasMultipleSelectedNodes && !selectionBox ? (
                    <CanvasSelectionToolbar
                        nodes={selectedNodes}
                        viewport={viewport}
                        showToolbar={!isNodeDragging && !isNodeResizing}
                        canGroup={canGroupSelection}
                        canUngroup={canUngroupSelection}
                        onGroup={groupSelection}
                        onUngroup={() => ungroupSelection()}
                        onDuplicate={() => duplicateSelectedNodes()}
                        onCopy={copySelectedNodes}
                        onDownload={() => selectedNodes.forEach((node) => downloadNodeImage(node))}
                        onDelete={() => requestDeleteNodes(new Set(selectedNodeIds))}
                        onFrameDragStart={handleSelectionFrameDragStart}
                        onConnectStart={handleSelectionConnectStart}
                    />
                ) : null}

                <CanvasToolbar
                    selectedCount={selectedNodeIds.size}
                    canvasTool={canvasTool}
                    onFocusSelected={focusSelectedNode}
                    canUndo={historyState.canUndo}
                    canRedo={historyState.canRedo}
                    backgroundMode={backgroundMode}
                    showImageInfo={showImageInfo}
                    showNodeTitles={showNodeTitles}
                    onAddImage={() => createNode(CanvasNodeType.Image)}
                    onAddVideo={() => createNode(CanvasNodeType.Video)}
                    onAddAudio={() => createNode(CanvasNodeType.Audio)}
                    onAddText={() => createNode(CanvasNodeType.Text)}
                    onAddConfig={() => createNode(CanvasNodeType.Config)}
                    onAddGroup={() => createNode(CanvasNodeType.Group)}
                    onAddExtensionNode={(type) => createNode(type)}
                    onUndo={undoCanvas}
                    onRedo={redoCanvas}
                    onUpload={() => handleUploadRequest()}
                    onDelete={() => requestDeleteNodes(new Set(selectedNodeIds))}
                    onClear={() => setClearConfirmOpen(true)}
                    onTidyCanvas={tidyCanvas}
                    onCanvasToolChange={setCanvasTool}
                    onBackgroundModeChange={setBackgroundMode}
                    onShowImageInfoChange={setShowImageInfo}
                    onShowNodeTitlesChange={setShowNodeTitles}
                    customActions={customActions}
                    onRunCustomAction={handleRunCustomAction}
                    onOpenCustomActions={() => setCustomActionsOpen(true)}
                />

                {isMiniMapOpen ? <Minimap nodes={nodes} viewport={viewport} viewportSize={size} onViewportChange={setViewport} onClose={() => setMiniMapManualOpen(false)} style={minimapStyle} /> : null}

                <CanvasZoomControls scale={viewport.k} onScaleChange={setZoomScale} onReset={resetViewport} isMiniMapOpen={isMiniMapOpen} onToggleMiniMap={handleToggleMiniMap} style={zoomControlsStyle} />
                <CanvasShortcutsDialog />
                <GenerationTaskPanel open={chromeActivePanel === "tasks"} onClose={chromeClosePanel} onFocusNode={focusNode} />
                <StoryboardStagePanel nodes={nodes} onNodesChange={setNodes} connections={connections} onConnectionsChange={setConnections} onFocusNode={focusNode} open={chromeActivePanel === "stage"} onClose={chromeClosePanel} />
                <StoryboardBoard nodes={nodes} onNodesChange={setNodes} onFocusNode={focusNode} open={chromeActivePanel === "board"} onClose={chromeClosePanel} connections={connections} onConnectionsChange={setConnections} onGenerateNode={handleGenerateNodeChecked} deliveryBaselines={deliveryBaselines} />
                <CanvasGroupToolsPanel groupId={groupToolsNodeId} nodes={nodes} connections={connections} onNodesChange={setNodes} onConnectionsChange={setConnections} onGenerateNode={handleGenerateNodeChecked} onFocusNode={focusNode} onClose={() => setGroupToolsNodeId(null)} />
                <SubjectLibraryPanel onUseSubject={applySubjectToCanvas} onDeployCharacter={applyCharacterStudioToCanvas} onDeriveCharacterSheet={deriveCharacterSheetToCanvas} open={chromeActivePanel === "subjects"} onClose={chromeClosePanel} />
                <ProjectHistoryPanel currentProject={currentProject ?? null} onRestoreSnapshot={(entry) => void handleRestoreSnapshot(entry)} onRestoreTrashProject={handleRestoreTrashProject} open={chromeActivePanel === "history"} onClose={chromeClosePanel} />
                <SequenceTimelinePanel nodes={nodes} edits={sequence} onEditsChange={setSequence} onFocusNode={focusNode} callTextModel={callSequenceTextModel} open={chromeTimelineOpen && !sequenceEditorNodeId} onClose={() => chromeSetTimelineOpen(false)} />
                {sequenceEditorNodeId ? (
                    <SequenceFullscreenEditor
                        title={nodes.find((node) => node.id === sequenceEditorNodeId)?.title || t("canvas.nodeTypes.sequence")}
                        edits={sequence}
                        onEditsChange={setSequence}
                        onClose={() => setSequenceEditorNodeId(null)}
                        exportTargetOptions={nodes.filter((node) => node.id !== sequenceEditorNodeId).map((node) => ({ id: node.id, title: node.title || node.id }))}
                    >
                        <div className="relative h-full">
                            <SequenceTimelinePanel nodes={nodes} edits={sequence} onEditsChange={setSequence} onFocusNode={focusNode} callTextModel={callSequenceTextModel} open onClose={() => setSequenceEditorNodeId(null)} />
                        </div>
                    </SequenceFullscreenEditor>
                ) : null}
                <DocumentWorkspacePanel projectId={currentProject?.id ?? null} onSendToCanvas={applyDocumentToCanvas} open={chromeActivePanel === "docs"} onClose={chromeClosePanel} />

                    {groupRunProgress ? (
                        <CanvasGroupRunProgress
                            state={groupRunProgress}
                            onStop={() => {
                                groupRunStopRef.current = true;
                                setGroupRunProgress((current) => (current ? { ...current, stoppedByUser: true } : current));
                            }}
                            onLocate={(nodeId) => focusNode(nodeId)}
                            onClose={() => setGroupRunProgress(null)}
                        />
                    ) : null}
                {videoEditChainSourceId ? (
                    <CanvasVideoEditChainDialog
                        sourceNodeId={videoEditChainSourceId}
                        sourceTitle={nodes.find((node) => node.id === videoEditChainSourceId)?.title || t("canvas.node.video", { defaultValue: "视频" })}
                        open
                        onClose={() => setVideoEditChainSourceId(null)}
                        createStep={(stepIndex, prompt, upstreamNodeId) => {
                            const upstream = nodesRef.current.find((node) => node.id === upstreamNodeId);
                            const configId = nanoid();
                            const configNode: CanvasNodeData = {
                                id: configId,
                                type: CanvasNodeType.Config,
                                title: stepIndex === 1 ? t("canvas.videoEditChain.step1Title", { defaultValue: "编辑链 · 第一步" }) : t("canvas.videoEditChain.step2Title", { defaultValue: "编辑链 · 第二步" }),
                                position: { x: (upstream?.position.x || 0) + (upstream?.width || 300) + 80, y: upstream?.position.y || 0 },
                                width: 300,
                                height: 220,
                                metadata: { generationMode: "video", composerContent: prompt, prompt },
                            };
                            setNodes((current) => [...current, configNode]);
                            setConnections((current) => [...current, { id: nanoid(), fromNodeId: upstreamNodeId, toNodeId: configId }]);
                            return configId;
                        }}
                        runStep={(configNodeId, prompt) => handleGenerateNodeChecked(configNodeId, "video", prompt)}
                    />
                ) : null}
                {contextMenu ? (
                    <CanvasNodeContextMenu
                        menu={contextMenu}
                        node={contextMenuNode}
                        onCreateSubject={(node) => void createSubjectFromNode(node)}
                        onExpandAll={expandAllBatchNode}
                        onCopyText={copyNodeText}
                        onDownloadNode={downloadContextNode}
                        onCopyJson={copyNodeJson}
                        onCopyTaskId={copyNodeTaskId}
                        onRateNode={rateContextNode}
                        onDeleteOtherResults={deleteOtherResults}
                        onPanoramaView={panoramaViewNode}
                        onVideoEditChain={(node) => setVideoEditChainSourceId(node.id)}
                        canCaptureVideoFrame={contextMenuNode?.type === CanvasNodeType.Video && Boolean(contextMenuNode.metadata?.content)}
                        canCopyImage={Boolean(contextMenuNode && primaryImageSource(contextMenuNode))}
                        canGroup={contextMenu.type === "node" && canGroupSelection}
                        canStoryboardGroup={contextMenu.type === "node" && canStoryboardGroupSelection}
                        onStoryboardGroup={storyboardGroupSelection}
                        canUngroup={contextMenu.type === "node" && canUngroupSelection}
                        nodeLocked={contextMenuNode?.metadata?.locked === true}
                        nodeFinalized={contextMenuNode?.metadata?.finalized === true}
                        customActions={customActions}
                        onRunCustomAction={(actionId) => {
                            handleRunCustomAction(actionId);
                            setContextMenu(null);
                        }}
                        onClose={() => setContextMenu(null)}
                        onCaptureVideoFrame={(position) => {
                            if (contextMenu.type !== "node") return;
                            void captureVideoNodeFrame(contextMenu.nodeId, position);
                        }}
                        onDuplicate={() => {
                            if (contextMenu.type !== "node") return;
                            duplicateNode(contextMenu.nodeId);
                            setContextMenu(null);
                        }}
                        onTidyWorkflow={() => {
                            if (contextMenu.type !== "node") return;
                            tidyWorkflow(contextMenu.nodeId);
                        }}
                        onCopyImage={() => {
                            if (contextMenu.type !== "node" || !contextMenuNode) return;
                            void copyNodeImage(contextMenuNode);
                            setContextMenu(null);
                        }}
                        onGroup={groupSelection}
                        onUngroup={() => ungroupSelection()}
                        onToggleLock={() => {
                            if (contextMenu.type !== "node" || !contextMenuNode) return;
                            handleNodeMetadataChange(contextMenu.nodeId, { locked: contextMenuNode.metadata?.locked !== true });
                            setContextMenu(null);
                        }}
                        onToggleFinalized={() => {
                            if (contextMenu.type !== "node" || !contextMenuNode) return;
                            handleNodeMetadataChange(contextMenu.nodeId, { finalized: contextMenuNode.metadata?.finalized !== true });
                            setContextMenu(null);
                        }}
                        onDelete={() => {
                            if (contextMenu.type === "node") {
                                requestDeleteNodes(new Set([contextMenu.nodeId]));
                            } else {
                                deleteConnection(contextMenu.connectionId);
                            }
                            setContextMenu(null);
                        }}
                    />
                ) : null}

                {blankMenu ? (
                    <CanvasBlankContextMenu
                        x={blankMenu.x}
                        y={blankMenu.y}
                        canUndo={historyState.canUndo}
                        canRedo={historyState.canRedo}
                        onClose={() => setBlankMenu(null)}
                        onUpload={() => {
                            const world = blankMenu.world;
                            setBlankMenu(null);
                            handleUploadRequest(undefined, world);
                        }}
                        onAddNode={() => {
                            setNodeCreatePosition(blankMenu.world);
                            setBlankMenu(null);
                        }}
                        onUndo={() => {
                            setBlankMenu(null);
                            undoCanvas();
                        }}
                        onRedo={() => {
                            setBlankMenu(null);
                            redoCanvas();
                        }}
                        onPaste={() => {
                            const world = blankMenu.world;
                            setBlankMenu(null);
                            void pasteCopiedNodes(world).then(async (pasted) => {
                                if (!pasted && !(await pasteSystemClipboard())) message.info(t("canvas.shell.pasteEmpty"));
                            });
                        }}
                        onSelectAll={() => {
                            setBlankMenu(null);
                            setSelectedNodeIds(new Set(nodesRef.current.map((node) => node.id)));
                            setSelectedConnectionId(null);
                            setSelectionBox(null);
                        }}
                        onTidy={() => {
                            setBlankMenu(null);
                            tidyCanvas();
                        }}
                    />
                ) : null}

                {connectionMenu && connectionMenuConnection ? (
                    <CanvasConnectionContextMenu
                        x={connectionMenu.x}
                        y={connectionMenu.y}
                        taskId={connectionMenuTaskId}
                        onClose={() => setConnectionMenu(null)}
                        onDelete={() => deleteConnection(connectionMenuConnection.id)}
                        onSelectUpstream={() => {
                            setSelectedNodeIds(new Set([connectionMenuConnection.fromNodeId]));
                            setSelectedConnectionId(null);
                            setConnectionMenu(null);
                        }}
                        onSelectDownstream={() => {
                            setSelectedNodeIds(new Set([connectionMenuConnection.toNodeId]));
                            setSelectedConnectionId(null);
                            setConnectionMenu(null);
                        }}
                        onSelectBoth={() => {
                            setSelectedNodeIds(new Set([connectionMenuConnection.fromNodeId, connectionMenuConnection.toNodeId]));
                            setSelectedConnectionId(null);
                            setConnectionMenu(null);
                        }}
                        onCopyTaskId={() => {
                            setConnectionMenu(null);
                            if (connectionMenuTaskId) copyText(connectionMenuTaskId, t("canvas.contextMenu.copyTaskIdSuccess"));
                        }}
                    />
                ) : null}

                {portMenu ? (
                    <CanvasPortConnectMenu
                        x={portMenu.x}
                        y={portMenu.y}
                        candidates={portMenuCandidates}
                        onClose={() => setPortMenu(null)}
                        onPick={(nodeId) => {
                            const handle = portMenu.handle;
                            setPortMenu(null);
                            connectNodes(handle, nodeId);
                        }}
                        onCreateNew={() => {
                            const handle = portMenu.handle;
                            const source = nodeById.get(handle.nodeId);
                            setPortMenu(null);
                            if (!source) return;
                            const position =
                                handle.handleType === "source"
                                    ? { x: source.position.x + source.width + 160, y: source.position.y + source.height / 2 }
                                    : { x: source.position.x - 160, y: source.position.y + source.height / 2 };
                            setPendingConnectionCreate({ connection: handle, position });
                        }}
                    />
                ) : null}

                <input ref={imageInputRef} type="file" multiple accept="image/*,video/*,audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav" className="hidden" onChange={handleImageInputChange} />
                <input ref={importTextInputRef} type="file" accept={TEXT_IMPORT_ACCEPT} className="hidden" onChange={(event) => void handleImportTextFile(event)} />

                <CanvasNodeInfoModal node={infoNode} open={Boolean(infoNode)} onClose={() => setInfoNodeId(null)} />
                <CanvasPluginManagerModal open={pluginManagerOpen} onClose={() => setPluginManagerOpen(false)} />
                <CanvasCustomActionsModal open={customActionsOpen} onClose={() => setCustomActionsOpen(false)} host={pluginHost} />
                <CanvasCustomActionRunDialog action={customActionRunTarget} host={pluginHost} onClose={() => setCustomActionRunTarget(null)} />

                {cropNode?.metadata?.content ? <CanvasNodeCropDialog dataUrl={cropNode.metadata.content} open={Boolean(cropNode)} onClose={() => setCropNodeId(null)} onConfirm={(crop) => void cropImageNode(cropNode!, crop)} /> : null}

                {maskEditNode?.metadata?.content ? (
                    <CanvasNodeMaskEditDialog
                        dataUrl={maskEditNode.metadata.content}
                        open={Boolean(maskEditNode)}
                        onClose={() => setMaskEditNodeId(null)}
                        initialStrokes={maskEditNode.metadata.maskStrokes}
                        onStrokesChange={(maskStrokes) => handleConfigNodeChange(maskEditNode.id, { maskStrokes })}
                        onConfirm={(payload) => void (maskEditPurpose === "erase" ? eraseImageNode(maskEditNode!, payload) : maskEditImageNode(maskEditNode!, payload))}
                    />
                ) : null}

                {videoCropNode?.metadata?.content ? (
                    <CanvasNodeVideoCropDialog src={videoCropNode.metadata.content} title={videoCropNode.title} open={Boolean(videoCropNode)} onClose={() => setVideoCropNodeId(null)} onConfirm={(result) => void cropVideoNode(videoCropNode, result)} />
                ) : null}

                {videoSplit && videoSplitNode?.metadata?.content ? (
                    <CanvasVideoSplitDialog src={videoSplitNode.metadata.content} title={videoSplitNode.title} mode={videoSplit.mode} open onClose={() => setVideoSplit(null)} onConfirm={(result) => void landVideoSplitResult(videoSplitNode, result)} />
                ) : null}

                {splitNode?.metadata?.content ? <CanvasNodeSplitDialog dataUrl={splitNode.metadata.content} open={Boolean(splitNode)} onClose={() => setSplitNodeId(null)} onConfirm={(params) => void splitImageNode(splitNode!, params)} /> : null}

                {upscaleNode?.metadata?.content ? (
                    <CanvasNodeUpscaleDialog dataUrl={upscaleNode.metadata.content} open={Boolean(upscaleNode)} onClose={() => setUpscaleNodeId(null)} onConfirm={(params) => void upscaleImageNode(upscaleNode!, params)} />
                ) : null}

                <Modal title={t("canvas.projectPage.superResolve")} open={Boolean(superResolveNode?.metadata?.content)} centered footer={null} onCancel={() => setSuperResolveNodeId(null)}>
                    <div className="py-8 text-center text-base font-medium">{t("canvas.projectPage.notImplemented")}</div>
                </Modal>

                {angleNode?.metadata?.content ? <CanvasNodeAngleDialog dataUrl={angleNode.metadata.content} open={Boolean(angleNode)} onClose={() => setAngleNodeId(null)} onConfirm={(params) => void generateAngleNode(angleNode!, params)} /> : null}

                {annotateNode?.metadata?.content ? <CanvasNodeAnnotateDialog dataUrl={annotateNode.metadata.content} open={Boolean(annotateNode)} onClose={() => setAnnotateNodeId(null)} onConfirm={(dataUrl) => void annotateImageNode(annotateNode!, dataUrl)} /> : null}

                {transformNode?.metadata?.content ? (
                    <CanvasNodeTransformDialog dataUrl={transformNode.metadata.content} open={Boolean(transformNode)} onClose={() => setTransformNodeId(null)} onConfirm={(dataUrl, size) => void transformImageNode(transformNode!, dataUrl, size)} />
                ) : null}

                {presetNode?.metadata?.content ? (
                    <CanvasImagePresetDialog dataUrl={presetNode.metadata.content} open={Boolean(presetNode)} onClose={() => setPresetNodeId(null)} onConfirm={(presetId, prompt, values) => void runImagePresetOnNode(presetNode!, presetId, prompt, values)} />
                ) : null}
                {soundtrackNodeId && nodeById.get(soundtrackNodeId) ? (
                    <CanvasImageSoundtrackDialog node={nodeById.get(soundtrackNodeId)!} open onClose={() => setSoundtrackNodeId(null)} />
                ) : null}

                {outpaintNode?.metadata?.content ? (
                    <CanvasNodeOutpaintDialog dataUrl={outpaintNode.metadata.content} open={Boolean(outpaintNode)} onClose={() => setOutpaintNodeId(null)} onConfirm={(payload) => void outpaintImageNode(outpaintNode!, payload)} />
                ) : null}

                {focusDialog && nodeById.get(focusDialog.nodeId)?.metadata?.content ? (
                    <CanvasNodeFocusDialog
                        dataUrl={nodeById.get(focusDialog.nodeId)!.metadata!.content!}
                        mode={focusDialog.mode}
                        open
                        onClose={() => setFocusDialog(null)}
                        onConfirm={(payload) => void focusImageNode(nodeById.get(focusDialog.nodeId)!, payload)}
                    />
                ) : null}

                {previewNode && viewerIndex >= 0 ? (
                    <CanvasImageViewerDialog
                        items={viewerItems}
                        index={viewerIndex}
                        onIndexChange={(nextIndex) => {
                            const next = viewerItems[nextIndex];
                            if (!next) return;
                            setPreviewNodeId(next.nodeId);
                            setPreviewImageId(next.imageId || null);
                        }}
                        onClose={() => {
                            setPreviewNodeId(null);
                            setPreviewImageId(null);
                        }}
                        onCrop={(item, crop) => {
                            const owner = nodeById.get(item.nodeId);
                            if (owner) void cropImageNode(owner, crop, item.content);
                        }}
                    />
                ) : null}

                <Modal
                    title={t("canvas.projectPage.clearTitle")}
                    open={clearConfirmOpen}
                    centered
                    onCancel={() => setClearConfirmOpen(false)}
                    footer={
                        <>
                            <Button onClick={() => setClearConfirmOpen(false)}>{t("common.cancel")}</Button>
                            <Button danger type="primary" onClick={clearCanvas}>
                                {t("canvas.projectPage.clear")}
                            </Button>
                        </>
                    }
                >
                    <p className="text-sm opacity-60">{t("canvas.projectPage.clearDescription")}</p>
                </Modal>

                <AssetPickerModal
                    open={assetPickerOpen}
                    onInsert={handleAssetInsert}
                    onClose={() => {
                        assetTargetRef.current = null;
                        setAssetPickerOpen(false);
                    }}
                />
            </section>
        </main>
    );
}
