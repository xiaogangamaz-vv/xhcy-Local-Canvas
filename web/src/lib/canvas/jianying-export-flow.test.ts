// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { beforeEach, describe, expect, mock, test } from "bun:test";

import type { JianyingClip, JianyingProject } from "./jianying-project";

/**
 * 导出任务的状态流转（成功 / 部分成功 / 失败显形）。
 *
 * 产品没有 MP4 编码管线（见 export-pipeline-boundaries.test.ts 的说明），
 * 现有唯一的「组装 → 取素材 → 打包下载」导出任务是剪映草稿导出
 * exportJianyingDraftZip。本文件把它的三个外部依赖换成测试替身：
 * getMediaBlob（素材字节来源，等价于假媒体端点）、createZip（打包器）、
 * saveAs（下载落点）。被测的是导出函数本体的真实分支：剔除读不到的片段、
 * 按保留片段重建工程与资源序号、全部失败时抛错且不产出空包。
 * mock 必须在 ./jianying-draft 被导入前注册（下方动态导入），只存在于本文件。
 */

const blobByKey = new Map<string, Blob | null>();
const zipCalls: Array<Array<{ name: string; data: unknown }>> = [];
const saveCalls: Array<{ name: string }> = [];

// file-storage 被多处导入，替身必须保留其余真实导出、只换 getMediaBlob 一个入口。
const realFileStorage = await import("@/services/file-storage");
mock.module("@/services/file-storage", () => ({
    ...realFileStorage,
    getMediaBlob: async (storageKey: string) => blobByKey.get(storageKey) ?? null,
}));
mock.module("@/lib/zip", () => ({
    createZip: async (files: Array<{ name: string; data: unknown }>) => {
        zipCalls.push(files);
        return new Blob(["fake-zip"], { type: "application/zip" });
    },
}));
mock.module("file-saver", () => ({
    saveAs: (_blob: Blob, name: string) => {
        saveCalls.push({ name });
    },
}));

const { exportJianyingDraftZip } = await import("./jianying-draft");

function clip(partial: Partial<JianyingClip> & { nodeId: string; title: string; storageKey: string }): JianyingClip {
    return { durationSec: 5, width: 1280, height: 720, ...partial } as JianyingClip;
}

function project(clips: JianyingClip[], audioClips: JianyingClip[] = []): JianyingProject {
    return { name: "导出工程", fps: 30, width: 1280, height: 720, durationSec: clips.reduce((sum, item) => sum + item.durationSec, 0), clips, audioClips };
}

beforeEach(() => {
    blobByKey.clear();
    zipCalls.length = 0;
    saveCalls.length = 0;
});

describe("exportJianyingDraftZip task flow", () => {
    test("empty clip list fails loudly and never touches the packer or the download", async () => {
        await expect(exportJianyingDraftZip(project([]), "空导出")).rejects.toThrow("没有可导出的片段");
        expect(zipCalls).toEqual([]);
        expect(saveCalls).toEqual([]);
    });

    test("when every main clip's media is unreadable the export fails with the dropped titles, no empty package", async () => {
        const bad = clip({ nodeId: "v1", title: "读不到的视频", storageKey: "missing-1" });
        await expect(exportJianyingDraftZip(project([bad]), "坏导出")).rejects.toThrow("全部主序列片段的素材都读取失败，无法导出：读不到的视频");
        expect(zipCalls).toEqual([]);
        expect(saveCalls).toEqual([]);
    });

    test("full success: every clip packed, resources numbered from 01, one download with a .zip name", async () => {
        blobByKey.set("k1", new Blob(["v1"], { type: "video/mp4" }));
        blobByKey.set("k2", new Blob(["v2"], { type: "video/mp4" }));
        const result = await exportJianyingDraftZip(project([clip({ nodeId: "v1", title: "片一", storageKey: "k1" }), clip({ nodeId: "v2", title: "片二", storageKey: "k2" })]), "成片草稿");
        expect(result).toEqual({ exported: 2, droppedTitles: [], report: [] });
        expect(saveCalls).toEqual([{ name: "成片草稿.zip" }]);
        expect(zipCalls).toHaveLength(1);
        const names = zipCalls[0].map((file) => file.name);
        // 4 个草稿文件 + 2 个素材文件，素材路径按保留顺序从 01 编号。
        expect(names).toContain("draft_content.json");
        expect(names.filter((name) => name.startsWith("Resources/"))).toEqual([expect.stringMatching(/^Resources\/01-片一-/), expect.stringMatching(/^Resources\/02-片二-/)]);
    });

    test("partial success: unreadable clips are dropped by title and the survivors are renumbered from 01", async () => {
        blobByKey.set("good", new Blob(["ok"], { type: "video/mp4" }));
        blobByKey.set("good-audio", new Blob(["au"], { type: "audio/mpeg" }));
        const bad = clip({ nodeId: "v-bad", title: "坏片段", storageKey: "gone" });
        const good = clip({ nodeId: "v-good", title: "好片段", storageKey: "good" });
        const audio = clip({ nodeId: "a1", title: "旁白", storageKey: "good-audio", kind: "audio", width: 0, height: 0 });
        const result = await exportJianyingDraftZip(project([bad, good], [audio]), "部分导出");
        expect(result.exported).toBe(2);
        expect(result.droppedTitles).toEqual(["坏片段"]);
        expect(saveCalls).toEqual([{ name: "部分导出.zip" }]);
        const resources = zipCalls[0].map((file) => file.name).filter((name) => name.startsWith("Resources/"));
        // 坏片段被剔除后，好片段必须顶到 01（时间轴与素材一一对应，不留空号）。
        expect(resources[0]).toMatch(/^Resources\/01-好片段-/);
        expect(resources).toHaveLength(2);
    });

    test("a dropped audio clip does not fail the export when the main sequence survives", async () => {
        blobByKey.set("good", new Blob(["ok"], { type: "video/mp4" }));
        const good = clip({ nodeId: "v1", title: "主片段", storageKey: "good" });
        const badAudio = clip({ nodeId: "a1", title: "坏音频", storageKey: "gone-audio", kind: "audio", width: 0, height: 0 });
        const result = await exportJianyingDraftZip(project([good], [badAudio]), "带坏音频");
        expect(result.exported).toBe(1);
        expect(result.droppedTitles).toEqual(["坏音频"]);
        expect(saveCalls).toEqual([{ name: "带坏音频.zip" }]);
    });
});

const { exportJianyingDraftZipStrict } = await import("./jianying-draft");

describe("A5 严格生产交付入口", () => {
    test("坏一条主片段：拒绝且不下载（底层部分导出场景保留在上方用例）", async () => {
        blobByKey.set("good", new Blob(["ok"], { type: "video/mp4" }));
        const bad = clip({ nodeId: "v-bad", title: "第 2 镜坏片段", storageKey: "gone", shotNo: 2, sourceStartSec: 0, sourceDurationSec: 5, sourceMediaDurationSec: 5 });
        const good = clip({ nodeId: "v-good", title: "第 1 镜", storageKey: "good", shotNo: 1, sourceStartSec: 0, sourceDurationSec: 5, sourceMediaDurationSec: 5 });
        const result = await exportJianyingDraftZipStrict(project([good, bad]), "严格草稿");
        expect(result.status).toBe("blocked");
        expect(result.report.some((e) => e.message.includes("第 2 镜"))).toBe(true);
        expect(saveCalls).toEqual([]);
    });

    test("源越界/时长未核实/启用镜产物缺失：拒绝且不下载", async () => {
        blobByKey.set("k1", new Blob(["v1"], { type: "video/mp4" }));
        const over = clip({ nodeId: "v1", title: "长镜", storageKey: "k1", shotNo: 3, durationSec: 12, sourceStartSec: 0, sourceDurationSec: 12, sourceMediaDurationSec: 5 });
        const r1 = await exportJianyingDraftZipStrict(project([over]), "越界草稿");
        expect(r1.status).toBe("blocked");
        expect(r1.report.some((e) => e.code === "source-out-of-range" && e.message.includes("第 3 镜"))).toBe(true);
        const unverified = clip({ nodeId: "v1", title: "未核实镜", storageKey: "k1", shotNo: 1, sourceStartSec: 0, sourceDurationSec: 5 });
        const r2 = await exportJianyingDraftZipStrict(project([unverified]), "未核实草稿");
        expect(r2.status).toBe("blocked");
        expect(r2.report.some((e) => e.code === "source-duration-unverified")).toBe(true);
        const okClip = clip({ nodeId: "v1", title: "好镜", storageKey: "k1", shotNo: 1, sourceStartSec: 0, sourceDurationSec: 5, sourceMediaDurationSec: 5 });
        const withMissing = { ...project([okClip]), missingReport: [{ key: "s9", no: 9, reason: "product-missing" as const, enabled: true }] };
        const r3 = await exportJianyingDraftZipStrict(withMissing, "缺镜草稿");
        expect(r3.status).toBe("blocked");
        expect(saveCalls).toEqual([]);
    });

    test("缺可选音轨：先清单确认，确认后至多下载一次", async () => {
        blobByKey.set("good", new Blob(["ok"], { type: "video/mp4" }));
        const good = clip({ nodeId: "v1", title: "主片段", storageKey: "good", shotNo: 1, sourceStartSec: 0, sourceDurationSec: 5, sourceMediaDurationSec: 5 });
        const badAudio = clip({ nodeId: "a1", title: "坏旁白", storageKey: "gone-audio", kind: "audio", width: 0, height: 0 });
        const first = await exportJianyingDraftZipStrict(project([good], [badAudio]), "带坏音频");
        expect(first.status).toBe("needs_audio_confirmation");
        expect(first.droppedTitles).toEqual(["坏旁白"]);
        expect(saveCalls).toEqual([]);
        const second = await exportJianyingDraftZipStrict(project([good], [badAudio]), "带坏音频", "jianying", { confirmMissingAudio: true });
        expect(second.status).toBe("exported");
        expect(saveCalls).toEqual([{ name: "带坏音频.zip" }]);
    });
});
