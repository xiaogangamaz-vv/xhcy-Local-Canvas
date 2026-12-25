import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AudioLines, Blend, Captions, Clapperboard, Crosshair, Eye, EyeOff, Film, Image as ImageIcon, LayoutGrid, ListVideo, Minus, Moon, Play, Plus, RotateCcw, Scissors, Sparkles, Sun, Type, Volume2, VolumeX, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    assembleFilmSequence,
    SEQUENCE_CLIP_SOFT_LIMIT,
    SEQUENCE_TRANSITION_KINDS,
    snapTrimDuration,
    withSequenceClipEdit,
    withSequenceDetachedAudio,
    withSequenceSegmentEnabled,
    withSequenceShotDuration,
    withSequenceShotEnabled,
    withSequenceShotOrder,
    withSequenceShotTrack,
    withSequenceShotsDurationReset,
    withSequenceShotsEnabled,
    withSequenceSplitAdded,
    withSequenceSplitsCleared,
    withSequenceTrackState,
    withSequenceTextClips,
    withSequenceTransition,
    type SequenceEdits,
    type SequenceShotClip,
    type SequenceTrackState,
    type SequenceTransitionKind,
} from "@/lib/canvas/sequence-model";
import { clampPxPerSec, evaluateSplit, SequenceClipEditor, TIMELINE_PX_PER_SEC_DEFAULT, TIMELINE_PX_PER_SEC_MAX, TIMELINE_PX_PER_SEC_MIN } from "./sequence-clip-editor";
import { isTransitionApproximate, transitionDurationSec, transitionPreviewProgress, transitionVisualAt } from "@/lib/canvas/sequence-transition";
import { SequenceAiPanel } from "./sequence-ai-panel";
import { SequencePreviewPlayer } from "./sequence-preview-player";
import { SequenceTextEditor } from "./sequence-text-editor";
import { SequenceTextOverlay } from "./sequence-text-overlay";
import { getImagePreviewRevision, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasChromeStore } from "@/stores/use-canvas-chrome-store";
import { findStoryboardMirrorNodes } from "@/lib/canvas/storyboard-mirror";
import { withSequenceBoardOwner } from "@/lib/canvas/sequence-model";
import type { CanvasNodeData } from "@/types/canvas";

/** 轨道行高（像素）：标签列与轨道区共用，保证多轨同轴对齐。隐藏轨折叠为 COLLAPSED_LANE_HEIGHT。 */
const RULER_HEIGHT = 18;
const VIDEO_LANE_HEIGHT = 68;
const TRACK_GAP_HEIGHT = 8;
const SUBTITLE_LANE_HEIGHT = 28;
const TEXT_LANE_HEIGHT = 28;
const AUDIO_LANE_HEIGHT = 32;
const COLLAPSED_LANE_HEIGHT = 22;

/** 转场库五种：图标 + i18n 名称/说明 key（timeline4a 前缀）。 */
const TRANSITION_META: Record<SequenceTransitionKind, { icon: typeof Scissors; nameKey: string; descKey: string }> = {
    cut: { icon: Scissors, nameKey: "transitionCutName", descKey: "transitionCutDesc" },
    dissolve: { icon: Blend, nameKey: "transitionDissolveName", descKey: "transitionDissolveDesc" },
    "fade-black": { icon: Moon, nameKey: "transitionFadeBlackName", descKey: "transitionFadeBlackDesc" },
    "fade-white": { icon: Sun, nameKey: "transitionFadeWhiteName", descKey: "transitionFadeWhiteDesc" },
    "pixel-dissolve": { icon: LayoutGrid, nameKey: "transitionPixelName", descKey: "transitionPixelDesc" },
};

type SequenceTimelinePanelProps = {
    /** 当前画布的节点列表（页面本地状态，与 project.tsx 的 nodes 同源）。 */
    nodes: CanvasNodeData[];
    /** 已落盘的时间线编辑（项目数据 sequence 字段），undefined = 未编辑。 */
    edits?: SequenceEdits;
    /** 序列变更唯一出口：回写页面状态后走既有历史/持久化路径（可撤销）。 */
    onEditsChange: (edits: SequenceEdits) => void;
    /** 可选：定位到节点（镜头优先定位产物节点，无产物时定位分镜表节点）。 */
    onFocusNode?: (nodeId: string) => void;
    /** AI 剪辑文本模型通道（集成者注入既有渠道）；未注入时 AI 面板内选片/音效禁用明示。 */
    callTextModel?: (prompt: string) => Promise<string>;
    /** 是否展开（底部停靠）；收起态的入口由挂载方（底部把手）负责。 */
    open: boolean;
    /** 关闭面板（收起）回调。 */
    onClose: () => void;
};

const formatClock = (sec: number) => {
    const total = Math.max(0, Math.round(sec));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

const formatSeconds = (sec: number) => (Number.isInteger(sec) ? String(sec) : String(Math.round(sec * 10) / 10));

/**
 * 成片时间线：底部停靠面板，把序列模型渲染成多轨时间线——视频轨（可多行）是按镜头序列
 * 横向排布的胶片条（缩略图+时长），字幕轨/音频轨同轴对齐。
 * 编辑（ComfyReel #20 子集）：拖拽排序、拖到轨道之间开新轨/拖到已有轨换轨、点击标尺放播放头、
 * 选中镜头右缘修剪手柄拖动改时长（吸附播放头与下一镜边界）、视频轨空白处框选多镜批量
 * 启用/停用/恢复时长（一次回调 = 一条历史）、转场标记点开转场库贴预览并应用。
 * 轨道只是组织层（顺序/起点/导出不随轨道变，见 sequence-model）；MP4 成片合成在导出弹窗（mp4-export，WebCodecs+mp4-muxer，上限 10 分钟明示）。
 * 画布上没有分镜表时不渲染。
 */
export function SequenceTimelinePanel({ nodes, edits, onEditsChange: rawOnEditsChange, onFocusNode, open, onClose, callTextModel }: SequenceTimelinePanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [selectedKey, setSelectedKey] = useState<string | null>(null);
    const [durationDraft, setDurationDraft] = useState<string | null>(null);
    const [dragKey, setDragKey] = useState<string | null>(null);
    const [dropTarget, setDropTarget] = useState<{ key: string; after: boolean } | null>(null);
    const [playheadSec, setPlayheadSec] = useState<number | null>(null);
    const [trimPreview, setTrimPreview] = useState<{ key: string; durationSec: number; snappedTo: "playhead" | "next" | null } | null>(null);
    const [marqueeKeys, setMarqueeKeys] = useState<string[]>([]);
    const [marqueeRect, setMarqueeRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
    const [transitionKey, setTransitionKey] = useState<string | null>(null);
    const [pxPerSec, setPxPerSec] = useState(TIMELINE_PX_PER_SEC_DEFAULT);
    const [section, setSection] = useState<"preview" | "text" | "ai" | null>(null);
    const lanesRef = useRef<HTMLDivElement | null>(null);

    // B4：当前表与故事板/导出弹窗共用；多表无选择时 film 为 null 显示选表器。
    const currentBoardNodeId = useCanvasChromeStore((state) => state.currentBoardNodeId);
    const setCurrentBoardNodeId = useCanvasChromeStore((state) => state.setCurrentBoardNodeId);
    const boards = useMemo(() => findStoryboardMirrorNodes(nodes), [nodes]);
    const film = useMemo(() => assembleFilmSequence(nodes, edits, currentBoardNodeId || undefined), [nodes, edits, currentBoardNodeId]);
    const editsBelongToOtherBoard = Boolean(film && edits?.boardNodeId && edits.boardNodeId !== film.storyboardNodeId);
    const onEditsChange = (next: SequenceEdits) => {
        if (!film) return;
        // 编辑已绑定另一张表：不静默覆盖/套用，本表时间线只读（横幅明示），导出仍可逐场进行。
        if (editsBelongToOtherBoard) return;
        rawOnEditsChange(withSequenceBoardOwner(next, film.storyboardNodeId));
    };
    const selected = film?.shots.find((shot) => shot.key === selectedKey);

    useEffect(() => {
        setDurationDraft(null);
    }, [selectedKey]);

    if (!open) return null;
    if (!film) {
        if (!boards.length) return null;
        const stopProps = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };
        return (
            <div className="absolute inset-x-3 bottom-3 z-40 rounded-xl border px-3 py-3 shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} {...stopProps}>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span>{t("canvas.jianying.selectBoard", { defaultValue: "选择分镜表（共 {{count}} 张）", count: boards.length })}</span>
                    {boards.map(({ node: board, mirror }) => (
                        <button key={board.id} type="button" className="rounded-md border px-2 py-1 transition hover:bg-black/5 dark:hover:bg-white/10" style={{ borderColor: theme.toolbar.border }} onClick={() => setCurrentBoardNodeId(board.id)}>
                            {board.title || board.id}（{mirror.shots.length} 镜）
                        </button>
                    ))}
                    <button type="button" className="ml-auto rounded-md px-1.5 py-0.5 transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={onClose} aria-label={t("storyboard.timeline.collapse")}>
                        <X className="size-4" />
                    </button>
                </div>
                <div className="mt-1 text-[11px]" style={{ color: theme.node.muted }}>
                    {t("storyboard.timeline.boardOwnerUnknown", { defaultValue: "项目有多张分镜表，时间线范围须先明确选择一张，不会自动采用第一张。" })}
                </div>
            </div>
        );
    }
    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };

    const axisPx = Math.max(1, Math.round(film.axisDurationSec * pxPerSec));
    const tickStepSec = pxPerSec < 12 ? 10 : pxPerSec < 44 ? 5 : 2;
    const ticks: number[] = [];
    for (let sec = 0; sec <= film.axisDurationSec; sec += tickStepSec) ticks.push(sec);
    const trackCount = film.trackCount;
    const trackStateOf = (key: string): SequenceTrackState => film.trackStates[key] || {};
    const videoLaneHeight = (track: number) => (trackStateOf(`video-${track}`).hidden ? COLLAPSED_LANE_HEIGHT : VIDEO_LANE_HEIGHT);
    const textLaneHeight = trackStateOf("text").hidden ? COLLAPSED_LANE_HEIGHT : TEXT_LANE_HEIGHT;
    const subtitleLaneHeight = trackStateOf("subtitle").hidden ? COLLAPSED_LANE_HEIGHT : SUBTITLE_LANE_HEIGHT;
    const audioLaneHeight = trackStateOf("audio").hidden ? COLLAPSED_LANE_HEIGHT : AUDIO_LANE_HEIGHT;
    const lanesHeight =
        RULER_HEIGHT +
        Array.from({ length: trackCount }, (_, track) => videoLaneHeight(track) + TRACK_GAP_HEIGHT).reduce((sum, h) => sum + h, 0) +
        textLaneHeight +
        subtitleLaneHeight +
        audioLaneHeight;
    const warningCount = (film.missingReport.length ? 1 : 0) + (film.overClipLimit ? 1 : 0);
    const sectionHeight = section === "preview" ? 340 : section ? 300 : 0;
    const panelHeight =
        88 + lanesHeight + warningCount * 20 + (marqueeKeys.length ? 28 : 0) + (transitionKey ? 112 : 0) + (selected ? 118 : 0) + sectionHeight;

    const commitDuration = () => {
        if (!selected || durationDraft === null) return;
        const value = Number.parseFloat(durationDraft);
        setDurationDraft(null);
        if (!Number.isFinite(value) || value < 0.5 || value === selected.durationSec) return;
        // 输入框显示有效时长（已除倍速），落盘覆盖是基础时长口径，须乘回倍速。
        onEditsChange(withSequenceShotDuration(edits, selected.key, Math.round(value * selected.speed * 10) / 10));
    };

    const handleDrop = (targetKey: string, after: boolean) => {
        if (!dragKey || dragKey === targetKey) return;
        const keys = film.shots.map((shot) => shot.key).filter((key) => key !== dragKey);
        const targetIndex = keys.indexOf(targetKey);
        if (targetIndex < 0) return;
        keys.splice(targetIndex + (after ? 1 : 0), 0, dragKey);
        onEditsChange(withSequenceShotOrder(edits, keys));
    };

    /** 拖到已有轨：只换轨，不改顺序。 */
    const handleTrackDrop = (track: number) => {
        if (!dragKey) return;
        const shot = film.shots.find((item) => item.key === dragKey);
        if (shot && shot.track !== track) onEditsChange(withSequenceShotTrack(edits, dragKey, track));
    };

    /** 拖到第 afterTrack 轨之后的间隙：在该处插入新轨，下方轨道整体下移一格，被拖镜头落入新轨。 */
    const handleNewTrackDrop = (afterTrack: number) => {
        if (!dragKey) return;
        const insertAt = afterTrack + 1;
        let next = edits;
        for (const shot of film.shots) {
            if (shot.key !== dragKey && shot.track >= insertAt) next = withSequenceShotTrack(next, shot.key, shot.track + 1);
        }
        next = withSequenceShotTrack(next, dragKey, insertAt);
        onEditsChange(next);
    };

    const laneTop = (track: number) =>
        RULER_HEIGHT + Array.from({ length: track }, (_, t) => videoLaneHeight(t) + TRACK_GAP_HEIGHT).reduce((sum, h) => sum + h, 0);

    const startMarquee = (event: React.PointerEvent) => {
        if (event.button !== 0 || !lanesRef.current) return;
        const box = lanesRef.current.getBoundingClientRect();
        const x0 = event.clientX - box.left;
        const y0 = event.clientY - box.top;
        const move = (moveEvent: PointerEvent) => {
            setMarqueeRect({ x0, y0, x1: moveEvent.clientX - box.left, y1: moveEvent.clientY - box.top });
        };
        const up = (upEvent: PointerEvent) => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            const x1 = upEvent.clientX - box.left;
            const y1 = upEvent.clientY - box.top;
            setMarqueeRect(null);
            if (Math.abs(x1 - x0) < 6 && Math.abs(y1 - y0) < 6) return;
            const left = Math.min(x0, x1);
            const right = Math.max(x0, x1);
            const top = Math.min(y0, y1);
            const bottom = Math.max(y0, y1);
            const picked = film.shots
                .filter((shot) => {
                    const clipLeft = shot.startSec * pxPerSec;
                    const clipRight = clipLeft + Math.max(56, shot.durationSec * pxPerSec - 3);
                    const clipTop = laneTop(shot.track);
                    return clipRight >= left && clipLeft <= right && clipTop + videoLaneHeight(shot.track) >= top && clipTop <= bottom;
                })
                .map((shot) => shot.key);
            setMarqueeKeys(picked);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
    };

    const startTrim = (shot: SequenceShotClip, event: React.PointerEvent) => {
        event.preventDefault();
        event.stopPropagation();
        const startX = event.clientX;
        const index = film.shots.findIndex((item) => item.key === shot.key);
        const nextShot = film.shots[index + 1];
        const compute = (clientX: number) =>
            snapTrimDuration({
                startSec: shot.startSec,
                rawDurationSec: shot.durationSec + (clientX - startX) / pxPerSec,
                playheadSec,
                nextStartSec: nextShot ? nextShot.startSec : null,
            });
        const move = (moveEvent: PointerEvent) => setTrimPreview({ key: shot.key, ...compute(moveEvent.clientX) });
        const up = (upEvent: PointerEvent) => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            const { durationSec } = compute(upEvent.clientX);
            setTrimPreview(null);
            // 修剪算出的是有效时长，落盘覆盖为基础时长口径，乘回倍速。
            if (durationSec !== shot.durationSec) onEditsChange(withSequenceShotDuration(edits, shot.key, Math.round(durationSec * shot.speed * 10) / 10));
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
    };

    const sourceLabel = selected ? t(`storyboard.timeline.durationFrom.${selected.durationSource}`) : "";
    const transitionShot = transitionKey ? film.shots.find((shot) => shot.key === transitionKey) : undefined;
    const transitionNext = transitionShot ? film.shots[film.shots.findIndex((shot) => shot.key === transitionShot.key) + 1] : undefined;

    return (
        <div className="absolute inset-x-0 bottom-0 z-[55] flex flex-col" style={{ height: panelHeight, background: theme.toolbar.panel, borderTop: `1px solid ${theme.toolbar.border}` }} {...stop}>
            <div className="flex items-center justify-between px-3 py-2">
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.text }}>
                    <ListVideo className="size-3.5 shrink-0" />
                    {t("storyboard.timeline.title")}
                    <span className="truncate font-normal tabular-nums" style={{ color: theme.node.muted }}>
                        {t("storyboard.timeline.summary", { total: film.shots.length, enabled: film.enabledShots, duration: formatClock(film.totalDurationSec) })}
                        {film.frame.width > 0
                            ? ` · ${t("storyboard.timeline.frame", { width: film.frame.width, height: film.frame.height })}`
                            : film.shots.length
                              ? ` · ${t("storyboard.timeline.frameUnknown")}`
                              : null}
                        {playheadSec !== null ? ` · ${t("storyboard.timeline.playhead", { time: formatClock(playheadSec) })}` : ""}
                        {trimPreview?.snappedTo ? ` · ${t(trimPreview.snappedTo === "playhead" ? "storyboard.timeline.snappedPlayhead" : "storyboard.timeline.snappedNext")}` : ""}
                    </span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                    {(
                        [
                            ["preview", Play, "storyboard.timeline4a.sectionPreview"],
                            ["text", Type, "storyboard.timeline4a.sectionText"],
                            ["ai", Sparkles, "storyboard.timeline4a.sectionAi"],
                        ] as const
                    ).map(([key, Icon, labelKey]) => (
                        <button
                            key={key}
                            type="button"
                            className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.toolbar.item, background: section === key ? theme.toolbar.activeBg : undefined }}
                            onClick={() => setSection((current) => (current === key ? null : key))}
                            aria-pressed={section === key}
                        >
                            <Icon className="size-3.5" />
                            {t(labelKey)}
                        </button>
                    ))}
                    <span className="flex items-center gap-0.5" title={t("storyboard.timeline4a.zoom")}>
                        <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40" style={{ color: theme.toolbar.item }} disabled={pxPerSec <= TIMELINE_PX_PER_SEC_MIN} onClick={() => setPxPerSec((value) => clampPxPerSec(value - 4))} aria-label={t("storyboard.timeline4a.zoomOut")}>
                            <Minus className="size-3.5" />
                        </button>
                        <input
                            type="range"
                            min={TIMELINE_PX_PER_SEC_MIN}
                            max={TIMELINE_PX_PER_SEC_MAX}
                            step={1}
                            value={pxPerSec}
                            aria-label={t("storyboard.timeline4a.zoom")}
                            className="w-24 accent-current"
                            style={{ color: theme.toolbar.item }}
                            onChange={(event) => setPxPerSec(clampPxPerSec(Number.parseFloat(event.target.value)))}
                        />
                        <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40" style={{ color: theme.toolbar.item }} disabled={pxPerSec >= TIMELINE_PX_PER_SEC_MAX} onClick={() => setPxPerSec((value) => clampPxPerSec(value + 4))} aria-label={t("storyboard.timeline4a.zoomIn")}>
                            <Plus className="size-3.5" />
                        </button>
                        <span className="w-16 text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                            {t("storyboard.timeline4a.zoomValue", { value: pxPerSec })}
                        </span>
                    </span>
                    {onFocusNode ? (
                        <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => onFocusNode(film.storyboardNodeId)} aria-label={t("storyboard.timeline.locateStoryboard")}>
                            <Crosshair className="size-4" />
                        </button>
                    ) : null}
                    <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={onClose} aria-label={t("storyboard.timeline.collapse")}>
                        <X className="size-4" />
                    </button>
                </span>
            </div>

            {boards.length > 1 ? (
                <div className="flex flex-wrap items-center gap-2 px-3 pb-1 text-[11px]" style={{ color: theme.node.muted }}>
                    <span>{t("canvas.jianying.selectBoard", { defaultValue: "选择分镜表（共 {{count}} 张）", count: boards.length })}</span>
                    <select value={film.storyboardNodeId} onChange={(event) => setCurrentBoardNodeId(event.target.value)} className="rounded border bg-transparent px-1.5 py-0.5" style={{ borderColor: theme.toolbar.border, color: theme.node.text }}>
                        {boards.map(({ node: board, mirror }) => (
                            <option key={board.id} value={board.id}>{board.title || board.id}（{mirror.shots.length} 镜）</option>
                        ))}
                    </select>
                    {editsBelongToOtherBoard ? <span role="alert">{t("storyboard.timeline.editsOtherBoard", { defaultValue: "现有时间线编辑属于另一张分镜表，本表只读查看、未套用该编辑；逐场导出不受影响。" })}</span> : null}
                </div>
            ) : null}
            {film.missingReport.length ? (
                <div className="px-3 pb-1 text-[11px]" style={{ color: theme.error.strong }} role="alert">
                    {t("storyboard.timeline4a.missingTitle")}：
                    {film.missingReport
                        .map((item) => t(item.reason === "product-missing" ? "storyboard.timeline4a.missingDeleted" : "storyboard.timeline4a.missingNone", { no: item.no }))
                        .join("；")}
                </div>
            ) : null}
            {film.overClipLimit ? (
                <div className="px-3 pb-1 text-[11px]" style={{ color: theme.error.strong }} role="alert">
                    {t("storyboard.timeline4a.overLimit", { count: film.enabledSegmentCount, limit: SEQUENCE_CLIP_SOFT_LIMIT })}
                </div>
            ) : null}
            <div className="px-3 pb-1 text-[11px]" style={{ color: theme.node.faint }}>
                {t("storyboard.timeline.playheadHint")} · {t("storyboard.timeline.marqueeHint")} · {t("storyboard.timeline.newTrackHint")}
            </div>

            {section ? (
                <div className="overflow-y-auto px-3 pb-2" style={{ height: sectionHeight }}>
                    {section === "preview" ? (
                        <SequencePreviewPlayer
                            film={film}
                            nodes={nodes}
                            onTimeChange={(sec) => setPlayheadSec(sec)}
                            renderText={(currentSec, plan) => (
                                <SequenceTextOverlay
                                    textClips={plan.textClips.map((clip) => ({ ...clip, startSec: clip.previewStartSec, durationSec: Math.max(0.1, clip.previewEndSec - clip.previewStartSec) }))}
                                    currentSec={currentSec}
                                    frame={film.frame}
                                />
                            )}
                        />
                    ) : section === "text" ? (
                        <SequenceTextEditor clips={edits?.textClips ?? []} totalDurationSec={film.totalDurationSec} onChange={(clips) => onEditsChange(withSequenceTextClips(edits, clips))} />
                    ) : (
                        <SequenceAiPanel film={film} nodes={nodes} edits={edits} onEditsChange={onEditsChange} callTextModel={callTextModel} />
                    )}
                </div>
            ) : null}

            {marqueeKeys.length ? (
                <div className="flex flex-wrap items-center gap-2 px-3 py-1 text-[11px]" style={{ borderTop: `1px solid ${theme.toolbar.border}`, color: theme.node.text }}>
                    <span className="tabular-nums">{t("storyboard.timeline.batchSelected", { count: marqueeKeys.length })}</span>
                    <button type="button" className="rounded-md px-1.5 py-0.5 transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => onEditsChange(withSequenceShotsEnabled(edits, marqueeKeys, true))}>
                        {t("storyboard.timeline.batchEnable")}
                    </button>
                    <button type="button" className="rounded-md px-1.5 py-0.5 transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => onEditsChange(withSequenceShotsEnabled(edits, marqueeKeys, false))}>
                        {t("storyboard.timeline.batchDisable")}
                    </button>
                    <button type="button" className="rounded-md px-1.5 py-0.5 transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => onEditsChange(withSequenceShotsDurationReset(edits, marqueeKeys))}>
                        {t("storyboard.timeline.batchResetDuration")}
                    </button>
                    <button type="button" className="rounded-md px-1.5 py-0.5 transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => setMarqueeKeys([])}>
                        {t("storyboard.timeline.batchClear")}
                    </button>
                </div>
            ) : null}

            <div className="flex min-h-0 flex-1" style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
                <div className="w-[84px] shrink-0 select-none" style={{ color: theme.node.muted, borderRight: `1px solid ${theme.toolbar.border}` }}>
                    <div style={{ height: RULER_HEIGHT }} />
                    {Array.from({ length: trackCount }, (_, track) => (
                        <div key={track}>
                            <TrackHead
                                icon={<Film className="size-3.5 shrink-0" />}
                                label={t("storyboard.timeline.trackLabel", { no: track + 1 })}
                                height={videoLaneHeight(track)}
                                state={trackStateOf(`video-${track}`)}
                                onToggle={(patch) => onEditsChange(withSequenceTrackState(edits, `video-${track}`, patch))}
                            />
                            <div style={{ height: TRACK_GAP_HEIGHT }} />
                        </div>
                    ))}
                    <TrackHead
                        icon={<Type className="size-3.5 shrink-0" />}
                        label={t("storyboard.timeline4a.trackText")}
                        height={textLaneHeight}
                        state={trackStateOf("text")}
                        onToggle={(patch) => onEditsChange(withSequenceTrackState(edits, "text", patch))}
                    />
                    <TrackHead
                        icon={<Captions className="size-3.5 shrink-0" />}
                        label={t("storyboard.timeline.trackSubtitle")}
                        height={subtitleLaneHeight}
                        state={trackStateOf("subtitle")}
                        onToggle={(patch) => onEditsChange(withSequenceTrackState(edits, "subtitle", patch))}
                    />
                    <TrackHead
                        icon={<AudioLines className="size-3.5 shrink-0" />}
                        label={t("storyboard.timeline.trackAudio")}
                        height={audioLaneHeight}
                        state={trackStateOf("audio")}
                        onToggle={(patch) => onEditsChange(withSequenceTrackState(edits, "audio", patch))}
                    />
                </div>
                <div className="min-w-0 flex-1 overflow-x-auto">
                    <div ref={lanesRef} className="relative" style={{ width: axisPx, minWidth: "100%", height: lanesHeight }}>
                        <div
                            className="relative cursor-pointer"
                            style={{ height: RULER_HEIGHT }}
                            title={t("storyboard.timeline.playheadHint")}
                            onClick={(event) => {
                                const box = (event.currentTarget as HTMLDivElement).getBoundingClientRect();
                                setPlayheadSec(Math.max(0, Math.round(((event.clientX - box.left) / pxPerSec) * 10) / 10));
                            }}
                        >
                            {ticks.map((sec) => (
                                <span key={sec} className="absolute top-0 text-[10px] tabular-nums" style={{ left: sec * pxPerSec, color: theme.node.faint }}>
                                    {formatClock(sec)}
                                </span>
                            ))}
                        </div>

                        {Array.from({ length: trackCount }, (_, track) => (
                            <div key={track}>
                                <div
                                    className="relative"
                                    style={{ height: videoLaneHeight(track), opacity: trackStateOf(`video-${track}`).muted ? 0.55 : 1 }}
                                    onPointerDown={trackStateOf(`video-${track}`).hidden ? undefined : startMarquee}
                                    onDragOver={(event) => event.preventDefault()}
                                    onDrop={(event) => {
                                        event.preventDefault();
                                        handleTrackDrop(track);
                                        setDragKey(null);
                                        setDropTarget(null);
                                    }}
                                >
                                    {trackStateOf(`video-${track}`).hidden ? (
                                        <span className="flex items-center gap-1 text-[11px] leading-[22px]" style={{ color: theme.node.faint }}>
                                            <EyeOff className="size-3" />
                                            {t("storyboard.timeline4a.trackHidden")}
                                            {trackStateOf(`video-${track}`).muted ? ` · ${t("storyboard.timeline4a.trackMuted")}` : ""}
                                        </span>
                                    ) : null}
                                    {track === 0 && film.shots.length === 0 && !trackStateOf(`video-${track}`).hidden ? (
                                        <span className="text-[11px]" style={{ color: theme.node.muted }}>
                                            {t("storyboard.timeline.empty")}
                                        </span>
                                    ) : null}
                                    {trackStateOf(`video-${track}`).hidden ? null : film.shots
                                        .filter((shot) => shot.track === track)
                                        .map((shot) => {
                                            const index = film.shots.findIndex((item) => item.key === shot.key);
                                            return (
                                                <TimelineShotClip
                                                    key={shot.key}
                                                    shot={shot}
                                                    isLast={index === film.shots.length - 1}
                                                    selected={shot.key === selectedKey}
                                                    marqueeSelected={marqueeKeys.includes(shot.key)}
                                                    dragging={shot.key === dragKey}
                                                    dropSide={dropTarget?.key === shot.key ? (dropTarget.after ? "after" : "before") : null}
                                                    trimDurationSec={trimPreview?.key === shot.key ? trimPreview.durationSec : undefined}
                                                    onSelect={() => setSelectedKey(shot.key)}
                                                    onFocus={onFocusNode ? () => onFocusNode(shot.focusNodeId) : undefined}
                                                    onDragStart={() => setDragKey(shot.key)}
                                                    onDragEnd={() => {
                                                        setDragKey(null);
                                                        setDropTarget(null);
                                                    }}
                                                    onDragOver={(after) => setDropTarget({ key: shot.key, after })}
                                                    onDrop={() => {
                                                        handleDrop(shot.key, dropTarget?.key === shot.key ? dropTarget.after : false);
                                                        setDragKey(null);
                                                        setDropTarget(null);
                                                    }}
                                                    pxPerSec={pxPerSec}
                                                    onSegmentToggle={(segmentId, enabled) => {
                                                        setSelectedKey(shot.key);
                                                        onEditsChange(withSequenceSegmentEnabled(edits, segmentId, enabled));
                                                    }}
                                                    onTrimStart={shot.key === selectedKey ? (event) => startTrim(shot, event) : undefined}
                                                    onTransitionClick={index < film.shots.length - 1 ? () => setTransitionKey(transitionKey === shot.key ? null : shot.key) : undefined}
                                                />
                                            );
                                        })}
                                </div>
                                <div
                                    className="relative"
                                    style={{ height: TRACK_GAP_HEIGHT, background: dragKey ? theme.toolbar.activeBg : undefined, opacity: dragKey ? 0.55 : 1 }}
                                    title={t("storyboard.timeline.newTrackHint")}
                                    onDragOver={(event) => event.preventDefault()}
                                    onDrop={(event) => {
                                        event.preventDefault();
                                        handleNewTrackDrop(track);
                                        setDragKey(null);
                                        setDropTarget(null);
                                    }}
                                />
                            </div>
                        ))}

                        <div className="relative" style={{ height: textLaneHeight, opacity: trackStateOf("text").muted ? 0.55 : 1 }}>
                            <span className="flex items-center gap-1 text-[11px] leading-7" style={{ color: theme.node.faint }}>
                                {trackStateOf("text").hidden ? (
                                    <>
                                        <EyeOff className="size-3" />
                                        {t("storyboard.timeline4a.trackHidden")}
                                    </>
                                ) : film.textClips.length ? null : (
                                    t("storyboard.timeline4a.noTextClips")
                                )}
                                {trackStateOf("text").muted ? ` · ${t("storyboard.timeline4a.trackMuted")}` : ""}
                            </span>
                            {trackStateOf("text").hidden
                                ? null
                                : film.textClips.map((clip) => (
                                      <button
                                          key={clip.id}
                                          type="button"
                                          className="absolute top-0.5 h-6 overflow-hidden truncate rounded px-1 text-left text-[11px] leading-6"
                                          style={{ left: clip.startSec * pxPerSec, width: Math.max(24, clip.durationSec * pxPerSec), background: theme.toolbar.activeBg, color: theme.node.text }}
                                          title={`${clip.text} · ${formatClock(clip.startSec)}`}
                                          onClick={() => setSection("text")}
                                      >
                                          {clip.text}
                                      </button>
                                  ))}
                        </div>

                        <div className="relative" style={{ height: subtitleLaneHeight, opacity: trackStateOf("subtitle").muted ? 0.55 : 1 }}>
                            {trackStateOf("subtitle").hidden ? (
                                <span className="flex items-center gap-1 text-[11px] leading-[22px]" style={{ color: theme.node.faint }}>
                                    <EyeOff className="size-3" />
                                    {t("storyboard.timeline4a.trackHidden")}
                                </span>
                            ) : film.subtitles.length === 0 ? (
                                <span className="text-[11px] leading-7" style={{ color: theme.node.faint }}>
                                    {t("storyboard.timeline.noSubtitles")}
                                </span>
                            ) : null}
                            {trackStateOf("subtitle").hidden ? null : film.subtitles.map((cue) => {
                                const label = cue.speaker ? `${cue.speaker}：${cue.text}` : cue.text;
                                return (
                                    <span
                                        key={cue.key}
                                        className="absolute top-0.5 truncate rounded px-1.5 py-0.5 text-[11px] leading-5"
                                        style={{ left: cue.startSec * pxPerSec, width: Math.max(36, (cue.endSec - cue.startSec) * pxPerSec - 2), background: theme.toolbar.activeBg, color: theme.node.text }}
                                        title={label}
                                    >
                                        {label}
                                    </span>
                                );
                            })}
                        </div>

                        <div className="relative" style={{ height: audioLaneHeight, opacity: trackStateOf("audio").muted ? 0.55 : 1 }}>
                            {trackStateOf("audio").hidden ? (
                                <span className="flex items-center gap-1 text-[11px] leading-[22px]" style={{ color: theme.node.faint }}>
                                    <EyeOff className="size-3" />
                                    {t("storyboard.timeline4a.trackHidden")}
                                    {trackStateOf("audio").muted ? ` · ${t("storyboard.timeline4a.trackMuted")}` : ""}
                                </span>
                            ) : film.audioClips.length === 0 ? (
                                <span className="text-[11px] leading-8" style={{ color: theme.node.faint }}>
                                    {t("storyboard.timeline.noAudio")}
                                </span>
                            ) : null}
                            {trackStateOf("audio").hidden ? null : film.audioClips.map((clip, clipIndex) => (
                                <button
                                    key={`${clip.detachedFromShotKey ?? clip.nodeId}-${clipIndex}`}
                                    type="button"
                                    className="absolute top-0.5 flex items-center gap-1 truncate rounded px-1.5 py-0.5 text-left text-[11px] leading-5 transition hover:bg-black/5 dark:hover:bg-white/10"
                                    style={{
                                        left: clip.startSec * pxPerSec,
                                        width: clip.durationSec !== undefined ? Math.max(44, clip.durationSec * pxPerSec - 2) : 76,
                                        border: `1px ${clip.durationSec !== undefined ? "solid" : "dashed"} ${clip.detachedFromShotKey ? theme.selection.stroke : theme.toolbar.border}`,
                                        background: clip.detachedFromShotKey ? theme.toolbar.activeBg : undefined,
                                        color: theme.node.text,
                                        opacity: clip.hasMedia ? 1 : 0.55,
                                    }}
                                    title={clip.detachedFromShotKey ? `${clip.title} · ${t("storyboard.timeline4a.detachedBadge")}` : clip.title}
                                    onClick={() => onFocusNode?.(clip.nodeId)}
                                >
                                    {clip.muted || trackStateOf("audio").muted ? <VolumeX className="size-3 shrink-0" style={{ color: theme.error.strong }} /> : <AudioLines className="size-3 shrink-0" style={{ color: theme.node.muted }} />}
                                    <span className="min-w-0 flex-1 truncate">{clip.title || t("storyboard.timeline.untitledAudio")}</span>
                                    <span className="shrink-0 tabular-nums" style={{ color: theme.node.muted }}>
                                        {clip.durationSec !== undefined ? t("storyboard.timeline.duration", { seconds: formatSeconds(clip.durationSec) }) : t("storyboard.timeline.audioUnknown")}
                                    </span>
                                </button>
                            ))}
                        </div>

                        {playheadSec !== null ? (
                            <div className="pointer-events-none absolute top-0 z-10" style={{ left: playheadSec * pxPerSec, height: lanesHeight, width: 0, borderLeft: `2px solid ${theme.selection.stroke}` }} aria-label={t("storyboard.timeline.playhead", { time: formatClock(playheadSec) })} />
                        ) : null}
                        {marqueeRect ? (
                            <div
                                className="pointer-events-none absolute z-10 rounded-sm"
                                style={{
                                    left: Math.min(marqueeRect.x0, marqueeRect.x1),
                                    top: Math.min(marqueeRect.y0, marqueeRect.y1),
                                    width: Math.abs(marqueeRect.x1 - marqueeRect.x0),
                                    height: Math.abs(marqueeRect.y1 - marqueeRect.y0),
                                    border: `1px solid ${theme.selection.stroke}`,
                                    background: theme.toolbar.activeBg,
                                    opacity: 0.45,
                                }}
                            />
                        ) : null}
                    </div>
                </div>
            </div>

            {transitionShot && transitionNext ? (
                <div className="flex flex-wrap items-center gap-3 px-3 py-1.5" style={{ borderTop: `1px solid ${theme.toolbar.border}`, color: theme.node.text }}>
                    <span className="text-[11px] font-medium">{t("storyboard.timeline.transitionLibrary")}</span>
                    <TransitionPreview from={transitionShot} to={transitionNext} kind={transitionShot.transitionAfter} />
                    {SEQUENCE_TRANSITION_KINDS.map((kind) => {
                        const meta = TRANSITION_META[kind];
                        const Icon = meta.icon;
                        const active = transitionShot.transitionAfter === kind;
                        return (
                            <button
                                key={kind}
                                type="button"
                                className="flex max-w-44 flex-col items-start gap-0.5 rounded-md px-2 py-1 text-left transition hover:bg-black/5 dark:hover:bg-white/10"
                                style={active ? { background: theme.toolbar.activeBg, color: theme.node.text, boxShadow: `inset 0 0 0 1px ${theme.selection.stroke}` } : { color: theme.toolbar.item }}
                                title={t("storyboard.timeline.transitionApplyHint")}
                                aria-pressed={active}
                                onClick={() => onEditsChange(withSequenceTransition(edits, transitionShot.key, kind))}
                            >
                                <span className="flex items-center gap-1 text-[11px] font-medium">
                                    <Icon className="size-3" />
                                    {t(`storyboard.timeline4a.${meta.nameKey}`)}
                                </span>
                                <span className="text-[10px] leading-tight" style={{ color: theme.node.muted }}>
                                    {t(`storyboard.timeline4a.${meta.descKey}`)}
                                </span>
                            </button>
                        );
                    })}
                    <span className="text-[11px]" style={{ color: theme.node.muted }}>
                        {t("storyboard.timeline.shotLabel", { no: transitionShot.no })} → {t("storyboard.timeline.shotLabel", { no: transitionNext.no })}
                    </span>
                    <button type="button" className="ml-auto flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => setTransitionKey(null)} aria-label={t("storyboard.timeline.collapse")}>
                        <X className="size-3.5" />
                    </button>
                </div>
            ) : null}

            {selected ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5" style={{ borderTop: `1px solid ${theme.toolbar.border}`, color: theme.node.text }}>
                    <span className="text-xs font-medium">
                        {t("storyboard.timeline.shotLabel", { no: selected.no })}
                        {selected.title ? <span className="ml-1.5 font-normal" style={{ color: theme.node.muted }}>{selected.title}</span> : null}
                    </span>
                    {selected.shotSize ? (
                        <span className="text-[11px]" style={{ color: theme.node.muted }}>
                            {selected.shotSize}
                        </span>
                    ) : null}
                    <label className="flex items-center gap-1 text-[11px]" style={{ color: theme.node.muted }}>
                        {t("storyboard.timeline.durationLabel")}
                        <input
                            type="number"
                            min={0.5}
                            step={0.5}
                            className="w-16 rounded-md border bg-transparent px-1.5 py-0.5 text-xs tabular-nums outline-none"
                            style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                            value={durationDraft ?? formatSeconds(trimPreview?.key === selected.key ? trimPreview.durationSec : selected.durationSec)}
                            onChange={(event) => setDurationDraft(event.target.value)}
                            onBlur={commitDuration}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                            }}
                        />
                    </label>
                    <span className="text-[11px]" style={{ color: theme.node.muted }}>
                        {sourceLabel}
                    </span>
                    {selected.durationSource === "override" ? (
                        <button type="button" className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => onEditsChange(withSequenceShotDuration(edits, selected.key, undefined))}>
                            <RotateCcw className="size-3" />
                            {t("storyboard.timeline.resetDuration")}
                        </button>
                    ) : null}
                    <button
                        type="button"
                        className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.toolbar.item }}
                        onClick={() => onEditsChange(withSequenceShotEnabled(edits, selected.key, !selected.enabled))}
                    >
                        {selected.enabled ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
                        {selected.enabled ? t("storyboard.timeline.disable") : t("storyboard.timeline.enable")}
                    </button>
                    {onFocusNode ? (
                        <button type="button" className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => onFocusNode(selected.focusNodeId)}>
                            <Crosshair className="size-3" />
                            {t("storyboard.timeline.locate")}
                        </button>
                    ) : null}
                    {selected.dialogue ? (
                        <span className="min-w-0 flex-1 truncate text-[11px]" style={{ color: theme.node.muted }} title={selected.speaker ? `${selected.speaker}：${selected.dialogue}` : selected.dialogue}>
                            {selected.speaker ? `${selected.speaker}：` : ""}
                            {selected.dialogue}
                        </span>
                    ) : null}
                </div>
            ) : null}
            {selected ? (
                <SequenceClipEditor
                    shot={selected}
                    playheadSec={playheadSec}
                    onPatch={(patch) => onEditsChange(withSequenceClipEdit(edits, selected.key, patch))}
                    onSplit={() => {
                        const evaluation = evaluateSplit(selected, playheadSec);
                        if (evaluation.ok) onEditsChange(withSequenceSplitAdded(edits, selected.key, evaluation.atSourceSec));
                    }}
                    onClearSplits={() => onEditsChange(withSequenceSplitsCleared(edits, selected.key))}
                    onToggleDetach={() => onEditsChange(withSequenceDetachedAudio(edits, selected.key, !selected.audioDetached))}
                />
            ) : null}
        </div>
    );
}

/** 轨道头：图标+轨名+静音/隐藏开关；隐藏轨折叠后开关仍在轨道头可恢复，静音态图标显形。 */
function TrackHead({
    icon,
    label,
    height,
    state,
    onToggle,
}: {
    icon: React.ReactNode;
    label: string;
    height: number;
    state: SequenceTrackState;
    onToggle: (patch: Partial<SequenceTrackState>) => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const btnClass = "flex size-5 shrink-0 items-center justify-center rounded transition hover:bg-black/5 dark:hover:bg-white/10";
    return (
        <div className="flex items-center gap-0.5 px-1" style={{ height, opacity: state.hidden ? 0.6 : 1 }} title={label}>
            <span style={{ color: theme.node.muted }}>{icon}</span>
            <span className="min-w-0 flex-1 truncate text-[10px]" style={{ color: theme.node.muted }}>
                {label}
            </span>
            <button
                type="button"
                className={btnClass}
                style={state.muted ? { background: theme.toolbar.activeBg, color: theme.error.strong } : { color: theme.toolbar.item }}
                title={t(state.muted ? "storyboard.timeline4a.trackUnmute" : "storyboard.timeline4a.trackMute")}
                aria-label={`${label} ${t(state.muted ? "storyboard.timeline4a.trackUnmute" : "storyboard.timeline4a.trackMute")}`}
                aria-pressed={Boolean(state.muted)}
                onClick={() => onToggle({ muted: state.muted ? undefined : true })}
            >
                {state.muted ? <VolumeX className="size-3" /> : <Volume2 className="size-3" />}
            </button>
            <button
                type="button"
                className={btnClass}
                style={state.hidden ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.toolbar.item }}
                title={t(state.hidden ? "storyboard.timeline4a.trackShow" : "storyboard.timeline4a.trackHide")}
                aria-label={`${label} ${t(state.hidden ? "storyboard.timeline4a.trackShow" : "storyboard.timeline4a.trackHide")}`}
                aria-pressed={Boolean(state.hidden)}
                onClick={() => onToggle({ hidden: state.hidden ? undefined : true })}
            >
                {state.hidden ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
            </button>
        </div>
    );
}

/**
 * 转场贴预览：前后镜双层叠放，rAF 按真实转场时长（transitionDurationSec，
 * 与预览播放器/MP4/导出同一口径）推进进度，opacity/filter/过渡层由
 * transitionVisualAt 驱动；定格-转场-定格循环。替代此前固定 2.4 秒 CSS
 * keyframe 循环（时长/曲线与真实转场无关）。非 cut 为近似（邻段定格帧），
 * 角标显示真实时长，title 明示近似。
 */
function TransitionPreview({ from, to, kind }: { from: SequenceShotClip; to: SequenceShotClip; kind: SequenceTransitionKind }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const durationSec = transitionDurationSec(kind, from.durationSec, to.durationSec);
    const [progress, setProgress] = useState(0);
    useEffect(() => {
        let raf = 0;
        const startedAt = performance.now();
        const tick = (now: number) => {
            setProgress(transitionPreviewProgress((now - startedAt) / 1000, durationSec));
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [durationSec, kind, from.key, to.key]);
    const visual = transitionVisualAt(kind, progress);
    const layerOf = (shot: SequenceShotClip) =>
        shot.thumbnail?.kind === "image"
            ? { kind: "image" as const, url: previewUrlFor(shot.thumbnail.storageKey) || shot.thumbnail.contentUrl }
            : shot.thumbnail?.kind === "video"
              ? { kind: "video" as const, url: shot.thumbnail.contentUrl }
              : undefined;
    const renderLayer = (shot: SequenceShotClip, opacity: number, filter?: string) => {
        const layer = layerOf(shot);
        if (!layer?.url) return <Clapperboard className="absolute inset-0 m-auto size-4" style={{ color: theme.node.faint, opacity }} />;
        return layer.kind === "video" ? (
            <video src={layer.url} className="absolute inset-0 size-full object-cover" style={{ opacity, filter }} muted playsInline preload="metadata" />
        ) : (
            <img src={layer.url} alt="" className="absolute inset-0 size-full object-cover" style={{ opacity, filter }} draggable={false} />
        );
    };
    const title = isTransitionApproximate(kind)
        ? `${t("storyboard.timeline.transitionPreview")} · ${durationSec}s · ${t("timeline4c.transitionApproxKind", { kind, defaultValue: "转场预览近似（{{kind}}，邻段为定格帧）" })}`
        : `${t("storyboard.timeline.transitionPreview")} · ${durationSec}s`;
    return (
        <span className="relative block h-9 w-16 shrink-0 overflow-hidden rounded-md border" style={{ borderColor: theme.toolbar.border, background: theme.node.fill }} title={title} aria-label={title}>
            {renderLayer(from, visual.fromOpacity, visual.filter)}
            {renderLayer(to, visual.toOpacity, visual.filter)}
            {visual.overlayColor ? <span className="pointer-events-none absolute inset-0" style={{ background: visual.overlayColor, opacity: visual.overlayOpacity }} /> : null}
            <span className="absolute bottom-0 right-0 rounded-tl bg-black/55 px-1 text-[9px] leading-3 tabular-nums text-white">{durationSec}s</span>
        </span>
    );
}

function TimelineShotClip({
    shot,
    isLast,
    selected,
    marqueeSelected,
    dragging,
    dropSide,
    trimDurationSec,
    pxPerSec,
    onSegmentToggle,
    onSelect,
    onFocus,
    onDragStart,
    onDragEnd,
    onDragOver,
    onDrop,
    onTrimStart,
    onTransitionClick,
}: {
    shot: SequenceShotClip;
    isLast: boolean;
    selected: boolean;
    marqueeSelected: boolean;
    dragging: boolean;
    dropSide: "before" | "after" | null;
    trimDurationSec?: number;
    pxPerSec: number;
    onSegmentToggle: (segmentId: string, enabled: boolean) => void;
    onSelect: () => void;
    onFocus?: () => void;
    onDragStart: () => void;
    onDragEnd: () => void;
    onDragOver: (after: boolean) => void;
    onDrop: () => void;
    onTrimStart?: (event: React.PointerEvent) => void;
    onTransitionClick?: () => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const thumbnail = shot.thumbnail;
    const imageUrl = thumbnail?.kind === "image" ? previewUrlFor(thumbnail.storageKey) || thumbnail.contentUrl : undefined;
    const videoUrl = thumbnail?.kind === "video" ? thumbnail.contentUrl : undefined;
    const PlaceholderIcon = shot.productKind === "video" || (!shot.productKind && shot.productMissing) ? Film : shot.productKind === "image" ? ImageIcon : Clapperboard;
    const durationSec = trimDurationSec ?? shot.durationSec;
    const slotWidth = durationSec * pxPerSec;
    const width = Math.max(56, slotWidth - 3);

    return (
        <div className="absolute top-0" style={{ left: shot.startSec * pxPerSec, width: slotWidth, height: VIDEO_LANE_HEIGHT }}>
            <div
                role="button"
                tabIndex={0}
                draggable
                aria-label={t("storyboard.timeline.shotLabel", { no: shot.no })}
                className="group absolute left-0 top-0 cursor-grab overflow-hidden rounded-md border text-left active:cursor-grabbing"
                style={{
                    width,
                    height: VIDEO_LANE_HEIGHT - 6,
                    borderColor: theme.toolbar.border,
                    background: theme.node.fill,
                    opacity: dragging ? 0.4 : shot.enabled ? 1 : 0.45,
                    boxShadow: selected || marqueeSelected ? `inset 0 0 0 2px ${theme.selection.stroke}` : dropSide ? `inset ${dropSide === "before" ? "" : "-"}3px 0 0 ${theme.selection.stroke}` : undefined,
                }}
                onClick={onSelect}
                onDoubleClick={() => onFocus?.()}
                onPointerDown={(event) => event.stopPropagation()}
                onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    onDragStart();
                }}
                onDragEnd={onDragEnd}
                onDragOver={(event) => {
                    event.preventDefault();
                    const rect = (event.currentTarget as HTMLDivElement).getBoundingClientRect();
                    onDragOver(event.clientX - rect.left > rect.width / 2);
                }}
                onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onDrop();
                }}
            >
                <span className="relative block w-full overflow-hidden" style={{ height: shot.segments.length > 1 ? 24 : 36 }}>
                    {imageUrl ? (
                        <img src={imageUrl} alt="" className="size-full object-cover" draggable={false} />
                    ) : videoUrl ? (
                        <video src={videoUrl} className="size-full object-cover" muted preload="metadata" />
                    ) : (
                        <span className="grid size-full place-items-center" style={{ color: theme.node.faint }}>
                            <PlaceholderIcon className="size-5" />
                        </span>
                    )}
                    {onFocus ? (
                        <button
                            type="button"
                            className="absolute right-0.5 top-0.5 flex size-5 items-center justify-center rounded bg-black/45 text-white opacity-0 transition group-hover:opacity-100"
                            aria-label={t("storyboard.timeline.locate")}
                            onClick={(event) => {
                                event.stopPropagation();
                                onFocus();
                            }}
                        >
                            <Crosshair className="size-3" />
                        </button>
                    ) : null}
                    {!shot.enabled ? (
                        <span className="absolute left-0.5 top-0.5 flex items-center gap-0.5 rounded bg-black/45 px-1 py-px text-[9px] text-white">
                            <EyeOff className="size-2.5" />
                            {t("storyboard.timeline.disabled")}
                        </span>
                    ) : null}
                    {shot.speed !== 1 || shot.muted || shot.trackMuted || shot.audioDetached ? (
                        <span className="absolute bottom-0.5 left-0.5 flex items-center gap-1 rounded bg-black/45 px-1 py-px text-[9px] tabular-nums text-white">
                            {shot.speed !== 1 ? <span>{shot.speed}×</span> : null}
                            {shot.muted || shot.trackMuted ? <VolumeX className="size-2.5" /> : null}
                            {shot.audioDetached ? <AudioLines className="size-2.5" /> : null}
                        </span>
                    ) : null}
                </span>
                <span className="flex w-full items-center gap-1 px-1.5 py-0.5 text-[11px]" style={{ color: theme.node.text }}>
                    <span className="shrink-0 tabular-nums" style={{ color: theme.node.muted }}>
                        {String(shot.no).padStart(2, "0")}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{shot.title || t("canvas.storyboardPanel.untitledShot")}</span>
                    <span className="shrink-0 tabular-nums" style={{ color: shot.productMissing ? theme.error.strong : theme.node.muted }}>
                        {t("storyboard.timeline.duration", { seconds: formatSeconds(durationSec) })}
                    </span>
                </span>
                {shot.segments.length > 1 ? (
                    <span className="absolute inset-x-0 bottom-0 z-[5] flex" style={{ height: 13, borderTop: `1px solid ${theme.toolbar.border}` }}>
                        {shot.segments.map((segment) => (
                            <button
                                key={segment.id}
                                type="button"
                                draggable={false}
                                className="flex min-w-0 items-center justify-center truncate text-[9px] tabular-nums transition hover:bg-black/10 dark:hover:bg-white/15"
                                style={{
                                    width: `${shot.durationSec > 0 ? (segment.durationSec / shot.durationSec) * 100 : 0}%`,
                                    borderLeft: segment.index > 0 ? `2px solid ${theme.selection.stroke}` : undefined,
                                    background: segment.enabled ? theme.toolbar.activeBg : theme.node.fill,
                                    color: segment.enabled ? theme.node.text : theme.node.faint,
                                    opacity: segment.enabled ? 0.92 : 0.55,
                                    textDecoration: segment.enabled ? undefined : "line-through",
                                }}
                                title={`${t("storyboard.timeline4a.segmentLabel", { index: segment.index + 1 })} · ${t("storyboard.timeline.duration", { seconds: formatSeconds(segment.durationSec) })}${segment.enabled ? "" : ` · ${t("storyboard.timeline4a.segmentDisabled")}`} · ${t("storyboard.timeline4a.segmentToggleHint")}`}
                                aria-label={`${t("storyboard.timeline4a.segmentLabel", { index: segment.index + 1 })} ${t("storyboard.timeline4a.segmentToggleHint")}`}
                                aria-pressed={segment.enabled}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onSegmentToggle(segment.id, !segment.enabled);
                                }}
                            >
                                {segment.index + 1}
                            </button>
                        ))}
                    </span>
                ) : null}
                {onTrimStart ? (
                    <span
                        role="slider"
                        aria-label={t("storyboard.timeline.trimHandle")}
                        title={t("storyboard.timeline.trimHandle")}
                        className="absolute right-0 top-0 z-10 h-full w-2.5 cursor-ew-resize"
                        style={{ background: theme.selection.stroke, opacity: 0.55 }}
                        onPointerDown={onTrimStart}
                        onClick={(event) => event.stopPropagation()}
                    />
                ) : null}
            </div>
            {!isLast && onTransitionClick ? (
                <button
                    type="button"
                    className="absolute top-0 z-10 flex w-4 translate-x-1/2 items-start justify-center pt-0.5 transition hover:opacity-100"
                    style={{ right: 0, color: theme.node.faint }}
                    title={t(`storyboard.timeline4a.${TRANSITION_META[shot.transitionAfter].nameKey}`)}
                    aria-label={t("storyboard.timeline.transitionLibrary")}
                    onClick={(event) => {
                        event.stopPropagation();
                        onTransitionClick();
                    }}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    {(() => {
                        const Icon = TRANSITION_META[shot.transitionAfter].icon;
                        return <Icon className="size-3" />;
                    })()}
                </button>
            ) : null}
        </div>
    );
}
