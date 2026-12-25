// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildShotProductionRows, buildStoryboardBoard, buildStoryboardBoards, filterProductionRows } from "./storyboard-view-model";
import type { StoryboardMirror, StoryboardShotMirror } from "./storyboard-mirror";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const shot = (partial: Partial<StoryboardShotMirror> & { no: number }): StoryboardShotMirror => ({ state: "draft", ...partial });
const mirror = (shots: StoryboardShotMirror[]): StoryboardMirror => ({ version: 1, step: 3, confirmedSteps: [], shots });

function node(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return { type: CanvasNodeType.Text, title: partial.id, position: { x: 0, y: 0 }, width: 320, height: 200, metadata: {}, ...partial } as CanvasNodeData;
}

function imageNode(id: string, metadata: CanvasNodeData["metadata"]): CanvasNodeData {
    return node({ id, type: CanvasNodeType.Image, metadata });
}

function videoNode(id: string, metadata: CanvasNodeData["metadata"]): CanvasNodeData {
    return node({ id, type: CanvasNodeType.Video, metadata });
}

describe("buildStoryboardBoard", () => {
    test("empty and null mirrors produce no cards and a zeroed summary", () => {
        for (const input of [mirror([]), null, undefined]) {
            const { cards, summary } = buildStoryboardBoard(input, []);
            expect(cards).toEqual([]);
            expect(summary.totalShots).toBe(0);
            expect(summary.totalDurationSec).toBe(0);
            expect(summary.stateCounts).toEqual({ draft: 0, ready: 0, generating: 0, image_done: 0, video_done: 0, failed: 0 });
        }
    });

    test("cards keep mirror order, not shot-number order", () => {
        const { cards } = buildStoryboardBoard(mirror([shot({ no: 3, title: "三" }), shot({ no: 1, title: "一" })]), []);
        expect(cards.map((card) => card.no)).toEqual([3, 1]);
    });

    test("video product wins the thumbnail and the focus target", () => {
        const nodes = [
            imageNode("img1", { images: [{ id: "i1", status: "success", content: "data:image/png;base64,x", storageKey: "img:key", naturalWidth: 16, naturalHeight: 9, bytes: 1, mimeType: "image/png" }], primaryImageId: "i1" }),
            videoNode("vid1", { content: "blob:video", storageKey: "vid:key" }),
        ];
        const { cards, summary } = buildStoryboardBoard(mirror([shot({ no: 1, id: "s1", state: "video_done", duration: 8, shotSize: "近景", imageNodeId: "img1", videoNodeId: "vid1" })]), nodes);
        expect(cards[0].key).toBe("s1");
        expect(cards[0].hasImage).toBe(true);
        expect(cards[0].hasVideo).toBe(true);
        expect(cards[0].thumbnail).toEqual({ kind: "video", nodeId: "vid1", storageKey: "vid:key", contentUrl: "blob:video" });
        expect(cards[0].focusNodeId).toBe("vid1");
        expect(cards[0].durationSec).toBe(8);
        expect(summary.withImage).toBe(1);
        expect(summary.withVideo).toBe(1);
    });

    test("image thumbnail resolves the primary image, with node fields as fallback", () => {
        const nodes = [
            imageNode("img1", {
                images: [
                    { id: "i1", status: "success", content: "data:old", storageKey: "k-old", naturalWidth: 1, naturalHeight: 1, bytes: 1, mimeType: "image/png" },
                    { id: "i2", status: "success", content: "data:primary", storageKey: "k-primary", naturalWidth: 1, naturalHeight: 1, bytes: 1, mimeType: "image/png" },
                ],
                primaryImageId: "i2",
            }),
            imageNode("img2", { content: "data:plain", storageKey: "k-plain" }),
        ];
        const { cards } = buildStoryboardBoard(mirror([shot({ no: 1, imageNodeId: "img1" }), shot({ no: 2, imageNodeId: "img2" })]), nodes);
        expect(cards[0].thumbnail).toEqual({ kind: "image", nodeId: "img1", storageKey: "k-primary", contentUrl: "data:primary" });
        expect(cards[0].focusNodeId).toBe("img1");
        expect(cards[1].thumbnail).toEqual({ kind: "image", nodeId: "img2", storageKey: "k-plain", contentUrl: "data:plain" });
    });

    test("deleted product nodes are marked missing, never counted as present", () => {
        const { cards, summary } = buildStoryboardBoard(mirror([shot({ no: 1, imageNodeId: "gone", videoNodeId: "also-gone" }), shot({ no: 2, imageNodeId: "gone" })]), []);
        expect(cards[0].hasImage).toBe(false);
        expect(cards[0].imageMissing).toBe(true);
        expect(cards[0].videoMissing).toBe(true);
        expect(cards[0].thumbnail).toBeUndefined();
        expect(cards[0].focusNodeId).toBeUndefined();
        // 同一镜头图/视频都缺失只计 1，两个镜头共计 2。
        expect(summary.missingProductShots).toBe(2);
        expect(summary.withImage).toBe(0);
    });

    test("existing product node without media yet still counts as present, thumbnail absent", () => {
        const nodes = [imageNode("img1", { status: "loading" })];
        const { cards } = buildStoryboardBoard(mirror([shot({ no: 1, state: "generating", imageNodeId: "img1" })]), nodes);
        expect(cards[0].hasImage).toBe(true);
        expect(cards[0].imageMissing).toBe(false);
        expect(cards[0].thumbnail).toBeUndefined();
        expect(cards[0].focusNodeId).toBe("img1");
    });

    test("cards pass dialogue and speaker through, and join the atmosphere label in time-weather-lighting order", () => {
        const { cards } = buildStoryboardBoard(
            mirror([
                shot({ no: 1, dialogue: "你终于回来了。", speaker: "母亲", atmosphere: { lightingId: "rainyNight", weatherId: "drizzle", timeId: "dusk" } }),
                shot({ no: 2, dialogue: "无氛围台词" }),
                shot({ no: 3, atmosphere: { weatherId: "fog" } }),
                shot({ no: 4 }),
            ]),
            [],
        );
        expect(cards[0].dialogue).toBe("你终于回来了。");
        expect(cards[0].speaker).toBe("母亲");
        // Field order in the mirror object does not matter; the label always reads 时间 · 天气 · 光照.
        expect(cards[0].atmosphereLabel).toBe("黄昏 · 细雨 · 雨夜");
        expect(cards[1].dialogue).toBe("无氛围台词");
        expect(cards[1].speaker).toBeUndefined();
        expect(cards[1].atmosphereLabel).toBe("");
        expect(cards[2].atmosphereLabel).toBe("雾");
        expect(cards[3].dialogue).toBeUndefined();
        expect(cards[3].atmosphereLabel).toBe("");
    });

    test("summary counts every state and sums only present durations", () => {
        const shots = [
            shot({ no: 1, state: "draft", duration: 5 }),
            shot({ no: 2, state: "ready" }),
            shot({ no: 3, state: "generating", duration: 10 }),
            shot({ no: 4, state: "image_done" }),
            shot({ no: 5, state: "video_done", duration: 15 }),
            shot({ no: 6, state: "failed" }),
            shot({ no: 7, state: "failed" }),
        ];
        const { summary } = buildStoryboardBoard(mirror(shots), []);
        expect(summary.totalShots).toBe(7);
        expect(summary.stateCounts).toEqual({ draft: 1, ready: 1, generating: 1, image_done: 1, video_done: 1, failed: 2 });
        expect(summary.totalDurationSec).toBe(30);
        expect(summary.durationShots).toBe(3);
    });
});

describe("buildStoryboardBoards", () => {
    test("builds one model per mirror node and ignores other nodes", () => {
        const boardNode = node({
            id: "board1",
            title: "分镜表",
            metadata: { storyboard: mirror([shot({ no: 1, title: "开场", state: "ready", duration: 6 })]) },
        });
        const boards = buildStoryboardBoards([node({ id: "plain" }), boardNode]);
        expect(boards).toHaveLength(1);
        expect(boards[0].nodeId).toBe("board1");
        expect(boards[0].title).toBe("分镜表");
        expect(boards[0].step).toBe(3);
        expect(boards[0].cards[0].title).toBe("开场");
        expect(boards[0].summary.totalDurationSec).toBe(6);
    });

    test("no mirror nodes yields an empty list", () => {
        expect(buildStoryboardBoards([node({ id: "a" }), node({ id: "b", metadata: { storyboard: { version: 2 } } as never })])).toEqual([]);
        expect(buildStoryboardBoards([])).toEqual([]);
    });
});

describe("C1 生产清单派生", () => {
    const video = (id: string, slots: { id: string; storageKey: string; status?: string }[]) =>
        videoNode(id, {
            status: "success",
            content: "blob:x",
            storageKey: slots[0]?.storageKey,
            durationMs: 5000,
            primaryVideoId: slots[0]?.id,
            videos: slots.map((slot) => ({ id: slot.id, status: (slot.status || "success") as never, content: "blob:x", storageKey: slot.storageKey, durationMs: 5000 })),
        });

    test("主状态互斥、标签可重叠、100 镜统计之和等于总数", () => {
        const shots: StoryboardShotMirror[] = [];
        const nodes: CanvasNodeData[] = [];
        for (let no = 1; no <= 100; no += 1) {
            const adopted = no <= 60;
            shots.push({
                id: `shot-${no}`,
                no,
                title: `镜${no}`,
                state: "video_done",
                duration: 5,
                imageNodeId: `img${no}`,
                videoNodeId: `v${no}`,
                review: adopted ? { adopted: { nodeId: `v${no}`, slotId: "s2", storageKey: `video:${no}-2` }, ...(no <= 5 ? { reshootReason: "补拍" } : {}) } : undefined,
            });
            nodes.push(video(`v${no}`, [{ id: "s1", storageKey: `video:${no}-1` }, { id: "s2", storageKey: `video:${no}-2` }]));
        }
        const delivered = new Map(Array.from({ length: 40 }, (_, i) => [`shot-${i + 6}`, `video:${i + 6}-2`]));
        const { rows, summary } = buildShotProductionRows(mirror(shots), nodes, { deliveredStorageKeyByShotId: delivered, verifyShotIds: new Set(["shot-61"]) });
        expect(summary.total).toBe(100);
        expect(Object.values(summary.byStatus).reduce((a, b) => a + b, 0)).toBe(100);
        expect(summary.byStatus.reshoot).toBe(5);
        expect(summary.byStatus.delivered).toBe(40);
        expect(summary.byStatus.adopted_undelivered).toBe(15);
        expect(summary.byStatus.verify).toBe(1);
        expect(summary.byStatus.pending_review).toBe(39);
        expect(summary.byTag.reference_missing).toBe(100);
        expect(rows[0].adoptedLabel).toBe("V2");
        expect(rows[0].actualSec).toBe(5);
        expect(filterProductionRows(rows, "reshoot").map((row) => row.no)).toEqual([1, 2, 3, 4, 5]);
    });

    test("采用文件删除显示失效不自动换版；无候选为缺片", () => {
        const shots = [
            shot({ id: "a", no: 1, state: "video_done", videoNodeId: "v1", review: { adopted: { nodeId: "v1", slotId: "gone", storageKey: "video:gone" } } }),
            shot({ id: "b", no: 2, state: "ready" }),
        ];
        const { rows, summary } = buildShotProductionRows(mirror(shots), [video("v1", [{ id: "s1", storageKey: "video:1" }])]);
        expect(rows[0].status).toBe("adopted_invalid");
        expect(rows[0].adopted?.storageKey).toBe("video:gone");
        expect(rows[1].status).toBe("missing");
        expect(summary.byTag.adopted_invalid).toBe(1);
    });
});
