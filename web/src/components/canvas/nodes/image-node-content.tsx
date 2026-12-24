import React, { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { ChevronRight, Copy, Download, FolderOpen, Image as ImageIcon, ImageOff, Images, RefreshCw, Shirt, Star, Trash2, Upload, ZoomIn } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { summarizeBatchImages } from "@/lib/canvas/batch-summary";
import { imageRetryPlan, pickImageSource } from "@/lib/image-thumbnail";
import { getImageBlob, getImagePreviewKeyRevision, previewUrlFor, subscribeImagePreviewKey } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeImage } from "@/types/canvas";
import type { CanvasNodeContentProps, CanvasNodeContext } from "@/types/canvas-plugin";
import { CanvasImageCompareOverlay } from "@/components/canvas/canvas-image-compare-overlay";
import { CanvasMockupDialog } from "@/components/canvas/canvas-mockup-dialog";
import type { CanvasNodeMetadata } from "@/types/canvas";

export function ImageNodeContent(props: CanvasNodeContentProps) {
    if (!props.node.metadata?.content && !props.isBatchRoot) return <EmptyImageContent {...props} />;

    return (
        <ImageContent
            node={props.node}
            batchExpanded={props.batchExpanded}
            scale={props.scale}
            onToggleBatch={props.onToggleBatch}
            onSetBatchPrimary={props.onSetBatchPrimary}
            onDuplicateBatchImage={props.onDuplicateBatchImage}
            onDownloadBatchImage={props.onDownloadBatchImage}
            onRetryBatchImage={props.onRetryBatchImage}
            onDeleteBatchImage={props.onDeleteBatchImage}
            onViewBatchImage={props.onViewBatchImage}
            onMetadataChange={props.onMetadataChange}
            pluginContext={props.pluginContext}
        />
    );
}

export function EmptyImageContent({ node, theme, onEmptyImageAction }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    // 直达动作行：宿主未接线（无回调）时不渲染，杜绝点了没反应。按钮扁平无底色，
    // 点击/按下全 stopPropagation（与失败态重试按钮同口径），不触发节点拖拽/选中/双击查看。
    // 本组件还被 Config 节点借作兜底面（builtin-nodes），动作行只对图片节点渲染。
    // UI 换新（泳道 B，图2）：大图标居中 + 「上传 / 素材库」双主入口；既有图生图/放大
    // 入口保留为次行小按钮，一个不丢。
    const primaryActions =
        onEmptyImageAction && node.type === CanvasNodeType.Image
            ? [
                  { action: "upload" as const, icon: <Upload className="size-4" />, label: t("canvas.nodeToolbar.uploadImage"), title: t("canvas.nodeToolbar.uploadImage") },
                  { action: "assets" as const, icon: <FolderOpen className="size-4" />, label: t("canvas.node.emptyImageAssets", { defaultValue: "素材库" }), title: t("canvas.node.emptyImageAssetsTitle", { defaultValue: "从素材库选图填入本节点" }) },
              ]
            : [];
    const secondaryActions =
        onEmptyImageAction && node.type === CanvasNodeType.Image
            ? [
                  { action: "imageToImage" as const, icon: <Images className="size-3.5" />, label: t("canvas.node.emptyImageToImage"), title: t("canvas.node.emptyImageToImageTitle") },
                  { action: "upscale" as const, icon: <ZoomIn className="size-3.5" />, label: t("canvas.node.emptyImageUpscale"), title: t("canvas.node.emptyImageUpscaleTitle") },
              ]
            : [];
    const renderAction = (item: { action: "upload" | "assets" | "imageToImage" | "upscale"; icon: ReactNode; label: string; title: string }, primary: boolean) => (
        <button
            key={item.action}
            type="button"
            title={item.title}
            className={`flex items-center gap-1.5 rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10 ${primary ? "h-9 px-3 text-sm" : "h-7 px-2 text-xs opacity-80 hover:opacity-100"}`}
            style={{ color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                onEmptyImageAction?.(node, item.action);
            }}
        >
            {item.icon}
            {item.label}
        </button>
    );
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-4 px-3" style={{ color: theme.node.placeholder }}>
            <ImageIcon className="size-16 opacity-25" strokeWidth={1.25} />
            {primaryActions.length ? (
                <>
                    <div className="flex flex-wrap items-center justify-center gap-2">{primaryActions.map((item) => renderAction(item, true))}</div>
                    <div className="flex flex-wrap items-center justify-center gap-1">{secondaryActions.map((item) => renderAction(item, false))}</div>
                </>
            ) : (
                <span className="text-[10px] tracking-[0.18em] opacity-50">{t("canvas.node.emptyImage")}</span>
            )}
        </div>
    );
}

// 节点面图片：加载失败不再只剩 alt 文本，进与生成槽位同语言的失败态（图标+文案+重试）。
// 重试按 imageRetryPlan 走：有本地原图时从存储重新取 Blob 换新对象 URL，远程/直链则原地址重挂一次；再失败就停在失败态保留重试。
// loading 策略维持现状：画布已有视口剔除，进视口才挂载，不再叠加 lazy；只补 decoding="async" 让解码不堵主线程。
function LoadableImage({ src, storageKey, alt, className, onDragStart }: { src?: string; storageKey?: string; alt: string; className?: string; onDragStart?: (event: React.DragEvent) => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const [failed, setFailed] = useState(false);
    // 重试时本地 blob 取不到 = 源文件缺失（定性文案），区别于一般加载失败；文案为 i18n 静态串，不拼 storageKey/URL。
    const [sourceMissing, setSourceMissing] = useState(false);
    const [retrySource, setRetrySource] = useState<string>();
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        setFailed(false);
        setSourceMissing(false);
        setRetrySource(undefined);
        setAttempt(0);
    }, [src, storageKey]);
    const retry = useCallback(async () => {
        if (imageRetryPlan(storageKey) === "blob") {
            const blob = await getImageBlob(storageKey!).catch(() => null);
            if (!blob) {
                setSourceMissing(true);
                return;
            }
            setRetrySource(URL.createObjectURL(blob));
        }
        setAttempt((value) => value + 1);
        setFailed(false);
    }, [storageKey]);
    if (failed)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: theme.node.text }}>
                <ImageOff className="size-7 opacity-35" />
                <span className="text-xs leading-5">{t(sourceMissing ? "canvas.node.mediaSourceMissing" : "canvas.node.imageLoadFailed")}</span>
                <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => (event.stopPropagation(), void retry())}>
                    <RefreshCw className="size-3.5" />
                    {t("canvas.node.retry")}
                </button>
            </div>
        );
    return <img key={attempt} src={retrySource || src} alt={alt} draggable={false} decoding="async" onDragStart={onDragStart} onError={() => setFailed(true)} className={className} />;
}

function ImageContent({
    node,
    batchExpanded,
    scale,
    onToggleBatch,
    onSetBatchPrimary,
    onDuplicateBatchImage,
    onDownloadBatchImage,
    onRetryBatchImage,
    onDeleteBatchImage,
    onViewBatchImage,
    onMetadataChange,
    pluginContext,
}: {
    node: CanvasNodeData;
    batchExpanded: boolean;
    scale: number;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: (imageId: string) => void;
    onDuplicateBatchImage?: (imageId: string) => void;
    onDownloadBatchImage?: (imageId: string) => void;
    onRetryBatchImage?: (imageId: string) => void;
    onDeleteBatchImage?: (imageId: string) => void;
    onViewBatchImage?: (imageId: string) => void;
    onMetadataChange?: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    pluginContext?: CanvasNodeContext | null;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const [mockupOpen, setMockupOpen] = useState(false);
    const images = node.metadata?.images || [];
    const batchCount = images.length;
    const isBatchRoot = batchCount > 1;
    // 收起态胶囊的状态沉淀（N5）：有生成中或失败项时显示进度/成败计数，其余情况维持原计数文案。
    const batchSummary = summarizeBatchImages(images);
    const showBatchCounts = !batchExpanded && (batchSummary.generating > 0 || batchSummary.failed > 0);
    const primaryImageId = node.metadata?.primaryImageId || images[0]?.id;
    const primaryImage = images.find((image) => image.id === primaryImageId);
    const primaryContent = primaryImage?.content || node.metadata?.content;
    const primaryStorageKey = primaryImage?.storageKey || node.metadata?.storageKey;
    // 只订阅主图自己的预览 key：其他图片预览就绪不再广播重渲染本节点。
    const subscribePrimaryPreview = useCallback((listener: () => void) => subscribeImagePreviewKey(primaryStorageKey, listener), [primaryStorageKey]);
    const getPrimaryPreviewRevision = useCallback(() => getImagePreviewKeyRevision(primaryStorageKey), [primaryStorageKey]);
    useSyncExternalStore(subscribePrimaryPreview, getPrimaryPreviewRevision);
    const primaryPreviewUrl = previewUrlFor(primaryStorageKey);
    const primarySource = primaryContent
        ? pickImageSource({
              previewUrl: primaryPreviewUrl,
              originalUrl: primaryContent,
              naturalWidth: primaryImage?.naturalWidth || node.metadata?.naturalWidth,
              naturalHeight: primaryImage?.naturalHeight || node.metadata?.naturalHeight,
              renderedWidth: node.width,
              renderedHeight: node.height,
              scale,
          })
        : undefined;

    return (
        <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded}>
            {batchExpanded
                ? images
                      .filter((image) => image.id !== primaryImageId)
                      .map((image, index) => <ExpandedImageCard key={image.id} node={node} image={image} index={index} scale={scale} onView={() => onViewBatchImage?.(image.id)} onSetPrimary={() => onSetBatchPrimary?.(image.id)} onDuplicate={() => onDuplicateBatchImage?.(image.id)} onDownload={() => onDownloadBatchImage?.(image.id)} onRetry={() => onRetryBatchImage?.(image.id)} onDelete={() => onDeleteBatchImage?.(image.id)} />)
                : null}
            <div className="h-full w-full overflow-hidden rounded-3xl">
                {primaryContent ? (
                    <LoadableImage
                        src={primarySource}
                        storageKey={primaryImage?.storageKey || node.metadata?.storageKey}
                        alt={node.title}
                        onDragStart={(event) => event.preventDefault()}
                        className={`pointer-events-none block h-full w-full select-none ${node.metadata?.freeResize ? "object-fill" : "object-contain"}`}
                    />
                ) : (
                    <ImageSlotStatus image={primaryImage} />
                )}
            </div>
            {primaryImage?.status === "error" ? <BatchImageFailureActions placement="left" onRetry={() => onRetryBatchImage?.(primaryImage.id)} onDelete={() => onDeleteBatchImage?.(primaryImage.id)} /> : null}
            {primaryImage?.content ? (
                <button type="button" className={`pointer-events-none absolute top-2.5 z-30 flex h-8 items-center gap-1 rounded-lg border px-2 text-[10px] font-medium opacity-0 shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02] group-hover/node:pointer-events-auto group-hover/node:opacity-100 ${typeof node.metadata?.gridBadge === "number" ? "left-10" : "left-2.5"}`} style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title={t("common.download")} onClick={(event) => (event.stopPropagation(), onDownloadBatchImage?.(primaryImage.id))}>
                    <Download className="size-3" />
                    {t("common.download")}
                </button>
            ) : null}
            <CanvasImageCompareOverlay node={node} onMetadataChange={onMetadataChange} />
            {pluginContext && primaryContent ? (
                <button
                    type="button"
                    title={t("canvas.mockup.entryTitle", { defaultValue: "Mockup 样机：设计图+场景底图双参考贴图合成（无真分割/透视引擎）" })}
                    className="pointer-events-none absolute bottom-12 left-2.5 z-30 flex h-8 items-center gap-1 rounded-lg border px-2 text-[10px] font-medium opacity-0 shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02] group-hover/node:pointer-events-auto group-hover/node:opacity-100"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        event.stopPropagation();
                        setMockupOpen(true);
                    }}
                >
                    <Shirt className="size-3.5" />
                    {t("canvas.mockup.entry", { defaultValue: "样机" })}
                </button>
            ) : null}
            {pluginContext ? <CanvasMockupDialog node={node} pluginContext={pluginContext} open={mockupOpen} onClose={() => setMockupOpen(false)} /> : null}
            {isBatchRoot ? (
                <button
                    type="button"
                    className="absolute right-2.5 top-2.5 z-30 flex h-8 items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                    aria-label={batchExpanded ? t("canvas.node.batchExpanded") : t("canvas.node.batchCollapsed")}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggleBatch?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <span className="leading-none">
                        {showBatchCounts ? (batchSummary.generating > 0 ? t("canvas.node.batchProgress", { done: batchSummary.settled, total: batchSummary.total }) : `${batchSummary.succeeded}/${batchSummary.total}`) : t("canvas.controls.images", { count: batchCount })}
                    </span>
                    {showBatchCounts && batchSummary.failed > 0 ? (
                        <span className="leading-none" style={{ color: theme.error.strong }}>
                            {t("canvas.node.batchFailed", { count: batchSummary.failed })}
                        </span>
                    ) : null}
                    <ChevronRight className={`size-3.5 opacity-80 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
                </button>
            ) : null}
        </BatchFrame>
    );
}

function ExpandedImageCard({ node, image, index, scale, onView, onSetPrimary, onDuplicate, onDownload, onRetry, onDelete }: { node: CanvasNodeData; image: CanvasNodeImage; index: number; scale: number; onView: () => void; onSetPrimary: () => void; onDuplicate: () => void; onDownload: () => void; onRetry: () => void; onDelete: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const subscribePreview = useCallback((listener: () => void) => subscribeImagePreviewKey(image.storageKey, listener), [image.storageKey]);
    const getPreviewRevision = useCallback(() => getImagePreviewKeyRevision(image.storageKey), [image.storageKey]);
    useSyncExternalStore(subscribePreview, getPreviewRevision);
    const count = node.metadata?.images?.length || 0;
    const columns = Math.min(count, 4);
    const rows = Math.ceil(count / columns);
    const rootSlot = (rows - 1) * columns;
    const slot = index >= rootSlot ? index + 1 : index;
    const column = slot % columns;
    const row = Math.floor(slot / columns);
    const x = column * (node.width + 18);
    const y = (row - rows + 1) * (node.height + 18);
    const source = image.content
        ? pickImageSource({
              previewUrl: previewUrlFor(image.storageKey),
              originalUrl: image.content,
              naturalWidth: image.naturalWidth,
              naturalHeight: image.naturalHeight,
              renderedWidth: node.width,
              renderedHeight: node.height,
              scale,
          })
        : undefined;

    return (
        <div
            className={`absolute z-20 overflow-hidden rounded-3xl ${image.content ? "" : "border shadow-[0_18px_50px_rgba(28,25,23,.18)]"}`}
            style={
                {
                    left: x,
                    top: y,
                    width: node.width,
                    height: node.height,
                    background: "transparent",
                    borderColor: theme.node.stroke,
                    "--batch-from-x": `${-x}px`,
                    "--batch-from-y": `${-y}px`,
                    "--batch-from-rotate": `${4 + index * 2}deg`,
                    animation: `canvas-batch-child-in 320ms ${index * 35}ms cubic-bezier(.2,.85,.18,1) both`,
                } as React.CSSProperties
            }
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => {
                if (!image.content || (event.target instanceof Element && event.target.closest("button"))) return;
                event.stopPropagation();
                onView();
            }}
        >
            {image.content ? <LoadableImage src={source} storageKey={image.storageKey} alt={node.title} className="pointer-events-none h-full w-full select-none object-contain" /> : <ImageSlotStatus image={image} />}
            {image.content ? (
                <div className="pointer-events-none absolute inset-x-2 top-2 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/node:pointer-events-auto group-hover/node:opacity-100">
                    <button type="button" className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title={t("common.download")} onClick={(event) => (event.stopPropagation(), onDownload())}>
                        <Download className="size-3 shrink-0" />
                        <span className="truncate">{t("common.download")}</span>
                    </button>
                    <button type="button" className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title={t("canvas.node.createCopy")} onClick={(event) => (event.stopPropagation(), onDuplicate())}>
                        <Copy className="size-3 shrink-0" />
                        <span className="truncate">{t("canvas.node.createCopy")}</span>
                    </button>
                    <button type="button" className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title={t("canvas.node.setPrimary")} onClick={(event) => (event.stopPropagation(), onSetPrimary())}>
                        <Star className="size-3 shrink-0" style={{ color: theme.selection.stroke }} />
                        <span className="truncate">{t("canvas.node.setPrimary")}</span>
                    </button>
                </div>
            ) : null}
            {image.status === "error" ? <BatchImageFailureActions placement="right" onRetry={onRetry} onDelete={onDelete} /> : null}
        </div>
    );
}

function BatchImageFailureActions({ placement, onRetry, onDelete }: { placement: "left" | "right"; onRetry: () => void; onDelete: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    return (
        <div className={`absolute top-3 z-30 flex items-center gap-1.5 ${placement === "left" ? "left-3" : "right-3"}`}>
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => (event.stopPropagation(), onRetry())}>
                <RefreshCw className="size-3.5" />
                {t("canvas.node.retry")}
            </button>
            <button type="button" className="grid size-8 place-items-center rounded-lg border shadow-sm transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => (event.stopPropagation(), onDelete())} aria-label={t("common.delete")} title={t("common.delete")}>
                <Trash2 className="size-3.5" />
            </button>
        </div>
    );
}

function ImageSlotStatus({ image }: { image?: CanvasNodeImage }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const failed = image?.status === "error";
    // 槽位失败保留槽面（展开卡内的局部失败，区别于节点级 NodeErrorBar），但长错误必须可滚动看全：
    // overflow-y-auto + pre-wrap/break-words + select-text，内层 m-auto 保证短文案仍居中、长文案不裁顶。
    if (failed)
        return (
            <div className="thin-scrollbar flex h-full w-full overflow-y-auto px-6 py-4" style={{ background: theme.node.fill, color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
                <span className="m-auto select-text whitespace-pre-wrap break-words text-center text-xs leading-5">{image.errorDetails || t("canvas.node.failed")}</span>
            </div>
        );
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: theme.node.activeStroke }}>
            <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
            <span className="text-[10px] tracking-[0.2em]">{t("canvas.node.generating")}</span>
        </div>
    );
}

export function BatchFrame({ batchCount, batchExpanded, children }: { batchCount: number; batchExpanded: boolean; children: ReactNode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isBatchRoot = batchCount > 1;
    return (
        <div className="group/batch relative h-full w-full overflow-visible">
            {isBatchRoot ? (
                <div className="pointer-events-none absolute inset-0 overflow-visible">
                    {Array.from({ length: Math.min(batchCount - 1, 3) }).map((_, index) => (
                        <div
                            key={index}
                            className="absolute rounded-[inherit] border shadow-[0_10px_24px_rgba(68,64,60,.12)] transition-all duration-300 group-hover/batch:translate-x-1"
                            style={{
                                inset: 0,
                                background: `linear-gradient(135deg, ${theme.node.panel}, ${theme.node.fill})`,
                                borderColor: theme.node.stroke,
                                opacity: batchExpanded ? 0 : 1,
                                transform: `translate(${10 + index * 6}px, ${4 + index * 3}px) rotate(${1.5 + index}deg)`,
                                zIndex: -index - 1,
                            }}
                        />
                    ))}
                </div>
            ) : null}
            {children}
        </div>
    );
}
