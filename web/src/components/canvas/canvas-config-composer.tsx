import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { Dropdown, Image } from "antd";
import { ChevronDown, FileText, Group, Image as ImageIcon, Languages, LoaderCircle, Music2, Search, Sparkles, Video, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { canvasThemes } from "@/lib/canvas-theme";
import { sanitizeDirectorSelections, type DirectorSelection } from "@/lib/canvas/director-presets";
import { sanitizeReferenceOrder, sanitizeReferenceRoles, type ReferenceRole } from "@/lib/canvas/reference-roles";
import { CONFIG_REFERENCE_PATTERN } from "@/lib/canvas/reference-usage";
import { useThemeStore } from "@/stores/use-theme-store";
import type { NodeGenerationInput } from "./canvas-node-generation";
import { CanvasNodeReferenceBar, type CanvasReferenceAnnotation } from "./canvas-node-reference-bar";
import type { ReferenceAddPayload } from "@/lib/canvas/reference-sources";
import { AudioAuditionButton } from "./canvas-prompt-chip-input";
import { copyChipSelection, dropChip, makeChipDraggable } from "@/lib/canvas/prompt-chip-dom";
import { createPromptHistory, filterMentionCandidates, pushPromptHistory, redoPromptHistory, undoPromptHistory } from "@/lib/canvas/prompt-editor-history";
import { DirectorPicker } from "./director-picker";
import { CanvasPromptLibrary } from "./canvas-prompt-library";
import { CanvasColorPresetsPopover } from "./canvas-color-presets-popover";
import { ConfigGenerateButton, ConfigModelControls, buildConfigNodeConfig } from "./canvas-config-node-panel";
import { GenerationConfigHint } from "./generation-config-hint";
import { usePromptAssist } from "./use-prompt-assist";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { clampGenerationCount, generationCountMax } from "@/lib/canvas/generation-count";
import { AutoLinkBar, useAutoLink } from "./use-autolink";
import { SlashMenu } from "./slash-menu";
import { applySlashCommand, filterSlashCommands, matchSlashQuery, slashCommandsForMode, type SlashCommandId } from "@/lib/canvas/slash-commands";
import type { CanvasNodeMetadata } from "@/types/canvas";
import type { CanvasConnection, CanvasGenerationMode, CanvasNodeData } from "@/types/canvas";

type CanvasConfigComposerProps = {
    nodeId: string;
    nodes: CanvasNodeData[];
    connections?: CanvasConnection[];
    value: string;
    inputs: NodeGenerationInput[];
    connectedNodes?: CanvasNodeData[];
    onChange: (value: string) => void;
    onClose: () => void;
    onDisconnectReference?: (fromNodeId: string, toNodeId: string) => void;
    onStartReferenceSelection?: (nodeId: string) => void;
    onAddReference?: (payload: ReferenceAddPayload) => void;
    /** 配置节点的导演风格勾选（原始 metadata 值，组件内消毒后展示）；与 onDirectorSelectionsChange 成对传入才渲染选择器区块。 */
    directorSelections?: DirectorSelection[];
    onDirectorSelectionsChange?: (selections: DirectorSelection[]) => void;
    /** 配置节点的自建配色/调色分级（与导演勾选同路拼后缀）；回调成对传入才渲染配色编辑区。 */
    stylePalette?: string[];
    styleGrading?: string;
    onStylePaletteChange?: (palette: string[]) => void;
    onStyleGradingChange?: (gradingId: string | undefined) => void;
    /** 配置节点的参考图角色标注与顺序（原始 metadata 值，组件内消毒后传给参考条）；两个回调成对传入才启用参考条上的标注编辑。 */
    referenceRoles?: Record<string, ReferenceRole>;
    referenceOrder?: string[];
    onReferenceRolesChange?: (roles: Record<string, ReferenceRole>) => void;
    onReferenceOrderChange?: (order: string[]) => void;
    /** 配置节点当前生成模式（参考条未用置灰判定）；缺省时参考条不做模式排除。 */
    mode?: CanvasGenerationMode;
    /** 双击参考条目定位源节点。 */
    onFocusNode?: (nodeId: string) => void;
    /** AutoLink 智能引用：真建连线并返回 @[node:id] token；移除走断线。 */
    onAutoLinkReference?: (nodeId: string, sourceNodeId: string) => string | null;
    onAutoLinkRemove?: (nodeId: string, sourceNodeId: string) => void;
    /** Slash 指令预填的参数补丁（画幅等）写回配置节点。 */
    onSlashConfigPatch?: (patch: Partial<CanvasNodeMetadata>) => void;
    /** 配置节点本体 + 生成接线（批2 CF14/CF15）：宿主传入才渲染工具行优化/翻译与底行
        模型胶囊/数量/白色生成钮，与普通节点提示词面板同构；未接线不渲染假入口。 */
    node?: CanvasNodeData;
    isRunning?: boolean;
    canGenerate?: boolean;
    onConfigChange?: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onGenerate?: (nodeId: string) => void;
    onStop?: (nodeId: string) => void;
};

type Token =
    | { type: "text"; value: string }
    | { type: "reference"; nodeId: string };

type MentionState = {
    query: string;
};

// @ 引用正则的唯一定义在 lib/canvas/reference-usage（生成侧与未用判定共用同一份），这里只转发保持旧入口。
export { CONFIG_REFERENCE_PATTERN };

export function CanvasConfigComposer({ nodeId, nodes, connections = [], value, inputs, connectedNodes = [], onChange, onClose, onDisconnectReference, onStartReferenceSelection, onAddReference, directorSelections, onDirectorSelectionsChange, stylePalette, styleGrading, onStylePaletteChange, onStyleGradingChange, referenceRoles, referenceOrder, onReferenceRolesChange, onReferenceOrderChange, mode, onFocusNode, onAutoLinkReference, onAutoLinkRemove, onSlashConfigPatch, node, isRunning = false, canGenerate = false, onConfigChange, onGenerate, onStop }: CanvasConfigComposerProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const editorRef = useRef<HTMLDivElement>(null);
    const composingRef = useRef(false);
    const [mention, setMention] = useState<MentionState | null>(null);
    const [slashState, setSlashState] = useState<MentionState | null>(null);
    const [slashIndex, setSlashIndex] = useState(0);
    const [mentionSearch, setMentionSearch] = useState("");
    const [activeIndex, setActiveIndex] = useState(0);
    const [imagePreview, setImagePreview] = useState<string | null>(null);
    const historyRef = useRef(createPromptHistory());
    const lastEmittedRef = useRef(value);
    const forceRebuildRef = useRef(false);
    const draggedChipRef = useRef<HTMLElement | null>(null);
    const [editorHeight, setEditorHeight] = useState(112);
    const savedRangeRef = useRef<Range | null>(null);
    const tokens = useMemo(() => parseComposerTokens(value), [value]);
    const cleanDirectorSelections = useMemo(() => sanitizeDirectorSelections(directorSelections), [directorSelections]);
    // 参考图标注的消毒口径与生成侧一致：只认当前输入里真实存在的资源节点（组展开到子节点）。
    const referenceAnnotation = useMemo<CanvasReferenceAnnotation | undefined>(() => {
        if (!onReferenceRolesChange || !onReferenceOrderChange) return undefined;
        const validIds = new Set(inputs.flatMap((input) => (input.type === "group" ? input.children.map((child) => child.nodeId) : [input.nodeId])));
        return {
            ownerId: nodeId,
            roles: sanitizeReferenceRoles(referenceRoles, validIds),
            order: sanitizeReferenceOrder(referenceOrder, validIds),
            onRolesChange: onReferenceRolesChange,
            onOrderChange: onReferenceOrderChange,
        };
    }, [inputs, nodeId, onReferenceOrderChange, onReferenceRolesChange, referenceOrder, referenceRoles]);
    const referenceById = useMemo(() => new Map(inputs.map((input) => [input.nodeId, input])), [inputs]);
    const candidates = useMemo(() => {
        if (!mention) return [];
        return filterMentionCandidates(inputs, [mention.query || "", mentionSearch], (input) => `${resourceLabel(input, inputs)} ${input.title} ${input.type === "group" ? "" : input.text || ""}`);
    }, [inputs, mention, mentionSearch]);

    useEffect(() => {
        if (document.activeElement === editorRef.current && !forceRebuildRef.current) return;
        const wasFocused = document.activeElement === editorRef.current;
        forceRebuildRef.current = false;
        const editor = editorRef.current;
        if (!editor) return;
        editor.textContent = "";
        tokens.forEach((token) => {
            if (token.type === "text") {
                editor.append(document.createTextNode(token.value));
                return;
            }
            const input = referenceById.get(token.nodeId);
            if (input) editor.append(createReferenceChip(input, inputs, theme, setImagePreview, (chip) => (draggedChipRef.current = chip)));
        });
        if (wasFocused) placeCaretAtEnd(editor);
    }, [inputs, referenceById, theme, tokens]);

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

    const slashMode = mode || "image";
    const slashCommands = slashState ? filterSlashCommands(slashState.query, slashMode) : [];
    const syncSlash = () => {
        if (!slashCommandsForMode(slashMode).length) return;
        const query = matchSlashQuery(textBeforeCaret());
        if (query === null) {
            setSlashState(null);
            return;
        }
        setSlashState({ query });
        setSlashIndex(0);
    };
    const applySlash = (id: SlashCommandId) => {
        const editor = editorRef.current;
        if (!editor) return;
        removeActiveTrigger(/(?:^|[\s\n])\/([^\s/]*)$/, 1);
        const base = serializeEditor(editor);
        setSlashState(null);
        const result = applySlashCommand(id, base, i18n.language.toLowerCase().startsWith("en") ? "en" : "zh");
        forceRebuildRef.current = true;
        emit(result.prompt, true);
        if (Object.keys(result.configPatch).length) onSlashConfigPatch?.(result.configPatch);
    };

    // AutoLink 智能引用：与节点面板同口径，token 为 composer 的 @[node:id] 芯片。
    const autoLink = useAutoLink({
        nodeId,
        prompt: value,
        nodes,
        linkedIds: useMemo(() => new Set(inputs.flatMap((input) => (input.type === "group" ? input.children.map((child) => child.nodeId) : [input.nodeId]))), [inputs]),
        onLink: onAutoLinkReference ? (sourceNodeId) => onAutoLinkReference(nodeId, sourceNodeId) : undefined,
        onUnlink: onAutoLinkRemove ? (sourceNodeId) => onAutoLinkRemove(nodeId, sourceNodeId) : undefined,
        appendPrompt: (next) => {
            forceRebuildRef.current = true;
            emit(next, true);
        },
    });
    const applyHistory = (direction: "undo" | "redo") => {
        const editor = editorRef.current;
        if (!editor) return;
        const next = direction === "undo" ? undoPromptHistory(historyRef.current, lastEmittedRef.current) : redoPromptHistory(historyRef.current, lastEmittedRef.current);
        if (next === null) return;
        lastEmittedRef.current = next;
        forceRebuildRef.current = true;
        onChange(next);
        requestAnimationFrame(() => {
            editor.focus();
            placeCaretAtEnd(editor);
        });
    };

    const syncMention = () => {
        const text = textBeforeCaret();
        const match = /@([^\s@]*)$/.exec(text);
        if (!match || !inputs.length) {
            closeMention();
            return;
        }
        const selection = window.getSelection();
        if (selection?.rangeCount) savedRangeRef.current = selection.getRangeAt(0).cloneRange();
        setMention({ query: match[1] || "" });
        setActiveIndex(0);
    };

    const closeMention = () => {
        setMention(null);
        setMentionSearch("");
        setActiveIndex(0);
    };

    const insertReference = (input: NodeGenerationInput) => {
        const editor = editorRef.current;
        if (!editor) return;
        if (document.activeElement !== editor && savedRangeRef.current) {
            editor.focus();
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(savedRangeRef.current);
        }
        removeActiveMention();
        const chip = createReferenceChip(input, inputs, theme, setImagePreview, (element) => (draggedChipRef.current = element));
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

    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const effectiveMode = mode || "image";
    const nodeConfig = node ? buildConfigNodeConfig(globalConfig, node, effectiveMode) : null;
    const { assistAction, runPromptAssist } = usePromptAssist({ node: node ?? { id: nodeId, type: "config", title: "", position: { x: 0, y: 0 }, width: 0, height: 0 }, mode: effectiveMode, prompt: value, onApply: onChange });
    const currentCount = node ? clampGenerationCount(effectiveMode === "text" ? node.metadata?.textCount || 1 : node.metadata?.count || Number(nodeConfig?.count) || 1, effectiveMode) : 1;
    const toolButtonClass = "grid size-9 shrink-0 place-items-center rounded-xl transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40";
    const toolButtonStyle = { background: theme.node.fill, color: theme.node.text } as const;

    const stopCanvasInteraction = (event: PointerEvent | MouseEvent) => event.stopPropagation();

    return (
        <div
            data-canvas-no-zoom
            className="rounded-[20px] border p-3.5 shadow-2xl backdrop-blur"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={stopCanvasInteraction}
            onPointerDown={stopCanvasInteraction}
            onWheel={(event) => event.stopPropagation()}
        >
            {/* 工具行（批2 CF14，与提示词面板同序同形：工具行/参考条/提示词/底行）：
                提示词库/优化/翻译/色彩预设（生图模式）+ 右端关闭；无节点标题行（CF11）。 */}
            <div className="mb-1 flex items-center gap-1.5">
                <CanvasPromptLibrary onSelect={onChange} />
                {node && effectiveMode !== "audio" ? (
                    <>
                        <button type="button" className={toolButtonClass} style={toolButtonStyle} disabled={!value.trim() || Boolean(assistAction)} title={!value.trim() ? t("canvas.promptPanel.assistEmpty") : t("canvas.promptPanel.optimizeTitle")} aria-label={t("canvas.promptPanel.optimize")} onMouseDown={(event) => event.stopPropagation()} onClick={() => void runPromptAssist("optimize")}>
                            {assistAction === "optimize" ? <LoaderCircle className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                        </button>
                        <button type="button" className={toolButtonClass} style={toolButtonStyle} disabled={!value.trim() || Boolean(assistAction)} title={!value.trim() ? t("canvas.promptPanel.assistEmpty") : t("canvas.promptPanel.translateTitle")} aria-label={t("canvas.promptPanel.translate")} onMouseDown={(event) => event.stopPropagation()} onClick={() => void runPromptAssist("translate")}>
                            {assistAction === "translate" ? <LoaderCircle className="size-4 animate-spin" /> : <Languages className="size-4" />}
                        </button>
                    </>
                ) : null}
                {effectiveMode === "image" ? <CanvasColorPresetsPopover prompt={value} onApply={onChange} /> : null}
                <span className="flex-1" />
                <button type="button" className={toolButtonClass} style={toolButtonStyle} title={t("common.close", { defaultValue: "关闭" })} aria-label={t("common.close", { defaultValue: "关闭" })} onMouseDown={(event) => event.stopPropagation()} onClick={onClose}>
                    <X className="size-4" />
                </button>
            </div>
            <CanvasNodeReferenceBar nodeId={nodeId} nodes={nodes} connections={connections} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={onStartReferenceSelection} onAddReference={onAddReference} annotation={referenceAnnotation} mode={mode} mentionText={value} onFocusNode={onFocusNode} />
            <div className="relative rounded-xl">
                {!value.trim() ? <div className="pointer-events-none absolute left-3 top-2 text-sm leading-7" style={{ color: theme.node.placeholder }}>{t("canvas.composer.placeholder")}</div> : null}
                <div
                    ref={editorRef}
                    contentEditable
                    suppressContentEditableWarning
                    className="thin-scrollbar w-full overflow-y-auto overscroll-contain whitespace-pre-wrap break-words px-3 py-2 text-sm leading-7 outline-none"
                    style={{ color: theme.node.text, height: editorHeight }}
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
                    onCopy={(event) => copyChipSelection(event, (chip) => (chip.dataset.referenceNodeId ? `@[node:${chip.dataset.referenceNodeId}]` : null), false)}
                    onCut={(event) => {
                        if (copyChipSelection(event, (chip) => (chip.dataset.referenceNodeId ? `@[node:${chip.dataset.referenceNodeId}]` : null), true)) requestAnimationFrame(() => syncFromEditor(true));
                    }}
                    onDragOver={(event) => {
                        if (draggedChipRef.current) event.preventDefault();
                    }}
                    onDrop={(event) => {
                        const editor = editorRef.current;
                        if (!editor || !draggedChipRef.current) return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (dropChip(editor, draggedChipRef.current, event, "[data-reference-node-id]")) syncFromEditor(true);
                        draggedChipRef.current = null;
                    }}
                    onDragEnd={() => (draggedChipRef.current = null)}
                    onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
                        event.stopPropagation();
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
                        requestAnimationFrame(() => {
                            syncMention();
                            syncSlash();
                        });
                    }}
                    onBlur={(event) => {
                        if ((event.relatedTarget as HTMLElement | null)?.closest("[data-canvas-composer-mention-menu],[data-canvas-slash-menu]")) return;
                        window.setTimeout(() => {
                            closeMention();
                            setSlashState(null);
                        }, 120);
                    }}
                />
                {slashState ? <SlashMenu commands={slashCommands} activeIndex={Math.min(slashIndex, Math.max(0, slashCommands.length - 1))} theme={theme} onSelect={applySlash} /> : null}
                {mention ? <MentionMenu inputs={candidates} allInputs={inputs} activeIndex={Math.min(activeIndex, Math.max(0, candidates.length - 1))} theme={theme} search={mentionSearch} onSearchChange={(value) => (setMentionSearch(value), setActiveIndex(0))} onSearchKeyDown={(key) => { if (key === "ArrowDown") setActiveIndex((index) => (candidates.length ? (index + 1) % candidates.length : 0)); else if (key === "ArrowUp") setActiveIndex((index) => (candidates.length ? (index - 1 + candidates.length) % candidates.length : 0)); else if (key === "Enter" && candidates.length) insertReference(candidates[Math.min(activeIndex, candidates.length - 1)]); else if (key === "Escape") closeMention(); }} onSelect={insertReference} /> : null}
            </div>
            {onAutoLinkReference ? <AutoLinkBar autoLink={autoLink} theme={theme} /> : null}
            <div
                role="separator"
                aria-label={t("canvas.promptPanel.resizeEditor")}
                title={t("canvas.promptPanel.resizeEditor")}
                data-composer-resize-handle="true"
                className="mx-auto mt-0.5 h-2 w-16 cursor-ns-resize rounded-full opacity-35 transition hover:opacity-80"
                style={{ background: theme.toolbar.border }}
                onPointerDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const startY = event.clientY;
                    const startHeight = editorHeight;
                    const controller = new AbortController();
                    const move = (moveEvent: { clientY: number }) => setEditorHeight(Math.min(560, Math.max(72, startHeight + moveEvent.clientY - startY)));
                    const stop = () => controller.abort();
                    document.addEventListener("pointermove", move, { signal: controller.signal });
                    document.addEventListener("pointerup", stop, { signal: controller.signal });
                    document.addEventListener("pointercancel", stop, { signal: controller.signal });
                }}
            />
            {node && nodeConfig && onConfigChange && onGenerate && onStop ? (
                <>
                    <GenerationConfigHint config={nodeConfig} className="mt-2" />
                    {/* 底行（批2 CF15）：左模型胶囊+参数、右数量+白色生成钮（无价格），与提示词面板同构。 */}
                    <div className="mt-2.5 flex min-w-0 items-center justify-between gap-2">
                        <ConfigModelControls node={node} config={nodeConfig} mode={effectiveMode} onConfigChange={onConfigChange} compact />
                        <div className="flex shrink-0 items-center gap-2">
                            <Dropdown
                                trigger={["click"]}
                                menu={{
                                    items: Array.from({ length: generationCountMax(effectiveMode) }, (_, index) => index + 1).map((count) => ({
                                        key: String(count),
                                        label: `${count}x`,
                                        onClick: () => onConfigChange(node.id, effectiveMode === "text" ? { textCount: count } : { count }),
                                    })),
                                    selectedKeys: [String(currentCount)],
                                }}
                            >
                                <button type="button" className="flex h-10 items-center gap-0.5 rounded-full px-2.5 text-[13px] font-semibold transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.text }} title={t("canvas.videoParams.count")} aria-label={t("canvas.videoParams.count")} onMouseDown={(event) => event.stopPropagation()}>
                                    {currentCount}x
                                    <ChevronDown className="size-3.5 opacity-60" />
                                </button>
                            </Dropdown>
                            <ConfigGenerateButton isRunning={isRunning} disabled={!isRunning && !canGenerate} onClick={() => (isRunning ? onStop(node.id) : isAiConfigReady(nodeConfig, nodeConfig.model) ? onGenerate(node.id) : openConfigDialog(true))} />
                        </div>
                    </div>
                </>
            ) : null}
            {onDirectorSelectionsChange ? <DirectorPicker selections={cleanDirectorSelections} onSelectionsChange={onDirectorSelectionsChange} palette={stylePalette} gradingId={styleGrading} onPaletteChange={onStylePaletteChange} onGradingChange={onStyleGradingChange} /> : null}
            {imagePreview ? <Image src={imagePreview} alt={t("canvas.composer.imagePreview")} style={{ display: "none" }} preview={{ visible: true, src: imagePreview, onVisibleChange: (visible) => !visible && setImagePreview(null) }} /> : null}
        </div>
    );

}

function MentionMenu({ inputs, allInputs, activeIndex, theme, search, onSearchChange, onSearchKeyDown, onSelect }: { inputs: NodeGenerationInput[]; allInputs: NodeGenerationInput[]; activeIndex: number; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; search: string; onSearchChange: (value: string) => void; onSearchKeyDown: (key: string) => void; onSelect: (input: NodeGenerationInput) => void }) {
    const selectedRef = useRef(false);
    const activeItemRef = useRef<HTMLButtonElement | null>(null);

    useEffect(() => {
        activeItemRef.current?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, inputs]);

    const selectInput = (input: NodeGenerationInput) => {
        if (selectedRef.current) return;
        selectedRef.current = true;
        onSelect(input);
    };

    return (
        <div data-canvas-composer-mention-menu="true" className="absolute left-2 top-[calc(100%+6px)] z-[90] max-h-56 w-64 overflow-y-auto rounded-xl border p-1 shadow-2xl" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }}>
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
            {!inputs.length ? <div className="px-2 py-2 text-xs opacity-55">{i18n.t("canvas.composer.mentionNoMatch")}</div> : null}
            {inputs.map((input, index) => (
                <button
                    key={input.nodeId}
                    ref={index === activeIndex ? activeItemRef : undefined}
                    type="button"
                    className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition"
                    style={{ background: index === activeIndex ? theme.toolbar.activeBg : "transparent", color: index === activeIndex ? theme.toolbar.activeText : theme.node.text }}
                    onMouseDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        selectInput(input);
                    }}
                >
                    <ResourcePreview input={input} />
                    {input.type === "audio" && input.audio?.url ? <AudioAuditionButton src={input.audio.url} /> : null}
                    <span className="min-w-0 flex-1">
                        <span className="block font-medium">{resourceLabel(input, allInputs)}</span>
                        <span className="block truncate opacity-65">{input.type === "group" ? i18n.t("canvas.node.nodeCount", { count: input.children.length }) : input.text || input.title}</span>
                    </span>
                </button>
            ))}
        </div>
    );
}

function ResourcePreview({ input }: { input: NodeGenerationInput }) {
    if (input.type === "group") return <span className="grid size-9 shrink-0 place-items-center"><Group className="size-4" /></span>;
    if (input.type === "image" && input.image) return <img src={input.image.dataUrl} alt="" className="size-9 rounded-md object-cover" />;
    if (input.type === "video" && input.video) return <video src={input.video.url} className="size-9 rounded-md bg-black object-cover" muted preload="metadata" />;
    const Icon = input.type === "audio" ? Music2 : input.type === "video" ? Video : input.type === "image" ? ImageIcon : FileText;
    return (
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-black/10">
            <Icon className="size-4" />
        </span>
    );
}

function createReferenceChip(input: NodeGenerationInput, inputs: NodeGenerationInput[], theme: (typeof canvasThemes)[keyof typeof canvasThemes], onImagePreview: (url: string) => void, onDragStart: (chip: HTMLElement) => void) {
    const wrapper = document.createElement("span");
    wrapper.contentEditable = "false";
    wrapper.dataset.referenceNodeId = input.nodeId;
    wrapper.className = "mx-px inline-flex h-7 max-w-40 items-center justify-center overflow-hidden rounded-md border px-1 text-xs leading-none align-middle";
    Object.assign(wrapper.style, chipStyle(theme));
    if (input.type === "image" && input.image) {
        const image = document.createElement("img");
        image.src = input.image.dataUrl;
        image.alt = input.title;
        image.className = "size-6 rounded object-cover";
        wrapper.className = "mx-px inline-flex size-6 items-center justify-center overflow-hidden rounded align-middle";
        wrapper.appendChild(image);
        wrapper.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            onImagePreview(input.image?.dataUrl || "");
        });
    } else {
        wrapper.title = input.type === "group" ? input.title : input.text || input.title;
        const text = document.createElement("span");
        text.className = "block truncate";
        text.textContent = input.type === "text" ? input.text || input.title : input.title;
        wrapper.appendChild(text);
    }
    makeChipDraggable(wrapper, `@[node:${input.nodeId}]`, onDragStart);
    return wrapper;
}

function serializeEditor(editor: HTMLElement) {
    return serializeNodes(editor.childNodes).replace(/\uFEFF/g, "");
}

function serializeNodes(nodes: NodeListOf<ChildNode>) {
    let result = "";
    nodes.forEach((node) => {
        if (node.nodeType === Node.TEXT_NODE) result += node.textContent || "";
        if (!(node instanceof HTMLElement)) return;
        const nodeId = node.dataset.referenceNodeId;
        if (nodeId) result += `@[node:${nodeId}]`;
        else if (node.tagName === "BR") result += "\n";
        else result += serializeNodes(node.childNodes);
    });
    return result;
}

function removeActiveMention() {
    removeActiveTrigger(/@([^\s@]*)$/, 1);
}

/** 删除光标前的触发文本（@查询 或 /查询）。 */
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
    return current instanceof HTMLElement && current.dataset.referenceNodeId ? current : null;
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

function parseComposerTokens(value: string): Token[] {
    const tokens: Token[] = [];
    let lastIndex = 0;
    for (const match of value.matchAll(CONFIG_REFERENCE_PATTERN)) {
        if (match.index === undefined) continue;
        if (match.index > lastIndex) tokens.push({ type: "text", value: value.slice(lastIndex, match.index) });
        tokens.push({ type: "reference", nodeId: match[1] });
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < value.length) tokens.push({ type: "text", value: value.slice(lastIndex) });
    return tokens;
}

function resourceLabel(input: NodeGenerationInput, inputs: NodeGenerationInput[]) {
    const sameTypeInputs = inputs.filter((item) => item.type === input.type);
    const index = Math.max(0, sameTypeInputs.findIndex((item) => item.nodeId === input.nodeId));
    return i18n.t(`canvas.composer.resources.${input.type}`, { index: index + 1 });
}

function chipStyle(theme: (typeof canvasThemes)[keyof typeof canvasThemes]): CSSProperties {
    return { background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text };
}
