// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildFcpxml, buildFcpxmlPackageFiles, fcpxmlTime, volumeToDb } from "./fcpxml-export";
import type { JianyingProject } from "./jianying-project";

/** 时间线工程：分割段（镜一两段）+ 变速/音量/淡化/静音 + 五种转场中的四种 + 分离音轨 + 文本片段。 */
const project: JianyingProject = {
    name: "时间线工程",
    fps: 30,
    width: 1080,
    height: 1920,
    durationSec: 11,
    clips: [
        { nodeId: "n1", title: "镜一·段1", storageKey: "video:aaa", durationSec: 2, width: 1080, height: 1920, sourceStartSec: 0, sourceDurationSec: 4, speed: 2, volume: 0.5, fadeInSec: 0.5 },
        { nodeId: "n1", title: "镜一·段2", storageKey: "video:aaa", durationSec: 2, width: 1080, height: 1920, sourceStartSec: 4, sourceDurationSec: 4, speed: 2, volume: 0.5, transitionAfter: "pixel-dissolve" },
        { nodeId: "n2", title: "镜二", storageKey: "video:bbb", durationSec: 4, width: 1920, height: 1080, muted: true, transitionAfter: "fade-black" },
        { nodeId: "n3", title: "镜三", storageKey: "video:ccc", durationSec: 3, width: 1920, height: 1080, transitionAfter: "dissolve" },
    ],
    audioClips: [{ nodeId: "n2", title: "镜2 音轨", storageKey: "video:bbb", durationSec: 4, width: 0, height: 0, kind: "audio", startSec: 4, detachedFromShotKey: "s2" }],
    subtitles: [{ clipNodeId: "n1", text: "第一句台词", startSec: 0, durationSec: 4 }],
    textClips: [
        { id: "t1", kind: "title", text: "片头标题", startSec: 0, durationSec: 2 },
        { id: "t2", kind: "subtitle", text: "文本字幕", startSec: 8, durationSec: 2 },
    ],
};
const paths = ["Resources/01-a.mp4", "Resources/02-a.mp4", "Resources/03-b.mp4", "Resources/04-c.mp4", "Resources/05-b.mp4"];

describe("fcpxmlTime / volumeToDb", () => {
    test("seconds become frame-rational times", () => {
        expect(fcpxmlTime(0, 30)).toBe("0s");
        expect(fcpxmlTime(2, 30)).toBe("60/30s");
        expect(fcpxmlTime(0.5, 30)).toBe("15/30s");
        expect(fcpxmlTime(-1, 30)).toBe("0s");
    });
    test("linear volume converts to dB with mute floor", () => {
        expect(volumeToDb(1)).toBe("0dB");
        expect(volumeToDb(0.5)).toBe("-6dB");
        expect(volumeToDb(0)).toBe("-96dB");
    });
});

describe("buildFcpxml", () => {
    test("emits fcpxml 1.10 with format following the main clip pair and relative asset src", () => {
        const { xml } = buildFcpxml(project, paths);
        expect(xml).toContain('<fcpxml version="1.10">');
        expect(xml).toContain('frameDuration="1/30s" width="1080" height="1920"');
        expect(xml).toContain('src="file://localhost/Resources/01-a.mp4"');
        expect(xml).not.toContain("/home/");
        expect(xml).toContain('<sequence format="r1" duration="330/30s"');
    });

    test("segments become asset-clips with source in-point and effective duration; speed via timeMap", () => {
        const { xml, report } = buildFcpxml(project, paths);
        expect(xml).toContain('name="镜一·段2" start="120/30s" duration="60/30s"');
        expect(xml).toContain('<timept time="60/30s" value="120/30s" interp="linear"/>');
        expect(report.some((entry) => entry.code === "speed-timemap")).toBe(true);
        // 音量 0.5 → -6dB；静音镜二 → -96dB 并报告
        expect(xml).toContain('<adjust-volume amount="-6dB"/>');
        expect(xml).toContain('<adjust-volume amount="-96dB"/>');
        expect(report.some((entry) => entry.code === "clip-muted" && entry.message.includes("镜二"))).toBe(true);
        // 淡入未映射进报告
        expect(report.some((entry) => entry.code === "fade-not-mapped")).toBe(true);
    });

    test("transitions map by table; pixel-dissolve degrades to Cross Dissolve with report", () => {
        const { xml, report } = buildFcpxml(project, paths);
        expect(xml).toContain('<transition name="Cross Dissolve"');
        expect(xml).toContain('<transition name="Fade to Black"');
        expect(report.some((entry) => entry.code === "transition-degraded" && entry.message.includes("像素溶解"))).toBe(true);
        expect(report.some((entry) => entry.code === "transition-effect-name-only")).toBe(true);
    });

    test("detached audio lands on lane -1 at the shot offset; dialogue/subtitle text become captions, title becomes title", () => {
        const { xml, report } = buildFcpxml(project, paths);
        expect(xml).toContain('lane="-1" offset="120/30s" name="镜2 音轨"');
        expect(xml).toContain("<caption");
        expect(xml).toContain("第一句台词");
        expect(xml).toContain("文本字幕");
        expect(xml).toContain("<title");
        expect(xml).toContain("片头标题");
        expect(report.some((entry) => entry.code === "text-clip-style-not-carried")).toBe(true);
    });

    test("missing resource paths are listed and reported, rest re-laid", () => {
        const { xml, missingTitles, report } = buildFcpxml(project, [paths[0], "", paths[2], paths[3], paths[4]]);
        expect(missingTitles).toEqual(["镜一·段2"]);
        expect(xml).not.toContain("镜一·段2");
        expect(report.some((entry) => entry.code === "media-unreadable")).toBe(true);
    });

    test("asset duration covers source in-point plus source duration (split segment regression)", () => {
        const { xml } = buildFcpxml(project, paths);
        // 段1 源 0+4s、段2 源 4+4s：asset 时长必须到源范围终点，不能只写源时长
        expect(xml).toContain('name="01-a.mp4" src="file://localhost/Resources/01-a.mp4" start="0s" duration="120/30s"');
        expect(xml).toContain('name="02-a.mp4" src="file://localhost/Resources/02-a.mp4" start="0s" duration="240/30s"');
        // 同一素材路径被两段共用时，asset 时长取两段源终点的最大值
        const shared = buildFcpxml(project, [paths[0], paths[0], paths[2], paths[3], paths[4]]).xml;
        expect(shared).toContain('name="01-a.mp4" src="file://localhost/Resources/01-a.mp4" start="0s" duration="240/30s"');
        expect(shared.match(/<asset /g)).toHaveLength(4);
    });

    test("every text-style-def id is unique and referenced exactly once", () => {
        const { xml } = buildFcpxml(project, paths);
        const defIds = [...xml.matchAll(/<text-style-def id="(ts\d+)">/g)].map((match) => match[1]);
        const refIds = [...xml.matchAll(/<text-style ref="(ts\d+)">/g)].map((match) => match[1]);
        // 台词 caption + subtitle 文本 caption + title = 3 份定义，id 不得重复（caption 36pt / title 48pt 不互相覆盖）
        expect(defIds).toHaveLength(3);
        expect(new Set(defIds).size).toBe(3);
        expect([...refIds].sort()).toEqual([...defIds].sort());
    });

    test("package files are fcpxml + manifest + readme stating unverified", () => {
        const { files } = buildFcpxmlPackageFiles(project, paths);
        expect(files.map((file) => file.name)).toEqual(["时间线工程.fcpxml", "asset_manifest.json", "README.md"]);
        expect(files[2].content).toContain("未经 Final Cut / Premiere / DaVinci 真机导入验证");
    });
});
