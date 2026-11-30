import { useEffect, useRef, useState } from "react";
import { App, Button, Input, Modal, Spin } from "antd";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { exportJianyingDraftZip } from "@/lib/canvas/jianying-draft";
import { buildJianyingProject, type JianyingClip, type JianyingProject, type JianyingSkip } from "@/lib/canvas/jianying-project";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

type Props = {
    open: boolean;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    onClose: () => void;
};

/** 按当前片段顺序重建导出工程：宽高取各片段最大值，总时长为各片段时长之和（纯排序时与原始总时长一致）。 */
function rebuildProject(name: string, clips: JianyingClip[]): JianyingProject {
    return {
        name,
        fps: 30,
        width: clips.reduce((max, clip) => Math.max(max, clip.width), 0),
        height: clips.reduce((max, clip) => Math.max(max, clip.height), 0),
        durationSec: clips.reduce((sum, clip) => sum + clip.durationSec, 0),
        clips,
    };
}

export function JianyingExportDialog({ open, nodes, connections, onClose }: Props) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [loading, setLoading] = useState(false);
    const [draftName, setDraftName] = useState("");
    const [clips, setClips] = useState<JianyingClip[]>([]);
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
        setSkipped([]);
        setExporting(false);
        const fallbackName = t("canvas.jianying.defaultName");
        buildJianyingProject(propsRef.current.nodes, propsRef.current.connections, fallbackName)
            .then(({ project, skipped: skippedNodes }) => {
                if (cancelled) return;
                setClips(project.clips);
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

    const moveClip = (index: number, offset: number) => {
        setClips((current) => {
            const target = index + offset;
            if (target < 0 || target >= current.length) return current;
            const next = [...current];
            [next[index], next[target]] = [next[target], next[index]];
            return next;
        });
    };
    const removeClip = (nodeId: string) => setClips((current) => current.filter((clip) => clip.nodeId !== nodeId));

    const handleExport = async () => {
        if (!clips.length || exporting) return;
        const name = draftName.trim() || t("canvas.jianying.defaultName");
        setExporting(true);
        try {
            const { exported, droppedTitles } = await exportJianyingDraftZip(rebuildProject(name, clips), name);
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
                ) : clips.length ? (
                    <div>
                        <div className="mb-1.5 flex items-baseline justify-between gap-2">
                            <span className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                {t("canvas.jianying.clipsTitle", { count: clips.length })}
                            </span>
                            <span className="text-xs" style={{ color: theme.node.faint }}>
                                {t("canvas.jianying.orderHint")}
                            </span>
                        </div>
                        <div className="overflow-hidden rounded-lg border" style={{ borderColor: theme.node.stroke }}>
                            {clips.map((clip, index) => (
                                <div
                                    key={clip.nodeId}
                                    className="flex items-center gap-2 px-3 py-2"
                                    style={index > 0 ? { borderTop: `1px solid ${theme.node.stroke}` } : undefined}
                                >
                                    <span className="w-6 shrink-0 text-xs font-medium" style={{ color: theme.node.faint }}>
                                        {index + 1}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate text-sm" title={clip.title}>
                                        {clip.title}
                                    </span>
                                    <span className="shrink-0 text-xs" style={{ color: theme.node.muted }}>
                                        {t("canvas.jianying.duration", { seconds: clip.durationSec.toFixed(1) })}
                                    </span>
                                    <span className="shrink-0 text-xs" style={{ color: theme.node.muted }}>
                                        {t("canvas.jianying.resolution", { width: clip.width, height: clip.height })}
                                    </span>
                                    <span className="flex shrink-0 items-center">
                                        <button
                                            type="button"
                                            disabled={index === 0}
                                            onClick={() => moveClip(index, -1)}
                                            className="grid size-6 place-items-center rounded transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-30 dark:hover:bg-white/10"
                                            title={t("canvas.jianying.moveUp")}
                                            aria-label={t("canvas.jianying.moveUp")}
                                        >
                                            <ArrowUp className="size-3.5" />
                                        </button>
                                        <button
                                            type="button"
                                            disabled={index === clips.length - 1}
                                            onClick={() => moveClip(index, 1)}
                                            className="grid size-6 place-items-center rounded transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-30 dark:hover:bg-white/10"
                                            title={t("canvas.jianying.moveDown")}
                                            aria-label={t("canvas.jianying.moveDown")}
                                        >
                                            <ArrowDown className="size-3.5" />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => removeClip(clip.nodeId)}
                                            className="grid size-6 place-items-center rounded transition hover:bg-black/5 dark:hover:bg-white/10"
                                            title={t("canvas.jianying.remove")}
                                            aria-label={t("canvas.jianying.remove")}
                                        >
                                            <X className="size-3.5" />
                                        </button>
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>
                ) : (
                    <div className="py-8 text-center text-sm" style={{ color: theme.node.muted }}>
                        {t("canvas.jianying.noClips")}
                    </div>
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
