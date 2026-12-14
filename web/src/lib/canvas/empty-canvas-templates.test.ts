// @ts-ignore bun:test 仅在 bun test 运行时可用。
import { describe, expect, test } from "bun:test";

import { CanvasNodeType } from "@/types/canvas";

import { validateConnection } from "./canvas-node-geometry";
import { buildEmptyCanvasTemplate, EMPTY_CANVAS_TEMPLATE_IDS, type EmptyCanvasTemplateLabels } from "./empty-canvas-templates";

const labels: EmptyCanvasTemplateLabels = {
    ideaText: "一句话想法",
    imageConfig: "生图配置",
    sourceImage: "原图",
    videoConfig: "生视频配置",
    reverseText: "反推提示词",
    audioConfig: "音频配置",
    soundtrackPrompt: "降级说明",
    clipGroup: "片段组",
    clip: "片段",
    documentText: "文档",
};

describe("buildEmptyCanvasTemplate", () => {
    test("一句话出图/图片动起来：源节点连配置，配置模式正确", () => {
        const a = buildEmptyCanvasTemplate("one-line-image", labels);
        expect(a.nodes.map((n) => n.type)).toEqual([CanvasNodeType.Text, CanvasNodeType.Config]);
        expect(a.nodes[1].metadata?.generationMode).toBe("image");
        const b = buildEmptyCanvasTemplate("image-to-motion", labels);
        expect(b.nodes.map((n) => n.type)).toEqual([CanvasNodeType.Image, CanvasNodeType.Config]);
        expect(b.nodes[1].metadata?.generationMode).toBe("video");
    });
    test("看图配乐：图→文本→音频配置，降级说明写进提示词不冒充音乐", () => {
        const build = buildEmptyCanvasTemplate("image-soundtrack", labels);
        expect(build.nodes.map((n) => n.type)).toEqual([CanvasNodeType.Image, CanvasNodeType.Text, CanvasNodeType.Config]);
        expect(build.nodes[2].metadata?.generationMode).toBe("audio");
        expect(build.nodes[2].metadata?.prompt).toBe("降级说明");
        expect(build.connections).toHaveLength(2);
    });
    test("片段拼成片：组框+三片段成员；从文档开始：单文本节点", () => {
        const build = buildEmptyCanvasTemplate("clips-to-film", labels);
        expect(build.nodes[0].type).toBe(CanvasNodeType.Group);
        expect(build.nodes.slice(1).every((n) => n.type === CanvasNodeType.Video && n.metadata?.groupId === build.nodes[0].id)).toBe(true);
        expect(buildEmptyCanvasTemplate("from-document", labels).nodes.map((n) => n.type)).toEqual([CanvasNodeType.Text]);
    });
    test("全部预置连线过连线准入；seed 不同 id 不同（插入已有画布不撞）", () => {
        for (const id of EMPTY_CANVAS_TEMPLATE_IDS) {
            const build = buildEmptyCanvasTemplate(id, labels);
            for (const conn of build.connections) {
                expect(
                    validateConnection(
                        conn.fromNodeId,
                        conn.toNodeId,
                        build.nodes,
                        build.connections.filter((c) => c.id !== conn.id),
                    ).ok,
                ).toBe(true);
            }
        }
        expect(buildEmptyCanvasTemplate("one-line-image", labels, "s1").nodes[0].id).not.toBe(buildEmptyCanvasTemplate("one-line-image", labels, "s2").nodes[0].id);
        expect(buildEmptyCanvasTemplate("one-line-image", labels)).toEqual(buildEmptyCanvasTemplate("one-line-image", labels));
    });
});
