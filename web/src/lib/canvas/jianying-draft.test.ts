// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildJianyingDraftFiles } from "./jianying-draft";
import type { JianyingProject } from "./jianying-project";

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
