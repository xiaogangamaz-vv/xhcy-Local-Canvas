import { useMemo } from "react";
import { Clapperboard, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { assembleFilmSequence, type FilmSequence } from "@/lib/canvas/sequence-model";
import { previewUrlFor } from "@/services/image-storage";
import type { CanvasNodeData } from "@/types/canvas";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";

export type SequenceNodeCardProps = {
    node: CanvasNodeData;
    /**
     * 成片序列（集成者以 assembleFilmSequence(nodes, projectSequenceEdits) 现算传入，
     * 含停用/时长覆盖等编辑口径）；null = 画布上还没有分镜表，卡面显形空状态。
     * 连入的素材节点与分镜产物缺失都经 film 派生（missingReport），卡面不自算。
     */
    film: FilmSequence | null;
    theme: CanvasTheme;
    /** 点击「打开剪辑」打开全屏编辑器（集成者接线）；未接线时按钮禁用并明示，不点了没反应。 */
    onOpenEditor?: (node: CanvasNodeData) => void;
};

const formatClock = (sec: number) => {
    const total = Math.max(0, Math.round(sec));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/**
 * 智能剪辑节点卡（第四批泳道 E）：封面取首个启用且有缩略图的镜，摘要由 film 派生——
 * 镜头数/启用数/成片时长/产物齐全进度，产物缺失与无产物在卡面显形（红/黄提示行）。
 */
export function SequenceNodeCard({ node, film, theme, onOpenEditor }: SequenceNodeCardProps) {
    const { t } = useTranslation();
    const cover = film?.shots.find((shot) => shot.enabled && shot.thumbnail && !shot.productMissing);
    const coverImageUrl = cover?.thumbnail?.kind === "image" ? previewUrlFor(cover.thumbnail.storageKey) || cover.thumbnail.contentUrl : undefined;
    const coverVideoUrl = cover?.thumbnail?.kind === "video" ? cover.thumbnail.contentUrl : undefined;
    const missingCount = film?.missingReport.filter((item) => item.reason === "product-missing").length ?? 0;
    const noProductCount = film?.missingReport.filter((item) => item.reason === "no-product").length ?? 0;
    const readyCount = film ? film.shots.filter((shot) => shot.productNodeId && !shot.productMissing).length : 0;
    const readyRatio = film && film.shots.length ? readyCount / film.shots.length : 0;

    return (
        <div className="flex h-full w-full flex-col overflow-hidden" style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
            <div className="relative min-h-0 flex-1 overflow-hidden" style={{ background: theme.node.fill }}>
                {coverImageUrl ? (
                    <img src={coverImageUrl} alt={t("timeline4e.card.coverAlt")} className="h-full w-full object-cover" draggable={false} />
                ) : coverVideoUrl ? (
                    <video src={coverVideoUrl} className="h-full w-full object-cover" muted playsInline preload="metadata" />
                ) : (
                    <div className="grid h-full w-full place-items-center" style={{ color: theme.node.muted }}>
                        <Clapperboard className="size-8" />
                    </div>
                )}
                {film ? (
                    <span className="absolute bottom-1.5 right-1.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium" style={{ background: theme.node.panel, color: theme.node.text }}>
                        {formatClock(film.totalDurationSec)}
                    </span>
                ) : null}
            </div>
            <div className="shrink-0 px-2.5 py-2">
                {film ? (
                    <>
                        <div className="flex items-center justify-between gap-2 text-xs" style={{ color: theme.node.muted }}>
                            <span>{t("timeline4e.card.shots", { total: film.shots.length, enabled: film.enabledShots })}</span>
                            <span>{t("timeline4e.card.ready", { ready: readyCount, total: film.shots.length })}</span>
                        </div>
                        <div className="mt-1.5 h-1 overflow-hidden rounded-full" style={{ background: theme.node.fill }}>
                            <div className="h-full rounded-full transition-all" style={{ width: `${Math.round(readyRatio * 100)}%`, background: theme.node.text }} />
                        </div>
                        {missingCount || noProductCount ? (
                            <div className="mt-1.5 flex items-center gap-1 text-[11px]" style={{ color: theme.node.muted }}>
                                <TriangleAlert className="size-3.5 shrink-0" />
                                <span className="min-w-0 truncate">
                                    {[missingCount ? t("timeline4e.card.missing", { count: missingCount }) : "", noProductCount ? t("timeline4e.card.noProduct", { count: noProductCount }) : ""]
                                        .filter(Boolean)
                                        .join(" · ")}
                                </span>
                            </div>
                        ) : null}
                    </>
                ) : (
                    <p className="text-xs leading-snug" style={{ color: theme.node.muted }}>
                        {t("timeline4e.card.empty")}
                    </p>
                )}
                <button
                    type="button"
                    disabled={!onOpenEditor}
                    title={onOpenEditor ? undefined : t("timeline4e.card.editorNotWired")}
                    className="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg text-sm font-medium transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-45 dark:hover:bg-white/10"
                    style={{ color: theme.node.text }}
                    onClick={() => onOpenEditor?.(node)}
                >
                    <Clapperboard className="size-4" />
                    {t("timeline4e.card.openEditor")}
                </button>
            </div>
        </div>
    );
}

/**
 * 注册表兜底渲染（builtin-nodes 的 InternalContent）：集成者未接线 renderNodeContent 时，
 * 用 pluginContext 的节点现算 film（无项目 sequence 编辑口径，停用/时长覆盖不反映），
 * 打开编辑器按钮禁用显形。集成者接线后应改走 SequenceNodeCard 直传 film + onOpenEditor，
 * 本兜底只保证节点在任何挂载下不白屏、不冒充已接线。
 */
export function SequenceNodeContent({ node, theme, pluginContext }: CanvasNodeContentProps) {
    const nodes = pluginContext?.getNodes();
    const film = useMemo(() => (nodes ? assembleFilmSequence(nodes) : null), [nodes]);
    return <SequenceNodeCard node={node} film={film} theme={theme} />;
}
