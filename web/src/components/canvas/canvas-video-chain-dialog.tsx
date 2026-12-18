import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Modal, Segmented } from "antd";
import { Clapperboard, FastForward } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { captureVideoFrame } from "@/lib/canvas/canvas-video-frame";
import { imageMetadata } from "@/lib/canvas/canvas-node-factory";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import {
    CHAIN_BOUNDARY,
    findExistingChain,
    planContinueVideoChain,
    planFinalFilmChain,
    resolveContinueStartSec,
    runChainSteps,
    type ChainKind,
    type ChainPlan,
    type ChainProgressEvent,
} from "@/lib/canvas/orchestration-chains";
import { getMediaBlob } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { CanvasNodeContext } from "@/types/canvas-plugin";

type VideoChainKind = Extract<ChainKind, "finalFilm" | "continueVideo">;

type ProgressLine = { stepId: string; title: string; status: "running" | "done" | "skipped" | "failed" | "blocked"; message?: string; configNodeId?: string };

let chainSeq = 0;
const createChainId = (kind: string) => `${kind}-${Date.now()}-${chainSeq++}-${Math.random().toString(36).slice(2, 7)}`;

/**
 * 视频编排链对话框（泳道 B）：生成正片 / 智能续写一键编排。
 * 两步视频编辑不在此对话框（集成去重）：唯一入口是视频节点右键菜单的
 * 「两步视频编辑链…」（泳道 A runner + 弹窗）。
 * 入口在视频节点面上；建节点/连线/派发全走宿主 applyOps（与 Agent/自定义动作
 * 同一执行面），不新增 project 接线。确认前明示能力边界与付费口径；
 * 已有同类链产物不重复派发（定位已有），已有配置无产物则复用配置续跑；
 * 进度逐步显形，失败带原文且可点击定位到失败步配置节点。
 */
export function CanvasVideoChainDialog({
    node,
    pluginContext,
    open,
    onClose,
    getPlayheadSec,
}: {
    node: CanvasNodeData;
    pluginContext: CanvasNodeContext;
    open: boolean;
    onClose: () => void;
    /** 当前播放头秒数（视频节点注入）；不可用时返回 null，界面明示并可手填秒数。 */
    getPlayheadSec?: () => number | null;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [kind, setKind] = useState<VideoChainKind>("finalFilm");
    const [instruction, setInstruction] = useState("");
    const [running, setRunning] = useState(false);
    const [lines, setLines] = useState<ProgressLine[]>([]);
    const [notice, setNotice] = useState("");
    const [continueMode, setContinueMode] = useState<"tail" | "time">("tail");
    const [startAtInput, setStartAtInput] = useState("");
    const [extraRefIds, setExtraRefIds] = useState<ReadonlySet<string>>(new Set());
    const contextRef = useRef(pluginContext);
    contextRef.current = pluginContext;
    const cancelWaitRef = useRef(false);

    const existing = useMemo(
        () => (open ? findExistingChain(kind, node.id, pluginContext.getNodes(), pluginContext.getConnections()) : null),
        // 打开/切换链类型时快照已有链；运行中不重算，避免进度面跳动。
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [open, kind, node.id],
    );
    const existingProducts = existing ? [...existing.productByStep.entries()] : [];
    const extraRefCandidates = useMemo(
        () =>
            open
                ? pluginContext
                      .getNodes()
                      .filter((item) => item.id !== node.id && (item.type === CanvasNodeType.Image || item.type === CanvasNodeType.Video) && (item.metadata?.content || item.metadata?.storageKey))
                : [],
        // 打开时快照候选，避免运行中列表跳动。
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [open, node.id],
    );

    useEffect(() => {
        if (!open) return;
        setLines([]);
        setNotice("");
        cancelWaitRef.current = false;
    }, [open, kind]);

    const kindLabel = (value: VideoChainKind) =>
        t(`canvas.videoChains.kind.${value}`, { defaultValue: value === "finalFilm" ? "生成正片" : "智能续写" });

    /** 截帧并建帧图节点（智能续写：尾帧或任意时间点），失败抛原文。 */
    const captureFrameNode = async (atSec?: number): Promise<string> => {
        const ctx = contextRef.current;
        let source = node.metadata?.content || "";
        let revoke: string | undefined;
        if (node.metadata?.storageKey) {
            const blob = await getMediaBlob(node.metadata.storageKey).catch(() => null);
            if (blob) {
                source = URL.createObjectURL(blob);
                revoke = source;
            }
        }
        try {
            const image = await uploadImage(await captureVideoFrame(source, atSec === undefined ? "last" : "current", atSec ?? 0));
            const size = fitNodeSize(image.width, image.height, 420, 420);
            const frameId = createChainId("chain-frame");
            ctx.applyOps([
                {
                    type: "add_node",
                    id: frameId,
                    nodeType: CanvasNodeType.Image,
                    title:
                        atSec === undefined
                            ? t("canvas.videoChains.tailFrameTitle", { name: node.title, defaultValue: "尾帧（{{name}}）" })
                            : t("canvas.videoChains.frameAtTitle", { name: node.title, seconds: Number(atSec.toFixed(2)), defaultValue: "截帧 {{seconds}}s（{{name}}）" }),
                    position: { x: Math.round(node.position.x + node.width + 96), y: Math.round(node.position.y + node.height + 96) },
                    width: size.width,
                    height: size.height,
                    metadata: { ...imageMetadata(image), chainKind: kind, chainSourceId: node.id, chainStep: "frame", ...(atSec !== undefined ? { chainStartAtSec: atSec } : {}) },
                },
                { type: "connect_nodes", fromNodeId: node.id, toNodeId: frameId },
            ]);
            return frameId;
        } finally {
            if (revoke) URL.revokeObjectURL(revoke);
        }
    };

    /** 派发一步并轮询回读终态：产物出现返回 id，配置报错抛原文，用户停止等待抛明示。 */
    const dispatchStep = async (step: ChainPlan["steps"][number]): Promise<string | undefined> => {
        const ctx = contextRef.current;
        ctx.applyOps([{ type: "run_generation", nodeId: step.configNodeId, mode: step.mode, prompt: step.prompt }]);
        for (;;) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            if (cancelWaitRef.current) throw new Error(t("canvas.videoChains.waitCancelled", { defaultValue: "已停止等待（生成可能仍在后台进行，可在配置节点上查看状态）" }));
            const nodes = contextRef.current.getNodes();
            const connections = contextRef.current.getConnections();
            const config = nodes.find((item) => item.id === step.configNodeId);
            if (config?.metadata?.status === "error") throw new Error(config.metadata.errorDetails || t("canvas.videoChains.stepFailed", { defaultValue: "生成失败（无原文）" }));
            const product = connections
                .filter((conn) => conn.fromNodeId === step.configNodeId)
                .map((conn) => nodes.find((item) => item.id === conn.toNodeId))
                .find((item) => item && (item.metadata?.content || item.metadata?.storageKey));
            if (product) return product.id;
        }
    };

    const run = async (dispatch = true) => {
        if (running) return;
        setRunning(true);
        setLines([]);
        setNotice("");
        cancelWaitRef.current = false;
        try {
            const ctx = contextRef.current;
            const found = findExistingChain(kind, node.id, ctx.getNodes(), ctx.getConnections());
            const titles = { finalFilm: kindLabel("finalFilm"), continueVideo: kindLabel("continueVideo") };
            let plan: ChainPlan;
            if (kind === "finalFilm") {
                plan = planFinalFilmChain(node, { createId: createChainId, instruction, titles });
            } else {
                // 任意时间点起续：秒数先校验（超时长/负数带原文拒绝，不静默钳制）。
                let startAtSec: number | undefined;
                if (continueMode === "time") {
                    const resolved = resolveContinueStartSec(Number(startAtInput), node.metadata?.durationMs ? node.metadata.durationMs / 1000 : null);
                    if (!resolved.ok) throw new Error(resolved.error);
                    startAtSec = resolved.startAtSec;
                }
                const extraReferenceNodeIds = [...extraRefIds];
                if (!found.configByStep.size) {
                    const frameNodeId = await captureFrameNode(startAtSec);
                    plan = planContinueVideoChain(node, { createId: createChainId, instruction, frameNodeId, titles, startAtSec, extraReferenceNodeIds });
                } else {
                    // 已有配置：用占位帧 id 组计划，步配置 id 随后替换为已有配置，不重复建链；
                    // 本次起续点/新参考不改动已有链，界面已有明示（existingCustomIgnored）。
                    plan = planContinueVideoChain(node, { createId: createChainId, instruction, frameNodeId: "existing-frame", titles, startAtSec, extraReferenceNodeIds });
                }
            }
            const reuseExisting = found.configByStep.size > 0;
            const steps = plan.steps.map((step) => {
                const existingConfig = found.configByStep.get(step.stepId);
                return existingConfig ? { ...step, configNodeId: existingConfig.id } : step;
            });
            if (!reuseExisting) {
                ctx.applyOps(plan.ops);
                // 等新节点落进状态再派发，否则生成上下文读不到新建配置与参考连线。
                await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            }
            if (!dispatch) {
                setNotice(
                    reuseExisting
                        ? t("canvas.videoChains.allExisting", { defaultValue: "已有同类链产物，未重复派发；可在画布上查看已有配置与产物" })
                        : t("canvas.videoChains.buildOnlyDone", { defaultValue: "已建链未派发：可在画布上检查配置节点与参考连线，确认后再派发（付费）或在配置节点上手动生成。" }),
                );
                return;
            }
            const outcome = await runChainSteps(steps, {
                dispatch: dispatchStep,
                existingProduct: (step) => found.productByStep.get(step.stepId),
                onProgress: (event: ChainProgressEvent) => {
                    setLines((prev) => {
                        const rest = prev.filter((line) => line.stepId !== event.stepId);
                        const configNodeId = steps.find((step) => step.stepId === event.stepId)?.configNodeId;
                        if (event.type === "step-start") return [...rest, { stepId: event.stepId, title: event.title, status: "running", configNodeId }];
                        if (event.type === "step-done") return [...rest, { stepId: event.stepId, title: event.title, status: "done", configNodeId }];
                        if (event.type === "step-skipped-existing") return [...rest, { stepId: event.stepId, title: event.title, status: "skipped", configNodeId, message: t("canvas.videoChains.skippedExisting", { defaultValue: "已有产物，未重复派发" }) }];
                        return [...rest, { stepId: event.stepId, title: event.title, status: event.type === "step-failed" ? "failed" : "blocked", configNodeId, message: event.message }];
                    });
                },
            });
            if (!outcome.failed.length && !outcome.blocked.length) {
                setNotice(
                    outcome.skippedExisting.length && !outcome.succeeded.length
                        ? t("canvas.videoChains.allExisting", { defaultValue: "已有同类链产物，未重复派发；可在画布上查看已有配置与产物" })
                        : t("canvas.videoChains.done", { defaultValue: "编排链完成，产物已落到画布" }),
                );
            }
        } catch (error) {
            setNotice(error instanceof Error ? error.message : String(error));
        } finally {
            setRunning(false);
        }
    };

    const locate = (nodeId?: string) => {
        if (!nodeId) return;
        pluginContext.applyOps([{ type: "select_nodes", ids: [nodeId] }]);
        onClose();
    };

    return (
        <Modal title={null} open={open} onCancel={onClose} footer={null} width={560} centered destroyOnHidden>
            <div
                className="space-y-4"
                data-canvas-no-zoom
                style={{ color: theme.node.text }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <div>
                    <h2 className="text-lg font-semibold">{t("canvas.videoChains.title", { defaultValue: "视频编排链" })}</h2>
                    <p className="mt-1 text-sm" style={{ color: theme.node.muted }}>
                        {t("canvas.videoChains.description", { name: node.title, defaultValue: "以「{{name}}」为源一键编排，节点与连线自动建好并派发；生成为付费调用，确认后才派发。" })}
                    </p>
                </div>
                <Segmented
                    block
                    value={kind}
                    disabled={running}
                    options={[
                        { value: "finalFilm", label: kindLabel("finalFilm"), icon: <Clapperboard className="size-3.5" /> },
                        { value: "continueVideo", label: kindLabel("continueVideo"), icon: <FastForward className="size-3.5" /> },
                    ]}
                    onChange={(value) => setKind(value as VideoChainKind)}
                />
                <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                    {t(`canvas.videoChains.boundary.${kind}`, { defaultValue: CHAIN_BOUNDARY[kind] })}
                </p>
                {existingProducts.length ? (
                    <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                        {t("canvas.videoChains.existingNotice", { count: existingProducts.length, defaultValue: "已有 {{count}} 步产物，运行时跳过不重复派发。" })}
                    </p>
                ) : null}
                {kind === "continueVideo" ? (
                    <div className="space-y-2">
                        <Segmented
                            block
                            value={continueMode}
                            disabled={running}
                            options={[
                                { value: "tail", label: t("canvas.videoChains.continueFromTail", { defaultValue: "尾帧起续" }) },
                                { value: "time", label: t("canvas.videoChains.continueFromTime", { defaultValue: "任意时间点起续" }) },
                            ]}
                            onChange={(value) => setContinueMode(value as "tail" | "time")}
                        />
                        {continueMode === "time" ? (
                            <div className="flex items-center gap-2">
                                <Input
                                    value={startAtInput}
                                    disabled={running}
                                    inputMode="decimal"
                                    placeholder={t("canvas.videoChains.startAtSec", { defaultValue: "起续时间点（秒）" })}
                                    onChange={(event) => setStartAtInput(event.target.value)}
                                />
                                <Button
                                    disabled={running}
                                    onClick={() => {
                                        const playhead = getPlayheadSec?.();
                                        if (playhead === null || playhead === undefined || !Number.isFinite(playhead)) {
                                            setNotice(t("canvas.videoChains.playheadUnavailable", { defaultValue: "播放头不可用（先在节点上播放/拖动到目标位置），也可直接输入秒数。" }));
                                        } else {
                                            setStartAtInput(String(Math.round(playhead * 100) / 100));
                                            setNotice("");
                                        }
                                    }}
                                >
                                    {t("canvas.videoChains.usePlayhead", { defaultValue: "用当前播放头" })}
                                </Button>
                            </div>
                        ) : null}
                        <div className="text-xs font-medium">{t("canvas.videoChains.extraRefs", { defaultValue: "新增参考图/视频（可选，勾选画布上的节点）" })}</div>
                        {extraRefCandidates.length ? (
                            <div className="max-h-32 space-y-1 overflow-y-auto">
                                {extraRefCandidates.map((candidate) => (
                                    <label key={candidate.id} className="flex items-center gap-2 text-xs">
                                        <input
                                            type="checkbox"
                                            checked={extraRefIds.has(candidate.id)}
                                            disabled={running}
                                            onChange={(event) =>
                                                setExtraRefIds((prev) => {
                                                    const next = new Set(prev);
                                                    if (event.target.checked) next.add(candidate.id);
                                                    else next.delete(candidate.id);
                                                    return next;
                                                })
                                            }
                                        />
                                        <span className="min-w-0 truncate">
                                            {candidate.type === CanvasNodeType.Video ? "[视频]" : "[图片]"} {candidate.title || candidate.id}
                                        </span>
                                    </label>
                                ))}
                            </div>
                        ) : (
                            <p className="text-xs" style={{ color: theme.node.muted }}>
                                {t("canvas.videoChains.extraRefsEmpty", { defaultValue: "画布上暂无可加的图片/视频节点。" })}
                            </p>
                        )}
                        <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                            {t("canvas.videoChains.extraRefsNote", { defaultValue: "加了新参考将切参考模式：截帧为参考 1、不再锁定首帧；不加则首帧锁定续拍。" })}
                        </p>
                        {existing && (continueMode === "time" || extraRefIds.size) ? (
                            <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                                {t("canvas.videoChains.existingCustomIgnored", { defaultValue: "已有续写配置：本次的起续时间点/新参考不会改动已有链；要换起续点请先删除已有续写配置节点。" })}
                            </p>
                        ) : null}
                    </div>
                ) : null}
                <Input.TextArea
                    value={instruction}
                    disabled={running}
                    rows={3}
                    placeholder={t(`canvas.videoChains.instructionPlaceholder.${kind}`, {
                        defaultValue: kind === "finalFilm" ? "补充要求（可选）：如保留台词节奏、提升质感" : "续写方向（可选）：如镜头继续前推、人物转身",
                    })}
                    onChange={(event) => setInstruction(event.target.value)}
                />
                {lines.length ? (
                    <div className="space-y-1.5">
                        {lines.map((line) => (
                            <button
                                key={line.stepId}
                                type="button"
                                className="flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-xs leading-relaxed transition hover:opacity-80"
                                style={{ borderColor: theme.node.stroke, color: line.status === "failed" || line.status === "blocked" ? theme.error.strong : theme.node.text }}
                                title={t("canvas.videoChains.locateHint", { defaultValue: "点击定位到该步配置节点" })}
                                onClick={() => locate(line.configNodeId)}
                            >
                                <span className="shrink-0 font-medium">{line.title}</span>
                                <span className="min-w-0 flex-1 break-words" style={{ color: theme.node.muted }}>
                                    {line.status === "running"
                                        ? t("canvas.videoChains.running", { defaultValue: "生成中…" })
                                        : line.status === "done"
                                          ? t("canvas.videoChains.stepDone", { defaultValue: "完成" })
                                          : line.message || line.status}
                                </span>
                            </button>
                        ))}
                    </div>
                ) : null}
                {notice ? (
                    <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                        {notice}
                    </p>
                ) : null}
                <div className="flex justify-end gap-2">
                    {running ? (
                        <Button onClick={() => (cancelWaitRef.current = true)}>{t("canvas.videoChains.stopWaiting", { defaultValue: "停止等待" })}</Button>
                    ) : (
                        <Button onClick={onClose}>{t("common.cancel")}</Button>
                    )}
                    <Button disabled={running} onClick={() => void run(false)}>
                        {t("canvas.videoChains.buildOnly", { defaultValue: "只建链不派发（预检）" })}
                    </Button>
                    <Button type="primary" loading={running} onClick={() => void run()}>
                        {t("canvas.videoChains.confirm", { defaultValue: "建链并派发（付费生成）" })}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}
