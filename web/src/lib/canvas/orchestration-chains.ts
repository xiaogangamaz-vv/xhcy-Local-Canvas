import type { CanvasAgentOp } from "@/lib/canvas/canvas-agent-ops";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

/**
 * 编排链与概念承接（ComfyReel 对齐收尾泳道 B）：Mockup 样机 / 生成正片 / 智能续写
 * 三条链的纯计划与派发编排。两步视频编辑不在本模块：唯一入口是泳道 A 的
 * video-edit-chain runner + 右键弹窗（集成去重，界面不出现两个两步入口）。
 *
 * 口径（界面必须同口径明示，不冒充原生能力）：
 * - Mockup 样机：图片编辑/参考图链的贴图合成预设，无真分割、无透视贴图引擎，
 *   贴合程度以编辑模型为准。
 * - 生成正片：样片作视频参考高清重生成，走位/运镜/节奏保持程度以视频模型为准，
 *   不是逐帧复刻。
 * - 智能续写：尾帧或任意时间点截帧 → 图生视频的续拍编排，不是上游原生无限
 *   续写/无缝 extend；拼接在时间线里完成，接缝可能可见。续写可加新参考图/视频：
 *   加了参考就切 reference 模式，截帧降为参考图 1、不再锁定首帧（界面明示）。
 *
 * 本模块只做计划（节点/连线 ops）与派发编排（注入式 dispatch/waitProduct，
 * 生产走 applyOps run_generation + 回读节点状态，测试走假端点）；
 * 不发请求、不碰模型。失败逐项带原文、依赖步失败时下游步拦截不派发
 * （拿坏输入继续跑等于白扣费），已有产物步跳过不重复派发。
 */

export type ChainKind = "mockup" | "finalFilm" | "continueVideo";

export const CHAIN_KINDS: readonly ChainKind[] = ["mockup", "finalFilm", "continueVideo"];

/** 每条链的能力边界（模型侧/界面明示共用一份，防文案与实现漂移）。 */
export const CHAIN_BOUNDARY: Record<ChainKind, string> = {
    mockup: "样机是图片编辑模型的贴图合成预设：没有真分割，也没有透视贴图引擎，贴合、光影与褶皱以编辑模型为准。",
    finalFilm: "生成正片是把样片作视频参考高清重生成：走位、运镜与节奏的保持程度以视频模型为准，不是逐帧复刻。",
    continueVideo: "智能续写是截帧（尾帧或任意时间点）后图生视频的续拍编排，不是上游原生无限续写；与原片拼接后接缝可能可见。加新参考时切参考模式，截帧不再锁定首帧。",
};

export type ChainStepPlan = {
    /** 链内稳定步 id（同时写入节点 metadata.chainStep）。 */
    stepId: string;
    title: string;
    /** 该步配置节点 id（计划期预分配，ops 与派发共用）。 */
    configNodeId: string;
    mode: "image" | "video";
    prompt: string;
    /** 依赖的前置步 id；前置失败/被拦截时本步不派发并显形原因。 */
    dependsOn?: string;
};

export type ChainPlan = {
    kind: ChainKind;
    sourceNodeId: string;
    steps: ChainStepPlan[];
    /** 建节点/连线 ops（不含 run_generation；派发由 runChainSteps 注入执行）。 */
    ops: CanvasAgentOp[];
    boundary: string;
};

type ChainBuildOptions = {
    createId: (kind: string) => string;
    /** 用户补充指令（续写方向/正片要求/样机载体说明），可空。 */
    instruction?: string;
    /** 截帧产物节点（续写尾帧图），由调用方先截帧建好再传入。 */
    frameNodeId?: string;
    /** Mockup 场景/载体参考图节点（可选；无则只用设计图 + 文字描述载体）。 */
    sceneNodeId?: string;
    /** 智能续写起续时间点（秒，源视频时间轴）；缺省为尾帧续写。 */
    startAtSec?: number;
    /** 智能续写新增参考节点（图片/视频，可选）：连入配置并切 reference 模式。 */
    extraReferenceNodeIds?: string[];
    titles?: Partial<Record<string, string>>;
};

const CONFIG_W = 340;
const CONFIG_H = 240;

function configOp(id: string, title: string, source: CanvasNodeData, offsetX: number, offsetY: number, metadata: CanvasNodeData["metadata"]): CanvasAgentOp {
    return {
        type: "add_node",
        id,
        nodeType: CanvasNodeType.Config,
        title,
        position: { x: Math.round(source.position.x + source.width + offsetX), y: Math.round(source.position.y + offsetY) },
        width: CONFIG_W,
        height: CONFIG_H,
        metadata,
    };
}

function chainMeta(kind: ChainKind, sourceNodeId: string, stepId: string, prompt: string, extra: CanvasNodeData["metadata"]): CanvasNodeData["metadata"] {
    return { prompt, composerContent: prompt, chainKind: kind, chainSourceId: sourceNodeId, chainStep: stepId, ...extra };
}

const clean = (value?: string) => value?.trim() || "";

/**
 * Mockup 样机链：设计图（源）+ 可选场景图 → 图片配置节点（编辑链贴图合成）。
 * 参考顺序：设计图在前、场景图在后，提示词按此顺序指代。
 */
export function planMockupChain(source: CanvasNodeData, options: ChainBuildOptions): ChainPlan {
    const instruction = clean(options.instruction);
    const carrier = instruction || "把设计图贴合到合适的产品/载体表面（如包装盒、T 恤、手机壳、海报墙）";
    const prompt = options.sceneNodeId
        ? `样机合成：参考图 1 是设计图，参考图 2 是场景/载体图。请${carrier}，设计图按载体表面的透视、曲面与褶皱自然贴合，光影、阴影与环境反光与场景一致，设计图本身的图案、文字与配色保持不变，不要重绘或改字。`
        : `样机合成：请${carrier}，设计图按载体表面的透视、曲面与褶皱自然贴合，呈现真实的产品样机效果，光影与阴影自然；设计图本身的图案、文字与配色保持不变，不要重绘或改字。`;
    const configNodeId = options.createId("mockup-config");
    const title = options.titles?.mockup || "Mockup 样机";
    const ops: CanvasAgentOp[] = [
        configOp(configNodeId, title, source, 96, 0, chainMeta("mockup", source.id, "mockup", prompt, { generationMode: "image", generationType: "edit" })),
        { type: "connect_nodes", fromNodeId: source.id, toNodeId: configNodeId },
    ];
    if (options.sceneNodeId) ops.push({ type: "connect_nodes", fromNodeId: options.sceneNodeId, toNodeId: configNodeId });
    ops.push({ type: "select_nodes", ids: [configNodeId] });
    return { kind: "mockup", sourceNodeId: source.id, steps: [{ stepId: "mockup", title, configNodeId, mode: "image", prompt }], ops, boundary: CHAIN_BOUNDARY.mockup };
}

/**
 * Mockup 面板可选参考图：画布上带内容的图片节点（含源节点本身，
 * 源默认作设计图/贴图，也可改选为场景底图，另一张再选）。
 */
export function mockupReferenceCandidates(nodes: readonly CanvasNodeData[]): CanvasNodeData[] {
    return nodes.filter((node) => node.type === CanvasNodeType.Image && (node.metadata?.content || node.metadata?.storageKey));
}

export type MockupSelection = { ok: true; design: CanvasNodeData; scene?: CanvasNodeData } | { ok: false; error: string };

/**
 * Mockup 双参考选择校验（纯函数）：设计图（贴图）必填，场景/样机底图可选；
 * 两张不能是同一节点（同一张图既当贴图又当底图没有意义，带原文拒绝不静默降级），
 * 选中的节点必须仍在画布上且是带内容的图片节点。
 */
export function resolveMockupSelection(nodes: readonly CanvasNodeData[], designNodeId: string, sceneNodeId?: string): MockupSelection {
    const candidates = new Map(mockupReferenceCandidates(nodes).map((node) => [node.id, node]));
    const design = candidates.get(designNodeId);
    if (!design) return { ok: false, error: "设计图（贴图）未选择或已不在画布上，请重新选择一张带内容的图片节点" };
    if (!sceneNodeId) return { ok: true, design };
    if (sceneNodeId === designNodeId) return { ok: false, error: "设计图与场景底图不能是同一张图：换一张底图，或清空底图只用文字描述载体" };
    const scene = candidates.get(sceneNodeId);
    if (!scene) return { ok: false, error: "场景底图已不在画布上，请重新选择或清空底图" };
    return { ok: true, design, scene };
}

/** 生成正片链：样片视频作参考 → 视频配置（reference 模式）高清重生成。 */
export function planFinalFilmChain(source: CanvasNodeData, options: ChainBuildOptions): ChainPlan {
    const instruction = clean(options.instruction);
    const prompt = `生成正片：以参考视频为样片高清重生成同一支片子，尽量保持原片的主体走位、镜头运动、动作节奏与构图，提升画面清晰度、质感与光影层次，不要改变剧情与主体身份。${instruction ? `补充要求：${instruction}。` : ""}`;
    const configNodeId = options.createId("final-film-config");
    const title = options.titles?.finalFilm || "生成正片";
    const ops: CanvasAgentOp[] = [
        configOp(configNodeId, title, source, 96, 0, chainMeta("finalFilm", source.id, "finalFilm", prompt, { generationMode: "video", videoMode: "reference" })),
        { type: "connect_nodes", fromNodeId: source.id, toNodeId: configNodeId },
        { type: "select_nodes", ids: [configNodeId] },
    ];
    return { kind: "finalFilm", sourceNodeId: source.id, steps: [{ stepId: "finalFilm", title, configNodeId, mode: "video", prompt }], ops, boundary: CHAIN_BOUNDARY.finalFilm };
}

/**
 * 智能续写链：截帧图节点（调用方截帧建好，尾帧或任意时间点）→ 视频配置。
 * 无新参考时 frames 模式截帧作首帧锁定；加了新参考图/视频则切 reference 模式
 * （参考顺序：截帧为参考 1、新参考依次在后），截帧不再锁定首帧——提示词与
 * 边界文案同口径明示，不冒充首帧锁定。原视频本身不连入配置。
 */
export function planContinueVideoChain(source: CanvasNodeData, options: ChainBuildOptions & { frameNodeId: string }): ChainPlan {
    const instruction = clean(options.instruction);
    const extraRefs = [...new Set((options.extraReferenceNodeIds || []).filter((id) => id && id !== options.frameNodeId && id !== source.id))];
    const startAt = typeof options.startAtSec === "number" && Number.isFinite(options.startAtSec) && options.startAtSec >= 0 ? options.startAtSec : undefined;
    const startLabel = startAt !== undefined ? `源视频 ${Number(startAt.toFixed(2))} 秒处截帧` : "源视频尾帧";
    const prompt = extraRefs.length
        ? `智能续写：参考 1 是${startLabel}，其后 ${extraRefs.length} 个是新增参考（图/视频）。以参考 1 的画面为续拍起点，人物身份、服装、场景、光线与镜头语言保持连贯，新增参考的主体/场景按提示融入，不要跳切。注意参考模式下截帧不锁定首帧，起幅以模型为准。${instruction ? `续写方向：${instruction}。` : ""}`
        : `智能续写：以首帧图（${startLabel}）为起点续拍下一段，人物身份、服装、场景、光线与镜头语言与首帧保持连贯，动作从首帧姿态自然延续，不要跳切或换场景。${instruction ? `续写方向：${instruction}。` : ""}`;
    const configNodeId = options.createId("continue-config");
    const title = options.titles?.continueVideo || "智能续写";
    const ops: CanvasAgentOp[] = [
        configOp(
            configNodeId,
            title,
            source,
            96,
            0,
            chainMeta("continueVideo", source.id, "continueVideo", prompt, {
                generationMode: "video",
                videoMode: extraRefs.length ? "reference" : "frames",
                ...(startAt !== undefined ? { chainStartAtSec: Number(startAt.toFixed(3)) } : {}),
            }),
        ),
        { type: "connect_nodes", fromNodeId: options.frameNodeId, toNodeId: configNodeId },
        ...extraRefs.map((id): CanvasAgentOp => ({ type: "connect_nodes", fromNodeId: id, toNodeId: configNodeId })),
        { type: "select_nodes", ids: [configNodeId] },
    ];
    return { kind: "continueVideo", sourceNodeId: source.id, steps: [{ stepId: "continueVideo", title, configNodeId, mode: "video", prompt }], ops, boundary: CHAIN_BOUNDARY.continueVideo };
}

/**
 * 任意时间点起续的秒数校验（纯函数）：输入须为有限非负数；源时长已知时
 * 必须 < 时长（恰在结尾无帧可截，用尾帧模式）。失败带原文原因，不静默钳制。
 */
export function resolveContinueStartSec(input: number, durationSec?: number | null): { ok: true; startAtSec: number } | { ok: false; error: string } {
    if (!Number.isFinite(input) || input < 0) return { ok: false, error: `起续时间点不合法：${String(input)}（填非负秒数，如 3.5）` };
    if (durationSec !== undefined && durationSec !== null && Number.isFinite(durationSec) && durationSec > 0 && input >= durationSec) {
        return { ok: false, error: `起续时间点 ${input} 秒已达到或超过源视频时长 ${Number(durationSec.toFixed(2))} 秒，无帧可截；改小秒数或用尾帧续写` };
    }
    return { ok: true, startAtSec: Math.round(input * 1000) / 1000 };
}

export type ExistingChain = {
    /** 已有链配置节点（按步 id 索引）。 */
    configByStep: Map<string, CanvasNodeData>;
    /** 已有成功产物节点 id（按步 id 索引）：配置下游带媒体内容的节点。 */
    productByStep: Map<string, string>;
};

/**
 * 定位某源节点已建的同类链（防重复建链/重复派发）：
 * 配置节点按 metadata.chainKind+chainSourceId+chainStep 认领；
 * 产物 = 配置下游带 content/storageKey 的节点（与编排派发回读口径一致）。
 */
export function findExistingChain(kind: ChainKind, sourceNodeId: string, nodes: readonly CanvasNodeData[], connections: readonly CanvasConnection[]): ExistingChain {
    const configByStep = new Map<string, CanvasNodeData>();
    for (const node of nodes) {
        if (node.metadata?.chainKind === kind && node.metadata?.chainSourceId === sourceNodeId && node.metadata?.chainStep) {
            if (!configByStep.has(node.metadata.chainStep)) configByStep.set(node.metadata.chainStep, node);
        }
    }
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const productByStep = new Map<string, string>();
    for (const [stepId, config] of configByStep) {
        for (const conn of connections) {
            if (conn.fromNodeId !== config.id) continue;
            const product = nodeById.get(conn.toNodeId);
            if (product && (product.metadata?.content || product.metadata?.storageKey)) {
                productByStep.set(stepId, product.id);
                break;
            }
        }
    }
    return { configByStep, productByStep };
}

export type ChainProgressEvent =
    | { type: "step-start"; stepId: string; title: string; index: number; total: number }
    | { type: "step-done"; stepId: string; title: string; productNodeId?: string }
    | { type: "step-skipped-existing"; stepId: string; title: string; productNodeId: string }
    | { type: "step-failed"; stepId: string; title: string; message: string }
    | { type: "step-blocked"; stepId: string; title: string; message: string };

export type ChainRunOutcome = {
    succeeded: Array<{ stepId: string; productNodeId?: string }>;
    skippedExisting: Array<{ stepId: string; productNodeId: string }>;
    failed: Array<{ stepId: string; title: string; message: string }>;
    blocked: Array<{ stepId: string; title: string; message: string }>;
};

export type ChainRunnerDeps = {
    /** 派发一步生成并等到终态：成功返回产物节点 id（可空），失败抛原文。 */
    dispatch: (step: ChainStepPlan) => Promise<string | undefined>;
    /** 该步已有成功产物时返回产物 id（跳过派发，不重复扣费）。 */
    existingProduct?: (step: ChainStepPlan) => string | undefined;
    /** 依赖步产物就绪后的补线/回绑回调。 */
    onStepProduct?: (step: ChainStepPlan, productNodeId: string) => void | Promise<void>;
    onProgress?: (event: ChainProgressEvent) => void;
};

/**
 * 顺序执行链步（链步之间有依赖或共享上下文，串行最稳）：
 * - 已有产物步跳过并显形，不重复派发；
 * - 某步失败带原文记录，后续无依赖步继续（逐项失败不连坐），
 *   依赖失败步的下游步拦截不派发并说明依赖哪步失败；
 * - 进度事件逐步发出，调用方据此渲染进度与失败定位。
 */
export async function runChainSteps(steps: readonly ChainStepPlan[], deps: ChainRunnerDeps): Promise<ChainRunOutcome> {
    const outcome: ChainRunOutcome = { succeeded: [], skippedExisting: [], failed: [], blocked: [] };
    const failedStepIds = new Set<string>();
    const blockedStepIds = new Set<string>();
    for (let index = 0; index < steps.length; index += 1) {
        const step = steps[index];
        const existing = deps.existingProduct?.(step);
        if (existing) {
            outcome.skippedExisting.push({ stepId: step.stepId, productNodeId: existing });
            deps.onProgress?.({ type: "step-skipped-existing", stepId: step.stepId, title: step.title, productNodeId: existing });
            await deps.onStepProduct?.(step, existing);
            continue;
        }
        if (step.dependsOn && (failedStepIds.has(step.dependsOn) || blockedStepIds.has(step.dependsOn))) {
            const dep = steps.find((item) => item.stepId === step.dependsOn);
            const message = `依赖的「${dep?.title || step.dependsOn}」未成功，本步未派发`;
            outcome.blocked.push({ stepId: step.stepId, title: step.title, message });
            blockedStepIds.add(step.stepId);
            deps.onProgress?.({ type: "step-blocked", stepId: step.stepId, title: step.title, message });
            continue;
        }
        deps.onProgress?.({ type: "step-start", stepId: step.stepId, title: step.title, index, total: steps.length });
        try {
            const productNodeId = await deps.dispatch(step);
            outcome.succeeded.push({ stepId: step.stepId, productNodeId });
            deps.onProgress?.({ type: "step-done", stepId: step.stepId, title: step.title, productNodeId });
            if (productNodeId) await deps.onStepProduct?.(step, productNodeId);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            outcome.failed.push({ stepId: step.stepId, title: step.title, message });
            failedStepIds.add(step.stepId);
            deps.onProgress?.({ type: "step-failed", stepId: step.stepId, title: step.title, message });
        }
    }
    return outcome;
}
