// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildDubbingNodeSpecs, dubbingSourceText, runDubbingSegments, splitTextSegments, storyboardDubbingSegments, type DubbingRunDeps, type DubbingSegment } from "./dubbing";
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
        expect(specs[1].position.y).toBe(50 + 120 + 24);
        expect(specs[0].metadata).toMatchObject({ prompt: "一句", status: "loading", voicePresetId: "p1", voicePresetName: "旁白" });
        expect(specs[1].metadata).toMatchObject({ shotId: "s2", shotNo: 2, speaker: "儿子" });
        expect(specs[0].width).toBe(340);
        expect(specs[0].height).toBe(120);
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
