import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowUp, ChevronDown, Clapperboard, Globe, Grid3x3, Languages, LayoutGrid, LoaderCircle, Maximize2, Mic, Package, PenLine, SlidersHorizontal, Sparkles, Square, User, X } from "lucide-react";
import { App, Dropdown, Modal } from "antd";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { defaultConfig, modelOptionLabel, resolveModelForCapability, resolveTextAssistModel, selectableModelsByCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import type { GenerationTaskOrigin } from "@/stores/use-generation-task-store";
import { requestImageQuestion } from "@/services/api/image";
import { isImeComposing } from "@/lib/keyboard-event";
import { evaluateReferenceLimit } from "@/lib/canvas/reference-limit";
import { evaluateWritingInput } from "@/lib/canvas/script-entry";
import { buildPromptAssistMessages, buildRewritePresetPrompt, cleanPromptAssistResult, REWRITE_PRESET_IDS, type PromptAssistAction, type RewritePresetId } from "@/lib/canvas/prompt-assist";
import { IMAGE_PARAM_PRESETS, STYLE_CHIPS, isChipActive, toggleStyleChip } from "@/lib/canvas/style-chips";
import { buildMarkManifest, sanitizeMarkPoints } from "@/lib/canvas/compare-marks";
import { evaluateVideoModeCompliance } from "@/lib/canvas/video-mode-compliance";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { GenerationConfigHint } from "./generation-config-hint";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { CanvasPromptLibrary } from "./canvas-prompt-library";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasPromptChipInput } from "./canvas-prompt-chip-input";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import { videoResolutionLabel, videoSecondsLabel, videoSizeLabel } from "@/components/video-settings-panel";
import { insertVideoPresetPrompt } from "@/lib/canvas/video-camera-presets";
import { CanvasTextSettingsPopover } from "./canvas-text-settings-popover";
import type { TextSettingKey, TextSettingValue } from "@/components/text-settings-panel";
import { CanvasNodeType, type CanvasConnection, type CanvasGenerationMode, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import { resolveReferenceRoleOwner, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { sanitizeReferenceOrder, sanitizeReferenceRoles } from "@/lib/canvas/reference-roles";
import { CanvasNodeReferenceBar, type CanvasReferenceAnnotation } from "./canvas-node-reference-bar";
import type { ReferenceAddPayload } from "@/lib/canvas/reference-sources";
import { CanvasReferenceLimitBar } from "./canvas-reference-limit-bar";
import { buildNodeGenerationContext } from "./canvas-node-generation";
import { CanvasDubbingDialog } from "./canvas-dubbing-dialog";
import { CanvasStyleTemplatesBar } from "./canvas-style-templates-bar";
import { CanvasColorPresetsPopover } from "./canvas-color-presets-popover";
import { AutoLinkBar, useAutoLink } from "./use-autolink";
import { applySlashCommand, type SlashCommandId } from "@/lib/canvas/slash-commands";
import { buildImagePresetPrompt, imagePresetDefaultValues } from "@/lib/canvas/image-presets";
import { inferMediaRatio, inferMediaScale } from "@/lib/media-size";
import { VIDEO_COUNT_MAX, clampVideoCount } from "@/lib/canvas/video-generation-params";

export type CanvasNodeGenerationMode = CanvasGenerationMode;

/**
 * 面板手动生成的附加选项（onGenerate 第 5 参；第 4 参 origin 已被 Agent 桥接占用，
 * 面板手动生成传 origin=undefined）。
 * referenceLimit：用户在超限警告条明确选择「只用前 N 个生成」时传入，N 为当前模型
 * 已核上限；dispatch 须把合并去重后的最终 referenceImages 截断到 N（源图在首位、
 * 计入 N），未传时超限不得静默截断。
 */
export type CanvasNodeGenerateOptions = {
    referenceLimit?: number;
};

type CanvasNodePromptPanelProps = {
    node: CanvasNodeData;
    isRunning: boolean;
    onPromptChange: (nodeId: string, prompt: string) => void;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => void;
    onGenerate: (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, origin?: GenerationTaskOrigin, options?: CanvasNodeGenerateOptions) => void;
    onStop: (nodeId: string) => void;
    mentionReferences?: CanvasResourceReference[];
    nodes: CanvasNodeData[];
    connections?: CanvasConnection[];
    connectedNodes?: CanvasNodeData[];
    onDisconnectReference?: (fromNodeId: string, toNodeId: string) => void;
    onStartReferenceSelection?: (nodeId: string) => void;
    onAddReference?: (payload: ReferenceAddPayload) => void;
    onImageSettingsOpenChange?: (open: boolean) => void;
    onFocusNode?: (nodeId: string) => void;
    /** AutoLink 智能引用：真建连线并返回提及标签；移除走断线（删线改写清芯片）。 */
    onAutoLinkReference?: (nodeId: string, sourceNodeId: string) => string | null;
    onAutoLinkRemove?: (nodeId: string, sourceNodeId: string) => void;
    modeOverride?: CanvasNodeGenerationMode; // Plugin nodes set their generation type through useBuiltinPanel.mode.
    /** UI 换新（泳道 B）：面板右上关闭入口；未接线不渲染。 */
    onClose?: () => void;
    /** 快捷菜单「360° 全景查看」：接既有全景节点入口（右键菜单同源）；无图内容时菜单内禁用明示。 */
    onPanoramaView?: (node: CanvasNodeData) => void;
};

export function CanvasNodePromptPanel({ node, nodes, connections = [], isRunning, onPromptChange, onConfigChange, onGenerate, onStop, mentionReferences = [], connectedNodes = [], onDisconnectReference, onStartReferenceSelection, onAddReference, onImageSettingsOpenChange, onFocusNode, onAutoLinkReference, onAutoLinkRemove, modeOverride, onClose, onPanoramaView }: CanvasNodePromptPanelProps) {
    const { t, i18n } = useTranslation();
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const mode = modeOverride ?? defaultMode(node.type);
    const config = buildNodeConfig(globalConfig, node, mode);
    const configReady = isAiConfigReady(config, config.model);
    const hasTextContent = node.type === CanvasNodeType.Text && Boolean(node.metadata?.content?.trim());
    const hasImageContent = node.type === CanvasNodeType.Image && Boolean(node.metadata?.content);
    // 角色节点「重新编辑」复用本面板：编辑的是草稿（composerContent），原提示词
    // （metadata.prompt）与角色图在生成成功回写前都不动，取消/关闭不丢原件、草稿留待重开。
    const isCharacter = node.type === CanvasNodeType.Character;
    const isEditingExistingContent = hasTextContent || hasImageContent || isCharacter;
    const [prompt, setPrompt] = useState(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
    const [expanded, setExpanded] = useState(false);
    // UI 换新（泳道 B）：风格芯片/参数预设/风格模板收进工具行「风格」展开区，默认收起保面板干净。
    const [styleOpen, setStyleOpen] = useState(false);
    // 生成面板可拉伸成窗（#14）：面板内编辑区高度、展开窗宽高均可拖拽调整（会话内记忆）。
    const [editorHeight, setEditorHeight] = useState(160);
    const [expandedSize, setExpandedSize] = useState({ width: 760, height: 520 });
    const resizeAbortRef = useRef<AbortController | null>(null);
    const startResize = (event: ReactPointerEvent, apply: (dx: number, dy: number) => void) => {
        event.preventDefault();
        event.stopPropagation();
        resizeAbortRef.current?.abort();
        const controller = new AbortController();
        resizeAbortRef.current = controller;
        const start = { x: event.clientX, y: event.clientY };
        const move = (moveEvent: PointerEvent) => apply(moveEvent.clientX - start.x, moveEvent.clientY - start.y);
        const stop = () => controller.abort();
        document.addEventListener("pointermove", move, { signal: controller.signal });
        document.addEventListener("pointerup", stop, { signal: controller.signal });
        document.addEventListener("pointercancel", stop, { signal: controller.signal });
    };
    const { message, modal } = App.useApp();
    const [dubbingOpen, setDubbingOpen] = useState(false);
    // 提示词优化/翻译进行中动作（防重复点）；切节点/卸载时中止在途请求，结果不回填到别的节点。
    const [assistAction, setAssistAction] = useState<PromptAssistAction | null>(null);
    const assistAbortRef = useRef<AbortController | null>(null);
    const promptRef = useRef(prompt);
    promptRef.current = prompt;
    useEffect(() => {
        return () => assistAbortRef.current?.abort();
    }, [node.id]);
    // 配音入口（E1）：文本/音频节点的操作面——整段、按行或按分镜台词逐句生成音频节点。
    const canDub = node.type === CanvasNodeType.Text || node.type === CanvasNodeType.Audio;
    // 参考图角色标注归属直连的配置节点（参考条展开的是它的输入）；写回走既有 onConfigChange 按节点 id 打补丁。
    // 这里不按有效 id 消毒：条目按实际展开结果匹配，生成侧消费时再按画布节点消毒，悬空标注不会生效。
    const roleOwner = resolveReferenceRoleOwner(node, connectedNodes);
    const referenceAnnotation: CanvasReferenceAnnotation | undefined = roleOwner
        ? {
              ownerId: roleOwner.id,
              roles: sanitizeReferenceRoles(roleOwner.metadata?.referenceRoles),
              order: sanitizeReferenceOrder(roleOwner.metadata?.referenceOrder),
              onRolesChange: (roles) => onConfigChange(roleOwner.id, { referenceRoles: roles }),
              onOrderChange: (order) => onConfigChange(roleOwner.id, { referenceOrder: order }),
          }
        : undefined;

    // Restore prompts only when switching nodes; preserve the current input after generation on the same node.
    useEffect(() => {
        setPrompt(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [node.id]);

    const updatePrompt = (value: string) => {
        setPrompt(value);
        if (isEditingExistingContent) onConfigChange(node.id, { composerContent: value });
        else onPromptChange(node.id, value);
    };

    // AutoLink 智能引用：按名称/主体/标签匹配画布素材，真连线+尾部提及芯片，可关/可逐个移除。
    const autoLink = useAutoLink({
        nodeId: node.id,
        prompt,
        nodes,
        linkedIds: useMemo(() => new Set(mentionReferences.map((reference) => reference.nodeId)), [mentionReferences]),
        onLink: onAutoLinkReference ? (sourceNodeId) => onAutoLinkReference(node.id, sourceNodeId) : undefined,
        onUnlink: onAutoLinkRemove ? (sourceNodeId) => onAutoLinkRemove(node.id, sourceNodeId) : undefined,
        appendPrompt: updatePrompt,
    });

    // Slash 快捷指令：预填提示词/参数，不自动生成（与 Agent 输入框 / 选 Skill 语义不同）。
    const applySlash = (id: SlashCommandId, basePrompt: string) => {
        const result = applySlashCommand(id, basePrompt, i18n.language.toLowerCase().startsWith("en") ? "en" : "zh");
        updatePrompt(result.prompt);
        if (Object.keys(result.configPatch).length) onConfigChange(node.id, result.configPatch);
        message.success(t("canvas.slash.applied", { defaultValue: "已预填指令提示词，核对后自行生成" }));
    };

    // 参考图计数口径与 dispatch 最终发送一致：buildNodeGenerationContext 的连线参考图
    // （组展开、去重、空内容过滤、previous 不计，与参考条 used 判定同源），再加上图片
    // 节点编辑自身时 dispatch 前置合并的源图（非覆盖模式且源图未被连线重复计入时占一位）。
    // 截断语义同此口径：referenceLimit 截的是合并去重后的最终列表，源图在首位计入。
    const referenceLimitState = useMemo(() => {
        if (mode !== "image") return null;
        const context = buildNodeGenerationContext(node.id, nodes, connections, prompt);
        // 角色图恒作自身参考（保身份，沿用角色卡重新生成口径，不受图片节点覆盖设置影响）。
        const includesSourceReference =
            Boolean(node.metadata?.content) &&
            !context.referenceImages.some((image) => image.id === node.id) &&
            (node.type === CanvasNodeType.Character || (node.type === CanvasNodeType.Image && globalConfig.nodeRegenerateBehavior !== "overwrite"));
        const referenceCount = context.referenceImages.length + (includesSourceReference ? 1 : 0);
        const evaluation = evaluateReferenceLimit({ model: config.model, referenceCount, candidateModels: selectableModelsByCapability(globalConfig, "image") });
        return { referenceCount, includesSourceReference, evaluation };
    }, [config.model, connections, globalConfig, mode, node, nodes, prompt]);
    const overLimit = referenceLimitState?.evaluation.status === "over" ? referenceLimitState.evaluation : null;
    // 视频模式合规差额（收尾批泳道 A）：计数与生成侧同一上下文口径，改道/语义差额生成前明示。
    const videoModeNotice = useMemo(() => {
        if (mode !== "video") return null;
        const context = buildNodeGenerationContext(node.id, nodes, connections, prompt);
        return evaluateVideoModeCompliance({ mode: config.videoMode, imageCount: context.imageCount, videoCount: context.videoCount, audioCount: context.audioCount });
    }, [config.videoMode, connections, mode, node.id, nodes, prompt]);
    // 写作输入限额提示（泳道A）：图≤9/视频≤1 为建议口径（未核到写作模型附件上限，只提示不硬拦）；
    // 视频当前不会发送给写作模型（无视频附件类型），连入即明示。计数与生成侧同一上下文口径。
    const writingInput = useMemo(() => {
        if (mode !== "text") return null;
        const context = buildNodeGenerationContext(node.id, nodes, connections, prompt);
        const evaluation = evaluateWritingInput({ imageCount: context.imageCount, videoCount: context.videoCount });
        return evaluation.imageCount || evaluation.videoCount ? evaluation : null;
    }, [connections, mode, node.id, nodes, prompt]);
    // 文本/剧本连入视频（泳道 B）：文本以结构化文本注入提示词、不是媒体附件，
    // 面板明示注入清单，避免用户以为剧本文件被当附件发给了模型。
    const videoTextInjections = useMemo(() => {
        if (mode !== "video") return null;
        const context = buildNodeGenerationContext(node.id, nodes, connections, prompt);
        return context.textInjections?.length ? context.textInjections : null;
    }, [connections, mode, node.id, nodes, prompt]);

    const markPoints = mode === "image" ? sanitizeMarkPoints(node.metadata?.markPoints) : [];
    const submit = (options?: CanvasNodeGenerateOptions) => {
        const base = prompt.trim();
        // 标记点选清单随提示词发送（面板有明示 chip，不改用户提示词文本本身）。
        const text = base && markPoints.length ? `${base}\n${buildMarkManifest(markPoints, i18n.language)}` : base;
        if (!text || isRunning) return;
        // 超限且用户未明确选择「只用前 N 个」时拦截：警告条已说明原因与出口，不静默截断。
        if (overLimit && options?.referenceLimit === undefined) return;
        // 渠道未就绪时发送前拦截：打开配置弹窗并靠面板内的常驻引导说明原因，不让请求发出去撞失败。
        if (!configReady) {
            openConfigDialog(true);
            return;
        }
        // 角色图重新生成计费确认（既有规则不变）：确认前不派发，取消不丢草稿/原提示词/原图。
        if (isCharacter) {
            modal.confirm({
                title: t("canvas.character.regenConfirmTitle", { defaultValue: "重新生成角色图" }),
                content: `${t("canvas.character.regenConfirm", { defaultValue: "将调用当前生图模型重新生成角色图，可能产生费用。确认生成？" })}（${modelOptionLabel(globalConfig, config.model)}）`,
                okText: t("canvas.character.regenConfirmYes", { defaultValue: "确认生成" }),
                cancelText: t("common.cancel", { defaultValue: "取消" }),
                onOk: () => onGenerate(node.id, mode, text, undefined, options),
            });
            return;
        }
        onGenerate(node.id, mode, text, undefined, options);
    };

    // Ctrl/Cmd+Enter 与生成按钮同一路径（含超限拦截与运行中禁用）；普通 Enter 不拦截，
    // 由编辑器默认换行（主输入框不再传 onSubmit，chip 输入的普通 Enter 提交随之关闭）。
    const isGenerateShortcut = (event: ReactKeyboardEvent) => event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && !isImeComposing(event);
    const handlePromptKeyDownCapture = (event: ReactKeyboardEvent) => {
        if (!isGenerateShortcut(event)) return;
        event.preventDefault();
        event.stopPropagation();
        submit();
    };
    const handleExpandedKeyDownCapture = (event: ReactKeyboardEvent) => {
        if (!isGenerateShortcut(event) || isRunning || !prompt.trim()) return;
        event.preventDefault();
        event.stopPropagation();
        // 关掉放大窗再走同一提交路径，超限警告条/配置引导在主面板可见，不藏在弹窗后。
        setExpanded(false);
        submit();
    };

    // 提示词优化/翻译：走既有文本渠道（requestImageQuestion，与反推提示词的文本生成同路径），
    // 结果回填提示词框供核对，不自动生成。文本模型用 resolveTextAssistModel 在渠道就绪的文本
    // 模型里选：textModel 失效时回退到可用模型并记回设置，不再永远弹配置弹窗用不了。
    const runPromptAssist = async (action: PromptAssistAction) => {
        const snapshot = prompt.trim();
        if (!snapshot || assistAction || mode === "audio") return;
        const { model: chosen, fellBack } = resolveTextAssistModel(globalConfig, node.metadata?.model);
        if (!chosen) {
            message.warning(t("canvas.promptPanel.assistNoTextModel"));
            openConfigDialog(true);
            return;
        }
        if (fellBack) updateConfig("textModel", chosen);
        const textConfig = { ...buildNodeConfig(globalConfig, node, "text"), model: chosen };
        const controller = new AbortController();
        assistAbortRef.current = controller;
        setAssistAction(action);
        try {
            const answer = await requestImageQuestion(textConfig, buildPromptAssistMessages({ action, mode, prompt: snapshot }), () => undefined, { signal: controller.signal });
            if (controller.signal.aborted) return;
            const cleaned = cleanPromptAssistResult(answer);
            // requestImageQuestion 空返回时回的是 apiErrors.noContent 占位文案，不能当结果回填覆盖提示词。
            if (!cleaned || cleaned === t("apiErrors.noContent")) throw new Error(t("canvas.promptPanel.assistEmptyResult"));
            if (promptRef.current.trim() !== snapshot) {
                message.warning(t("canvas.promptPanel.assistPromptChanged"));
                return;
            }
            updatePrompt(cleaned);
            message.success(t("canvas.promptPanel.assistDone"));
        } catch (error) {
            if (controller.signal.aborted) return;
            message.error(t("canvas.promptPanel.assistFailed", { model: modelOptionLabel(globalConfig, chosen), error: error instanceof Error ? error.message : String(error) }));
        } finally {
            if (assistAbortRef.current === controller) {
                assistAbortRef.current = null;
                setAssistAction(null);
            }
        }
    };

    // AI 改写预设：只把改写指令填入提示词框（原文由节点正文/连线文本在生成时拼入），不自动调用。
    const applyRewritePreset = (presetId: RewritePresetId) => {
        const hasSourceText = hasTextContent || connectedNodes.some((item) => item.type === CanvasNodeType.Text && Boolean((item.metadata?.content || item.metadata?.prompt)?.trim()));
        updatePrompt(buildRewritePresetPrompt(presetId, prompt, { hasSourceText }));
    };

    const renderReferenceLimitBar = (onUseFirst: () => void) =>
        overLimit && referenceLimitState ? (
            <CanvasReferenceLimitBar
                modelLabel={modelOptionLabel(globalConfig, config.model)}
                limit={overLimit.limit}
                referenceCount={referenceLimitState.referenceCount}
                excess={overLimit.excess}
                includesSourceReference={referenceLimitState.includesSourceReference}
                switchCandidates={overLimit.switchCandidates.map((candidate) => ({ ...candidate, label: modelOptionLabel(globalConfig, candidate.model) }))}
                disabled={isRunning}
                useFirstDisabled={!prompt.trim()}
                onUseFirst={onUseFirst}
                onSwitchModel={(model) => onConfigChange(node.id, { model })}
            />
        ) : null;

    const openExpandedEditor = () => {
        setExpanded(true);
    };

    // 底部模型胶囊文案（图2「模型 · 16:9 · 1K」）：比例/档位取现有 size 口径，auto 段省略不编造。
    const imageCapsuleLabel = (() => {
        const ratio = inferMediaRatio(config.size || "auto");
        const scale = inferMediaScale(config.size || "auto");
        return [modelOptionLabel(globalConfig, config.model), ratio !== "auto" ? ratio : null, scale !== "auto" ? scale.toUpperCase() : null].filter(Boolean).join(" · ");
    })();
    // 视频底部胶囊（参考图「模型 · 自适应 · 720p · 30s」）：模型选择进弹层第一行。
    const videoCapsuleLabel = [modelOptionLabel(globalConfig, config.model), videoSizeLabel(config.size), videoResolutionLabel(config.vquality), videoSecondsLabel(config.videoSeconds)].filter(Boolean).join(" · ");
    // 底部数量（图2「1x」）：值域与各模式既有设置面一致——图片/文本弹层可到 15，底部快选 1–10；
    // 视频 VIDEO_COUNT_MAX、音频既有 1–4。写回字段与原入口同口径。
    const currentCount =
        mode === "text"
            ? Math.max(1, Math.min(15, node.metadata?.textCount || 1))
            : mode === "video"
              ? clampVideoCount(config.count)
              : mode === "audio"
                ? Math.max(1, Math.min(4, node.metadata?.count || 1))
                : Math.max(1, Math.min(15, Math.floor(Math.abs(Number(config.count)) || 1)));
    const countMax = mode === "video" ? VIDEO_COUNT_MAX : mode === "audio" ? 4 : 10;

    // UI 换新（泳道 B，图2）：顶部工具图标行。既有工具全保留：放大编辑/提示词库/优化/翻译/
    // 改写（text）/配音（text·audio）自底部上移；风格展开、色彩预设、快捷菜单为图片模式工具。
    const toolButtonClass = "grid size-9 shrink-0 place-items-center rounded-xl transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40";
    const toolButtonStyle = { background: theme.node.fill, color: theme.node.text } as const;
    return (
        <div
            data-canvas-no-zoom
            className="rounded-[20px] border p-3.5 shadow-2xl backdrop-blur"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            {/* @ 提及排除只在配置节点 composer 路径生效，本面板不传 mentionText：直连条目按 mode 判定，
                配置展开条目是上次输入（previous 置灰），与生成侧口径一致。 */}
            <CanvasNodeReferenceBar nodeId={node.id} nodes={nodes} connections={connections} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={onStartReferenceSelection} onAddReference={onAddReference} annotation={referenceAnnotation} mode={mode} onFocusNode={onFocusNode} />
            <div className="mb-1 flex items-center gap-1.5">
                <CanvasPromptLibrary onSelect={updatePrompt} />
                {mode !== "audio" ? (
                    <>
                        <button
                            type="button"
                            className={toolButtonClass}
                            style={toolButtonStyle}
                            disabled={!prompt.trim() || Boolean(assistAction)}
                            title={!prompt.trim() ? t("canvas.promptPanel.assistEmpty") : t("canvas.promptPanel.optimizeTitle")}
                            aria-label={t("canvas.promptPanel.optimize")}
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={() => void runPromptAssist("optimize")}
                        >
                            {assistAction === "optimize" ? <LoaderCircle className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                        </button>
                        <button
                            type="button"
                            className={toolButtonClass}
                            style={toolButtonStyle}
                            disabled={!prompt.trim() || Boolean(assistAction)}
                            title={!prompt.trim() ? t("canvas.promptPanel.assistEmpty") : t("canvas.promptPanel.translateTitle")}
                            aria-label={t("canvas.promptPanel.translate")}
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={() => void runPromptAssist("translate")}
                        >
                            {assistAction === "translate" ? <LoaderCircle className="size-4 animate-spin" /> : <Languages className="size-4" />}
                        </button>
                    </>
                ) : null}
                {mode === "text" ? (
                    <Dropdown
                        trigger={["click"]}
                        disabled={Boolean(assistAction)}
                        menu={{
                            items: REWRITE_PRESET_IDS.map((presetId) => ({
                                key: presetId,
                                label: t(`canvas.promptPanel.rewritePreset.${presetId}`),
                                onClick: () => applyRewritePreset(presetId),
                            })),
                        }}
                    >
                        <button type="button" className={toolButtonClass} style={toolButtonStyle} title={t("canvas.promptPanel.rewriteTitle")} aria-label={t("canvas.promptPanel.rewrite")} onMouseDown={(event) => event.stopPropagation()}>
                            <PenLine className="size-4" />
                        </button>
                    </Dropdown>
                ) : null}
                {canDub ? (
                    <button type="button" className={toolButtonClass} style={toolButtonStyle} title={t("canvas.dubbing.button")} aria-label={t("canvas.dubbing.button")} onMouseDown={(event) => event.stopPropagation()} onClick={() => setDubbingOpen(true)}>
                        <Mic className="size-4" />
                    </button>
                ) : null}
                {mode === "image" ? (
                    <>
                        <button
                            type="button"
                            aria-pressed={styleOpen}
                            className={toolButtonClass}
                            style={{ background: styleOpen ? theme.toolbar.activeBg : theme.node.fill, color: theme.node.text }}
                            title={t("canvas.promptPanel.styleTools", { defaultValue: "风格/特效与参数预设" })}
                            aria-label={t("canvas.promptPanel.styleTools", { defaultValue: "风格/特效与参数预设" })}
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={() => setStyleOpen(!styleOpen)}
                        >
                            <SlidersHorizontal className="size-4" />
                        </button>
                        <CanvasColorPresetsPopover prompt={prompt} onApply={updatePrompt} />
                        <CanvasQuickActionsMenu
                            theme={theme}
                            hasImageContent={hasImageContent}
                            panoramaAvailable={Boolean(onPanoramaView)}
                            onCharacterSheet={() => applySlash("characterTurnaround", prompt)}
                            onProductSheet={() => {
                                updatePrompt(buildImagePresetPrompt("productSheet", imagePresetDefaultValues("productSheet")));
                                message.success(t("canvas.slash.applied", { defaultValue: "已预填指令提示词，核对后自行生成" }));
                            }}
                            onMultiAngleGrid={() => applySlash("multiAngleGrid", prompt)}
                            onPanorama={() => onPanoramaView?.(node)}
                        />
                    </>
                ) : null}
                <span className="flex-1" />
                <button type="button" className={toolButtonClass} style={toolButtonStyle} title={t("canvas.promptPanel.expandEditor")} aria-label={t("canvas.promptPanel.expandEditor")} onMouseDown={(event) => event.stopPropagation()} onClick={openExpandedEditor}>
                    <Maximize2 className="size-4" />
                </button>
                {onClose ? (
                    <button type="button" className={toolButtonClass} style={toolButtonStyle} title={t("common.close", { defaultValue: "关闭" })} aria-label={t("common.close", { defaultValue: "关闭" })} onMouseDown={(event) => event.stopPropagation()} onClick={onClose}>
                        <X className="size-4" />
                    </button>
                ) : null}
            </div>
            <div onKeyDownCapture={handlePromptKeyDownCapture}>
                <CanvasPromptChipInput
                    value={prompt}
                    references={mentionReferences}
                    onChange={updatePrompt}
                    slash={{ mode, onApply: applySlash }}
                    className="thin-scrollbar w-full cursor-text resize-none rounded-xl px-3 py-2 text-sm leading-5 outline-none"
                    style={{ background: "transparent", color: theme.node.text, height: editorHeight }}
                    placeholder={t(`canvas.promptPanel.${mode === "image" && (hasImageContent || (isCharacter && Boolean(node.metadata?.content))) ? "editImage" : mode === "text" && hasTextContent ? "editText" : mode}`)}
                />
            </div>

            {onAutoLinkReference ? <AutoLinkBar autoLink={autoLink} theme={theme} /> : null}
            <div
                role="separator"
                aria-label={t("canvas.promptPanel.resizeEditor")}
                title={t("canvas.promptPanel.resizeEditor")}
                data-prompt-resize-handle="true"
                className="mx-auto -mb-1 mt-0.5 h-2 w-16 cursor-ns-resize rounded-full opacity-35 transition hover:opacity-80"
                style={{ background: theme.toolbar.border }}
                onPointerDown={(event) => {
                    const startHeight = editorHeight;
                    startResize(event, (_dx, dy) => setEditorHeight(Math.min(520, Math.max(80, startHeight + dy))));
                }}
            />
            {renderReferenceLimitBar(() => overLimit && submit({ referenceLimit: overLimit.limit }))}
            {videoModeNotice ? (
                <div
                    role={videoModeNotice.attention ? "alert" : undefined}
                    className="mt-2 rounded-xl border px-3 py-2 text-xs leading-5"
                    style={{ background: theme.node.panel, borderColor: videoModeNotice.attention ? theme.error.border : theme.toolbar.border, color: theme.node.text }}
                >
                    <span>
                        {videoModeNotice.kind === "auto-switch-reference"
                            ? t("canvas.videoModeCompliance.autoSwitch", { count: videoModeNotice.imageCount, excess: videoModeNotice.excess, defaultValue: "首尾帧模式最多用 2 张图，你连了 {{count}} 张（超出 {{excess}} 张）：生成时将自动改按参考图模式发送全部图片，不再锁定首/尾帧。" })
                            : videoModeNotice.kind === "reference-not-frames"
                              ? t("canvas.videoModeCompliance.referenceNotFrames", { count: videoModeNotice.imageCount, defaultValue: "参考图模式下 {{count}} 张图片只作风格/主体参考，不会锁定为首/尾帧；要锁定首尾帧请切换模式。" })
                              : videoModeNotice.kind === "first-frame-only"
                                ? t("canvas.videoModeCompliance.firstFrameOnly", { defaultValue: "当前只有 1 张参考图，将只作首帧发送（无尾帧）。" })
                                : t("canvas.videoModeCompliance.textToVideo", { defaultValue: "未连接参考媒体，将按纯文生视频发送。" })}
                    </span>
                    {videoModeNotice.kind === "auto-switch-reference" ? (
                        <button type="button" className="ml-2 rounded-full border px-2 py-0.5 text-[11px] transition hover:opacity-80" style={{ borderColor: theme.toolbar.border, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onClick={() => onConfigChange(node.id, { videoMode: "reference" })}>
                            {t("canvas.videoModeCompliance.switchToReference", { defaultValue: "改用参考图模式" })}
                        </button>
                    ) : videoModeNotice.kind === "reference-not-frames" ? (
                        <button type="button" className="ml-2 rounded-full border px-2 py-0.5 text-[11px] transition hover:opacity-80" style={{ borderColor: theme.toolbar.border, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onClick={() => onConfigChange(node.id, { videoMode: "frames" })}>
                            {t("canvas.videoModeCompliance.switchToFrames", { defaultValue: "改用首尾帧模式" })}
                        </button>
                    ) : null}
                </div>
            ) : null}
            {writingInput ? (
                <div className="mt-2 text-[11px] leading-relaxed" style={{ color: writingInput.imageOver || writingInput.videoUnsupported ? "#f59e0b" : theme.node.muted }}>
                    {t("canvas.promptPanel.writingInputHint", { images: writingInput.imageCount, videos: writingInput.videoCount })}
                    {writingInput.videoUnsupported ? <span className="block">{t("canvas.promptPanel.writingVideoUnsupported")}</span> : null}
                </div>
            ) : null}
            {videoTextInjections ? (
                <div className="mt-2 text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                    {t("canvas.promptPanel.videoTextInjection", {
                        count: videoTextInjections.length,
                        names: videoTextInjections.map((item) => item.title).join("、"),
                        defaultValue: "已连入 {{count}} 个文本/剧本节点（{{names}}）：生成时以结构化文本注入提示词，不是媒体附件，模型看不到原文件排版与内嵌图片",
                    })}
                </div>
            ) : null}
            {markPoints.length ? (
                <div className="mt-2 text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                    {t("canvas.compare.marksWillSend", { count: markPoints.length, defaultValue: "已标记 {{count}} 处，标记位置清单将随提示词发送" })}
                </div>
            ) : null}
            {node.metadata?.directorStyle && node.metadata?.configNodeId ? (
                <div className="mt-2">
                    <button
                        type="button"
                        className="flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.muted }}
                        onClick={() => onFocusNode?.(node.metadata!.configNodeId!)}
                        title={t("canvas.promptPanel.directorFromConfig", { name: node.metadata.directorStyle })}
                    >
                        <Clapperboard className="size-3 shrink-0" />
                        <span className="truncate">{t("canvas.promptPanel.directorFromConfig", { name: node.metadata.directorStyle })}</span>
                    </button>
                </div>
            ) : null}

            {mode === "image" && styleOpen ? (
                <div className="mt-2 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px]" style={{ color: theme.node.muted }}>{t("canvas.promptPanel.styleChips", { defaultValue: "风格/特效" })}</span>
                        {STYLE_CHIPS.map((chip) => {
                            const active = isChipActive(prompt, chip, i18n.language);
                            return (
                                <button
                                    key={chip.id}
                                    type="button"
                                    aria-pressed={active}
                                    className="rounded-full border px-2 py-0.5 text-[11px] transition hover:opacity-80"
                                    style={{ borderColor: active ? theme.selection.stroke : theme.toolbar.border, color: active ? theme.selection.stroke : theme.node.text, background: active ? theme.toolbar.activeBg : "transparent" }}
                                    title={i18n.language.toLowerCase().startsWith("en") ? chip.fragment.en : chip.fragment.zh}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={() => updatePrompt(toggleStyleChip(prompt, chip, i18n.language))}
                                >
                                    {i18n.language.toLowerCase().startsWith("en") ? chip.label.en : chip.label.zh}
                                </button>
                            );
                        })}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px]" style={{ color: theme.node.muted }}>{t("canvas.promptPanel.paramPresets", { defaultValue: "参数预设" })}</span>
                        {IMAGE_PARAM_PRESETS.map((preset) => (
                            <button
                                key={preset.id}
                                type="button"
                                className="rounded-full border px-2 py-0.5 text-[11px] transition hover:opacity-80"
                                style={{ borderColor: theme.toolbar.border, color: theme.node.text, background: "transparent" }}
                                title={`${preset.patch.size} · ${preset.patch.quality} · ×${preset.patch.count}`}
                                onMouseDown={(event) => event.stopPropagation()}
                                onClick={() => onConfigChange(node.id, { size: preset.patch.size, quality: preset.patch.quality, count: preset.patch.count })}
                            >
                                {i18n.language.toLowerCase().startsWith("en") ? preset.label.en : preset.label.zh}
                            </button>
                        ))}
                    </div>
                </div>
            ) : null}
            {mode === "image" && styleOpen ? (
                <div className="mt-1.5">
                    <CanvasStyleTemplatesBar prompt={prompt} onApply={updatePrompt} />
                </div>
            ) : null}
            <GenerationConfigHint config={config} className="mt-2" />
            {/* 底部行（UI 换新泳道 B，图2）：左模型胶囊「模型 · 比例 · 档位」（图片点击开图3参数
                弹层，模型选择在弹层顶部）；右数量 + 白色 Generate。画布无模型价格口径，
                Generate 不显示价格（不编造）。运行中保留红色停止显形。 */}
            <div className="mt-2.5 flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {mode === "image" ? (
                        <CanvasImageSettingsPopover
                            config={config}
                            placement="topLeft"
                            capsuleLabel={imageCapsuleLabel}
                            header={<ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="image" onMissingConfig={() => openConfigDialog(true)} fullWidth className="!h-11 !rounded-xl !px-3.5" />}
                            onConfigChange={(key, value) => onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : { [key]: value })}
                            onMissingConfig={() => openConfigDialog(true)}
                            onOpenChange={onImageSettingsOpenChange}
                        />
                    ) : mode === "video" ? (
                        <>
                            <CanvasVideoSettingsPopover
                                config={config}
                                capsuleLabel={videoCapsuleLabel}
                                header={<ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="video" onMissingConfig={() => openConfigDialog(true)} fullWidth className="!h-11 !rounded-xl !px-3.5" />}
                                onConfigChange={(key, value) => onConfigChange(node.id, videoConfigPatch(key, value))}
                                onInsertPrompt={(fragment, insertMode) => {
                                    const result = insertVideoPresetPrompt(prompt, fragment, insertMode, i18n.language);
                                    if (result.inserted) updatePrompt(result.prompt);
                                    return result.inserted;
                                }}
                            />
                        </>
                    ) : mode === "audio" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="audio" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasAudioSettingsPopover config={config} buttonClassName="!h-10 !max-w-[170px] !justify-start !rounded-full !px-3" onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))} />
                        </>
                    ) : (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="text" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasTextSettingsPopover config={config} count={node.metadata?.textCount || 1} onConfigChange={(key, value) => onConfigChange(node.id, textConfigPatch(key, value))} onCountChange={(textCount) => onConfigChange(node.id, { textCount })} />
                        </>
                    )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                    <Dropdown
                        trigger={["click"]}
                        menu={{
                            items: Array.from({ length: countMax }, (_, index) => index + 1).map((count) => ({
                                key: String(count),
                                label: `${count}x`,
                                onClick: () => onConfigChange(node.id, mode === "text" ? { textCount: count } : { count }),
                            })),
                            selectedKeys: [String(currentCount)],
                        }}
                    >
                        <button
                            type="button"
                            className="flex h-10 items-center gap-0.5 rounded-full px-2.5 text-[13px] font-semibold transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.node.text }}
                            title={mode === "audio" ? t("canvas.promptPanel.audioCountHint", { defaultValue: "一次生成多条，结果进同一节点堆叠翻页" }) : t("canvas.videoParams.count")}
                            aria-label={t("canvas.videoParams.count")}
                            onMouseDown={(event) => event.stopPropagation()}
                        >
                            {currentCount}x
                            <ChevronDown className="size-3.5 opacity-60" />
                        </button>
                    </Dropdown>
                    <button
                        type="button"
                        className="flex h-10 shrink-0 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold transition enabled:hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40"
                        style={
                            isRunning
                                ? { background: theme.error.strong, color: theme.node.panel }
                                : { background: theme.node.activeStroke, color: theme.node.panel }
                        }
                        disabled={!isRunning && (!prompt.trim() || Boolean(overLimit))}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={() => (isRunning ? onStop(node.id) : submit())}
                        title={isRunning ? t("canvas.promptPanel.stopGeneration") : overLimit && referenceLimitState ? t("canvas.referenceLimit.generateBlocked", { count: referenceLimitState.referenceCount, limit: overLimit.limit }) : t("canvas.promptPanel.generateWithShortcut")}
                        aria-label={isRunning ? t("canvas.promptPanel.stopGeneration") : overLimit && referenceLimitState ? t("canvas.referenceLimit.generateBlocked", { count: referenceLimitState.referenceCount, limit: overLimit.limit }) : t("canvas.promptPanel.generateWithShortcut")}
                    >
                        {isRunning ? (
                            <>
                                <LoaderCircle className="size-4 animate-spin" />
                                <Square className="size-3.5 fill-current" />
                                <span>{t("canvas.promptPanel.stop")}</span>
                            </>
                        ) : (
                            <>
                                <ArrowUp className="size-4" />
                                <span>{t("canvas.promptPanel.generate", { defaultValue: "生成" })}</span>
                            </>
                        )}
                    </button>
                </div>
            </div>
            {dubbingOpen ? <CanvasDubbingDialog node={node} open={dubbingOpen} onClose={() => setDubbingOpen(false)} /> : null}
            <Modal title={t("canvas.promptPanel.editorTitle")} open={expanded} centered width={expandedSize.width} footer={null} onCancel={() => setExpanded(false)} destroyOnHidden>
                <div data-canvas-no-zoom className="pt-2" onWheelCapture={(event) => event.stopPropagation()} onKeyDownCapture={handleExpandedKeyDownCapture}>
                    <CanvasNodeReferenceBar nodeId={node.id} nodes={nodes} connections={connections} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={(nodeId) => { setExpanded(false); onStartReferenceSelection?.(nodeId); }} onAddReference={onAddReference} annotation={referenceAnnotation} mode={mode} onFocusNode={onFocusNode} />
                    {renderReferenceLimitBar(() => {
                        if (!overLimit) return;
                        setExpanded(false);
                        submit({ referenceLimit: overLimit.limit });
                    })}
                    <CanvasPromptChipInput
                        value={prompt}
                        references={mentionReferences}
                        onChange={updatePrompt}
                        slash={{ mode, onApply: applySlash }}
                        className={`thin-scrollbar w-full cursor-text overflow-y-auto rounded-xl border p-4 text-[15px] leading-6 outline-none ${overLimit ? "mt-2" : ""}`}
                        style={{ background: "transparent", borderColor: theme.toolbar.border, color: theme.node.text, height: expandedSize.height }}
                        placeholder={t(`canvas.promptPanel.${mode === "image" && (hasImageContent || (isCharacter && Boolean(node.metadata?.content))) ? "editImage" : mode === "text" && hasTextContent ? "editText" : mode}`)}
                    />
                    <div
                        role="separator"
                        aria-label={t("canvas.promptPanel.resizeEditor")}
                        title={t("canvas.promptPanel.resizeEditor")}
                        data-expanded-resize-handle="true"
                        className="ml-auto mt-1 h-4 w-4 cursor-nwse-resize opacity-40 transition hover:opacity-90"
                        style={{ background: `linear-gradient(135deg, transparent 50%, ${theme.toolbar.border} 50%)` }}
                        onPointerDown={(event) => {
                            const startSize = expandedSize;
                            startResize(event, (dx, dy) =>
                                setExpandedSize({
                                    width: Math.min(window.innerWidth - 32, Math.max(420, startSize.width + dx * 2)),
                                    height: Math.min(window.innerHeight - 220, Math.max(240, startSize.height + dy)),
                                }),
                            );
                        }}
                    />
                </div>
            </Modal>
        </div>
    );
}

function defaultMode(type: CanvasNodeData["type"]): CanvasNodeGenerationMode {
    return type === CanvasNodeType.Text ? "text" : type === CanvasNodeType.Video ? "video" : type === CanvasNodeType.Audio ? "audio" : "image";
}

function buildNodeConfig(globalConfig: AiConfig, node: CanvasNodeData, mode: CanvasNodeGenerationMode): AiConfig {
    return {
        ...globalConfig,
        model: resolveModelForCapability(globalConfig, node.metadata?.model, mode),
        reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort,
        temperature: node.metadata?.temperature ?? globalConfig.temperature,
        topP: node.metadata?.topP ?? globalConfig.topP,
        maxTokens: node.metadata?.maxTokens ?? globalConfig.maxTokens,
        seed: node.metadata?.seed ?? globalConfig.seed,
        quality: node.metadata?.quality || globalConfig.quality || defaultConfig.quality,
        size: node.metadata?.size || globalConfig.size || defaultConfig.size,
        background: node.metadata?.background ?? globalConfig.background ?? defaultConfig.background,
        videoSeconds: node.metadata?.seconds || globalConfig.videoSeconds || defaultConfig.videoSeconds,
        vquality: node.metadata?.vquality || globalConfig.vquality || defaultConfig.vquality,
        videoGenerateAudio: node.metadata?.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node.metadata?.watermark || globalConfig.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node.metadata?.videoMode || globalConfig.videoMode || defaultConfig.videoMode,
        videoSubMode: node.metadata?.videoSubMode ?? globalConfig.videoSubMode,
        videoModelVersion: node.metadata?.videoModelVersion ?? globalConfig.videoModelVersion,
        videoMotionMode: node.metadata?.videoMotionMode ?? globalConfig.videoMotionMode,
        videoTtsSpeakerId: node.metadata?.videoTtsSpeakerId ?? globalConfig.videoTtsSpeakerId,
        videoTtsContent: node.metadata?.videoTtsContent ?? globalConfig.videoTtsContent,
        videoRestyleId: node.metadata?.videoRestyleId ?? globalConfig.videoRestyleId,
        videoOriginalSound: node.metadata?.videoOriginalSound ?? globalConfig.videoOriginalSound,
        videoKeyframeId: node.metadata?.videoKeyframeId ?? globalConfig.videoKeyframeId,
        videoMaskId: node.metadata?.videoMaskId ?? globalConfig.videoMaskId,
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        audioEmotion: node.metadata?.audioEmotion ?? globalConfig.audioEmotion,
        audioPitch: node.metadata?.audioPitch ?? globalConfig.audioPitch,
        audioVol: node.metadata?.audioVol ?? globalConfig.audioVol,
        audioModifyPitch: node.metadata?.audioModifyPitch ?? globalConfig.audioModifyPitch,
        audioModifyIntensity: node.metadata?.audioModifyIntensity ?? globalConfig.audioModifyIntensity,
        audioModifyTimbre: node.metadata?.audioModifyTimbre ?? globalConfig.audioModifyTimbre,
        audioSoundEffect: node.metadata?.audioSoundEffect ?? globalConfig.audioSoundEffect,
        count: String(node.metadata?.count || (mode === "image" ? globalConfig.canvasImageCount || globalConfig.count : globalConfig.count) || defaultConfig.count),
    };
}

function textConfigPatch(key: TextSettingKey, value: TextSettingValue): Partial<CanvasNodeMetadata> {
    if (key === "reasoningEffort") return { reasoningEffort: value as CanvasNodeMetadata["reasoningEffort"] };
    if (key === "seed") return { seed: value === undefined ? "" : String(value) };
    return { [key]: value } as Partial<CanvasNodeMetadata>;
}

function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "count") return { count: Number(value) || 1 };
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoMode") return { videoMode: value };
    return { [key]: value };
}

function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    // CanvasAudioSettingKey 与节点 metadata 字段同名（含 MiniMax 语音参数），直落同名字段。
    return { [key]: value };
}

/**
 * 快捷菜单（UI 换新泳道 B，图5）：角色三视图 / 产品设定图 / 多机位九宫格 / 360° 全景查看。
 * 前三项接既有能力（slash characterTurnaround、image-presets productSheet、slash
 * multiAngleGrid），语义与 slash 一致：预填提示词供核对，不自动生成。全景接既有
 * panoramaViewNode（右键菜单同源）；节点无图片内容或宿主未接线时禁用并明示原因，不做假入口。
 */
function CanvasQuickActionsMenu({
    theme,
    hasImageContent,
    panoramaAvailable,
    onCharacterSheet,
    onProductSheet,
    onMultiAngleGrid,
    onPanorama,
}: {
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    hasImageContent: boolean;
    panoramaAvailable: boolean;
    onCharacterSheet: () => void;
    onProductSheet: () => void;
    onMultiAngleGrid: () => void;
    onPanorama: () => void;
}) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const items = [
        { id: "character", icon: <User className="size-4" />, label: t("canvas.quickActions.characterSheet", { defaultValue: "角色三视图" }), disabled: false, title: undefined as string | undefined, onClick: onCharacterSheet },
        { id: "product", icon: <Package className="size-4" />, label: t("canvas.quickActions.productSheet", { defaultValue: "产品/道具设定图" }), disabled: false, title: undefined as string | undefined, onClick: onProductSheet },
        { id: "multiAngle", icon: <Grid3x3 className="size-4" />, label: t("canvas.quickActions.multiAngleGrid", { defaultValue: "多机位九宫格" }), disabled: false, title: undefined as string | undefined, onClick: onMultiAngleGrid },
        {
            id: "panorama",
            icon: <Globe className="size-4" />,
            label: t("canvas.contextMenu.panoramaView", { defaultValue: "全景查看" }),
            disabled: !panoramaAvailable || !hasImageContent,
            title: !panoramaAvailable
                ? t("canvas.quickActions.panoramaUnavailable", { defaultValue: "全景查看入口未接线" })
                : !hasImageContent
                  ? t("canvas.quickActions.panoramaNeedsImage", { defaultValue: "节点有图片后才能全景查看" })
                  : undefined,
            onClick: onPanorama,
        },
    ];
    return (
        <span className="relative shrink-0">
            <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={open}
                className="grid size-9 place-items-center rounded-xl transition hover:opacity-85"
                style={{ background: open ? theme.toolbar.activeBg : theme.node.fill, color: theme.node.text }}
                title={t("canvas.quickActions.title", { defaultValue: "快捷生成" })}
                aria-label={t("canvas.quickActions.title", { defaultValue: "快捷生成" })}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={() => setOpen(!open)}
            >
                <LayoutGrid className="size-4" />
            </button>
            {open ? (
                <>
                    <span className="fixed inset-0 z-[1190]" onMouseDown={(event) => (event.stopPropagation(), setOpen(false))} />
                    <span
                        role="menu"
                        className="absolute bottom-full left-0 z-[1200] mb-2 block w-56 rounded-2xl border p-1.5 shadow-2xl"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        onMouseDown={(event) => event.stopPropagation()}
                    >
                        {items.map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                role="menuitem"
                                disabled={item.disabled}
                                title={item.title}
                                className="flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left text-[13px] font-medium transition enabled:hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:enabled:hover:bg-white/10"
                                onClick={() => {
                                    setOpen(false);
                                    item.onClick();
                                }}
                            >
                                <span className="grid size-8 shrink-0 place-items-center rounded-lg" style={{ background: theme.node.fill }}>
                                    {item.icon}
                                </span>
                                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                            </button>
                        ))}
                    </span>
                </>
            ) : null}
        </span>
    );
}
