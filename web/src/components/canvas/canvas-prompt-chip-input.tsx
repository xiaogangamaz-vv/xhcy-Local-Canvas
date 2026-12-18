import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { createPortal } from "react-dom";
import { Image } from "antd";
import { FileText, Image as ImageIcon, Music2, Pause, Play, Search, Video } from "lucide-react";

import i18n from "@/i18n";
import { canvasThemes } from "@/lib/canvas-theme";
import { isImeComposing, isPlainEnterKey } from "@/lib/keyboard-event";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { copyChipSelection, dropChip, makeChipDraggable } from "@/lib/canvas/prompt-chip-dom";
import { createPromptHistory, filterMentionCandidates, pushPromptHistory, redoPromptHistory, undoPromptHistory } from "@/lib/canvas/prompt-editor-history";
import { filterSlashCommands, matchSlashQuery, slashCommandsForMode, type SlashCommandId } from "@/lib/canvas/slash-commands";
import type { CanvasGenerationMode } from "@/types/canvas";
import { SlashMenu } from "./slash-menu";

type Props = {
    value: string;
    references: CanvasResourceReference[];
    onChange: (value: string) => void;
    onSubmit?: () => void;
    /** Slash 快捷指令（生成面板专用，与 Agent 输入框 / 选 Skill 语义不同）：选中只预填，不自动生成。 */
    slash?: { mode: CanvasGenerationMode; onApply: (id: SlashCommandId, basePrompt: string) => void };
    className?: string;
    style?: CSSProperties;
    placeholder?: string;
};

type MentionState = {
    query: string;
    rect: DOMRect | null;
};

type Token =
    | { type: "text"; value: string }
    | { type: "reference"; label: string };

// Prompt-panel contentEditable input: @ references embed thumbnail chips instead of plain label text.
// Serialization converts chips back to reference labels so the generated value matches the former textarea semantics.
export function CanvasPromptChipInput({ value, references, onChange, onSubmit, slash, className, style, placeholder }: Props) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const editorRef = useRef<HTMLDivElement>(null);
    const composingRef = useRef(false);
    // Track the last value emitted to the parent. An identical focused value is this component's own echo,
    // so skip rebuilding to preserve the caret and IME. Rebuild external changes even while focused.
    const lastEmittedRef = useRef(value);
    const [mention, setMention] = useState<MentionState | null>(null);
    const [slashState, setSlashState] = useState<MentionState | null>(null);
    const [slashIndex, setSlashIndex] = useState(0);
    const [mentionSearch, setMentionSearch] = useState("");
    const [activeIndex, setActiveIndex] = useState(0);
    const [imagePreview, setImagePreview] = useState<string | null>(null);
    const historyRef = useRef(createPromptHistory());
    const draggedChipRef = useRef<HTMLElement | null>(null);
    const savedRangeRef = useRef<Range | null>(null);

    const activeReferences = useMemo(() => references.filter((item) => item.active), [references]);
    const referenceByLabel = useMemo(() => new Map(activeReferences.map((item) => [item.label, item])), [activeReferences]);
    // Match longer labels first so a shorter label cannot split a longer one.
    const activeLabels = useMemo(() => Array.from(new Set(activeReferences.map((item) => item.label))).sort((a, b) => b.length - a.length), [activeReferences]);
    const tokens = useMemo(() => parseTokens(value, activeLabels), [value, activeLabels]);

    // @ 查询与菜单内独立搜索词同时生效（独立搜索不改提示词文本）。
    const candidates = useMemo(() => {
        if (!mention) return [];
        return filterMentionCandidates(activeReferences, [mention.query, mentionSearch], (item) => `${item.label} ${item.title} ${item.kind} ${item.text || ""}`);
    }, [mention, mentionSearch, activeReferences]);

    // Rebuild the DOM from value when unfocused, or when a focused value is an external change rather than an emitted echo.
    useEffect(() => {
        const editor = editorRef.current;
        if (!editor) return;
        if (document.activeElement === editor && value === lastEmittedRef.current) return;
        const wasFocused = document.activeElement === editor;
        editor.textContent = "";
        tokens.forEach((token) => {
            if (token.type === "text") {
                editor.append(document.createTextNode(token.value));
                return;
            }
            const reference = referenceByLabel.get(token.label);
            if (reference) editor.append(createReferenceChip(reference, theme, setImagePreview, (chip) => (draggedChipRef.current = chip)));
            else editor.append(document.createTextNode(token.label));
        });
        lastEmittedRef.current = value;
        // 外部改值（Slash 预填/AutoLink 追加芯片）重建后把光标放回末尾，不丢输入位置。
        if (wasFocused) placeCaretAtEnd(editor);
    }, [tokens, referenceByLabel, theme, value]);

    const emit = (next: string, structural = false) => {
        if (next !== lastEmittedRef.current) pushPromptHistory(historyRef.current, lastEmittedRef.current, Date.now(), structural);
        lastEmittedRef.current = next;
        onChange(next);
    };

    const syncFromEditor = (structural = false) => {
        const editor = editorRef.current;
        if (!editor) return;
        emit(serializeEditor(editor), structural);
        syncMention();
        syncSlash();
    };

    // 提示词内撤销/重做：值快照栈，恢复后强制重建 DOM（绕过 echo 跳过）并把光标放回末尾。
    const applyHistory = (direction: "undo" | "redo") => {
        const editor = editorRef.current;
        if (!editor) return false;
        const next = direction === "undo" ? undoPromptHistory(historyRef.current, lastEmittedRef.current) : redoPromptHistory(historyRef.current, lastEmittedRef.current);
        if (next === null) return false;
        lastEmittedRef.current = "\u0000history";
        onChange(next);
        requestAnimationFrame(() => {
            editor.focus();
            placeCaretAtEnd(editor);
        });
        return true;
    };

    const syncMention = () => {
        const text = textBeforeCaret();
        const match = /@([^\s@]*)$/.exec(text);
        if (!match || !activeReferences.length) {
            closeMention();
            return;
        }
        const selection = window.getSelection();
        if (selection?.rangeCount) savedRangeRef.current = selection.getRangeAt(0).cloneRange();
        setMention({ query: match[1] || "", rect: caretRect() });
        setActiveIndex(0);
    };

    const closeMention = () => {
        setMention(null);
        setMentionSearch("");
        setActiveIndex(0);
    };

    const slashCommands = slash && slashState ? filterSlashCommands(slashState.query, slash.mode) : [];

    const syncSlash = () => {
        if (!slash || !slashCommandsForMode(slash.mode).length) return;
        const query = matchSlashQuery(textBeforeCaret());
        if (query === null) {
            setSlashState(null);
            return;
        }
        setSlashState({ query, rect: caretRect() });
        setSlashIndex(0);
    };

    const applySlash = (id: SlashCommandId) => {
        const editor = editorRef.current;
        if (!editor || !slash) return;
        removeActiveTrigger(/(?:^|[\s\n])\/([^\s/]*)$/, 1);
        const base = serializeEditor(editor);
        setSlashState(null);
        emit(base, true);
        slash.onApply(id, base);
    };

    const insertReference = (reference: CanvasResourceReference) => {
        const editor = editorRef.current;
        if (!editor) return;
        // 从菜单独立搜索框点选时焦点不在编辑器：先恢复打开菜单时保存的光标。
        if (document.activeElement !== editor && savedRangeRef.current) {
            editor.focus();
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(savedRangeRef.current);
        }
        removeActiveMention();
        const chip = createReferenceChip(reference, theme, setImagePreview, (element) => (draggedChipRef.current = element));
        const space = document.createTextNode(" ");
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (range) {
            range.insertNode(space);
            range.insertNode(chip);
            range.setStartAfter(space);
            range.collapse(true);
            selection?.removeAllRanges();
            selection?.addRange(range);
        } else {
            editor.append(chip, space);
            placeCaretAtEnd(editor);
        }
        closeMention();
        emit(serializeEditor(editor), true);
    };

    const showPlaceholder = !value.trim();

    return (
        <div className="relative w-full">
            {showPlaceholder && placeholder ? (
                <div className="pointer-events-none absolute left-3 top-2 text-sm leading-5" style={{ color: theme.node.placeholder }}>
                    {placeholder}
                </div>
            ) : null}
            <div
                ref={editorRef}
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-multiline="true"
                className={`${className || ""} overflow-y-auto whitespace-pre-wrap break-words outline-none`}
                style={{ ...style, cursor: "text" }}
                onInput={() => {
                    if (!composingRef.current) syncFromEditor();
                }}
                onCompositionStart={() => {
                    composingRef.current = true;
                }}
                onCompositionEnd={() => {
                    composingRef.current = false;
                    syncFromEditor();
                }}
                onCopy={(event) => copyChipSelection(event, (chip) => chip.dataset.refLabel ?? null, false)}
                onCut={(event) => {
                    if (copyChipSelection(event, (chip) => chip.dataset.refLabel ?? null, true)) requestAnimationFrame(() => syncFromEditor(true));
                }}
                onDragOver={(event) => {
                    if (draggedChipRef.current) event.preventDefault();
                }}
                onDrop={(event) => {
                    const editor = editorRef.current;
                    if (!editor || !draggedChipRef.current) return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (dropChip(editor, draggedChipRef.current, event, "[data-ref-label]")) syncFromEditor(true);
                    draggedChipRef.current = null;
                }}
                onDragEnd={() => (draggedChipRef.current = null)}
                onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
                    event.stopPropagation();
                    if (isImeComposing(event)) return;
                    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "z") {
                        event.preventDefault();
                        applyHistory(event.shiftKey ? "redo" : "undo");
                        return;
                    }
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
                        event.preventDefault();
                        applyHistory("redo");
                        return;
                    }
                    if (slashState && slashCommands.length) {
                        if (event.key === "ArrowDown") {
                            event.preventDefault();
                            setSlashIndex((index) => (index + 1) % slashCommands.length);
                            return;
                        }
                        if (event.key === "ArrowUp") {
                            event.preventDefault();
                            setSlashIndex((index) => (index - 1 + slashCommands.length) % slashCommands.length);
                            return;
                        }
                        if (event.key === "Enter") {
                            event.preventDefault();
                            applySlash(slashCommands[Math.min(slashIndex, slashCommands.length - 1)].id);
                            return;
                        }
                        if (event.key === "Escape") {
                            event.preventDefault();
                            setSlashState(null);
                            return;
                        }
                    }
                    if (mention && candidates.length) {
                        if (event.key === "ArrowDown") {
                            event.preventDefault();
                            setActiveIndex((index) => (index + 1) % candidates.length);
                            return;
                        }
                        if (event.key === "ArrowUp") {
                            event.preventDefault();
                            setActiveIndex((index) => (index - 1 + candidates.length) % candidates.length);
                            return;
                        }
                        if (event.key === "Enter") {
                            event.preventDefault();
                            insertReference(candidates[Math.min(activeIndex, candidates.length - 1)]);
                            return;
                        }
                        if (event.key === "Escape") {
                            event.preventDefault();
                            closeMention();
                            return;
                        }
                    }
                    if ((event.key === "Backspace" || event.key === "Delete") && deleteAdjacentReference(event.key)) {
                        event.preventDefault();
                        requestAnimationFrame(() => syncFromEditor(true));
                        return;
                    }
                    if (isPlainEnterKey(event) && onSubmit) {
                        event.preventDefault();
                        onSubmit();
                        return;
                    }
                    requestAnimationFrame(() => {
                        syncMention();
                        syncSlash();
                    });
                }}
                onBlur={(event) => {
                    // 焦点移到菜单独立搜索框时不关菜单。
                    if ((event.relatedTarget as HTMLElement | null)?.closest("[data-canvas-resource-mention-menu],[data-canvas-slash-menu]")) return;
                    window.setTimeout(() => {
                        closeMention();
                        setSlashState(null);
                    }, 120);
                }}
            />
            {mention ? (
                <MentionMenu rect={mention.rect} references={candidates} activeIndex={Math.min(activeIndex, Math.max(0, candidates.length - 1))} theme={theme} search={mentionSearch} onSearchChange={(value) => (setMentionSearch(value), setActiveIndex(0))} onSearchKeyDown={(key) => { if (key === "ArrowDown") setActiveIndex((index) => (candidates.length ? (index + 1) % candidates.length : 0)); else if (key === "ArrowUp") setActiveIndex((index) => (candidates.length ? (index - 1 + candidates.length) % candidates.length : 0)); else if (key === "Enter" && candidates.length) insertReference(candidates[Math.min(activeIndex, candidates.length - 1)]); else if (key === "Escape") closeMention(); }} onSelect={insertReference} />
            ) : null}
            {slashState ? <SlashMenu commands={slashCommands} activeIndex={Math.min(slashIndex, Math.max(0, slashCommands.length - 1))} theme={theme} rect={slashState.rect} onSelect={applySlash} /> : null}
            {imagePreview ? <Image src={imagePreview} alt={i18n.t("canvas.composer.imagePreview")} style={{ display: "none" }} preview={{ visible: true, src: imagePreview, onVisibleChange: (visible) => !visible && setImagePreview(null) }} /> : null}
        </div>
    );
}

function MentionMenu({ rect, references, activeIndex, theme, search, onSearchChange, onSearchKeyDown, onSelect }: { rect: DOMRect | null; references: CanvasResourceReference[]; activeIndex: number; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; search: string; onSearchChange: (value: string) => void; onSearchKeyDown: (key: string) => void; onSelect: (reference: CanvasResourceReference) => void }) {
    const selectedRef = useRef(false);
    const activeItemRef = useRef<HTMLButtonElement | null>(null);

    useEffect(() => {
        activeItemRef.current?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, references]);

    const selectReference = (reference: CanvasResourceReference) => {
        if (selectedRef.current) return;
        selectedRef.current = true;
        onSelect(reference);
    };

    const stopCanvasInteraction = (event: PointerEvent | MouseEvent) => event.stopPropagation();

    const menuWidth = 256;
    const maxMenuHeight = 224;
    const gap = 6;
    const anchor = rect || new DOMRect(16, 16, 0, 0);
    const left = clamp(anchor.left, 8, window.innerWidth - menuWidth - 8);
    const showAbove = anchor.bottom + gap + maxMenuHeight > window.innerHeight && anchor.top - gap - maxMenuHeight >= 0;
    const top = showAbove ? anchor.top - gap - maxMenuHeight : anchor.bottom + gap;

    return createPortal(
        <div
            data-canvas-resource-mention-menu="true"
            className="fixed z-[1100] max-h-56 w-64 overflow-y-auto rounded-xl border p-1 shadow-2xl backdrop-blur-md"
            style={{ left, top, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={stopCanvasInteraction}
            onMouseDown={stopCanvasInteraction}
            onClick={(event) => event.stopPropagation()}
        >
            <div className="flex items-center gap-1.5 px-2 py-1.5">
                <Search className="size-3.5 shrink-0 opacity-50" />
                <input
                    value={search}
                    placeholder={i18n.t("canvas.composer.mentionSearch")}
                    aria-label={i18n.t("canvas.composer.mentionSearch")}
                    className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                    onChange={(event) => onSearchChange(event.target.value)}
                    onKeyDown={(event) => {
                        event.stopPropagation();
                        if (["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)) {
                            event.preventDefault();
                            onSearchKeyDown(event.key);
                        }
                    }}
                />
            </div>
            {!references.length ? <div className="px-2 py-2 text-xs opacity-55">{i18n.t("canvas.composer.mentionNoMatch")}</div> : null}
            {references.map((reference, index) => (
                <button
                    key={reference.id}
                    ref={index === activeIndex ? activeItemRef : undefined}
                    type="button"
                    className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition"
                    style={{ background: index === activeIndex ? theme.toolbar.activeBg : "transparent", color: index === activeIndex ? theme.toolbar.activeText : theme.node.text }}
                    onPointerDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        selectReference(reference);
                    }}
                    onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        selectReference(reference);
                    }}
                >
                    <ReferencePreview reference={reference} />
                    {reference.kind === "audio" && reference.previewUrl ? <AudioAuditionButton src={reference.previewUrl} /> : null}
                    <span className="min-w-0 flex-1">
                        <span className="block font-medium">{reference.label}</span>
                        <span className="block truncate opacity-65">{reference.text || reference.title}</span>
                    </span>
                </button>
            ))}
        </div>,
        document.body,
    );
}

function ReferencePreview({ reference }: { reference: CanvasResourceReference }) {
    if (reference.kind === "image" && reference.previewUrl) return <img src={reference.previewUrl} alt="" className="size-9 rounded-md object-cover" />;
    if (reference.kind === "video" && reference.previewUrl) return <video src={reference.previewUrl} className="size-9 rounded-md bg-black object-cover" muted preload="metadata" />;
    const Icon = reference.kind === "audio" ? Music2 : reference.kind === "video" ? Video : reference.kind === "image" ? ImageIcon : FileText;
    return (
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-black/10">
            <Icon className="size-4" />
        </span>
    );
}

function createReferenceChip(reference: CanvasResourceReference, theme: (typeof canvasThemes)[keyof typeof canvasThemes], onImagePreview: (url: string) => void, onDragStart: (chip: HTMLElement) => void) {
    const wrapper = document.createElement("span");
    wrapper.contentEditable = "false";
    wrapper.dataset.refLabel = reference.label;
    if (reference.kind === "image" && reference.previewUrl) {
        const image = document.createElement("img");
        image.src = reference.previewUrl;
        image.alt = reference.title;
        image.className = "size-6 rounded object-cover";
        wrapper.className = "mx-px inline-flex size-6 items-center justify-center overflow-hidden rounded align-middle";
        wrapper.appendChild(image);
        wrapper.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            onImagePreview(reference.previewUrl || "");
        });
    } else {
        wrapper.className = "mx-px inline-flex h-6 max-w-40 items-center justify-center overflow-hidden rounded-md border px-1 text-xs leading-none align-middle";
        Object.assign(wrapper.style, { background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text } as CSSProperties);
        wrapper.title = reference.text || reference.title;
        const text = document.createElement("span");
        text.className = "block truncate";
        text.textContent = reference.kind === "text" ? reference.text || reference.title : reference.label;
        wrapper.appendChild(text);
    }
    wrapper.title = wrapper.title || reference.label;
    makeChipDraggable(wrapper, reference.label, onDragStart);
    return wrapper;
}

/** 提及列表音频试听：点播放/暂停，不触发选中提及。 */
export function AudioAuditionButton({ src }: { src: string }) {
    const [playing, setPlaying] = useState(false);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    useEffect(() => () => audioRef.current?.pause(), []);
    return (
        <span
            role="button"
            aria-label={i18n.t(playing ? "canvas.composer.audioPause" : "canvas.composer.audioAudition")}
            title={i18n.t(playing ? "canvas.composer.audioPause" : "canvas.composer.audioAudition")}
            className="grid size-6 shrink-0 place-items-center rounded-full bg-black/10 transition hover:bg-black/20"
            onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (!audioRef.current) {
                    audioRef.current = new Audio(src);
                    audioRef.current.onended = () => setPlaying(false);
                }
                if (playing) {
                    audioRef.current.pause();
                    setPlaying(false);
                } else {
                    void audioRef.current.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
                }
            }}
            onClick={(event) => event.stopPropagation()}
        >
            {playing ? <Pause className="size-3" /> : <Play className="size-3" />}
        </span>
    );
}

function serializeEditor(editor: HTMLElement) {
    return serializeNodes(editor.childNodes).replace(/﻿/g, "");
}

function serializeNodes(nodes: NodeListOf<ChildNode>) {
    let result = "";
    nodes.forEach((node) => {
        if (node.nodeType === Node.TEXT_NODE) result += node.textContent || "";
        if (!(node instanceof HTMLElement)) return;
        const label = node.dataset.refLabel;
        if (label) result += label;
        else if (node.tagName === "BR") result += "\n";
        else result += serializeNodes(node.childNodes);
    });
    return result;
}

function removeActiveMention() {
    removeActiveTrigger(/@([^\s@]*)$/, 1);
}

/** 删除光标前的触发文本（@查询 或 /查询）：prefixChars 是触发符本身占的字符数。 */
function removeActiveTrigger(pattern: RegExp, prefixChars: number) {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    const text = textBeforeCaret();
    const match = pattern.exec(text);
    if (!match) return;
    range.setStart(range.startContainer, Math.max(0, range.startOffset - (match[1] || "").length - prefixChars));
    range.deleteContents();
}

// Chips are atomic contentEditable="false" blocks and are removed as a unit with adjacent Backspace/Delete presses.
function deleteAdjacentReference(key: string) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    const target = adjacentReferenceNode(range, key);
    if (!target) return false;
    const nextCaretNode = document.createTextNode("");
    target.replaceWith(nextCaretNode);
    range.setStart(nextCaretNode, 0);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
}

function adjacentReferenceNode(range: Range, key: string) {
    const container = range.startContainer;
    const offset = range.startOffset;
    const previous = key === "Backspace";
    if (container.nodeType === Node.TEXT_NODE) {
        const text = container.textContent || "";
        if ((previous && offset > 0) || (!previous && offset < text.length)) return null;
        return findReferenceSibling(container, previous);
    }
    const children = Array.from(container.childNodes);
    return findReferenceSibling(children[previous ? offset - 1 : offset] || container, previous, true);
}

function findReferenceSibling(node: Node, previous: boolean, includeSelf = false): HTMLElement | null {
    let current: Node | null = includeSelf ? node : previous ? node.previousSibling : node.nextSibling;
    while (current && current.nodeType === Node.TEXT_NODE && !(current.textContent || "").trim()) current = previous ? current.previousSibling : current.nextSibling;
    return current instanceof HTMLElement && current.dataset.refLabel ? current : null;
}

function textBeforeCaret() {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return "";
    const range = selection.getRangeAt(0).cloneRange();
    const editor = closestEditor(range.startContainer);
    if (!editor) return "";
    range.setStart(editor, 0);
    return range.toString();
}

function caretRect(): DOMRect | null {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return null;
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    if (rect.width || rect.height || rect.left || rect.top) return rect;
    // Empty lines and editors produce a zero-sized range, so fall back to the editor bounds.
    const editor = closestEditor(range.startContainer);
    return editor ? editor.getBoundingClientRect() : null;
}

function closestEditor(node: Node) {
    const element = node instanceof Element ? node : node.parentElement;
    return element?.closest("[contenteditable='true']") || null;
}

function placeCaretAtEnd(element: HTMLElement) {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
}

// Split value into text fragments and matching active labels, which are already sorted by descending length.
function parseTokens(value: string, labels: string[]): Token[] {
    if (!labels.length) return value ? [{ type: "text", value }] : [];
    const escaped = labels.map(escapeRegExp).join("|");
    const pattern = new RegExp(`(${escaped})`, "g");
    const tokens: Token[] = [];
    let lastIndex = 0;
    for (const match of value.matchAll(pattern)) {
        if (match.index === undefined) continue;
        if (match.index > lastIndex) tokens.push({ type: "text", value: value.slice(lastIndex, match.index) });
        tokens.push({ type: "reference", label: match[0] });
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < value.length) tokens.push({ type: "text", value: value.slice(lastIndex) });
    return tokens;
}

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clamp(value: number, min: number, max: number) {
    if (max < min) return min;
    return Math.min(Math.max(value, min), max);
}
