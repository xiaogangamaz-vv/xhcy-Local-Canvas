// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    applyShotPrompts,
    bindStoryboardShotProducts,
    assessStoryboardReadiness,
    buildShotSynthesisMessages,
    buildStoryboardBatchNodes,
    composeShotPromptsLocally,
    parseShotSynthesisResult,
    planStoryboardImageBatch,
    planStoryboardVideoBatch,
    runStoryboardBatch,
} from "./storyboard-orchestration";
import type { StoryboardMirror } from "./storyboard-mirror";
import { createSubject } from "./subject-library";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(id: string, type: CanvasNodeType, metadata: CanvasNodeData["metadata"] = {}, title = id): CanvasNodeData {
    return { id, type, title, position: { x: 0, y: 0 }, width: 340, height: 240, metadata };
}

const mirror: StoryboardMirror = {
    version: 1,
    step: 3,
    confirmedSteps: [],
    shots: [
        { id: "s1", no: 1, title: "雨夜相遇", shotSize: "中景", duration: 8, characterNodeIds: ["char-a"], sceneRef: "便利店门口", dialogue: "你也躲雨？", speaker: "阿星", imagePrompt: "中景，雨夜便利店", motionPrompt: "镜头缓推", state: "ready" },
        { id: "s2", no: 2, title: "回眸", shotSize: "特写", characterNodeIds: ["char-a", "char-gone"], imagePrompt: "特写回眸", state: "draft" },
        { id: "s3", no: 3, title: "空镜", state: "draft" },
    ],
};

describe("assessStoryboardReadiness（就绪判定）", () => {
    test("逐镜缺什么与就绪计数", () => {
        const readiness = assessStoryboardReadiness(mirror);
        expect(readiness.total).toBe(3);
        expect(readiness.ready).toBe(1);
        expect(readiness.imagePromptReady).toBe(2);
        expect(readiness.motionPromptReady).toBe(1);
        expect(readiness.shots[1].missing).toEqual(["motionPrompt"]);
        expect(readiness.shots[2].missing).toEqual(["imagePrompt", "motionPrompt"]);
    });

    test("空镜像不抛错", () => {
        expect(assessStoryboardReadiness(null)).toEqual({ total: 0, ready: 0, imagePromptReady: 0, motionPromptReady: 0, shots: [] });
    });
});

describe("composeShotPromptsLocally / applyShotPrompts（本地合成）", () => {
    test("确定性拼装含景别/角色/场景/台词", () => {
        const pair = composeShotPromptsLocally(mirror.shots[0], [node("char-a", CanvasNodeType.Character, {}, "阿星")]);
        expect(pair.imagePrompt).toContain("中景镜头");
        expect(pair.imagePrompt).toContain("雨夜相遇");
        expect(pair.imagePrompt).toContain("阿星");
        expect(pair.imagePrompt).toContain("便利店门口");
        expect(pair.motionPrompt).toContain("你也躲雨？");
        expect(pair.motionPrompt).toContain("8 秒");
    });

    test("无标题回退占位仍非空", () => {
        const pair = composeShotPromptsLocally({ no: 7, state: "draft" });
        expect(pair.imagePrompt).toContain("第 7 镜");
        expect(pair.motionPrompt.length).toBeGreaterThan(0);
    });

    test("写回镜像只替换目标节点，无变化同引用", () => {
        const board = node("board", CanvasNodeType.Text, { storyboard: mirror });
        const other = node("other", CanvasNodeType.Image);
        const next = applyShotPrompts([board, other], "board", new Map([[2, { imagePrompt: "新图词", motionPrompt: "新动词" }]]));
        expect(next[1]).toBe(other);
        expect(next[0].metadata?.storyboard?.shots[2].imagePrompt).toBe("新图词");
        expect(applyShotPrompts(next, "board", new Map([[2, { imagePrompt: "新图词" }]]))).toBe(next);
    });
});

describe("LLM 合成消息与解析", () => {
    test("消息含镜头清单与 JSON 要求", () => {
        const messages = buildShotSynthesisMessages(mirror, [0, 1], [node("char-a", CanvasNodeType.Character, {}, "阿星")]);
        expect(messages).toHaveLength(1);
        expect(messages[0].content).toContain("镜号 1");
        expect(messages[0].content).toContain("阿星");
        expect(messages[0].content).toContain("JSON");
    });

    test("解析容忍围栏杂文，字段不全丢弃显形", () => {
        const result = parseShotSynthesisResult('好的：```json\n[{"no":1,"imagePrompt":"图","motionPrompt":"动"},{"no":2,"imagePrompt":"只有图"}]\n```');
        expect(result.byNo.get(1)).toEqual({ imagePrompt: "图", motionPrompt: "动" });
        expect(result.droppedNos).toEqual([2]);
        expect(parseShotSynthesisResult("不是 JSON").byNo.size).toBe(0);
    });
});

describe("planStoryboardImageBatch（批量分镜图）", () => {
    const nodes = [node("char-a", CanvasNodeType.Character)];

    test("缺提示词/角色资产已删逐镜拦截，可生成正常派发", () => {
        const plan = planStoryboardImageBatch(mirror, nodes);
        expect(plan.dispatch.map((shot) => shot.no)).toEqual([1]);
        expect(plan.dispatch[0].referenceNodeIds).toEqual(["char-a"]);
        expect(plan.blocked.map((shot) => [shot.no, shot.blocked?.reason])).toEqual([
            [2, "missing_character_asset"],
            [3, "missing_image_prompt"],
        ]);
    });

    test("已有分镜图跳过显形，includeExisting 可重跑", () => {
        const withImage: StoryboardMirror = { ...mirror, shots: [{ ...mirror.shots[0], imageNodeId: "img1" }] };
        const all = [...nodes, node("img1", CanvasNodeType.Image, { content: "x.png", status: "success" })];
        expect(planStoryboardImageBatch(withImage, all).blocked[0].blocked?.reason).toBe("already_has_image");
        expect(planStoryboardImageBatch(withImage, all, { includeExisting: true }).dispatch).toHaveLength(1);
    });

    test("参考超已核上限拦截，未核模型不拦截", () => {
        const many: StoryboardMirror = {
            version: 1,
            step: 3,
            confirmedSteps: [],
            shots: [{ id: "s1", no: 1, imagePrompt: "图", characterNodeIds: Array.from({ length: 11 }, (_, i) => `c${i}`), state: "ready" }],
        };
        const chars = Array.from({ length: 11 }, (_, i) => node(`c${i}`, CanvasNodeType.Character));
        expect(planStoryboardImageBatch(many, chars, { model: "seedream-v5.5" }).blocked[0].blocked).toEqual({ reason: "reference_over_limit", detail: "11/10" });
        expect(planStoryboardImageBatch(many, chars, { model: "unknown-model" }).dispatch).toHaveLength(1);
    });
});

describe("planStoryboardVideoBatch（批量视频逐镜拦截）", () => {
    test("缺运动词/无首帧/已有视频分别拦截，首帧在参考序首位", () => {
        const videoMirror: StoryboardMirror = {
            version: 1,
            step: 4,
            confirmedSteps: [],
            shots: [
                { id: "s1", no: 1, motionPrompt: "推镜", characterNodeIds: ["char-a"], imageNodeId: "img1", state: "image_done" },
                { id: "s2", no: 2, imageNodeId: "img1", state: "image_done" },
                { id: "s3", no: 3, motionPrompt: "摇镜", state: "ready" },
                { id: "s4", no: 4, motionPrompt: "拉镜", imageNodeId: "img1", videoNodeId: "vid1", state: "video_done" },
            ],
        };
        const nodes = [node("char-a", CanvasNodeType.Character), node("img1", CanvasNodeType.Image, { content: "x.png" }), node("vid1", CanvasNodeType.Video, { content: "v.mp4" })];
        const plan = planStoryboardVideoBatch(videoMirror, nodes);
        expect(plan.dispatch).toHaveLength(1);
        expect(plan.dispatch[0].referenceNodeIds).toEqual(["img1", "char-a"]);
        expect(plan.blocked.map((shot) => [shot.no, shot.blocked?.reason])).toEqual([
            [2, "missing_motion_prompt"],
            [3, "missing_storyboard_image"],
            [4, "already_has_video"],
        ]);
    });
});

describe("buildStoryboardBatchNodes + runStoryboardBatch（建组与派发，假端点）", () => {
    test("建组：配置节点归组有序、参考连线、派发清单", () => {
        const plan = planStoryboardVideoBatch({ version: 1, step: 4, confirmedSteps: [], shots: [{ id: "s1", no: 1, motionPrompt: "推镜", imageNodeId: "img1", state: "image_done" }] }, [node("img1", CanvasNodeType.Image, { content: "x.png" })]);
        let seq = 0;
        const built = buildStoryboardBatchNodes(plan, {
            origin: { x: 100, y: 200 },
            groupTitle: "批量视频",
            shotTitle: (shot) => `第 ${shot.no} 镜`,
            createId: (kind) => `${kind}-${seq++}`,
        });
        expect(built.nodes[0].type).toBe(CanvasNodeType.Group);
        const config = built.nodes[1];
        expect(config.metadata?.groupId).toBe(built.groupId);
        expect(config.metadata?.generationMode).toBe("video");
        expect(config.metadata?.composerContent).toBe("推镜");
        expect(config.metadata?.shotNo).toBe(1);
        expect(built.connections).toEqual([{ id: "connection-2", fromNodeId: "img1", toNodeId: config.id }]);
        expect(built.dispatch).toEqual([{ nodeId: config.id, mode: "video", prompt: "推镜", shotNo: 1, shotIndex: 0, shotId: "s1" }]);
    });

    test("派发失败不连坐，原文带回", async () => {
        const outcome = await runStoryboardBatch([{ nodeId: "a" }, { nodeId: "b" }, { nodeId: "c" }], async (item) => {
            if (item.nodeId === "b") throw new Error("上游拒绝原文");
        });
        expect(outcome.succeeded).toEqual(["a", "c"]);
        expect(outcome.failed).toEqual([{ nodeId: "b", message: "上游拒绝原文" }]);
    });
});

describe("bindStoryboardShotProducts（批量产物回绑）", () => {
    test("绑图升级 image_done 不降级 video_done，绑视频 video_done", () => {
        const board = node("board", CanvasNodeType.Text, {
            storyboard: {
                version: 1,
                step: 4,
                confirmedSteps: [],
                shots: [
                    { id: "s1", no: 1, state: "ready" },
                    { id: "s2", no: 2, state: "video_done", videoNodeId: "v2" },
                ],
            },
        });
        const boundImage = bindStoryboardShotProducts(
            [board],
            "board",
            "image",
            new Map([
                ["s1", "img1"],
                ["s2", "img2"],
            ]),
        );
        expect(boundImage[0].metadata?.storyboard?.shots[0]).toMatchObject({ imageNodeId: "img1", state: "image_done" });
        expect(boundImage[0].metadata?.storyboard?.shots[1]).toMatchObject({ imageNodeId: "img2", state: "video_done" });
        const boundVideo = bindStoryboardShotProducts(boundImage, "board", "video", new Map([["s1", "vid1"]]));
        expect(boundVideo[0].metadata?.storyboard?.shots[0]).toMatchObject({ videoNodeId: "vid1", state: "video_done" });
        expect(bindStoryboardShotProducts(boundVideo, "board", "video", new Map([["s1", "vid1"]]))).toBe(boundVideo);
    });
});

describe("锚定注入接线（泳道 D 残余：批量派发注入设定与锁定图）", () => {
    const hero = createSubject(
        { name: "阿星", kind: "character", profile: { appearance: "短发圆脸", outfit: "蓝色卫衣" }, lockImages: [{ storageKey: "k-hero", url: "u-hero", role: "正面" }, { storageKey: "k-hero", url: "u-hero", role: "背面" }] },
        { id: "hero" },
    );
    const roof = createSubject({ name: "天台", kind: "scene", profile: { appearance: "水箱与晾衣绳" }, lockImages: [{ storageKey: "k-roof", url: "u-roof" }] }, { id: "roof" });
    const anchoredMirror: StoryboardMirror = {
        version: 1,
        step: 3,
        confirmedSteps: [],
        shots: [
            { id: "s1", no: 1, title: "雨夜相遇", characterNodeIds: ["char-a"], subjectIds: ["hero", "roof"], imagePrompt: "中景，雨夜便利店", motionPrompt: "镜头缓推", state: "ready" },
            { id: "s2", no: 2, title: "空镜", imagePrompt: "空镜画面", motionPrompt: "固定镜头", state: "ready" },
        ],
    };
    const nodes = [node("char-a", CanvasNodeType.Character, { storageKey: "k-char", content: "u-char" }), node("img1", CanvasNodeType.Image, { content: "x.png", storageKey: "k-frame" })];

    test("批量分镜图：提示词注入锚定设定，锁定图入参考且同图多视图去重", () => {
        const plan = planStoryboardImageBatch(anchoredMirror, nodes, { subjects: [hero, roof] });
        expect(plan.dispatch).toHaveLength(2);
        expect(plan.dispatch[0].prompt).toContain("中景，雨夜便利店");
        expect(plan.dispatch[0].prompt).toContain("角色「阿星」：短发圆脸；蓝色卫衣；造型与参考图保持完全一致");
        expect(plan.dispatch[0].prompt).toContain("场景「天台」：水箱与晾衣绳");
        expect(plan.dispatch[0].referenceNodeIds).toEqual(["char-a"]);
        // hero 两条同图视图只留一张 + roof 一张。
        expect(plan.dispatch[0].anchoredReferences?.map((reference) => reference.storageKey)).toEqual(["k-hero", "k-roof"]);
    });

    test("无锚定镜与未传 subjects 时行为逐字节不变", () => {
        const withSubjects = planStoryboardImageBatch(anchoredMirror, nodes, { subjects: [hero, roof] });
        expect(withSubjects.dispatch[1].prompt).toBe("空镜画面");
        expect(withSubjects.dispatch[1].anchoredReferences).toBeUndefined();
        const without = planStoryboardImageBatch(anchoredMirror, nodes);
        expect(without.dispatch[0].prompt).toBe("中景，雨夜便利店");
        expect(without.dispatch[0].anchoredReferences).toBeUndefined();
        expect(without.dispatch[0].referenceNodeIds).toEqual(["char-a"]);
    });

    test("锁定图与角色节点同图去重（角色参考已带该图不重复下发）", () => {
        const sameImageNodes = [node("char-a", CanvasNodeType.Character, { storageKey: "k-hero", content: "u-hero" }), node("img1", CanvasNodeType.Image, { content: "x.png" })];
        const plan = planStoryboardImageBatch(anchoredMirror, sameImageNodes, { subjects: [hero, roof] });
        expect(plan.dispatch[0].anchoredReferences?.map((reference) => reference.storageKey)).toEqual(["k-roof"]);
    });

    test("批量视频：注入拼到运动提示词，参考序首帧→角色→锚定锁定图", () => {
        const videoMirror: StoryboardMirror = { ...anchoredMirror, shots: anchoredMirror.shots.map((shot) => ({ ...shot, imageNodeId: "img1" })) };
        const plan = planStoryboardVideoBatch(videoMirror, nodes, { subjects: [hero, roof] });
        expect(plan.dispatch[0].prompt).toContain("镜头缓推");
        expect(plan.dispatch[0].prompt).toContain("角色「阿星」");
        expect(plan.dispatch[0].prompt).not.toContain("中景，雨夜便利店");
        expect(plan.dispatch[0].referenceNodeIds).toEqual(["img1", "char-a"]);
        expect(plan.dispatch[0].anchoredReferences?.map((reference) => reference.storageKey)).toEqual(["k-hero", "k-roof"]);
    });

    test("参考超限拦截计入锚定锁定图并以 anchoredCount 区分", () => {
        const manySubjects = Array.from({ length: 9 }, (_, i) => createSubject({ name: `主体${i}`, kind: "prop", lockImages: [{ storageKey: `k-${i}`, url: `u-${i}` }] }, { id: `sub-${i}` }));
        const overMirror: StoryboardMirror = {
            version: 1,
            step: 3,
            confirmedSteps: [],
            shots: [{ id: "s1", no: 1, characterNodeIds: ["char-a", "char-b"], subjectIds: manySubjects.map((subject) => subject.id), imagePrompt: "图", state: "ready" }],
        };
        const overNodes = [node("char-a", CanvasNodeType.Character), node("char-b", CanvasNodeType.Character)];
        const plan = planStoryboardImageBatch(overMirror, overNodes, { model: "seedream-v5.5", subjects: manySubjects });
        expect(plan.dispatch).toHaveLength(0);
        expect(plan.blocked[0].blocked).toEqual({ reason: "reference_over_limit", detail: "11/10", anchoredCount: 9 });
        // 未传 subjects 时同一镜不超限（2/10），拦截口径不变。
        expect(planStoryboardImageBatch(overMirror, overNodes, { model: "seedream-v5.5" }).dispatch).toHaveLength(1);
    });

    test("建组：锁定图落组内图片节点、同图跨镜共享、连线排在角色参考之后", () => {
        const twoShotMirror: StoryboardMirror = {
            version: 1,
            step: 3,
            confirmedSteps: [],
            shots: [
                { id: "s1", no: 1, characterNodeIds: ["char-a"], subjectIds: ["hero"], imagePrompt: "图一", state: "ready" },
                { id: "s2", no: 2, subjectIds: ["hero", "roof"], imagePrompt: "图二", state: "ready" },
            ],
        };
        const plan = planStoryboardImageBatch(twoShotMirror, nodes, { subjects: [hero, roof] });
        let seq = 0;
        const built = buildStoryboardBatchNodes(plan, { origin: { x: 0, y: 0 }, groupTitle: "批量分镜图", shotTitle: (shot) => `第 ${shot.no} 镜`, createId: (kind) => `${kind}-${seq++}` });
        const imageNodes = built.nodes.filter((item) => item.type === CanvasNodeType.Image);
        // hero 锁定图两镜共享一个节点 + roof 一个，共 2 个。
        expect(imageNodes.map((item) => item.metadata?.storageKey).sort()).toEqual(["k-hero", "k-roof"]);
        expect(imageNodes.every((item) => item.metadata?.groupId === built.groupId)).toBe(true);
        const configs = built.nodes.filter((item) => item.type === CanvasNodeType.Config);
        const heroNodeId = imageNodes.find((item) => item.metadata?.storageKey === "k-hero")?.id;
        const firstConfigLinks = built.connections.filter((connection) => connection.toNodeId === configs[0].id).map((connection) => connection.fromNodeId);
        expect(firstConfigLinks).toEqual(["char-a", heroNodeId]);
        const secondConfigLinks = built.connections.filter((connection) => connection.toNodeId === configs[1].id).map((connection) => connection.fromNodeId);
        expect(secondConfigLinks).toEqual([heroNodeId, imageNodes.find((item) => item.metadata?.storageKey === "k-roof")?.id]);
        expect(built.dispatch[0].prompt).toContain("角色「阿星」");
        expect(configs[0].metadata?.composerContent).toContain("角色「阿星」");
    });

    test("建组无锚定时节点与连线形状不变（无锁定图节点）", () => {
        const plan = planStoryboardImageBatch(anchoredMirror, nodes);
        let seq = 0;
        const built = buildStoryboardBatchNodes(plan, { origin: { x: 0, y: 0 }, groupTitle: "批量分镜图", shotTitle: (shot) => `第 ${shot.no} 镜`, createId: (kind) => `${kind}-${seq++}` });
        expect(built.nodes.filter((item) => item.type === CanvasNodeType.Image)).toHaveLength(0);
        expect(built.nodes).toHaveLength(3);
    });
});

import { bindStoryboardShotProductsDetailed, createShotAttemptRegistry } from "./storyboard-orchestration";

describe("A3 按稳定 shot.id 逐镜回写", () => {
    const boardWith = (shots: Array<Record<string, unknown>>) => node("board", CanvasNodeType.Text, { storyboard: { version: 1, step: 4, confirmedSteps: [], shots } as never });

    test("发出后调序、倒序完成不串镜；第一条完成时第二条仍挂起也可单独落绑", async () => {
        let nodes: CanvasNodeData[] = [boardWith([{ id: "A", no: 1, state: "ready" }, { id: "B", no: 2, state: "ready" }])];
        const gates = new Map<string, (v: string) => void>();
        const run = (shotId: string) => new Promise<string>((resolve) => gates.set(shotId, resolve)).then((resultId) => {
            nodes = bindStoryboardShotProducts(nodes, "board", "video", new Map([[shotId, resultId]]));
        });
        const pa = run("A"); const pb = run("B");
        // 生成中交换两行（B 在前、A 在后），再让 B 先完成。
        nodes = [boardWith([{ id: "B", no: 1, state: "ready" }, { id: "A", no: 2, state: "ready" }])];
        gates.get("B")!("video-B");
        await pb;
        let shots = nodes[0].metadata!.storyboard!.shots;
        expect(shots.find((s) => s.id === "B")?.videoNodeId).toBe("video-B");
        expect(shots.find((s) => s.id === "A")?.videoNodeId).toBeUndefined();
        gates.get("A")!("video-A");
        await pa;
        shots = nodes[0].metadata!.storyboard!.shots;
        expect(shots.find((s) => s.id === "A")?.videoNodeId).toBe("video-A");
        expect(shots.find((s) => s.id === "B")?.videoNodeId).toBe("video-B");
    });

    test("镜头已删/表已删：结果进待认领，不写到别的镜", () => {
        const nodes = [boardWith([{ id: "A", no: 1, state: "ready" }])];
        const r1 = bindStoryboardShotProductsDetailed(nodes, "board", "video", new Map([["gone", "video-x"]]));
        expect(r1.unclaimed).toEqual([{ shotId: "gone", resultNodeId: "video-x", reason: "shot_missing" }]);
        expect(r1.nodes[0].metadata!.storyboard!.shots[0].videoNodeId).toBeUndefined();
        const r2 = bindStoryboardShotProductsDetailed(nodes, "no-board", "video", new Map([["A", "video-a"]]));
        expect(r2.unclaimed[0].reason).toBe("board_missing");
    });

    test("同镜重做后旧请求迟到：attempt 注册表判旧尝试失效", () => {
        const registry = createShotAttemptRegistry();
        const oldAttempt = registry.begin("board", "A");
        const newAttempt = registry.begin("board", "A");
        expect(registry.isCurrent("board", "A", oldAttempt)).toBe(false);
        expect(registry.isCurrent("board", "A", newAttempt)).toBe(true);
        expect(registry.isCurrent("board", "B", newAttempt)).toBe(false);
    });

    test("缺 shot.id 或同表重复 id 的镜被逐镜拦截并给原因，其余镜照常派发", () => {
        const m: StoryboardMirror = { version: 1, step: 4, confirmedSteps: [], shots: [
            { id: "ok", no: 1, imagePrompt: "图", state: "ready" },
            { no: 2, imagePrompt: "图", state: "ready" },
            { id: "dup", no: 3, imagePrompt: "图", state: "ready" },
            { id: "dup", no: 4, imagePrompt: "图", state: "ready" },
        ] };
        const plan = planStoryboardImageBatch(m, []);
        expect(plan.dispatch.map((d) => d.shotId)).toEqual(["ok"]);
        expect(plan.blocked.map((b) => b.blocked?.reason)).toEqual(["missing_shot_id", "duplicate_shot_id", "duplicate_shot_id"]);
    });
});
