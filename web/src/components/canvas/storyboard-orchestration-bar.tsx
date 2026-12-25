import { useEffect, useMemo, useRef, useState } from "react";
import { App } from "antd";
import { Clapperboard, Image as ImageIcon, Sparkles, Wand2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    applyShotPrompts,
    bindStoryboardShotProductsDetailed,
    createShotAttemptRegistry,
    assessStoryboardReadiness,
    buildShotSynthesisMessages,
    buildStoryboardBatchNodes,
    composeShotPromptsLocally,
    parseShotSynthesisResult,
    planStoryboardImageBatch,
    planStoryboardVideoBatch,
    runStoryboardBatch,
    type BatchShotPlan,
    type ShotPromptPair,
    type StoryboardBatchPlan,
} from "@/lib/canvas/storyboard-orchestration";
import { readNodeStoryboardMirror } from "@/lib/canvas/storyboard-mirror";
import type { Subject } from "@/lib/canvas/subject-library";
import { requestImageQuestion } from "@/services/api/image";
import { resolveModelForCapability, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

type StoryboardOrchestrationBarProps = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    boardNodeId: string;
    onNodesChange: (nodes: CanvasNodeData[] | ((prev: CanvasNodeData[]) => CanvasNodeData[])) => void;
    onConnectionsChange: (connections: CanvasConnection[]) => void;
    /** 派发一镜生成（生产 = project 的 checked 包装：handleGenerateNode + 回读状态判成败，失败抛原文）。 */
    onGenerateNode: (nodeId: string, mode: "image" | "video", prompt: string) => Promise<string | undefined>;
    onFocusNode?: (nodeId: string) => void;
    /** 主体库（与故事板资产视图同源）：批量派发时做锚定注入；缺省不注入。 */
    subjects?: Subject[];
};

let batchSeq = 0;
/** 同镜重做尝试注册表（A3）：跨批次共享，旧请求迟到完成转待认领，不覆盖新版本。 */
const shotAttempts = createShotAttemptRegistry();
const createBatchId = (kind: string) => `${kind}-batch-${Date.now()}-${batchSeq++}-${Math.random().toString(36).slice(2, 7)}`;

/**
 * 分镜编排条（第三批泳道 C）：挂在故事板顶部——每镜提示词就绪计数与逐镜缺项定位、
 * 本地/LLM 合成（LLM 需用户确认付费文案才发）、批量生成分镜图/视频（建组派发，
 * 逐镜拦截清单先显形，独立计费、失败不连坐）。
 */
export function StoryboardOrchestrationBar({ nodes, connections, boardNodeId, onNodesChange, onConnectionsChange, onGenerateNode, onFocusNode, subjects }: StoryboardOrchestrationBarProps) {
    const { t, i18n } = useTranslation();
    const { message, modal } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const [busy, setBusy] = useState<string | null>(null);
    // 批量生成期间节点列表持续更新；回绑镜像必须读最新列表，不能用派发时的闭包快照覆盖产物。
    const nodesRef = useRef(nodes);
    useEffect(() => {
        nodesRef.current = nodes;
    }, [nodes]);

    const boardNode = nodes.find((node) => node.id === boardNodeId);
    const mirror = useMemo(() => readNodeStoryboardMirror(boardNode), [boardNode]);
    const readiness = useMemo(() => assessStoryboardReadiness(mirror), [mirror]);
    if (!boardNode || !mirror || readiness.total === 0) return null;

    const unreadyIndexes = readiness.shots.filter((shot) => !shot.ready).map((shot) => shot.index);

    const composeLocal = () => {
        if (!unreadyIndexes.length) {
            message.info(t("storyboard.orchestration.composeLocalNone"));
            return;
        }
        const prompts = new Map<number, Partial<ShotPromptPair>>();
        for (const index of unreadyIndexes) {
            const shot = mirror.shots[index];
            const pair = composeShotPromptsLocally(shot, nodes);
            prompts.set(index, {
                ...(shot.imagePrompt?.trim() ? {} : { imagePrompt: pair.imagePrompt }),
                ...(shot.motionPrompt?.trim() ? {} : { motionPrompt: pair.motionPrompt }),
            });
        }
        const next = applyShotPrompts(nodes, boardNodeId, prompts);
        if (next !== nodes) onNodesChange(next);
        const after = assessStoryboardReadiness(readNodeStoryboardMirror(next.find((node) => node.id === boardNodeId)));
        message.success(t("storyboard.orchestration.composeLocalDone", { count: unreadyIndexes.length, ready: after.ready, total: after.total }));
    };

    const composeLlm = () => {
        const targetIndexes = unreadyIndexes.length ? unreadyIndexes : mirror.shots.map((_, index) => index);
        const textConfig = { ...globalConfig, model: resolveModelForCapability(globalConfig, boardNode.metadata?.model, "text") };
        if (!isAiConfigReady(textConfig, textConfig.model)) {
            message.warning(t("canvas.promptPanel.assistTextModelNotReady"));
            openConfigDialog(true);
            return;
        }
        modal.confirm({
            title: t("storyboard.orchestration.composeLlmConfirmTitle", { count: targetIndexes.length }),
            content: t("storyboard.orchestration.composeLlmConfirmBody", { count: targetIndexes.length }),
            okText: t("storyboard.orchestration.composeLlm"),
            cancelText: t("common.cancel"),
            onOk: async () => {
                setBusy("llm");
                try {
                    const answer = await requestImageQuestion(textConfig, buildShotSynthesisMessages(mirror, targetIndexes, nodes), () => undefined);
                    const parsed = parseShotSynthesisResult(answer);
                    if (!parsed.byNo.size) {
                        message.error(t("storyboard.orchestration.composeLlmEmpty"));
                        return;
                    }
                    const prompts = new Map<number, Partial<ShotPromptPair>>();
                    mirror.shots.forEach((shot, index) => {
                        const pair = parsed.byNo.get(shot.no);
                        if (pair) prompts.set(index, pair);
                    });
                    const next = applyShotPrompts(nodes, boardNodeId, prompts);
                    if (next !== nodes) onNodesChange(next);
                    const after = assessStoryboardReadiness(readNodeStoryboardMirror(next.find((node) => node.id === boardNodeId)));
                    message.success(t("storyboard.orchestration.composeLlmDone", { count: prompts.size, ready: after.ready, total: after.total }));
                    if (parsed.droppedNos.length) message.warning(t("storyboard.orchestration.composeLlmDropped", { count: parsed.droppedNos.length, nos: parsed.droppedNos.join("、") }));
                } catch (error) {
                    message.error(t("storyboard.orchestration.composeLlmFailed", { message: error instanceof Error ? error.message : String(error) }));
                } finally {
                    setBusy(null);
                }
            },
        });
    };

    const blockedLine = (shot: BatchShotPlan) =>
        t("storyboard.orchestration.batchShotTitle", { no: shot.no, title: shot.title ? ` ${shot.title}` : "" }) +
        "：" +
        t(`storyboard.orchestration.blockReason.${shot.blocked?.reason}`, { detail: shot.blocked?.detail || "" }) +
        (shot.blocked?.anchoredCount ? t("storyboard.orchestration.blockReason.referenceOverLimitAnchoredSuffix", { count: shot.blocked.anchoredCount }) : "");

    const runBatch = (plan: StoryboardBatchPlan) => {
        const blockedList = plan.blocked.length ? (
            <div className="space-y-1">
                <p>{t("storyboard.orchestration.batchBlockedTitle", { count: plan.blocked.length })}</p>
                {plan.blocked.map((shot) => (
                    <p key={shot.index} className="text-xs">
                        {blockedLine(shot)}
                    </p>
                ))}
            </div>
        ) : null;
        if (!plan.dispatch.length) {
            modal.info({ title: t("storyboard.orchestration.batchNone"), content: blockedList, okText: t("common.done") });
            return;
        }
        modal.confirm({
            title: t(plan.kind === "image" ? "storyboard.orchestration.batchConfirmTitleImage" : "storyboard.orchestration.batchConfirmTitleVideo", { count: plan.dispatch.length }),
            content: (
                <div className="space-y-2">
                    <p>{t("storyboard.orchestration.batchConfirmBody")}</p>
                    {blockedList}
                </div>
            ),
            okText: t(plan.kind === "image" ? "storyboard.orchestration.batchImage" : "storyboard.orchestration.batchVideo"),
            cancelText: t("common.cancel"),
            onOk: async () => {
                const built = buildStoryboardBatchNodes(plan, {
                    origin: { x: boardNode.position.x + boardNode.width + 80, y: boardNode.position.y },
                    groupTitle: t(plan.kind === "image" ? "storyboard.orchestration.batchGroupTitleImage" : "storyboard.orchestration.batchGroupTitleVideo"),
                    shotTitle: (shot) => t("storyboard.orchestration.batchShotTitle", { no: shot.no, title: shot.title ? ` ${shot.title}` : "" }),
                    createId: (kind) => createBatchId(kind),
                });
                onNodesChange([...nodes, ...built.nodes]);
                onConnectionsChange([...connections, ...built.connections]);
                onFocusNode?.(built.groupId);
                // 派发读 nodesRef/connectionsRef（project 在 useLayoutEffect 同步），
                // 必须等新节点落进状态并完成一帧渲染，否则生成上下文读不到新建配置节点与参考连线。
                await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
                setBusy(plan.kind);
                try {
                    // A3：每镜完成即按稳定 shot.id 函数式回绑当前状态（调序/倒序完成不串镜，
                    // 第一镜完成可单独落盘）；无结果 ID 不算成功；迟到/镜头已删转待认领显形。
                    const unclaimed: string[] = [];
                    const outcome = await runStoryboardBatch(built.dispatch, async (item) => {
                        const attempt = shotAttempts.begin(boardNodeId, item.shotId);
                        const resultId = await onGenerateNode(item.nodeId, item.mode, item.prompt);
                        if (!resultId) throw new Error(t("storyboard.orchestration.noResultNode", { defaultValue: "生成完成但无法确定结果节点，本镜未回绑" }));
                        if (!shotAttempts.isCurrent(boardNodeId, item.shotId, attempt)) {
                            unclaimed.push(t("storyboard.orchestration.unclaimedStale", { no: item.shotNo, defaultValue: "第 {{no}} 镜的旧请求迟到返回，结果保留在画布待认领，未覆盖新版本" }));
                            return;
                        }
                        let report: ReturnType<typeof bindStoryboardShotProductsDetailed>["unclaimed"] = [];
                        onNodesChange((prev) => {
                            const bound = bindStoryboardShotProductsDetailed(prev, boardNodeId, plan.kind, new Map([[item.shotId, resultId]]));
                            report = bound.unclaimed;
                            return bound.nodes;
                        });
                        if (report.length) unclaimed.push(t("storyboard.orchestration.unclaimedMissing", { no: item.shotNo, defaultValue: "第 {{no}} 镜已删除或分镜表已不在，结果保留在画布待认领" }));
                    });
                    if (unclaimed.length) message.warning(unclaimed.join("；"));
                    message[outcome.failed.length ? "warning" : "success"](t("storyboard.orchestration.batchDone", { succeeded: outcome.succeeded.length, failed: outcome.failed.length }));
                    if (outcome.failed.length) {
                        const detail = outcome.failed
                            .map((failure) => {
                                const item = built.dispatch.find((entry) => entry.nodeId === failure.nodeId);
                                return `${t("storyboard.orchestration.batchShotTitle", { no: item?.shotNo ?? "?", title: "" })}：${failure.message}`;
                            })
                            .join("；");
                        message.error(t("storyboard.orchestration.batchFailedDetail", { detail }));
                    }
                } finally {
                    setBusy(null);
                }
            },
        });
    };

    const anchorOptions = { subjects, lang: i18n.language?.startsWith("en") ? ("en" as const) : ("zh" as const) };
    const batchImage = () => runBatch(planStoryboardImageBatch(mirror, nodes, { model: resolveModelForCapability(globalConfig, undefined, "image"), ...anchorOptions }));
    const batchVideo = () => runBatch(planStoryboardVideoBatch(mirror, nodes, { model: resolveModelForCapability(globalConfig, undefined, "video"), ...anchorOptions }));

    const buttonClass = "flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10";
    return (
        <div className="px-3 pb-2" style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
            <div className="flex flex-wrap items-center gap-1 pt-2">
                <span className="mr-1 text-[11px] font-medium tabular-nums" style={{ color: readiness.ready === readiness.total ? theme.node.text : theme.error.strong }}>
                    {t("storyboard.orchestration.readiness", { ready: readiness.ready, total: readiness.total, imageReady: readiness.imagePromptReady, motionReady: readiness.motionPromptReady })}
                </span>
                <button type="button" className={buttonClass} style={{ color: theme.toolbar.item }} title={t("storyboard.orchestration.composeLocalTitle")} disabled={Boolean(busy)} onClick={composeLocal}>
                    <Wand2 className="size-3.5" />
                    {t("storyboard.orchestration.composeLocal")}
                </button>
                <button type="button" className={buttonClass} style={{ color: theme.toolbar.item }} title={t("storyboard.orchestration.composeLlmTitle")} disabled={Boolean(busy)} onClick={composeLlm}>
                    <Sparkles className="size-3.5" />
                    {t("storyboard.orchestration.composeLlm")}
                </button>
                <button type="button" className={buttonClass} style={{ color: theme.toolbar.item }} disabled={Boolean(busy)} onClick={batchImage}>
                    <ImageIcon className="size-3.5" />
                    {t("storyboard.orchestration.batchImage")}
                </button>
                <button type="button" className={buttonClass} style={{ color: theme.toolbar.item }} disabled={Boolean(busy)} onClick={batchVideo}>
                    <Clapperboard className="size-3.5" />
                    {t("storyboard.orchestration.batchVideo")}
                </button>
            </div>
            {unreadyIndexes.length ? (
                <div className="flex flex-wrap gap-1 pt-1">
                    {readiness.shots
                        .filter((shot) => !shot.ready)
                        .map((shot) => (
                            <button
                                key={shot.index}
                                type="button"
                                className="rounded-md px-1.5 py-0.5 text-[11px] tabular-nums transition hover:bg-black/5 dark:hover:bg-white/10"
                                style={{ color: theme.error.strong }}
                                title={shot.missing.map((missing) => t(missing === "imagePrompt" ? "storyboard.orchestration.missingImagePrompt" : "storyboard.orchestration.missingMotionPrompt")).join(" · ")}
                                onClick={() => onFocusNode?.(boardNodeId)}
                            >
                                {t("storyboard.orchestration.batchShotTitle", { no: shot.no, title: "" })}：
                                {shot.missing.map((missing) => t(missing === "imagePrompt" ? "storyboard.orchestration.missingImagePrompt" : "storyboard.orchestration.missingMotionPrompt")).join("、")}
                            </button>
                        ))}
                </div>
            ) : null}
        </div>
    );
}
