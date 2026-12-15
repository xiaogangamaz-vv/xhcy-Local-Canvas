// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildEdl, edlReelName, framesToTimecode, secondsToTimecode } from "./edl-export";
import type { JianyingProject } from "./jianying-project";

const project: JianyingProject = {
    name: "时间线工程",
    fps: 30,
    width: 1920,
    height: 1080,
    durationSec: 10,
    clips: [
        { nodeId: "n1", title: "镜一", storageKey: "video:aaa", durationSec: 4, width: 1920, height: 1080, transitionAfter: "dissolve" },
        { nodeId: "n2", title: "镜二", storageKey: "video:bbb", durationSec: 3, width: 1920, height: 1080, sourceStartSec: 2, sourceDurationSec: 6, speed: 2, muted: true, transitionAfter: "fade-white" },
        { nodeId: "n3", title: "镜三", storageKey: "video:ccc", durationSec: 3, width: 1920, height: 1080, volume: 0.5, fadeOutSec: 1 },
    ],
    audioClips: [
        { nodeId: "a1", title: "旁白", storageKey: "audio:ddd", durationSec: 5, width: 0, height: 0, kind: "audio" },
        { nodeId: "a2", title: "静音音轨", storageKey: "audio:eee", durationSec: 5, width: 0, height: 0, kind: "audio", muted: true },
    ],
    subtitles: [{ clipNodeId: "n1", text: "台词", startSec: 0, durationSec: 4 }],
    textClips: [{ id: "t1", kind: "title", text: "标题", startSec: 0, durationSec: 2 }],
};
const paths = ["Resources/01-a.mp4", "Resources/02-b.mp4", "Resources/03-c.mp4", "Resources/04-d.mp3", "Resources/05-e.mp3"];

describe("timecode conversion", () => {
    test("frames and seconds convert to non-drop timecode", () => {
        expect(framesToTimecode(0, 30)).toBe("00:00:00:00");
        expect(framesToTimecode(30, 30)).toBe("00:00:01:00");
        expect(framesToTimecode(30 * 3661 + 15, 30)).toBe("01:01:01:15");
        expect(secondsToTimecode(4.5, 30)).toBe("00:00:04:15");
        expect(secondsToTimecode(-2, 30)).toBe("00:00:00:00");
    });
    test("reel name derives from packed file name", () => {
        expect(edlReelName("Resources/01-镜一-abc123.mp4")).toBe("01____ABC123");
        expect(edlReelName("Resources/clip.mp4")).toBe("CLIP");
    });
});

describe("buildEdl", () => {
    test("CMX3600 header and video events with source/record timecodes", () => {
        const { edl } = buildEdl(project, paths);
        expect(edl.startsWith("TITLE: 时间线工程\nFCM: NON-DROP FRAME")).toBe(true);
        // 镜一：C 切入，源 0-4s，记录 0-4s，带自带声 VA
        expect(edl).toMatch(/001\s+01_A\s+VA\s+C\s+00:00:00:00 00:00:04:00 00:00:00:00 00:00:04:00/);
        // 镜二：前镜溶解 → D 015；源入点 2s、源长 6s（变速），记录 4-7s；静音 → 纯 V
        expect(edl).toMatch(/002\s+02_B\s+V\s+D 015\s+00:00:02:00 00:00:08:00 00:00:04:00 00:00:07:00/);
        expect(edl).toContain("* TRANSITION: DISSOLVE 15 FRAMES");
        expect(edl).toContain("* FROM CLIP NAME: 镜二");
    });

    test("fade-white degrades to dissolve marker with report; speed/volume/fade reported", () => {
        const { edl, report } = buildEdl(project, paths);
        // 镜三事件带 D 标记（白场降级）
        expect(edl).toMatch(/003\s+03_C\s+VA\s+D 015/);
        expect(report.some((entry) => entry.code === "transition-degraded" && entry.message.includes("白场"))).toBe(true);
        expect(report.some((entry) => entry.code === "speed-implied")).toBe(true);
        expect(report.some((entry) => entry.code === "volume-not-mapped")).toBe(true);
        expect(report.some((entry) => entry.code === "fade-not-mapped")).toBe(true);
    });

    test("standalone audio gets A channel event; muted audio skipped with report; subtitles/text reported", () => {
        const { edl, report } = buildEdl(project, paths);
        expect(edl).toMatch(/004\s+04_D\s+A\s+C\s+00:00:00:00 00:00:05:00 00:00:00:00 00:00:05:00/);
        expect(edl).not.toContain("静音音轨");
        expect(report.some((entry) => entry.code === "clip-muted" && entry.message.includes("静音音轨"))).toBe(true);
        expect(report.some((entry) => entry.code === "subtitles-not-in-edl")).toBe(true);
        expect(report.some((entry) => entry.code === "text-clip-not-in-edl")).toBe(true);
    });

    test("missing paths listed, not silent", () => {
        const { missingTitles, report } = buildEdl(project, [paths[0], "", paths[2], paths[3], paths[4]]);
        expect(missingTitles).toEqual(["镜二"]);
        expect(report.some((entry) => entry.code === "media-unreadable")).toBe(true);
    });
});
