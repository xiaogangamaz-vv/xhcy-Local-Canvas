import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AudioLines, Blend, Captions, Clapperboard, Crosshair, Eye, EyeOff, Film, Image as ImageIcon, ListVideo, RotateCcw, Scissors, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    assembleFilmSequence,
    snapTrimDuration,
    withSequenceShotDuration,
    withSequenceShotEnabled,
    withSequenceShotOrder,
    withSequenceShotTrack,
    withSequenceShotsDurationReset,
    withSequenceShotsEnabled,
    withSequenceTransition,
    type SequenceEdits,
    type SequenceShotClip,
    type SequenceTransitionKind,
} from "@/lib/canvas/sequence-model";
import { getImagePreviewRevision, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";

/** 时间线横轴比例（像素/秒）：镜头时长 5–15 秒为主，一镜约 130–390px，够放缩略图与时长。 */
const TIMELINE_PX_PER_SEC = 26;
/** 轨道行高（像素）：标签列与轨道区共用，保证多轨同轴对齐。 */
const RULER_HEIGHT = 18;
const VIDEO_LANE_HEIGHT = 68;
const TRACK_GAP_HEIGHT = 8;
const SUBTITLE_LANE_HEIGHT = 28;
const AUDIO_LANE_HEIGHT = 32;

type SequenceTimelinePanelProps = {
    /** 当前画布的节点列表（页面本地状态，与 project.tsx 的 nodes 同源）。 */
    nodes: CanvasNodeData[];
    /** 已落盘的时间线编辑（项目数据 sequence 字段），undefined = 未编辑。 */
    edits?: SequenceEdits;
    /** 序列变更唯一出口：回写页面状态后走既有历史/持久化路径（可撤销）。 */
    onEditsChange: (edits: SequenceEdits) => void;
    /** 可选：定位到节点（镜头优先定位产物节点，无产物时定位分镜表节点）。 */
    onFocusNode?: (nodeId: string) => void;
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
 * 轨道只是组织层（顺序/起点/导出不随轨道变，见 sequence-model）；MP4 成片渲染不在本期。
 * 画布上没有分镜表时不渲染。
 */
export function SequenceTimelinePanel({ nodes, edits, onEditsChange, onFocusNode, open, onClose }: SequenceTimelinePanelProps) {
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
    const lanesRef = useRef<HTMLDivElement | null>(null);

    const film = useMemo(() => assembleFilmSequence(nodes, edits), [nodes, edits]);
    const selected = film?.shots.find((shot) => shot.key === selectedKey);

    useEffect(() => {
        setDurationDraft(null);
    }, [selectedKey]);

    if (!film || !open) return null;
    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };

    const axisPx = Math.max(1, Math.round(film.axisDurationSec * TIMELINE_PX_PER_SEC));
    const ticks: number[] = [];
    for (let sec = 0; sec <= film.axisDurationSec; sec += 5) ticks.push(sec);
    const trackCount = film.trackCount;
    const lanesHeight = RULER_HEIGHT + trackCount * VIDEO_LANE_HEIGHT + trackCount * TRACK_GAP_HEIGHT + SUBTITLE_LANE_HEIGHT + AUDIO_LANE_HEIGHT;
    const panelHeight = 236 + (trackCount - 1) * (VIDEO_LANE_HEIGHT + TRACK_GAP_HEIGHT) + (marqueeKeys.length ? 28 : 0);

    const commitDuration = () => {
        if (!selected || durationDraft === null) return;
        const value = Number.parseFloat(durationDraft);
        setDurationDraft(null);
        if (!Number.isFinite(value) || value < 0.5 || value === selected.durationSec) return;
        onEditsChange(withSequenceShotDuration(edits, selected.key, value));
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

    const laneTop = (track: number) => RULER_HEIGHT + track * (VIDEO_LANE_HEIGHT + TRACK_GAP_HEIGHT);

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
                    const clipLeft = shot.startSec * TIMELINE_PX_PER_SEC;
                    const clipRight = clipLeft + Math.max(56, shot.durationSec * TIMELINE_PX_PER_SEC - 3);
                    const clipTop = laneTop(shot.track);
                    return clipRight >= left && clipLeft <= right && clipTop + VIDEO_LANE_HEIGHT >= top && clipTop <= bottom;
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
                rawDurationSec: shot.durationSec + (clientX - startX) / TIMELINE_PX_PER_SEC,
                playheadSec,
                nextStartSec: nextShot ? nextShot.startSec : null,
            });
        const move = (moveEvent: PointerEvent) => setTrimPreview({ key: shot.key, ...compute(moveEvent.clientX) });
        const up = (upEvent: PointerEvent) => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            const { durationSec } = compute(upEvent.clientX);
            setTrimPreview(null);
            if (durationSec !== shot.durationSec) onEditsChange(withSequenceShotDuration(edits, shot.key, durationSec));
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
    };

    const sourceLabel = selected ? t(`storyboard.timeline.durationFrom.${selected.durationSource}`) : "";
    const transitionShot = transitionKey ? film.shots.find((shot) => shot.key === transitionKey) : undefined;
    const transitionNext = transitionShot ? film.shots[film.shots.findIndex((shot) => shot.key === transitionShot.key) + 1] : undefined;

    return (
        <div className="absolute inset-x-0 bottom-0 z-40 flex flex-col" style={{ height: panelHeight, background: theme.toolbar.panel, borderTop: `1px solid ${theme.toolbar.border}` }} {...stop}>
            <style>{`@keyframes xhcy-transition-dissolve { 0%, 18% { opacity: 0; } 50%, 82% { opacity: 1; } 100% { opacity: 0; } }`}</style>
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
                <span className="flex shrink-0 items-center">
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

            {film.missingProductShots > 0 ? (
                <div className="px-3 pb-1 text-[11px]" style={{ color: theme.error.strong }}>
                    {t("storyboard.timeline.missing", { count: film.missingProductShots })}
                </div>
            ) : null}
            <div className="px-3 pb-1 text-[11px]" style={{ color: theme.node.faint }}>
                {t("storyboard.timeline.playheadHint")} · {t("storyboard.timeline.marqueeHint")} · {t("storyboard.timeline.newTrackHint")}
            </div>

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
                <div className="w-12 shrink-0 select-none" style={{ color: theme.node.muted }}>
                    <div style={{ height: RULER_HEIGHT }} />
                    {Array.from({ length: trackCount }, (_, track) => (
                        <div key={track}>
                            <div className="flex items-center justify-center" style={{ height: VIDEO_LANE_HEIGHT }} title={t("storyboard.timeline.trackLabel", { no: track + 1 })}>
                                <Film className="size-3.5" />
                            </div>
                            <div style={{ height: TRACK_GAP_HEIGHT }} />
                        </div>
                    ))}
                    <div className="flex items-center justify-center" style={{ height: SUBTITLE_LANE_HEIGHT }} title={t("storyboard.timeline.trackSubtitle")}>
                        <Captions className="size-3.5" />
                    </div>
                    <div className="flex items-center justify-center" style={{ height: AUDIO_LANE_HEIGHT }} title={t("storyboard.timeline.trackAudio")}>
                        <AudioLines className="size-3.5" />
                    </div>
                </div>
                <div className="min-w-0 flex-1 overflow-x-auto">
                    <div ref={lanesRef} className="relative" style={{ width: axisPx, minWidth: "100%", height: lanesHeight }}>
                        <div
                            className="relative cursor-pointer"
                            style={{ height: RULER_HEIGHT }}
                            title={t("storyboard.timeline.playheadHint")}
                            onClick={(event) => {
                                const box = (event.currentTarget as HTMLDivElement).getBoundingClientRect();
                                setPlayheadSec(Math.max(0, Math.round(((event.clientX - box.left) / TIMELINE_PX_PER_SEC) * 10) / 10));
                            }}
                        >
                            {ticks.map((sec) => (
                                <span key={sec} className="absolute top-0 text-[10px] tabular-nums" style={{ left: sec * TIMELINE_PX_PER_SEC, color: theme.node.faint }}>
                                    {formatClock(sec)}
                                </span>
                            ))}
                        </div>

                        {Array.from({ length: trackCount }, (_, track) => (
                            <div key={track}>
                                <div
                                    className="relative"
                                    style={{ height: VIDEO_LANE_HEIGHT }}
                                    onPointerDown={startMarquee}
                                    onDragOver={(event) => event.preventDefault()}
                                    onDrop={(event) => {
                                        event.preventDefault();
                                        handleTrackDrop(track);
                                        setDragKey(null);
                                        setDropTarget(null);
                                    }}
                                >
                                    {track === 0 && film.shots.length === 0 ? (
                                        <span className="text-[11px]" style={{ color: theme.node.muted }}>
                                            {t("storyboard.timeline.empty")}
                                        </span>
                                    ) : null}
                                    {film.shots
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

                        <div className="relative" style={{ height: SUBTITLE_LANE_HEIGHT }}>
                            {film.subtitles.length === 0 ? (
                                <span className="text-[11px] leading-7" style={{ color: theme.node.faint }}>
                                    {t("storyboard.timeline.noSubtitles")}
                                </span>
                            ) : null}
                            {film.subtitles.map((cue) => {
                                const label = cue.speaker ? `${cue.speaker}：${cue.text}` : cue.text;
                                return (
                                    <span
                                        key={cue.key}
                                        className="absolute top-0.5 truncate rounded px-1.5 py-0.5 text-[11px] leading-5"
                                        style={{ left: cue.startSec * TIMELINE_PX_PER_SEC, width: Math.max(36, (cue.endSec - cue.startSec) * TIMELINE_PX_PER_SEC - 2), background: theme.toolbar.activeBg, color: theme.node.text }}
                                        title={label}
                                    >
                                        {label}
                                    </span>
                                );
                            })}
                        </div>

                        <div className="relative" style={{ height: AUDIO_LANE_HEIGHT }}>
                            {film.audioClips.length === 0 ? (
                                <span className="text-[11px] leading-8" style={{ color: theme.node.faint }}>
                                    {t("storyboard.timeline.noAudio")}
                                </span>
                            ) : null}
                            {film.audioClips.map((clip) => (
                                <button
                                    key={clip.nodeId}
                                    type="button"
                                    className="absolute top-0.5 flex items-center gap-1 truncate rounded px-1.5 py-0.5 text-left text-[11px] leading-5 transition hover:bg-black/5 dark:hover:bg-white/10"
                                    style={{
                                        left: clip.startSec * TIMELINE_PX_PER_SEC,
                                        width: clip.durationSec !== undefined ? Math.max(44, clip.durationSec * TIMELINE_PX_PER_SEC - 2) : 76,
                                        border: `1px ${clip.durationSec !== undefined ? "solid" : "dashed"} ${theme.toolbar.border}`,
                                        color: theme.node.text,
                                        opacity: clip.hasMedia ? 1 : 0.55,
                                    }}
                                    title={clip.title}
                                    onClick={() => onFocusNode?.(clip.nodeId)}
                                >
                                    <AudioLines className="size-3 shrink-0" style={{ color: theme.node.muted }} />
                                    <span className="min-w-0 flex-1 truncate">{clip.title || t("storyboard.timeline.untitledAudio")}</span>
                                    <span className="shrink-0 tabular-nums" style={{ color: theme.node.muted }}>
                                        {clip.durationSec !== undefined ? t("storyboard.timeline.duration", { seconds: formatSeconds(clip.durationSec) }) : t("storyboard.timeline.audioUnknown")}
                                    </span>
                                </button>
                            ))}
                        </div>

                        {playheadSec !== null ? (
                            <div className="pointer-events-none absolute top-0 z-10" style={{ left: playheadSec * TIMELINE_PX_PER_SEC, height: lanesHeight, width: 0, borderLeft: `2px solid ${theme.selection.stroke}` }} aria-label={t("storyboard.timeline.playhead", { time: formatClock(playheadSec) })} />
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
                    {(["cut", "dissolve"] as SequenceTransitionKind[]).map((kind) => (
                        <button
                            key={kind}
                            type="button"
                            className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={transitionShot.transitionAfter === kind ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.toolbar.item }}
                            title={t("storyboard.timeline.transitionApplyHint")}
                            onClick={() => onEditsChange(withSequenceTransition(edits, transitionShot.key, kind))}
                        >
                            {kind === "dissolve" ? <Blend className="size-3" /> : <Scissors className="size-3" />}
                            {t(kind === "dissolve" ? "storyboard.timeline.transitionDissolve" : "storyboard.timeline.transitionCut")}
                        </button>
                    ))}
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
        </div>
    );
}

/** 转场贴预览：前后镜缩略图叠放，dissolve 循环交叉淡入，cut 硬切闪现——只预览不渲染成片。 */
function TransitionPreview({ from, to, kind }: { from: SequenceShotClip; to: SequenceShotClip; kind: SequenceTransitionKind }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const urlOf = (shot: SequenceShotClip) => (shot.thumbnail?.kind === "image" ? previewUrlFor(shot.thumbnail.storageKey) || shot.thumbnail.contentUrl : undefined);
    const fromUrl = urlOf(from);
    const toUrl = urlOf(to);
    return (
        <span className="relative block h-9 w-16 shrink-0 overflow-hidden rounded-md border" style={{ borderColor: theme.toolbar.border, background: theme.node.fill }} title={t("storyboard.timeline.transitionPreview")} aria-label={t("storyboard.timeline.transitionPreview")}>
            {fromUrl ? <img src={fromUrl} alt="" className="absolute inset-0 size-full object-cover" draggable={false} /> : <Clapperboard className="absolute inset-0 m-auto size-4" style={{ color: theme.node.faint }} />}
            {toUrl ? (
                <img
                    src={toUrl}
                    alt=""
                    className="absolute inset-0 size-full object-cover"
                    draggable={false}
                    style={kind === "dissolve" ? { animation: "xhcy-transition-dissolve 2.4s ease-in-out infinite" } : { animation: "xhcy-transition-dissolve 2.4s steps(1, end) infinite" }}
                />
            ) : null}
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
    const slotWidth = durationSec * TIMELINE_PX_PER_SEC;
    const width = Math.max(56, slotWidth - 3);

    return (
        <div className="absolute top-0" style={{ left: shot.startSec * TIMELINE_PX_PER_SEC, width: slotWidth, height: VIDEO_LANE_HEIGHT }}>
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
                <span className="relative block h-9 w-full overflow-hidden">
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
                    title={shot.transitionAfter === "dissolve" ? t("storyboard.timeline.transitionDissolve") : t("storyboard.timeline.transitionCut")}
                    aria-label={t("storyboard.timeline.transitionLibrary")}
                    onClick={(event) => {
                        event.stopPropagation();
                        onTransitionClick();
                    }}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    {shot.transitionAfter === "dissolve" ? <Blend className="size-3" /> : <Scissors className="size-3" />}
                </button>
            ) : null}
        </div>
    );
}
