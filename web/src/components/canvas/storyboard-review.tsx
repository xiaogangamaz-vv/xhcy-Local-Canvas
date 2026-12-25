import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { applyShotReview, CONTINUITY_CHECK_IDS, type ContinuityCheckId, type StoryboardMirror } from "@/lib/canvas/storyboard-mirror";
import { buildShotProductionRows } from "@/lib/canvas/storyboard-view-model";
import { getMediaBlob } from "@/services/file-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";

/**
 * 连续审片与人工定版（C2）：前镜尾部 / 当前候选 / 后镜起始顺序预览，
 * 采用、换版确认、补拍、下一待审均有可见控件。采用只写 shot.review，
 * 不切主槽——预览第三版、再生成第四版、刷新后交付仍是采用版。
 * 快捷键（空格/左右/Esc）只在审片区拥有焦点时生效，输入框/编辑区/弹窗内不截键；
 * 离开停止播放并恢复焦点。素材按需从本地媒体库解析，不发外部请求。
 */

type Candidate = { slotId?: string; storageKey: string; content?: string; label: string };

function candidatesOf(nodes: readonly CanvasNodeData[], videoNodeId?: string): Candidate[] {
    const node = nodes.find((item) => item.id === videoNodeId);
    const slots = node?.metadata?.videos || [];
    if (slots.length) {
        return slots
            .filter((slot) => slot.status === "success" && slot.storageKey)
            .map((slot) => ({ slotId: slot.id, storageKey: slot.storageKey as string, content: slot.content || undefined, label: `V${slots.indexOf(slot) + 1}` }));
    }
    if (node?.metadata?.storageKey) return [{ storageKey: node.metadata.storageKey, content: node.metadata.content, label: "V1" }];
    return [];
}

function useResolvedUrl(candidate: Candidate | undefined): string | undefined {
    const [url, setUrl] = useState<string | undefined>(undefined);
    useEffect(() => {
        let revoked: string | undefined;
        let cancelled = false;
        setUrl(undefined);
        if (!candidate) return;
        if (candidate.content && !candidate.content.startsWith("blob:")) {
            setUrl(candidate.content);
            return;
        }
        void getMediaBlob(candidate.storageKey)
            .then((blob) => {
                if (cancelled || !blob) return;
                revoked = URL.createObjectURL(blob);
                setUrl(revoked);
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
            if (revoked) URL.revokeObjectURL(revoked);
        };
    }, [candidate?.storageKey, candidate?.content]);
    return url;
}

export function StoryboardReview({
    nodes,
    boardNodeId,
    mirror,
    initialShotId,
    onNodesChange,
    onClose,
}: {
    nodes: CanvasNodeData[];
    boardNodeId: string;
    mirror: StoryboardMirror;
    initialShotId?: string;
    onNodesChange: (nodes: CanvasNodeData[]) => void;
    onClose: () => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const rootRef = useRef<HTMLDivElement>(null);
    const videoRef = useRef<HTMLVideoElement>(null);
    const [shotIndex, setShotIndex] = useState(() => Math.max(0, mirror.shots.findIndex((shot) => shot.id === initialShotId)));
    const [candidateIndex, setCandidateIndex] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [confirmReplace, setConfirmReplace] = useState(false);
    const [reshootDraft, setReshootDraft] = useState("");
    const [error, setError] = useState<string | null>(null);

    const shot = mirror.shots[Math.min(shotIndex, mirror.shots.length - 1)];
    const candidates = useMemo(() => candidatesOf(nodes, shot?.videoNodeId), [nodes, shot?.videoNodeId]);
    const candidate = candidates[Math.min(candidateIndex, Math.max(0, candidates.length - 1))];
    const adopted = shot?.review?.adopted;
    const adoptedLabel = adopted ? candidates.find((item) => item.storageKey === adopted.storageKey)?.label || "V?" : undefined;
    const isAdoptedCandidate = Boolean(adopted && candidate && adopted.storageKey === candidate.storageKey);

    const neighborCandidate = (offset: number): Candidate | undefined => {
        const neighbor = mirror.shots[shotIndex + offset];
        if (!neighbor) return undefined;
        const list = candidatesOf(nodes, neighbor.videoNodeId);
        return list.find((item) => item.storageKey === neighbor.review?.adopted?.storageKey) || list[0];
    };
    const prevUrl = useResolvedUrl(neighborCandidate(-1));
    const currentUrl = useResolvedUrl(candidate);
    const nextUrl = useResolvedUrl(neighborCandidate(1));

    // 进入聚焦审片区、离开恢复焦点并停播。
    useEffect(() => {
        const previouslyFocused = document.activeElement as HTMLElement | null;
        rootRef.current?.focus();
        return () => {
            videoRef.current?.pause();
            previouslyFocused?.focus?.();
        };
    }, []);

    // 切镜时候选定位到采用版（无采用则首个），换版确认态清掉。
    useEffect(() => {
        const list = candidatesOf(nodes, shot?.videoNodeId);
        const adoptedIndex = list.findIndex((item) => item.storageKey === shot?.review?.adopted?.storageKey);
        setCandidateIndex(adoptedIndex >= 0 ? adoptedIndex : 0);
        setConfirmReplace(false);
        setReshootDraft(shot?.review?.reshootReason || "");
        setPlaying(false);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shotIndex, shot?.id]);

    if (!shot) return null;

    const apply = (patch: Parameters<typeof applyShotReview>[3]) => {
        if (!shot.id) {
            setError(t("storyboard.review.noShotId", { defaultValue: "本镜缺少稳定 id，先经分镜表后处理补 id 再审片" }));
            return false;
        }
        const result = applyShotReview(nodes, boardNodeId, shot.id, patch);
        if (result.error) {
            setError(result.error);
            return false;
        }
        setError(null);
        onNodesChange(result.nodes);
        return true;
    };

    const adopt = () => {
        if (!candidate || !shot.videoNodeId) return;
        if (adopted && !isAdoptedCandidate && !confirmReplace) {
            setConfirmReplace(true);
            return;
        }
        if (apply({ adopted: { nodeId: shot.videoNodeId, slotId: candidate.slotId, storageKey: candidate.storageKey } })) setConfirmReplace(false);
    };

    const togglePlay = () => {
        const video = videoRef.current;
        if (!video) return;
        if (video.paused) void video.play().catch(() => undefined);
        else video.pause();
    };

    const moveCandidate = (direction: -1 | 1) => {
        if (!candidates.length) return;
        setCandidateIndex((current) => (current + direction + candidates.length) % candidates.length);
        setConfirmReplace(false);
    };

    const nextPending = () => {
        const { rows } = buildShotProductionRows(mirror, nodes);
        const next = rows.findIndex((row, index) => index > shotIndex && (row.status === "pending_review" || row.status === "verify" || row.status === "missing"));
        const wrapped = next >= 0 ? next : rows.findIndex((row) => row.status === "pending_review" || row.status === "verify" || row.status === "missing");
        if (wrapped >= 0) setShotIndex(wrapped);
    };

    const toggleCheck = (id: ContinuityCheckId, checked: boolean) => {
        const current = shot.review?.continuityChecks || [];
        apply({ continuityChecks: checked ? [...current, id] : current.filter((item) => item !== id) });
    };

    const btn = "flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10";
    const pane = (label: string, url: string | undefined, kind: "tail" | "current" | "head") => (
        <div className="min-w-0 flex-1">
            <div className="pb-1 text-[11px]" style={{ color: theme.node.muted }}>
                {label}
            </div>
            <div className="grid aspect-video w-full place-items-center overflow-hidden rounded-lg border" style={{ borderColor: theme.toolbar.border }}>
                {url ? (
                    <video
                        ref={kind === "current" ? videoRef : undefined}
                        src={url}
                        className="size-full object-cover"
                        muted={kind !== "current"}
                        preload="metadata"
                        controls={kind === "current"}
                        onPlay={() => kind === "current" && setPlaying(true)}
                        onPause={() => kind === "current" && setPlaying(false)}
                        onLoadedMetadata={(event) => {
                            const video = event.currentTarget;
                            if (kind === "tail" && Number.isFinite(video.duration)) video.currentTime = Math.max(0, video.duration - 2);
                            if (kind === "head") video.currentTime = 0;
                        }}
                    />
                ) : (
                    <span className="text-[11px]" style={{ color: theme.node.faint }}>
                        {t("storyboard.review.noMedia")}
                    </span>
                )}
            </div>
        </div>
    );

    return (
        <div
            ref={rootRef}
            tabIndex={0}
            role="region"
            aria-label={t("storyboard.review.title")}
            className="fixed bottom-4 left-[76px] right-4 top-[64px] z-50 overflow-y-auto rounded-xl border p-3 shadow-lg backdrop-blur outline-none"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
                const target = event.target as HTMLElement;
                // 输入框/编辑区/下拉/播放器原生控件不截键。
                if (target.closest("input, textarea, select, [contenteditable='true']") || target.tagName === "VIDEO") return;
                if (event.key === " ") {
                    event.preventDefault();
                    togglePlay();
                } else if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    moveCandidate(-1);
                } else if (event.key === "ArrowRight") {
                    event.preventDefault();
                    moveCandidate(1);
                } else if (event.key === "Escape") {
                    event.preventDefault();
                    if (confirmReplace) setConfirmReplace(false);
                    else onClose();
                }
            }}
        >
            <div className="flex flex-wrap items-center gap-2 pb-2">
                <span className="text-xs font-medium">{t("storyboard.review.title")}</span>
                <span className="min-w-0 flex-1 truncate text-xs" style={{ color: theme.node.muted }}>
                    {t("storyboard.review.shotLine", { no: shot.no, title: shot.title || "" })}
                    {adoptedLabel ? ` · ${t("storyboard.review.adopted", { label: adoptedLabel })}` : ""}
                    {candidate ? ` · ${t("storyboard.review.candidate", { label: candidate.label })}` : ""}
                </span>
                <button type="button" className={btn} style={{ color: theme.toolbar.item }} onClick={() => setShotIndex((i) => Math.max(0, i - 1))} disabled={shotIndex <= 0}>
                    <ChevronLeft className="size-3.5" />
                    {t("storyboard.review.prevShot")}
                </button>
                <button type="button" className={btn} style={{ color: theme.toolbar.item }} onClick={() => setShotIndex((i) => Math.min(mirror.shots.length - 1, i + 1))} disabled={shotIndex >= mirror.shots.length - 1}>
                    {t("storyboard.review.nextShot")}
                    <ChevronRight className="size-3.5" />
                </button>
                <button type="button" className={btn} style={{ color: theme.toolbar.item }} onClick={nextPending}>
                    {t("storyboard.review.nextPending")}
                </button>
                <button type="button" className={btn} style={{ color: theme.toolbar.item }} onClick={onClose} aria-label={t("storyboard.review.close")}>
                    <X className="size-3.5" />
                    {t("storyboard.review.close")}
                </button>
            </div>

            <div className="flex gap-2">
                {pane(t("storyboard.review.prevTail"), prevUrl, "tail")}
                {pane(t("storyboard.review.current"), currentUrl, "current")}
                {pane(t("storyboard.review.nextHead"), nextUrl, "head")}
            </div>

            {error ? (
                <div role="alert" className="pt-2 text-[11px]" style={{ color: theme.error.strong }}>
                    {error}
                </div>
            ) : null}

            {confirmReplace && adoptedLabel && candidate ? (
                <div className="flex flex-wrap items-center gap-2 pt-2 text-[11px]" role="alertdialog" aria-label={t("storyboard.review.replaceTitle")}>
                    <span>{t("storyboard.review.replaceBody", { from: adoptedLabel, to: candidate.label })}</span>
                    <button type="button" className={btn} style={{ background: theme.toolbar.activeBg, color: theme.node.text }} onClick={adopt}>
                        {t("storyboard.review.replaceConfirm")}
                    </button>
                    <button type="button" className={btn} style={{ color: theme.toolbar.item }} onClick={() => setConfirmReplace(false)}>
                        {t("storyboard.review.cancel")}
                    </button>
                </div>
            ) : (
                <div className="flex flex-wrap items-center gap-1.5 pt-2">
                    <button type="button" className={btn} style={{ color: theme.toolbar.item }} onClick={togglePlay} disabled={!currentUrl}>
                        {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                        {playing ? t("storyboard.review.pause") : t("storyboard.review.play")}
                    </button>
                    <button type="button" className={btn} style={{ color: theme.toolbar.item }} onClick={() => moveCandidate(-1)} disabled={candidates.length < 2}>
                        {t("storyboard.review.prevCandidate")}
                    </button>
                    <button type="button" className={btn} style={{ color: theme.toolbar.item }} onClick={() => moveCandidate(1)} disabled={candidates.length < 2}>
                        {t("storyboard.review.nextCandidate")}
                    </button>
                    <button
                        type="button"
                        className={btn}
                        style={isAdoptedCandidate ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.toolbar.item }}
                        onClick={adopt}
                        disabled={!candidate || isAdoptedCandidate}
                    >
                        <Check className="size-3.5" />
                        {isAdoptedCandidate && candidate ? t("storyboard.review.adopted", { label: candidate.label }) : t("storyboard.review.adopt")}
                    </button>
                    <span className="flex items-center gap-1">
                        <input
                            className="w-44 rounded-md border bg-transparent px-2 py-1 text-[11px] outline-none"
                            style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                            value={reshootDraft}
                            placeholder={t("storyboard.review.reshootPlaceholder")}
                            aria-label={t("storyboard.review.reshoot")}
                            onChange={(event) => setReshootDraft(event.target.value)}
                        />
                        <button type="button" className={btn} style={{ color: theme.toolbar.item }} onClick={() => apply({ reshootReason: reshootDraft.trim() || "待补拍" })}>
                            {t("storyboard.review.reshoot")}
                        </button>
                        {shot.review?.reshootReason ? (
                            <button type="button" className={btn} style={{ color: theme.toolbar.item }} onClick={() => apply({ reshootReason: null })}>
                                {t("storyboard.review.cancelReshoot")}
                            </button>
                        ) : null}
                    </span>
                </div>
            )}

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-2 text-[11px]" style={{ color: theme.node.muted }}>
                {CONTINUITY_CHECK_IDS.map((id) => (
                    <label key={id} className="flex items-center gap-1">
                        <input type="checkbox" checked={(shot.review?.continuityChecks || []).includes(id)} onChange={(event) => toggleCheck(id, event.target.checked)} />
                        {t(`storyboard.production.checks.${id}`)}
                    </label>
                ))}
                {(shot.review?.continuityChecks?.length || 0) < CONTINUITY_CHECK_IDS.length ? (
                    <span>
                        {t("storyboard.production.checksMissing", {
                            items: CONTINUITY_CHECK_IDS.filter((id) => !(shot.review?.continuityChecks || []).includes(id))
                                .map((id) => t(`storyboard.production.checks.${id}`))
                                .join("、"),
                        })}
                    </span>
                ) : null}
                <span style={{ color: theme.node.faint }}>{t("storyboard.review.keysHint")}</span>
            </div>
            <textarea
                key={shot.id || shot.no}
                className="mt-2 w-full rounded-md border bg-transparent px-2 py-1 text-[11px] outline-none"
                style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                rows={2}
                defaultValue={shot.review?.continuityNote || ""}
                placeholder={t("storyboard.production.continuityNoteHint")}
                aria-label={t("storyboard.production.continuityNote")}
                onBlur={(event) => {
                    if (event.target.value.trim() !== (shot.review?.continuityNote || "")) apply({ continuityNote: event.target.value });
                }}
            />
        </div>
    );
}
