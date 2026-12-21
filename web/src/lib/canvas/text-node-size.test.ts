// @ts-ignore bun:test 仅在 bun test 运行时可用。
import { describe, expect, test } from "bun:test";

import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { applyTextAutoSizes, deriveTextNodeSize, fitTextNode, manualTextNodeResize, TEXT_NODE_MAX_HEIGHT } from "./text-node-size";
import { makeRichFormat } from "./text-rich-format";

function textNode(content: string, patch: Partial<CanvasNodeData> = {}): CanvasNodeData {
    return {
        id: "t1",
        type: CanvasNodeType.Text,
        title: "文本",
        position: { x: 100, y: 200 },
        width: 340,
        height: 240,
        metadata: { content, status: "success", fontSize: 14 },
        ...patch,
    };
}

const cjk = (count: number) => "字".repeat(count);

describe("文本节点自适应档位（短 176 / 中长 224–300 / 长上限 332）", () => {
    test("短文小卡 176，高按下限", () => {
        expect(deriveTextNodeSize(textNode("你好世界"))).toEqual({ width: 176, height: 96, scrollable: false });
        expect(deriveTextNodeSize(textNode(cjk(30)))).toEqual({ width: 176, height: 133, scrollable: false });
    });

    test("中长文逐档变宽", () => {
        expect(deriveTextNodeSize(textNode(cjk(45)))?.width).toBe(224);
        expect(deriveTextNodeSize(textNode(cjk(80)))?.width).toBe(260);
        expect(deriveTextNodeSize(textNode(cjk(120)))?.width).toBe(300);
    });

    test("长文宽高都封顶 332，超高内部滚动", () => {
        expect(deriveTextNodeSize(textNode(cjk(200)))).toEqual({ width: 332, height: 294, scrollable: false });
        const long = deriveTextNodeSize(textNode(cjk(600)));
        expect(long?.width).toBe(332);
        expect(long?.height).toBe(TEXT_NODE_MAX_HEIGHT);
        expect(long?.scrollable).toBe(true);
    });

    test("多行短句不被推成宽卡，高随行数长", () => {
        const size = deriveTextNodeSize(textNode(Array.from({ length: 10 }, () => "短句").join("\n")));
        expect(size).toEqual({ width: 176, height: 294, scrollable: false });
    });

    test("标题参与测量：长标题抬档，短标题不影响", () => {
        expect(deriveTextNodeSize(textNode("短", { title: cjk(10) }))?.width).toBe(176);
        expect(deriveTextNodeSize(textNode("短", { title: cjk(20) }))?.width).toBe(300);
        expect(deriveTextNodeSize(textNode("短", { title: cjk(60) }))?.width).toBe(332);
    });

    test("字号参与测量：大字号同文更高", () => {
        const small = deriveTextNodeSize(textNode(cjk(6)));
        const big = deriveTextNodeSize(textNode(cjk(6), { metadata: { content: cjk(6), status: "success", fontSize: 28 } }));
        expect(big?.width).toBe(176);
        expect(big?.height).toBe(156);
        expect(big!.height).toBeGreaterThan(small!.height);
    });

    test("富文本标题行按放大行高计", () => {
        const content = "大标题\n正文";
        const richText = makeRichFormat(content, [], [{ line: 0, heading: 1 }]);
        const plain = deriveTextNodeSize(textNode(content));
        const rich = deriveTextNodeSize(textNode(content, { metadata: { content, status: "success", fontSize: 14, richText } }));
        expect(plain?.height).toBe(110);
        expect(rich?.height).toBe(116);
    });

    test("批次根节点预留徽标/翻页区，空文本中档，生成中占位不接管", () => {
        const batch = textNode(cjk(30), {
            metadata: {
                content: cjk(30),
                status: "success",
                fontSize: 14,
                primaryTextId: "a",
                texts: [
                    { id: "a", status: "success", content: cjk(30) },
                    { id: "b", status: "success", content: "备选" },
                ],
            },
        });
        expect(deriveTextNodeSize(batch)).toEqual({ width: 176, height: 181, scrollable: false });
        expect(deriveTextNodeSize(textNode(""))).toEqual({ width: 260, height: 168, scrollable: false });
        const loading = textNode("", { metadata: { content: "", status: "loading", primaryTextId: "a", texts: [{ id: "a", status: "loading", content: "" }] } });
        expect(deriveTextNodeSize(loading)).toBeNull();
        expect(fitTextNode(loading)).toBe(loading);
    });
});

describe("编辑增删实时跟随与批量收敛", () => {
    test("增字变宽变高、删字缩回，左上角锚定不动", () => {
        const short = fitTextNode(textNode("你好"));
        expect([short.width, short.height]).toEqual([176, 96]);
        const grown = fitTextNode({ ...short, metadata: { ...short.metadata, content: cjk(120) } });
        expect([grown.width, grown.height]).toEqual([300, 225]);
        expect(grown.position).toEqual({ x: 100, y: 200 });
        const shrunk = fitTextNode({ ...grown, metadata: { ...grown.metadata, content: "好" } });
        expect([shrunk.width, shrunk.height]).toEqual([176, 96]);
    });

    test("applyTextAutoSizes 只动变化的文本节点，无变化返回原数组保 memo", () => {
        const image: CanvasNodeData = { id: "i1", type: CanvasNodeType.Image, title: "图", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: {} };
        const text = textNode("你好");
        const fitted = applyTextAutoSizes([image, text]);
        expect(fitted[0]).toBe(image);
        expect(fitted[1].width).toBe(176);
        // 第二轮同身份节点直接跳过（拖动/缩放其他节点时不重测全文）。
        expect(applyTextAutoSizes(fitted, fitted)).toBe(fitted);
        expect(applyTextAutoSizes(fitted)).toBe(fitted);
    });

    test("版本翻页切主稿后按新稿尺寸（外部更新同口径）", () => {
        const node = textNode(cjk(200), {
            metadata: {
                content: cjk(200),
                status: "success",
                fontSize: 14,
                primaryTextId: "b",
                texts: [
                    { id: "a", status: "success", content: "短稿" },
                    { id: "b", status: "success", content: cjk(200) },
                ],
            },
        });
        expect(fitTextNode(node).width).toBe(332);
        const flipped = { ...node, metadata: { ...node.metadata, content: "短稿", primaryTextId: "a" } };
        expect(fitTextNode(flipped).width).toBe(176);
    });
});

describe("手动尺寸规则：拖拽后尊重用户尺寸，恢复自适应才重新派生", () => {
    test("手动改尺寸关自适应，之后编辑增删不改尺寸", () => {
        const manual = manualTextNodeResize(fitTextNode(textNode("你好")), 520, 400, { x: 90, y: 190 });
        expect(manual.metadata?.textAutoSize).toBe(false);
        const edited = { ...manual, metadata: { ...manual.metadata, content: cjk(600) } };
        expect(fitTextNode(edited)).toBe(edited);
        expect(deriveTextNodeSize(edited)).toBeNull();
    });

    test("恢复自适应（textAutoSize=true）后按当前内容对齐", () => {
        const manual = manualTextNodeResize(textNode(cjk(45)), 520, 400);
        const restored = fitTextNode({ ...manual, metadata: { ...manual.metadata, textAutoSize: true } });
        expect(restored.width).toBe(224);
        expect(restored.height).toBe(156);
    });

    test("非文本节点不接管", () => {
        const image: CanvasNodeData = { id: "i1", type: CanvasNodeType.Image, title: "图", position: { x: 0, y: 0 }, width: 340, height: 240, metadata: { content: cjk(600) } };
        expect(fitTextNode(image)).toBe(image);
    });
});
