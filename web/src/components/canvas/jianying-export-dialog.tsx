import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { App, Button, Input, InputNumber, Modal, Spin } from "antd";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { exportJianyingDraftZip } from "@/lib/canvas/jianying-draft";
import { buildJianyingProject, type JianyingClip, type JianyingProject, type JianyingSkip, type JianyingSubtitle } from "@/lib/canvas/jianying-project";
import { exportPremierePackageZip } from "@/lib/canvas/premiere-export";
import { resolveSequenceFrame } from "@/lib/canvas/sequence-frame";
import { downloadShotListHtml } from "@/lib/canvas/shot-list-export";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

type Props = {
    open: boolean;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    onClose: () => void;
};

/** 按当前片段顺序重建导出工程：画幅整对跟随主素材（resolveSequenceFrame，与时间线同一口径），主序列总时长为各片段时长之和（纯排序时与原始总时长一致）。字幕只保留还挂在现存片段上的。 */
function rebuildProject(name: string, clips: JianyingClip[], audioClips: JianyingClip[], subtitles: JianyingSubtitle[]): JianyingProject {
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
    };
}

function moveItem(setter: Dispatch<SetStateAction<JianyingClip[]>>, index: number, offset: number) {
    setter((current) => {
        const target = index + offset;
        if (target < 0 || target >= current.length) return current;
        const next = [...current];
        [next[index], next[target]] = [next[target], next[index]];
        return next;
    });
}

function removeItem(setter: Dispatch<SetStateAction<JianyingClip[]>>, nodeId: string) {
    setter((current) => current.filter((clip) => clip.nodeId !== nodeId));
}

export function JianyingExportDialog({ open, nodes, connections, onClose }: Props) {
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

    // 打开时才按当时的画布数据构建一次工程；构建期间画布数据变化不重置用户已调整的顺序。
    const propsRef = useRef({ nodes, connections });
    propsRef.current = { nodes, connections };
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
        const fallbackName = t("canvas.jianying.defaultName");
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

    const setClipDuration = (nodeId: string, seconds: number | null) => {
        if (seconds == null || !Number.isFinite(seconds)) return;
        setClips((current) => current.map((clip) => (clip.nodeId === nodeId ? { ...clip, durationSec: Math.min(60, Math.max(0.5, seconds)) } : clip)));
    };

    const handleExport = async () => {
        if (!clips.length || exporting) return;
        const name = draftName.trim() || t("canvas.jianying.defaultName");
        setExporting(true);
        try {
            const { exported, droppedTitles } = await exportJianyingDraftZip(rebuildProject(name, clips, audioClips, subtitles), name);
            if (droppedTitles.length) {
                message.warning(t("canvas.jianying.partialSuccess", { count: exported, titles: droppedTitles.join("、") }));
            } else {
                message.success(t("canvas.jianying.success", { count: exported }));
            }
            onClose();
        } catch (error) {
            message.error(t("canvas.jianying.failed", { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            setExporting(false);
        }
    };

    const handleExportPremiere = async () => {
        if (!clips.length || exporting) return;
        const name = draftName.trim() || t("canvas.jianying.defaultName");
        setExporting(true);
        try {
            const { exported, droppedTitles } = await exportPremierePackageZip(rebuildProject(name, clips, audioClips, subtitles), name);
            if (droppedTitles.length) {
                message.warning(t("canvas.jianying.premierePartialSuccess", { count: exported, titles: droppedTitles.join("、") }));
            } else {
                message.success(t("canvas.jianying.premiereSuccess", { count: exported }));
            }
            onClose();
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

    const kindLabel = (clip: JianyingClip) =>
        clip.kind === "photo" ? t("canvas.jianying.kindImage") : clip.kind === "audio" ? t("canvas.jianying.kindAudio") : t("canvas.jianying.kindVideo");

    const renderRow = (clip: JianyingClip, index: number, list: JianyingClip[], setter: Dispatch<SetStateAction<JianyingClip[]>>) => (
        <div key={clip.nodeId} className="flex items-center gap-2 px-3 py-2" style={index > 0 ? { borderTop: `1px solid ${theme.node.stroke}` } : undefined}>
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
                    <InputNumber
                        size="small"
                        style={{ width: 72 }}
                        min={0.5}
                        max={60}
                        step={0.5}
                        value={clip.durationSec}
                        onChange={(value) => setClipDuration(clip.nodeId, value)}
                        aria-label={t("canvas.jianying.imageDuration")}
                    />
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
                    onClick={() => removeItem(setter, clip.nodeId)}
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
                <Button key="shotList" disabled={loading} onClick={handleExportShotList}>
                    {t("canvas.jianying.exportShotList")}
                </Button>,
                <Button key="premiere" loading={exporting} disabled={loading || !clips.length} onClick={() => void handleExportPremiere()}>
                    {t("canvas.jianying.exportPremiere")}
                </Button>,
                <Button key="export" type="primary" loading={exporting} disabled={loading || !clips.length} onClick={() => void handleExport()}>
                    {t("canvas.jianying.export")}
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
                        {audioClips.length
                            ? renderSection(t("canvas.jianying.audioTitle", { count: audioClips.length }), t("canvas.jianying.audioHint"), audioClips, setAudioClips)
                            : null}
                        {unalignedSubtitles > 0 ? (
                            <div className="text-xs" style={{ color: theme.node.faint }}>
                                {t("canvas.jianying.unalignedSubtitles", { count: unalignedSubtitles })}
                            </div>
                        ) : null}
                    </>
                )}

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
