import type { ReactNode } from "react";
import { Brush, Camera, Copy, Crosshair, Eraser, Expand, FileText, FlipHorizontal2, Focus, Grid2x2, Layers, LayoutTemplate, Lock, LockOpen, Maximize2, Music2, PenLine, Scissors, Shapes, Sparkles, Upload, ZoomIn } from "lucide-react";

import type { CanvasNodeData } from "@/types/canvas";
import i18n from "@/i18n";
import { isBitmapToolDisabledForSvg } from "@/lib/canvas/svg-result-tools";

export type ImageNodeActionToolId = "copyPrompt" | "reversePrompt" | "replace" | "resize" | "maskEdit" | "crop" | "split" | "upscale" | "superResolve" | "angle" | "view" | "removeBackground" | "outpaint" | "erase" | "annotate" | "transform" | "imagePresets" | "soundtrack" | "layerDecompose" | "vectorize" | "focusEdit" | "lensFocus";
export type ImageQuickToolId = "info" | "delete" | "saveAsset" | "download" | "copyImage" | ImageNodeActionToolId;

export type ImageToolHandlers = {
    onUpload: (node: CanvasNodeData) => void;
    onToggleFreeResize: (node: CanvasNodeData) => void;
    onMaskEdit: (node: CanvasNodeData) => void;
    onCrop: (node: CanvasNodeData) => void;
    onSplit: (node: CanvasNodeData) => void;
    onUpscale: (node: CanvasNodeData) => void;
    onSuperResolve: (node: CanvasNodeData) => void;
    onAngle: (node: CanvasNodeData) => void;
    onViewImage: (node: CanvasNodeData) => void;
    onCopyPrompt: (node: CanvasNodeData) => void;
    onReversePrompt: (node: CanvasNodeData) => void;
    onRemoveBackground: (node: CanvasNodeData) => void;
    onOutpaint: (node: CanvasNodeData) => void;
    onErase: (node: CanvasNodeData) => void;
    onAnnotate: (node: CanvasNodeData) => void;
    onTransform: (node: CanvasNodeData) => void;
    onImagePresets: (node: CanvasNodeData) => void;
    /** 看图配乐（第五批泳道E）：打开配乐提示词弹窗，宿主接线。 */
    onSoundtrack: (node: CanvasNodeData) => void;
    /** 图层分离（收尾泳道E）：平台 seedream layer-decomposition，宿主接线。 */
    onLayerDecompose: (node: CanvasNodeData) => void;
    /** 快速描摹矢量化（收尾泳道E）：浏览器端非模型算法，宿主接线。 */
    onVectorize: (node: CanvasNodeData) => void;
    /** 焦点编辑（LibTV 泳道A）：点选焦平面，本地景深模糊/AI 重绘，宿主接线。 */
    onFocusEdit: (node: CanvasNodeData) => void;
    /** 镜头聚焦（LibTV 泳道A）：主体强调（背景虚化+暗角+主体提升），宿主接线。 */
    onLensFocus: (node: CanvasNodeData) => void;
};

export type ImageToolDefinition = {
    id: ImageNodeActionToolId;
    defaultVisible: boolean;
    label: string | ((node: CanvasNodeData) => string);
    title: string | ((node: CanvasNodeData) => string);
    icon: (node: CanvasNodeData) => ReactNode;
    active?: (node: CanvasNodeData) => boolean;
    run: (node: CanvasNodeData, handlers: ImageToolHandlers) => void;
};

export type ImageQuickToolsConfig = {
    ids: ImageQuickToolId[];
    showLabels: boolean;
};

export const IMAGE_QUICK_TOOLS_STORAGE_KEY = "canvas-image-quick-tools-v9";
/** v8 存量迁移：focusEdit/lensFocus 是 LibTV 泳道A 新增工具，旧配置里不存在≠用户隐藏，迁移时补入。 */
export const IMAGE_QUICK_TOOLS_LEGACY_STORAGE_KEY = "canvas-image-quick-tools-v8";
export const IMAGE_QUICK_TOOLS_NEW_TOOL_IDS: ImageQuickToolId[] = ["focusEdit", "lensFocus"];

const defaultBaseToolIds: ImageQuickToolId[] = ["info", "delete", "saveAsset", "download", "copyImage"];

export const imageToolDefinitions: ImageToolDefinition[] = [
    {
        id: "copyPrompt",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.copyPrompt"),
        title: () => i18n.t("canvas.imageTools.copyPromptTitle"),
        icon: () => <Copy className="size-4" />,
        run: (node, handlers) => handlers.onCopyPrompt(node),
    },
    {
        id: "reversePrompt",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.reversePrompt"),
        title: () => i18n.t("canvas.imageTools.reversePromptTitle"),
        icon: () => <FileText className="size-4" />,
        run: (node, handlers) => handlers.onReversePrompt(node),
    },
    {
        id: "replace",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.replace"),
        title: () => i18n.t("canvas.imageTools.replace"),
        icon: () => <Upload className="size-4" />,
        run: (node, handlers) => handlers.onUpload(node),
    },
    {
        id: "resize",
        defaultVisible: false,
        label: (node) => i18n.t(node.metadata?.freeResize ? "canvas.imageTools.free" : "canvas.imageTools.locked"),
        title: (node) => i18n.t(node.metadata?.freeResize ? "canvas.imageTools.lockTitle" : "canvas.imageTools.freeTitle"),
        icon: (node) => (node.metadata?.freeResize ? <LockOpen className="size-4" /> : <Lock className="size-4" />),
        active: (node) => Boolean(node.metadata?.freeResize),
        run: (node, handlers) => handlers.onToggleFreeResize(node),
    },
    {
        id: "maskEdit",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.mask"),
        title: () => i18n.t("canvas.imageTools.maskTitle"),
        icon: () => <Brush className="size-4" />,
        run: (node, handlers) => handlers.onMaskEdit(node),
    },
    {
        id: "crop",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.crop"),
        title: () => i18n.t("canvas.imageTools.cropTitle"),
        icon: () => <Scissors className="size-4" />,
        run: (node, handlers) => handlers.onCrop(node),
    },
    {
        id: "split",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.split"),
        title: () => i18n.t("canvas.imageTools.splitTitle"),
        icon: () => <Grid2x2 className="size-4" />,
        run: (node, handlers) => handlers.onSplit(node),
    },
    {
        id: "upscale",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.upscale"),
        title: () => i18n.t("canvas.imageTools.upscaleTitle"),
        icon: () => <ZoomIn className="size-4" />,
        run: (node, handlers) => handlers.onUpscale(node),
    },
    {
        id: "superResolve",
        defaultVisible: false,
        label: () => i18n.t("canvas.imageTools.superResolve"),
        title: () => i18n.t("canvas.imageTools.superResolveGatedTitle", { defaultValue: "AI 超分暂不可用：平台公开目录未登记图片 AI 超分模型（无 6 倍/AI 模式档契约）；本地插值放大请用「放大」（2/3/4 倍、长边封顶 4K）" }),
        icon: () => <Sparkles className="size-4" />,
        run: (node, handlers) => handlers.onSuperResolve(node),
    },
    {
        id: "angle",
        defaultVisible: false,
        label: () => i18n.t("canvas.imageTools.angle"),
        title: () => i18n.t("canvas.imageTools.angleTitle"),
        icon: () => <Camera className="size-4" />,
        run: (node, handlers) => handlers.onAngle(node),
    },
    {
        id: "view",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.view"),
        title: () => i18n.t("canvas.imageTools.viewTitle"),
        icon: () => <Maximize2 className="size-4" />,
        run: (node, handlers) => handlers.onViewImage(node),
    },
    {
        id: "removeBackground",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.removeBackground"),
        title: () => i18n.t("canvas.imageTools.removeBackgroundTitle"),
        icon: () => <Sparkles className="size-4" />,
        run: (node, handlers) => handlers.onRemoveBackground(node),
    },
    {
        id: "outpaint",
        defaultVisible: false,
        label: () => i18n.t("canvas.imageTools.outpaint"),
        title: () => i18n.t("canvas.imageTools.outpaintTitle"),
        icon: () => <Expand className="size-4" />,
        run: (node, handlers) => handlers.onOutpaint(node),
    },
    {
        id: "erase",
        defaultVisible: false,
        label: () => i18n.t("canvas.imageTools.erase"),
        title: () => i18n.t("canvas.imageTools.eraseTitle"),
        icon: () => <Eraser className="size-4" />,
        run: (node, handlers) => handlers.onErase(node),
    },
    {
        id: "annotate",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.annotate"),
        title: () => i18n.t("canvas.imageTools.annotateTitle"),
        icon: () => <PenLine className="size-4" />,
        run: (node, handlers) => handlers.onAnnotate(node),
    },
    {
        id: "transform",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.transform"),
        title: () => i18n.t("canvas.imageTools.transformTitle"),
        icon: () => <FlipHorizontal2 className="size-4" />,
        run: (node, handlers) => handlers.onTransform(node),
    },
    {
        id: "imagePresets",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.imagePresets"),
        title: () => i18n.t("canvas.imageTools.imagePresetsTitle"),
        icon: () => <LayoutTemplate className="size-4" />,
        run: (node, handlers) => handlers.onImagePresets(node),
    },
    {
        id: "layerDecompose",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.layerDecompose", { defaultValue: "图层分离" }),
        title: () => i18n.t("canvas.imageTools.layerDecomposeContractTitle", { defaultValue: "拆为底图+透明图层（平台 Seedream 图层模型已登记、参数规格未公开，画布按上游规格组装，真调用计费且付费实测未做）" }),
        icon: () => <Layers className="size-4" />,
        run: (node, handlers) => handlers.onLayerDecompose(node),
    },
    {
        id: "vectorize",
        defaultVisible: false,
        label: () => i18n.t("canvas.imageTools.vectorize", { defaultValue: "快速描摹" }),
        title: () => i18n.t("canvas.imageTools.vectorizeTitle", { defaultValue: "浏览器端快速描摹为 SVG（非 AI 矢量，适合 logo/扁平图）" }),
        icon: () => <Shapes className="size-4" />,
        run: (node, handlers) => handlers.onVectorize(node),
    },
    {
        id: "focusEdit",
        defaultVisible: true,
        label: () => i18n.t("canvas.laneA.focusEdit"),
        title: () => i18n.t("canvas.laneA.focusEditTitle"),
        icon: () => <Crosshair className="size-4" />,
        run: (node, handlers) => handlers.onFocusEdit(node),
    },
    {
        id: "lensFocus",
        defaultVisible: true,
        label: () => i18n.t("canvas.laneA.lensFocus"),
        title: () => i18n.t("canvas.laneA.lensFocusTitle"),
        icon: () => <Focus className="size-4" />,
        run: (node, handlers) => handlers.onLensFocus(node),
    },
    {
        id: "soundtrack",
        defaultVisible: true,
        label: () => i18n.t("canvas.imageTools.soundtrack"),
        title: () => i18n.t("canvas.imageTools.soundtrackTitle"),
        icon: () => <Music2 className="size-4" />,
        run: (node, handlers) => handlers.onSoundtrack(node),
    },
];

export const defaultImageQuickToolIds: ImageQuickToolId[] = [...defaultBaseToolIds, ...imageToolDefinitions.filter((tool) => tool.defaultVisible).map((tool) => tool.id)];

export function buildImageToolbarTools(node: CanvasNodeData, handlers: ImageToolHandlers) {
    return imageToolDefinitions.map((tool) => {
        // SVG 矢量结果：位图工具禁用并以 title 说明出路（先裁剪得位图副本），点击不触发。
        const disabled = isBitmapToolDisabledForSvg(tool.id, node);
        return {
            id: tool.id,
            label: resolveToolText(tool.label, node),
            title: disabled ? i18n.t("canvas.imageTools.svgBitmapDisabled") : resolveToolText(tool.title, node),
            icon: tool.icon(node),
            active: tool.active?.(node),
            disabled,
            onClick: () => {
                if (!disabled) tool.run(node, handlers);
            },
        };
    });
}

/**
 * 顺序口径（泳道4）：保留用户存下的顺序，只去重 + 过滤未知 id；缺失的工具（含后来新增的
 * 默认可见工具）不自动补入——存量配置无法区分「用户主动隐藏」与「当时还没有这个工具」，
 * 自动补入会把用户藏掉的工具复活。新工具在设置弹窗里可勾选加入；无存量配置时走默认集。
 */
export function normalizeImageQuickToolIds(value: unknown[]): ImageQuickToolId[] {
    const known = new Set<ImageQuickToolId>([...defaultBaseToolIds, ...imageToolDefinitions.map((tool) => tool.id)]);
    const seen = new Set<ImageQuickToolId>();
    const result: ImageQuickToolId[] = [];
    for (const item of value) {
        if (typeof item !== "string") continue;
        const id = item as ImageQuickToolId;
        if (!known.has(id) || seen.has(id)) continue;
        seen.add(id);
        result.push(id);
    }
    return result;
}

/** 上移/下移一位；越界或 id 不在已选集时原样返回（同引用，调用方据此跳过落盘）。 */
export function moveImageQuickToolId(ids: ImageQuickToolId[], id: ImageQuickToolId, direction: -1 | 1): ImageQuickToolId[] {
    const index = ids.indexOf(id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= ids.length) return ids;
    const next = [...ids];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
}

/** 勾选显隐保序：显示时追加到末尾（用户再用上移调整），隐藏时移除；无变化原样返回。 */
export function setImageQuickToolVisible(ids: ImageQuickToolId[], id: ImageQuickToolId, visible: boolean): ImageQuickToolId[] {
    const present = ids.includes(id);
    if (visible === present) return ids;
    return visible ? [...ids, id] : ids.filter((item) => item !== id);
}

/** 恢复默认：默认显隐集（defaultImageQuickToolIds 顺序）+ 默认不显示文字。 */
export function resetImageQuickToolsConfig(): ImageQuickToolsConfig {
    return { ids: [...defaultImageQuickToolIds], showLabels: false };
}

/** 按已选顺序排工具；不在已选集的排末尾且保持相对序（稳定）。 */
export function sortByImageQuickToolOrder<T extends { id: string }>(tools: T[], ids: ImageQuickToolId[]): T[] {
    const order = new Map<string, number>(ids.map((id, index) => [id, index]));
    return [...tools].sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER));
}

// 旧格式兼容：早期存量是纯 id 数组，后来是 { ids, showLabels }；两种都读，顺序均按存量保留。
export function readImageQuickToolsConfig(value: unknown): ImageQuickToolsConfig {
    if (Array.isArray(value)) return { ids: normalizeImageQuickToolIds(value), showLabels: false };
    if (!value || typeof value !== "object") return resetImageQuickToolsConfig();
    const data = value as Partial<ImageQuickToolsConfig>;
    return {
        ids: Array.isArray(data.ids) ? normalizeImageQuickToolIds(data.ids) : [...defaultImageQuickToolIds],
        showLabels: data.showLabels === true,
    };
}

function resolveToolText(value: string | ((node: CanvasNodeData) => string), node: CanvasNodeData) {
    return typeof value === "function" ? value(node) : value;
}
