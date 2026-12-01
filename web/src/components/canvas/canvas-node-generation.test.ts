// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildNodeGenerationContext } from "./canvas-node-generation";
import { getConfigResourceInputNodes } from "@/lib/canvas/canvas-resource-references";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

const node = (partial: Partial<CanvasNodeData> & { id: string; type: CanvasNodeData["type"] }): CanvasNodeData => ({
    title: partial.id,
    position: { x: 0, y: 0 },
    width: 200,
    height: 200,
    ...partial,
});

const imageNode = node({ id: "img-1", type: CanvasNodeType.Image, metadata: { content: "data:image/png;base64,AAA", mimeType: "image/png" } });
const textNode = node({ id: "text-1", type: CanvasNodeType.Text, metadata: { content: "保留商品原图细节" } });
const configNode = (composerContent: string) => node({ id: "cfg-1", type: CanvasNodeType.Config, metadata: { composerContent, prompt: composerContent } });

const connections: CanvasConnection[] = [
    { id: "c1", fromNodeId: "text-1", toNodeId: "cfg-1" },
    { id: "c2", fromNodeId: "img-1", toNodeId: "cfg-1" },
];

describe("buildNodeGenerationContext · 配置节点", () => {
    test("纯文本提示词（无 @ 引用）时回退到全部已连接资源，参考图不被丢弃", () => {
        const config = configNode("生成 1 张电商主图");
        const context = buildNodeGenerationContext("cfg-1", [config, textNode, imageNode], connections, "生成 1 张电商主图");
        expect(context.imageCount).toBe(1);
        expect(context.referenceImages.map((image) => image.id)).toEqual(["img-1"]);
        expect(context.textCount).toBe(1);
        expect(context.prompt).toContain("生成 1 张电商主图");
        expect(context.prompt).toContain("保留商品原图细节");
    });

    test("@ 引用只指向图片时按引用挑选：图片入选、未被引用的文本不入选", () => {
        const config = configNode("@[node:img-1] 照着这张图生成");
        const context = buildNodeGenerationContext("cfg-1", [config, textNode, imageNode], connections, "@[node:img-1] 照着这张图生成");
        expect(context.imageCount).toBe(1);
        expect(context.textCount).toBe(0);
    });

    test("@ 引用只指向文本时按引用挑选：文本入选、未被引用的图片不入选", () => {
        const config = configNode("@[node:text-1]");
        const context = buildNodeGenerationContext("cfg-1", [config, textNode, imageNode], connections, "@[node:text-1]");
        expect(context.imageCount).toBe(0);
        expect(context.textCount).toBe(1);
        expect(context.prompt).toContain("保留商品原图细节");
    });

    test("@ 引用全部失效（节点已删）时回退到全部已连接资源", () => {
        const config = configNode("@[node:gone-1] 生成主图");
        const context = buildNodeGenerationContext("cfg-1", [config, textNode, imageNode], connections, "@[node:gone-1] 生成主图");
        expect(context.imageCount).toBe(1);
        expect(context.textCount).toBe(1);
    });

    test("没有连接任何资源时正常返回空上下文", () => {
        const config = configNode("生成 1 张电商主图");
        const context = buildNodeGenerationContext("cfg-1", [config], [], "生成 1 张电商主图");
        expect(context.imageCount).toBe(0);
        expect(context.textCount).toBe(0);
        expect(context.prompt).toBe("生成 1 张电商主图");
    });
});

describe("getConfigResourceInputNodes", () => {
    test("返回配置节点实际消费的资源输入（文本与图片）", () => {
        const result = getConfigResourceInputNodes("cfg-1", [configNode("x"), textNode, imageNode], connections);
        expect(result.map((item) => item.id).sort()).toEqual(["img-1", "text-1"]);
    });

    test("没有连接时返回空数组", () => {
        expect(getConfigResourceInputNodes("cfg-1", [configNode("x")], [])).toEqual([]);
    });
});
