import React, { useEffect, useRef, useState } from "react";
import { Bold, ChevronLeft, ChevronRight, Clapperboard, Download, Eraser, FileText, FileUp, Heading1, Heading2, Heading3, Italic, List, ListOrdered, Music2, Palette, Quote, Star, Strikethrough, Underline, SquareArrowOutUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData, CanvasNodeText } from "@/types/canvas";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";
import { readTextBackground, resolveTextBackground, TEXT_BACKGROUNDS, textBackgroundPatch, textVersionPager, type TextBackgroundId } from "@/lib/canvas/text-node-appearance";
import { readNodeStoryboardMirror } from "@/lib/canvas/storyboard-mirror";
import { summarizeStoryboard } from "@/lib/canvas/script-entry";
import { useCanvasChromeStore } from "@/stores/use-canvas-chrome-store";
import { clearFormat, isMarkActive, lineFormatAt, remapRichFormat, richRenderLines, sanitizeRichFormat, toggleLineFormat, toggleMark, type RichMarkKind, type TextRichFormat } from "@/lib/canvas/text-rich-format";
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
    const paddingClass = isBatchRoot ? "px-4 pb-14 pt-14" : readNodeStoryboardMirror(node) ? "p-4 pb-14" : "p-4";
    const themeName = useThemeStore((state) => state.theme);
    const backgroundId = readTextBackground(node.metadata);
    const background = resolveTextBackground(backgroundId, themeName);
    const pager = textVersionPager(texts, primaryTextId);
    // 分镜表节点卡汇总（泳道A）：带镜像的文本节点本体显示镜头数+总时长，入口打开看板编辑器。
    const storyboardMirror = readNodeStoryboardMirror(node);
    const storyboardSummary = storyboardMirror ? summarizeStoryboard(storyboardMirror) : null;
    const setActivePanel = useCanvasChromeStore((state) => state.setActivePanel);
    // 富文本标记层：与当前纯文本对不上（别处改过/切了版本）时 sanitize 回落 undefined 纯文本展示。
    const rich = sanitizeRichFormat(node.metadata?.richText, content);
    const [selection, setSelection] = useState({ start: 0, end: 0 });
    const pendingCaretRef = useRef<number | null>(null);

    // 双击点哪写哪：展示面双击先记下点击处字符偏移，进编辑后 rAF 覆盖骨架的「光标到末尾」。
    useEffect(() => {
        if (!isEditingContent) return;
        const caret = pendingCaretRef.current;
        pendingCaretRef.current = null;
        const raf = requestAnimationFrame(() => {
            const textarea = textareaRef.current;
            if (!textarea) return;
            if (caret !== null) {
                const pos = Math.min(caret, textarea.value.length);
                textarea.focus();
                textarea.setSelectionRange(pos, pos);
            }
            setSelection({ start: textarea.selectionStart, end: textarea.selectionEnd });
        });
        return () => cancelAnimationFrame(raf);
    }, [isEditingContent, textareaRef]);

    const liveSelection = () => {
        const textarea = textareaRef.current;
        return textarea ? { start: textarea.selectionStart, end: textarea.selectionEnd } : selection;
    };
    const applyRich = (next: TextRichFormat | undefined) => {
        onMetadataChange?.(node.id, { richText: next });
        const { start, end } = liveSelection();
        requestAnimationFrame(() => {
            const textarea = textareaRef.current;
            if (!textarea) return;
            textarea.focus();
            textarea.setSelectionRange(start, end);
            setSelection({ start, end });
        });
    };
    const handleContentChange = (value: string) => {
        // 双写：标记层随编辑平移与纯文本同批落盘；标记已失效（rich 为空）时不写，文本照常保存。
        if (rich && onMetadataChange) onMetadataChange(node.id, { richText: remapRichFormat(content, value, rich) });
        onContentChange(node.id, value);
    };

    return (
        <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded}>
            {batchExpanded
                ? texts
                      .filter((text) => text.id !== primaryTextId)
                      .map((text, index) => <ExpandedTextCard key={text.id} node={node} text={text} index={index} onSetPrimary={() => onSetBatchPrimary?.(text.id)} onDownload={() => onDownloadBatchText?.(text.id)} />)
                : null}
            <div className={`flex h-full w-full flex-col rounded-3xl ${isEditingContent ? "overflow-visible" : "overflow-hidden"}`} style={background ? { background } : undefined}>
                {isEditingContent ? (
                    <>
                        {onMetadataChange ? (
                            <RichFormatToolbar
                                theme={theme}
                                content={content}
                                rich={rich}
                                selection={selection}
                                batchRoot={isBatchRoot}
                                onMark={(kind) => {
                                    const { start, end } = liveSelection();
                                    applyRich(toggleMark(content, rich, start, end, kind));
                                }}
                                onLine={(patch) => {
                                    const { start, end } = liveSelection();
                                    applyRich(toggleLineFormat(content, rich, start, end, patch));
                                }}
                                onClear={() => {
                                    const { start, end } = liveSelection();
                                    applyRich(clearFormat(content, rich, start, end));
                                }}
                            />
                        ) : null}
                        <CanvasResourceMentionTextarea
                            ref={textareaRef}
                            className={`thin-scrollbar block h-full w-full resize-none overflow-y-auto whitespace-pre-wrap break-words border-none bg-transparent m-0 font-mono outline-none select-text appearance-none ${onMetadataChange && !isBatchRoot ? "px-4 pb-4 pt-12" : paddingClass}`}
                            style={textStyle}
                            value={content}
                            references={mentionReferences}
                            highlightLabels={false}
                            onChange={handleContentChange}
                            onBlur={onStopEditing}
                            onSelect={(event) => setSelection({ start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd })}
                            onMouseUp={(event) => setSelection({ start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd })}
                            onKeyUp={(event) => setSelection({ start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd })}
                            onKeyDown={(event) => {
                                if (event.key === "Escape") onStopEditing();
                                if (onMetadataChange && (event.metaKey || event.ctrlKey) && !event.altKey) {
                                    const kind = { b: "bold", i: "italic", u: "underline" }[event.key.toLowerCase()] as RichMarkKind | undefined;
                                    if (kind) {
                                        event.preventDefault();
                                        const { start, end } = liveSelection();
                                        if (end > start) applyRich(toggleMark(content, rich, start, end, kind));
                                    }
                                }
                            }}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onWheel={(event) => event.stopPropagation()}
                        />
                    </>
                ) : content ? (
                    <div
                        className={`thin-scrollbar block h-full w-full overflow-y-auto whitespace-pre-wrap break-words bg-transparent font-mono ${paddingClass}`}
                        style={textStyle}
                        onWheel={(event) => event.stopPropagation()}
                        onDoubleClick={(event) => {
                            // 只记落点不拦截：双击进编辑仍由节点骨架处理。
                            pendingCaretRef.current = caretOffsetFromPoint(event.currentTarget, event.clientX, event.clientY);
                        }}
                    >
                        {rich ? <RichTextView content={content} rich={rich} fontSize={fontSize} mutedColor={theme.node.muted} /> : content}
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
            {storyboardSummary ? (
                <div
                    className={`absolute bottom-2.5 left-1/2 z-30 flex h-8 -translate-x-1/2 items-center gap-2 rounded-full border px-3 text-xs shadow-[0_6px_18px_rgba(28,25,23,.12)] backdrop-blur-md ${pager.total > 1 ? "max-w-[calc(100%-212px)]" : "max-w-[calc(100%-96px)]"}`}
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                >
                    <Clapperboard className="size-3.5 shrink-0" />
                    <span className="min-w-0 truncate whitespace-nowrap tabular-nums">
                        {t("canvas.storyboardPanel.summary.shots", { count: storyboardSummary.shotCount })} · {t("canvas.storyboardPanel.summary.totalDuration", { seconds: storyboardSummary.totalDurationSec })}
                        {storyboardSummary.missingDurationCount ? ` · ${t("canvas.storyboardPanel.summary.missingDuration", { count: storyboardSummary.missingDurationCount })}` : ""}
                    </span>
                    <button
                        type="button"
                        className="flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                        onClick={(event) => {
                            event.stopPropagation();
                            setActivePanel("board");
                        }}
                    >
                        <SquareArrowOutUpRight className="size-3.5" />
                        {t("canvas.storyboardPanel.summary.openEditor")}
                    </button>
                </div>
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
                        {(() => {
                            const cardRich = sanitizeRichFormat(node.metadata?.richText, text.content);
                            return cardRich ? <RichTextView content={text.content} rich={cardRich} fontSize={14} mutedColor={theme.node.muted} /> : text.content;
                        })()}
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

// 富文本展示：逐行渲染标记层（标题放大加粗、列表前缀、引用左边框、行内标记样式）。
// 前缀是纯展示（data-rich-prefix），不进纯文本，下游消费与双击落点计算都跳过它。
function RichTextView({ content, rich, fontSize, mutedColor }: { content: string; rich: TextRichFormat; fontSize: number; mutedColor: string }) {
    const headingScale = { 1: 1.5, 2: 1.3, 3: 1.15 } as const;
    return (
        <>
            {richRenderLines(content, rich).map((line, index) => {
                const format = line.format;
                const style: React.CSSProperties = {
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    ...(format?.heading ? { fontSize: `${Math.round(fontSize * headingScale[format.heading])}px`, fontWeight: 700, lineHeight: 1.4 } : {}),
                    ...(format?.quote ? { borderLeft: `3px solid ${mutedColor}`, paddingLeft: 8, opacity: 0.85 } : {}),
                    ...(format?.list ? { paddingLeft: 4 } : {}),
                };
                return (
                    <div key={index} data-rich-line style={style}>
                        {format?.list ? (
                            <span data-rich-prefix style={{ color: mutedColor }}>
                                {format.list === "bullet" ? "• " : `${line.orderedIndex}. `}
                            </span>
                        ) : null}
                        {line.segments.every((segment) => !segment.text) ? (
                            <br />
                        ) : (
                            line.segments.map((segment, segmentIndex) => (
                                <span
                                    key={segmentIndex}
                                    style={{
                                        fontWeight: segment.kinds.includes("bold") ? 700 : undefined,
                                        fontStyle: segment.kinds.includes("italic") ? "italic" : undefined,
                                        textDecoration: [segment.kinds.includes("underline") ? "underline" : "", segment.kinds.includes("strike") ? "line-through" : ""].filter(Boolean).join(" ") || undefined,
                                    }}
                                >
                                    {segment.text}
                                </span>
                            ))
                        )}
                    </div>
                );
            })}
        </>
    );
}

// 双击落点：点击坐标 -> 纯文本字符偏移。富文本逐行 div 之间补 1 个 \n，列表前缀不计。
function caretOffsetFromPoint(container: HTMLElement, x: number, y: number): number | null {
    const doc = document as Document & {
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    };
    let node: Node | null = null;
    let offset = 0;
    const range = doc.caretRangeFromPoint?.(x, y);
    if (range) {
        node = range.startContainer;
        offset = range.startOffset;
    } else {
        const position = doc.caretPositionFromPoint?.(x, y);
        if (position) {
            node = position.offsetNode;
            offset = position.offset;
        }
    }
    if (!node || !container.contains(node)) return null;
    const lineElements = Array.from(container.querySelectorAll("[data-rich-line]"));
    const scopes: Element[] = lineElements.length ? lineElements : [container];
    let total = 0;
    for (let lineIndex = 0; lineIndex < scopes.length; lineIndex += 1) {
        if (lineIndex > 0) total += 1; // 行间 \n
        const walker = document.createTreeWalker(scopes[lineIndex], NodeFilter.SHOW_TEXT);
        let current: Node | null;
        while ((current = walker.nextNode())) {
            if (current.parentElement?.closest("[data-rich-prefix]")) {
                if (current === node) return total;
                continue;
            }
            if (current === node) return total + offset;
            total += current.textContent?.length || 0;
        }
        if (scopes[lineIndex] === node || scopes[lineIndex].contains(node)) return total;
    }
    return total;
}

// 格式工具栏：编辑态浮在节点顶部。行内标记无选区禁用（title 明示先选中）；
// 标题/列表/引用无选区作用光标行；清除无选区清整段——口径都在 title 明示。
function RichFormatToolbar({
    theme,
    content,
    rich,
    selection,
    onMark,
    onLine,
    onClear,
}: {
    theme: CanvasNodeContentProps["theme"];
    content: string;
    rich: TextRichFormat | undefined;
    selection: { start: number; end: number };
    batchRoot: boolean;
    onMark: (kind: RichMarkKind) => void;
    onLine: (patch: { heading?: 1 | 2 | 3; list?: "bullet" | "ordered"; quote?: boolean }) => void;
    onClear: () => void;
}) {
    const { t } = useTranslation();
    const hasSelection = selection.end > selection.start;
    const lineFormat = lineFormatAt(content, rich, selection.start);
    const markButtons: Array<{ kind: RichMarkKind; icon: React.ReactNode; label: string }> = [
        { kind: "bold", icon: <Bold className="size-3.5" />, label: t("canvas.node.richBold") },
        { kind: "italic", icon: <Italic className="size-3.5" />, label: t("canvas.node.richItalic") },
        { kind: "underline", icon: <Underline className="size-3.5" />, label: t("canvas.node.richUnderline") },
        { kind: "strike", icon: <Strikethrough className="size-3.5" />, label: t("canvas.node.richStrike") },
    ];
    const lineButtons: Array<{ patch: { heading?: 1 | 2 | 3; list?: "bullet" | "ordered"; quote?: boolean }; icon: React.ReactNode; label: string; active: boolean }> = [
        { patch: { heading: 1 }, icon: <Heading1 className="size-3.5" />, label: t("canvas.node.richHeading1"), active: lineFormat?.heading === 1 },
        { patch: { heading: 2 }, icon: <Heading2 className="size-3.5" />, label: t("canvas.node.richHeading2"), active: lineFormat?.heading === 2 },
        { patch: { heading: 3 }, icon: <Heading3 className="size-3.5" />, label: t("canvas.node.richHeading3"), active: lineFormat?.heading === 3 },
        { patch: { list: "bullet" }, icon: <List className="size-3.5" />, label: t("canvas.node.richBulletList"), active: lineFormat?.list === "bullet" },
        { patch: { list: "ordered" }, icon: <ListOrdered className="size-3.5" />, label: t("canvas.node.richOrderedList"), active: lineFormat?.list === "ordered" },
        { patch: { quote: true }, icon: <Quote className="size-3.5" />, label: t("canvas.node.richQuote"), active: Boolean(lineFormat?.quote) },
    ];
    const buttonClass = (active: boolean, disabled = false) => `grid size-7 shrink-0 place-items-center rounded-full transition ${disabled ? "cursor-not-allowed opacity-35" : "hover:bg-black/5 dark:hover:bg-white/10"} ${active ? "" : ""}`;
    const buttonStyle = (active: boolean): React.CSSProperties => ({ color: theme.toolbar.activeText, ...(active ? { background: theme.toolbar.activeBg, boxShadow: `inset 0 0 0 1px ${theme.toolbar.activeText}` } : {}) });
    return (
        <div
            data-text-rich-toolbar
            className="absolute left-1/2 top-2 z-40 flex w-max max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-0.5 overflow-x-auto rounded-full border px-1 py-0.5 shadow-[0_6px_18px_rgba(28,25,23,.12)] backdrop-blur-md"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            {markButtons.map((button) => (
                <button
                    key={button.kind}
                    type="button"
                    disabled={!hasSelection}
                    aria-label={button.label}
                    aria-pressed={isMarkActive(rich, selection.start, selection.end, button.kind)}
                    title={hasSelection ? button.label : `${button.label}（${t("canvas.node.richSelectFirst")}）`}
                    className={buttonClass(isMarkActive(rich, selection.start, selection.end, button.kind), !hasSelection)}
                    style={buttonStyle(isMarkActive(rich, selection.start, selection.end, button.kind))}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                        event.stopPropagation();
                        if (hasSelection) onMark(button.kind);
                    }}
                >
                    {button.icon}
                </button>
            ))}
            <span className="mx-0.5 h-4 w-px shrink-0" style={{ background: theme.toolbar.border }} />
            {lineButtons.map((button) => (
                <button
                    key={button.label}
                    type="button"
                    aria-label={button.label}
                    aria-pressed={button.active}
                    title={`${button.label}（${t("canvas.node.richLineScope")}）`}
                    className={buttonClass(button.active)}
                    style={buttonStyle(button.active)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                        event.stopPropagation();
                        onLine(button.patch);
                    }}
                >
                    {button.icon}
                </button>
            ))}
            <span className="mx-0.5 h-4 w-px shrink-0" style={{ background: theme.toolbar.border }} />
            <button
                type="button"
                aria-label={t("canvas.node.richClearFormat")}
                title={`${t("canvas.node.richClearFormat")}（${t("canvas.node.richClearScope")}）`}
                className={buttonClass(false)}
                style={buttonStyle(false)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                    event.stopPropagation();
                    onClear();
                }}
            >
                <Eraser className="size-3.5" />
            </button>
        </div>
    );
}
