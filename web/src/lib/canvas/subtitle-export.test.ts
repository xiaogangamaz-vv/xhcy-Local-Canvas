// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, mock, test } from "bun:test";

import type { JianyingProject } from "./jianying-project";

// downloadSubtitleSrt 的下载落点换替身（mock 须在 subtitle-export 导入前注册）。
const saveCalls: string[] = [];
mock.module("file-saver", () => ({
    saveAs: (_blob: Blob, name: string) => {
        saveCalls.push(name);
    },
}));
const { buildSrtText, buildSubtitleSrt, downloadSubtitleSrt, srtTimestamp } = await import("./subtitle-export");

const project: JianyingProject = {
    name: "字幕工程",
    fps: 30,
    width: 1920,
    height: 1080,
    durationSec: 10,
    clips: [
        { nodeId: "n1", title: "镜一", storageKey: "video:aaa", durationSec: 4, width: 1920, height: 1080 },
        { nodeId: "n2", title: "镜二", storageKey: "video:bbb", durationSec: 6, width: 1920, height: 1080 },
    ],
    subtitles: [
        { clipNodeId: "n2", text: "第二句", startSec: 4, durationSec: 6 },
        { clipNodeId: "n1", text: "第一句", startSec: 0, durationSec: 4 },
    ],
    textClips: [
        { id: "t1", kind: "subtitle", text: "文本字幕", startSec: 2, durationSec: 1.5 },
        { id: "t2", kind: "title", text: "片头", startSec: 0, durationSec: 2 },
        { id: "t3", kind: "annotation", text: "标注", startSec: 5, durationSec: 1 },
    ],
};

describe("srtTimestamp / buildSrtText", () => {
    test("standard SRT timestamp format", () => {
        expect(srtTimestamp(0)).toBe("00:00:00,000");
        expect(srtTimestamp(3661.5)).toBe("01:01:01,500");
        expect(srtTimestamp(-1)).toBe("00:00:00,000");
    });
    test("cues sorted by start and numbered; empty gives empty string", () => {
        expect(buildSrtText([])).toBe("");
        expect(
            buildSrtText([
                { startSec: 4, endSec: 6, text: "后" },
                { startSec: 0, endSec: 2, text: "先" },
            ]),
        ).toBe("1\n00:00:00,000 --> 00:00:02,000\n先\n\n2\n00:00:04,000 --> 00:00:06,000\n后\n");
    });
});

describe("buildSubtitleSrt", () => {
    test("dialogue cues merge with subtitle text clips, sorted; title/annotation reported by name", () => {
        const { srt, cueCount, report } = buildSubtitleSrt(project);
        expect(cueCount).toBe(3);
        expect(srt).toBe("1\n00:00:00,000 --> 00:00:04,000\n第一句\n\n2\n00:00:02,000 --> 00:00:03,500\n文本字幕\n\n3\n00:00:04,000 --> 00:00:10,000\n第二句\n");
        const named = report.filter((entry) => entry.code === "text-clip-not-subtitle").map((entry) => entry.message);
        expect(named.length).toBe(2);
        expect(named[0]).toContain("片头");
        expect(named[1]).toContain("标注");
    });

    test("subtitles without explicit timing fall back to aligned clip ranges", () => {
        const legacy: JianyingProject = { ...project, subtitles: [{ clipNodeId: "n2", text: "对齐台词" }], textClips: undefined };
        expect(buildSubtitleSrt(legacy).srt).toBe("1\n00:00:04,000 --> 00:00:10,000\n对齐台词\n");
    });

    test("unaligned subtitle reported, not silently dropped", () => {
        const ghost: JianyingProject = { ...project, subtitles: [{ clipNodeId: "ghost", text: "无处落" }], textClips: undefined };
        const { srt, report } = buildSubtitleSrt(ghost);
        expect(srt).toBe("");
        expect(report.some((entry) => entry.code === "subtitle-unaligned")).toBe(true);
    });

    test("download report carries assembly report first, like the other five formats", () => {
        const withAssembly: JianyingProject = {
            ...project,
            exportReport: [
                { code: "subtitle-shot-skipped", message: "「缺失镜头」台词已跳过" },
                { code: "text-clip-timing-axis", message: "文本片段时间轴错位警告" },
            ],
        };
        const { cueCount, report } = downloadSubtitleSrt(withAssembly, "字幕工程");
        expect(cueCount).toBe(3);
        expect(saveCalls).toEqual(["字幕工程.srt"]);
        expect(report.slice(0, 2).map((entry) => entry.code)).toEqual(["subtitle-shot-skipped", "text-clip-timing-axis"]);
        expect(report.filter((entry) => entry.code === "text-clip-not-subtitle")).toHaveLength(2);
    });
});
