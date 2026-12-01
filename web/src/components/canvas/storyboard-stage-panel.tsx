import { useMemo, useState, type CSSProperties } from "react";
import { Check, ChevronDown, ChevronUp, Clapperboard, Crosshair } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { applyStoryboardStepConfirmation, deriveStoryboardStageViews, findStoryboardMirrorNodes } from "@/lib/canvas/storyboard-mirror";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";

const ERROR_COLOR = "#ef4444";

type StoryboardStagePanelProps = {
    /** 当前画布的节点列表（页面本地状态，与 project.tsx 的 nodes 同源）。 */
    nodes: CanvasNodeData[];
    /** 确认/撤销后把新节点列表交回页面写回（页面 setNodes），组件不直接碰 store，避免与页面本地状态互覆。 */
    onNodesChange: (nodes: CanvasNodeData[]) => void;
    /** 可选：定位到分镜表节点。 */
    onFocusNode?: (nodeId: string) => void;
    /** 可选：覆盖浮层定位（默认右上，与任务中心面板同锚点；同屏出现时由挂载方错开）。 */
    style?: CSSProperties;
};

/**
 * 分镜阶段面板：消费分镜表节点 metadata.storyboard 镜像，展示 Step 0-5 的派生进度，
 * 并给 1/3/5 三个确认型 Step 提供确认/撤销入口（写入走 storyboard-mirror 的唯一写入 API）。
 * 画布上没有有效镜像节点时不渲染；镜像在但还没有镜头时照常渲染阶段行并显示空镜头提示。
 */
export function StoryboardStagePanel({ nodes, onNodesChange, onFocusNode, style }: StoryboardStagePanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [collapsed, setCollapsed] = useState(false);
    const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

    const boards = useMemo(() => findStoryboardMirrorNodes(nodes), [nodes]);
    const nodeExists = useMemo(() => {
        const ids = new Set(nodes.map((node) => node.id));
        return (id: string) => ids.has(id);
    }, [nodes]);
    const board = boards.find((item) => item.node.id === selectedNodeId) || boards[0];
    const views = useMemo(() => (board ? deriveStoryboardStageViews(board.mirror, nodeExists) : []), [board, nodeExists]);

    if (!board) return null;
    const { node, mirror } = board;
    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };
    const flatButton = "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10";

    if (collapsed) {
        return (
            <div className="absolute right-4 top-[76px] z-40" style={style} {...stop}>
                <button
                    type="button"
                    className="flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs shadow-lg backdrop-blur transition hover:opacity-80"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={() => setCollapsed(false)}
                    aria-label={t("canvas.storyboardPanel.expand")}
                >
                    <Clapperboard className="size-3.5" />
                    {t("canvas.storyboardPanel.title")}
                    <ChevronDown className="size-3.5" style={{ color: theme.node.muted }} />
                </button>
            </div>
        );
    }

    return (
        <div className="absolute right-4 top-[76px] z-40 w-[320px] overflow-hidden rounded-xl border shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, ...style }} {...stop}>
            <div className="flex items-center justify-between px-3 py-2">
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.text }}>
                    <Clapperboard className="size-3.5 shrink-0" />
                    {t("canvas.storyboardPanel.title")}
                    <span className="truncate font-normal" style={{ color: theme.node.muted }}>
                        {node.title}
                    </span>
                </span>
                <span className="flex shrink-0 items-center">
                    {onFocusNode ? (
                        <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => onFocusNode(node.id)} aria-label={t("canvas.storyboardPanel.locate")}>
                            <Crosshair className="size-4" />
                        </button>
                    ) : null}
                    <button type="button" className="flex size-6 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.toolbar.item }} onClick={() => setCollapsed(true)} aria-label={t("canvas.storyboardPanel.collapse")}>
                        <ChevronUp className="size-4" />
                    </button>
                </span>
            </div>

            {boards.length > 1 ? (
                <div className="flex flex-wrap gap-1 px-3 pb-1">
                    {boards.map((item) => (
                        <button
                            key={item.node.id}
                            type="button"
                            className="max-w-full truncate rounded-md px-2 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={item.node.id === node.id ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.muted }}
                            onClick={() => setSelectedNodeId(item.node.id)}
                        >
                            {item.node.title}
                        </button>
                    ))}
                </div>
            ) : null}

            <div className="max-h-[min(460px,58vh)] overflow-y-auto">
                <div className="px-3 py-1">
                    {views.map((view) => (
                        <div key={view.step} className="flex items-center gap-2 py-1.5">
                            <span className="flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] tabular-nums" style={view.done ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.muted }}>
                                {view.done ? <Check className="size-3.5" /> : view.step}
                            </span>
                            <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-1.5 text-xs" style={{ color: theme.node.text }}>
                                    {t(`canvas.storyboardPanel.steps.${view.step}`)}
                                    {mirror.step === view.step ? (
                                        <span className="rounded px-1 text-[10px]" style={{ background: theme.toolbar.activeBg, color: theme.node.muted }}>
                                            {t("canvas.storyboardPanel.current")}
                                        </span>
                                    ) : null}
                                    {view.confirmable && view.confirmed && !view.done ? (
                                        <span className="text-[10px]" style={{ color: theme.node.muted }}>
                                            {t("canvas.storyboardPanel.confirmed")}
                                        </span>
                                    ) : null}
                                </span>
                                <span className="block text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                                    {view.confirmable ? t("canvas.storyboardPanel.progress", { ready: view.ready, total: view.total }) : t("canvas.storyboardPanel.autoHint")}
                                    {view.total > 0 && !view.confirmable ? ` · ${view.ready}/${view.total}` : ""}
                                </span>
                            </span>
                            {view.confirmable ? (
                                <button
                                    type="button"
                                    className={flatButton}
                                    style={{ color: theme.toolbar.item }}
                                    onClick={() => onNodesChange(applyStoryboardStepConfirmation(nodes, node.id, view.step, !view.confirmed))}
                                >
                                    {view.confirmed ? t("canvas.storyboardPanel.revoke") : t("canvas.storyboardPanel.confirm")}
                                </button>
                            ) : null}
                        </div>
                    ))}
                </div>

                <div style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
                    <div className="px-3 pb-1 pt-2.5 text-xs font-medium" style={{ color: theme.node.text }}>
                        {t("canvas.storyboardPanel.shots")}
                        {mirror.shots.length ? (
                            <span className="ml-1.5 font-normal tabular-nums" style={{ color: theme.node.muted }}>
                                {mirror.shots.length}
                            </span>
                        ) : null}
                    </div>
                    {mirror.shots.length === 0 ? (
                        <div className="px-3 pb-3 text-[11px]" style={{ color: theme.node.muted }}>
                            {t("canvas.storyboardPanel.empty")}
                        </div>
                    ) : (
                        <div className="px-3 pb-2">
                            {mirror.shots.map((shot) => (
                                <div key={shot.no} className="flex items-center gap-2 py-1 text-xs" style={{ color: theme.node.text }}>
                                    <span className="shrink-0 tabular-nums" style={{ color: theme.node.muted }}>
                                        {String(shot.no).padStart(2, "0")}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate">{shot.title || t("canvas.storyboardPanel.untitledShot")}</span>
                                    <span className="shrink-0 text-[11px]" style={{ color: shot.state === "failed" ? ERROR_COLOR : theme.node.muted }}>
                                        {t(`canvas.storyboardPanel.shotStates.${shot.state}`)}
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
