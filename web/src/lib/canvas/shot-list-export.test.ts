// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    buildShotListHtml,
    buildShotListRows,
    downloadShotListHtml,
    escapeShotListHtml,
    SHOT_LIST_FLAG_DIALOGUE_OVERRUN,
    SHOT_LIST_FLAG_MISSING_IMAGE,
    SHOT_LIST_FLAG_MISSING_VIDEO,
    SHOT_LIST_FLAG_THUMBNAIL_NOT_EMBEDDED,
    type ShotListRow,
} from "./shot-list-export";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return { type: CanvasNodeType.Text, title: partial.id, position: { x: 0, y: 0 }, width: 320, height: 200, metadata: {}, ...partial } as CanvasNodeData;
}

/** 分镜表节点：metadata.storyboard 放原始镜像（可带校验字段外的 speaker/dialogue/atmosphere）。 */
function mirrorNode(shots: unknown[]): CanvasNodeData {
    return node({ id: "board", metadata: { storyboard: { version: 1, step: 3, confirmedSteps: [], shots } } as CanvasNodeData["metadata"] });
}

function imageNode(id: string, metadata: CanvasNodeData["metadata"]): CanvasNodeData {
    return node({ id, type: CanvasNodeType.Image, metadata });
}

function videoNode(id: string, metadata: CanvasNodeData["metadata"]): CanvasNodeData {
    return node({ id, type: CanvasNodeType.Video, metadata });
}

describe("buildShotListRows", () => {
    test("returns null when no node carries a valid storyboard mirror", () => {
        expect(buildShotListRows([])).toBeNull();
        expect(buildShotListRows([node({ id: "plain" })])).toBeNull();
        expect(buildShotListRows([node({ id: "bad", metadata: { storyboard: { version: 2, shots: [] } } as unknown as CanvasNodeData["metadata"] })])).toBeNull();
        expect(downloadShotListHtml([node({ id: "plain" })], "项目")).toBeNull();
    });

    test("assembles rows: core fields from the mirror, extras and atmosphere label from raw shots", () => {
        const nodes = [
            mirrorNode([
                {
                    no: 1,
                    title: "码头夜话",
                    shotSize: "近景",
                    duration: 8,
                    state: "video_done",
                    imageNodeId: "img1",
                    videoNodeId: "vid1",
                    speaker: "阿婆",
                    dialogue: "船要开了。",
                    atmosphere: { timeId: "dusk", weatherId: "drizzle", lightingId: "rainyNight" },
                },
            ]),
            imageNode("img1", { content: "data:image/png;base64,AAA" }),
            videoNode("vid1", { content: "blob:video-url" }),
        ];
        const rows = buildShotListRows(nodes);
        expect(rows).toHaveLength(1);
        const row = rows![0];
        expect(row.no).toBe(1);
        expect(row.title).toBe("码头夜话");
        expect(row.shotSize).toBe("近景");
        expect(row.duration).toBe(8);
        expect(row.speaker).toBe("阿婆");
        expect(row.dialogue).toBe("船要开了。");
        expect(row.atmosphereLabel).toBe("黄昏 · 细雨 · 雨夜");
        expect(row.state).toBe("video_done");
        // 视频内容是 blob 地址内嵌不了，顺延到图片节点的 data:image 内容。
        expect(row.thumbnailDataUrl).toBe("data:image/png;base64,AAA");
        expect(row.flags).toEqual([]);
    });

    test("video product wins the thumbnail when its content is an image data URL", () => {
        const nodes = [
            mirrorNode([{ no: 1, state: "video_done", imageNodeId: "img1", videoNodeId: "vid1" }]),
            imageNode("img1", { content: "data:image/png;base64,IMG" }),
            videoNode("vid1", { content: "data:image/jpeg;base64,VID" }),
        ];
        expect(buildShotListRows(nodes)![0].thumbnailDataUrl).toBe("data:image/jpeg;base64,VID");
    });

    test("flags missing products only when a reference dangles (same missing semantics as the storyboard board)", () => {
        const nodes = [
            mirrorNode([
                { no: 1, state: "video_done", imageNodeId: "gone", videoNodeId: "also-gone" },
                { no: 2, state: "image_done" },
                { no: 3, state: "draft" },
            ]),
        ];
        const rows = buildShotListRows(nodes)!;
        expect(rows[0].flags).toContain(SHOT_LIST_FLAG_MISSING_IMAGE);
        expect(rows[0].flags).toContain(SHOT_LIST_FLAG_MISSING_VIDEO);
        expect(rows[1].flags).toEqual([]);
        expect(rows[2].flags).toEqual([]);
    });

    test("flags dialogue overrun by the shared estimate (0.8 + chars x 0.25 > 12)", () => {
        const long = "这是一句被写得过长的台词，按照语速估算根本说不完，需要拆镜或者改词处理。".repeat(2);
        const nodes = [mirrorNode([{ no: 1, state: "draft", dialogue: long }, { no: 2, state: "draft", dialogue: "走吧。" }])];
        const rows = buildShotListRows(nodes)!;
        expect(Array.from(long).length).toBeGreaterThan(45);
        expect(rows[0].flags).toContain(SHOT_LIST_FLAG_DIALOGUE_OVERRUN);
        expect(rows[1].flags).not.toContain(SHOT_LIST_FLAG_DIALOGUE_OVERRUN);
    });

    test("http/blob thumbnails are not embedded and get flagged instead of silently blank", () => {
        const nodes = [mirrorNode([{ no: 1, state: "image_done", imageNodeId: "img1" }]), imageNode("img1", { content: "https://example.com/still.png" })];
        const row = buildShotListRows(nodes)![0];
        expect(row.thumbnailDataUrl).toBeUndefined();
        expect(row.flags).toContain(SHOT_LIST_FLAG_THUMBNAIL_NOT_EMBEDDED);
    });

    test("invalid atmosphere ids are rejected by the guards and produce an empty label", () => {
        const nodes = [mirrorNode([{ no: 1, state: "draft", atmosphere: { timeId: "bogus", weatherId: 42 } }])];
        expect(buildShotListRows(nodes)![0].atmosphereLabel).toBe("");
    });
});

describe("buildShotListHtml", () => {
    const row = (partial: Partial<ShotListRow>): ShotListRow => ({ no: 1, title: "", atmosphereLabel: "", state: "draft", flags: [], ...partial });

    test("escapes user text: dialogue with markup never appears raw", () => {
        const html = buildShotListHtml("项目<一>", [row({ dialogue: '<script>alert("x")</script>', speaker: "<b>阿婆</b>", title: "标题&一" })]);
        expect(html).not.toContain("<script>alert");
        expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
        expect(html).not.toContain("<b>阿婆</b>");
        expect(html).toContain("&lt;b&gt;阿婆&lt;/b&gt;");
        expect(html).toContain("标题&amp;一");
        expect(html).toContain("项目&lt;一&gt;");
        expect(escapeShotListHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
    });

    test("header carries project title, shot count and total duration; table carries all columns", () => {
        const html = buildShotListHtml("古镇夜话", [row({ no: 1, duration: 8 }), row({ no: 2, duration: 7.5, state: "video_done", flags: [SHOT_LIST_FLAG_MISSING_VIDEO] })]);
        expect(html).toContain("古镇夜话");
        expect(html).toContain("总镜数：2");
        expect(html).toContain("总时长：15.5 秒");
        for (const header of ["镜号", "缩略图", "标题", "景别", "时长", "说话人", "台词", "氛围", "状态", "质检标记"]) {
            expect(html).toContain(`<th>${header}</th>`);
        }
        expect(html).toContain("已出片");
        expect(html).toContain(SHOT_LIST_FLAG_MISSING_VIDEO);
    });

    test("embedded thumbnails render as img tags with the data URL", () => {
        const html = buildShotListHtml("项目", [row({ thumbnailDataUrl: "data:image/png;base64,AAA" })]);
        expect(html).toContain('<img src="data:image/png;base64,AAA"');
    });
});
