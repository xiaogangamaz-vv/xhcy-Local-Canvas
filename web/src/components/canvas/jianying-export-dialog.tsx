import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { App, Button, Input, InputNumber, Modal, Spin } from "antd";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { exportEdlPackageZip } from "@/lib/canvas/edl-export";
import { exportFcpxmlPackageZip } from "@/lib/canvas/fcpxml-export";
import { exportJianyingDraftZip } from "@/lib/canvas/jianying-draft";
import { buildJianyingProject, buildProjectFromFilmSequence, type ExportReportEntry, type JianyingClip, type JianyingProject, type JianyingSkip, type JianyingSubtitle } from "@/lib/canvas/jianying-project";
import { exportPremierePackageZip } from "@/lib/canvas/premiere-export";
import { resolveSequenceFrame } from "@/lib/canvas/sequence-frame";
import { exportMp4, Mp4ExportError, probeMp4ExportSupport, type Mp4ExportProgress, type Mp4ExportSupport } from "@/lib/canvas/mp4-export";
import { buildMp4ExportPlan, type Mp4FpsOption, type Mp4ResolutionOption } from "@/lib/canvas/mp4-export-plan";
import { assembleFilmSequence, type FilmSequence, type SequenceEdits, type SequenceTextClip, type SequenceTrackState } from "@/lib/canvas/sequence-model";
import { saveAs } from "file-saver";
import { downloadSubtitleSrt } from "@/lib/canvas/subtitle-export";
import { downloadShotListHtml } from "@/lib/canvas/shot-list-export";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

type Props = {
    open: boolean;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    onClose: () => void;
    /**
     * 时间线编辑（项目数据 sequence 字段）：传入时按成片序列导出（转场/分割/变速/音量/
     * 文本片段/缺失报告全带上）；不传时沿用节点顺序导出口径。集成方从项目数据透传。
     */
    sequenceEdits?: SequenceEdits;
};

type ProjectExtras = {
    textClips?: SequenceTextClip[];
    trackStates?: Record<string, SequenceTrackState>;
    missingReport?: JianyingProject["missingReport"];
    exportReport?: ExportReportEntry[];
};

type ExportKind = "jianying" | "capcut" | "premiere" | "fcpxml" | "edl" | "srt";

/** 按当前片段顺序重建导出工程：画幅整对跟随主素材（resolveSequenceFrame，与时间线同一口径），主序列总时长为各片段时长之和（纯排序时与原始总时长一致）。字幕只保留还挂在现存片段上的。 */
function rebuildProject(name: string, clips: JianyingClip[], audioClips: JianyingClip[], subtitles: JianyingSubtitle[], extras: ProjectExtras): JianyingProject {
    const keptSubtitles = subtitles.filter((subtitle) => clips.some((clip) => clip.nodeId === subtitle.clipNodeId));
    const frame = resolveSequenceFrame(clips);
    return {
        name,
        fps: 30,
        width: frame.width,
        height: frame.height,
        durationSec: clips.reduce((sum, clip) => sum + clip.durationSec, 0),
        clips,
        audioClips,
        ...(keptSubtitles.length ? { subtitles: keptSubtitles } : {}),
        ...extras,
    };
}

/** 行标识：分割段同属一个产物节点，用 segmentId 区分，普通片段用 nodeId。 */
const rowId = (clip: JianyingClip) => clip.segmentId || clip.nodeId;

function moveItem(setter: Dispatch<SetStateAction<JianyingClip[]>>, index: number, offset: number) {
    setter((current) => {
        const target = index + offset;
        if (target < 0 || target >= current.length) return current;
        const next = [...current];
        [next[index], next[target]] = [next[target], next[index]];
        return next;
    });
}

function removeItem(setter: Dispatch<SetStateAction<JianyingClip[]>>, id: string) {
    setter((current) => current.filter((clip) => rowId(clip) !== id));
}

export function JianyingExportDialog({ open, nodes, connections, onClose, sequenceEdits }: Props) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [loading, setLoading] = useState(false);
    const [draftName, setDraftName] = useState("");
    const [clips, setClips] = useState<JianyingClip[]>([]);
    const [audioClips, setAudioClips] = useState<JianyingClip[]>([]);
    const [subtitles, setSubtitles] = useState<JianyingSubtitle[]>([]);
    const [unalignedSubtitles, setUnalignedSubtitles] = useState(0);
    const [skipped, setSkipped] = useState<JianyingSkip[]>([]);
    const [exporting, setExporting] = useState(false);
    const [extras, setExtras] = useState<ProjectExtras>({});
    const [timelineMode, setTimelineMode] = useState(false);
    const [lastReport, setLastReport] = useState<ExportReportEntry[]>([]);
    // MP4 成片（泳道 D）：film 保留供合成计划现算；进度/取消/能力探针独立状态。
    const [film, setFilm] = useState<FilmSequence | null>(null);
    const [mp4Resolution, setMp4Resolution] = useState<Mp4ResolutionOption>("1080p");
    const [mp4Fps, setMp4Fps] = useState<Mp4FpsOption>(30);
    const [mp4Support, setMp4Support] = useState<Mp4ExportSupport | null>(null);
    const [mp4Progress, setMp4Progress] = useState<Mp4ExportProgress | null>(null);
    const [mp4Degradations, setMp4Degradations] = useState<{ code: string; message: string }[]>([]);
    const mp4AbortRef = useRef<AbortController | null>(null);
    const mp4Plan = useMemo(() => (film ? buildMp4ExportPlan(film, { resolution: mp4Resolution, fps: mp4Fps }) : null), [film, mp4Resolution, mp4Fps]);

    // 打开时才按当时的画布数据构建一次工程；构建期间画布数据变化不重置用户已调整的顺序。
    const propsRef = useRef({ nodes, connections, sequenceEdits });
    propsRef.current = { nodes, connections, sequenceEdits };
    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setLoading(true);
        setClips([]);
        setAudioClips([]);
        setSubtitles([]);
        setUnalignedSubtitles(0);
        setSkipped([]);
        setExporting(false);
        setExtras({});
        setTimelineMode(false);
        setLastReport([]);
        setFilm(null);
        setMp4Progress(null);
        setMp4Degradations([]);
        void probeMp4ExportSupport().then(setMp4Support);
        const fallbackName = t("canvas.jianying.defaultName");
        // 时间线模式：传入 sequenceEdits 且画布有分镜镜像时按成片序列组装，
        // 缺失/停用/隐藏清单在导出前就展示（extras.exportReport），不静默剔除。
        const film = propsRef.current.sequenceEdits !== undefined ? assembleFilmSequence(propsRef.current.nodes, propsRef.current.sequenceEdits) : null;
        if (film) {
            const { project, report } = buildProjectFromFilmSequence(film, propsRef.current.nodes, fallbackName);
            setClips(project.clips);
            setAudioClips(project.audioClips ?? []);
            setSubtitles(project.subtitles ?? []);
            setExtras({ textClips: project.textClips, trackStates: project.trackStates, missingReport: project.missingReport, exportReport: report });
            setTimelineMode(true);
            setFilm(film);
            setDraftName(project.clips[0]?.title || project.name || fallbackName);
            setLoading(false);
            return;
        }
        buildJianyingProject(propsRef.current.nodes, propsRef.current.connections, fallbackName)
            .then(({ project, skipped: skippedNodes }) => {
                if (cancelled) return;
                setClips(project.clips);
                setAudioClips(project.audioClips ?? []);
                setSubtitles(project.subtitles ?? []);
                setUnalignedSubtitles(project.unalignedSubtitleCount ?? 0);
                setSkipped(skippedNodes);
                setDraftName(project.clips[0]?.title || project.name || fallbackName);
                setLoading(false);
            })
            .catch((error) => {
                if (cancelled) return;
                setLoading(false);
                message.error(t("canvas.jianying.failed", { error: error instanceof Error ? error.message : String(error) }));
            });
        return () => {
            cancelled = true;
        };
    }, [open, message, t]);

    const setClipDuration = (id: string, seconds: number | null) => {
        if (seconds == null || !Number.isFinite(seconds)) return;
        setClips((current) => current.map((clip) => (rowId(clip) === id ? { ...clip, durationSec: Math.min(60, Math.max(0.5, seconds)) } : clip)));
    };

    const handleExport = async (kind: ExportKind) => {
        if (exporting) return;
        const name = draftName.trim() || t("canvas.jianying.defaultName");
        const project = rebuildProject(name, clips, audioClips, subtitles, extras);
        if (kind === "srt") {
            try {
                const { cueCount, report } = downloadSubtitleSrt(project, name);
                setLastReport(report);
                message.success(t("timeline4d.srtSuccess", { count: cueCount }));
                if (!report.length) onClose();
            } catch (error) {
                message.error(t("canvas.jianying.failed", { error: error instanceof Error ? error.message : String(error) }));
            }
            return;
        }
        if (!clips.length) return;
        setExporting(true);
        try {
            const result =
                kind === "jianying"
                    ? await exportJianyingDraftZip(project, name)
                    : kind === "capcut"
                      ? await exportJianyingDraftZip(project, name, "capcut")
                      : kind === "premiere"
                        ? await exportPremierePackageZip(project, name)
                        : kind === "fcpxml"
                          ? await exportFcpxmlPackageZip(project, name)
                          : await exportEdlPackageZip(project, name);
            setLastReport(result.report);
            if (result.droppedTitles.length) {
                message.warning(t("canvas.jianying.partialSuccess", { count: result.exported, titles: result.droppedTitles.join("、") }));
            } else if (result.report.length) {
                message.warning(t("timeline4d.reportKeptOpen"));
            } else {
                message.success(t("timeline4d.success", { count: result.exported }));
            }
            // 有降级/跳过报告时保持弹窗打开让用户逐条核对，干净导出才自动关闭。
            if (!result.report.length) onClose();
        } catch (error) {
            message.error(t("canvas.jianying.failed", { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            setExporting(false);
        }
    };

    const handleExportShotList = () => {
        // 镜头表（M2）：数据来自分镜镜像，与本弹窗的工程重建无关，直接读当前画布节点导出；
        // 导出后不关弹窗，用户可继续走剪映/Premiere 导出。文案暂为中文字面量，
        // 待集成方补 i18n key：canvas.jianying.exportShotList / shotListSuccess / shotListNoStoryboard。
        const name = draftName.trim() || t("canvas.jianying.defaultName");
        const result = downloadShotListHtml(nodes, name);
        if (!result) {
            message.warning(t("canvas.jianying.shotListNoStoryboard"));
            return;
        }
        message.success(t("canvas.jianying.shotListSuccess", { count: result.shotCount }));
    };

    const handleExportMp4 = async () => {
        if (!mp4Plan || mp4Progress) return;
        const name = draftName.trim() || t("canvas.jianying.defaultName");
        const controller = new AbortController();
        mp4AbortRef.current = controller;
        setMp4Progress({ phase: "loading", done: 0, total: 0 });
        try {
            const result = await exportMp4(mp4Plan, nodes, {
                signal: controller.signal,
                onProgress: (progress) => setMp4Progress(progress),
            });
            saveAs(result.blob, `${name}.mp4`);
            setMp4Degradations(result.report.degradations);
            message.success(
                t("mp4Export.success", {
                    width: result.report.width,
                    height: result.report.height,
                    duration: result.report.durationSec.toFixed(1),
                    size: (result.report.bytes / 1024 / 1024).toFixed(2),
                    elapsed: (result.report.elapsedMs / 1000).toFixed(1),
                }),
            );
        } catch (error) {
            if (error instanceof Mp4ExportError && error.code === "cancelled") message.warning(t("mp4Export.cancelled"));
            else message.error(t("mp4Export.failed", { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            mp4AbortRef.current = null;
            setMp4Progress(null);
        }
    };

    const kindLabel = (clip: JianyingClip) => (clip.kind === "photo" ? t("canvas.jianying.kindImage") : clip.kind === "audio" ? t("canvas.jianying.kindAudio") : t("canvas.jianying.kindVideo"));

    const renderRow = (clip: JianyingClip, index: number, list: JianyingClip[], setter: Dispatch<SetStateAction<JianyingClip[]>>) => (
        <div key={rowId(clip)} className="flex items-center gap-2 px-3 py-2" style={index > 0 ? { borderTop: `1px solid ${theme.node.stroke}` } : undefined}>
            <span className="w-6 shrink-0 text-xs font-medium" style={{ color: theme.node.faint }}>
                {index + 1}
            </span>
            <span className="shrink-0 rounded border px-1 text-[11px] leading-4" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                {kindLabel(clip)}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm" title={clip.title}>
                {clip.title}
            </span>
            {clip.kind === "photo" ? (
                <span className="flex shrink-0 items-center gap-1" title={t("canvas.jianying.imageDuration")}>
                    <InputNumber size="small" style={{ width: 72 }} min={0.5} max={60} step={0.5} value={clip.durationSec} onChange={(value) => setClipDuration(rowId(clip), value)} aria-label={t("canvas.jianying.imageDuration")} />
                    <span className="text-xs" style={{ color: theme.node.muted }}>
                        {t("canvas.jianying.secondsUnit")}
                    </span>
                </span>
            ) : (
                <span className="shrink-0 text-xs" style={{ color: theme.node.muted }}>
                    {t("canvas.jianying.duration", { seconds: clip.durationSec.toFixed(1) })}
                </span>
            )}
            {clip.kind !== "audio" ? (
                <span className="shrink-0 text-xs" style={{ color: theme.node.muted }}>
                    {t("canvas.jianying.resolution", { width: clip.width, height: clip.height })}
                </span>
            ) : null}
            <span className="flex shrink-0 items-center">
                <button
                    type="button"
                    disabled={index === 0}
                    onClick={() => moveItem(setter, index, -1)}
                    className="grid size-6 place-items-center rounded transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-30 dark:hover:bg-white/10"
                    title={t("canvas.jianying.moveUp")}
                    aria-label={t("canvas.jianying.moveUp")}
                >
                    <ArrowUp className="size-3.5" />
                </button>
                <button
                    type="button"
                    disabled={index === list.length - 1}
                    onClick={() => moveItem(setter, index, 1)}
                    className="grid size-6 place-items-center rounded transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-30 dark:hover:bg-white/10"
                    title={t("canvas.jianying.moveDown")}
                    aria-label={t("canvas.jianying.moveDown")}
                >
                    <ArrowDown className="size-3.5" />
                </button>
                <button
                    type="button"
                    onClick={() => removeItem(setter, rowId(clip))}
                    className="grid size-6 place-items-center rounded transition hover:bg-black/5 dark:hover:bg-white/10"
                    title={t("canvas.jianying.remove")}
                    aria-label={t("canvas.jianying.remove")}
                >
                    <X className="size-3.5" />
                </button>
            </span>
        </div>
    );

    const renderSection = (title: string, hint: string, list: JianyingClip[], setter: Dispatch<SetStateAction<JianyingClip[]>>) => (
        <div>
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
                <span className="text-xs font-medium" style={{ color: theme.node.muted }}>
                    {title}
                </span>
                <span className="text-xs" style={{ color: theme.node.faint }}>
                    {hint}
                </span>
            </div>
            <div className="overflow-hidden rounded-lg border" style={{ borderColor: theme.node.stroke }}>
                {list.map((clip, index) => renderRow(clip, index, list, setter))}
            </div>
        </div>
    );

    return (
        <Modal
            title={t("canvas.jianying.title")}
            open={open}
            onCancel={onClose}
            width={560}
            centered
            destroyOnHidden
            footer={[
                <Button key="cancel" onClick={onClose}>
                    {t("common.cancel")}
                </Button>,
            ]}
        >
            <div className="space-y-4" style={{ color: theme.node.text }}>
                <div>
                    <div className="mb-1.5 text-xs font-medium" style={{ color: theme.node.muted }}>
                        {t("canvas.jianying.nameLabel")}
                    </div>
                    <Input value={draftName} onChange={(event) => setDraftName(event.target.value)} placeholder={t("canvas.jianying.namePlaceholder")} maxLength={80} />
                </div>

                {loading ? (
                    <div className="flex items-center justify-center gap-2 py-10 text-sm" style={{ color: theme.node.muted }}>
                        <Spin size="small" />
                        {t("canvas.jianying.loading")}
                    </div>
                ) : (
                    <>
                        {clips.length ? (
                            <>
                                {renderSection(t("canvas.jianying.clipsTitle", { count: clips.length }), t("canvas.jianying.orderHint"), clips, setClips)}
                                {/* 导出画幅随当前片段现算明示（跟随主素材，与时间线同一口径）；删改片段后即时变化。新文案 key 待集成：canvas.jianying.frame。 */}
                                <div className="-mt-2 text-xs tabular-nums" style={{ color: theme.node.faint }}>
                                    {t("canvas.jianying.frame", resolveSequenceFrame(clips))}
                                </div>
                            </>
                        ) : (
                            <div className="py-8 text-center text-sm" style={{ color: theme.node.muted }}>
                                {t("canvas.jianying.noClips")}
                            </div>
                        )}
                        {audioClips.length ? renderSection(t("canvas.jianying.audioTitle", { count: audioClips.length }), t("canvas.jianying.audioHint"), audioClips, setAudioClips) : null}
                        {unalignedSubtitles > 0 ? (
                            <div className="text-xs" style={{ color: theme.node.faint }}>
                                {t("canvas.jianying.unalignedSubtitles", { count: unalignedSubtitles })}
                            </div>
                        ) : null}
                    </>
                )}

                {timelineMode ? (
                    <div className="text-xs" style={{ color: theme.node.faint }}>
                        {t("timeline4d.timelineMode")}
                    </div>
                ) : null}

                {!loading && extras.exportReport?.length ? (
                    <div>
                        <div className="mb-1.5 text-xs font-medium" style={{ color: theme.node.muted }}>
                            {t("timeline4d.preReportTitle")}
                        </div>
                        <div className="space-y-1">
                            {extras.exportReport.map((entry, index) => (
                                <div key={`${entry.code}-${index}`} className="text-xs" style={{ color: theme.node.faint }}>
                                    {entry.message}
                                </div>
                            ))}
                        </div>
                    </div>
                ) : null}

                <div>
                    <div className="mb-1.5 text-xs font-medium" style={{ color: theme.node.muted }}>
                        {t("timeline4d.formatTitle")}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        {(
                            [
                                ["jianying", t("timeline4d.exportJianying")],
                                ["capcut", t("timeline4d.exportCapcut")],
                                ["premiere", t("timeline4d.exportPremiere")],
                                ["fcpxml", t("timeline4d.exportFcpxml")],
                                ["edl", t("timeline4d.exportEdl")],
                                ["srt", t("timeline4d.exportSrt")],
                            ] as [ExportKind, string][]
                        ).map(([kind, label]) => (
                            <button
                                key={kind}
                                type="button"
                                disabled={loading || exporting || (kind !== "srt" && !clips.length)}
                                onClick={() => void handleExport(kind)}
                                className="rounded-md border px-2.5 py-1.5 text-xs transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                                style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                            >
                                {label}
                            </button>
                        ))}
                        <button
                            type="button"
                            disabled={loading}
                            onClick={handleExportShotList}
                            className="rounded-md border px-2.5 py-1.5 text-xs transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        >
                            {t("canvas.jianying.exportShotList")}
                        </button>
                    </div>
                    <div className="mt-1.5 text-xs" style={{ color: theme.node.faint }}>
                        {t("timeline4d.capcutNote")}
                    </div>
                </div>

                <div>
                    <div className="mb-1.5 text-xs font-medium" style={{ color: theme.node.muted }}>
                        {t("mp4Export.title")}
                    </div>
                    {!timelineMode || !mp4Plan ? (
                        <div className="text-xs" style={{ color: theme.node.faint }}>
                            {t("mp4Export.needTimeline")}
                        </div>
                    ) : (
                        <div className="space-y-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs" style={{ color: theme.node.faint }}>
                                    {t("mp4Export.resolution")}
                                </span>
                                {(
                                    [
                                        ["source", t("mp4Export.resolutionSource")],
                                        ["720p", "720p"],
                                        ["1080p", "1080p"],
                                    ] as [Mp4ResolutionOption, string][]
                                ).map(([value, label]) => (
                                    <button
                                        key={value}
                                        type="button"
                                        disabled={!!mp4Progress}
                                        onClick={() => setMp4Resolution(value)}
                                        className="rounded-md border px-2.5 py-1.5 text-xs transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                                        style={{ borderColor: theme.node.stroke, color: theme.node.text, fontWeight: mp4Resolution === value ? 600 : 400, background: mp4Resolution === value ? theme.toolbar.activeBg : undefined }}
                                    >
                                        {label}
                                    </button>
                                ))}
                                <span className="ml-2 text-xs" style={{ color: theme.node.faint }}>
                                    {t("mp4Export.fps")}
                                </span>
                                {([24, 30] as Mp4FpsOption[]).map((value) => (
                                    <button
                                        key={value}
                                        type="button"
                                        disabled={!!mp4Progress}
                                        onClick={() => setMp4Fps(value)}
                                        className="rounded-md border px-2.5 py-1.5 text-xs transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                                        style={{ borderColor: theme.node.stroke, color: theme.node.text, fontWeight: mp4Fps === value ? 600 : 400, background: mp4Fps === value ? theme.toolbar.activeBg : undefined }}
                                    >
                                        {value}fps
                                    </button>
                                ))}
                            </div>
                            <div className="text-xs tabular-nums" style={{ color: theme.node.faint }}>
                                {t("mp4Export.summary", { width: mp4Plan.width, height: mp4Plan.height, fps: mp4Plan.fps, duration: mp4Plan.totalDurationSec.toFixed(1), frames: mp4Plan.totalFrames })}
                                {" · "}
                                {!mp4Plan.audioItems.length ? t("mp4Export.noAudioItems") : mp4Support?.audioCodec === "aac" ? t("mp4Export.audioAac") : mp4Support?.audioCodec === "opus" ? t("mp4Export.audioOpus") : t("mp4Export.audioNone")}
                            </div>
                            {mp4Support && !mp4Support.video ? (
                                <div className="text-xs" style={{ color: theme.node.faint }}>
                                    {mp4Support.reason}
                                </div>
                            ) : null}
                            {mp4Plan.blockers.length ? (
                                <div className="space-y-1">
                                    <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                        {t("mp4Export.blockersTitle")}
                                    </div>
                                    {mp4Plan.blockers.map((blocker, index) => (
                                        <div key={index} className="text-xs" style={{ color: theme.node.faint }}>
                                            {blocker}
                                        </div>
                                    ))}
                                </div>
                            ) : null}
                            {(mp4Degradations.length ? mp4Degradations : mp4Plan.degradations).length ? (
                                <div className="space-y-1">
                                    <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                        {t("mp4Export.degradationsTitle")}
                                    </div>
                                    <div className="max-h-32 space-y-1 overflow-y-auto">
                                        {(mp4Degradations.length ? mp4Degradations : mp4Plan.degradations).map((entry, index) => (
                                            <div key={`${entry.code}-${index}`} className="text-xs" style={{ color: theme.node.faint }}>
                                                {entry.message}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            ) : null}
                            {mp4Progress ? (
                                <div className="space-y-1.5">
                                    <div className="h-1.5 overflow-hidden rounded" style={{ background: theme.node.stroke }}>
                                        <div
                                            className="h-full transition-all"
                                            style={{
                                                width: `${mp4Progress.phase === "video" && mp4Progress.total ? Math.round((mp4Progress.done / mp4Progress.total) * 100) : mp4Progress.phase === "finalize" ? 100 : 4}%`,
                                                background: theme.node.muted,
                                            }}
                                        />
                                    </div>
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-xs tabular-nums" style={{ color: theme.node.faint }}>
                                            {mp4Progress.phase === "loading"
                                                ? t("mp4Export.progressLoading", { done: mp4Progress.done, total: mp4Progress.total })
                                                : mp4Progress.phase === "audio"
                                                  ? t("mp4Export.progressAudio", { done: mp4Progress.done, total: mp4Progress.total })
                                                  : mp4Progress.phase === "video"
                                                    ? t("mp4Export.progressVideo", { done: mp4Progress.done, total: mp4Progress.total, percent: mp4Progress.total ? Math.round((mp4Progress.done / mp4Progress.total) * 100) : 0 })
                                                    : t("mp4Export.progressFinalize")}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => mp4AbortRef.current?.abort()}
                                            className="rounded-md border px-2.5 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10"
                                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                                        >
                                            {t("mp4Export.cancelButton")}
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <button
                                    type="button"
                                    disabled={loading || exporting || !mp4Support?.video || mp4Plan.blockers.length > 0}
                                    onClick={() => void handleExportMp4()}
                                    className="rounded-md border px-2.5 py-1.5 text-xs font-medium transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                                    style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                                >
                                    {t("mp4Export.exportButton")}
                                </button>
                            )}
                            <div className="text-xs" style={{ color: theme.node.faint }}>
                                {t("mp4Export.capNote")}
                            </div>
                        </div>
                    )}
                </div>

                {lastReport.length ? (
                    <div>
                        <div className="mb-1.5 text-xs font-medium" style={{ color: theme.node.muted }}>
                            {t("timeline4d.reportTitle")}
                        </div>
                        <div className="max-h-40 space-y-1 overflow-y-auto">
                            {lastReport.map((entry, index) => (
                                <div key={`${entry.code}-${index}`} className="text-xs" style={{ color: theme.node.faint }}>
                                    {entry.message}
                                </div>
                            ))}
                        </div>
                    </div>
                ) : null}

                {!loading && skipped.length ? (
                    <div>
                        <div className="mb-1.5 text-xs font-medium" style={{ color: theme.node.muted }}>
                            {t("canvas.jianying.skippedTitle", { count: skipped.length })}
                        </div>
                        <div className="space-y-1">
                            {skipped.map((item) => (
                                <div key={item.nodeId} className="flex items-baseline gap-2 text-xs" style={{ color: theme.node.faint }}>
                                    <span className="min-w-0 truncate" title={item.title}>
                                        {item.title}
                                    </span>
                                    <span className="shrink-0">{item.reason}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                ) : null}
            </div>
        </Modal>
    );
}
