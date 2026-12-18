import { useEffect, useMemo, useRef, useState } from "react";
import { Input, Modal } from "antd";
import { Check, Clapperboard, Crosshair, Download, Film, Layers, PenLine, ScrollText, Trash2, Users, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { canvasThemes } from "@/lib/canvas-theme";
import { buildGenerationConfig } from "@/lib/canvas/canvas-generation-helpers";
import { createCanvasNode } from "@/lib/canvas/canvas-node-factory";
import { applyStoryboardStepConfirmation, deriveStoryboardStageViews, findStoryboardMirrorNodes, type StoryboardShotMirror } from "@/lib/canvas/storyboard-mirror";
import { clampStoryboardShotDurationSeconds, postprocessStoryboardMirror, type StoryboardShotDraft } from "@/lib/canvas/storyboard-postprocess";
import { buildStoryboardDraftFromScript, mergeRuleDraftIssues, toStoryboardShots, validateRuleDraft, type RuleDraft, type RuleIssue } from "@/lib/canvas/storyboard-rule-engine";
import { analyzeVideoBreakdown, resolveVideoNodeSource, type BreakdownProgress } from "@/lib/canvas/video-breakdown-source";
import { buildBreakdownMirrorShots, formatTimecode, type BreakdownShot } from "@/lib/canvas/video-breakdown";
import { buildMaterialPackFromBreakdown, buildMaterialPackFromStoryboard, downloadMaterialPack } from "@/lib/canvas/breakdown-material-pack";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import {
    downloadScriptCsv,
    loadScriptPresets,
    planScriptEntry,
    removeScriptPreset,
    sanitizeScriptParams,
    saveScriptPresets,
    upsertScriptPreset,
    SCRIPT_ASPECT_RATIOS,
    SCRIPT_CSV_HEADERS,
    SCRIPT_ENTRY_KINDS,
    type ScriptEntryKind,
    type ScriptParams,
    type ScriptPreset,
} from "@/lib/canvas/script-entry";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

const WARNING_COLOR = "#f59e0b";

type RuleDraftPreview = {
    draft: RuleDraft;
    issues: RuleIssue[];
    shots: StoryboardShotMirror[];
    sceneCount: number;
};

/**
 * 草稿场数：规则草稿若自带 scenes 数组以它为准；否则按转换后镜头的 sceneRef 去重数估算；
 * 两者都没有时，有镜头记 1 场、无镜头记 0 场。只用于预览文案，不参与写入。
 */
function countRuleDraftScenes(draft: RuleDraft, shots: readonly StoryboardShotMirror[]): number {
    // 引擎的 sceneCount 是权威场数（M2 集成时对齐：RuleDraft 无 scenes 数组字段）。
    if (typeof draft.sceneCount === "number" && draft.sceneCount > 0) return draft.sceneCount;
    const refs = new Set(shots.map((shot) => shot.sceneRef).filter((ref): ref is string => Boolean(ref)));
    if (refs.size > 0) return refs.size;
    return shots.length > 0 ? 1 : 0;
}

type StoryboardStagePanelProps = {
    /** 当前画布的节点列表（页面本地状态，与 project.tsx 的 nodes 同源）。 */
    nodes: CanvasNodeData[];
    /** 确认/撤销后把新节点列表交回页面写回（页面 setNodes），组件不直接碰 store，避免与页面本地状态互覆。 */
    onNodesChange: (nodes: CanvasNodeData[]) => void;
    /** 剧本入口连入已有角色节点时需要连线集；未传则入口只建节点不连线。 */
    connections?: CanvasConnection[];
    onConnectionsChange?: (connections: CanvasConnection[]) => void;
    /** 可选：定位到分镜表节点。 */
    onFocusNode?: (nodeId: string) => void;
    /** 受控弹出层：是否展开由外部 chrome（左轨）控制，关闭走 onClose。 */
    open: boolean;
    onClose: () => void;
};

/**
 * 分镜阶段面板：消费分镜表节点 metadata.storyboard 镜像，展示 Step 0-5 的派生进度，
 * 并给 1/3/5 三个确认型 Step 提供确认/撤销入口（写入走 storyboard-mirror 的唯一写入 API）。
 * 画布上没有有效镜像节点时不渲染；镜像在但还没有镜头时照常渲染阶段行并显示空镜头提示。
 */
export function StoryboardStagePanel({ nodes, onNodesChange, connections = [], onConnectionsChange, onFocusNode, open, onClose }: StoryboardStagePanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

    const boards = useMemo(() => findStoryboardMirrorNodes(nodes), [nodes]);
    const nodeExists = useMemo(() => {
        const ids = new Set(nodes.map((node) => node.id));
        return (id: string) => ids.has(id);
    }, [nodes]);
    const board = boards.find((item) => item.node.id === selectedNodeId) || boards[0];
    const views = useMemo(() => (board ? deriveStoryboardStageViews(board.mirror, nodeExists) : []), [board, nodeExists]);

    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };
    const flatButton = "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10";

    // 「从剧本生成草稿」（M2）：粘贴剧本 → 本地规则引擎出草稿 + 质检 → 过后处理写回镜像，全程不调 LLM/网络。
    // 以下新文案暂用中文字面量，待集成方补 i18n key（canvas.storyboardPanel.draft.*，清单见本次交付报告），补后替换。
    const [draftOpen, setDraftOpen] = useState(false);
    const [scriptText, setScriptText] = useState("");
    const [draftPreview, setDraftPreview] = useState<RuleDraftPreview | null>(null);
    const [overwriteArmed, setOverwriteArmed] = useState(false);
    const draftHasError = draftPreview?.issues.some((issue) => issue.level === "error") ?? false;
    // 无 board 时主按钮改为「新建分镜表并写入」，禁用口径不变：无预览、有 error、0 镜头都禁用。
    const draftWriteDisabled = !draftPreview || draftHasError || draftPreview.shots.length === 0;

    const closeDraftModal = () => {
        setDraftOpen(false);
        setScriptText("");
        setDraftPreview(null);
        setOverwriteArmed(false);
    };

    const generateDraftPreview = () => {
        const draft = buildStoryboardDraftFromScript(scriptText);
        // 预览质检用合并结果：引擎 issues 在前（含点名被舍弃者的 speaker-overflow 阻断），
        // validate 对成稿镜头的复检去重追加；只用 validate 的结果会丢掉引擎问题（PT-042）。
        const issues = mergeRuleDraftIssues(draft.issues, validateRuleDraft(draft.shots));
        const shots = toStoryboardShots(draft);
        setDraftPreview({ draft, issues, shots, sceneCount: countRuleDraftScenes(draft, shots) });
        setOverwriteArmed(false);
    };

    // 落稿写回（草稿/拉片共用）：后处理与 Agent 写路径同口径——canvas-agent-ops 的
    // postprocessStoryboardMetadata 未导出，但其内部正是调 postprocessStoryboardMirror(prev, next)，
    // prev 为当前节点校验后的镜像；这里的 board.mirror 同出 validateStoryboardMirror，等价。
    // step/confirmedSteps 原样保留，只替换 shots；id 分配/景别归一/时长钳制与产物引用的
    // 指纹继承都由该后处理层负责。
    const applyShotsToExistingBoard = (shots: StoryboardShotDraft[]) => {
        if (!board) return;
        const { mirror: nextMirror } = postprocessStoryboardMirror(board.mirror, {
            version: 1,
            step: board.mirror.step,
            confirmedSteps: board.mirror.confirmedSteps,
            shots,
        });
        onNodesChange(nodes.map((item) => (item.id === board.node.id ? { ...item, metadata: { ...item.metadata, storyboard: nextMirror } } : item)));
    };

    const createBoardWithShots = (shots: StoryboardShotDraft[]) => {
        // 无旧镜像：prev 传 null（postprocess 签名允许），step/confirmedSteps 从空镜像起步，只带 shots；
        // id 分配/景别归一/时长钳制与有 board 时同走后处理层，保证两条写路径产物口径一致。
        const { mirror: nextMirror } = postprocessStoryboardMirror(null, {
            version: 1,
            step: 0,
            confirmedSteps: [],
            shots,
        });
        // 落点是启发式：贴现有节点包围盒左上角再向左上让 40px，空画布落 (80, 80)——只是初始位置，用户可拖动。
        // createCanvasNode 的 position 是中心点，故按文本节点规格把左上角换算成中心。
        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
        const topLeftX = nodes.length ? Math.min(...nodes.map((item) => item.position.x)) - 40 : 80;
        const topLeftY = nodes.length ? Math.min(...nodes.map((item) => item.position.y)) - 40 : 80;
        const created = createCanvasNode(CanvasNodeType.Text, { x: topLeftX + spec.width / 2, y: topLeftY + spec.height / 2 }, { storyboard: nextMirror });
        // 标题是节点顶层字段（不在 metadata 里），建后覆盖工厂默认标题。
        const newNode: CanvasNodeData = { ...created, title: t("canvas.storyboardPanel.draft.boardTitle") };
        // 建节点与写 shots 合并为一次 onNodesChange，避免中间态（空分镜表节点）被单独落盘。
        onNodesChange([...nodes, newNode]);
    };

    const writeDraftToBoard = () => {
        if (!board || !draftPreview || draftHasError || draftPreview.shots.length === 0) return;
        // 已有镜头时第一次点击只 arm 二次确认，第二次才真正覆盖（确认文案在预览区内展示）。
        if (board.mirror.shots.length > 0 && !overwriteArmed) {
            setOverwriteArmed(true);
            return;
        }
        applyShotsToExistingBoard(draftPreview.shots);
        closeDraftModal();
    };

    const createBoardAndWriteDraft = () => {
        if (board || !draftPreview || draftHasError || draftPreview.shots.length === 0) return;
        createBoardWithShots(draftPreview.shots);
        closeDraftModal();
    };

    // 剧本空状态入口（泳道A）：只建节点/填指令/连已有角色，不自动调用模型；
    // 生成必须由用户选中指令节点后在面板明确点生成。
    const scriptParams: ScriptParams = sanitizeScriptParams(board?.node.metadata?.scriptParams);
    const [presets, setPresets] = useState<ScriptPreset[]>([]);
    const [presetName, setPresetName] = useState("");
    const [presetError, setPresetError] = useState("");
    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        loadScriptPresets()
            .then((result) => {
                if (cancelled) return;
                setPresets(result.presets);
                setPresetError(result.corrupt ? t("canvas.storyboardPanel.params.presetCorrupt") : "");
            })
            .catch((error) => {
                if (!cancelled) setPresetError(t("canvas.storyboardPanel.params.presetLoadFailed", { error: error instanceof Error ? error.message : String(error) }));
            });
        return () => {
            cancelled = true;
        };
        // t 随语言变化重读无害；只在打开时加载一次。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const applyScriptEntry = (kind: ScriptEntryKind) => {
        const plan = planScriptEntry(kind, nodes, scriptParams);
        const anchorX = board ? board.node.position.x : nodes.length ? Math.min(...nodes.map((item) => item.position.x)) - 40 : 80;
        const anchorY = board ? board.node.position.y + board.node.height + 40 : nodes.length ? Math.min(...nodes.map((item) => item.position.y)) - 40 : 80;
        let cursorX = anchorX;
        const created: CanvasNodeData[] = plan.nodes.map((item) => {
            const spec = NODE_DEFAULT_SIZE[item.type];
            const metadata = item.storyboardEmpty ? { storyboard: { version: 1 as const, step: 0, confirmedSteps: [], shots: [] }, scriptParams } : item.type === CanvasNodeType.Text ? { content: item.content, prompt: item.content } : {};
            const createdNode = { ...createCanvasNode(item.type, { x: cursorX + spec.width / 2, y: anchorY + spec.height / 2 }, metadata), title: t(`canvas.storyboardPanel.entry.nodeTitle.${item.titleKey}`) };
            cursorX += spec.width + 40;
            return createdNode;
        });
        onNodesChange([...nodes, ...created]);
        const instructionNode = created[created.length - 1];
        if (onConnectionsChange && instructionNode && plan.connectCharacterIds.length) {
            const existing = new Set(connections.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`));
            const added = plan.connectCharacterIds.filter((id) => !existing.has(`${id}->${instructionNode.id}`)).map((id) => ({ id: `conn-${Date.now()}-${id}`, fromNodeId: id, toNodeId: instructionNode.id }));
            if (added.length) onConnectionsChange([...connections, ...added]);
        }
        if (instructionNode) onFocusNode?.(instructionNode.id);
    };

    const entryIcons: Record<ScriptEntryKind, React.ReactNode> = {
        characterStoryboard: <Users className="size-3.5" />,
        writeOwn: <PenLine className="size-3.5" />,
        longFormEpisodes: <Layers className="size-3.5" />,
    };
    const entryButtons = (
        <div className="px-3 pb-2">
            <div className="flex flex-wrap items-center gap-1">
                {SCRIPT_ENTRY_KINDS.map((kind) => (
                    <button key={kind} type="button" className={flatButton} style={{ color: theme.toolbar.item }} onClick={() => applyScriptEntry(kind)}>
                        {entryIcons[kind]}
                        {t(`canvas.storyboardPanel.entry.${kind}`)}
                    </button>
                ))}
            </div>
            <p className="pt-1 text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                {t("canvas.storyboardPanel.entry.hint")}
            </p>
        </div>
    );

    const updateScriptParams = (patch: Partial<ScriptParams>) => {
        if (!board) return;
        const next = sanitizeScriptParams({ ...scriptParams, ...patch });
        onNodesChange(nodes.map((item) => (item.id === board.node.id ? { ...item, metadata: { ...item.metadata, scriptParams: next } } : item)));
    };

    const persistPresets = async (next: ScriptPreset[]) => {
        setPresets(next);
        try {
            await saveScriptPresets(next);
            setPresetError("");
        } catch (error) {
            setPresetError(t("canvas.storyboardPanel.params.presetSaveFailed", { error: error instanceof Error ? error.message : String(error) }));
        }
    };

    const exportCsv = () => {
        if (!board) return;
        const headers = SCRIPT_CSV_HEADERS.map((key) => t(`canvas.storyboardPanel.csv.headers.${key}`));
        downloadScriptCsv(nodes, board.node.title || t("canvas.storyboardPanel.draft.boardTitle"), headers);
    };

    const draftModal = (
        <Modal title={t("canvas.storyboardPanel.draft.title")} open={draftOpen} onCancel={closeDraftModal} footer={null} width={640}>
            <div className="flex flex-col gap-3 pt-1">
                <Input.TextArea
                    value={scriptText}
                    rows={10}
                    placeholder={t("canvas.storyboardPanel.draft.placeholder")}
                    onChange={(event) => {
                        setScriptText(event.target.value);
                        // 文本改了旧预览即作废，避免把上一版剧本的草稿写进画布。
                        setDraftPreview(null);
                        setOverwriteArmed(false);
                    }}
                />
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        className="rounded-md px-2.5 py-1 text-xs transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                        style={{ background: theme.toolbar.activeBg, color: theme.node.text }}
                        disabled={!scriptText.trim()}
                        onClick={generateDraftPreview}
                    >
                        {t("canvas.storyboardPanel.draft.generate")}
                    </button>
                    {board ? (
                        <span className="text-[11px]" style={{ color: theme.node.muted }}>
                            {t("canvas.storyboardPanel.draft.target", { title: board.node.title, count: board.mirror.shots.length })}
                        </span>
                    ) : null}
                </div>

                {!board ? (
                    <p className="text-xs leading-relaxed" style={{ color: WARNING_COLOR }}>
                        {t("canvas.storyboardPanel.draft.noBoardCreate")}
                    </p>
                ) : null}

                {draftPreview ? (
                    <div className="flex flex-col gap-2">
                        <div className="text-xs" style={{ color: theme.node.text }}>
                            {t("canvas.storyboardPanel.draft.summary", { shots: draftPreview.shots.length, scenes: draftPreview.sceneCount })}
                            {draftHasError ? (
                                <span className="ml-2" style={{ color: theme.error.strong }}>
                                    {t("canvas.storyboardPanel.draft.errorBlock", { count: draftPreview.issues.filter((issue) => issue.level === "error").length })}
                                </span>
                            ) : null}
                        </div>
                        {draftPreview.shots.length === 0 ? (
                            <p className="text-xs" style={{ color: WARNING_COLOR }}>
                                {t("canvas.storyboardPanel.draft.noShots")}
                            </p>
                        ) : null}
                        {draftPreview.issues.length ? (
                            <div className="flex max-h-44 flex-col gap-1 overflow-y-auto">
                                {draftPreview.issues.map((issue, index) => {
                                    const where = [
                                        typeof issue.sceneIndex === "number" ? t("canvas.storyboardPanel.draft.scenePrefix", { n: issue.sceneIndex + 1 }) : null,
                                        typeof issue.shotNo === "number" ? t("canvas.storyboardPanel.draft.shotPrefix", { n: issue.shotNo }) : null,
                                    ]
                                        .filter(Boolean)
                                        .join(" · ");
                                    return (
                                        <p key={index} className="text-[11px] leading-relaxed" style={{ color: issue.level === "error" ? theme.error.strong : WARNING_COLOR }}>
                                            {where ? `${where}：` : ""}
                                            {issue.message}
                                        </p>
                                    );
                                })}
                            </div>
                        ) : (
                            <p className="text-[11px]" style={{ color: theme.node.muted }}>
                                {t("canvas.storyboardPanel.draft.qcPassed")}
                            </p>
                        )}
                        {overwriteArmed && board ? (
                            <p className="text-xs leading-relaxed" style={{ color: WARNING_COLOR }}>
                                {t("canvas.storyboardPanel.draft.overwriteWarning", { count: board.mirror.shots.length })}
                            </p>
                        ) : null}
                    </div>
                ) : null}

                <div className="flex justify-end gap-2">
                    <button type="button" className="rounded-md px-2.5 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={closeDraftModal}>
                        {t("canvas.storyboardPanel.draft.cancel")}
                    </button>
                    <button
                        type="button"
                        className="rounded-md px-2.5 py-1 text-xs transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                        style={{ background: theme.toolbar.activeBg, color: theme.node.text }}
                        disabled={draftWriteDisabled}
                        onClick={board ? writeDraftToBoard : createBoardAndWriteDraft}
                    >
                        {board ? (overwriteArmed ? t("canvas.storyboardPanel.draft.confirmOverwrite") : t("canvas.storyboardPanel.draft.write")) : t("canvas.storyboardPanel.draft.createAndWrite")}
                    </button>
                </div>
            </div>
        </Modal>
    );

    // 「参考视频拆解（拉片）」（A3）：选画布上的视频节点或上传文件 → 本地抽帧差分切分 →
    // 逐镜截代表帧经既有 vision 通道（requestImageQuestion + text 口径 config）分析 →
    // 拆解稿在弹窗里逐镜可看（实测时长），用户确认后才走与草稿同一后处理落稿，不经确认不落稿。
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const [bdOpen, setBdOpen] = useState(false);
    const [bdNodeId, setBdNodeId] = useState<string | null>(null);
    const [bdUpload, setBdUpload] = useState<{ url: string; name: string } | null>(null);
    const [bdPhase, setBdPhase] = useState<"idle" | "sampling" | "analyzing" | "done" | "error">("idle");
    const [bdProgress, setBdProgress] = useState({ done: 0, total: 0 });
    const [bdShots, setBdShots] = useState<BreakdownShot[]>([]);
    const [bdError, setBdError] = useState("");
    const [bdOverwriteArmed, setBdOverwriteArmed] = useState(false);
    const bdRunRef = useRef(0);
    const bdFileInputRef = useRef<HTMLInputElement | null>(null);

    const bdCandidates = useMemo(() => nodes.filter((node) => node.type === CanvasNodeType.Video && (node.metadata?.storageKey || node.metadata?.content)), [nodes]);
    const bdRunning = bdPhase === "sampling" || bdPhase === "analyzing";
    const bdHasSource = Boolean(bdUpload) || bdCandidates.some((node) => node.id === bdNodeId);
    const bdWriteDisabled = bdPhase !== "done" || bdShots.length === 0;

    const closeBreakdownModal = () => {
        bdRunRef.current += 1; // 进行中的拆解靠 run 号自检作废，不回写状态
        setBdOpen(false);
        setBdPhase("idle");
        setBdShots([]);
        setBdError("");
        setBdOverwriteArmed(false);
        if (bdUpload) URL.revokeObjectURL(bdUpload.url);
        setBdUpload(null);
    };

    const openBreakdownModal = () => {
        setBdNodeId((current) => (current && bdCandidates.some((node) => node.id === current) ? current : (bdCandidates[0]?.id ?? null)));
        setBdOpen(true);
    };

    const resetBreakdownResult = () => {
        setBdShots([]);
        setBdPhase("idle");
        setBdError("");
        setBdOverwriteArmed(false);
    };

    const startBreakdown = async () => {
        const node = bdUpload ? null : bdCandidates.find((item) => item.id === bdNodeId);
        if (!bdUpload && !node) return;
        const visionConfig = buildGenerationConfig(effectiveConfig, undefined, "text");
        if (!isAiConfigReady(visionConfig, visionConfig.model)) {
            setBdPhase("error");
            setBdError(t("canvas.storyboardPanel.breakdown.modelNotReady"));
            return;
        }
        const run = ++bdRunRef.current;
        const isCancelled = () => bdRunRef.current !== run;
        setBdPhase("sampling");
        setBdProgress({ done: 0, total: 0 });
        setBdShots([]);
        setBdError("");
        setBdOverwriteArmed(false);
        let release: (() => void) | undefined;
        try {
            let sourceUrl = bdUpload?.url || "";
            if (node) {
                const resolved = await resolveVideoNodeSource(node);
                sourceUrl = resolved.url;
                release = resolved.release;
            }
            if (!sourceUrl) throw new Error("Empty video source");
            const shots = await analyzeVideoBreakdown(sourceUrl, visionConfig, {
                isCancelled,
                onProgress: (progress: BreakdownProgress) => {
                    if (isCancelled()) return;
                    setBdPhase(progress.phase);
                    setBdProgress({ done: progress.done, total: progress.total });
                },
            });
            if (isCancelled()) return;
            setBdShots(shots);
            setBdPhase("done");
        } catch (error) {
            if (isCancelled()) return;
            setBdPhase("error");
            setBdError(t("canvas.storyboardPanel.breakdown.loadError", { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            release?.();
        }
    };

    const writeBreakdownToBoard = () => {
        if (!board || bdWriteDisabled) return;
        if (board.mirror.shots.length > 0 && !bdOverwriteArmed) {
            setBdOverwriteArmed(true);
            return;
        }
        applyShotsToExistingBoard(buildBreakdownMirrorShots(bdShots));
        closeBreakdownModal();
    };

    const createBoardAndWriteBreakdown = () => {
        if (board || bdWriteDisabled) return;
        createBoardWithShots(buildBreakdownMirrorShots(bdShots));
        closeBreakdownModal();
    };

    const breakdownModal = (
        <Modal title={t("canvas.storyboardPanel.breakdown.title")} open={bdOpen} onCancel={closeBreakdownModal} footer={null} width={680}>
            <div className="flex flex-col gap-3 pt-1">
                <div className="flex flex-col gap-1.5">
                    <span className="text-xs" style={{ color: theme.node.muted }}>
                        {t("canvas.storyboardPanel.breakdown.pickSource")}
                    </span>
                    {bdCandidates.length === 0 && !bdUpload ? (
                        <p className="text-[11px]" style={{ color: theme.node.muted }}>
                            {t("canvas.storyboardPanel.breakdown.noVideoNodes")}
                        </p>
                    ) : null}
                    {bdCandidates.map((node) => (
                        <button
                            key={node.id}
                            type="button"
                            disabled={bdRunning}
                            className="flex items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                            style={!bdUpload && bdNodeId === node.id ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.text }}
                            onClick={() => {
                                setBdUpload(null);
                                setBdNodeId(node.id);
                                resetBreakdownResult();
                            }}
                        >
                            <Film className="size-3.5 shrink-0" />
                            <span className="min-w-0 flex-1 truncate">{node.title || node.id}</span>
                        </button>
                    ))}
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            disabled={bdRunning}
                            className="rounded-md px-2.5 py-1 text-xs transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                            style={{ color: theme.toolbar.item }}
                            onClick={() => bdFileInputRef.current?.click()}
                        >
                            {t("canvas.storyboardPanel.breakdown.upload")}
                        </button>
                        {bdUpload ? (
                            <span className="min-w-0 flex-1 truncate text-[11px]" style={{ color: theme.node.text }}>
                                {bdUpload.name}
                            </span>
                        ) : null}
                        <input
                            ref={bdFileInputRef}
                            type="file"
                            accept="video/*"
                            className="hidden"
                            onChange={(event) => {
                                const file = event.target.files?.[0];
                                event.target.value = "";
                                if (!file) return;
                                if (bdUpload) URL.revokeObjectURL(bdUpload.url);
                                setBdUpload({ url: URL.createObjectURL(file), name: file.name });
                                setBdNodeId(null);
                                resetBreakdownResult();
                            }}
                        />
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        className="rounded-md px-2.5 py-1 text-xs transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                        style={{ background: theme.toolbar.activeBg, color: theme.node.text }}
                        disabled={bdRunning || !bdHasSource}
                        onClick={() => void startBreakdown()}
                    >
                        {t("canvas.storyboardPanel.breakdown.start")}
                    </button>
                    {bdPhase === "sampling" ? (
                        <span className="text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                            {t("canvas.storyboardPanel.breakdown.phaseSampling", bdProgress)}
                        </span>
                    ) : null}
                    {bdPhase === "analyzing" ? (
                        <span className="text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                            {t("canvas.storyboardPanel.breakdown.phaseAnalyzing", bdProgress)}
                        </span>
                    ) : null}
                    {board ? (
                        <span className="text-[11px]" style={{ color: theme.node.muted }}>
                            {t("canvas.storyboardPanel.draft.target", { title: board.node.title, count: board.mirror.shots.length })}
                        </span>
                    ) : null}
                </div>

                {!board ? (
                    <p className="text-xs leading-relaxed" style={{ color: WARNING_COLOR }}>
                        {t("canvas.storyboardPanel.draft.noBoardCreate")}
                    </p>
                ) : null}

                {bdPhase === "error" ? (
                    <p className="text-xs leading-relaxed" style={{ color: theme.error.strong }}>
                        {bdError}
                    </p>
                ) : null}

                {bdPhase === "done" && bdShots.length === 0 ? (
                    <p className="text-xs" style={{ color: WARNING_COLOR }}>
                        {t("canvas.storyboardPanel.breakdown.empty")}
                    </p>
                ) : null}

                {bdPhase === "done" && bdShots.length > 0 ? (
                    <div className="flex flex-col gap-2">
                        <div className="text-xs" style={{ color: theme.node.text }}>
                            {t("canvas.storyboardPanel.breakdown.totalSummary", { shots: bdShots.length, seconds: Number(bdShots.reduce((sum, shot) => sum + shot.duration, 0).toFixed(1)) })}
                        </div>
                        <p className="text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                            {t("canvas.storyboardPanel.breakdown.policyNote")}
                        </p>
                        <p className="text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                            {t("canvas.breakdownPackB.multiNote")}
                        </p>
                        <div className="flex gap-2">
                            <button
                                type="button"
                                className="rounded-md px-2.5 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10"
                                style={{ color: theme.toolbar.item }}
                                onClick={() => downloadMaterialPack(buildMaterialPackFromBreakdown(bdUpload?.name || board?.node.title || "拉片", bdShots), "json")}
                            >
                                {t("canvas.breakdownPackB.exportJson")}
                            </button>
                            <button
                                type="button"
                                className="rounded-md px-2.5 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10"
                                style={{ color: theme.toolbar.item }}
                                onClick={() => downloadMaterialPack(buildMaterialPackFromBreakdown(bdUpload?.name || board?.node.title || "拉片", bdShots), "markdown")}
                            >
                                {t("canvas.breakdownPackB.exportMarkdown")}
                            </button>
                        </div>
                        <div className="flex max-h-[46vh] flex-col gap-2.5 overflow-y-auto pr-1">
                            {bdShots.map((shot, index) => {
                                const writtenSeconds = clampStoryboardShotDurationSeconds(shot.duration);
                                const clamped = writtenSeconds !== Math.round(shot.duration);
                                return (
                                    <div key={index} className="flex gap-2.5">
                                        {shot.frameDataUrl ? (
                                            <img src={shot.frameDataUrl} alt="" className="h-14 w-24 shrink-0 rounded object-cover" />
                                        ) : (
                                            <span className="flex h-14 w-24 shrink-0 items-center justify-center" style={{ color: theme.node.muted }}>
                                                <Film className="size-4" />
                                            </span>
                                        )}
                                        <div className="min-w-0 flex-1">
                                            <div className="flex flex-wrap items-baseline gap-x-2 text-xs" style={{ color: theme.node.text }}>
                                                <span className="tabular-nums" style={{ color: theme.node.muted }}>
                                                    {String(index + 1).padStart(2, "0")}
                                                </span>
                                                <span className="tabular-nums">
                                                    {formatTimecode(shot.start)} – {formatTimecode(shot.end)}
                                                </span>
                                                <span style={{ color: theme.node.muted }}>{t("canvas.storyboardPanel.breakdown.durationUnit", { seconds: Number(shot.duration.toFixed(1)) })}</span>
                                                {clamped ? <span style={{ color: WARNING_COLOR }}>{t("canvas.storyboardPanel.breakdown.clampedHint", { seconds: writtenSeconds })}</span> : null}
                                                {shot.shotSize ? <span>{shot.shotSize}</span> : null}
                                            </div>
                                            {shot.summary ? (
                                                <p className="truncate text-xs" style={{ color: theme.node.text }} title={shot.summary}>
                                                    {shot.summary}
                                                </p>
                                            ) : null}
                                            {shot.composition ? (
                                                <p className="truncate text-[11px]" style={{ color: theme.node.muted }} title={shot.composition}>
                                                    {shot.composition}
                                                </p>
                                            ) : null}
                                            {[shot.narrative, shot.cameraMovement, shot.action].filter(Boolean).length ? (
                                                <p className="truncate text-[11px]" style={{ color: theme.node.muted }} title={[shot.narrative, shot.cameraMovement, shot.action].filter(Boolean).join(" · ")}>
                                                    {[shot.narrative, shot.cameraMovement, shot.action].filter(Boolean).join(" · ")}
                                                </p>
                                            ) : null}
                                            {shot.audioNote ? (
                                                <p className="truncate text-[11px]" style={{ color: theme.node.muted }} title={shot.audioNote}>
                                                    {t("canvas.breakdownPackB.audioNote")}：{shot.audioNote}
                                                </p>
                                            ) : null}
                                            {shot.analysisError ? (
                                                <p className="text-[11px] leading-relaxed" style={{ color: theme.error.strong }}>
                                                    {t(shot.frameDataUrl ? "canvas.storyboardPanel.breakdown.analysisFailed" : "canvas.storyboardPanel.breakdown.frameFailed", { error: shot.analysisError })}
                                                </p>
                                            ) : null}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                        {bdOverwriteArmed && board ? (
                            <p className="text-xs leading-relaxed" style={{ color: WARNING_COLOR }}>
                                {t("canvas.storyboardPanel.draft.overwriteWarning", { count: board.mirror.shots.length })}
                            </p>
                        ) : null}
                    </div>
                ) : null}

                <div className="flex justify-end gap-2">
                    <button type="button" className="rounded-md px-2.5 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={closeBreakdownModal}>
                        {t("canvas.storyboardPanel.draft.cancel")}
                    </button>
                    <button
                        type="button"
                        className="rounded-md px-2.5 py-1 text-xs transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                        style={{ background: theme.toolbar.activeBg, color: theme.node.text }}
                        disabled={bdWriteDisabled}
                        onClick={board ? writeBreakdownToBoard : createBoardAndWriteBreakdown}
                    >
                        {board ? (bdOverwriteArmed ? t("canvas.storyboardPanel.draft.confirmOverwrite") : t("canvas.storyboardPanel.draft.write")) : t("canvas.storyboardPanel.draft.createAndWrite")}
                    </button>
                </div>
            </div>
        </Modal>
    );

    if (!open) return null;

    if (!board) {
        // 没有分镜表节点时面板主体不渲染阶段行，但草稿/拉片入口保留：点开后在 Modal 里可直接新建分镜表并写入。
        return (
            <>
                <div className="absolute left-[60px] top-[52px] z-40 w-[320px] max-h-[calc(100%-140px)] overflow-hidden rounded-xl border shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} {...stop}>
                    <div className="flex items-center justify-between px-3 py-2">
                        <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.text }}>
                            <Clapperboard className="size-3.5 shrink-0" />
                            {t("canvas.storyboardPanel.title")}
                        </span>
                        <button
                            type="button"
                            className="flex size-6 shrink-0 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.toolbar.item }}
                            onClick={onClose}
                            aria-label={t("canvas.storyboardPanel.collapse")}
                        >
                            <X className="size-4" />
                        </button>
                    </div>
                    <div className="px-3 pb-2">
                        <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} onClick={() => setDraftOpen(true)}>
                            <ScrollText className="size-3.5" />
                            {t("canvas.storyboardPanel.draft.button")}
                        </button>
                        <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} onClick={openBreakdownModal}>
                            <Film className="size-3.5" />
                            {t("canvas.storyboardPanel.breakdown.button")}
                        </button>
                    </div>
                    {entryButtons}
                </div>
                {draftModal}
                {breakdownModal}
            </>
        );
    }
    const { node, mirror } = board;

    return (
        <div className="absolute left-[60px] top-[52px] z-40 w-[320px] max-h-[calc(100%-140px)] overflow-hidden rounded-xl border shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} {...stop}>
            <div className="flex items-center justify-between px-3 py-2">
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.text }}>
                    <Clapperboard className="size-3.5 shrink-0" />
                    {t("canvas.storyboardPanel.title")}
                    <span className="truncate font-normal" style={{ color: theme.node.muted }}>
                        {node.title}
                    </span>
                </span>
                <span className="flex shrink-0 items-center">
                    {onFocusNode ? (
                        <button
                            type="button"
                            className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.toolbar.item }}
                            onClick={() => onFocusNode(node.id)}
                            aria-label={t("canvas.storyboardPanel.locate")}
                        >
                            <Crosshair className="size-4" />
                        </button>
                    ) : null}
                    <button
                        type="button"
                        className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.toolbar.item }}
                        onClick={onClose}
                        aria-label={t("canvas.storyboardPanel.collapse")}
                    >
                        <X className="size-4" />
                    </button>
                </span>
            </div>

            <div className="px-3 pb-1">
                <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} onClick={() => setDraftOpen(true)}>
                    <ScrollText className="size-3.5" />
                    {t("canvas.storyboardPanel.draft.button")}
                </button>
                <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} onClick={openBreakdownModal}>
                    <Film className="size-3.5" />
                    {t("canvas.storyboardPanel.breakdown.button")}
                </button>
                <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} onClick={exportCsv}>
                    <Download className="size-3.5" />
                    {t("canvas.storyboardPanel.csv.export")}
                </button>
                <button
                    type="button"
                    className={flatButton}
                    style={{ color: theme.toolbar.item }}
                    onClick={() => downloadMaterialPack(buildMaterialPackFromStoryboard(node.title, mirror.shots), "json")}
                >
                    <Download className="size-3.5" />
                    {t("canvas.breakdownPackB.exportJson")}
                </button>
                <button
                    type="button"
                    className={flatButton}
                    style={{ color: theme.toolbar.item }}
                    onClick={() => downloadMaterialPack(buildMaterialPackFromStoryboard(node.title, mirror.shots), "markdown")}
                >
                    <Download className="size-3.5" />
                    {t("canvas.breakdownPackB.exportMarkdown")}
                </button>
            </div>

            {boards.length > 1 ? (
                <div className="flex flex-wrap gap-1 px-3 pb-1">
                    {boards.map((item) => (
                        <button
                            key={item.node.id}
                            type="button"
                            className="max-w-full truncate rounded-md px-2 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={item.node.id === node.id ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.muted }}
                            onClick={() => setSelectedNodeId(item.node.id)}
                        >
                            {item.node.title}
                        </button>
                    ))}
                </div>
            ) : null}

            <div className="max-h-[min(460px,58vh)] overflow-y-auto">
                <div className="px-3 py-1">
                    {views.map((view) => (
                        <div key={view.step} className="flex items-center gap-2 py-1.5">
                            <span className="flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] tabular-nums" style={view.done ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.muted }}>
                                {view.done ? <Check className="size-3.5" /> : view.step}
                            </span>
                            <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-1.5 text-xs" style={{ color: theme.node.text }}>
                                    {t(`canvas.storyboardPanel.steps.${view.step}`)}
                                    {mirror.step === view.step ? (
                                        <span className="rounded px-1 text-[10px]" style={{ background: theme.toolbar.activeBg, color: theme.node.muted }}>
                                            {t("canvas.storyboardPanel.current")}
                                        </span>
                                    ) : null}
                                    {view.confirmable && view.confirmed && !view.done ? (
                                        <span className="text-[10px]" style={{ color: theme.node.muted }}>
                                            {t("canvas.storyboardPanel.confirmed")}
                                        </span>
                                    ) : null}
                                </span>
                                <span className="block text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                                    {view.confirmable ? t("canvas.storyboardPanel.progress", { ready: view.ready, total: view.total }) : t("canvas.storyboardPanel.autoHint")}
                                    {view.total > 0 && !view.confirmable ? ` · ${view.ready}/${view.total}` : ""}
                                </span>
                            </span>
                            {view.confirmable ? (
                                <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} onClick={() => onNodesChange(applyStoryboardStepConfirmation(nodes, node.id, view.step, !view.confirmed))}>
                                    {view.confirmed ? t("canvas.storyboardPanel.revoke") : t("canvas.storyboardPanel.confirm")}
                                </button>
                            ) : null}
                        </div>
                    ))}
                </div>

                <div style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
                    <div className="px-3 pb-1 pt-2.5 text-xs font-medium" style={{ color: theme.node.text }}>
                        {t("canvas.storyboardPanel.shots")}
                        {mirror.shots.length ? (
                            <span className="ml-1.5 font-normal tabular-nums" style={{ color: theme.node.muted }}>
                                {mirror.shots.length}
                            </span>
                        ) : null}
                    </div>
                    {mirror.shots.length === 0 ? (
                        <>
                            <div className="px-3 pb-1 text-[11px]" style={{ color: theme.node.muted }}>
                                {t("canvas.storyboardPanel.empty")}
                            </div>
                            {entryButtons}
                        </>
                    ) : (
                        <div className="px-3 pb-2">
                            {mirror.shots.map((shot) => (
                                <div key={shot.no} className="flex items-center gap-2 py-1 text-xs" style={{ color: theme.node.text }}>
                                    <span className="shrink-0 tabular-nums" style={{ color: theme.node.muted }}>
                                        {String(shot.no).padStart(2, "0")}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate">{shot.title || t("canvas.storyboardPanel.untitledShot")}</span>
                                    <span className="shrink-0 text-[11px]" style={{ color: shot.state === "failed" ? theme.error.strong : theme.node.muted }}>
                                        {t(`canvas.storyboardPanel.shotStates.${shot.state}`)}
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
                    <div className="px-3 pb-1 pt-2.5 text-xs font-medium" style={{ color: theme.node.text }}>
                        {t("canvas.storyboardPanel.params.title")}
                    </div>
                    <div className="flex flex-col gap-1.5 px-3 pb-3">
                        <label className="flex items-center justify-between gap-2 text-[11px]" style={{ color: theme.node.muted }}>
                            {t("canvas.storyboardPanel.params.aspectRatio")}
                            <select
                                className="rounded-md bg-transparent px-1 py-0.5 text-xs outline-none hover:bg-black/5 dark:hover:bg-white/10"
                                style={{ color: theme.node.text }}
                                value={scriptParams.aspectRatio}
                                onChange={(event) => updateScriptParams({ aspectRatio: event.target.value as ScriptParams["aspectRatio"] })}
                            >
                                {SCRIPT_ASPECT_RATIOS.map((ratio) => (
                                    <option key={ratio} value={ratio}>
                                        {ratio}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="flex items-center justify-between gap-2 text-[11px]" style={{ color: theme.node.muted }}>
                            {t("canvas.storyboardPanel.params.shotDuration")}
                            <input
                                type="number"
                                min={5}
                                max={15}
                                className="w-16 rounded-md bg-transparent px-1 py-0.5 text-right text-xs outline-none hover:bg-black/5 dark:hover:bg-white/10"
                                style={{ color: theme.node.text }}
                                value={scriptParams.shotDurationSec}
                                onChange={(event) => updateScriptParams({ shotDurationSec: Number(event.target.value) })}
                            />
                        </label>
                        <label className="flex flex-col gap-1 text-[11px]" style={{ color: theme.node.muted }}>
                            {t("canvas.storyboardPanel.params.styleInstruction")}
                            <input
                                type="text"
                                className="rounded-md bg-transparent px-1.5 py-1 text-xs outline-none hover:bg-black/5 dark:hover:bg-white/10"
                                style={{ color: theme.node.text, border: `1px solid ${theme.toolbar.border}` }}
                                value={scriptParams.styleInstruction}
                                placeholder={t("canvas.storyboardPanel.params.stylePlaceholder")}
                                onChange={(event) => updateScriptParams({ styleInstruction: event.target.value })}
                            />
                        </label>
                        <div className="flex items-center gap-1.5">
                            <input
                                type="text"
                                className="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-1 text-xs outline-none hover:bg-black/5 dark:hover:bg-white/10"
                                style={{ color: theme.node.text, border: `1px solid ${theme.toolbar.border}` }}
                                value={presetName}
                                placeholder={t("canvas.storyboardPanel.params.presetNamePlaceholder")}
                                onChange={(event) => setPresetName(event.target.value)}
                            />
                            <button
                                type="button"
                                className={flatButton}
                                style={{ color: theme.toolbar.item, opacity: presetName.trim() ? 1 : 0.45 }}
                                disabled={!presetName.trim()}
                                onClick={() => {
                                    void persistPresets(upsertScriptPreset(presets, presetName, scriptParams));
                                    setPresetName("");
                                }}
                            >
                                {t("canvas.storyboardPanel.params.savePreset")}
                            </button>
                        </div>
                        {presetError ? (
                            <p className="text-[11px] leading-relaxed" style={{ color: theme.error.strong }}>
                                {presetError}
                            </p>
                        ) : null}
                        {presets.length === 0 ? (
                            <p className="text-[11px]" style={{ color: theme.node.muted }}>
                                {t("canvas.storyboardPanel.params.noPresets")}
                            </p>
                        ) : (
                            presets.map((preset) => (
                                <div key={preset.id} className="flex items-center gap-1 text-xs" style={{ color: theme.node.text }}>
                                    <span className="min-w-0 flex-1 truncate" title={`${preset.params.aspectRatio} · ${preset.params.shotDurationSec}s${preset.params.styleInstruction ? ` · ${preset.params.styleInstruction}` : ""}`}>
                                        {preset.name}
                                        <span className="ml-1.5 text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                                            {preset.params.aspectRatio} · {preset.params.shotDurationSec}s
                                        </span>
                                    </span>
                                    <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} onClick={() => updateScriptParams(preset.params)}>
                                        {t("canvas.storyboardPanel.params.applyPreset")}
                                    </button>
                                    <button
                                        type="button"
                                        className={flatButton}
                                        style={{ color: theme.toolbar.item }}
                                        aria-label={t("canvas.storyboardPanel.params.deletePreset")}
                                        title={t("canvas.storyboardPanel.params.deletePreset")}
                                        onClick={() => void persistPresets(removeScriptPreset(presets, preset.id))}
                                    >
                                        <Trash2 className="size-3.5" />
                                    </button>
                                </div>
                            ))
                        )}
                        <p className="text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                            {t("canvas.storyboardPanel.params.writingLimitNote")}
                        </p>
                    </div>
                </div>
            </div>
            {draftModal}
            {breakdownModal}
        </div>
    );
}
