// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { expandBatchPlan, extractNodeCopyText, extractNodeTaskId, hasDownloadableMedia, nodeContextActionAvailability, nodeJsonForCopy, saveImageNodeAsSubject, subjectDraftFromImageNode } from "./node-context-actions";
import type { Subject } from "./subject-library";

// Bun 异步拒绝断言用 track() 观察者模式，禁止 expect(p).rejects（会阻塞事件循环）。
function track<T>(promise: Promise<T>) {
    const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
    promise.then(
        (value) => Object.assign(state, { settled: true, value }),
        (error) => Object.assign(state, { settled: true, error }),
    );
    return state;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function node(partial: Partial<CanvasNodeData>): CanvasNodeData {
    return { id: "n1", type: CanvasNodeType.Image, title: "模特图", position: { x: 100, y: 50 }, width: 300, height: 400, metadata: {}, ...partial };
}

describe("extractNodeCopyText / extractNodeTaskId", () => {
    test("文本节点取主文本，空文本回退提示词", () => {
        const batch = node({
            type: CanvasNodeType.Text,
            metadata: {
                content: "正文",
                texts: [
                    { id: "a", status: "success", content: "备选A" },
                    { id: "b", status: "success", content: "备选B" },
                ],
                primaryTextId: "b",
            },
        });
        expect(extractNodeCopyText(batch)).toBe("备选B");
        expect(extractNodeCopyText(node({ type: CanvasNodeType.Text, metadata: { prompt: "提示词" } }))).toBe("提示词");
    });

    test("非文本取 prompt，配置节点 composerContent 兜底，无文本为空", () => {
        expect(extractNodeCopyText(node({ metadata: { prompt: "红裙子" } }))).toBe("红裙子");
        expect(extractNodeCopyText(node({ type: CanvasNodeType.Config, metadata: { composerContent: "配置提示" } }))).toBe("配置提示");
        expect(extractNodeCopyText(node({}))).toBe("");
    });

    test("任务 ID：视频任务优先，其次本地绑定，无则空", () => {
        expect(extractNodeTaskId(node({ metadata: { videoTaskId: "v-1", taskId: "t-1" } }))).toBe("v-1");
        expect(extractNodeTaskId(node({ metadata: { taskId: "t-1" } }))).toBe("t-1");
        expect(extractNodeTaskId(node({}))).toBe("");
    });
});

describe("nodeJsonForCopy", () => {
    test("完整节点形状，data:image 内容脱敏（含批次图）", () => {
        const json = nodeJsonForCopy(
            node({
                metadata: {
                    content: "data:image/png;base64,AAAA",
                    prompt: "红裙子",
                    images: [{ id: "i1", status: "success", content: "data:image/png;base64,BBBB", naturalWidth: 10, naturalHeight: 10, bytes: 1, mimeType: "image/png" }],
                },
            }),
        );
        const parsed = JSON.parse(json);
        expect(parsed.id).toBe("n1");
        expect(parsed.metadata.content).toBe("[base64 image]");
        expect(parsed.metadata.images[0].content).toBe("[base64 image]");
        expect(parsed.metadata.prompt).toBe("红裙子");
        expect(json).not.toContain("base64,AAAA");
    });
});

describe("hasDownloadableMedia / availability", () => {
    test("图片/视频/音频有内容可下载，文本与空节点不可", () => {
        expect(hasDownloadableMedia(node({ metadata: { content: "data:image/png;base64,AA" } }))).toBe(true);
        expect(hasDownloadableMedia(node({ type: CanvasNodeType.Video, metadata: { content: "blob:v" } }))).toBe(true);
        expect(hasDownloadableMedia(node({ type: CanvasNodeType.Text, metadata: { content: "文字" } }))).toBe(false);
        expect(hasDownloadableMedia(node({}))).toBe(false);
    });

    test("可用性按类型/内容条件显隐", () => {
        const image = nodeContextActionAvailability(node({ metadata: { content: "data:image/png;base64,AA", prompt: "p", taskId: "t-1" } }));
        expect(image).toEqual({ createSubject: true, expandAll: false, copyText: true, download: true, copyJson: true, copyTaskId: true, rate: true, rating: undefined, deleteOthers: false, panorama: true, videoEditChain: false });
        const empty = nodeContextActionAvailability(node({}));
        expect(empty).toEqual({ createSubject: false, expandAll: false, copyText: false, download: false, copyJson: true, copyTaskId: false, rate: false, rating: undefined, deleteOthers: false, panorama: false, videoEditChain: false });
    });
});

describe("expandBatchPlan", () => {
    test("图片批次拆独立节点描述：右侧网格、主项标记、失败项不丢", () => {
        const plan = expandBatchPlan(
            node({
                metadata: {
                    prompt: "红裙子",
                    primaryImageId: "i2",
                    images: [
                        { id: "i1", status: "success", content: "data:image/png;base64,AA", storageKey: "k1", naturalWidth: 100, naturalHeight: 200, bytes: 3, mimeType: "image/png" },
                        { id: "i2", status: "success", content: "data:image/png;base64,BB", storageKey: "k2", naturalWidth: 100, naturalHeight: 200, bytes: 4, mimeType: "image/png" },
                        { id: "i3", status: "error", content: "", errorDetails: "上游 500", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "image/png" },
                    ],
                },
            }),
        );
        expect(plan).toHaveLength(3);
        expect(plan[0].position).toEqual({ x: 496, y: 50 });
        expect(plan[1].position).toEqual({ x: 814, y: 50 });
        expect(plan.map((item) => item.primary)).toEqual([false, true, false]);
        expect(plan[0].title).toBe("模特图 1");
        expect(plan[0].metadata.storageKey).toBe("k1");
        expect(plan[0].metadata.prompt).toBe("红裙子");
        expect(plan[2].metadata.status).toBe("error");
        expect(plan[2].metadata.errorDetails).toBe("上游 500");
    });

    test("文本批次可拆，非批次返回空", () => {
        const plan = expandBatchPlan(
            node({
                type: CanvasNodeType.Text,
                title: "文案",
                metadata: {
                    fontSize: 16,
                    texts: [
                        { id: "a", status: "success", content: "甲" },
                        { id: "b", status: "success", content: "乙" },
                    ],
                },
            }),
        );
        expect(plan.map((item) => item.metadata.content)).toEqual(["甲", "乙"]);
        expect(plan[0].metadata.fontSize).toBe(16);
        expect(expandBatchPlan(node({ metadata: { content: "x" } }))).toEqual([]);
    });
});

describe("subjectDraftFromImageNode / saveImageNodeAsSubject", () => {
    test("草稿只存引用：dataUrl 不进锁定图，远程地址作快照", () => {
        const local = subjectDraftFromImageNode(node({ metadata: { content: "data:image/png;base64,AA", storageKey: "k1" } }));
        expect(local?.draft).toEqual({ name: "模特图", kind: "other", lockImages: [{ storageKey: "k1", url: undefined }] });
        const remote = subjectDraftFromImageNode(node({ title: "", metadata: { content: "https://example.com/a.png", storageKey: "k2", prompt: "提示词标题" } }));
        expect(remote?.draft.name).toBe("提示词标题");
        expect(remote?.draft.lockImages?.[0].url).toBe("https://example.com/a.png");
        expect(subjectDraftFromImageNode(node({}))).toBeNull();
        expect(subjectDraftFromImageNode(node({ type: CanvasNodeType.Text, metadata: { content: "x" } }))).toBeNull();
    });

    test("保存插到库首并落盘", async () => {
        const saved: Subject[][] = [];
        const existing = { id: "old" } as Subject;
        const tracked = track(
            saveImageNodeAsSubject(node({ metadata: { content: "data:image/png;base64,AA", storageKey: "k1" } }), {
                loadLibrary: async () => ({ subjects: [existing], corrupt: false }),
                saveLibrary: async (subjects) => {
                    saved.push(subjects);
                },
                id: "s1",
                now: "2026-12-14T00:00:00.000Z",
            }),
        );
        await flush();
        expect(tracked.settled).toBe(true);
        expect(tracked.error).toBeUndefined();
        expect(tracked.value?.id).toBe("s1");
        expect(tracked.value?.lockImages).toEqual([{ assetId: undefined, storageKey: "k1", url: undefined, role: undefined, note: undefined }]);
        expect(saved[0].map((subject) => subject.id)).toEqual(["s1", "old"]);
    });

    test("存储损坏拒绝保存且不落盘（只读保护显形）", async () => {
        let saveCalls = 0;
        const tracked = track(
            saveImageNodeAsSubject(node({ metadata: { content: "data:image/png;base64,AA", storageKey: "k1" } }), {
                loadLibrary: async () => ({ subjects: [], corrupt: true }),
                saveLibrary: async () => {
                    saveCalls += 1;
                },
            }),
        );
        await flush();
        expect(tracked.settled).toBe(true);
        expect(String((tracked.error as Error)?.message)).toContain("已损坏");
        expect(saveCalls).toBe(0);
    });

    test("无 storageKey 时经 ensureStorageKey 落存储；仍无则抛错不建空主体", async () => {
        const saved: Subject[][] = [];
        const ok = track(
            saveImageNodeAsSubject(node({ metadata: { content: "data:image/png;base64,AA" } }), {
                loadLibrary: async () => ({ subjects: [], corrupt: false }),
                saveLibrary: async (subjects) => {
                    saved.push(subjects);
                },
                ensureStorageKey: async () => "k-new",
            }),
        );
        await flush();
        expect(ok.error).toBeUndefined();
        expect(saved[0][0].lockImages[0].storageKey).toBe("k-new");

        const bad = track(
            saveImageNodeAsSubject(node({ metadata: { content: "data:image/png;base64,AA" } }), {
                loadLibrary: async () => ({ subjects: [], corrupt: false }),
                saveLibrary: async () => {
                    throw new Error("不应落盘");
                },
            }),
        );
        await flush();
        expect(String((bad.error as Error)?.message)).toContain("无本地存储引用");
    });
});

describe("右键补齐可用性（收尾批泳道 A）", () => {
    test("评分/删其他/全景按内容与堆叠显隐，视频堆叠可展开", () => {
        const image = node({ metadata: { content: "a.png", rating: 4, images: [{ id: "a", status: "success", content: "a.png", naturalWidth: 1, naturalHeight: 1, bytes: 1, mimeType: "image/png" }, { id: "b", status: "success", content: "b.png", naturalWidth: 1, naturalHeight: 1, bytes: 1, mimeType: "image/png" }] } });
        const availability = nodeContextActionAvailability(image);
        expect(availability.rate).toBe(true);
        expect(availability.rating).toBe(4);
        expect(availability.deleteOthers).toBe(true);
        expect(availability.panorama).toBe(true);

        const video: CanvasNodeData = { id: "v", type: CanvasNodeType.Video, title: "v", position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { content: "a.mp4", primaryVideoId: "a", videos: [{ id: "a", status: "success", content: "a.mp4" }, { id: "b", status: "error", content: "", errorDetails: "原文" }] } };
        expect(nodeContextActionAvailability(video).deleteOthers).toBe(true);
        expect(nodeContextActionAvailability(video).panorama).toBe(false);
        const plan = expandBatchPlan(video);
        expect(plan).toHaveLength(2);
        expect(plan[0].kind).toBe("video");
        expect(plan[1].metadata.errorDetails).toBe("原文");

        const empty = node({ metadata: {} });
        expect(nodeContextActionAvailability(empty).rate).toBe(false);
        expect(nodeContextActionAvailability(empty).deleteOthers).toBe(false);
    });
});
