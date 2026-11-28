import type { CanvasAgentOp, CanvasNodeContext } from "../../sdk/src/types";
import {
    buildViewImageUrl,
    executeComfyPrompt,
    uploadDataUrlToComfy,
    type ComfyExecutionEvent,
} from "./comfyui-client";
import {
    buildBatchShotsPromptGraph,
    buildPlanningPromptGraph,
    buildQcPromptGraph,
    buildReviewOnlyPromptGraph,
    extractSaveImageOutput,
    extractShowTextOutput,
} from "./workflow-builder";
import { generatePlanWithCanvas, generateShotImageWithCanvas, sizeForRatio } from "./engine";
import {
    buildCombinedPrompts,
    buildPlanOnlyPrompts,
    buildPlanningTask,
    evaluateQuality,
    extractPlanJson,
    formatReview,
    isBlocking,
    parseCombined,
    validatePlan,
    type DriverInfo,
    type QualityReport,
} from "./local-skill";
import type {
    EcommercePlan,
    ProductBriefData,
    ReviewProblem,
    ShotCardMetadata,
    ShotSpec,
} from "./types";

export type PlanRunResult = {
    reviewText: string;
    rawPlanJson: string;
    plan: EcommercePlan | null;
    problems: ReviewProblem[];
    ok: boolean;
    driver?: DriverInfo | null;
    quality?: QualityReport | null;
    uploadedProductImageName?: string;
};

export type ShotOutcome = {
    slotIndex: number;
    ok: boolean;
    viewUrl?: string;
    filename?: string;
    error?: string;
};

function parsePlan(text: string, fallback?: string): EcommercePlan | null {
    for (const raw of [text, fallback]) {
        if (!raw || !raw.trim()) continue;
        try {
            const parsed = JSON.parse(raw) as EcommercePlan;
            if (parsed && Array.isArray(parsed.shots)) return parsed;
        } catch {
            // try the next candidate
        }
    }
    return null;
}

function parseProblems(text: string): ReviewProblem[] {
    try {
        const parsed = JSON.parse(text);
        return Array.isArray(parsed) ? (parsed as ReviewProblem[]) : [];
    } catch {
        return [];
    }
}

function collectPlanResult(outputs: Record<string, Record<string, unknown>>, fallbackJson?: string): PlanRunResult {
    const reviewText = extractShowTextOutput(outputs, "10");
    const planJson = extractShowTextOutput(outputs, "11");
    const problems = parseProblems(extractShowTextOutput(outputs, "12"));
    const ok = extractShowTextOutput(outputs, "13").trim().toLowerCase() === "true";
    return {
        reviewText,
        rawPlanJson: planJson || fallbackJson || "",
        plan: parsePlan(planJson, fallbackJson),
        problems,
        ok,
    };
}

/** 只跑方案（1 次对话费用），不提交任何生图。
 *  engine=canvas 时用画布自己的文本模型 + 本地校验，完全不碰 ComfyUI；engine=comfy 时走技能包节点。 */
export async function runPlanFromBrief(params: {
    ctx?: CanvasNodeContext;
    comfyUrl: string;
    brief: ProductBriefData;
    apiKey?: string;
    onEvent?: (evt: ComfyExecutionEvent) => void;
}): Promise<PlanRunResult> {
    const { ctx, comfyUrl, brief, apiKey, onEvent } = params;

    if (brief.engine !== "comfy" && ctx) {
        const task = buildPlanningTask(brief);
        // 一次对话同时产出「成交驱动力 + 方案」（技能 Step 2 + Step 4）
        const prompts = buildCombinedPrompts(brief, task, brief.driver);
        onEvent?.({ type: "status", message: "正在判断成交驱动力并生成方案（1 次对话）...", progress: 10 });
        const text = await generatePlanWithCanvas(ctx, {
            system: prompts.system,
            user: prompts.user,
            model: brief.canvasTextModel,
        });
        const combined = parseCombined(text);
        let driver = combined.driver;
        let plan = combined.plan;

        // 二合一偶尔只回了驱动力：用驱动力再补一次方案（多一次对话，但比没有方案好）
        if (!plan) {
            onEvent?.({ type: "status", message: "补跑方案（模型只回了驱动力）...", progress: 40 });
            const retry = buildPlanOnlyPrompts(brief, task, driver);
            const text2 = await generatePlanWithCanvas(ctx, { system: retry.system, user: retry.user, model: brief.canvasTextModel });
            plan = extractPlanJson(text2);
        }

        const problems = validatePlan(plan, task);
        const quality = evaluateQuality(plan, task, driver);
        const blocking = problems.filter(isBlocking);
        return {
            reviewText: formatReview(plan, problems),
            rawPlanJson: plan ? JSON.stringify(plan, null, 2) : text,
            plan,
            problems,
            ok: Boolean(plan) && blocking.length === 0 && quality.pass,
            driver,
            quality,
        };
    }

    let uploaded: string | undefined;
    if (brief.productImageDataUrl) {
        uploaded = await uploadDataUrlToComfy(comfyUrl, brief.productImageDataUrl, brief.productImageName || "product_ref.png");
    }
    const graph = buildPlanningPromptGraph(brief, uploaded, apiKey);
    const res = await executeComfyPrompt(comfyUrl, graph, onEvent);
    return { ...collectPlanResult(res.outputs), uploadedProductImageName: uploaded };
}

/** 只校验/确认一段已存在的方案 JSON，不调用模型、不联网。 */
export async function reviewPlanJson(params: {
    comfyUrl: string;
    planJson: string;
    brief?: ProductBriefData;
    onEvent?: (evt: ComfyExecutionEvent) => void;
}): Promise<PlanRunResult> {
    const { planJson, brief, onEvent } = params;
    if (brief?.engine !== "comfy") {
        onEvent?.({ type: "status", message: "正在本地校验方案 JSON...", progress: 20 });
        const plan = extractPlanJson(planJson);
        const task = brief ? buildPlanningTask(brief) : undefined;
        const problems = validatePlan(plan, task);
        const quality = evaluateQuality(plan, task, null);
        const blocking = problems.filter(isBlocking);
        return {
            reviewText: formatReview(plan, problems),
            rawPlanJson: plan ? JSON.stringify(plan, null, 2) : planJson,
            plan,
            problems,
            ok: Boolean(plan) && blocking.length === 0,
            quality,
        };
    }
    const graph = buildReviewOnlyPromptGraph(planJson);
    const res = await executeComfyPrompt(params.comfyUrl, graph, onEvent);
    return collectPlanResult(res.outputs, planJson);
}

/** 依据方案，在总控节点右侧排布单张图；已存在同序号的单张图则原地更新。传 onlySlotIndex 时只建/更新那一张，其余单张图不动。 */
export function buildShotCardOps(params: {
    planNodeId: string;
    planNodePosition: { x: number; y: number };
    planNodeWidth: number;
    plan: EcommercePlan;
    rawPlanJson: string;
    brief: ProductBriefData;
    existingByIndex?: Map<number, string>;
    onlySlotIndex?: number;
}): { ops: CanvasAgentOp[]; cardIdBySlot: Record<number, string> } {
    const { planNodeId, planNodePosition, planNodeWidth, plan, rawPlanJson, brief, existingByIndex, onlySlotIndex } = params;
    const ops: CanvasAgentOp[] = [];
    const cardIdBySlot: Record<number, string> = {};
    const cardW = 340;
    const cardH = 480;
    const gapX = 30;
    const gapY = 30;
    const cols = 4;
    const startX = planNodePosition.x + planNodeWidth + 60;
    const startY = planNodePosition.y;

    plan.shots.forEach((shot, i) => {
        const slotIndex = i + 1;
        if (onlySlotIndex && slotIndex !== onlySlotIndex) return;
        const col = i % cols;
        const row = Math.floor(i / cols);
        const cardMeta: ShotCardMetadata = {
            slotIndex,
            engine: brief.engine,
            comfyUrl: brief.comfyUrl,
            imageModel: brief.imageModel,
            canvasImageModel: brief.canvasImageModel,
            aspectRatio: brief.aspectRatio,
            resolution: brief.resolution,
            chatModel: brief.chatModel,
            productImageName: brief.productImageName,
            productImageDataUrl: brief.productImageDataUrl,
            styleLock: plan.style_lock,
            shot,
            planJson: rawPlanJson,
            status: "idle",
        };
        const existingId = existingByIndex?.get(slotIndex);
        const cardId = existingId || `ecom-shot-${planNodeId}-${slotIndex}`;
        cardIdBySlot[slotIndex] = cardId;
        if (existingId) {
            ops.push({ type: "update_node", id: existingId, metadata: cardMeta as unknown as Record<string, unknown> });
            return;
        }
        ops.push(
            {
                type: "add_node",
                id: cardId,
                nodeType: "ecommerce:shot-card",
                title: `${String(slotIndex).padStart(2, "0")} · ${shot.role || "shot"}`,
                x: startX + col * (cardW + gapX),
                y: startY + row * (cardH + gapY),
                width: cardW,
                height: cardH,
                metadata: cardMeta as unknown as Record<string, unknown>,
            },
            {
                type: "connect_nodes",
                fromNodeId: planNodeId,
                toNodeId: cardId,
            },
        );
    });

    return { ops, cardIdBySlot };
}

/**
 * 单张出图（1 次生图费用）。返回该张的结果，调用方负责写回单张图。
 * 单张模式是硬约束：一次只允许生成 1 张，避免批量出图浪费算力；
 * 任何调用方传多张都会直接报错，不会提交任何生图请求。
 */
export async function runShots(params: {
    ctx?: CanvasNodeContext;
    comfyUrl: string;
    brief: ProductBriefData;
    planJson: string;
    slots: number[];
    apiKey?: string;
    shotBySlot?: Record<number, ShotSpec | undefined>;
    onEvent?: (evt: ComfyExecutionEvent) => void;
}): Promise<{ outcomes: ShotOutcome[]; uploadedProductImageName?: string }> {
    const { ctx, comfyUrl, brief, planJson, slots, apiKey, shotBySlot, onEvent } = params;
    if (slots.length !== 1) {
        throw new Error(`单张模式：一次只能生成 1 张图（本次请求了 ${slots.length} 张，已全部拦截，未提交任何生图）。请逐张确认提示词后单张生成。`);
    }

    // 画布直连：只生成选中的这一张，不需要 ComfyUI
    if (brief.engine !== "comfy" && ctx) {
        const outcomes: ShotOutcome[] = [];
        let index = 0;
        for (const slotIndex of slots) {
            index += 1;
            const shot = shotBySlot?.[slotIndex];
            if (!shot) {
                outcomes.push({ slotIndex, ok: false, error: "缺少该张的每张图数据" });
                continue;
            }
            onEvent?.({ type: "progress", message: `画布直连：正在生成第 ${slotIndex} 张（${index}/${slots.length}）…`, progress: Math.round((index / slots.length) * 100) });
            try {
                const dataUrl = await generateShotImageWithCanvas(ctx, {
                    prompt: [shot.image_prompt, shot.style_extra].filter(Boolean).join("\n"),
                    negativePrompt: shot.negative_prompt,
                    referenceDataUrl: shot.customRefDataUrl || brief.productImageDataUrl,
                    size: sizeForRatio(brief.aspectRatio),
                    model: brief.canvasImageModel,
                });
                outcomes.push({
                    slotIndex,
                    ok: true,
                    viewUrl: dataUrl,
                    filename: `canvas_shot_${String(slotIndex).padStart(2, "0")}.png`,
                });
            } catch (error) {
                outcomes.push({ slotIndex, ok: false, error: error instanceof Error ? error.message : String(error) });
            }
        }
        return { outcomes };
    }

    let refName = brief.productImageName;
    if (!refName && brief.productImageDataUrl) {
        refName = await uploadDataUrlToComfy(comfyUrl, brief.productImageDataUrl, "product_ref.png");
    }
    if (!refName) throw new Error("缺少商品参考图，请先在「商品信息」节点上传商品图。");
    const baseRef: string = refName;

    const slotsPayload = await Promise.all(
        slots.map(async (slotIndex) => {
            const shot = shotBySlot?.[slotIndex];
            let slotRef = baseRef;
            if (shot?.customRefName) {
                slotRef = shot.customRefName;
            } else if (shot?.customRefDataUrl) {
                slotRef = await uploadDataUrlToComfy(comfyUrl, shot.customRefDataUrl, `shot_${slotIndex}_ref.png`);
            }
            return { slotIndex, referenceImageFilename: slotRef };
        }),
    );

    const { graph, saveNodeIdsBySlot } = buildBatchShotsPromptGraph({
        editedPlanJson: planJson,
        slots: slotsPayload,
        imageModel: brief.imageModel,
        aspectRatio: brief.aspectRatio,
        resolution: brief.resolution,
        apiKey,
    });

    const res = await executeComfyPrompt(comfyUrl, graph, onEvent);
    const outcomes: ShotOutcome[] = slots.map((slotIndex) => {
        const imgOut = extractSaveImageOutput(res.outputs, saveNodeIdsBySlot[slotIndex]);
        if (!imgOut) return { slotIndex, ok: false, error: "ComfyUI 未返回该张图片" };
        return {
            slotIndex,
            ok: true,
            filename: imgOut.filename,
            viewUrl: buildViewImageUrl(comfyUrl, imgOut.filename, imgOut.subfolder, imgOut.type),
        };
    });

    return { outcomes, uploadedProductImageName: brief.productImageName ? undefined : baseRef };
}

/** 把出图结果写回单张图节点（合并到原 shot 上，保留用户改过的文案/提示词）。 */
export function buildShotResultOps(params: {
    cardIdBySlot: Record<number, string>;
    shotBySlot: Record<number, ShotSpec | undefined>;
    outcomes: ShotOutcome[];
}): CanvasAgentOp[] {
    const ops: CanvasAgentOp[] = [];
    for (const outcome of params.outcomes) {
        const cardId = params.cardIdBySlot[outcome.slotIndex];
        if (!cardId) continue;
        const prev = params.shotBySlot[outcome.slotIndex];
        const base: ShotSpec = prev || {
            id: `shot_${outcome.slotIndex}`,
            role: "shot",
            task: "",
            composition: "",
            copy: { title: "", supports: [], tag: "" },
            text_render: "no_added_text",
            image_prompt: "",
            negative_prompt: "",
        };
        ops.push({
            type: "update_node",
            id: cardId,
            metadata: {
                status: outcome.ok ? "done" : "error",
                statusMessage: outcome.ok ? "生成完成" : outcome.error || "生成失败",
                shot: outcome.ok
                    ? {
                          ...base,
                          generatedImageUrl: outcome.viewUrl,
                          generatedFilename: outcome.filename,
                          lastUpdatedAt: new Date().toLocaleTimeString(),
                      }
                    : base,
            } as unknown as Record<string, unknown>,
        });
    }
    return ops;
}

/** 从画布上下文里找出某类下游插件节点（用于单张图序号 → 节点 id 的映射）。 */
export function indexDownstreamBySlot(ctx: CanvasNodeContext, type: string): Map<number, string> {
    const map = new Map<number, string>();
    for (const node of ctx.getDownstream()) {
        if (node.type !== type) continue;
        const slot = (node.metadata as Partial<ShotCardMetadata> | undefined)?.slotIndex;
        if (typeof slot === "number") map.set(slot, node.id);
    }
    return map;
}

export function shotMapBySlot(ctx: CanvasNodeContext, type: string): Record<number, ShotSpec | undefined> {
    const map: Record<number, ShotSpec | undefined> = {};
    for (const node of ctx.getDownstream()) {
        if (node.type !== type) continue;
        const meta = node.metadata as Partial<ShotCardMetadata> | undefined;
        if (typeof meta?.slotIndex === "number") map[meta.slotIndex] = meta.shot;
    }
    return map;
}

export type QcResult = {
    verdict: "pass" | "warn" | "fail";
    summary: string;
    issues: string[];
    raw: string;
};

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("读取生成图失败"));
        reader.readAsDataURL(blob);
    });
}

// 把已生成的图片拉回来、重新上传到 ComfyUI input 目录，再交给对话模型看图。
// 注意：ComfyUI 的 LoadImage 只读 input 目录，输出图必须先回传。
function parseQcText(text: string): QcResult {
    const raw = text || "";
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
        try {
            const obj = JSON.parse(raw.slice(start, end + 1)) as { verdict?: string; summary?: string; issues?: unknown };
            const verdictRaw = String(obj.verdict || "").toLowerCase();
            const verdict: QcResult["verdict"] = verdictRaw === "fail" ? "fail" : verdictRaw === "pass" ? "pass" : "warn";
            const issues = Array.isArray(obj.issues) ? obj.issues.map((i) => String(i)).filter(Boolean) : [];
            return { verdict, summary: String(obj.summary || ""), issues, raw };
        } catch {
            // fall through
        }
    }
    return { verdict: "warn", summary: text.slice(0, 200) || "成图检查未返回可用结论", issues: [], raw };
}

/** 自动成图检查：1 次对话，不重新生图。 */
export async function runQc(params: {
    comfyUrl: string;
    imageUrl: string;
    shot: ShotSpec;
    platform: string;
    isHero: boolean;
    chatModel?: string;
    apiKey?: string;
    onEvent?: (evt: ComfyExecutionEvent) => void;
}): Promise<QcResult> {
    const { comfyUrl, imageUrl, shot, platform, isHero, chatModel, apiKey, onEvent } = params;
    const res = await fetch(imageUrl, { cache: "no-store" });
    if (!res.ok) throw new Error(`取回生成图失败 (${res.status})`);
    const dataUrl = await blobToDataUrl(await res.blob());
    const filename = await uploadDataUrlToComfy(comfyUrl, dataUrl, `qc_${Date.now()}.png`);

    const graph = buildQcPromptGraph({
        imageFilename: filename,
        shotRole: shot.role || "未命名镜头",
        shotTask: shot.task || "",
        composition: shot.composition || "",
        copyTitle: shot.copy?.title || "",
        platform,
        isHero,
        chatModel,
        apiKey,
    });
    const result = await executeComfyPrompt(comfyUrl, graph, onEvent);
    return parseQcText(extractShowTextOutput(result.outputs, "3"));
}
