import type { ComponentType, ReactNode, RefObject } from "react";

import type { CanvasAgentOp } from "@/lib/canvas/canvas-agent-ops";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasConnection, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import type { CanvasResourceKind, CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";

// Resource emitted when a plugin node is consumed as an upstream input.
export type CanvasNodeResource = { kind: CanvasResourceKind; text?: string; url?: string };

// AI generation capabilities injected by the host, reusing its model and credential configuration.
export type GenerateOptions = { signal?: AbortSignal; references?: string[]; model?: string };
export type GenerateImageOptions = GenerateOptions & { count?: number; size?: string };
export type GenerateImageResult = { images: string[] };
export type GenerateVideoOptions = GenerateOptions & { size?: string; seconds?: string };
export type GenerateVideoResult = { url: string; mimeType: string; width?: number; height?: number; durationMs?: number };
export type GenerateTextOptions = { signal?: AbortSignal; model?: string; system?: string; onDelta?: (text: string) => void };
export type GenerateTextResult = { text: string };
export type PluginModelCapability = "image" | "video" | "text" | "audio";
export type ModelOption = { value: string; label: string };

export type CanvasPluginAi = {
    generateImage: (prompt: string, options?: GenerateImageOptions) => Promise<GenerateImageResult>;
    generateVideo: (prompt: string, options?: GenerateVideoOptions) => Promise<GenerateVideoResult>;
    generateText: (prompt: string, options?: GenerateTextOptions) => Promise<GenerateTextResult>;
    listModels: (capability?: PluginModelCapability) => ModelOption[];
    defaultModel: (capability: PluginModelCapability) => string;
};

/**
 * Permission surface a plugin may declare in its manifest (G2 admission).
 * Declarations are self-reported intent shown in the plugin manager; they are NOT an
 * enforced sandbox — plugin code runs in-page with the full host context, so every
 * plugin effectively holds the whole surface (see plugin-admission.ts).
 */
export type PluginPermission = "canvas-read" | "canvas-write" | "ai-generate" | "storage" | "network";

// Node-specific buttons appended to the hover toolbar.
export type CanvasNodeToolbarItem = {
    id: string;
    title: string;
    label: string;
    icon: ReactNode;
    onClick: () => void;
    active?: boolean;
    danger?: boolean;
};

// Context injected while rendering each node; the primary interface between plugins and the canvas.
export type CanvasNodeContext = {
    node: CanvasNodeData;
    theme: CanvasTheme;
    scale: number;
    isSelected: boolean; // Whether this node is selected, used to enable iframe interaction on demand.
    // Node data.
    updateMetadata: (patch: CanvasNodeMetadata) => void;
    updateNode: (patch: Partial<Pick<CanvasNodeData, "title" | "width" | "height">>) => void;
    // Graph access.
    getNode: (id: string) => CanvasNodeData | null;
    getNodes: () => CanvasNodeData[];
    getConnections: () => CanvasConnection[];
    // Current selection, so plugins can act on what the user selected (e.g. keyboard moves).
    getSelectedNodeIds: () => string[];
    getUpstream: () => CanvasNodeData[];
    getDownstream: () => CanvasNodeData[];
    // Canvas operations using the Agent instruction set for nodes, connections, selection, viewport, and generation.
    applyOps: (ops: CanvasAgentOp[]) => void;
    // Inter-node and inter-plugin communication.
    emit: (event: string, payload?: unknown) => void;
    on: (event: string, handler: (payload: unknown) => void) => () => void;
    // AI image, video, and text generation using the host model configuration.
    ai: CanvasPluginAi;
    // Opens or closes the custom panel below this node; the definition must provide a Panel.
    openPanel: () => void;
    closePanel: () => void;
    // Plugin-private persistence isolated by namespace.
    storage: PluginStorage;
};

export type PluginStorage = {
    get: <T = unknown>(key: string) => Promise<T | null>;
    set: (key: string, value: unknown) => Promise<void>;
    remove: (key: string) => Promise<void>;
};

// Node-independent host capabilities constructed by the canvas page and injected into the render chain.
export type CanvasPluginHost = {
    getNode: (id: string) => CanvasNodeData | null;
    getNodes: () => CanvasNodeData[];
    getConnections: () => CanvasConnection[];
    getSelectedNodeIds: () => string[];
    getUpstream: (nodeId: string) => CanvasNodeData[];
    getDownstream: (nodeId: string) => CanvasNodeData[];
    updateNode: (nodeId: string, patch: Partial<Pick<CanvasNodeData, "title" | "width" | "height">>) => void;
    updateMetadata: (nodeId: string, patch: CanvasNodeMetadata) => void;
    applyOps: (ops: CanvasAgentOp[]) => void;
    // AI generation using the current canvas model and credential configuration.
    ai: CanvasPluginAi;
    // Opens or closes the custom panel below a specified node.
    openPanel: (nodeId: string) => void;
    closePanel: () => void;
};

// Configuration for reusing the host's built-in generation panel; see SDK CanvasBuiltinPanelConfig.
export type CanvasBuiltinPanelConfig = {
    mode: "image" | "video" | "text" | "audio";
    promptPrefix?: string;
    writeBackToSelf?: boolean;
};

// 空状态直达动作（ComfyReel 第一批泳道4）：宿主（project.tsx）接线语义，内容渲染器只发动作。
// 图片：upload=对本节点发起上传替换；assets=打开素材库，选中的图片填入本节点（UI 换新泳道 B）；
// imageToImage=进入参考选择模式，选中的已有图片连入本节点作参考；
// upscale=进入参考选择模式，选中图片先复制进本节点再对本节点打开高清放大（结果落在本节点旁，不留空孤儿节点）。
export type CanvasEmptyImageAction = "upload" | "assets" | "imageToImage" | "upscale";
// 文本：textToVideo/music=在本节点下游建对应 generationMode 的配置节点并连线打开面板（不自动生成）；
// reversePrompt=进入参考选择模式，选中图片后复用本节点作反推预设文本、建 text 配置连线；
// importText=打开文本文件选择，读入内容填本节点。
export type CanvasEmptyTextAction = "textToVideo" | "reversePrompt" | "music" | "importText";
// 音频空状态直达（第二批泳道D）：upload=对本节点上传替换；dubbing=打开本节点音频生成面板。
export type CanvasEmptyAudioAction = "upload" | "dubbing";
// 音频工具产物（截取/变速/切分，WAV Blob）：宿主落存储后旁建音频节点。
export type CanvasAudioToolResult = { blob: Blob; title: string; durationMs: number; kind: "trim" | "speed" | "split" | "gain" };

// Full render props handed by the canvas-node skeleton to a node's InternalContent renderer.
// Editing state, batch callbacks and mention references live in the skeleton, so built-in
// renderers receive them through here instead of through the plugin ctx.
export type CanvasNodeContentProps = {
    node: CanvasNodeData;
    theme: CanvasTheme;
    isEditingContent: boolean;
    textareaRef: RefObject<HTMLTextAreaElement | null>;
    isBatchRoot: boolean;
    batchCount: number;
    batchExpanded: boolean;
    scale: number;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    pluginContext?: CanvasNodeContext | null;
    onContentChange: (nodeId: string, content: string) => void;
    onMetadataChange?: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onStopEditing: () => void;
    mentionReferences: CanvasResourceReference[];
    onRetry?: (node: CanvasNodeData) => void;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: (itemId: string) => void;
    onDuplicateBatchImage?: (imageId: string) => void;
    onDownloadBatchImage?: (imageId: string) => void;
    onDownloadBatchText?: (textId: string) => void;
    onRetryBatchImage?: (imageId: string) => void;
    onDeleteBatchImage?: (imageId: string) => void;
    onViewBatchImage?: (imageId: string) => void;
    // 空状态直达动作回调（可选：未接线时内容渲染器不渲染动作行，杜绝点了没反应）。
    onEmptyImageAction?: (node: CanvasNodeData, action: CanvasEmptyImageAction) => void;
    onEmptyTextAction?: (node: CanvasNodeData, action: CanvasEmptyTextAction) => void;
    onEmptyAudioAction?: (node: CanvasNodeData, action: CanvasEmptyAudioAction) => void;
    onAudioToolResult?: (node: CanvasNodeData, results: CanvasAudioToolResult[]) => void;
    // 生音乐模型门控：false 时「生音乐」按钮禁用并显形原因（reason 缺省用内置文案）；undefined 视为可用。
    emptyTextMusicAvailable?: boolean;
    emptyTextMusicUnavailableReason?: string;
    groupChildCount: number;
};

// Shared node definition used by both built-in and plugin nodes.
export type CanvasNodeDefinition = {
    type: string; // Built-ins use values such as "image"; plugins should use "<pluginId>:<name>".
    title: string;
    icon: ReactNode;
    description?: string;
    defaultSize: { width: number; height: number };
    defaultMetadata?: CanvasNodeMetadata;
    minimapColor?: string;
    showInCreateMenu?: boolean; // Defaults to true.
    hasSourceHandle?: boolean; // Right-side output handle; defaults to true.
    hidePanel?: boolean; // Prevents click/create from auto-opening a lower panel; an explicit openPanel (e.g. character "re-edit") still shows the declared Panel/useBuiltinPanel.
    transparentBackground?: boolean; // Makes the node card transparent so SVG or vector content blends into the canvas.
    autoOpenPanel?: boolean; // Opens a custom Panel on click; automatic opening otherwise applies only to built-ins.
    useBuiltinPanel?: CanvasBuiltinPanelConfig; // Reuses the built-in generation panel instead of a custom Panel.
    // Lets the host provide an Interaction/Move toolbar toggle and control pointer events through metadata.interactive.
    interactionToggle?: boolean;
    // With interactionToggle, true forces interactive content, ignores metadata.interactive, and hides the toggle.
    forceInteractive?: (node: CanvasNodeData) => boolean;
    keepAspectRatio?: (node: CanvasNodeData) => boolean;
    resource?: (node: CanvasNodeData) => CanvasNodeResource | null;
    // Plugin nodes render through Content with the plugin ctx; built-in nodes instead register
    // InternalContent, which receives the skeleton's full render props (see CanvasNodeContentProps).
    Content?: ComponentType<{ ctx: CanvasNodeContext }>;
    InternalContent?: ComponentType<CanvasNodeContentProps>;
    Panel?: ComponentType<{ ctx: CanvasNodeContext; onClose: () => void }>;
    toolbar?: (ctx: CanvasNodeContext) => CanvasNodeToolbarItem[];
    onDoubleClick?: (ctx: CanvasNodeContext) => boolean; // Return true when handled.
};

// Application capabilities available while a plugin starts.
export type CanvasPluginApp = {
    version: string;
    emit: (event: string, payload?: unknown) => void;
    on: (event: string, handler: (payload: unknown) => void) => () => void;
    // Injects plugin styles and returns a cleanup function; the same key replaces previous styles.
    injectCSS: (css: string, key?: string) => () => void;
};

// Default plugin package export.
export type CanvasPlugin = {
    id: string;
    name: string;
    version: string;
    description?: string;
    minAppVersion?: string;
    /** Self-declared permission surface (G2); validated at admission and shown in the manager. */
    permissions?: PluginPermission[];
    css?: string; // Injected when enabled and removed when uninstalled or disabled.
    nodes: CanvasNodeDefinition[];
    setup?: (app: CanvasPluginApp) => void | (() => void);
};
