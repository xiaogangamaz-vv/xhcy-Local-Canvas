// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildJianyingDraftFiles } from "./jianying-draft";
import { buildJianyingProject, type JianyingProject } from "./jianying-project";
import { assembleFilmSequence, type SequenceEdits } from "./sequence-model";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

/**
 * 「MP4 导出」覆盖说明（审计缺口项 3）：
 *
 * 产品当前没有 MP4 合成/编码导出管线——sequence-timeline-panel.tsx 明确写明
 * 「MP4 成片渲染不在一期」，全仓无 ffmpeg/WebCodecs/MediaRecorder 依赖，
 * 时间线面板也没有 MP4 导出入口。因此不存在可测的「MP4 导出任务状态流转」。
 * 本文件测的是 MP4 导出将来必然建于其上的两段真实管线在边界上的行为：
 *   1. 成片序列组装（sequence-model）：空时间线、单镜头、全停用；
 *   2. 导出工程组装（jianying-project / jianying-draft，与 MP4 同源的
 *      「节点 → 有序片段 → 打包文件」路径）：空选区、纯文本、无媒体、
 *      探测不到元数据时的报错显形（skipped 原因）。
 * 导出 zip 的成功/部分成功/失败状态流转在 jianying-export-flow.test.ts 里
 * 用 mock 的素材读取与下载层单独覆盖。
 */

function node(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return { type: CanvasNodeType.Text, title: partial.id, position: { x: 0, y: 0 }, width: 200, height: 120, metadata: {}, ...partial } as CanvasNodeData;
}

describe("buildJianyingProject boundaries (the assembly an MP4 export would reuse)", () => {
    test("empty canvas assembles to an empty project with zero totals and nothing skipped", async () => {
        const { project, skipped } = await buildJianyingProject([], [], "空项目");
        expect(project.clips).toEqual([]);
        expect(project.audioClips).toEqual([]);
        expect(project.durationSec).toBe(0);
        expect(project.width).toBe(0);
        expect(project.height).toBe(0);
        expect(skipped).toEqual([]);
    });

    test("a single video node with full metadata becomes exactly one clip and defines the totals", async () => {
        const video = node({
            id: "v1",
            type: CanvasNodeType.Video,
            title: "唯一片段",
            metadata: { status: "success", storageKey: "k1", durationMs: 4500, naturalWidth: 1280, naturalHeight: 720 },
        });
        const { project, skipped } = await buildJianyingProject([video], [], "单节点");
        expect(skipped).toEqual([]);
        expect(project.clips).toHaveLength(1);
        // 主序列视频片段不带 kind 字段（kind 只在 photo/audio 上出现，缺省即视频）。
        expect(project.clips[0]).toMatchObject({ nodeId: "v1", title: "唯一片段", durationSec: 4.5, width: 1280, height: 720 });
        expect(project.clips[0].kind).toBeUndefined();
        expect(project.durationSec).toBe(4.5);
        expect(project.width).toBe(1280);
        expect(project.height).toBe(720);
    });

    test("text-only canvas yields no clips; the text is accounted as an unaligned subtitle, not silently lost", async () => {
        const text = node({ id: "t1", type: CanvasNodeType.Text, title: "一句台词", metadata: { content: "你好，世界" } });
        const { project, skipped } = await buildJianyingProject([text], [], "纯文本");
        expect(project.clips).toEqual([]);
        expect(project.audioClips).toEqual([]);
        expect(skipped).toEqual([]);
        expect(project.unalignedSubtitleCount).toBe(1);
    });

    test("a video node whose metadata cannot be probed is skipped with an explicit reason", async () => {
        const video = node({
            id: "v-bad",
            type: CanvasNodeType.Video,
            title: "读不到元数据的视频",
            metadata: { status: "success", content: "https://invalid.example/x.mp4" },
        });
        const { project, skipped } = await buildJianyingProject([video], [], "坏素材");
        expect(project.clips).toEqual([]);
        expect(skipped).toEqual([{ nodeId: "v-bad", title: "读不到元数据的视频", reason: "缺少时长或尺寸" }]);
    });

    test("a media node with no source at all is skipped as having no material", async () => {
        const video = node({ id: "v-none", type: CanvasNodeType.Video, title: "空视频", metadata: { status: "success" } });
        const { project, skipped } = await buildJianyingProject([video], [], "无素材");
        expect(project.clips).toEqual([]);
        expect(skipped).toEqual([{ nodeId: "v-none", title: "空视频", reason: "没有可用素材" }]);
    });
});

describe("buildJianyingDraftFiles with an empty project", () => {
    test("still emits the four draft files with one empty video track and no segments", () => {
        const empty: JianyingProject = { name: "空", fps: 30, width: 0, height: 0, durationSec: 0, clips: [], audioClips: [] };
        const files = buildJianyingDraftFiles(empty, []);
        expect(files.map((file) => file.name)).toEqual(["draft_content.json", "draft_meta_info.json", "asset_manifest.json", "README.md"]);
        const content = JSON.parse(files[0].content) as { tracks: Array<{ type: string; segments: unknown[] }>; materials: { videos: unknown[] } };
        expect(content.tracks).toHaveLength(1);
        expect(content.tracks[0].type).toBe("video");
        expect(content.tracks[0].segments).toEqual([]);
        expect(content.materials.videos).toEqual([]);
    });
});

describe("assembleFilmSequence boundaries (timeline assembly under any future MP4 export)", () => {
    function storyboard(shots: Array<Record<string, unknown>>): CanvasNodeData {
        // 镜像形状与 sequence-model.test.ts 的工厂一致：metadata.storyboard 是
        // { version, step, confirmedSteps, shots }，宿主是文本节点。
        return node({
            id: "sb1",
            type: CanvasNodeType.Text,
            title: "分镜表",
            metadata: { storyboard: { version: 1, step: 3, confirmedSteps: [], shots } } as unknown as CanvasNodeData["metadata"],
        });
    }

    test("a single-shot storyboard assembles to a one-clip timeline starting at zero", () => {
        const film = assembleFilmSequence([storyboard([{ no: 1, id: "s1", duration: 7 }])]);
        expect(film).not.toBeNull();
        expect(film!.shots).toHaveLength(1);
        expect(film!.shots[0]).toMatchObject({ key: "s1", startSec: 0, durationSec: 7 });
        expect(film!.totalDurationSec).toBe(7);
        expect(film!.enabledShots).toBe(1);
    });

    test("with every shot disabled the timeline keeps its axis slots but totals drop to zero", () => {
        const edits: SequenceEdits = { version: 1, order: [], durationOverridesSec: {}, disabledShotKeys: ["s1", "s2"], transitions: {} };
        const film = assembleFilmSequence([storyboard([{ no: 1, id: "s1", duration: 5 }, { no: 2, id: "s2", duration: 6 }])], edits);
        expect(film).not.toBeNull();
        expect(film!.shots).toHaveLength(2);
        expect(film!.enabledShots).toBe(0);
        expect(film!.totalDurationSec).toBe(0);
        expect(film!.shots.every((clip) => clip.enabled === false)).toBe(true);
    });
});
