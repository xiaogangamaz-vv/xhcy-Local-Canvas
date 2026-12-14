// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildNodeGenerationContext } from "./canvas-node-generation";
import { getConfigResourceInputNodes } from "@/lib/canvas/canvas-resource-references";
import { buildDirectorPrompt, DIRECTOR_DIMENSIONS, type DirectorSelection } from "@/lib/canvas/director-presets";
import i18n from "@/i18n";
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

describe("buildNodeGenerationContext · 配置节点导演后缀", () => {
    const selections: DirectorSelection[] = [{ presetId: "wong-kar-wai", dimensions: [...DIRECTOR_DIMENSIONS] }];
    const built = buildDirectorPrompt(selections);
    const suffix = i18n.language?.startsWith("en") ? built.promptEn : built.promptZh;
    const configWithDirector = (composerContent: string, directorSelections?: unknown) =>
        node({ id: "cfg-1", type: CanvasNodeType.Config, metadata: { composerContent, prompt: composerContent, ...(directorSelections !== undefined ? { directorSelections: directorSelections as DirectorSelection[] } : {}) } });
    const occurrences = (haystack: string, needle: string) => haystack.split(needle).length - 1;

    test("纯文本路径：带选择时后缀只拼一次到最终 prompt 末尾，并给出风格标签", () => {
        const config = configWithDirector("生成 1 张电商主图", selections);
        const context = buildNodeGenerationContext("cfg-1", [config, textNode, imageNode], connections, "生成 1 张电商主图");
        expect(context.prompt.endsWith(suffix)).toBe(true);
        expect(occurrences(context.prompt, suffix)).toBe(1);
        expect(context.prompt).toContain("保留商品原图细节");
        expect(context.directorLabel).toBeTruthy();
        expect(context.directorLabel).toContain("王家卫");
    });

    test("composer/@ 路径：带选择时同样拼后缀，引用挑选口径不变", () => {
        const config = configWithDirector("@[node:img-1] 照着这张图生成", selections);
        const context = buildNodeGenerationContext("cfg-1", [config, textNode, imageNode], connections, "@[node:img-1] 照着这张图生成");
        expect(context.imageCount).toBe(1);
        expect(context.textCount).toBe(0);
        expect(context.prompt.endsWith(suffix)).toBe(true);
        expect(occurrences(context.prompt, suffix)).toBe(1);
        expect(context.directorLabel).toBeTruthy();
    });

    test("无选择时不拼后缀、无标签，定稿与此前一致", () => {
        const config = configWithDirector("生成 1 张电商主图");
        const context = buildNodeGenerationContext("cfg-1", [config, textNode, imageNode], connections, "生成 1 张电商主图");
        expect(context.directorLabel).toBeUndefined();
        expect(context.prompt).not.toContain(suffix);
    });

    test("metadata 里的非法选择被消毒丢弃，不拼后缀", () => {
        const config = configWithDirector("生成 1 张电商主图", [{ presetId: "nobody", dimensions: ["palette"] }, { presetId: "wes-anderson", dimensions: ["bogus"] }]);
        const context = buildNodeGenerationContext("cfg-1", [config], [], "生成 1 张电商主图");
        expect(context.directorLabel).toBeUndefined();
        expect(context.prompt).toBe("生成 1 张电商主图");
    });

    test("正文已以该后缀结尾时不重复拼", () => {
        const config = configWithDirector("x", selections);
        const already = `生成主图\n${suffix}`;
        const context = buildNodeGenerationContext("cfg-1", [config], [], already);
        expect(context.prompt).toBe(already);
        expect(occurrences(context.prompt, suffix)).toBe(1);
    });

    test("非配置节点即使带选择字段也不拼后缀", () => {
        const text = node({ id: "text-9", type: CanvasNodeType.Text, metadata: { content: "", directorSelections: selections } });
        const context = buildNodeGenerationContext("text-9", [text], [], "写一段文案");
        expect(context.directorLabel).toBeUndefined();
        expect(context.prompt).toBe("写一段文案");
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

describe("buildNodeGenerationContext · 独立风格节点", () => {
    const styleNode = (id: string, metadata: Record<string, unknown>) => node({ id, type: CanvasNodeType.Style, metadata: metadata as never });
    const noir = [{ presetId: "film-noir", dimensions: ["style", "lighting"] }];

    test("风格连入图片节点：后缀拼到图片生成定稿，风格节点不算参考图/文本", () => {
        const style = styleNode("sty-1", { directorSelections: noir });
        const context = buildNodeGenerationContext("img-1", [imageNode, style], [{ id: "s1", fromNodeId: "sty-1", toNodeId: "img-1" }], "雨夜街道");
        expect(context.prompt).toContain("雨夜街道");
        expect(context.prompt).toContain("黑白犯罪片的宿命氛围");
        expect(context.directorLabel).toContain("黑色电影");
        expect(context.imageCount).toBe(0);
        expect(context.textCount).toBe(0);
    });

    test("风格连入配置：与配置自有勾选合并，同维度风格节点后选覆盖", () => {
        const config = node({ id: "cfg-1", type: CanvasNodeType.Config, metadata: { composerContent: "主图", prompt: "主图", directorSelections: [{ presetId: "wes-anderson", dimensions: ["palette", "composition"] }] } });
        const style = styleNode("sty-1", { directorSelections: [{ presetId: "cyberpunk", dimensions: ["palette"] }] });
        const context = buildNodeGenerationContext("cfg-1", [config, style], [{ id: "s1", fromNodeId: "sty-1", toNodeId: "cfg-1" }], "主图");
        expect(context.prompt).toContain("霓虹色板");
        expect(context.prompt).not.toContain("粉彩色板");
        expect(context.prompt).toContain("绝对居中对称构图");
    });

    test("自建配色与调色分级随风格节点拼后缀，标签含调色名", () => {
        const style = styleNode("sty-1", { directorSelections: [], stylePalette: ["#FF0000", "#00ff00"], styleGrading: "teal-orange" });
        const context = buildNodeGenerationContext("img-1", [imageNode, style], [{ id: "s1", fromNodeId: "sty-1", toNodeId: "img-1" }], "产品图");
        expect(context.prompt).toContain("#ff0000");
        expect(context.prompt).toContain("青橙大片调");
        expect(context.directorLabel).toContain("青橙大片");
    });

    test("空风格节点连入不改变定稿（逐字节一致）", () => {
        const style = styleNode("sty-1", { directorSelections: [] });
        const context = buildNodeGenerationContext("img-1", [imageNode, style], [{ id: "s1", fromNodeId: "sty-1", toNodeId: "img-1" }], "产品图");
        expect(context.prompt).toBe("产品图");
        expect(context.directorLabel).toBeUndefined();
    });

    test("配置自有配色/调色在无风格节点时同样生效", () => {
        const config = node({ id: "cfg-1", type: CanvasNodeType.Config, metadata: { composerContent: "主图", prompt: "主图", stylePalette: ["#123456"], styleGrading: "cold-steel" } });
        const context = buildNodeGenerationContext("cfg-1", [config], [], "主图");
        expect(context.prompt).toContain("#123456");
        expect(context.prompt).toContain("冷钢蓝调");
    });
});
