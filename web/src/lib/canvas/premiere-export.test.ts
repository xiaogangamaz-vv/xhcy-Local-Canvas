// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildPremierePackageFiles, buildPremiereSrt, buildPremiereXml } from "./premiere-export";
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
    audioClips: [{ nodeId: "a1", title: "旁白", storageKey: "audio:ccc", durationSec: 12, width: 0, height: 0, kind: "audio" }],
    subtitles: [
        { clipNodeId: "n1", text: "第一句台词" },
        { clipNodeId: "n2", text: "第二句台词" },
    ],
};
const resourcePaths = ["Resources/01-镜一-abc123.mp4", "Resources/02-镜二-def456.mp4", "Resources/03-旁白-789abc.mp3"];

const xmlOf = (proj: JianyingProject = project, paths: string[] = resourcePaths) => buildPremiereXml(proj, paths).xml;
/** 取出第 n 个（0 起）指定名字的元素块文本。 */
const block = (xml: string, tag: string, n: number) => xml.split(`<${tag}`).slice(1)[n] ?? "";

describe("buildPremiereXml", () => {
    test("emits an FCP7 xmeml document with a sequence at the project frame rate", () => {
        const xml = xmlOf();
        expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="5">')).toBe(true);
        expect(xml).toContain("<name>测试工程 Project</name>");
        expect(xml).toContain("<name>测试工程</name>");
        expect(xml).toContain("<timebase>30</timebase>");
        expect(xml).toContain("<ntsc>FALSE</ntsc>");
        expect(xml).toContain("<displayformat>NDF</displayformat>");
        // 序列总时长取主序列（10s）与音频序列（12s）的较大值：12s × 30fps = 360 帧
        expect(block(xml, "sequence", 0)).toContain("<duration>360</duration>");
        // 画幅取工程宽高
        expect(xml).toContain("<width>1920</width>");
        expect(xml).toContain("<height>1080</height>");
        expect(xml).toContain("<pixelaspectratio>square</pixelaspectratio>");
        // 音频格式：16bit / 48000Hz
        expect(xml).toContain("<depth>16</depth>");
        expect(xml).toContain("<samplerate>48000</samplerate>");
    });

    test("clipitems carry frame-accurate start/end/in/out accumulated in order", () => {
        const xml = xmlOf();
        const first = block(xml, "clipitem", 0);
        const second = block(xml, "clipitem", 1);
        // 镜一 4s → 0..120 帧；镜二 6s → 120..300 帧；in 恒 0，out 为片段帧数
        expect(first).toContain("<start>0</start>");
        expect(first).toContain("<end>120</end>");
        expect(first).toContain("<in>0</in>");
        expect(first).toContain("<out>120</out>");
        expect(first).toContain("<duration>120</duration>");
        expect(second).toContain("<start>120</start>");
        expect(second).toContain("<end>300</end>");
        expect(second).toContain("<out>180</out>");
        expect(second).toContain("<duration>180</duration>");
    });

    test("fractional durations round to whole frames and never produce zero-length clips", () => {
        const proj: JianyingProject = {
            ...project,
            clips: [{ nodeId: "x", title: "短镜", storageKey: "video:x", durationSec: 0.04, width: 640, height: 360 }],
            audioClips: [],
            subtitles: undefined,
        };
        const xml = xmlOf(proj, ["Resources/01-x.mp4"]);
        // 0.04s × 30 = 1.2 → 1 帧；end 至少比 start 大 1
        expect(block(xml, "clipitem", 0)).toContain("<end>1</end>");
        expect(block(xml, "clipitem", 0)).toContain("<out>1</out>");
    });

    test("files are defined in full once and referenced by id afterwards; pathurl is file://localhost with encoded segments", () => {
        const xml = xmlOf();
        const definitions = xml.match(/<file id="[^"]+">/g) ?? [];
        const references = xml.match(/<file id="[^"]+"\/>/g) ?? [];
        // 三个素材各定义一次；视频 file 被自带声音轨再引用一次
        expect(definitions.length).toBe(3);
        expect(references.length).toBe(2);
        expect(xml).toContain("<pathurl>file://localhost/Resources/01-%E9%95%9C%E4%B8%80-abc123.mp4</pathurl>");
        expect(xml).toContain("<name>01-镜一-abc123.mp4</name>");
        // file 时长是素材自身的帧数：镜一 4s → 120
        expect(block(xml, "file", 0)).toContain("<duration>120</duration>");
    });

    test("video clips get an embedded-sound audio track and standalone audio its own track", () => {
        const xml = xmlOf();
        // 序列级 <audio> 是行首 10 空格缩进（file 定义里的媒体段是 12 空格），带换行锚点切出序列音频区数轨道
        const audioSection = xml.split("\n          <audio>\n")[1];
        const tracks = audioSection.split("<track>").length - 1;
        expect(tracks).toBe(2);
        // 旁白片段：从 0 起，12s → 360 帧
        const narration = block(xml, "clipitem", 4);
        expect(narration).toContain("<name>旁白</name>");
        expect(narration).toContain("<start>0</start>");
        expect(narration).toContain("<end>360</end>");
        expect(narration).toContain("<mediatype>audio</mediatype>");
        expect(narration).toContain("<trackindex>1</trackindex>");
    });

    test("photo clips carry no audio in their file and no embedded-sound clipitem", () => {
        const proj: JianyingProject = {
            ...project,
            clips: [{ nodeId: "p1", title: "定格图", storageKey: "image:ppp", durationSec: 3, width: 1024, height: 768, kind: "photo" }],
            audioClips: [],
            subtitles: undefined,
        };
        const xml = xmlOf(proj, ["Resources/01-定格图.png"]);
        // 第一个 <media> 是该 file 的媒体段：只有 video、没有 audio
        const fileMedia = block(xml, "media", 0).split("</media>")[0];
        expect(fileMedia).toContain("<video>");
        expect(fileMedia).not.toContain("<audio>");
        expect(xml.split("\n          <audio>\n")[1].split("<track>").length - 1).toBe(0);
        expect(block(xml, "clipitem", 0)).toContain("<end>90</end>");
    });

    test("titles are XML-escaped", () => {
        const proj: JianyingProject = { ...project, clips: [{ ...project.clips[0], title: 'A<B>&"C"' }], audioClips: [], subtitles: undefined };
        const xml = xmlOf(proj, [resourcePaths[0]]);
        expect(xml).toContain("<name>A&lt;B&gt;&amp;&quot;C&quot;</name>");
        expect(xml).not.toContain("<name>A<B>");
    });

    test("clips without a resource path are listed as missing and the rest is re-laid contiguously", () => {
        const { xml, missingTitles } = buildPremiereXml(project, [resourcePaths[0], "", resourcePaths[2]]);
        expect(missingTitles).toEqual(["镜二"]);
        expect(xml).not.toContain("镜二");
        // 只剩镜一（4s）与旁白（12s）：序列时长取较大值 360 帧，镜一仍是 0..120
        expect(block(xml, "sequence", 0)).toContain("<duration>360</duration>");
        expect(block(xml, "clipitem", 0)).toContain("<end>120</end>");
        // 旁白缺路径时同样进清单
        expect(buildPremiereXml(project, [resourcePaths[0], resourcePaths[1], ""]).missingTitles).toEqual(["旁白"]);
    });
});

describe("buildPremiereSrt", () => {
    test("aligned subtitles become SRT entries spanning their clip ranges", () => {
        expect(buildPremiereSrt(project)).toBe("1\n00:00:00,000 --> 00:00:04,000\n第一句台词\n\n2\n00:00:04,000 --> 00:00:10,000\n第二句台词\n");
    });

    test("no aligned subtitles produces an empty string", () => {
        expect(buildPremiereSrt({ ...project, subtitles: undefined })).toBe("");
        expect(buildPremiereSrt({ ...project, subtitles: [{ clipNodeId: "ghost", text: "无处落" }] })).toBe("");
    });
});

describe("buildPremierePackageFiles", () => {
    test("produces xml, manifest and readme, plus srt only when subtitles exist", () => {
        const { files, missingTitles } = buildPremierePackageFiles(project, resourcePaths);
        expect(missingTitles).toEqual([]);
        expect(files.map((file) => file.name)).toEqual(["测试工程-premiere.xml", "asset_manifest.json", "README.md", "测试工程.srt"]);
        const manifest = JSON.parse(files[1].content);
        expect(manifest.assets).toEqual([
            { index: 0, type: "video", name: "镜一", nodeId: "n1", packedPath: resourcePaths[0] },
            { index: 1, type: "video", name: "镜二", nodeId: "n2", packedPath: resourcePaths[1] },
            { index: 2, type: "audio", name: "旁白", nodeId: "a1", packedPath: resourcePaths[2] },
        ]);
        expect(buildPremierePackageFiles({ ...project, subtitles: undefined }, resourcePaths).files.map((file) => file.name)).toEqual(["测试工程-premiere.xml", "asset_manifest.json", "README.md"]);
    });

    test("sequence frame follows the main kept clip, not a max-width/max-height mix or stale project size", () => {
        const mixed: JianyingProject = {
            ...project,
            width: 9999,
            height: 9999,
            clips: [
                { nodeId: "p1", title: "竖屏镜", storageKey: "video:ppp", durationSec: 4, width: 1080, height: 1920 },
                { nodeId: "l1", title: "横屏小镜", storageKey: "video:lll", durationSec: 4, width: 1280, height: 720 },
            ],
            audioClips: [],
            subtitles: undefined,
        };
        const xml = buildPremiereXml(mixed, ["Resources/01.mp4", "Resources/02.mp4"]).xml;
        const format = block(xml, "format", 0);
        expect(format).toContain("<width>1080</width>");
        expect(format).toContain("<height>1920</height>");
        // 主素材缺失被剔除后，画幅改跟剩余片段，不留过期画幅。
        const dropped = buildPremiereXml(mixed, ["", "Resources/02.mp4"]);
        expect(dropped.missingTitles).toEqual(["竖屏镜"]);
        expect(block(dropped.xml, "format", 0)).toContain("<width>1280</width>");
        expect(block(dropped.xml, "format", 0)).toContain("<height>720</height>");
    });
});

describe("timeline mapping in Premiere export", () => {
    const timeline: JianyingProject = {
        name: "时间线",
        fps: 30,
        width: 1920,
        height: 1080,
        durationSec: 7,
        clips: [
            { nodeId: "n1", title: "镜一", storageKey: "video:a", durationSec: 2, width: 1920, height: 1080, sourceStartSec: 4, sourceDurationSec: 4, speed: 2, volume: 0.5, fadeInSec: 0.5, transitionAfter: "pixel-dissolve" },
            { nodeId: "n2", title: "镜二", storageKey: "video:b", durationSec: 5, width: 1920, height: 1080, muted: true },
        ],
        audioClips: [{ nodeId: "a1", title: "静音旁白", storageKey: "audio:c", durationSec: 5, width: 0, height: 0, kind: "audio", muted: true }],
        textClips: [
            { id: "t1", kind: "subtitle", text: "文本字幕", startSec: 1, durationSec: 2 },
            { id: "t2", kind: "title", text: "片头", startSec: 0, durationSec: 2 },
        ],
    };
    const paths = ["Resources/01-a.mp4", "Resources/02-b.mp4", "Resources/03-c.mp3"];

    test("source in/out express segment and speed; pixel dissolve transitionitem lands between clips", () => {
        const { xml, report } = buildPremiereXml(timeline, paths);
        const first = block(xml, "clipitem", 0);
        expect(first).toContain("<in>120</in>");
        expect(first).toContain("<out>240</out>");
        expect(first).toContain("<end>60</end>");
        expect(xml).toContain("<transitionitem>");
        expect(xml).toContain("<effectid>Pixel Dissolve</effectid>");
        expect(report.some((entry) => entry.code === "speed-implied")).toBe(true);
        expect(report.some((entry) => entry.code === "fade-inferred")).toBe(true);
    });

    test("volume/fade become Audio Levels filter; muted clips skip audio with report", () => {
        const { xml, report } = buildPremiereXml(timeline, paths);
        expect(xml).toContain("<effectid>audiolevels</effectid>");
        expect(xml).toContain("<value>0.5</value>");
        expect(xml).not.toContain("静音旁白");
        expect(report.filter((entry) => entry.code === "clip-muted").length).toBe(2);
        expect(report.some((entry) => entry.code === "text-clip-not-carried" && entry.message.includes("片头"))).toBe(true);
    });

    test("subtitle text clips join the package SRT", () => {
        const { files } = buildPremierePackageFiles(timeline, paths);
        const srt = files.find((file) => file.name.endsWith(".srt"));
        expect(srt?.content).toContain("文本字幕");
        expect(srt?.content).not.toContain("片头");
    });
});
