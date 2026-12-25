// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildJianyingDraftFiles, buildJianyingDraftPackage } from "./jianying-draft";
import { alignSubtitles, buildJianyingProject, type JianyingClip, type JianyingProject } from "./jianying-project";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

const project: JianyingProject = {
    name: "测试工程",
    fps: 30,
    width: 1920,
    height: 1080,
    durationSec: 10,
    clips: [
        { nodeId: "n1", title: "镜一", storageKey: "video:aaa", durationSec: 4, width: 1920, height: 1080 },
        { nodeId: "n2", title: "镜二", storageKey: "video:bbb", durationSec: 6, width: 1280, height: 720 },
    ],
};
const resourcePaths = ["Resources/01-镜一-abc123.mp4", "Resources/02-镜二-def456.mp4"];

function fileByName(name: string) {
    const file = buildJianyingDraftFiles(project, resourcePaths).find((item) => item.name === name);
    if (!file) throw new Error(`missing ${name}`);
    return file.content;
}

describe("buildJianyingDraftFiles", () => {
    test("produces the four draft files", () => {
        expect(buildJianyingDraftFiles(project, resourcePaths).map((file) => file.name)).toEqual(["draft_content.json", "draft_meta_info.json", "asset_manifest.json", "README.md"]);
    });

    test("draft_content.json carries the 5.9-anchored format constants", () => {
        const draft = JSON.parse(fileByName("draft_content.json"));
        expect(draft.version).toBe(360000);
        expect(draft.new_version).toBe("110.0.0");
        expect(draft.platform).toEqual({ app_id: 3704, app_source: "lv", app_version: "5.9.0", os: "windows" });
        expect(draft.fps).toBe(30);
        expect(draft.canvas_config).toEqual({ width: 1920, height: 1080, ratio: "original" });
        // 总时长按微秒写：10s → 10,000,000
        expect(draft.duration).toBe(10_000_000);
    });

    test("canvas_config follows the main clip as a pair, ignoring stale project size and never mixing max width/height", () => {
        const mixed: JianyingProject = {
            ...project,
            width: 9999,
            height: 9999,
            clips: [
                { nodeId: "p1", title: "竖屏镜", storageKey: "video:ppp", durationSec: 4, width: 1080, height: 1920 },
                { nodeId: "l1", title: "横屏小镜", storageKey: "video:lll", durationSec: 4, width: 1280, height: 720 },
            ],
        };
        const draft = JSON.parse(buildJianyingDraftFiles(mixed, resourcePaths).find((item) => item.name === "draft_content.json")!.content);
        expect(draft.canvas_config).toEqual({ width: 1080, height: 1920, ratio: "original" });
    });

    test("single video track, segments accumulate in order with microsecond ranges", () => {
        const draft = JSON.parse(fileByName("draft_content.json"));
        expect(draft.tracks.length).toBe(1);
        expect(draft.tracks[0].type).toBe("video");
        const segments = draft.tracks[0].segments;
        expect(segments.length).toBe(2);
        expect(segments[0].target_timerange).toEqual({ start: 0, duration: 4_000_000 });
        expect(segments[1].target_timerange).toEqual({ start: 4_000_000, duration: 6_000_000 });
        expect(segments[0].source_timerange).toEqual({ start: 0, duration: 4_000_000 });
        expect(segments[0].speed).toBe(1);
        expect(segments[0].volume).toBe(1);
        // 每片段一个 speed 素材，且被片段引用
        expect(draft.materials.speeds.length).toBe(2);
        expect(segments[0].extra_material_refs).toEqual([draft.materials.speeds[0].id]);
        expect(segments[0].material_id).toBe(draft.materials.videos[0].id);
    });

    test("materials use the given relative resource paths", () => {
        const draft = JSON.parse(fileByName("draft_content.json"));
        expect(draft.materials.videos.length).toBe(2);
        expect(draft.materials.videos[0].path).toBe(resourcePaths[0]);
        expect(draft.materials.videos[1].path).toBe(resourcePaths[1]);
        expect(draft.materials.videos[0].duration).toBe(4_000_000);
        expect(draft.materials.videos[0].check_flag).toBe(63487);
        expect(draft.materials.videos[0].category_name).toBe("local");
    });

    test("draft_meta_info file_Path entries match the material paths", () => {
        const draft = JSON.parse(fileByName("draft_content.json"));
        const meta = JSON.parse(fileByName("draft_meta_info.json"));
        expect(meta.tm_duration).toBe(draft.duration);
        const videoGroup = meta.draft_materials.find((group: { type: number }) => group.type === 0);
        expect(videoGroup.value.length).toBe(2);
        expect(videoGroup.value[0].file_Path).toBe(resourcePaths[0]);
        expect(videoGroup.value[1].file_Path).toBe(resourcePaths[1]);
        expect(videoGroup.value[0].metetype).toBe("video");
        expect(meta.draft_materials.filter((group: { value: unknown[] }) => group.value.length > 0).length).toBe(1);
    });

    test("manifest lists clip titles with their packed paths", () => {
        const manifest = JSON.parse(fileByName("asset_manifest.json"));
        expect(manifest.assets).toEqual([
            { index: 0, type: "video", name: "镜一", nodeId: "n1", packedPath: resourcePaths[0] },
            { index: 1, type: "video", name: "镜二", nodeId: "n2", packedPath: resourcePaths[1] },
        ]);
    });
});

const mixedProject: JianyingProject = {
    name: "混合工程",
    fps: 30,
    width: 1920,
    height: 1080,
    durationSec: 7,
    clips: [
        { nodeId: "v1", title: "镜一", storageKey: "video:aaa", durationSec: 4, width: 1920, height: 1080 },
        { nodeId: "p1", title: "定格图", storageKey: "image:bbb", durationSec: 3, width: 1024, height: 768, kind: "photo" },
    ],
    audioClips: [{ nodeId: "a1", title: "旁白", storageKey: "audio:ccc", durationSec: 12, width: 0, height: 0, kind: "audio" }],
};
const mixedPaths = ["Resources/01-镜一-abc123.mp4", "Resources/02-定格图-def456.png", "Resources/03-旁白-789abc.mp3"];

function mixedFileByName(name: string) {
    const file = buildJianyingDraftFiles(mixedProject, mixedPaths).find((item) => item.name === name);
    if (!file) throw new Error(`missing ${name}`);
    return file.content;
}

describe("buildJianyingDraftFiles with photo and audio clips", () => {
    test("photo clips become photo materials on the video track, laid after the video clip", () => {
        const draft = JSON.parse(mixedFileByName("draft_content.json"));
        expect(draft.materials.videos.length).toBe(2);
        expect(draft.materials.videos[0].type).toBe("video");
        expect(draft.materials.videos[1].type).toBe("photo");
        expect(draft.materials.videos[1].path).toBe(mixedPaths[1]);
        expect(draft.materials.videos[1].duration).toBe(3_000_000);
        const segments = draft.tracks[0].segments;
        expect(segments.length).toBe(2);
        expect(segments[1].target_timerange).toEqual({ start: 4_000_000, duration: 3_000_000 });
        expect(segments[1].material_id).toBe(draft.materials.videos[1].id);
    });

    test("audio clips become extract_music materials and a second track laid from zero", () => {
        const draft = JSON.parse(mixedFileByName("draft_content.json"));
        expect(draft.materials.audios.length).toBe(1);
        const audio = draft.materials.audios[0];
        expect(audio.type).toBe("extract_music");
        expect(audio.name).toBe("旁白");
        expect(audio.path).toBe(mixedPaths[2]);
        expect(audio.duration).toBe(12_000_000);
        expect(audio.check_flag).toBe(1);
        expect(audio.local_material_id).toBe(audio.id);
        expect(audio.music_id).toBe(audio.id);
        expect(draft.tracks.length).toBe(2);
        expect(draft.tracks[1].type).toBe("audio");
        const segments = draft.tracks[1].segments;
        expect(segments.length).toBe(1);
        expect(segments[0].target_timerange).toEqual({ start: 0, duration: 12_000_000 });
        expect(segments[0].source_timerange).toEqual({ start: 0, duration: 12_000_000 });
        expect(segments[0].material_id).toBe(audio.id);
        expect(segments[0].clip).toBeNull();
        // 草稿总时长取主序列（7s）与音频序列（12s）的较大值
        expect(draft.duration).toBe(12_000_000);
    });

    test("meta lists all three kinds in the local group with matching paths", () => {
        const meta = JSON.parse(mixedFileByName("draft_meta_info.json"));
        expect(meta.tm_duration).toBe(12_000_000);
        const localGroup = meta.draft_materials.find((group: { type: number }) => group.type === 0);
        expect(localGroup.value.map((entry: { metetype: string }) => entry.metetype)).toEqual(["video", "photo", "music"]);
        expect(localGroup.value.map((entry: { file_Path: string }) => entry.file_Path)).toEqual(mixedPaths);
    });

    test("manifest records the kind of every packed asset", () => {
        const manifest = JSON.parse(mixedFileByName("asset_manifest.json"));
        expect(manifest.assets).toEqual([
            { index: 0, type: "video", name: "镜一", nodeId: "v1", packedPath: mixedPaths[0] },
            { index: 1, type: "photo", name: "定格图", nodeId: "p1", packedPath: mixedPaths[1] },
            { index: 2, type: "audio", name: "旁白", nodeId: "a1", packedPath: mixedPaths[2] },
        ]);
    });
});

const clip = (nodeId: string): JianyingClip => ({ nodeId, title: nodeId, storageKey: `video:${nodeId}`, durationSec: 4, width: 1920, height: 1080 });
const conn = (fromNodeId: string, toNodeId: string): CanvasConnection => ({ id: `${fromNodeId}->${toNodeId}`, fromNodeId, toNodeId });

describe("alignSubtitles", () => {
    const clips = [clip("v1"), clip("v2"), clip("v3")];

    test("connection-linked text wins over order pairing, in either direction", () => {
        const { subtitles, unalignedCount } = alignSubtitles(
            clips,
            [
                { nodeId: "t1", text: "给镜三的台词" },
                { nodeId: "t2", text: "给镜一的台词" },
            ],
            [conn("t1", "v3"), conn("v1", "t2")],
        );
        expect(unalignedCount).toBe(0);
        expect(subtitles).toEqual([
            { clipNodeId: "v1", text: "给镜一的台词" },
            { clipNodeId: "v3", text: "给镜三的台词" },
        ]);
    });

    test("unlinked texts pair in order with the clips that still have no line", () => {
        const { subtitles, unalignedCount } = alignSubtitles(
            clips,
            [
                { nodeId: "t1", text: "连线台词" },
                { nodeId: "t2", text: "顺序台词一" },
                { nodeId: "t3", text: "顺序台词二" },
            ],
            [conn("t1", "v2")],
        );
        expect(unalignedCount).toBe(0);
        // t1 占住 v2；t2/t3 按顺序配给剩下的 v1、v3
        expect(subtitles).toEqual([
            { clipNodeId: "v1", text: "顺序台词一" },
            { clipNodeId: "v2", text: "连线台词" },
            { clipNodeId: "v3", text: "顺序台词二" },
        ]);
    });

    test("texts that cannot be paired are counted, not dropped silently", () => {
        const { subtitles, unalignedCount } = alignSubtitles(
            [clip("v1")],
            [
                { nodeId: "t1", text: "有镜可配" },
                { nodeId: "t2", text: "多出来的" },
                { nodeId: "t3", text: "也多出来" },
            ],
            [],
        );
        expect(subtitles).toEqual([{ clipNodeId: "v1", text: "有镜可配" }]);
        expect(unalignedCount).toBe(2);
    });

    test("several texts linked to one clip join with newlines in input order", () => {
        const { subtitles } = alignSubtitles(
            clips,
            [
                { nodeId: "t1", text: "上句" },
                { nodeId: "t2", text: "下句" },
            ],
            [conn("t2", "v1"), conn("t1", "v1")],
        );
        expect(subtitles).toEqual([{ clipNodeId: "v1", text: "上句\n下句" }]);
    });

    test("a text linked to several clips takes the earliest one in sequence order", () => {
        const { subtitles } = alignSubtitles(clips, [{ nodeId: "t1", text: "台词" }], [conn("t1", "v3"), conn("t1", "v2")]);
        expect(subtitles).toEqual([{ clipNodeId: "v2", text: "台词" }]);
    });
});

describe("subtitle track in the jianying draft", () => {
    const subtitledProject: JianyingProject = {
        ...project,
        subtitles: [
            { clipNodeId: "n1", text: "第一句台词" },
            { clipNodeId: "n2", text: "第二句台词" },
            { clipNodeId: "ghost", text: "对不上任何片段" },
        ],
        unalignedSubtitleCount: 1,
    };
    const subtitledDraft = () => JSON.parse(buildJianyingDraftFiles(subtitledProject, resourcePaths).find((file) => file.name === "draft_content.json")!.content);

    test("aligned subtitles become a text track spanning their clip ranges", () => {
        const draft = subtitledDraft();
        expect(draft.tracks.length).toBe(2);
        const textTrack = draft.tracks[1];
        expect(textTrack.type).toBe("text");
        // 对不上片段的字幕（ghost）不落轨
        expect(textTrack.segments.length).toBe(2);
        expect(textTrack.segments[0].target_timerange).toEqual({ start: 0, duration: 4_000_000 });
        expect(textTrack.segments[1].target_timerange).toEqual({ start: 4_000_000, duration: 6_000_000 });
        expect(textTrack.segments[0].render_index).toBe(15000);
        expect(textTrack.segments[0].source_timerange).toBeNull();
        expect(textTrack.segments[0].material_id).toBe(draft.materials.texts[0].id);
    });

    test("text materials carry the line text with a full-range white style", () => {
        const draft = subtitledDraft();
        expect(draft.materials.texts.length).toBe(2);
        const material = draft.materials.texts[0];
        expect(material.type).toBe("text");
        expect(material.check_flag).toBe(7);
        const content = JSON.parse(material.content);
        expect(content.text).toBe("第一句台词");
        expect(content.styles[0].range).toEqual([0, 5]);
        expect(content.styles[0].fill.content.solid.color).toEqual([1, 1, 1]);
    });

    test("no subtitles means no text track and empty text materials", () => {
        const draft = JSON.parse(fileByName("draft_content.json"));
        expect(draft.tracks.map((track: { type: string }) => track.type)).toEqual(["video"]);
        expect(draft.materials.texts).toEqual([]);
    });
});

describe("buildJianyingProject subtitle alignment from canvas nodes", () => {
    const video = (id: string, title: string, x: number): CanvasNodeData => ({
        id,
        type: CanvasNodeType.Video,
        title,
        position: { x, y: 0 },
        width: 420,
        height: 236,
        metadata: { storageKey: `video:${id}`, durationMs: 4000, naturalWidth: 1920, naturalHeight: 1080 },
    });
    const text = (id: string, title: string, x: number, content: string): CanvasNodeData => ({
        id,
        type: CanvasNodeType.Text,
        title,
        position: { x, y: 300 },
        width: 340,
        height: 240,
        metadata: { content },
    });

    test("text nodes align by connection first, then by export order", async () => {
        const nodes = [video("v1", "镜01", 0), video("v2", "镜02", 500), text("t1", "台词", 0, "  连给镜二  "), text("t2", "台词", 500, "顺序给镜一")];
        const { project: built } = await buildJianyingProject(nodes, [conn("t1", "v2")], "短片");
        expect(built.unalignedSubtitleCount).toBe(0);
        // 正文会 trim；t1 连线归 v2，t2 顺序兜底归 v1
        expect(built.subtitles).toEqual([
            { clipNodeId: "v1", text: "顺序给镜一" },
            { clipNodeId: "v2", text: "连给镜二" },
        ]);
    });

    test("empty text nodes are ignored and leftover texts are counted on the project", async () => {
        const nodes = [video("v1", "镜01", 0), text("t1", "台词", 0, "   "), text("t2", "台词", 100, "第一句"), text("t3", "台词", 200, "没镜可配")];
        const { project: built } = await buildJianyingProject(nodes, [], "短片");
        expect(built.subtitles).toEqual([{ clipNodeId: "v1", text: "第一句" }]);
        expect(built.unalignedSubtitleCount).toBe(1);
    });

    test("projects without text nodes carry no subtitle fields", async () => {
        const { project: built } = await buildJianyingProject([video("v1", "镜01", 0)], [], "短片");
        expect(built.subtitles).toBeUndefined();
        expect(built.unalignedSubtitleCount).toBeUndefined();
    });
});

import { buildJianyingDraftPackage } from "./jianying-draft";

describe("timeline mapping in jianying draft", () => {
    const timeline: JianyingProject = {
        name: "时间线",
        fps: 30,
        width: 1080,
        height: 1920,
        durationSec: 6,
        clips: [
            { nodeId: "n1", title: "镜一·段2", storageKey: "video:a", durationSec: 2, width: 1080, height: 1920, sourceStartSec: 4, sourceDurationSec: 4, speed: 2, volume: 0.5, fadeOutSec: 1, transitionAfter: "dissolve" },
            { nodeId: "n2", title: "镜二", storageKey: "video:b", durationSec: 4, width: 1080, height: 1920, muted: true },
        ],
        audioClips: [{ nodeId: "n2", title: "镜2 音轨", storageKey: "video:b", durationSec: 4, width: 0, height: 0, kind: "audio", startSec: 2, detachedFromShotKey: "s2" }],
        subtitles: [{ clipNodeId: "n1", text: "台词", startSec: 0, durationSec: 2 }],
        textClips: [{ id: "t1", kind: "title", text: "片头", startSec: 0, durationSec: 2 }],
    };
    const paths = ["Resources/01-a.mp4", "Resources/02-b.mp4", "Resources/03-b.mp4"];

    test("segment source range, speed, volume, mute and fade material are written", () => {
        const { files, report } = buildJianyingDraftPackage(timeline, paths);
        const draft = JSON.parse(files.find((file) => file.name === "draft_content.json")!.content);
        const segments = draft.tracks[0].segments;
        expect(segments[0].source_timerange).toEqual({ start: 4_000_000, duration: 4_000_000 });
        expect(segments[0].target_timerange).toEqual({ start: 0, duration: 2_000_000 });
        expect(segments[0].speed).toBe(2);
        expect(segments[0].volume).toBe(0.5);
        expect(draft.materials.speeds[0].speed).toBe(2);
        expect(draft.materials.audio_fades).toHaveLength(1);
        expect(draft.materials.audio_fades[0].fade_out_duration).toBe(1_000_000);
        expect(segments[0].extra_material_refs).toContain(draft.materials.audio_fades[0].id);
        expect(segments[1].volume).toBe(0);
        // 分离音轨按显式起点落位；文本轨含台词 + 片头两段
        const audioTrack = draft.tracks.find((track: { type: string }) => track.type === "audio");
        expect(audioTrack.segments[0].target_timerange).toEqual({ start: 2_000_000, duration: 4_000_000 });
        const textTrack = draft.tracks.find((track: { type: string }) => track.type === "text");
        expect(textTrack.segments).toHaveLength(2);
        // 转场降级硬切 + 淡化推断 + 文本样式未带，逐条报告
        expect(report.some((entry) => entry.code === "transition-degraded" && entry.message.includes("溶解"))).toBe(true);
        expect(report.some((entry) => entry.code === "fade-inferred")).toBe(true);
        expect(report.some((entry) => entry.code === "text-clip-style-not-carried")).toBe(true);
    });

    test("draft_meta_info material durations equal draft_content materials (source-range end, not effective duration)", () => {
        for (const target of ["jianying", "capcut"] as const) {
            const { files } = buildJianyingDraftPackage(timeline, paths, target);
            const draft = JSON.parse(files.find((file) => file.name === "draft_content.json")!.content);
            const meta = JSON.parse(files.find((file) => file.name === "draft_meta_info.json")!.content);
            const materialDurations = [...draft.materials.videos, ...draft.materials.audios].map((material: { duration: number }) => material.duration);
            const metaDurations = meta.draft_materials[0].value.map((entry: { duration: number }) => entry.duration);
            // 段2 源 4+4=8s（有效 2s）、镜二 4s、分离音轨 4s：两处必须逐项同值
            expect(materialDurations).toEqual([8_000_000, 4_000_000, 4_000_000]);
            expect(metaDurations).toEqual(materialDurations);
        }
    });

    test("capcut target reuses draft structure but README and report state unverified", () => {
        const { files, report } = buildJianyingDraftPackage(timeline, paths, "capcut");
        expect(files.map((file) => file.name)).toEqual(["draft_content.json", "draft_meta_info.json", "asset_manifest.json", "README.md"]);
        expect(files[3].content).toContain("按剪映草稿格式导出，未在 CapCut 实测");
        expect(report.some((entry) => entry.code === "capcut-unverified")).toBe(true);
    });
});

describe("C3 asset_manifest 交付追溯", () => {
    test("保留既有字段并补充 shotId/slotId/storageKey/deliveryPath 与 delivery 清单", () => {
        const adoptedProject: JianyingProject = {
            ...project,
            clips: project.clips.map((clip, index) => ({ ...clip, shotKey: `shot-${index + 1}`, shotNo: index + 1, sourceStartSec: 0, sourceDurationSec: clip.durationSec, sourceMediaDurationSec: clip.durationSec })),
        };
        const delivery = {
            version: 1 as const,
            projectId: "p1",
            boardNodeId: "board",
            generatedAt: "2026-12-25T00:00:00.000Z",
            rows: adoptedProject.clips.map((clip, index) => ({
                projectId: "p1",
                boardNodeId: "board",
                shotId: `shot-${index + 1}`,
                shotNo: index + 1,
                order: index,
                nodeId: clip.nodeId,
                slotId: `s${index + 1}-2`,
                storageKey: clip.storageKey,
                path: `00${index + 1}-镜.mp4`,
                durationMs: clip.durationSec * 1000,
                segments: [{ startMs: 0, endMs: clip.durationSec * 1000 }],
            })),
            problems: [],
            sharedMedia: [],
        };
        const { files } = buildJianyingDraftPackage(adoptedProject, resourcePaths, "jianying", delivery);
        const manifest = JSON.parse(files.find((file) => file.name === "asset_manifest.json")!.content);
        expect(manifest.generatedBy).toBe("xhcy-canvas");
        expect(manifest.assets[0]).toMatchObject({ index: 0, nodeId: "n1", packedPath: resourcePaths[0], shotId: "shot-1", slotId: "s1-2", storageKey: "video:aaa", deliveryPath: "001-镜.mp4" });
        expect(manifest.delivery.rows).toHaveLength(2);
        expect(JSON.stringify(manifest)).not.toContain("blob:");
    });
});
