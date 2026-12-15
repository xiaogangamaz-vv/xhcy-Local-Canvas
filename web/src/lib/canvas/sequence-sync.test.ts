// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { deriveSequenceSyncReport, formatSyncReport } from "./sequence-sync";
import { assembleFilmSequence, type SequenceEdits } from "./sequence-model";
import type { StoryboardMirror, StoryboardShotMirror } from "./storyboard-mirror";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const shot = (partial: Partial<StoryboardShotMirror> & { no: number }): StoryboardShotMirror => ({ state: "draft", ...partial });
const mirror = (shots: StoryboardShotMirror[]): StoryboardMirror => ({ version: 1, step: 3, confirmedSteps: [], shots });

function node(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return { type: CanvasNodeType.Text, title: partial.id, position: { x: 0, y: 0 }, width: 320, height: 200, metadata: {}, ...partial } as CanvasNodeData;
}
const storyboardNode = (shots: StoryboardShotMirror[]) => node({ id: "sb1", metadata: { storyboard: mirror(shots) } });
const videoNode = (id: string, metadata: CanvasNodeData["metadata"] = { content: `blob:${id}`, durationMs: 5000 }) => node({ id, type: CanvasNodeType.Video, metadata });
const audioNode = (id: string, metadata: CanvasNodeData["metadata"] = { content: `blob:${id}`, durationMs: 3000 }) => node({ id, type: CanvasNodeType.Audio, metadata });
const edits = (partial: Partial<SequenceEdits>): SequenceEdits => ({ version: 1, order: [], durationOverridesSec: {}, disabledShotKeys: [], transitions: {}, ...partial });

function reportOf(nodes: CanvasNodeData[], sequenceEdits?: SequenceEdits) {
    const film = assembleFilmSequence(nodes, sequenceEdits);
    if (!film) throw new Error("fixture film is null");
    return { film, report: deriveSequenceSyncReport(film, nodes) };
}

describe("deriveSequenceSyncReport", () => {
    test("素材齐全时 ok 且无问题，报告文案明确通过", () => {
        const { report } = reportOf([storyboardNode([shot({ no: 1, id: "s1", duration: 5, videoNodeId: "v1" })]), videoNode("v1"), audioNode("a1")]);
        expect(report).toEqual({ ok: true, errorCount: 0, warningCount: 0, issues: [] });
        expect(formatSyncReport(report)).toContain("通过");
        expect(formatSyncReport(report)).toContain("齐全");
    });

    test("产物已删是 error、无产物是 warning，与 missingReport 同口径逐条出现", () => {
        const { film, report } = reportOf([storyboardNode([shot({ no: 1, id: "s1", duration: 5, videoNodeId: "deleted" }), shot({ no: 2, id: "s2", duration: 5 })])]);
        expect(report.ok).toBe(false);
        expect(report.errorCount).toBe(1);
        expect(report.warningCount).toBe(1);
        expect(report.issues.map((issue) => [issue.shotKey, issue.no, issue.level, issue.code])).toEqual([
            ["s1", 1, "error", "product-missing"],
            ["s2", 2, "warning", "no-product"],
        ]);
        // missingReport 每条都在 issues 里，不另造缺失定义。
        for (const entry of film.missingReport) {
            expect(report.issues.some((issue) => issue.shotKey === entry.key && issue.code === entry.reason)).toBe(true);
        }
        const text = formatSyncReport(report);
        expect(text).toContain("未通过（1 个错误，1 个警告）");
        expect(text).toContain("[错误] 第 1 镜");
        expect(text).toContain("[警告] 第 2 镜");
    });

    test("停用镜源缺失降级 warning，不拦导出", () => {
        const { report } = reportOf([storyboardNode([shot({ no: 1, id: "s1", duration: 5, videoNodeId: "deleted" })])], edits({ disabledShotKeys: ["s1"] }));
        expect(report.ok).toBe(true);
        expect(report.issues[0]).toMatchObject({ level: "warning", code: "product-missing" });
        expect(report.issues[0].message).toContain("已停用");
    });

    test("产物节点无媒体是 error 并带生成状态原文", () => {
        const { report } = reportOf([
            storyboardNode([shot({ no: 1, id: "s1", duration: 5, videoNodeId: "v1" }), shot({ no: 2, id: "s2", duration: 5, videoNodeId: "v2" })]),
            videoNode("v1", { durationMs: 5000, status: "loading" }),
            videoNode("v2", { durationMs: 5000, status: "error", errorDetails: "上游超时" }),
        ]);
        expect(report.issues.map((issue) => issue.code)).toEqual(["product-no-media", "product-no-media"]);
        expect(report.issues[0].message).toContain("生成/上传中");
        expect(report.issues[1].message).toContain("上游超时");
    });

    test("产物类型与引用不一致是 error（节点被换成别的类型）", () => {
        // 镜像引用 v1 为视频产物，画布上 v1 实际是图片节点。
        const nodes = [storyboardNode([shot({ no: 1, id: "s1", duration: 5, videoNodeId: "v1" })]), node({ id: "v1", type: CanvasNodeType.Image, metadata: { content: "data:image/png;base64,x" } })];
        const { film, report } = reportOf(nodes);
        expect(film.shots[0].productKind).toBe("video");
        expect(report.issues).toHaveLength(1);
        expect(report.issues[0]).toMatchObject({ level: "error", code: "product-kind-mismatch" });
    });

    test("音频无媒体、分离音轨源断、导出目标已删都是 error", () => {
        const { report } = reportOf(
            [storyboardNode([shot({ no: 1, id: "s1", duration: 5, imageNodeId: "i1" })]), node({ id: "i1", type: CanvasNodeType.Image, metadata: { content: "data:image/png;base64,x" } }), audioNode("a1", { durationMs: 3000 })],
            edits({ detachedAudioShotKeys: ["s1"], exportTargetNodeId: "gone-target" }),
        );
        expect(report.ok).toBe(false);
        expect(report.issues.map((issue) => issue.code)).toEqual(["audio-no-media", "detached-audio-broken", "export-target-absent"]);
        expect(report.issues[1]).toMatchObject({ shotKey: "s1", no: 1, level: "error" });
    });

    test("序列过期：产物节点不在传入画布时报 product-node-absent", () => {
        const nodes = [storyboardNode([shot({ no: 1, id: "s1", duration: 5, videoNodeId: "v1" })]), videoNode("v1")];
        const film = assembleFilmSequence(nodes);
        if (!film) throw new Error("fixture film is null");
        const report = deriveSequenceSyncReport(
            film,
            nodes.filter((item) => item.id !== "v1"),
        );
        expect(report.issues.map((issue) => issue.code)).toEqual(["product-node-absent"]);
        expect(report.ok).toBe(false);
    });
});
