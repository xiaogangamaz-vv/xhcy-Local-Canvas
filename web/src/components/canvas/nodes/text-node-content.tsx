import React, { useState } from "react";
import { ChevronLeft, ChevronRight, Clapperboard, Download, FileText, FileUp, Music2, Palette, Star } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData, CanvasNodeText } from "@/types/canvas";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";
import { readTextBackground, resolveTextBackground, TEXT_BACKGROUNDS, textBackgroundPatch, textVersionPager, type TextBackgroundId } from "@/lib/canvas/text-node-appearance";
import { CanvasResourceMentionTextarea } from "../canvas-resource-mention-textarea";
import { BatchFrame } from "./image-node-content";

export function TextContent({
    node,
    theme,
    isEditingContent,
    textareaRef,
    mentionReferences,
    batchExpanded,
    onContentChange,
    onMetadataChange,
    onStopEditing,
    onToggleBatch,
    onSetBatchPrimary,
    onDownloadBatchText,
    onEmptyTextAction,
    emptyTextMusicAvailable,
    emptyTextMusicUnavailableReason,
}: CanvasNodeContentProps) {
    const { t } = useTranslation();
    const fontSize = node.metadata?.fontSize || 14;
    const textStyle = { fontSize: `${fontSize}px`, lineHeight: `${Math.round(fontSize * 1.65)}px`, color: theme.node.text, boxSizing: "border-box" } as React.CSSProperties;
    const texts = node.metadata?.texts || [];
    const batchCount = texts.length;
    const isBatchRoot = batchCount > 1;
    const primaryTextId = node.metadata?.primaryTextId || texts[0]?.id;
    const primaryText = texts.find((text) => text.id === primaryTextId);
    const content = primaryText?.content || node.metadata?.content || "";
    const paddingClass = isBatchRoot ? "px-4 pb-4 pt-14" : "p-4";
    const themeName = useThemeStore((state) => state.theme);
    const backgroundId = readTextBackground(node.metadata);
    const background = resolveTextBackground(backgroundId, themeName);
    const pager = textVersionPager(texts, primaryTextId);

    return (
        <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded}>
            {batchExpanded
                ? texts
                      .filter((text) => text.id !== primaryTextId)
                      .map((text, index) => <ExpandedTextCard key={text.id} node={node} text={text} index={index} onSetPrimary={() => onSetBatchPrimary?.(text.id)} onDownload={() => onDownloadBatchText?.(text.id)} />)
                : null}
            <div className="flex h-full w-full flex-col overflow-hidden rounded-3xl" style={background ? { background } : undefined}>
                {isEditingContent ? (
                    <CanvasResourceMentionTextarea
                        ref={textareaRef}
                        className={`thin-scrollbar block h-full w-full resize-none overflow-y-auto whitespace-pre-wrap break-words border-none bg-transparent m-0 font-mono outline-none select-text appearance-none ${paddingClass}`}
                        style={textStyle}
                        value={content}
                        references={mentionReferences}
                        highlightLabels={false}
                        onChange={(value) => onContentChange(node.id, value)}
                        onBlur={onStopEditing}
                        onKeyDown={(event) => {
                            if (event.key === "Escape") onStopEditing();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onWheel={(event) => event.stopPropagation()}
                    />
                ) : content ? (
                    <div className={`thin-scrollbar block h-full w-full overflow-y-auto whitespace-pre-wrap break-words bg-transparent font-mono ${paddingClass}`} style={textStyle} onWheel={(event) => event.stopPropagation()}>
                        {content}
                    </div>
                ) : primaryText ? (
                    <TextSlotStatus text={primaryText} />
                ) : (
                    <EmptyTextContent node={node} theme={theme} onEmptyTextAction={onEmptyTextAction} emptyTextMusicAvailable={emptyTextMusicAvailable} emptyTextMusicUnavailableReason={emptyTextMusicUnavailableReason} />
                )}
            </div>
            {isBatchRoot ? (
                <button
                    type="button"
                    className="absolute right-2.5 top-2.5 z-30 flex h-8 items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.12)] backdrop-blur-md transition hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                    aria-label={batchExpanded ? t("canvas.node.textBatchExpanded") : t("canvas.node.textBatchCollapsed")}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggleBatch?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <span className="leading-none">{t("canvas.controls.texts", { count: batchCount })}</span>
                    <ChevronRight className={`size-3.5 opacity-80 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
                </button>
            ) : null}
            {onMetadataChange ? <TextBackgroundPicker theme={theme} value={backgroundId} onPick={(id) => onMetadataChange(node.id, textBackgroundPatch(id))} /> : null}
            {pager.total > 1 && onSetBatchPrimary ? (
                <div
                    className="absolute bottom-2.5 right-2.5 z-30 flex h-8 items-center gap-0.5 rounded-full border px-1.5 text-xs shadow-[0_6px_18px_rgba(28,25,23,.12)] backdrop-blur-md"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <button
                        type="button"
                        disabled={!pager.prevId}
                        aria-label={t("canvas.node.textVersionPrev")}
                        title={t("canvas.node.textVersionPrev")}
                        className="grid size-6 place-items-center rounded-full transition enabled:hover:bg-black/5 disabled:opacity-35 dark:enabled:hover:bg-white/10"
                        onClick={(event) => (event.stopPropagation(), pager.prevId && onSetBatchPrimary(pager.prevId))}
                    >
                        <ChevronLeft className="size-3.5" />
                    </button>
                    <span className="min-w-8 text-center tabular-nums" aria-label={t("canvas.node.textVersionPager", { index: pager.index + 1, total: pager.total })}>
                        {pager.index + 1}/{pager.total}
                    </span>
                    <button
                        type="button"
                        disabled={!pager.nextId}
                        aria-label={t("canvas.node.textVersionNext")}
                        title={t("canvas.node.textVersionNext")}
                        className="grid size-6 place-items-center rounded-full transition enabled:hover:bg-black/5 disabled:opacity-35 dark:enabled:hover:bg-white/10"
                        onClick={(event) => (event.stopPropagation(), pager.nextId && onSetBatchPrimary(pager.nextId))}
                    >
                        <ChevronRight className="size-3.5" />
                    </button>
                </div>
            ) : null}
        </BatchFrame>
    );
}

// 空文本快捷动作：宿主未接线（无回调）时只保留原「双击编辑」占位，不渲染点了没反应的按钮。
// 生音乐受模型门控：emptyTextMusicAvailable=false 时按钮禁用且原因在按钮下方显形（不只藏 title）。
function EmptyTextContent({ node, theme, onEmptyTextAction, emptyTextMusicAvailable, emptyTextMusicUnavailableReason }: Pick<CanvasNodeContentProps, "node" | "theme" | "onEmptyTextAction" | "emptyTextMusicAvailable" | "emptyTextMusicUnavailableReason">) {
    const { t } = useTranslation();
    const musicUnavailable = emptyTextMusicAvailable === false;
    const musicReason = emptyTextMusicUnavailableReason || t("canvas.node.emptyTextMusicUnavailable");
    const actions = onEmptyTextAction
        ? [
              { action: "textToVideo" as const, icon: <Clapperboard className="size-3.5" />, label: t("canvas.node.emptyTextToVideo"), title: t("canvas.node.emptyTextToVideoTitle"), disabled: false },
              { action: "reversePrompt" as const, icon: <FileText className="size-3.5" />, label: t("canvas.imageTools.reversePrompt"), title: t("canvas.node.emptyTextReversePromptTitle"), disabled: false },
              { action: "music" as const, icon: <Music2 className="size-3.5" />, label: t("canvas.node.emptyTextMusic"), title: musicUnavailable ? musicReason : t("canvas.node.emptyTextMusicTitle"), disabled: musicUnavailable },
              { action: "importText" as const, icon: <FileUp className="size-3.5" />, label: t("canvas.node.emptyTextImport"), title: t("canvas.node.emptyTextImportTitle"), disabled: false },
          ]
        : [];
    return (
        <div className="flex h-full w-full flex-col p-4">
            <div className="font-mono" style={{ color: theme.node.placeholder }}>
                {t("canvas.node.editText")}
            </div>
            {actions.length ? (
                <div className="mt-auto flex flex-wrap items-center gap-1 pt-3">
                    {actions.map((item) => (
                        <button
                            key={item.action}
                            type="button"
                            title={item.title}
                            disabled={item.disabled}
                            className={`flex h-7 items-center gap-1 rounded-lg px-2 text-xs transition ${item.disabled ? "cursor-not-allowed opacity-45" : "hover:bg-black/5 dark:hover:bg-white/10"}`}
                            style={{ color: theme.node.text }}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onDoubleClick={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                if (!item.disabled) onEmptyTextAction?.(node, item.action);
                            }}
                        >
                            {item.icon}
                            {item.label}
                        </button>
                    ))}
                    {musicUnavailable ? (
                        <span className="w-full text-[11px] leading-4" style={{ color: theme.node.muted }}>
                            {musicReason}
                        </span>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

function ExpandedTextCard({ node, text, index, onSetPrimary, onDownload }: { node: CanvasNodeData; text: CanvasNodeText; index: number; onSetPrimary: () => void; onDownload: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const count = node.metadata?.texts?.length || 0;
    const columns = Math.min(count, 4);
    const rows = Math.ceil(count / columns);
    const rootSlot = (rows - 1) * columns;
    const slot = index >= rootSlot ? index + 1 : index;
    const x = (slot % columns) * (node.width + 18);
    const y = (Math.floor(slot / columns) - rows + 1) * (node.height + 18);

    return (
        <div
            className="absolute z-20 overflow-hidden rounded-3xl border shadow-[0_18px_50px_rgba(28,25,23,.14)]"
            style={
                {
                    left: x,
                    top: y,
                    width: node.width,
                    height: node.height,
                    background: theme.node.panel,
                    borderColor: theme.node.stroke,
                    "--batch-from-x": `${-x}px`,
                    "--batch-from-y": `${-y}px`,
                    "--batch-from-rotate": `${4 + index * 2}deg`,
                    animation: `canvas-batch-child-in 320ms ${index * 35}ms cubic-bezier(.2,.85,.18,1) both`,
                } as React.CSSProperties
            }
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {text.content ? (
                <>
                    <div className="thin-scrollbar h-full overflow-y-auto whitespace-pre-wrap break-words px-4 pb-4 pt-14 font-mono text-sm leading-6" style={{ color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
                        {text.content}
                    </div>
                    <div className="pointer-events-none absolute right-2.5 top-2.5 flex items-center gap-1 opacity-0 transition duration-150 group-hover/node:pointer-events-auto group-hover/node:opacity-100">
                        <button
                            type="button"
                            className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.node.text }}
                            title={t("canvas.nodeToolbar.downloadText")}
                            onClick={(event) => (event.stopPropagation(), onDownload())}
                        >
                            <Download className="size-3.5" />
                            {t("common.download")}
                        </button>
                        <button
                            type="button"
                            className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.node.text }}
                            onClick={(event) => (event.stopPropagation(), onSetPrimary())}
                        >
                            <Star className="size-3.5" style={{ color: theme.selection.stroke }} />
                            {t("canvas.node.setPrimaryText")}
                        </button>
                    </div>
                </>
            ) : (
                <TextSlotStatus text={text} />
            )}
        </div>
    );
}

function TextSlotStatus({ text }: { text: CanvasNodeText }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const failed = text.status === "error";
    const loading = text.status === "loading";
    // 与图片槽位同口径：保留槽面，长错误 overflow-y-auto + pre-wrap/break-words + select-text 可滚动看全。
    if (failed)
        return (
            <div className="thin-scrollbar flex h-full w-full overflow-y-auto px-6 py-4" style={{ background: theme.node.fill, color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
                <span className="m-auto select-text whitespace-pre-wrap break-words text-center text-xs leading-5">{text.errorDetails || t("canvas.node.failed")}</span>
            </div>
        );
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: theme.node.activeStroke }}>
            {loading ? <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} /> : <span className="text-xs">{t("apiErrors.noContent")}</span>}
            {loading ? <span className="text-[10px] tracking-[0.2em]">{t("canvas.node.generating")}</span> : null}
        </div>
    );
}

// 文本背景色选择：主题兼容色板（存色板 id，浅/深各解析一份），点选即经 onMetadataChange 持久化。
function TextBackgroundPicker({ theme, value, onPick }: { theme: CanvasNodeContentProps["theme"]; value: TextBackgroundId; onPick: (id: TextBackgroundId) => void }) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    return (
        <div className="absolute bottom-2.5 left-2.5 z-30" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
            <button
                type="button"
                aria-label={t("canvas.node.textBackground")}
                title={t("canvas.node.textBackground")}
                aria-expanded={open}
                className="grid size-8 place-items-center rounded-full border shadow-[0_6px_18px_rgba(28,25,23,.12)] backdrop-blur-md transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                onClick={(event) => {
                    event.stopPropagation();
                    setOpen((current) => !current);
                }}
            >
                <Palette className="size-3.5" />
            </button>
            {open ? (
                <div className="absolute bottom-10 left-0 flex gap-1.5 rounded-2xl border p-2 shadow-xl" style={{ background: theme.node.panel, borderColor: theme.node.stroke }}>
                    {TEXT_BACKGROUNDS.map((item) => (
                        <button
                            key={item.id}
                            type="button"
                            aria-label={t(`canvas.node.textBackgroundColor.${item.id}`)}
                            title={t(`canvas.node.textBackgroundColor.${item.id}`)}
                            className="size-6 rounded-full"
                            style={{
                                background: item.id === "none" ? theme.node.panel : item.swatch,
                                border: item.id === value ? `2px solid ${theme.node.activeStroke}` : `1px solid ${theme.node.stroke}`,
                            }}
                            onClick={(event) => {
                                event.stopPropagation();
                                onPick(item.id);
                                setOpen(false);
                            }}
                        />
                    ))}
                </div>
            ) : null}
        </div>
    );
}
