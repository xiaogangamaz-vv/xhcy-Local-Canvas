// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { CanvasNodeType } from "@/types/canvas";

import { validateConnection } from "./canvas-node-geometry";
import { validateStoryboardMirror } from "./storyboard-mirror";
import { buildProjectTemplate, deriveTemplateNodeId, JIANGNAN_TOWN_TEMPLATE_MESSAGE, PROJECT_TEMPLATE_IDS, type ProjectTemplateLabels } from "./project-templates";

const labels: ProjectTemplateLabels = { script: "剧本", storyboardBoard: "分镜表", config: "生成配置", productImage: "产品图", sellingPoints: "卖点" };

describe("buildProjectTemplate", () => {
    test("空白模板即现状：无节点无连线无待发消息", () => {
        expect(buildProjectTemplate("blank", labels)).toEqual({ nodes: [], connections: [] });
    });

    test("江南古镇模板复用 M1 口径：只带待发消息，不预置节点", () => {
        const build = buildProjectTemplate("jiangnan-town", labels);
        expect(build.nodes).toEqual([]);
        expect(build.connections).toEqual([]);
        expect(build.pendingAgentMessage).toBe(JIANGNAN_TOWN_TEMPLATE_MESSAGE);
        expect(build.pendingAgentMessage).toContain("scene-building");
    });

    test("分镜短片起手：剧本本 + 分镜表（空镜像合法）+ 配置，链式预连线", () => {
        const build = buildProjectTemplate("storyboard-short", labels);
        expect(build.nodes.map((item) => item.type)).toEqual([CanvasNodeType.Text, CanvasNodeType.Text, CanvasNodeType.Config]);
        expect(build.nodes.map((item) => item.title)).toEqual(["剧本", "分镜表", "生成配置"]);
        const board = build.nodes[1];
        expect(validateStoryboardMirror(board.metadata?.storyboard)).toEqual({ version: 1, step: 0, confirmedSteps: [], shots: [] });
        expect(build.connections.map((item) => [item.fromNodeId, item.toNodeId])).toEqual([
            [build.nodes[0].id, build.nodes[1].id],
            [build.nodes[1].id, build.nodes[2].id],
        ]);
    });

    test("电商套图起手：产品图占位 + 卖点文本 + 配置，两条边都汇入配置", () => {
        const build = buildProjectTemplate("ecommerce-set", labels);
        expect(build.nodes.map((item) => item.type)).toEqual([CanvasNodeType.Image, CanvasNodeType.Text, CanvasNodeType.Config]);
        expect(build.nodes[0].metadata?.content).toBe("");
        expect(build.connections).toHaveLength(2);
        expect(build.connections.every((item) => item.toNodeId === build.nodes[2].id)).toBe(true);
    });

    test("全部模板的预置连线都过连线准入（full 级）", () => {
        for (const templateId of PROJECT_TEMPLATE_IDS) {
            const build = buildProjectTemplate(templateId, labels);
            for (const connection of build.connections) {
                const verdict = validateConnection(connection.fromNodeId, connection.toNodeId, build.nodes, build.connections.filter((item) => item.id !== connection.id));
                expect(verdict.ok).toBe(true);
            }
        }
    });

    test("确定性：同模板构造两次逐字相同，id 由模板+角色+序号派生", () => {
        expect(buildProjectTemplate("storyboard-short", labels)).toEqual(buildProjectTemplate("storyboard-short", labels));
        expect(buildProjectTemplate("ecommerce-set", labels)).toEqual(buildProjectTemplate("ecommerce-set", labels));
        expect(deriveTemplateNodeId("storyboard-short", "text", 0)).not.toBe(deriveTemplateNodeId("storyboard-short", "text", 1));
        expect(deriveTemplateNodeId("storyboard-short", "text", 0)).not.toBe(deriveTemplateNodeId("ecommerce-set", "text", 0));
    });
});
