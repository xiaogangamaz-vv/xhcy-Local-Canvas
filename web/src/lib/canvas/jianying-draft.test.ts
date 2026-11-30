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
