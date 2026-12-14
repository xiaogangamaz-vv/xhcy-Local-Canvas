// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, test } from "bun:test";

import { useGenerationTaskStore } from "@/stores/use-generation-task-store";
import { buildDubbingNodeSpecs, cancelDubbingTask, dubbingSourceText, registerDubbingTaskController, runDubbingSegments, splitTextSegments, storyboardDubbingSegments, unregisterDubbingTaskController, type DubbingRunDeps, type DubbingSegment } from "./dubbing";
import { GENERATION_MAX_CONCURRENCY, acquireGenerationSlot, cancelQueuedGeneration, getGenerationSchedulerSnapshot, releaseGenerationSlot } from "./generation-scheduler";
import type { StoryboardMirror } from "./storyboard-mirror";

describe("dubbing segments", () => {
    test("source text prefers node content over prompt", () => {
        expect(dubbingSourceText({ metadata: { content: " 正文 ", prompt: "提示词" } })).toBe("正文");
        expect(dubbingSourceText({ metadata: { prompt: " 提示词 " } })).toBe("提示词");
        expect(dubbingSourceText({ metadata: {} })).toBe("");
        expect(dubbingSourceText({})).toBe("");
    });

    test("split by lines trims and drops empties", () => {
        const segments = splitTextSegments("第一句。\n\n  第二句。  \n   \n第三句。");
        expect(segments.map((segment) => segment.text)).toEqual(["第一句。", "第二句。", "第三句。"]);
        expect(segments.map((segment) => segment.key)).toEqual(["line-0", "line-1", "line-2"]);
    });

    test("lines mode parses speakers incl. interpunct names, name is not read aloud (#12a)", () => {
        const segments = splitTextSegments("迪丽热巴·迪力木拉提：你终于来了。\n母亲：坐吧。\n没有说话人的一句。");
        expect(segments.map((segment) => segment.speaker)).toEqual(["迪丽热巴·迪力木拉提", "母亲", undefined]);
        expect(segments.map((segment) => segment.text)).toEqual(["你终于来了。", "坐吧。", "没有说话人的一句。"]);
    });

    test("storyboard segments keep only dialogue shots and carry shot trace", () => {
        const mirror: StoryboardMirror = {
            version: 1,
            step: 2,
            confirmedSteps: [],
            shots: [
                { id: "shot-a", no: 1, title: "开场", dialogue: "你来了。", speaker: "母亲", state: "draft" },
                { id: "shot-b", no: 2, title: "空镜", state: "draft" },
                { no: 3, dialogue: "  走吧。 ", state: "draft" },
            ],
        };
        const segments = storyboardDubbingSegments(mirror);
        expect(segments).toHaveLength(2);
        expect(segments[0]).toMatchObject({ text: "你来了。", shotId: "shot-a", shotNo: 1, speaker: "母亲", label: "镜头1 开场" });
        // 早期镜像没有 shot.id：shotId 留空不编造，只记 shotNo。
        expect(segments[1].shotId).toBeUndefined();
        expect(segments[1].shotNo).toBe(3);
        expect(segments[1].text).toBe("走吧。");
    });
});

describe("dubbing node specs", () => {
    test("positions stack right of the source and metadata carries the trace", () => {
        const segments: DubbingSegment[] = [
            { key: "a", text: "一句", label: "镜头1" },
            { key: "b", text: "二句", label: "镜头2", shotId: "s2", shotNo: 2, speaker: "儿子" },
        ];
        let n = 0;
        const specs = buildDubbingNodeSpecs({ position: { x: 100, y: 50 }, width: 300 }, segments, () => `node-${(n += 1)}`, { voicePresetId: "p1", voicePresetName: "旁白" });
        expect(specs[0].position).toEqual({ x: 496, y: 50 });
        expect(specs[1].position.y).toBe(50 + 220 + 24); // 音频节点默认高度 220（第二批波形工具）
        expect(specs[0].metadata).toMatchObject({ prompt: "一句", status: "loading", voicePresetId: "p1", voicePresetName: "旁白" });
        expect(specs[1].metadata).toMatchObject({ shotId: "s2", shotNo: 2, speaker: "儿子" });
        expect(specs[0].width).toBe(340);
        expect(specs[0].height).toBe(220);
    });
});

describe("runDubbingSegments", () => {
    const segments: DubbingSegment[] = [
        { key: "a", text: "一", label: "一" },
        { key: "b", text: "二", label: "二" },
        { key: "c", text: "三", label: "三" },
    ];
    const specs = buildDubbingNodeSpecs({ position: { x: 0, y: 0 }, width: 100 }, segments, (() => { let n = 0; return () => `n${(n += 1)}`; })());

    const makeDeps = (overrides?: Partial<DubbingRunDeps>): { deps: DubbingRunDeps; calls: string[] } => {
        const calls: string[] = [];
        const deps: DubbingRunDeps = {
            createNode: async (spec) => { calls.push(`create:${spec.id}`); return true; },
            connectNode: async (id) => { calls.push(`connect:${id}`); },
            generate: async (text) => { calls.push(`gen:${text}`); return { url: "blob:x", storageKey: "k", bytes: 1, mimeType: "audio/mpeg" } as never; },
            completeNode: async (id) => { calls.push(`done:${id}`); },
            failNode: async (id, error) => { calls.push(`fail:${id}:${error}`); },
            removeNode: async (id) => { calls.push(`remove:${id}`); },
            ...overrides,
        };
        return { deps, calls };
    };

    test("runs sequentially in order", async () => {
        const { deps, calls } = makeDeps();
        const result = await runDubbingSegments(segments, specs, deps, new AbortController().signal);
        expect(result).toMatchObject({ succeeded: 3, failed: [], cancelled: false });
        expect(calls).toEqual(["create:n1", "connect:n1", "gen:一", "done:n1", "create:n2", "connect:n2", "gen:二", "done:n2", "create:n3", "connect:n3", "gen:三", "done:n3"]);
    });

    test("one failure marks that node and continues with the rest", async () => {
        const { deps, calls } = makeDeps({
            generate: async (text) => {
                if (text === "二") throw new Error("上游原文报错");
                return { url: "blob:x", storageKey: "k", bytes: 1, mimeType: "audio/mpeg" } as never;
            },
        });
        const result = await runDubbingSegments(segments, specs, deps, new AbortController().signal);
        expect(result.succeeded).toBe(2);
        expect(result.failed).toEqual([{ index: 1, error: "上游原文报错" }]);
        expect(calls).toContain("fail:n2:上游原文报错");
        expect(calls).toContain("done:n3");
    });

    test("create failure counts as failed without generating", async () => {
        const { deps, calls } = makeDeps({ createNode: async () => false });
        const result = await runDubbingSegments(segments.slice(0, 1), specs.slice(0, 1), deps, new AbortController().signal);
        expect(result.failed).toEqual([{ index: 0, error: "音频节点创建失败" }]);
        expect(calls.some((call) => call.startsWith("gen:"))).toBe(false);
    });

    test("abort removes the in-flight placeholder and stops the batch", async () => {
        const controller = new AbortController();
        const { deps, calls } = makeDeps({
            generate: async (text, signal) => {
                if (text === "二") {
                    controller.abort();
                    throw new Error("The operation was aborted");
                }
                return { url: "blob:x", storageKey: "k", bytes: 1, mimeType: "audio/mpeg" } as never;
            },
        });
        const result = await runDubbingSegments(segments, specs, deps, controller.signal);
        expect(result.cancelled).toBe(true);
        expect(result.succeeded).toBe(1);
        expect(result.createdNodeIds).toEqual(["n1"]);
        expect(calls).toContain("remove:n2");
        expect(calls.some((call) => call === "create:n3")).toBe(false);
    });
});

describe("dubbing task-center integration (B3)", () => {
    const store = () => useGenerationTaskStore.getState();
    const taskStatus = (id: string) => store().tasks.find((task) => task.id === id)?.status;
    const registeredIds: string[] = [];

    const startDubbingTask = (controller: AbortController) => {
        const task = store().startTask({ source: "dubbing", kind: "audio", status: "queued" });
        registerDubbingTaskController(task.id, controller);
        registeredIds.push(task.id);
        return task;
    };

    afterEach(() => {
        const snapshot = getGenerationSchedulerSnapshot();
        snapshot.queuedTaskIds.forEach((taskId) => cancelQueuedGeneration(taskId));
        snapshot.activeTaskIds.forEach((taskId) => releaseGenerationSlot(taskId));
        registeredIds.forEach((taskId) => unregisterDubbingTaskController(taskId));
        registeredIds.length = 0;
        useGenerationTaskStore.setState({ tasks: [] });
    });

    test("cancel registry forwards to the registered controller only", () => {
        const controller = new AbortController();
        const task = startDubbingTask(controller);
        expect(cancelDubbingTask("no-such-task")).toBe(false);
        expect(controller.signal.aborted).toBe(false);
        expect(cancelDubbingTask(task.id)).toBe(true);
        expect(controller.signal.aborted).toBe(true);
        unregisterDubbingTaskController(task.id);
        const second = new AbortController();
        registerDubbingTaskController(task.id, second);
        registeredIds.push(task.id);
        unregisterDubbingTaskController(task.id);
        expect(cancelDubbingTask(task.id)).toBe(false);
        expect(second.signal.aborted).toBe(false);
    });

    test("a dubbing batch takes one scheduler slot and flips its record queued → running", async () => {
        const controller = new AbortController();
        const task = startDubbingTask(controller);
        await acquireGenerationSlot(task.id, controller.signal);
        expect(taskStatus(task.id)).toBe("running");
        // 运行中调度器拒绝直接取消（槽位在手），取消必须经注册表转发 abort。
        expect(cancelQueuedGeneration(task.id)).toBe(false);
        expect(cancelDubbingTask(task.id)).toBe(true);
        expect(controller.signal.aborted).toBe(true);
        releaseGenerationSlot(task.id);
        store().finishTask(task.id, { status: "cancelled", successCount: 1, failCount: 0 });
        expect(taskStatus(task.id)).toBe("cancelled");
    });

    test("a queued dubbing batch cancelled from the task center rejects its acquire as AbortError and stays cancelled", async () => {
        const blockers = Array.from({ length: GENERATION_MAX_CONCURRENCY }, () => store().startTask({ source: "canvas", kind: "image", status: "queued" }));
        const blockerWaits = blockers.map((blocker) => acquireGenerationSlot(blocker.id));
        await blockerWaits[0];

        const controller = new AbortController();
        const task = startDubbingTask(controller);
        // 注意：不要用 expect(promise).rejects——本机 bun 版本对 pending promise 取 .rejects
        // 会同步阻塞事件循环，后续取消调用永远执行不到（整套测试会被拖死）。沿用调度器
        // 测试的 track 模式：先挂 .then 观察者，再触发取消。
        const waitState = { settled: false, rejected: false, errorName: "" };
        const waitDone = acquireGenerationSlot(task.id, controller.signal).then(
            () => {
                waitState.settled = true;
            },
            (error: Error) => {
                waitState.settled = true;
                waitState.rejected = true;
                waitState.errorName = error?.name || "";
            },
        );
        // 任务中心的配音取消顺序：先调度器结清排队记录，再转发 abort。
        expect(cancelQueuedGeneration(task.id)).toBe(true);
        expect(cancelDubbingTask(task.id)).toBe(true);
        await waitDone;
        expect(waitState.rejected).toBe(true);
        expect(waitState.errorName).toBe("AbortError");
        expect(taskStatus(task.id)).toBe("cancelled");

        blockers.forEach((blocker) => releaseGenerationSlot(blocker.id));
        await Promise.all(blockerWaits);
    });
});
