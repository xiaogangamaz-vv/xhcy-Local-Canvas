import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Clapperboard, Crosshair, Film, History, Image as ImageIcon, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { fillStoryboardShotFromHistory, listStoryboardHistoryCandidates, renameStoryboardBoard, reorderStoryboardShots, type StoryboardEditResult } from "@/lib/canvas/storyboard-board-edit";
import { buildShotProductionRows, buildStoryboardBoards, filterProductionRows, SHOT_PRODUCTION_STATUSES, STORYBOARD_SHOT_STATES, type ShotProductionStatus, type StoryboardBoardModel, type StoryboardCardModel } from "@/lib/canvas/storyboard-view-model";
import type { DeliveryManifest } from "@/lib/canvas/delivery-manifest";
import { useGenerationTaskStore } from "@/stores/use-generation-task-store";
import { StoryboardReview } from "./storyboard-review";
import { findStoryboardMirrorNodes } from "@/lib/canvas/storyboard-mirror";
import { loadSubjectLibrary, saveSubjectLibrary, type Subject } from "@/lib/canvas/subject-library";
import { SUBJECTS_CHANGED_EVENT } from "@/lib/canvas/subject-library-agent";
import { StoryboardAssetsView } from "./storyboard-assets-view";
import { ScriptBodyView, ScriptStageRing, StoryboardTableView } from "./storyboard-script-views";
import { getImagePreviewRevision, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasChromeStore } from "@/stores/use-canvas-chrome-store";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";
import { StoryboardOrchestrationBar } from "./storyboard-orchestration-bar";

// 与 storyboard-stage-panel 同口径：主题 token 里没有状态色，失败/缺失这类警示沿用该常量。

type StoryboardBoardProps = {
    /** 当前画布的节点列表（页面本地状态，与 project.tsx 的 nodes 同源）。 */
    nodes: CanvasNodeData[];
    /** 重排/填充/改名后把新节点列表交回页面写回（与阶段面板同口径，走既有历史/持久化）。 */
    onNodesChange?: (nodes: CanvasNodeData[] | ((prev: CanvasNodeData[]) => CanvasNodeData[])) => void;
    /** 可选：定位到节点（卡片优先定位产物节点，无产物时定位分镜表节点）。 */
    onFocusNode?: (nodeId: string) => void;
    /** 受控弹出层：是否展开由外部 chrome（左轨）控制，关闭走 onClose。 */
    open: boolean;
    onClose: () => void;
    /** 编排条（第三批泳道 C）接线：齐备时渲染就绪/合成/批量派发，缺一不渲染。 */
    connections?: CanvasConnection[];
    onConnectionsChange?: (connections: CanvasConnection[]) => void;
    onGenerateNode?: (nodeId: string, mode: "image" | "video", prompt: string) => Promise<string | undefined>;
    /** C3 已确认交付基线（按表索引）：生产清单已交付/已选未交据此派生。 */
    deliveryBaselines?: Record<string, DeliveryManifest>;
};

/**
 * 分镜故事板：把分镜表节点的镜像渲染成镜头卡片墙（缩略图 + 镜号/景别/时长/状态）加顶部总览。
 * 编辑（ComfyReel #19）：卡片拖拽实时重排（拖动中卡片墙按预览序让位，松手才落盘，
 * 取消拖拽不写）、双击组名改名（重排/填充保留自定义组名）、空格从历史产物填充。
 * 写回全部走 storyboard-board-edit 纯函数，失败原因在面板内显形，不静默吞掉。
 * 画布上没有有效镜像节点时不渲染。
 */
export function StoryboardBoard({ nodes, onNodesChange, onFocusNode, open, onClose, connections, onConnectionsChange, onGenerateNode, deliveryBaselines }: StoryboardBoardProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    // B4：当前表与时间线/导出弹窗共用同一状态，不再各默选第一张。
    const selectedNodeId = useCanvasChromeStore((state) => state.currentBoardNodeId);
    const setSelectedNodeId = useCanvasChromeStore((state) => state.setCurrentBoardNodeId);
    const [dragKey, setDragKey] = useState<string | null>(null);
    const [previewOrder, setPreviewOrder] = useState<string[] | null>(null);
    const [editError, setEditError] = useState<string | null>(null);
    const [renaming, setRenaming] = useState(false);
    const [renameDraft, setRenameDraft] = useState("");
    const [fillShotKey, setFillShotKey] = useState<string | null>(null);
    // 剧本两种形态 + 资产管理（ComfyReel 剧本 L 项）：卡片墙之外加分镜表/正文/资产三视图，
    // 阶段环常驻总览区；主体库与主体库面板同源读写（load/save + 变更事件对齐）。
    const [view, setView] = useState<"cards" | "table" | "body" | "assets">("cards");
    // C1 生产清单筛选 + C2 连续审片开关。
    const [productionFilter, setProductionFilter] = useState<ShotProductionStatus | "all">("all");
    const [reviewOpen, setReviewOpen] = useState(false);
    const tasks = useGenerationTaskStore((state) => state.tasks);
    const [subjects, setSubjects] = useState<Subject[]>([]);
    const [subjectsCorrupt, setSubjectsCorrupt] = useState(false);

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        const load = () => {
            void loadSubjectLibrary().then((loaded) => {
                if (cancelled) return;
                setSubjects(loaded.subjects);
                setSubjectsCorrupt(loaded.corrupt);
            });
        };
        load();
        window.addEventListener(SUBJECTS_CHANGED_EVENT, load);
        return () => {
            cancelled = true;
            window.removeEventListener(SUBJECTS_CHANGED_EVENT, load);
        };
    }, [open]);

    const mutateSubjects = (next: Subject[]) => {
        if (subjectsCorrupt) return;
        setSubjects(next);
        // 先落盘再广播，避免自己与主体库面板的监听读到旧数据。
        void saveSubjectLibrary(next).then(() => window.dispatchEvent(new CustomEvent(SUBJECTS_CHANGED_EVENT)));
    };

    const boards = useMemo(() => buildStoryboardBoards(nodes), [nodes]);
    const mirrors = useMemo(() => findStoryboardMirrorNodes(nodes), [nodes]);
    const board = boards.find((item) => item.nodeId === selectedNodeId) || boards[0];
    const historyCandidates = useMemo(() => (fillShotKey ? listStoryboardHistoryCandidates(nodes) : []), [fillShotKey, nodes]);

    if (!open) return null;
    if (!board) return null;
    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };
    const editable = Boolean(onNodesChange);

    const applyEdit = (result: StoryboardEditResult) => {
        if (result.error) {
            setEditError(result.error);
            return false;
        }
        setEditError(null);
        if (result.nodes !== nodes) onNodesChange?.(result.nodes);
        return true;
    };

    const cardsByKey = new Map(board.cards.map((card) => [card.key, card]));
    const displayCards = previewOrder ? previewOrder.map((key) => cardsByKey.get(key)).filter((card): card is StoryboardCardModel => Boolean(card)) : board.cards;

    const handleDragOverCard = (targetKey: string) => {
        if (!dragKey || dragKey === targetKey) return;
        const order = previewOrder || board.cards.map((card) => card.key);
        const from = order.indexOf(dragKey);
        const to = order.indexOf(targetKey);
        if (from < 0 || to < 0 || from === to) return;
        const next = [...order];
        next.splice(from, 1);
        next.splice(to, 0, dragKey);
        setPreviewOrder(next);
    };

    const finishDrag = (commit: boolean) => {
        if (commit && previewOrder) applyEdit(reorderStoryboardShots(nodes, board.nodeId, previewOrder));
        setDragKey(null);
        setPreviewOrder(null);
    };

    const commitRename = () => {
        setRenaming(false);
        applyEdit(renameStoryboardBoard(nodes, board.nodeId, renameDraft));
    };

    const { summary } = board;
    // C1 生产清单：采用/交付/待核实分别派生；点击统计筛选并定位首个匹配镜头。
    const boardMirror = mirrors.find((item) => item.node.id === board.nodeId)?.mirror;
    const production = buildShotProductionRows(boardMirror, nodes, {
        deliveredStorageKeyByShotId: new Map((deliveryBaselines?.[board.nodeId]?.rows || []).map((row) => [row.shotId, row.storageKey])),
        verifyShotIds: new Set(tasks.filter((task) => task.status === "submission_unknown" && task.boardNodeId === board.nodeId && task.shotId).map((task) => task.shotId as string)),
    });
    const productionByKey = new Map(production.rows.map((row) => [row.key, row]));
    const pickProductionFilter = (status: ShotProductionStatus | "all") => {
        setProductionFilter(status);
        setView("table");
        const first = filterProductionRows(production.rows, status)[0];
        if (first?.focusNodeId) onFocusNode?.(first.focusNodeId);
    };
    const stateLine = STORYBOARD_SHOT_STATES.filter((state) => summary.stateCounts[state] > 0)
        .map((state) => `${t(`canvas.storyboardPanel.shotStates.${state}`)} ${summary.stateCounts[state]}`)
        .join(" · ");

    return (
        <div
            className={`absolute left-[60px] top-[52px] z-40 ${view === "table" || view === "assets" ? "w-[min(880px,calc(100%-76px))]" : "w-[min(620px,calc(100%-76px))]"} max-h-[calc(100%-140px)] overflow-hidden rounded-xl border shadow-lg backdrop-blur`}
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }}
            {...stop}
        >
            <div className="flex items-center justify-between px-3 py-2">
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.text }}>
                    <Clapperboard className="size-3.5 shrink-0" />
                    {t("storyboard.board.title")}
                    {renaming ? (
                        <input
                            autoFocus
                            className="min-w-0 rounded-md border bg-transparent px-1.5 py-0.5 text-xs outline-none"
                            style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                            value={renameDraft}
                            onChange={(event) => setRenameDraft(event.target.value)}
                            onBlur={commitRename}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                                if (event.key === "Escape") setRenaming(false);
                            }}
                            aria-label={t("storyboard.board.renameHint")}
                        />
                    ) : (
                        <span
                            className="truncate font-normal"
                            style={{ color: theme.node.muted }}
                            title={editable ? t("storyboard.board.renameHint") : board.title}
                            onDoubleClick={() => {
                                if (!editable) return;
                                setRenameDraft(board.title);
                                setRenaming(true);
                            }}
                        >
                            {board.title}
                        </span>
                    )}
                </span>
                <span className="flex shrink-0 items-center">
                    {onFocusNode ? (
                        <button
                            type="button"
                            className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.toolbar.item }}
                            onClick={() => onFocusNode(board.nodeId)}
                            aria-label={t("storyboard.board.locate")}
                        >
                            <Crosshair className="size-4" />
                        </button>
                    ) : null}
                    <button
                        type="button"
                        className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.toolbar.item }}
                        onClick={onClose}
                        aria-label={t("storyboard.board.collapse")}
                    >
                        <X className="size-4" />
                    </button>
                </span>
            </div>

            {boards.length > 1 ? (
                <div className="flex flex-wrap gap-1 px-3 pb-1">
                    {boards.map((item) => (
                        <button
                            key={item.nodeId}
                            type="button"
                            className="max-w-full truncate rounded-md px-2 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={item.nodeId === board.nodeId ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.muted }}
                            onClick={() => setSelectedNodeId(item.nodeId)}
                        >
                            {item.title}
                        </button>
                    ))}
                </div>
            ) : null}

            <div className="px-3 pb-2 text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                <div>
                    {t("storyboard.board.summary", { total: summary.totalShots, images: summary.withImage, videos: summary.withVideo })}
                    {summary.durationShots > 0 ? ` · ${t("storyboard.board.totalDuration", { seconds: summary.totalDurationSec })}` : ""}
                </div>
                {stateLine ? <div>{stateLine}</div> : null}
                {summary.missingProductShots > 0 ? <div style={{ color: theme.error.strong }}>{t("storyboard.board.summaryMissing", { count: summary.missingProductShots })}</div> : null}
                {editable && board.cards.length > 1 ? <div>{t("storyboard.board.dragHint")}</div> : null}
                <div className="flex flex-wrap items-center gap-1 pt-1" aria-label={t("storyboard.production.title")}>
                    <span className="font-medium" style={{ color: theme.node.text }}>
                        {t("storyboard.production.title")}
                    </span>
                    {(["all", ...SHOT_PRODUCTION_STATUSES] as const).map((status) => {
                        const count = status === "all" ? production.summary.total : production.summary.byStatus[status];
                        if (status !== "all" && count === 0) return null;
                        return (
                            <button
                                key={status}
                                type="button"
                                className="rounded-md px-1.5 py-0.5 transition hover:bg-black/5 dark:hover:bg-white/10"
                                style={productionFilter === status ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.muted }}
                                onClick={() => pickProductionFilter(status)}
                            >
                                {status === "all" ? t("storyboard.production.all") : t(`storyboard.production.status.${status}`)} {count}
                            </button>
                        );
                    })}
                    {editable && board.cards.length ? (
                        <button type="button" className="rounded-md px-1.5 py-0.5 transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => setReviewOpen(true)}>
                            {t("storyboard.production.openReview")}
                        </button>
                    ) : null}
                </div>
                {editError ? (
                    <div role="alert" style={{ color: theme.error.strong }}>
                        {editError}
                    </div>
                ) : null}
            </div>

            {onNodesChange && connections && onConnectionsChange && onGenerateNode ? (
                <StoryboardOrchestrationBar nodes={nodes} connections={connections} boardNodeId={board.nodeId} onNodesChange={onNodesChange} onConnectionsChange={onConnectionsChange} onGenerateNode={onGenerateNode} onFocusNode={onFocusNode} subjects={subjects} />
            ) : null}
            {(() => {
                const mirrorEntry = mirrors.find((item) => item.node.id === board.nodeId);
                return mirrorEntry ? <ScriptStageRing mirror={mirrorEntry.mirror} subjects={subjects} /> : null;
            })()}

            <div className="flex gap-1 px-3 pb-2">
                {(
                    [
                        ["cards", t("storyboard.script.viewCards")],
                        ["table", t("storyboard.script.viewTable")],
                        ["body", t("storyboard.script.viewBody")],
                        ["assets", t("storyboard.script.viewAssets")],
                    ] as const
                ).map(([id, label]) => (
                    <button
                        key={id}
                        type="button"
                        className="rounded-md px-2 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={view === id ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.muted }}
                        onClick={() => setView(id)}
                    >
                        {label}
                    </button>
                ))}
            </div>

            {fillShotKey ? (
                <div className="px-3 pb-2" style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
                    <div className="flex items-center justify-between py-1.5 text-[11px] font-medium" style={{ color: theme.node.text }}>
                        {t("storyboard.board.fillTitle")}
                        <button type="button" className="rounded-md px-1.5 py-0.5 transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => setFillShotKey(null)}>
                            {t("storyboard.board.fillCancel")}
                        </button>
                    </div>
                    {historyCandidates.length === 0 ? (
                        <div className="pb-1 text-[11px]" style={{ color: theme.error.strong }}>
                            {t("storyboard.board.fillEmpty")}
                        </div>
                    ) : (
                        <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto pb-1">
                            {historyCandidates.map((candidate) => (
                                <HistoryCandidateButton
                                    key={candidate.id}
                                    candidate={candidate}
                                    theme={theme}
                                    onPick={() => {
                                        if (applyEdit(fillStoryboardShotFromHistory(nodes, board.nodeId, fillShotKey, candidate.id))) setFillShotKey(null);
                                    }}
                                />
                            ))}
                        </div>
                    )}
                </div>
            ) : null}

            <div className="max-h-[min(560px,62vh)] overflow-y-auto" style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
                {view !== "cards" ? (
                    (() => {
                        const mirrorEntry = mirrors.find((item) => item.node.id === board.nodeId);
                        if (!mirrorEntry) return null;
                        if (view === "table") return (
                            <StoryboardTableView
                                nodes={nodes}
                                boardNodeId={board.nodeId}
                                mirror={mirrorEntry.mirror}
                                subjects={subjects}
                                editable={editable}
                                onNodesChange={onNodesChange}
                                onError={setEditError}
                                productionRows={production.rows}
                                productionFilter={productionFilter}
                            />
                        );
                        if (view === "body") return <ScriptBodyView mirror={mirrorEntry.mirror} />;
                        return <StoryboardAssetsView mirror={mirrorEntry.mirror} subjects={subjects} corrupt={subjectsCorrupt} onSubjectsChange={mutateSubjects} />;
                    })()
                ) : board.cards.length === 0 ? (
                    <div className="px-3 py-3 text-[11px]" style={{ color: theme.node.muted }}>
                        {t("storyboard.board.empty")}
                    </div>
                ) : (
                    <div className="grid grid-cols-3 gap-2 p-3">
                        {displayCards.map((card, index) => (
                            <StoryboardCard
                                key={card.key}
                                card={card}
                                displayNo={previewOrder ? index + 1 : card.no}
                                board={board}
                                theme={theme}
                                onFocusNode={onFocusNode}
                                draggable={editable}
                                dragging={card.key === dragKey}
                                onDragStart={() => {
                                    setDragKey(card.key);
                                    setPreviewOrder(board.cards.map((item) => item.key));
                                    setEditError(null);
                                }}
                                onDragOver={() => handleDragOverCard(card.key)}
                                onDrop={() => finishDrag(true)}
                                onDragEnd={() => finishDrag(false)}
                                onFill={editable && !card.hasImage && !card.hasVideo ? () => setFillShotKey(card.key) : undefined}
                                production={productionByKey.get(card.key)}
                            />
                        ))}
                    </div>
                )}
            </div>
            {reviewOpen && boardMirror && onNodesChange ? (
                <StoryboardReview nodes={nodes} boardNodeId={board.nodeId} mirror={boardMirror} onNodesChange={onNodesChange} onClose={() => setReviewOpen(false)} />
            ) : null}
        </div>
    );
}

function HistoryCandidateButton({ candidate, theme, onPick }: { candidate: CanvasNodeData; theme: CanvasTheme; onPick: () => void }) {
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const isVideo = candidate.type === "video";
    const imageUrl = !isVideo ? previewUrlFor(candidate.metadata?.storageKey) || candidate.metadata?.content : undefined;
    return (
        <button type="button" className="flex w-24 flex-col gap-1 rounded-lg border p-1 text-left transition hover:bg-black/5 dark:hover:bg-white/10" style={{ borderColor: theme.toolbar.border }} title={candidate.title} onClick={onPick}>
            <span className="grid aspect-video w-full place-items-center overflow-hidden rounded-md">
                {imageUrl ? (
                    <img src={imageUrl} alt="" className="size-full object-cover" draggable={false} />
                ) : isVideo ? (
                    <Film className="size-5" style={{ color: theme.node.faint }} />
                ) : (
                    <ImageIcon className="size-5" style={{ color: theme.node.faint }} />
                )}
            </span>
            <span className="w-full truncate text-[11px]" style={{ color: theme.node.text }}>
                {candidate.title}
            </span>
        </button>
    );
}

function StoryboardCard({
    card,
    displayNo,
    board,
    theme,
    onFocusNode,
    draggable,
    dragging,
    onDragStart,
    onDragOver,
    onDrop,
    onDragEnd,
    onFill,
    production,
}: {
    card: StoryboardCardModel;
    production?: import("@/lib/canvas/storyboard-view-model").ShotProductionRow;
    displayNo: number;
    board: StoryboardBoardModel;
    theme: CanvasTheme;
    onFocusNode?: (nodeId: string) => void;
    draggable: boolean;
    dragging: boolean;
    onDragStart: () => void;
    onDragOver: () => void;
    onDrop: () => void;
    onDragEnd: () => void;
    onFill?: () => void;
}) {
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const thumbnail = card.thumbnail;
    const imageUrl = thumbnail?.kind === "image" ? previewUrlFor(thumbnail.storageKey) || thumbnail.contentUrl : undefined;
    const videoUrl = thumbnail?.kind === "video" ? thumbnail.contentUrl : undefined;
    const PlaceholderIcon = card.hasVideo || card.videoMissing ? Film : card.hasImage || card.imageMissing ? ImageIcon : Clapperboard;
    const noProduct = !card.hasImage && !card.hasVideo && !card.imageMissing && !card.videoMissing;
    const meta = [card.shotSize, card.durationSec !== undefined ? t("storyboard.board.duration", { seconds: card.durationSec }) : undefined].filter(Boolean).join(" · ");
    // 台词行文案就是镜头数据本身（说话人：台词），不走 i18n；冒号为中文全角，与氛围标签同理属数据呈现而非界面文案。
    const dialogueLine = card.dialogue ? (card.speaker ? `${card.speaker}：${card.dialogue}` : card.dialogue) : undefined;

    const body = (
        <>
            <span className="relative grid aspect-video w-full place-items-center overflow-hidden rounded-md">
                {imageUrl ? (
                    <img src={imageUrl} alt="" className="size-full object-cover" draggable={false} />
                ) : videoUrl ? (
                    <video src={videoUrl} className="size-full object-cover" muted preload="metadata" />
                ) : (
                    <span className="grid place-items-center gap-1" style={{ color: theme.node.faint }}>
                        <PlaceholderIcon className={`size-6 ${card.state === "generating" ? "animate-pulse" : ""}`} />
                        {noProduct ? <span className="text-[10px]">{t("storyboard.board.noProduct")}</span> : null}
                    </span>
                )}
            </span>
            <span className="flex w-full items-center gap-1.5 text-xs" style={{ color: theme.node.text }}>
                <span className="shrink-0 tabular-nums" style={{ color: theme.node.muted }}>
                    {String(displayNo).padStart(2, "0")}
                </span>
                <span className="min-w-0 flex-1 truncate">{card.title || t("canvas.storyboardPanel.untitledShot")}</span>
            </span>
            <span className="flex w-full items-center gap-1.5 text-[11px] tabular-nums">
                <span className="min-w-0 flex-1 truncate" style={{ color: theme.node.muted }}>
                    {meta}
                </span>
                <span className="shrink-0" style={{ color: card.state === "failed" ? theme.error.strong : theme.node.muted }}>
                    {t(`canvas.storyboardPanel.shotStates.${card.state}`)}
                </span>
            </span>
            {card.atmosphereLabel ? (
                <span className="w-full truncate text-[11px]" style={{ color: theme.node.muted }}>
                    {card.atmosphereLabel}
                </span>
            ) : null}
            {dialogueLine ? (
                <span className="w-full truncate text-[11px]" style={{ color: theme.node.text }} title={dialogueLine}>
                    {dialogueLine}
                </span>
            ) : null}
            {production ? (
                <span className="w-full text-[11px]" style={{ color: production.status === "adopted_invalid" || production.status === "missing" ? theme.error.strong : theme.node.muted }}>
                    {t(`storyboard.production.status.${production.status}`)}
                    {production.adoptedLabel ? ` · ${t("storyboard.production.adopted", { label: production.adoptedLabel })}` : ""}
                    {` · ${t("storyboard.production.candidates", { ready: production.readyCandidateCount, total: production.candidateCount })}`}
                </span>
            ) : null}
            {card.imageMissing || card.videoMissing ? (
                <span className="w-full text-[11px]" style={{ color: theme.error.strong }}>
                    {t("storyboard.board.productMissing")}
                </span>
            ) : null}
            {onFill ? (
                <span
                    role="button"
                    tabIndex={0}
                    className="flex w-full items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                    style={{ color: theme.toolbar.item }}
                    onClick={(event) => {
                        event.stopPropagation();
                        onFill();
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") onFill();
                    }}
                >
                    <History className="size-3" />
                    {t("storyboard.board.fillFromHistory")}
                </span>
            ) : null}
        </>
    );

    const className = "flex flex-col gap-1.5 rounded-lg border p-1.5 text-left";
    const cardStyle = { borderColor: theme.toolbar.border, opacity: dragging ? 0.45 : 1 };
    const dragProps = draggable
        ? {
              draggable: true,
              onDragStart: (event: React.DragEvent) => {
                  event.dataTransfer.effectAllowed = "move";
                  onDragStart();
              },
              onDragOver: (event: React.DragEvent) => {
                  event.preventDefault();
                  onDragOver();
              },
              onDrop: (event: React.DragEvent) => {
                  event.preventDefault();
                  onDrop();
              },
              onDragEnd,
          }
        : {};
    if (!onFocusNode) {
        return (
            <div className={className} style={cardStyle} {...dragProps}>
                {body}
            </div>
        );
    }
    return (
        <button type="button" className={`${className} transition hover:bg-black/5 dark:hover:bg-white/10`} style={cardStyle} title={card.title || board.title} onClick={() => onFocusNode(card.focusNodeId || board.nodeId)} {...dragProps}>
            {body}
        </button>
    );
}
