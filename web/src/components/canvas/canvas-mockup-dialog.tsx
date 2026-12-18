import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Modal } from "antd";
import { Shirt } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { CHAIN_BOUNDARY, findExistingChain, mockupReferenceCandidates, planMockupChain, resolveMockupSelection, runChainSteps, type ChainPlan, type ChainProgressEvent } from "@/lib/canvas/orchestration-chains";
import { previewUrlFor } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { CanvasNodeContext } from "@/types/canvas-plugin";

type ProgressLine = { stepId: string; title: string; status: "running" | "done" | "skipped" | "failed" | "blocked"; message?: string; configNodeId?: string };

let chainSeq = 0;
const createChainId = (kind: string) => `${kind}-${Date.now()}-${chainSeq++}-${Math.random().toString(36).slice(2, 7)}`;

/**
 * Mockup 样机双参考面板（续批泳道 A）：设计图（贴图）+ 可选场景/样机底图两张参考，
 * 走 orchestration-chains 的 planMockupChain 建图片编辑配置并派发（与视频编排链同一
 * applyOps 执行面，不新增 project 接线）。入口在图片节点面上，源节点默认作设计图，
 * 两张参考都可改选画布上的图片节点；底图不选则只用设计图+文字描述载体。
 * 边界明示保留：贴图合成预设，无真分割/透视贴图引擎。已有同类链产物不重复派发，
 * 已有配置无产物则复用配置续跑；提示词预填可改，改后以改后文本建链派发。
 */
export function CanvasMockupDialog({ node, pluginContext, open, onClose }: { node: CanvasNodeData; pluginContext: CanvasNodeContext; open: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [designId, setDesignId] = useState(node.id);
    const [sceneId, setSceneId] = useState("");
    const [instruction, setInstruction] = useState("");
    const [prompt, setPrompt] = useState("");
    const [promptDirty, setPromptDirty] = useState(false);
    const [running, setRunning] = useState(false);
    const [lines, setLines] = useState<ProgressLine[]>([]);
    const [notice, setNotice] = useState("");
    const contextRef = useRef(pluginContext);
    contextRef.current = pluginContext;
    const cancelWaitRef = useRef(false);

    // 打开时快照候选，避免运行中列表跳动（与视频编排链同口径）。
    const candidates = useMemo(
        () => (open ? mockupReferenceCandidates(pluginContext.getNodes()) : []),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [open, node.id],
    );
    const selection = resolveMockupSelection(candidates.length ? candidates : [node], designId, sceneId || undefined);
    const existing = useMemo(
        () => (open ? findExistingChain("mockup", designId, pluginContext.getNodes(), pluginContext.getConnections()) : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [open, designId],
    );
    const existingProducts = existing ? [...existing.productByStep.entries()] : [];

    useEffect(() => {
        if (!open) return;
        setDesignId(node.id);
        setSceneId("");
        setInstruction("");
        setPromptDirty(false);
        setLines([]);
        setNotice("");
        cancelWaitRef.current = false;
    }, [open, node.id]);

    // 提示词预填：选择/载体说明变化时按计划重组（用户改过则不覆盖）。
    const plannedPrompt = useMemo(() => {
        const design = candidates.find((item) => item.id === designId) || node;
        return planMockupChain(design, { createId: () => "preview", sceneNodeId: sceneId || undefined, instruction }).steps[0].prompt;
    }, [candidates, designId, instruction, node, sceneId]);
    useEffect(() => {
        if (!promptDirty) setPrompt(plannedPrompt);
    }, [plannedPrompt, promptDirty]);

    /** 派发一步并轮询回读终态：产物出现返回 id，配置报错抛原文，用户停止等待抛明示。 */
    const dispatchStep = async (step: ChainPlan["steps"][number]): Promise<string | undefined> => {
        const ctx = contextRef.current;
        ctx.applyOps([{ type: "run_generation", nodeId: step.configNodeId, mode: step.mode, prompt: step.prompt }]);
        for (;;) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            if (cancelWaitRef.current) throw new Error(t("canvas.mockup.waitCancelled", { defaultValue: "已停止等待（生成可能仍在后台进行，可在配置节点上查看状态）" }));
            const nodes = contextRef.current.getNodes();
            const connections = contextRef.current.getConnections();
            const config = nodes.find((item) => item.id === step.configNodeId);
            if (config?.metadata?.status === "error") throw new Error(config.metadata.errorDetails || t("canvas.mockup.stepFailed", { defaultValue: "生成失败（无原文）" }));
            const product = connections
                .filter((conn) => conn.fromNodeId === step.configNodeId)
                .map((conn) => nodes.find((item) => item.id === conn.toNodeId))
                .find((item) => item && (item.metadata?.content || item.metadata?.storageKey));
            if (product) return product.id;
        }
    };

    const run = async (dispatch = true) => {
        if (running) return;
        const resolved = resolveMockupSelection(contextRef.current.getNodes(), designId, sceneId || undefined);
        if (!resolved.ok) {
            setNotice(resolved.error);
            return;
        }
        setRunning(true);
        setLines([]);
        setNotice("");
        cancelWaitRef.current = false;
        try {
            const ctx = contextRef.current;
            const found = findExistingChain("mockup", resolved.design.id, ctx.getNodes(), ctx.getConnections());
            const title = t("canvas.mockup.title", { defaultValue: "Mockup 样机" });
            const plan = planMockupChain(resolved.design, { createId: createChainId, sceneNodeId: resolved.scene?.id, instruction, titles: { mockup: title } });
            // 用户改过的提示词以改后文本为准：配置节点留痕与派发同文，不出现两份提示词。
            const finalPrompt = prompt.trim() || plan.steps[0].prompt;
            const ops = plan.ops.map((op) => (op.type === "add_node" ? { ...op, metadata: { ...op.metadata, prompt: finalPrompt, composerContent: finalPrompt } } : op));
            const reuseExisting = found.configByStep.size > 0;
            const steps = plan.steps.map((step) => {
                const existingConfig = found.configByStep.get(step.stepId);
                return { ...step, prompt: finalPrompt, configNodeId: existingConfig ? existingConfig.id : step.configNodeId };
            });
            if (!reuseExisting) {
                ctx.applyOps(ops);
                await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            }
            if (!dispatch) {
                setNotice(
                    reuseExisting
                        ? t("canvas.mockup.allExisting", { defaultValue: "已有同类链产物，未重复派发；可在画布上查看已有配置与产物" })
                        : t("canvas.mockup.buildOnlyDone", { defaultValue: "已建链未派发：可在画布上检查配置节点与双参考连线，确认后再派发（付费）或在配置节点上手动生成。" }),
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
                        if (event.type === "step-skipped-existing") return [...rest, { stepId: event.stepId, title: event.title, status: "skipped", configNodeId, message: t("canvas.mockup.skippedExisting", { defaultValue: "已有产物，未重复派发" }) }];
                        return [...rest, { stepId: event.stepId, title: event.title, status: event.type === "step-failed" ? "failed" : "blocked", configNodeId, message: event.message }];
                    });
                },
            });
            if (!outcome.failed.length && !outcome.blocked.length) {
                setNotice(
                    outcome.skippedExisting.length && !outcome.succeeded.length
                        ? t("canvas.mockup.allExisting", { defaultValue: "已有同类链产物，未重复派发；可在画布上查看已有配置与产物" })
                        : t("canvas.mockup.done", { defaultValue: "样机已生成，产物已落到画布" }),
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

    const referencePicker = (slot: "design" | "scene") => {
        const value = slot === "design" ? designId : sceneId;
        const other = slot === "design" ? sceneId : designId;
        const setValue = slot === "design" ? setDesignId : setSceneId;
        return (
            <div className="space-y-1.5">
                <div className="text-xs font-medium">
                    {slot === "design"
                        ? t("canvas.mockup.designRef", { defaultValue: "参考图 1 · 设计图（贴图）" })
                        : t("canvas.mockup.sceneRef", { defaultValue: "参考图 2 · 场景/样机底图（可选）" })}
                </div>
                <div className="max-h-36 space-y-1 overflow-y-auto">
                    {slot === "scene" ? (
                        <label className="flex items-center gap-2 text-xs">
                            <input type="radio" name={`mockup-${slot}`} checked={!value} disabled={running} onChange={() => setValue("")} />
                            <span style={{ color: theme.node.muted }}>{t("canvas.mockup.noScene", { defaultValue: "不选底图，只用文字描述载体" })}</span>
                        </label>
                    ) : null}
                    {candidates.map((candidate) => {
                        const thumb = previewUrlFor(candidate.metadata?.storageKey) || candidate.metadata?.content;
                        const disabled = running || candidate.id === other;
                        return (
                            <label key={candidate.id} className={`flex items-center gap-2 text-xs ${disabled && candidate.id !== value ? "opacity-50" : ""}`}>
                                <input type="radio" name={`mockup-${slot}`} checked={value === candidate.id} disabled={disabled} onChange={() => setValue(candidate.id)} />
                                {thumb ? <img src={thumb} alt="" className="size-8 shrink-0 rounded-md object-cover" draggable={false} /> : null}
                                <span className="min-w-0 truncate">{candidate.title || candidate.id}</span>
                                {candidate.id === other ? (
                                    <span className="shrink-0" style={{ color: theme.node.muted }}>
                                        {t("canvas.mockup.usedByOther", { defaultValue: "已被另一参考占用" })}
                                    </span>
                                ) : null}
                            </label>
                        );
                    })}
                    {!candidates.length ? (
                        <p className="text-xs" style={{ color: theme.node.muted }}>
                            {t("canvas.mockup.noCandidates", { defaultValue: "画布上暂无带内容的图片节点。" })}
                        </p>
                    ) : null}
                </div>
            </div>
        );
    };

    return (
        <Modal title={null} open={open} onCancel={onClose} footer={null} width={620} centered destroyOnHidden>
            <div
                className="space-y-4"
                data-canvas-no-zoom
                style={{ color: theme.node.text }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <div>
                    <h2 className="flex items-center gap-2 text-lg font-semibold">
                        <Shirt className="size-5" />
                        {t("canvas.mockup.title", { defaultValue: "Mockup 样机" })}
                    </h2>
                    <p className="mt-1 text-sm" style={{ color: theme.node.muted }}>
                        {t("canvas.mockup.description", { name: node.title, defaultValue: "把设计图贴合到载体表面出样机图：选设计图（贴图）与场景底图两张参考，节点与连线自动建好；生成为付费调用，确认后才派发。" })}
                    </p>
                </div>
                <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                    {t("canvas.mockup.boundary", { defaultValue: CHAIN_BOUNDARY.mockup })}
                </p>
                {existingProducts.length ? (
                    <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                        {t("canvas.mockup.existingNotice", { count: existingProducts.length, defaultValue: "已有 {{count}} 步产物，运行时跳过不重复派发。" })}
                    </p>
                ) : null}
                {existing && existing.configByStep.size && !existingProducts.length ? (
                    <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                        {t("canvas.mockup.existingConfigNotice", { defaultValue: "已有样机配置节点：将复用该配置派发，本次的参考/提示词选择不会改动已有链；要换参考请先删除已有样机配置节点。" })}
                    </p>
                ) : null}
                <div className="grid gap-4 sm:grid-cols-2">
                    {referencePicker("design")}
                    {referencePicker("scene")}
                </div>
                <Input
                    value={instruction}
                    disabled={running}
                    placeholder={t("canvas.mockup.instructionPlaceholder", { defaultValue: "载体说明（可选）：如贴到包装盒正面、T 恤胸前" })}
                    onChange={(event) => setInstruction(event.target.value)}
                />
                <div className="space-y-1.5">
                    <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                        {t("canvas.mockup.promptLabel", { defaultValue: "提示词（已预填，可改）" })}
                    </div>
                    <Input.TextArea
                        value={prompt}
                        disabled={running}
                        rows={4}
                        onChange={(event) => {
                            setPrompt(event.target.value);
                            setPromptDirty(true);
                        }}
                    />
                </div>
                {!selection.ok ? (
                    <p className="text-xs leading-relaxed" style={{ color: theme.error.strong }}>
                        {selection.error}
                    </p>
                ) : null}
                {lines.length ? (
                    <div className="space-y-1.5">
                        {lines.map((line) => (
                            <button
                                key={line.stepId}
                                type="button"
                                className="flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-xs leading-relaxed transition hover:opacity-80"
                                style={{ borderColor: theme.node.stroke, color: line.status === "failed" || line.status === "blocked" ? theme.error.strong : theme.node.text }}
                                title={t("canvas.mockup.locateHint", { defaultValue: "点击定位到该步配置节点" })}
                                onClick={() => locate(line.configNodeId)}
                            >
                                <span className="shrink-0 font-medium">{line.title}</span>
                                <span className="min-w-0 flex-1 break-words" style={{ color: theme.node.muted }}>
                                    {line.status === "running" ? t("canvas.mockup.running", { defaultValue: "生成中…" }) : line.status === "done" ? t("canvas.mockup.stepDone", { defaultValue: "完成" }) : line.message || line.status}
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
                        <Button onClick={() => (cancelWaitRef.current = true)}>{t("canvas.mockup.stopWaiting", { defaultValue: "停止等待" })}</Button>
                    ) : (
                        <Button onClick={onClose}>{t("common.cancel")}</Button>
                    )}
                    <Button disabled={running || !selection.ok} onClick={() => void run(false)}>
                        {t("canvas.mockup.buildOnly", { defaultValue: "只建链不派发（预检）" })}
                    </Button>
                    <Button type="primary" loading={running} disabled={!selection.ok} onClick={() => void run()}>
                        {t("canvas.mockup.confirm", { defaultValue: "建链并派发（付费生成）" })}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}
