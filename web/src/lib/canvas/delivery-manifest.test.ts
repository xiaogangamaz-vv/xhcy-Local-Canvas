// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { adoptedNodesView, buildDeliveryManifest, confirmDeliveryBaseline, deliveryShotKey, diffDeliveryManifests, sanitizeDeliveryBaselines } from "./delivery-manifest";
import { exportAdoptedDelivery } from "./canvas-export";
import { unzipSync, zipSync } from "fflate";

// 直用 fflate 解包：避免与 jianying-export-flow 的 @/lib/zip mock 互相污染（G3 隔离）。
async function readZip(blob: Blob) {
    return new Map(Object.entries(unzipSync(new Uint8Array(await blob.arrayBuffer()))).map(([name, data]) => [name, new Blob([data])]));
}
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { StoryboardShotMirror } from "./storyboard-mirror";

function videoNode(id: string, slots: { id: string; storageKey: string; durationMs?: number }[], primaryId?: string): CanvasNodeData {
    const primary = slots.find((slot) => slot.id === primaryId) || slots[0];
    return {
        id,
        type: CanvasNodeType.Video,
        title: id,
        position: { x: 0, y: 0 },
        width: 340,
        height: 220,
        metadata: {
            status: "success",
            content: `blob:${primary?.storageKey}`,
            storageKey: primary?.storageKey,
            durationMs: primary?.durationMs ?? 5000,
            naturalWidth: 320,
            naturalHeight: 180,
            primaryVideoId: primary?.id,
            videos: slots.map((slot) => ({ id: slot.id, status: "success" as const, content: `blob:${slot.storageKey}`, storageKey: slot.storageKey, durationMs: slot.durationMs ?? 5000, naturalWidth: 320, naturalHeight: 180 })),
        },
    } as CanvasNodeData;
}

function boardNode(id: string, shots: StoryboardShotMirror[]): CanvasNodeData {
    return { id, type: CanvasNodeType.Text, title: id, position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { status: "success", storyboard: { version: 1, step: 4, confirmedSteps: [], shots } } } as CanvasNodeData;
}

/** 100 镜：每镜双候选，采用 V2、预览主槽停在 V1（采用与预览分离）。 */
function hundredShots(adoptVersion: 1 | 2 = 2, changedShot?: number) {
    const shots: StoryboardShotMirror[] = [];
    const videos: CanvasNodeData[] = [];
    for (let no = 1; no <= 100; no += 1) {
        const version = no === changedShot ? 1 : adoptVersion;
        shots.push({
            id: `shot-${no}`,
            no,
            title: `镜${no}`,
            state: "video_done",
            duration: 5,
            videoNodeId: `v${no}`,
            review: { adopted: { nodeId: `v${no}`, slotId: `s${no}-${version}`, storageKey: `video:v${no}-${version}` } },
        });
        videos.push(videoNode(`v${no}`, [
            { id: `s${no}-1`, storageKey: `video:v${no}-1` },
            { id: `s${no}-2`, storageKey: `video:v${no}-2` },
        ], `s${no}-1`));
    }
    return [boardNode("board", shots), ...videos];
}

describe("buildDeliveryManifest", () => {
    test("100 镜采用 V2、预览 V1：清单逐镜交 V2，路径唯一、区间合法", () => {
        const manifest = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes: hundredShots() });
        expect(manifest.problems).toEqual([]);
        expect(manifest.rows).toHaveLength(100);
        expect(manifest.rows.every((row) => row.storageKey.endsWith("-2"))).toBe(true);
        expect(new Set(manifest.rows.map(deliveryShotKey)).size).toBe(100);
        expect(new Set(manifest.rows.map((row) => row.path)).size).toBe(100);
        expect(manifest.rows.every((row) => row.segments.every((s) => s.startMs >= 0 && s.startMs < s.endMs && s.endMs <= row.durationMs))).toBe(true);
        expect(JSON.stringify(manifest)).not.toContain("blob:");
    });

    test("未采用/采用失效/重复 shotId/缺 id 逐条点名，不自动换版", () => {
        const nodes = [
            boardNode("board", [
                { id: "a", no: 1, state: "video_done", videoNodeId: "v1" },
                { id: "b", no: 2, state: "video_done", videoNodeId: "v2", review: { adopted: { nodeId: "v2", slotId: "gone", storageKey: "video:gone" } } },
                { id: "b", no: 3, state: "video_done", videoNodeId: "v2", review: { adopted: { nodeId: "v2", slotId: "s2", storageKey: "video:v2" } } },
                { no: 4, state: "video_done", videoNodeId: "v2" },
            ]),
            videoNode("v1", [{ id: "s1", storageKey: "video:v1" }]),
            videoNode("v2", [{ id: "s2", storageKey: "video:v2" }]),
        ];
        const manifest = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes });
        expect(manifest.rows.map((row) => row.shotNo)).toEqual([3]);
        expect(manifest.problems.map((item) => item.reason).sort()).toEqual(["adopted_invalid", "duplicate_shot_id", "missing_shot_id", "not_adopted"]);
    });

    test("同一素材复用多镜只提示 sharedMedia，不判重复", () => {
        const nodes = [
            boardNode("board", [1, 2].map((no) => ({ id: `s${no}`, no, state: "video_done" as const, videoNodeId: "v1", review: { adopted: { nodeId: "v1", slotId: "slot1", storageKey: "video:shared" } } }))),
            videoNode("v1", [{ id: "slot1", storageKey: "video:shared" }]),
        ];
        const manifest = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes });
        expect(manifest.problems).toEqual([]);
        expect(manifest.sharedMedia).toEqual([{ storageKey: "video:shared", shotNos: [1, 2] }]);
        expect(new Set(manifest.rows.map((row) => row.path)).size).toBe(2);
    });
});

describe("diffDeliveryManifests / 基线", () => {
    test("100 镜只换第 37 镜：换版恰 1 条且需重发文件", () => {
        const baseline = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes: hundredShots(2) });
        const next = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes: hundredShots(2, 37) });
        const diff = diffDeliveryManifests(baseline, next);
        expect(diff).toHaveLength(1);
        expect(diff[0]).toMatchObject({ kind: "version_changed", shotNo: 37, needsFile: true });
    });

    test("单纯调序不重发原片；移除只记录；剪点变化不重发", () => {
        const baseline = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes: hundredShots(2) });
        const reordered = { ...baseline, rows: [...baseline.rows].reverse().map((row, index) => ({ ...row, order: index })) };
        const reorderDiff = diffDeliveryManifests(baseline, reordered);
        expect(reorderDiff.length).toBeGreaterThan(0);
        expect(reorderDiff.every((entry) => entry.kind === "reordered" && !entry.needsFile)).toBe(true);
        const removed = { ...baseline, rows: baseline.rows.slice(0, 99) };
        expect(diffDeliveryManifests(baseline, removed)).toEqual([expect.objectContaining({ kind: "removed", shotNo: 100, needsFile: false })]);
        const segments = { ...baseline, rows: baseline.rows.map((row, index) => (index === 0 ? { ...row, segments: [{ startMs: 0, endMs: 2500 }, { startMs: 2500, endMs: 5000 }] } : row)) };
        expect(diffDeliveryManifests(baseline, segments)).toEqual([expect.objectContaining({ kind: "segments_changed", shotNo: 1, needsFile: false })]);
    });

    test("生成包不推进基线；确认完整清单才推进；有问题清单确认被拒", () => {
        const manifest = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes: hundredShots(2) });
        const confirmed = confirmDeliveryBaseline(undefined, manifest);
        expect(confirmed.error).toBeUndefined();
        expect(confirmed.baselines.board.rows).toHaveLength(100);
        const bad = { ...manifest, problems: [{ shotNo: 1, reason: "not_adopted" as const, detail: "第 1 镜尚未人工采用" }] };
        const rejected = confirmDeliveryBaseline(confirmed.baselines, bad);
        expect(rejected.error).toContain("基线未更新");
        expect(rejected.baselines).toBe(confirmed.baselines);
        // 消毒往返（随项目归档/重新导入核对）。
        expect(sanitizeDeliveryBaselines(JSON.parse(JSON.stringify(confirmed.baselines)))?.board.rows).toHaveLength(100);
        expect(sanitizeDeliveryBaselines({ board: { version: 2 } })).toBeUndefined();
    });
});

describe("adoptedNodesView 同源", () => {
    test("预览切 V3、新版 V4 后视图仍交采用 V2，原节点不被改", () => {
        const nodes = hundredShots(2).slice(0, 2);
        const manifest = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes: [nodes[0], nodes[1]] });
        const view = adoptedNodesView(nodes, manifest);
        const viewed = view.find((node) => node.id === "v1");
        expect(viewed?.metadata?.primaryVideoId).toBe("s1-2");
        expect(viewed?.metadata?.storageKey).toBe("video:v1-2");
        expect(nodes[1].metadata?.primaryVideoId).toBe("s1-1");
    });
});

describe("exportAdoptedDelivery", () => {
    const blobFor = async (key: string) => new Blob([`bytes:${key}`], { type: "video/mp4" });
    // 注入真实打包器：全量同进程跑时 jianying-export-flow 的 zip mock 会污染 @/lib/zip。
    const realCreateZip = async (files: { name: string; data: BlobPart }[]) =>
        new Blob([zipSync(Object.fromEntries(await Promise.all(files.map(async (f) => [f.name, new Uint8Array(await new Blob([f.data]).arrayBuffer())] as const))), { level: 0 })], { type: "application/zip" });

    test("全量包：文件与清单逐一对应；补交只打包换版文件 + 完整清单 + 差异", async () => {
        const baseline = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes: hundredShots(2) });
        let saved: Blob | null = null;
        const full = await exportAdoptedDelivery(baseline, "交付", { getBlob: blobFor, createZip: realCreateZip, save: (zip) => { saved = zip; } });
        expect(full.status).toBe("exported");
        const unpacked = await readZip(saved as unknown as Blob);
        expect(unpacked.size).toBe(101);
        expect(JSON.parse(await unpacked.get("delivery-manifest.json")!.text()).rows).toHaveLength(100);

        const next = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes: hundredShots(2, 37) });
        const changes = await exportAdoptedDelivery(next, "补交", { mode: "changes", baseline, getBlob: blobFor, createZip: realCreateZip, save: (zip) => { saved = zip; } });
        expect(changes.status).toBe("exported");
        expect(changes.packedPaths).toHaveLength(3);
        expect(changes.packedPaths[0]).toContain("037");
        const changeFiles = await readZip(saved as unknown as Blob);
        expect(JSON.parse(await changeFiles.get("delivery-manifest.json")!.text()).rows).toHaveLength(100);
        expect(JSON.parse(await changeFiles.get("delivery-diff.json")!.text()).diff).toHaveLength(1);
    });

    test("有未采用镜头且未确认部分导出：不下载；全部缺文件不下载", async () => {
        const nodes = hundredShots(2).slice(0, 3);
        const shots = (nodes[0].metadata?.storyboard?.shots || []).map((shot, index) => (index === 0 ? { ...shot, review: undefined } : shot));
        const board = boardNode("board", shots.slice(0, 2));
        const manifest = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes: [board, nodes[1], nodes[2]] });
        let saves = 0;
        const result = await exportAdoptedDelivery(manifest, "交付", { getBlob: blobFor, createZip: realCreateZip, save: () => { saves += 1; } });
        expect(result.status).toBe("needs_confirmation");
        expect(saves).toBe(0);
        const okManifest = buildDeliveryManifest({ projectId: "p1", boardNodeId: "board", nodes: hundredShots(2).slice(0, 2) });
        const failed = await exportAdoptedDelivery(okManifest, "交付", { getBlob: async () => null, save: () => { saves += 1; } });
        expect(failed.status).toBe("all_failed");
        expect(saves).toBe(0);
    });
});
