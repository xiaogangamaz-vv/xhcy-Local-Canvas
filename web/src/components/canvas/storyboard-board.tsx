import { useMemo, useState, useSyncExternalStore, type CSSProperties } from "react";
import { ChevronDown, ChevronUp, Clapperboard, Crosshair, Film, Image as ImageIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { buildStoryboardBoards, STORYBOARD_SHOT_STATES, type StoryboardBoardModel, type StoryboardCardModel } from "@/lib/canvas/storyboard-view-model";
import { getImagePreviewRevision, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";

// 与 storyboard-stage-panel 同口径：主题 token 里没有状态色，失败/缺失这类警示沿用该常量。
const ERROR_COLOR = "#ef4444";

type StoryboardBoardProps = {
    /** 当前画布的节点列表（页面本地状态，与 project.tsx 的 nodes 同源）。 */
    nodes: CanvasNodeData[];
    /** 可选：定位到节点（卡片优先定位产物节点，无产物时定位分镜表节点）。 */
    onFocusNode?: (nodeId: string) => void;
    /** 可选：覆盖浮层定位（默认右上，与阶段面板同锚点；同屏出现时由挂载方错开）。 */
    style?: CSSProperties;
};

/**
 * 分镜故事板：把分镜表节点的镜像渲染成镜头卡片墙（缩略图 + 镜号/景别/时长/状态）加顶部总览，
 * 只读不写——确认、改稿仍走阶段面板与 Agent。画布上没有有效镜像节点时不渲染。
 */
export function StoryboardBoard({ nodes, onFocusNode, style }: StoryboardBoardProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [collapsed, setCollapsed] = useState(false);
    const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

    const boards = useMemo(() => buildStoryboardBoards(nodes), [nodes]);
    const board = boards.find((item) => item.nodeId === selectedNodeId) || boards[0];

    if (!board) return null;
    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };

    if (collapsed) {
        return (
            <div className="absolute right-4 top-[76px] z-40" style={style} {...stop}>
                <button
                    type="button"
                    className="flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs shadow-lg backdrop-blur transition hover:opacity-80"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={() => setCollapsed(false)}
                    aria-label={t("storyboard.board.expand")}
                >
                    <Clapperboard className="size-3.5" />
                    {t("storyboard.board.title")}
                    <ChevronDown className="size-3.5" style={{ color: theme.node.muted }} />
                </button>
            </div>
        );
    }

    const { summary } = board;
    const stateLine = STORYBOARD_SHOT_STATES.filter((state) => summary.stateCounts[state] > 0)
        .map((state) => `${t(`canvas.storyboardPanel.shotStates.${state}`)} ${summary.stateCounts[state]}`)
        .join(" · ");

    return (
        <div className="absolute right-4 top-[76px] z-40 w-[min(620px,calc(100vw-2rem))] overflow-hidden rounded-xl border shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, ...style }} {...stop}>
            <div className="flex items-center justify-between px-3 py-2">
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.text }}>
                    <Clapperboard className="size-3.5 shrink-0" />
                    {t("storyboard.board.title")}
                    <span className="truncate font-normal" style={{ color: theme.node.muted }}>
                        {board.title}
                    </span>
                </span>
                <span className="flex shrink-0 items-center">
                    {onFocusNode ? (
                        <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => onFocusNode(board.nodeId)} aria-label={t("storyboard.board.locate")}>
                            <Crosshair className="size-4" />
                        </button>
                    ) : null}
                    <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => setCollapsed(true)} aria-label={t("storyboard.board.collapse")}>
                        <ChevronUp className="size-4" />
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
                {summary.missingProductShots > 0 ? <div style={{ color: ERROR_COLOR }}>{t("storyboard.board.summaryMissing", { count: summary.missingProductShots })}</div> : null}
            </div>

            <div className="max-h-[min(560px,62vh)] overflow-y-auto" style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
                {board.cards.length === 0 ? (
                    <div className="px-3 py-3 text-[11px]" style={{ color: theme.node.muted }}>
                        {t("storyboard.board.empty")}
                    </div>
                ) : (
                    <div className="grid grid-cols-3 gap-2 p-3">
                        {board.cards.map((card) => (
                            <StoryboardCard key={card.key} card={card} board={board} theme={theme} onFocusNode={onFocusNode} />
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

function StoryboardCard({ card, board, theme, onFocusNode }: { card: StoryboardCardModel; board: StoryboardBoardModel; theme: CanvasTheme; onFocusNode?: (nodeId: string) => void }) {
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
    const clickable = !!onFocusNode;

    const body = (
        <>
            <span className="relative grid aspect-video w-full place-items-center overflow-hidden rounded-md">
                {imageUrl ? (
                    <img src={imageUrl} alt="" className="size-full object-cover" />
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
                    {String(card.no).padStart(2, "0")}
                </span>
                <span className="min-w-0 flex-1 truncate">{card.title || t("canvas.storyboardPanel.untitledShot")}</span>
            </span>
            <span className="flex w-full items-center gap-1.5 text-[11px] tabular-nums">
                <span className="min-w-0 flex-1 truncate" style={{ color: theme.node.muted }}>
                    {meta}
                </span>
                <span className="shrink-0" style={{ color: card.state === "failed" ? ERROR_COLOR : theme.node.muted }}>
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
            {card.imageMissing || card.videoMissing ? (
                <span className="w-full text-[11px]" style={{ color: ERROR_COLOR }}>
                    {t("storyboard.board.productMissing")}
                </span>
            ) : null}
        </>
    );

    const className = "flex flex-col gap-1.5 rounded-lg border p-1.5 text-left";
    const cardStyle = { borderColor: theme.toolbar.border };
    if (!clickable) {
        return (
            <div className={className} style={cardStyle}>
                {body}
            </div>
        );
    }
    return (
        <button type="button" className={`${className} transition hover:bg-black/5 dark:hover:bg-white/10`} style={cardStyle} title={card.title || board.title} onClick={() => onFocusNode(card.focusNodeId || board.nodeId)}>
            {body}
        </button>
    );
}
