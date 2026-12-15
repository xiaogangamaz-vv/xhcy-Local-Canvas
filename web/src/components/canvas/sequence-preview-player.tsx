import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pause, Play, RotateCcw, SkipBack, SkipForward, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import type { FilmSequence } from "@/lib/canvas/sequence-model";
import { compileSequencePreviewPlan, previewGainAt, previewSegmentAt, previewSubtitleAt, previewTextClipsAt, type SequencePreviewPlan, type SequencePreviewSegment } from "@/lib/canvas/sequence-preview-plan";
import { sequenceNodeMedia } from "@/lib/canvas/sequence-sync";
import { getImagePreviewRevision, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";

export type SequencePreviewPlayerProps = {
    film: FilmSequence;
    /** 当前画布节点（分离/普通音频条目的媒体 URL 按节点现查，与面板同源）。 */
    nodes: readonly CanvasNodeData[];
    /**
     * 文本层插槽（二选一，renderText 优先）：B 泳道文本组件在此集成，
     * 按预览坐标 currentSec 渲染 plan.textClips（已重映射，见 sequence-preview-plan）。
     * 两者都不给时播放器用纯文本兜底显示命中的文本片段，不静默丢弃；
     * plan.textSuppressed（文本轨隐藏）时兜底不显示，插槽自行决定。
     */
    textOverlay?: ReactNode;
    renderText?: (currentSec: number, plan: SequencePreviewPlan) => ReactNode;
    /** 播放头变化通知（拖动/跳镜/暂停/结束/整秒推进时调用，不逐帧）。 */
    onTimeChange?: (currentSec: number) => void;
    className?: string;
};

const formatTime = (sec: number) => {
    const total = Math.max(0, sec);
    const minutes = Math.floor(total / 60);
    const seconds = total - minutes * 60;
    return `${minutes}:${seconds < 10 ? "0" : ""}${seconds.toFixed(1)}`;
};

const PLACEHOLDER_KEY = { "product-missing": "timeline4c.placeholder.productMissing", "no-product": "timeline4c.placeholder.noProduct", "no-media": "timeline4c.placeholder.noMedia" } as const;

/**
 * 成片预览播放器（第四批 C 泳道）：按 compileSequencePreviewPlan 的计划播放
 * 启用镜的启用段。主时钟是 rAF，视频段跟随主时钟（源入点起播、playbackRate=倍速、
 * 音量按 previewGainAt 实时算、漂移超 0.4 秒纠偏）；图片/占位段计时显示；
 * 分离音轨与普通音频条目用隐藏 <audio> 同步播放。
 * 转场视觉近似：dissolve 双层交叉淡化，fade-black/white 过渡层，
 * pixel-dissolve 用 CSS filter + 分级透明度近似并在画面上标注近似。
 * 产物缺失段显示占位与原因；媒体加载/播放失败显形报错原文，时钟继续走，不黑屏装死。
 * 已知近似：volume>1 的增益钳到 HTMLMediaElement.volume 上限 1（未用 WebAudio 放大）。
 */
export function SequencePreviewPlayer({ film, nodes, textOverlay, renderText, onTimeChange, className }: SequencePreviewPlayerProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    // 图片预览 URL 后台补齐后重渲染（与时间线面板同一订阅口径）。
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision, getImagePreviewRevision);

    const plan = useMemo(() => compileSequencePreviewPlan(film), [film]);
    const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const [playing, setPlaying] = useState(false);
    const [currentSec, setCurrentSec] = useState(0);
    const [syncToken, setSyncToken] = useState(0);
    const [mediaErrors, setMediaErrors] = useState<Record<string, string>>({});
    const currentSecRef = useRef(0);
    const lastNotifiedSecRef = useRef(-1);
    const videoRefs = useRef(new Map<string, HTMLVideoElement>());
    const audioRefs = useRef(new Map<string, HTMLAudioElement>());

    const total = plan.totalDurationSec;
    const current = previewSegmentAt(plan, currentSec);
    const activeTransition = plan.transitions.find((transition) => transition.durationSec > 0 && currentSec >= transition.startSec && currentSec < transition.endSec);
    const subtitle = plan.subtitlesSuppressed ? undefined : previewSubtitleAt(plan, currentSec);
    const fallbackTextClips = !renderText && !textOverlay && !plan.textSuppressed ? previewTextClipsAt(plan, currentSec) : [];

    const notifyTime = useCallback(
        (sec: number, force = false) => {
            const whole = Math.floor(sec);
            if (force || whole !== lastNotifiedSecRef.current) {
                lastNotifiedSecRef.current = whole;
                onTimeChange?.(sec);
            }
        },
        [onTimeChange],
    );

    const seekTo = useCallback(
        (sec: number) => {
            const clamped = Math.min(Math.max(0, sec), total);
            currentSecRef.current = clamped;
            setCurrentSec(clamped);
            setSyncToken((token) => token + 1);
            notifyTime(clamped, true);
        },
        [notifyTime, total],
    );

    // 主时钟：播放时 rAF 推进，到尾停住（不循环）。
    useEffect(() => {
        if (!playing) return;
        let raf = 0;
        let last = performance.now();
        const tick = (now: number) => {
            const dt = (now - last) / 1000;
            last = now;
            const next = currentSecRef.current + dt;
            if (next >= total) {
                currentSecRef.current = total;
                setCurrentSec(total);
                setPlaying(false);
                notifyTime(total, true);
                return;
            }
            currentSecRef.current = next;
            setCurrentSec(next);
            notifyTime(next);
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [notifyTime, playing, total]);

    // film 变化后播放头越界时钳回。
    useEffect(() => {
        if (currentSecRef.current > total) seekTo(total);
    }, [seekTo, total]);

    // 卸载清理：停掉全部媒体元素。
    useEffect(() => {
        const videos = videoRefs.current;
        const audios = audioRefs.current;
        return () => {
            for (const element of [...videos.values(), ...audios.values()]) {
                element.pause();
                element.removeAttribute("src");
                element.load();
            }
            videos.clear();
            audios.clear();
        };
    }, []);

    const reportMediaError = useCallback((id: string, message: string) => {
        setMediaErrors((previous) => (previous[id] === message ? previous : { ...previous, [id]: message }));
    }, []);

    const playElement = useCallback(
        (element: HTMLMediaElement, id: string) => {
            if (!element.paused) return;
            element.play().catch((error: unknown) => {
                // 快速暂停打断 play() 的 AbortError 是正常竞态，不算媒体失败。
                if (error instanceof DOMException && error.name === "AbortError") return;
                reportMediaError(id, error instanceof Error ? error.message : String(error));
            });
        },
        [reportMediaError],
    );

    // 当前段视频跟随主时钟：入段/拖动时对齐源时间，播放中只纠大漂移、实时算增益。
    const currentId = current?.id;
    useEffect(() => {
        if (!current || current.mediaKind !== "video" || current.placeholder) return;
        const element = videoRefs.current.get(current.id);
        if (!element) return;
        const offset = Math.min(Math.max(0, currentSec - current.startSec), current.durationSec);
        const expected = current.sourceStartSec + offset * current.speed;
        if (Math.abs(element.currentTime - expected) > 0.4) element.currentTime = expected;
        element.playbackRate = current.speed;
        element.muted = !current.audible;
        element.volume = Math.min(1, previewGainAt(current, offset));
        if (playing) playElement(element, current.id);
        else element.pause();
    }, [current, currentId, currentSec, playElement, playing, syncToken]);

    // 转场邻段视频只定格在入点/尾帧做淡入淡出层，不出声、不独立推进。
    const neighborSegment = activeTransition ? plan.segments.find((segment) => segment.id === (currentSec < activeTransition.boundarySec ? activeTransition.toSegmentId : activeTransition.fromSegmentId)) : undefined;
    useEffect(() => {
        if (!neighborSegment || neighborSegment.mediaKind !== "video" || neighborSegment.placeholder || !activeTransition) return;
        const element = videoRefs.current.get(neighborSegment.id);
        if (!element) return;
        element.pause();
        element.muted = true;
        const frozen = currentSec < activeTransition.boundarySec ? neighborSegment.sourceStartSec : Math.max(neighborSegment.sourceStartSec, neighborSegment.sourceEndSec - 0.05);
        if (Math.abs(element.currentTime - frozen) > 0.05) element.currentTime = frozen;
    }, [activeTransition, currentSec, neighborSegment]);

    // 音频条目（分离音轨+普通音频）跟随主时钟。
    useEffect(() => {
        for (const clip of plan.audio) {
            const element = audioRefs.current.get(clip.id);
            if (!element) continue;
            const end = clip.durationSec !== undefined ? clip.startSec + clip.durationSec : total;
            const active = playing && !clip.muted && currentSec >= clip.startSec && currentSec < end;
            if (!active) {
                element.pause();
                continue;
            }
            const expected = clip.sourceStartSec + (currentSec - clip.startSec) * clip.speed;
            if (Math.abs(element.currentTime - expected) > 0.4) element.currentTime = expected;
            element.playbackRate = clip.speed;
            element.volume = Math.min(1, Math.max(0, clip.volume));
            playElement(element, clip.id);
        }
    }, [currentSec, plan.audio, playElement, playing, syncToken, total]);

    const togglePlay = () => {
        if (!plan.segments.length) return;
        if (playing) {
            setPlaying(false);
            notifyTime(currentSecRef.current, true);
            return;
        }
        if (currentSecRef.current >= total) seekTo(0);
        setPlaying(true);
    };

    const jumpShot = (direction: -1 | 1) => {
        if (!plan.shotSpans.length) return;
        const at = currentSecRef.current;
        const found = plan.shotSpans.findIndex((span) => at >= span.startSec && at < span.endSec);
        const spanIndex = found >= 0 ? found : plan.shotSpans.length - 1;
        if (direction < 0) {
            const span = plan.shotSpans[Math.max(0, spanIndex)];
            // 已深入本镜超过 0.5 秒先回本镜开头，否则去上一镜。
            seekTo(span && at - span.startSec > 0.5 ? span.startSec : (plan.shotSpans[Math.max(0, spanIndex - 1)]?.startSec ?? 0));
        } else {
            seekTo(plan.shotSpans[spanIndex + 1]?.startSec ?? total);
        }
    };

    const segmentUrl = (segment: SequencePreviewSegment) => previewUrlFor(segment.storageKey) || segment.contentUrl;
    const currentUrl = current ? segmentUrl(current) : undefined;
    useEffect(() => {
        if (!currentId) return;
        setMediaErrors((previous) => {
            if (!(currentId in previous)) return previous;
            const next = { ...previous };
            delete next[currentId];
            return next;
        });
    }, [currentId, currentUrl]);
    const audioUrl = (nodeId: string) => {
        const media = sequenceNodeMedia(nodesById.get(nodeId));
        return previewUrlFor(media.storageKey) || media.contentUrl;
    };
    const missingAudio = plan.audio.filter((clip) => !clip.hasMedia || !audioUrl(clip.nodeId));

    const renderLayer = (segment: SequencePreviewSegment, opacity: number, filter?: string) => {
        const url = segmentUrl(segment);
        const base = "absolute inset-0 flex items-center justify-center";
        if (segment.placeholder || segment.visualHidden || !url) {
            const label = segment.placeholder
                ? `${t("timeline4c.shotLabel", { no: segment.shotNo })} · ${t(PLACEHOLDER_KEY[segment.placeholder.reason])}`
                : segment.visualHidden
                  ? t("timeline4c.hiddenTrack", { no: segment.shotNo })
                  : t("timeline4c.mediaLoading", { no: segment.shotNo });
            return (
                <div key={segment.id} className={base} style={{ opacity, background: "#000", filter }}>
                    <span className="px-4 text-center text-sm" style={{ color: theme.node.muted }}>
                        {label}
                    </span>
                </div>
            );
        }
        if (segment.mediaKind === "video") {
            return (
                <video
                    key={segment.id}
                    ref={(element) => {
                        if (element) videoRefs.current.set(segment.id, element);
                        else videoRefs.current.delete(segment.id);
                    }}
                    className="absolute inset-0 h-full w-full object-contain"
                    style={{ opacity, filter, background: "#000" }}
                    src={url}
                    playsInline
                    preload="auto"
                    onError={(event) => {
                        const mediaError = event.currentTarget.error;
                        reportMediaError(segment.id, mediaError ? `${mediaError.message || "MEDIA_ERR"} (code ${mediaError.code})` : url);
                    }}
                />
            );
        }
        return (
            <img
                key={segment.id}
                className="absolute inset-0 h-full w-full object-contain"
                style={{ opacity, filter, background: "#000" }}
                src={url}
                alt={t("timeline4c.shotLabel", { no: segment.shotNo })}
                onError={() => reportMediaError(segment.id, url)}
            />
        );
    };

    const renderStage = () => {
        if (!current) {
            return (
                <div className="absolute inset-0 flex items-center justify-center" style={{ background: "#000" }}>
                    <span className="text-sm" style={{ color: theme.node.muted }}>
                        {t("timeline4c.empty")}
                    </span>
                </div>
            );
        }
        if (!activeTransition || !neighborSegment) return renderLayer(current, 1);
        const progress = Math.min(1, Math.max(0, (currentSec - activeTransition.startSec) / activeTransition.durationSec));
        if (activeTransition.kind === "fade-black" || activeTransition.kind === "fade-white") {
            const overlayOpacity = progress < 0.5 ? progress * 2 : (1 - progress) * 2;
            return (
                <>
                    {renderLayer(current, 1)}
                    <div className="pointer-events-none absolute inset-0" style={{ opacity: overlayOpacity, background: activeTransition.kind === "fade-black" ? "#000" : "#fff" }} />
                </>
            );
        }
        // dissolve / pixel-dissolve：from 层在下、to 层在上交叉淡化。
        const from = plan.segments.find((segment) => segment.id === activeTransition.fromSegmentId) || current;
        const to = plan.segments.find((segment) => segment.id === activeTransition.toSegmentId) || current;
        const pixel = activeTransition.kind === "pixel-dissolve";
        const stepped = pixel ? Math.round(progress * 4) / 4 : progress;
        const blur = pixel ? `blur(${(1 - Math.abs(progress - 0.5) * 2) * 6}px) contrast(1.15)` : undefined;
        return (
            <>
                {renderLayer(from, 1 - stepped, blur)}
                {renderLayer(to, stepped, blur)}
            </>
        );
    };

    const currentError = current ? mediaErrors[current.id] : undefined;
    const aspectRatio = film.frame.width > 0 && film.frame.height > 0 ? `${film.frame.width} / ${film.frame.height}` : "16 / 9";
    const buttonClass = "flex size-7 shrink-0 items-center justify-center rounded-md transition hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10";

    return (
        <div className={className} style={{ color: theme.node.text }}>
            <div className="relative w-full overflow-hidden rounded-lg border" style={{ aspectRatio, borderColor: theme.toolbar.border, background: "#000" }}>
                {renderStage()}
                {activeTransition?.kind === "pixel-dissolve" ? (
                    <span className="absolute left-2 top-2 rounded px-1.5 py-0.5 text-[11px]" style={{ background: theme.toolbar.panel, color: theme.node.muted }}>
                        {t("timeline4c.transitionApprox")}
                    </span>
                ) : null}
                {currentError ? (
                    <div className="absolute inset-x-2 top-2 flex items-start gap-1.5 rounded-md px-2 py-1.5 text-xs" style={{ background: theme.toolbar.panel, color: theme.error.strong }}>
                        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                        <span className="min-w-0 break-words">{t("timeline4c.mediaError", { message: currentError })}</span>
                    </div>
                ) : null}
                {missingAudio.length ? (
                    <div className="absolute bottom-10 left-2 flex max-w-[80%] items-start gap-1.5 rounded-md px-2 py-1 text-[11px]" style={{ background: theme.toolbar.panel, color: theme.error.strong }}>
                        <TriangleAlert className="mt-0.5 size-3 shrink-0" />
                        <span className="min-w-0 break-words">{missingAudio.map((clip) => t("timeline4c.audioMissing", { title: clip.title || clip.nodeId })).join("；")}</span>
                    </div>
                ) : null}
                <div className="pointer-events-none absolute inset-0">
                    {renderText ? renderText(currentSec, plan) : textOverlay}
                    {fallbackTextClips.map((clip) => (
                        <div key={clip.id} className="absolute inset-x-0 top-[12%] px-6 text-center text-lg font-medium" style={{ color: "#fff", textShadow: "0 1px 6px rgba(0,0,0,.8)" }}>
                            {clip.text}
                        </div>
                    ))}
                </div>
                {subtitle ? (
                    <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-6">
                        <span className="rounded px-2 py-0.5 text-center text-sm" style={{ background: "rgba(0,0,0,.65)", color: "#fff" }}>
                            {subtitle.speaker ? `${subtitle.speaker}：${subtitle.text}` : subtitle.text}
                        </span>
                    </div>
                ) : null}
            </div>
            {plan.audio.map((clip) => {
                const url = audioUrl(clip.nodeId);
                if (!clip.hasMedia || !url) return null;
                return (
                    <audio
                        key={clip.id}
                        ref={(element) => {
                            if (element) audioRefs.current.set(clip.id, element);
                            else audioRefs.current.delete(clip.id);
                        }}
                        src={url}
                        preload="auto"
                        onError={(event) => {
                            const mediaError = event.currentTarget.error;
                            reportMediaError(clip.id, mediaError ? `${mediaError.message || "MEDIA_ERR"} (code ${mediaError.code})` : url);
                        }}
                    />
                );
            })}
            <div className="mt-1.5 flex items-center gap-1 rounded-lg border px-2 py-1" style={{ borderColor: theme.toolbar.border, background: theme.node.panel }}>
                <button type="button" className={buttonClass} style={{ color: theme.toolbar.item }} onClick={() => jumpShot(-1)} disabled={!plan.shotSpans.length} aria-label={t("timeline4c.prevShot")} title={t("timeline4c.prevShot")}>
                    <SkipBack className="size-4" />
                </button>
                <button
                    type="button"
                    className={buttonClass}
                    style={{ color: theme.toolbar.item }}
                    onClick={togglePlay}
                    disabled={!plan.segments.length}
                    aria-label={t(playing ? "timeline4c.pause" : currentSec >= total && total > 0 ? "timeline4c.replay" : "timeline4c.play")}
                    title={t(playing ? "timeline4c.pause" : currentSec >= total && total > 0 ? "timeline4c.replay" : "timeline4c.play")}
                >
                    {playing ? <Pause className="size-4" /> : currentSec >= total && total > 0 ? <RotateCcw className="size-4" /> : <Play className="size-4" />}
                </button>
                <button type="button" className={buttonClass} style={{ color: theme.toolbar.item }} onClick={() => jumpShot(1)} disabled={!plan.shotSpans.length} aria-label={t("timeline4c.nextShot")} title={t("timeline4c.nextShot")}>
                    <SkipForward className="size-4" />
                </button>
                <span className="shrink-0 text-xs tabular-nums" style={{ color: theme.node.muted }}>
                    {current ? t("timeline4c.shotLabel", { no: current.shotNo }) : "—"} · {formatTime(currentSec)} / {formatTime(total)}
                </span>
                <input
                    type="range"
                    className="min-w-0 flex-1"
                    style={{ accentColor: theme.selection.stroke }}
                    min={0}
                    max={Math.max(total, 0.01)}
                    step={0.01}
                    value={Math.min(currentSec, total)}
                    disabled={!plan.segments.length}
                    aria-label={t("timeline4c.seek")}
                    onChange={(event) => seekTo(Number(event.target.value))}
                />
            </div>
        </div>
    );
}
