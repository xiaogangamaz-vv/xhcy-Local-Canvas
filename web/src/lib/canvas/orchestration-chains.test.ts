// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { CHAIN_KINDS, findExistingChain, mockupReferenceCandidates, planContinueVideoChain, planFinalFilmChain, planMockupChain, resolveContinueStartSec, resolveMockupSelection, runChainSteps, type ChainProgressEvent, type ChainStepPlan } from "./orchestration-chains";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

const video = (id = "v1"): CanvasNodeData => ({ id, type: CanvasNodeType.Video, title: "样片", position: { x: 0, y: 0 }, width: 420, height: 300, metadata: { content: "blob:v", storageKey: "k1" } });
const image = (id = "img1"): CanvasNodeData => ({ id, type: CanvasNodeType.Image, title: "设计图", position: { x: 0, y: 0 }, width: 300, height: 300, metadata: { content: "data:image/png;base64,AA" } });
let seq = 0;
const createId = (kind: string) => `${kind}-${seq++}`;

/** Bun 雷区：异步断言用 track() 观察者，不用 expect(p).rejects。 */
function track<T>(promise: Promise<T>) {
    const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
    void promise.then(
        (value) => {
            state.settled = true;
            state.value = value;
        },
        (error) => {
            state.settled = true;
            state.error = error;
        },
    );
    return state;
}

/** 通用两步依赖步序（runner 覆盖用；两步视频编辑本体在 video-edit-chain，编排链不再提供该档）。 */
const dependentSteps = (): ChainStepPlan[] => [
    { stepId: "editFrame", title: "改一帧", configNodeId: "cfg-frame", mode: "image", prompt: "改帧" },
    { stepId: "applySegment", title: "应用整段", configNodeId: "cfg-apply", mode: "video", prompt: "应用", dependsOn: "editFrame" },
];

describe("编排链计划", () => {
    test("Mockup：设计图+场景图双参考连线、编辑链配置、边界明示无真分割", () => {
        const plan = planMockupChain(image(), { createId, sceneNodeId: "scene1", instruction: "贴到包装盒正面" });
        expect(plan.boundary).toContain("没有真分割");
        expect(plan.steps[0].mode).toBe("image");
        expect(plan.steps[0].prompt).toContain("参考图 1 是设计图");
        expect(plan.steps[0].prompt).toContain("贴到包装盒正面");
        const connects = plan.ops.filter((op) => op.type === "connect_nodes");
        expect(connects.map((op) => (op.type === "connect_nodes" ? op.fromNodeId : ""))).toEqual(["img1", "scene1"]);
        const add = plan.ops.find((op) => op.type === "add_node");
        expect(add?.type === "add_node" && add.metadata?.chainKind).toBe("mockup");
        expect(add?.type === "add_node" && add.metadata?.generationType).toBe("edit");
    });

    test("Mockup 双参考选择：候选只含带内容图片节点，同图双选/缺设计图带原文拒绝", () => {
        const empty: CanvasNodeData = { id: "empty", type: CanvasNodeType.Image, title: "空图", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: {} };
        const nodes = [image("design"), image("scene"), video("v"), empty];
        expect(mockupReferenceCandidates(nodes).map((node) => node.id)).toEqual(["design", "scene"]);

        const both = resolveMockupSelection(nodes, "design", "scene");
        expect(both.ok && both.design.id).toBe("design");
        expect(both.ok && both.scene?.id).toBe("scene");
        const single = resolveMockupSelection(nodes, "design");
        expect(single.ok && single.scene).toBeUndefined();

        const same = resolveMockupSelection(nodes, "design", "design");
        expect(same.ok).toBe(false);
        if (!same.ok) expect(same.error).toContain("不能是同一张图");
        const gone = resolveMockupSelection(nodes, "missing-node", "scene");
        expect(gone.ok).toBe(false);
        const sceneGone = resolveMockupSelection(nodes, "design", "empty");
        expect(sceneGone.ok).toBe(false);
    });

    test("生成正片：样片作视频参考、reference 模式、边界明示非逐帧复刻", () => {
        const plan = planFinalFilmChain(video(), { createId, instruction: "保留台词节奏" });
        expect(plan.boundary).toContain("不是逐帧复刻");
        expect(plan.steps[0].mode).toBe("video");
        const add = plan.ops.find((op) => op.type === "add_node");
        expect(add?.type === "add_node" && add.metadata?.videoMode).toBe("reference");
        expect(plan.ops.some((op) => op.type === "connect_nodes" && op.fromNodeId === "v1")).toBe(true);
    });

    test("智能续写：尾帧作首帧 frames 模式，边界明示非原生无限续写", () => {
        const plan = planContinueVideoChain(video(), { createId, frameNodeId: "tail1", instruction: "镜头继续前推" });
        expect(plan.boundary).toContain("不是上游原生无限续写");
        const add = plan.ops.find((op) => op.type === "add_node");
        expect(add?.type === "add_node" && add.metadata?.videoMode).toBe("frames");
        const connects = plan.ops.filter((op) => op.type === "connect_nodes");
        expect(connects).toHaveLength(1);
        expect(connects[0].type === "connect_nodes" && connects[0].fromNodeId).toBe("tail1");
    });

    test("任意时间点续写：截帧秒数进提示词与留痕，frames 模式锁定首帧", () => {
        const plan = planContinueVideoChain(video(), { createId, frameNodeId: "frame35", startAtSec: 3.5 });
        expect(plan.steps[0].prompt).toContain("3.5 秒处截帧");
        const add = plan.ops.find((op) => op.type === "add_node");
        expect(add?.type === "add_node" && add.metadata?.videoMode).toBe("frames");
        expect(add?.type === "add_node" && add.metadata?.chainStartAtSec).toBe(3.5);
    });

    test("续写加新参考：切 reference 模式、参考顺序截帧在前、明示不锁定首帧", () => {
        const plan = planContinueVideoChain(video(), { createId, frameNodeId: "frame35", startAtSec: 3.5, extraReferenceNodeIds: ["img-new", "vid-new", "img-new", "v1"] });
        const add = plan.ops.find((op) => op.type === "add_node");
        expect(add?.type === "add_node" && add.metadata?.videoMode).toBe("reference");
        const connects = plan.ops.filter((op) => op.type === "connect_nodes");
        expect(connects.map((op) => (op.type === "connect_nodes" ? op.fromNodeId : ""))).toEqual(["frame35", "img-new", "vid-new"]);
        expect(plan.steps[0].prompt).toContain("不锁定首帧");
        expect(plan.boundary).toContain("截帧不再锁定首帧");
    });

    test("起续秒数校验：负数/超时长带原文拒绝，不静默钳制", () => {
        expect(resolveContinueStartSec(3.5, 10)).toEqual({ ok: true, startAtSec: 3.5 });
        expect(resolveContinueStartSec(-1, 10).ok).toBe(false);
        const over = resolveContinueStartSec(10, 10);
        expect(over.ok).toBe(false);
        if (!over.ok) expect(over.error).toContain("无帧可截");
        expect(resolveContinueStartSec(99, null)).toEqual({ ok: true, startAtSec: 99 });
    });

    test("去重守卫：编排链只含 Mockup/正片/续写，两步编辑不在此模块（唯一入口为右键 video-edit-chain）", () => {
        expect([...CHAIN_KINDS]).toEqual(["mockup", "finalFilm", "continueVideo"]);
    });

    test("findExistingChain：按 chain 留痕认领配置与成功产物，无产物不算已有", () => {
        const nodes: CanvasNodeData[] = [
            video(),
            { id: "cfg1", type: CanvasNodeType.Config, title: "正片", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { chainKind: "finalFilm", chainSourceId: "v1", chainStep: "finalFilm" } },
            { id: "out1", type: CanvasNodeType.Video, title: "正片产物", position: { x: 0, y: 0 }, width: 420, height: 300, metadata: { content: "blob:out" } },
            { id: "cfg2", type: CanvasNodeType.Config, title: "续写", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { chainKind: "continueVideo", chainSourceId: "v1", chainStep: "continueVideo" } },
        ];
        const connections: CanvasConnection[] = [{ id: "c1", fromNodeId: "cfg1", toNodeId: "out1" }];
        const found = findExistingChain("finalFilm", "v1", nodes, connections);
        expect(found.configByStep.get("finalFilm")?.id).toBe("cfg1");
        expect(found.productByStep.get("finalFilm")).toBe("out1");
        const none = findExistingChain("continueVideo", "v1", nodes, connections);
        expect(none.configByStep.get("continueVideo")?.id).toBe("cfg2");
        expect(none.productByStep.size).toBe(0);
    });
});

describe("runChainSteps 假端点派发", () => {
    test("依赖两步成功：进度逐步发出，产物回绑回调逐个收到", async () => {
        const steps = dependentSteps();
        const events: ChainProgressEvent[] = [];
        const dispatched: string[] = [];
        const bound: string[] = [];
        const outcome = await runChainSteps(steps, {
            dispatch: async (step) => {
                dispatched.push(step.stepId);
                return `${step.stepId}-product`;
            },
            onStepProduct: (step, productId) => {
                bound.push(`${step.stepId}:${productId}`);
            },
            onProgress: (event) => events.push(event),
        });
        expect(dispatched).toEqual(["editFrame", "applySegment"]);
        expect(outcome.succeeded.map((item) => item.stepId)).toEqual(["editFrame", "applySegment"]);
        expect(bound).toEqual(["editFrame:editFrame-product", "applySegment:applySegment-product"]);
        expect(events.map((event) => event.type)).toEqual(["step-start", "step-done", "step-start", "step-done"]);
    });

    test("第 1 步失败带原文：第 2 步拦截不派发（不拿坏输入扣费）", async () => {
        const steps = dependentSteps();
        const dispatched: string[] = [];
        const state = track(
            runChainSteps(steps, {
                dispatch: async (step) => {
                    dispatched.push(step.stepId);
                    throw new Error("上游 501: edits not supported");
                },
            }),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(state.settled).toBe(true);
        expect(state.error).toBeUndefined();
        expect(dispatched).toEqual(["editFrame"]);
        expect(state.value?.failed).toEqual([{ stepId: "editFrame", title: steps[0].title, message: "上游 501: edits not supported" }]);
        expect(state.value?.blocked[0].stepId).toBe("applySegment");
        expect(state.value?.blocked[0].message).toContain("未派发");
    });

    test("已有产物步跳过不重复派发；无依赖步失败不连坐后续步", async () => {
        const steps = dependentSteps();
        const dispatched: string[] = [];
        const outcome = await runChainSteps(steps, {
            existingProduct: (step) => (step.stepId === "editFrame" ? "edited-existing" : undefined),
            dispatch: async (step) => {
                dispatched.push(step.stepId);
                return "apply-product";
            },
        });
        expect(dispatched).toEqual(["applySegment"]);
        expect(outcome.skippedExisting).toEqual([{ stepId: "editFrame", productNodeId: "edited-existing" }]);

        const independent = [
            { stepId: "a", title: "A", configNodeId: "ca", mode: "image" as const, prompt: "a" },
            { stepId: "b", title: "B", configNodeId: "cb", mode: "image" as const, prompt: "b" },
        ];
        const outcome2 = await runChainSteps(independent, {
            dispatch: async (step) => {
                if (step.stepId === "a") throw new Error("A 失败原文");
                return "b-product";
            },
        });
        expect(outcome2.failed.map((item) => item.stepId)).toEqual(["a"]);
        expect(outcome2.succeeded.map((item) => item.stepId)).toEqual(["b"]);
    });
});
