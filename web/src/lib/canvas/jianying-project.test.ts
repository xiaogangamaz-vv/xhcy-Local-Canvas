// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildJianyingProject, orderCanvasNodesForExport } from "./jianying-project";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

function videoNode(id: string, title: string, x: number, y: number, metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    return { id, type: CanvasNodeType.Video, title, position: { x, y }, width: 420, height: 236, metadata };
}

function connection(fromNodeId: string, toNodeId: string): CanvasConnection {
    return { id: `${fromNodeId}->${toNodeId}`, fromNodeId, toNodeId };
}

const ids = (nodes: CanvasNodeData[]) => nodes.map((node) => node.id);

describe("orderCanvasNodesForExport", () => {
    test("connection chain wins over title numbers", () => {
        const nodes = [videoNode("a", "镜03", 0, 0), videoNode("b", "镜01", 500, 0), videoNode("c", "镜02", 1000, 0)];
        const ordered = orderCanvasNodesForExport(nodes, [connection("a", "b"), connection("b", "c")]);
        expect(ids(ordered)).toEqual(["a", "b", "c"]);
    });

    test("title shot numbers order nodes without connections", () => {
        const nodes = [videoNode("a", "成片 · 03", 0, 0), videoNode("b", "成片 · 01", 500, 0), videoNode("c", "成片 · 02", 1000, 0)];
        expect(ids(orderCanvasNodesForExport(nodes, []))).toEqual(["b", "c", "a"]);
    });

    test("spatial reading order is the fallback (row bucket, then x)", () => {
        const nodes = [videoNode("right", "镜头", 500, 0), videoNode("left", "镜头", 0, 0), videoNode("below", "镜头", 0, 300)];
        expect(ids(orderCanvasNodesForExport(nodes, []))).toEqual(["left", "right", "below"]);
    });

    test("non-video nodes and their connections are ignored", () => {
        const text: CanvasNodeData = { id: "t", type: CanvasNodeType.Text, title: "镜00", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: {} };
        const nodes = [text, videoNode("b", "镜02", 500, 0), videoNode("a", "镜01", 0, 0)];
        expect(ids(orderCanvasNodesForExport(nodes, [connection("t", "b")]))).toEqual(["a", "b"]);
    });

    test("cycles fall back to appending the rest by the same key", () => {
        const nodes = [videoNode("a", "镜02", 0, 0), videoNode("b", "镜01", 500, 0), videoNode("c", "镜03", 1000, 0)];
        const ordered = orderCanvasNodesForExport(nodes, [connection("a", "b"), connection("b", "a")]);
        // c 无入边先出；a/b 成环，按镜号键追加 → b(01) 在 a(02) 前
        expect(ids(ordered)).toEqual(["c", "b", "a"]);
    });
});

describe("buildJianyingProject", () => {
    test("builds clips from stored metadata and sums the project", async () => {
        const nodes = [
            videoNode("b", "镜02", 500, 0, { storageKey: "video:b", durationMs: 6000, naturalWidth: 1280, naturalHeight: 720 }),
            videoNode("a", "镜01", 0, 0, { storageKey: "video:a", durationMs: 4000, naturalWidth: 1920, naturalHeight: 1080 }),
        ];
        const { project, skipped } = await buildJianyingProject(nodes, [], "短片");
        expect(skipped).toEqual([]);
        expect(project.fps).toBe(30);
        expect(project.width).toBe(1920);
        expect(project.height).toBe(1080);
        expect(project.durationSec).toBe(10);
        expect(project.clips.map((clip) => clip.nodeId)).toEqual(["a", "b"]);
        expect(project.clips[0]).toEqual({ nodeId: "a", title: "镜01", storageKey: "video:a", durationSec: 4, width: 1920, height: 1080 });
    });

    test("nodes without any source are skipped as having no material", async () => {
        const nodes = [videoNode("a", "镜01", 0, 0, {})];
        const { project, skipped } = await buildJianyingProject(nodes, [], "短片");
        expect(project.clips).toEqual([]);
        expect(project.width).toBe(0);
        expect(skipped).toEqual([{ nodeId: "a", title: "镜01", reason: "没有可用素材" }]);
    });

    test("nodes whose duration and size cannot be determined are skipped", async () => {
        // 测试环境没有可播放的媒体库/ DOM 探测结果，缺元数据的节点应进 skipped 而不是瞎凑。
        const nodes = [videoNode("a", "镜01", 0, 0, { storageKey: "video:missing" })];
        const { project, skipped } = await buildJianyingProject(nodes, [], "短片");
        expect(project.clips).toEqual([]);
        expect(skipped).toEqual([{ nodeId: "a", title: "镜01", reason: "缺少时长或尺寸" }]);
    });
});

function imageNode(id: string, title: string, x: number, y: number, metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    return { id, type: CanvasNodeType.Image, title, position: { x, y }, width: 420, height: 236, metadata };
}

function audioNode(id: string, title: string, x: number, y: number, metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    return { id, type: CanvasNodeType.Audio, title, position: { x, y }, width: 420, height: 120, metadata };
}

describe("orderCanvasNodesForExport with mixed media kinds", () => {
    test("connection chain orders video, image and audio nodes together", () => {
        const nodes = [imageNode("a", "镜03", 0, 0), videoNode("b", "镜01", 500, 0), audioNode("c", "镜02", 1000, 0)];
        const ordered = orderCanvasNodesForExport(nodes, [connection("a", "b"), connection("b", "c")]);
        expect(ids(ordered)).toEqual(["a", "b", "c"]);
    });
});

describe("buildJianyingProject with images and audio", () => {
    test("images join the main sequence as photo clips with the default duration, audio forms its own sequence", async () => {
        const nodes = [
            videoNode("v", "镜02", 500, 0, { storageKey: "video:v", durationMs: 6000, naturalWidth: 1920, naturalHeight: 1080 }),
            imageNode("p", "镜01", 0, 0, { storageKey: "image:p", naturalWidth: 1024, naturalHeight: 768 }),
            audioNode("a", "旁白", 1000, 0, { storageKey: "audio:a", durationMs: 12500 }),
        ];
        const { project, skipped } = await buildJianyingProject(nodes, [], "短片");
        expect(skipped).toEqual([]);
        // 主序列按定序混排：图片（镜01）在前、视频（镜02）在后；图片时长取默认 3 秒。
        expect(project.clips.map((clip) => clip.nodeId)).toEqual(["p", "v"]);
        expect(project.clips[0]).toEqual({ nodeId: "p", title: "镜01", storageKey: "image:p", durationSec: 3, width: 1024, height: 768, kind: "photo" });
        expect(project.durationSec).toBe(9);
        expect(project.width).toBe(1920);
        expect(project.height).toBe(1080);
        expect(project.audioClips).toEqual([{ nodeId: "a", title: "旁白", storageKey: "audio:a", durationSec: 12.5, width: 0, height: 0, kind: "audio" }]);
    });

    test("image clips take the primary image entry's storage key and size", async () => {
        const nodes = [
            imageNode("p", "定妆图", 0, 0, {
                images: [{ id: "i1", status: "success", content: "", storageKey: "image:main", naturalWidth: 800, naturalHeight: 600, bytes: 10, mimeType: "image/png" }],
                primaryImageId: "i1",
            }),
        ];
        const { project, skipped } = await buildJianyingProject(nodes, [], "短片");
        expect(skipped).toEqual([]);
        expect(project.clips[0].storageKey).toBe("image:main");
        expect(project.clips[0].width).toBe(800);
        expect(project.clips[0].height).toBe(600);
    });

    test("images whose size cannot be determined are skipped", async () => {
        const nodes = [imageNode("p", "镜01", 0, 0, { storageKey: "image:missing" })];
        const { project, skipped } = await buildJianyingProject(nodes, [], "短片");
        expect(project.clips).toEqual([]);
        expect(skipped).toEqual([{ nodeId: "p", title: "镜01", reason: "缺少图片尺寸" }]);
    });

    test("audio whose duration cannot be determined is skipped instead of assuming one", async () => {
        const nodes = [audioNode("a", "旁白", 0, 0, { storageKey: "audio:missing" })];
        const { project, skipped } = await buildJianyingProject(nodes, [], "短片");
        expect(project.audioClips).toEqual([]);
        expect(skipped).toEqual([{ nodeId: "a", title: "旁白", reason: "缺少时长" }]);
    });
});

import { buildProjectFromFilmSequence, mapTransitionForExport } from "./jianying-project";
import { assembleFilmSequence, type SequenceEdits } from "./sequence-model";
import type { StoryboardMirror } from "./storyboard-mirror";

describe("mapTransitionForExport", () => {
    test("five kinds map per target table with degradation flags", () => {
        expect(mapTransitionForExport("cut", "premiere")).toEqual({ mapped: null, degraded: false });
        expect(mapTransitionForExport("dissolve", "fcpxml")).toEqual({ mapped: "Cross Dissolve", degraded: false });
        expect(mapTransitionForExport("fade-black", "premiere")).toEqual({ mapped: "Dip to Black", degraded: false });
        expect(mapTransitionForExport("fade-white", "edl")).toEqual({ mapped: "D", degraded: true });
        expect(mapTransitionForExport("pixel-dissolve", "premiere")).toEqual({ mapped: "Pixel Dissolve", degraded: false });
        expect(mapTransitionForExport("pixel-dissolve", "fcpxml")).toEqual({ mapped: "Cross Dissolve", degraded: true });
        expect(mapTransitionForExport("dissolve", "jianying")).toEqual({ mapped: null, degraded: true });
    });
});

describe("buildProjectFromFilmSequence", () => {
    const mirror: StoryboardMirror = {
        version: 1,
        step: 3,
        confirmedSteps: [],
        shots: [
            { no: 1, id: "s1", state: "draft", title: "镜一", duration: 8, dialogue: "台词一", videoNodeId: "v1" },
            { no: 2, id: "s2", state: "draft", title: "镜二", duration: 4, videoNodeId: "v2" },
            { no: 3, id: "s3", state: "draft", title: "镜三", duration: 4, videoNodeId: "ghost" },
            { no: 4, id: "s4", state: "draft", title: "镜四", duration: 4, videoNodeId: "v4" },
        ],
    };
    const nodes: CanvasNodeData[] = [
        { id: "sb", type: CanvasNodeType.Text, title: "分镜表", position: { x: 0, y: 0 }, width: 320, height: 200, metadata: { storyboard: mirror } },
        videoNode("v1", "镜一产物", 0, 0, { storageKey: "video:v1", durationMs: 8000, naturalWidth: 1080, naturalHeight: 1920 }),
        videoNode("v2", "镜二产物", 500, 0, { storageKey: "video:v2", durationMs: 4000, naturalWidth: 1080, naturalHeight: 1920 }),
        videoNode("v4", "镜四产物", 1000, 0, { storageKey: "video:v4", durationMs: 4000, naturalWidth: 1080, naturalHeight: 1920 }),
    ];
    const edits: SequenceEdits = {
        version: 1,
        order: [],
        durationOverridesSec: {},
        disabledShotKeys: ["s4"],
        transitions: { s1: "fade-black" },
        clipEdits: { s1: { speed: 2, volume: 0.5, fadeInSec: 0.5 } },
        splits: { s1: [4] },
        disabledSegments: ["s1#1"],
        trackStates: {},
        detachedAudioShotKeys: ["s2"],
        textClips: [{ id: "t1", kind: "title", text: "片头", startSec: 0, durationSec: 2 }],
    };

    test("enabled segments become clips with edits; missing/disabled reported by name; detached audio aligned", () => {
        const film = assembleFilmSequence(nodes, edits)!;
        const { project, report } = buildProjectFromFilmSequence(film, nodes, "成片");
        // 镜一仅段1启用（源 0-4s，2 倍速 → 2s），镜二镜像时长被钳制下限 5s；镜三产物缺失、镜四停用不落轨
        expect(project.clips.map((clip) => [clip.title, clip.durationSec, clip.sourceStartSec, clip.speed])).toEqual([
            ["镜一", 2, 0, 2],
            ["镜二", 5, 0, 1],
        ]);
        expect(project.clips[0].transitionAfter).toBe("fade-black");
        expect(project.clips[0].volume).toBe(0.5);
        expect(project.missingReport).toEqual([{ key: "s3", no: 3, reason: "product-missing", enabled: true }]);
        const codes = report.map((entry) => entry.code);
        expect(codes).toContain("missing-product");
        expect(codes).toContain("shot-disabled");
        expect(codes).toContain("segment-disabled");
        expect(report.find((entry) => entry.code === "missing-product")!.message).toContain("第 3 镜");
        // 分离音轨对齐到镜二导出起点（2s），字幕按导出序列重排
        expect(project.audioClips).toHaveLength(1);
        expect(project.audioClips![0].startSec).toBe(2);
        expect(project.audioClips![0].detachedFromShotKey).toBe("s2");
        expect(project.subtitles).toEqual([{ clipNodeId: "v1", text: "台词一", speaker: undefined, startSec: 0, durationSec: 2 }]);
        expect(project.textClips).toHaveLength(1);
        expect(project.width).toBe(1080);
        expect(project.height).toBe(1920);
    });

    test("hidden video track skips shots with report; muted audio track mutes entries", () => {
        const hiddenEdits: SequenceEdits = { ...edits, disabledShotKeys: [], disabledSegments: [], tracks: { s2: 1 }, trackStates: { "video-1": { hidden: true }, audio: { muted: true } } };
        const film = assembleFilmSequence(nodes, hiddenEdits)!;
        const { project, report } = buildProjectFromFilmSequence(film, nodes, "成片");
        expect(project.clips.some((clip) => clip.shotKey === "s2")).toBe(false);
        expect(report.some((entry) => entry.code === "track-hidden" && entry.message.includes("第 2 镜"))).toBe(true);
        expect(report.some((entry) => entry.code === "track-muted")).toBe(true);
    });
});

import { validateExportSourceRanges } from "./jianying-project";

describe("A5 源区间越界检查", () => {
    const board = (shots: StoryboardMirror["shots"]): CanvasNodeData => ({ id: "sb", type: CanvasNodeType.Text, title: "分镜表", position: { x: 0, y: 0 }, width: 320, height: 200, metadata: { storyboard: { version: 1, step: 4, confirmedSteps: [], shots } } });

    test("5 秒素材搭配 12 秒分镜准确报镜号；0.5 倍速播放 10 秒允许；分割第二段源起点正确", () => {
        const nodes = [board([{ id: "s1", no: 1, state: "video_done", title: "长镜", duration: 12, videoNodeId: "v1" }]),
            videoNode("v1", "产物", 0, 0, { storageKey: "video:v1", durationMs: 5000, naturalWidth: 1280, naturalHeight: 720 })];
        const { project, report } = buildProjectFromFilmSequence(assembleFilmSequence(nodes)!, nodes, "成片");
        expect(report.some((e) => e.code === "source-out-of-range" && e.message.includes("第 1 镜"))).toBe(true);
        expect(validateExportSourceRanges(project).some((e) => e.code === "source-out-of-range")).toBe(true);

        const slowEdits: SequenceEdits = { version: 1, order: [], durationOverridesSec: { s1: 5 }, disabledShotKeys: [], transitions: {}, clipEdits: { s1: { speed: 0.5 } }, splits: { s1: [2] }, disabledSegments: [], trackStates: {}, detachedAudioShotKeys: [], textClips: [] };
        const slowNodes = [board([{ id: "s1", no: 1, state: "video_done", title: "慢镜", duration: 5, videoNodeId: "v1" }]), nodes[1]];
        const slow = buildProjectFromFilmSequence(assembleFilmSequence(slowNodes, slowEdits)!, slowNodes, "成片");
        expect(slow.project.clips.map((c) => [c.sourceStartSec, c.sourceDurationSec, c.durationSec])).toEqual([[0, 2, 4], [2, 3, 6]]);
        expect(validateExportSourceRanges(slow.project)).toEqual([]);
    });

    test("无实测时长明确报时长未核实，不假定源长", () => {
        const nodes = [board([{ id: "s1", no: 1, state: "video_done", title: "镜", duration: 5, videoNodeId: "v1" }]),
            videoNode("v1", "产物", 0, 0, { storageKey: "video:v1", naturalWidth: 1280, naturalHeight: 720 })];
        const { project } = buildProjectFromFilmSequence(assembleFilmSequence(nodes)!, nodes, "成片");
        expect(validateExportSourceRanges(project).some((e) => e.code === "source-duration-unverified" && e.message.includes("时长未核实"))).toBe(true);
    });
});
