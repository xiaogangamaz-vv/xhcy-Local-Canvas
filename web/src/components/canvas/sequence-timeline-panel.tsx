import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AudioLines, Blend, Captions, Clapperboard, Crosshair, Eye, EyeOff, Film, Image as ImageIcon, ListVideo, RotateCcw, Scissors, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { assembleFilmSequence, withSequenceShotDuration, withSequenceShotEnabled, withSequenceShotOrder, type SequenceEdits, type SequenceShotClip } from "@/lib/canvas/sequence-model";
import { getImagePreviewRevision, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";

/** 时间线横轴比例（像素/秒）：镜头时长 5–15 秒为主，一镜约 130–390px，够放缩略图与时长。 */
const TIMELINE_PX_PER_SEC = 26;
/** 轨道行高（像素）：标签列与轨道区共用，保证三轨同轴对齐。 */
const RULER_HEIGHT = 18;
const VIDEO_LANE_HEIGHT = 68;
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
 * 成片时间线（一期）：底部停靠面板，把 B1 序列模型渲染成多轨时间线——视频轨是按镜头序列
 * 横向排布的胶片条（缩略图+时长），字幕轨/音频轨同轴对齐；支持拖拽排序、每镜时长调整、
 * 启用/停用与点击定位，选中镜头的编辑控件在胶片条下方一行。
 * 转场只显示标记不做渲染；MP4 成片渲染不在一期。画布上没有分镜表时不渲染。
 */
export function SequenceTimelinePanel({ nodes, edits, onEditsChange, onFocusNode, open, onClose }: SequenceTimelinePanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [selectedKey, setSelectedKey] = useState<string | null>(null);
    const [durationDraft, setDurationDraft] = useState<string | null>(null);
    const [dragKey, setDragKey] = useState<string | null>(null);
    const [dropTarget, setDropTarget] = useState<{ key: string; after: boolean } | null>(null);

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

    const sourceLabel = selected ? t(`storyboard.timeline.durationFrom.${selected.durationSource}`) : "";

    return (
        <div className="absolute inset-x-0 bottom-0 z-40 flex h-[236px] flex-col" style={{ background: theme.toolbar.panel, borderTop: `1px solid ${theme.toolbar.border}` }} {...stop}>
            <div className="flex items-center justify-between px-3 py-2">
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.text }}>
                    <ListVideo className="size-3.5 shrink-0" />
                    {t("storyboard.timeline.title")}
                    <span className="truncate font-normal tabular-nums" style={{ color: theme.node.muted }}>
                        {t("storyboard.timeline.summary", { total: film.shots.length, enabled: film.enabledShots, duration: formatClock(film.totalDurationSec) })}
                        {/* 成片画幅与导出同一口径（跟随主素材）；尺寸未知如实明示，不假定横屏。新文案 key 待集成：storyboard.timeline.frame / frameUnknown。 */}
                        {film.frame.width > 0
                            ? ` · ${t("storyboard.timeline.frame", { width: film.frame.width, height: film.frame.height })}`
                            : film.shots.length
                              ? ` · ${t("storyboard.timeline.frameUnknown")}`
                              : null}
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

            <div className="flex min-h-0 flex-1" style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
                <div className="w-12 shrink-0 select-none" style={{ color: theme.node.muted }}>
                    <div style={{ height: RULER_HEIGHT }} />
                    <div className="flex items-center justify-center" style={{ height: VIDEO_LANE_HEIGHT }} title={t("storyboard.timeline.trackVideo")}>
                        <Film className="size-3.5" />
                    </div>
                    <div className="flex items-center justify-center" style={{ height: SUBTITLE_LANE_HEIGHT }} title={t("storyboard.timeline.trackSubtitle")}>
                        <Captions className="size-3.5" />
                    </div>
                    <div className="flex items-center justify-center" style={{ height: AUDIO_LANE_HEIGHT }} title={t("storyboard.timeline.trackAudio")}>
                        <AudioLines className="size-3.5" />
                    </div>
                </div>
                <div className="min-w-0 flex-1 overflow-x-auto">
                    <div className="relative" style={{ width: axisPx, minWidth: "100%" }}>
                        <div className="relative" style={{ height: RULER_HEIGHT }}>
                            {ticks.map((sec) => (
                                <span key={sec} className="absolute top-0 text-[10px] tabular-nums" style={{ left: sec * TIMELINE_PX_PER_SEC, color: theme.node.faint }}>
                                    {formatClock(sec)}
                                </span>
                            ))}
                        </div>

                        <div
                            className="relative flex"
                            style={{ height: VIDEO_LANE_HEIGHT }}
                            onDragOver={(event) => event.preventDefault()}
                            onDrop={(event) => {
                                event.preventDefault();
                                if (dragKey && film.shots.length) handleDrop(film.shots[film.shots.length - 1].key, true);
                                setDragKey(null);
                                setDropTarget(null);
                            }}
                        >
                            {film.shots.length === 0 ? (
                                <span className="text-[11px]" style={{ color: theme.node.muted }}>
                                    {t("storyboard.timeline.empty")}
                                </span>
                            ) : null}
                            {film.shots.map((shot, index) => (
                                <TimelineShotClip
                                    key={shot.key}
                                    shot={shot}
                                    isLast={index === film.shots.length - 1}
                                    selected={shot.key === selectedKey}
                                    dragging={shot.key === dragKey}
                                    dropSide={dropTarget?.key === shot.key ? (dropTarget.after ? "after" : "before") : null}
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
                                />
                            ))}
                        </div>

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
                    </div>
                </div>
            </div>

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
                            value={durationDraft ?? formatSeconds(selected.durationSec)}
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

function TimelineShotClip({
    shot,
    isLast,
    selected,
    dragging,
    dropSide,
    onSelect,
    onFocus,
    onDragStart,
    onDragEnd,
    onDragOver,
    onDrop,
}: {
    shot: SequenceShotClip;
    isLast: boolean;
    selected: boolean;
    dragging: boolean;
    dropSide: "before" | "after" | null;
    onSelect: () => void;
    onFocus?: () => void;
    onDragStart: () => void;
    onDragEnd: () => void;
    onDragOver: (after: boolean) => void;
    onDrop: () => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const thumbnail = shot.thumbnail;
    const imageUrl = thumbnail?.kind === "image" ? previewUrlFor(thumbnail.storageKey) || thumbnail.contentUrl : undefined;
    const videoUrl = thumbnail?.kind === "video" ? thumbnail.contentUrl : undefined;
    const PlaceholderIcon = shot.productKind === "video" || (!shot.productKind && shot.productMissing) ? Film : shot.productKind === "image" ? ImageIcon : Clapperboard;
    /** 胶片条槽位宽 = 该镜在时间轴上的占位（与字幕/音频轨同轴）；chip 本体在槽内左对齐，短镜保留最小可读宽。 */
    const slotWidth = shot.durationSec * TIMELINE_PX_PER_SEC;
    const width = Math.max(56, slotWidth - 3);

    return (
        <div className="relative shrink-0" style={{ width: slotWidth, height: VIDEO_LANE_HEIGHT }}>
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
                    boxShadow: selected ? `inset 0 0 0 2px ${theme.selection.stroke}` : dropSide ? `inset ${dropSide === "before" ? "" : "-"}3px 0 0 ${theme.selection.stroke}` : undefined,
                }}
                onClick={onSelect}
                onDoubleClick={() => onFocus?.()}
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
                        {t("storyboard.timeline.duration", { seconds: formatSeconds(shot.durationSec) })}
                    </span>
                </span>
            </div>
            {!isLast ? (
                <span
                    className="absolute top-0 flex w-4 translate-x-1/2 items-start justify-center pt-0.5"
                    style={{ right: 0, color: theme.node.faint }}
                    title={shot.transitionAfter === "dissolve" ? t("storyboard.timeline.transitionDissolve") : t("storyboard.timeline.transitionCut")}
                >
                    {shot.transitionAfter === "dissolve" ? <Blend className="size-3" /> : <Scissors className="size-3" />}
                </span>
            ) : null}
        </div>
    );
}
