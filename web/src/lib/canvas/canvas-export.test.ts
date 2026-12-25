// @ts-ignore bun:test 仅在 bun test 运行时可用。
import { describe, expect, test } from "bun:test";

import { boardRawVideoNodes, buildCanvasProjectsArchive, buildRawVideoExport, exportRawVideos } from "./canvas-export";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { unzipSync, zipSync } from "fflate";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function video(id: string, title: string, metadata: CanvasNodeData["metadata"]): CanvasNodeData {
    return { id, type: CanvasNodeType.Video, title, position: { x: 0, y: 0 }, width: 320, height: 180, metadata };
}
const blob = (text: string, type = "video/mp4") => new Blob([text], { type });

describe("A4 原片包逐镜核对", () => {
    test("同名按所选顺序定名（异步乱序不影响归属），manifest 与文件逐一对应", async () => {
        const nodes = [
            video("v1", "第3镜", { status: "success", content: "blob:x", storageKey: "video:a", durationMs: 5000, shotId: "shot-3" }),
            video("v2", "第3镜", { status: "success", content: "blob:y", storageKey: "video:b", durationMs: 6000 }),
        ];
        const delays: Record<string, number> = { "video:a": 30, "video:b": 0 };
        const built = await buildRawVideoExport(nodes, {
            getBlob: async (key) => { await new Promise((r) => setTimeout(r, delays[key])); return blob(`data-${key}`); },
        });
        expect(built.manifest.clips.map((c) => c.file)).toEqual(["第3镜.mp4", "第3镜-1.mp4"]);
        expect(await built.files[0].data.text()).toBe("data-video:a");
        expect(built.manifest.clips[0]).toMatchObject({ nodeId: "v1", shotId: "shot-3", durationMs: 5000 });
        expect(built.manifest.clips[1].shotId).toBeUndefined();
        expect(new Set(built.manifest.clips.map((c) => c.file)).size).toBe(2);
    });

    test("缺 Blob/失效 blob/非视频/外链失败逐条跳过并点名；两槽只导出当前主槽", async () => {
        const nodes = [
            video("missing", "镜1", { status: "success", content: "blob:dead", storageKey: "video:gone" }),
            video("dead", "镜2", { status: "success", content: "blob:dead2" }),
            video("notvideo", "镜3", { status: "success", content: "blob:z", storageKey: "video:json" }),
            video("ext", "镜4", { status: "success", content: "https://example.com/x.mp4" }),
            video("stack", "镜5", {
                status: "success", content: "blob:dead5", storageKey: "video:old", primaryVideoId: "s2",
                videos: [
                    { id: "s1", status: "success", content: "blob:dead5", storageKey: "video:old" },
                    { id: "s2", status: "success", content: "blob:dead6", storageKey: "video:new", durationMs: 7000 },
                ],
            }),
        ];
        const built = await buildRawVideoExport(nodes, {
            getBlob: async (key) => (key === "video:json" ? blob("{}", "application/json") : key === "video:new" ? blob("new-cut") : key === "video:old" ? blob("old-cut") : null),
            fetchBlob: async () => { throw new Error("CORS"); },
        });
        expect(built.manifest.clips).toHaveLength(1);
        expect(built.manifest.clips[0]).toMatchObject({ nodeId: "stack", slotId: "s2", durationMs: 7000 });
        expect(await built.files[0].data.text()).toBe("new-cut");
        expect(built.manifest.skipped.map((s) => [s.nodeId, s.reason])).toEqual([
            ["missing", "missing_blob"], ["dead", "dead_url"], ["notvideo", "not_video"], ["ext", "external_unreachable"],
        ]);
    });

    test("部分缺失未确认不下载；确认后部分导出含 manifest；全部失败不下载", async () => {
        const nodes = [
            video("ok", "镜1", { status: "success", content: "blob:x", storageKey: "video:ok" }),
            video("gone", "镜2", { status: "success", content: "blob:y", storageKey: "video:gone" }),
        ];
        const deps = {
            getBlob: async (key: string) => (key === "video:ok" ? blob("ok-data") : null),
            // 注入真实打包器：全量同进程跑时 jianying-export-flow 的 zip mock 会污染 @/lib/zip。
            createZip: async (files: { name: string; data: BlobPart }[]) => new Blob([zipSync(Object.fromEntries(await Promise.all(files.map(async (f) => [f.name, new Uint8Array(await new Blob([f.data]).arrayBuffer())] as const))))], { type: "application/zip" }),
        };
        const saves: Blob[] = [];
        const save = (zip: Blob) => { saves.push(zip); };
        const first = await exportRawVideos(nodes, "原片", { ...deps, save });
        expect(first.status).toBe("needs_confirmation");
        expect(saves).toHaveLength(0);
        const second = await exportRawVideos(nodes, "原片", { ...deps, save, allowPartial: true });
        expect(second.status).toBe("exported_partial");
        expect(saves).toHaveLength(1);
        // 直用 fflate 解包：避免与 jianying-export-flow 的 @/lib/zip mock 互相污染。
        const entries = unzipSync(new Uint8Array(await saves[0].arrayBuffer()));
        const files = new Map(Object.entries(entries).map(([name, data]) => [name, new Blob([data])]));
        const manifest = JSON.parse(await files.get("manifest.json")!.text());
        expect(manifest.clips.every((c: { file: string }) => files.has(c.file))).toBe(true);
        expect(manifest.skipped).toHaveLength(1);
        const third = await exportRawVideos([nodes[1]], "原片", { ...deps, save, allowPartial: true });
        expect(third.status).toBe("all_failed");
        expect(saves).toHaveLength(1);
    });
});

describe("B5 大工程按场归档恢复", () => {
    test("100 个存储键全项目归档打包解包逐一可读，缺失点名", async () => {
        const nodes = Array.from({ length: 100 }, (_, i) => video(`v${i + 1}`, `镜${i + 1}`, {
            status: "success", content: "blob:x", storageKey: `video:k${i + 1}`, durationMs: 5000,
            primaryVideoId: `s${i + 1}`,
            videos: [{ id: `s${i + 1}`, status: "success", content: "blob:x", storageKey: `video:k${i + 1}` }, { id: `alt${i + 1}`, status: "success", content: "blob:y", storageKey: `video:alt${i + 1}` }],
        }));
        const project = { id: "big", title: "百镜", createdAt: "", updatedAt: "", nodes, connections: [], chatSessions: [], activeChatId: null, backgroundMode: "dots", showImageInfo: false } as unknown as CanvasProject;
        const store = new Map<string, Blob>();
        for (let i = 1; i <= 100; i += 1) { store.set(`video:k${i}`, blob(`main-${i}`)); if (i !== 37) store.set(`video:alt${i}`, blob(`alt-${i}`)); }
        const started = Date.now();
        const realCreateZip = async (files: { name: string; data: BlobPart }[]) => new Blob([zipSync(Object.fromEntries(await Promise.all(files.map(async (f) => [f.name, new Uint8Array(await new Blob([f.data]).arrayBuffer())] as const))), { level: 0 })], { type: "application/zip" });
        const { zip, missing, stats } = await buildCanvasProjectsArchive([project], { getBlob: async (key) => store.get(key) || null, createZip: realCreateZip });
        const unpacked = new Map(Object.entries(unzipSync(new Uint8Array(await zip.arrayBuffer()))).map(([name, data]) => [name, new Blob([data])]));
        expect(stats.fileCount).toBe(199);
        expect(missing).toEqual([{ projectTitle: "百镜", storageKey: "video:alt37" }]);
        expect(unpacked.size).toBe(200); // 199 媒体 + projects.json
        const manifest = JSON.parse(await unpacked.get("projects.json")!.text());
        expect(manifest.projects[0].files).toHaveLength(199);
        expect(manifest.projects[0].files.every((f: { path: string; bytes: number }) => unpacked.get(f.path)?.size === f.bytes)).toBe(true);
        expect(Date.now() - started).toBeLessThan(30000);
    });

    test("按场原片只取本场镜序，同名 shotId 不串表", async () => {
        const mkBoard = (id: string, prefix: string) => ({
            id, type: CanvasNodeType.Text, title: id, position: { x: 0, y: 0 }, width: 320, height: 200,
            metadata: { storyboard: { version: 1, step: 4, confirmedSteps: [], shots: [1, 2].map((no) => ({ id: `shot-${no}`, no, state: "video_done", videoNodeId: `${prefix}-v${no}` })) } },
        }) as unknown as CanvasNodeData;
        const nodes = [mkBoard("board-A", "a"), mkBoard("board-B", "b"),
            video("a-v1", "A1", { status: "success", content: "blob:x", storageKey: "video:a1" }),
            video("a-v2", "A2", { status: "success", content: "blob:x", storageKey: "video:a2" }),
            video("b-v1", "B1", { status: "success", content: "blob:x", storageKey: "video:b1" }),
            video("b-v2", "B2", { status: "success", content: "blob:x", storageKey: "video:b2" })];
        const { nodes: rawNodes, shotByNodeId } = boardRawVideoNodes(nodes, "board-B");
        expect(rawNodes.map((n) => n.id)).toEqual(["b-v1", "b-v2"]);
        const built = await buildRawVideoExport(rawNodes, { shotByNodeId, getBlob: async (key) => blob(`data-${key}`) });
        expect(built.manifest.clips.map((c) => [c.shotNo, c.nodeId])).toEqual([[1, "b-v1"], [2, "b-v2"]]);
        expect(built.stats).toEqual({ fileCount: 2, totalBytes: built.files.reduce((sum, f) => sum + f.data.size, 0), skippedCount: 0 });
    });
});
