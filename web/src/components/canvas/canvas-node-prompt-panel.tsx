import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowUp, Clapperboard, LoaderCircle, Maximize2, Mic, Square } from "lucide-react";
import { Button, Modal, Tooltip } from "antd";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { defaultConfig, resolveModelForCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { GenerationConfigHint } from "./generation-config-hint";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { CanvasPromptLibrary } from "./canvas-prompt-library";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasPromptChipInput } from "./canvas-prompt-chip-input";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import { CanvasTextSettingsPopover } from "./canvas-text-settings-popover";
import type { TextSettingKey, TextSettingValue } from "@/components/text-settings-panel";
import { CanvasNodeType, type CanvasConnection, type CanvasGenerationMode, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import { resolveReferenceRoleOwner, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { sanitizeReferenceOrder, sanitizeReferenceRoles } from "@/lib/canvas/reference-roles";
import { CanvasNodeReferenceBar, type CanvasReferenceAnnotation } from "./canvas-node-reference-bar";
import { CanvasDubbingDialog } from "./canvas-dubbing-dialog";

export type CanvasNodeGenerationMode = CanvasGenerationMode;

type CanvasNodePromptPanelProps = {
    node: CanvasNodeData;
    isRunning: boolean;
    onPromptChange: (nodeId: string, prompt: string) => void;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => void;
    onGenerate: (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => void;
    onStop: (nodeId: string) => void;
    mentionReferences?: CanvasResourceReference[];
    nodes: CanvasNodeData[];
    connections?: CanvasConnection[];
    connectedNodes?: CanvasNodeData[];
    onDisconnectReference?: (fromNodeId: string, toNodeId: string) => void;
    onStartReferenceSelection?: (nodeId: string) => void;
    onImageSettingsOpenChange?: (open: boolean) => void;
    onFocusNode?: (nodeId: string) => void;
    modeOverride?: CanvasNodeGenerationMode; // Plugin nodes set their generation type through useBuiltinPanel.mode.
};

export function CanvasNodePromptPanel({ node, nodes, connections = [], isRunning, onPromptChange, onConfigChange, onGenerate, onStop, mentionReferences = [], connectedNodes = [], onDisconnectReference, onStartReferenceSelection, onImageSettingsOpenChange, onFocusNode, modeOverride }: CanvasNodePromptPanelProps) {
    const { t } = useTranslation();
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const mode = modeOverride ?? defaultMode(node.type);
    const config = buildNodeConfig(globalConfig, node, mode);
    const configReady = isAiConfigReady(config, config.model);
    const hasTextContent = node.type === CanvasNodeType.Text && Boolean(node.metadata?.content?.trim());
    const hasImageContent = node.type === CanvasNodeType.Image && Boolean(node.metadata?.content);
    const isEditingExistingContent = hasTextContent || hasImageContent;
    const [prompt, setPrompt] = useState(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
    const [expanded, setExpanded] = useState(false);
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
    const [dubbingOpen, setDubbingOpen] = useState(false);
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

    const submit = () => {
        const text = prompt.trim();
        if (!text || isRunning) return;
        // 渠道未就绪时发送前拦截：打开配置弹窗并靠面板内的常驻引导说明原因，不让请求发出去撞失败。
        if (!configReady) {
            openConfigDialog(true);
            return;
        }
        onGenerate(node.id, mode, text);
    };

    const openExpandedEditor = () => {
        setExpanded(true);
    };

    return (
        <div
            data-canvas-no-zoom
            className="rounded-2xl border p-3 shadow-2xl backdrop-blur"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            {/* @ 提及排除只在配置节点 composer 路径生效，本面板不传 mentionText：直连条目按 mode 判定，
                配置展开条目是上次输入（previous 置灰），与生成侧口径一致。 */}
            <CanvasNodeReferenceBar nodeId={node.id} nodes={nodes} connections={connections} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={onStartReferenceSelection} annotation={referenceAnnotation} mode={mode} onFocusNode={onFocusNode} />
            <CanvasPromptChipInput
                value={prompt}
                references={mentionReferences}
                onChange={updatePrompt}
                onSubmit={submit}
                className="thin-scrollbar w-full cursor-text resize-none rounded-xl px-3 py-2 text-sm leading-5 outline-none"
                style={{ background: "transparent", color: theme.node.text, height: editorHeight }}
                placeholder={t(`canvas.promptPanel.${mode === "image" && hasImageContent ? "editImage" : mode === "text" && hasTextContent ? "editText" : mode}`)}
            />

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

            <GenerationConfigHint config={config} className="mt-2" />
            <div className="mt-2 flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <Tooltip title={t("canvas.promptPanel.expandEditor")}>
                        <Button type="text" className="!h-8 !w-8 !min-w-8 shrink-0 !rounded-full !bg-transparent !p-0" style={{ color: theme.node.text }} icon={<Maximize2 className="size-3.5" />} onClick={openExpandedEditor} aria-label={t("canvas.promptPanel.expandEditor")} />
                    </Tooltip>
                    <CanvasPromptLibrary onSelect={updatePrompt} />
                    {canDub ? (
                        <Tooltip title={t("canvas.dubbing.button")}>
                            <Button type="text" className="!h-8 !min-w-8 shrink-0 !rounded-full !bg-transparent !px-2" style={{ color: theme.node.text }} icon={<Mic className="size-3.5" />} onClick={() => setDubbingOpen(true)} aria-label={t("canvas.dubbing.button")}>
                                <span className="text-xs">{t("canvas.dubbing.button")}</span>
                            </Button>
                        </Tooltip>
                    ) : null}
                    {mode === "image" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="image" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasImageSettingsPopover
                                config={config}
                                placement="topLeft"
                                buttonClassName="!h-10 !max-w-[170px] !justify-start !rounded-full !px-3"
                                onConfigChange={(key, value) => onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : { [key]: value })}
                                onMissingConfig={() => openConfigDialog(true)}
                                onOpenChange={onImageSettingsOpenChange}
                            />
                        </>
                    ) : mode === "video" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="video" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasVideoSettingsPopover config={config} buttonClassName="!h-10 !max-w-[220px] !justify-start !rounded-full !px-3" onConfigChange={(key, value) => onConfigChange(node.id, videoConfigPatch(key, value))} />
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
                <Button
                    type="primary"
                    className="!h-10 !min-w-16 shrink-0 !rounded-full !px-3"
                    danger={isRunning}
                    disabled={!isRunning && !prompt.trim()}
                    onClick={() => (isRunning ? onStop(node.id) : submit())}
                    aria-label={t(isRunning ? "canvas.promptPanel.stopGeneration" : "canvas.promptPanel.generate")}
                >
                    <span className="flex items-center gap-1.5">
                        {isRunning ? (
                            <>
                                <LoaderCircle className="size-4 animate-spin" />
                                <Square className="size-3.5 fill-current" />
                                <span className="text-xs font-medium">{t("canvas.promptPanel.stop")}</span>
                            </>
                        ) : (
                            <ArrowUp className="size-4" />
                        )}
                    </span>
                </Button>
            </div>
            {dubbingOpen ? <CanvasDubbingDialog node={node} open={dubbingOpen} onClose={() => setDubbingOpen(false)} /> : null}
            <Modal title={t("canvas.promptPanel.editorTitle")} open={expanded} centered width={expandedSize.width} footer={null} onCancel={() => setExpanded(false)} destroyOnHidden>
                <div data-canvas-no-zoom className="pt-2" onWheelCapture={(event) => event.stopPropagation()}>
                    <CanvasNodeReferenceBar nodeId={node.id} nodes={nodes} connections={connections} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={(nodeId) => { setExpanded(false); onStartReferenceSelection?.(nodeId); }} annotation={referenceAnnotation} mode={mode} onFocusNode={onFocusNode} />
                    <CanvasPromptChipInput
                        value={prompt}
                        references={mentionReferences}
                        onChange={updatePrompt}
                        className="thin-scrollbar w-full cursor-text overflow-y-auto rounded-xl border p-4 text-[15px] leading-6 outline-none"
                        style={{ background: "transparent", borderColor: theme.toolbar.border, color: theme.node.text, height: expandedSize.height }}
                        placeholder={t(`canvas.promptPanel.${mode === "image" && hasImageContent ? "editImage" : mode === "text" && hasTextContent ? "editText" : mode}`)}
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
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        count: String(node.metadata?.count || (mode === "image" ? globalConfig.canvasImageCount || globalConfig.count : globalConfig.count) || defaultConfig.count),
    };
}

function textConfigPatch(key: TextSettingKey, value: TextSettingValue): Partial<CanvasNodeMetadata> {
    if (key === "reasoningEffort") return { reasoningEffort: value as CanvasNodeMetadata["reasoningEffort"] };
    if (key === "seed") return { seed: value === undefined ? "" : String(value) };
    return { [key]: value } as Partial<CanvasNodeMetadata>;
}

function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoMode") return { videoMode: value };
    return { [key]: value };
}

function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    if (key === "audioVoice") return { audioVoice: value };
    if (key === "audioFormat") return { audioFormat: value };
    if (key === "audioSpeed") return { audioSpeed: value };
    return { audioInstructions: value };
}
