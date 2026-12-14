// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { clearFormat, extractPlainText, hashText, isMarkActive, lineFormatAt, makeRichFormat, remapRichFormat, richRenderLines, sanitizeRichFormat, selectedLineRange, toggleLineFormat, toggleMark } from "./text-rich-format";

describe("富文本存储双写口径", () => {
    test("纯文本提取与无格式逐字相同，标记不进下游文本", () => {
        const content = "标题行\n正文加粗部分结束";
        const rich = toggleMark(content, toggleLineFormat(content, undefined, 0, 0, { heading: 1 }), 7, 9, "bold");
        expect(rich).toBeDefined();
        expect(extractPlainText(content)).toBe(content);
        expect(extractPlainText(content)).not.toContain("*");
        expect(rich!.baseHash).toBe(hashText(content));
    });

    test("旧项目无 richText / 未知版本 / 文本被别处改动都回落纯文本", () => {
        const content = "旧文本";
        expect(sanitizeRichFormat(undefined, content)).toBeUndefined();
        expect(sanitizeRichFormat(null, content)).toBeUndefined();
        expect(sanitizeRichFormat({ v: 2, baseHash: hashText(content), baseLength: content.length, marks: [], lines: [] }, content)).toBeUndefined();
        const rich = toggleMark(content, undefined, 0, 2, "bold");
        expect(sanitizeRichFormat(rich, content)).toEqual(rich);
        // 面板/AI 改写改了纯文本后哈希对不上：格式失效，文本原样。
        expect(sanitizeRichFormat(rich, "改过的文本")).toBeUndefined();
        expect(sanitizeRichFormat({ ...rich, marks: [{ start: "x" }, { start: 0, end: 99, kinds: ["bold", "bogus"] }] }, content)?.marks).toEqual([{ start: 0, end: 3, kinds: ["bold"] }]);
    });

    test("无格式时 makeRichFormat 不落空壳", () => {
        expect(makeRichFormat("abc", [], [])).toBeUndefined();
        expect(makeRichFormat("abc", [{ start: 2, end: 2, kinds: ["bold"] }], [{ line: 9, heading: 1 }])).toBeUndefined();
    });
});

describe("行内标记开关", () => {
    test("加粗选区、部分重叠再加、整段已有则取消", () => {
        const content = "abcdefghij";
        let rich = toggleMark(content, undefined, 2, 6, "bold");
        expect(rich?.marks).toEqual([{ start: 2, end: 6, kinds: ["bold"] }]);
        expect(isMarkActive(rich, 2, 6, "bold")).toBe(true);
        expect(isMarkActive(rich, 2, 7, "bold")).toBe(false);
        rich = toggleMark(content, rich, 4, 8, "italic");
        expect(rich?.marks).toEqual([
            { start: 2, end: 4, kinds: ["bold"] },
            { start: 4, end: 6, kinds: ["bold", "italic"] },
            { start: 6, end: 8, kinds: ["italic"] },
        ]);
        rich = toggleMark(content, rich, 2, 6, "bold");
        expect(rich?.marks).toEqual([{ start: 4, end: 8, kinds: ["italic"] }]);
    });

    test("无选区不动作", () => {
        const content = "abc";
        const rich = toggleMark(content, undefined, 0, 3, "bold");
        expect(toggleMark(content, rich, 1, 1, "italic")).toEqual(rich);
    });
});

describe("块级格式开关", () => {
    const content = "第一行\n第二行\n第三行";
    test("无选区作用光标行，再点取消", () => {
        let rich = toggleLineFormat(content, undefined, 5, 5, { heading: 2 });
        expect(rich?.lines).toEqual([{ line: 1, heading: 2 }]);
        expect(lineFormatAt(content, rich, 6)?.heading).toBe(2);
        rich = toggleLineFormat(content, rich, 5, 5, { heading: 2 });
        expect(rich).toBeUndefined();
    });
    test("选区跨行整批设置列表，标题与列表互不清除", () => {
        let rich = toggleLineFormat(content, undefined, 0, content.length, { list: "bullet" });
        expect(rich?.lines.map((entry) => entry.list)).toEqual(["bullet", "bullet", "bullet"]);
        rich = toggleLineFormat(content, rich, 0, 3, { heading: 1 });
        expect(rich?.lines[0]).toEqual({ line: 0, list: "bullet", heading: 1 });
        expect(selectedLineRange(content, 0, 4)).toEqual([0, 0]); // 选区结束在行首不含下一行
    });
    test("清除格式：有选区清选区，无选区清整段", () => {
        let rich = toggleMark(content, toggleLineFormat(content, undefined, 0, 0, { quote: true }), 0, 3, "bold");
        rich = clearFormat(content, rich, 0, 3);
        expect(rich).toBeUndefined();
        const rich2 = toggleMark(content, undefined, 4, 7, "italic");
        expect(clearFormat(content, rich2, 0, 0)).toBeUndefined();
    });
});

describe("编辑平移 remap", () => {
    test("标记前插入平移、标记内插入扩张、边界插入不扩张、删除收缩", () => {
        const content = "abcdefghij";
        const rich = toggleMark(content, undefined, 3, 7, "bold"); // defg
        expect(remapRichFormat(content, "XXabcdefghij", rich)?.marks).toEqual([{ start: 5, end: 9, kinds: ["bold"] }]);
        expect(remapRichFormat(content, "abcdeZZfghij", rich)?.marks).toEqual([{ start: 3, end: 9, kinds: ["bold"] }]);
        expect(remapRichFormat(content, "abcZZdefghij", rich)?.marks).toEqual([{ start: 5, end: 9, kinds: ["bold"] }]);
        expect(remapRichFormat(content, "abcdefgZZhij", rich)?.marks).toEqual([{ start: 3, end: 7, kinds: ["bold"] }]);
        expect(remapRichFormat(content, "abcghij", rich)?.marks).toEqual([{ start: 3, end: 4, kinds: ["bold"] }]);
        expect(remapRichFormat(content, "", rich)).toBeUndefined();
        expect(remapRichFormat(content, "全新文本", undefined)).toBeUndefined();
    });
    test("换行增删时块级格式行号平移", () => {
        const content = "甲\n乙\n丙";
        const rich = toggleLineFormat(content, undefined, 4, 4, { heading: 1 }); // 丙行
        expect(rich?.lines).toEqual([{ line: 2, heading: 1 }]);
        expect(remapRichFormat(content, "甲\n新行\n乙\n丙", rich)?.lines).toEqual([{ line: 3, heading: 1 }]);
        expect(remapRichFormat(content, "甲丙", rich)).toBeUndefined();
    });
    test("平移后哈希锁定新文本", () => {
        const rich = toggleMark("abc", undefined, 0, 3, "bold");
        const next = remapRichFormat("abc", "abcd", rich);
        expect(next?.baseHash).toBe(hashText("abcd"));
        expect(sanitizeRichFormat(next, "abcd")).toEqual(next);
    });
});

describe("展示切分", () => {
    test("逐行切段与有序列表编号", () => {
        const content = "标题\n第一项\n第二项\n正文";
        let rich = toggleLineFormat(content, undefined, 0, 0, { heading: 1 });
        rich = toggleLineFormat(content, rich, 3, 9, { list: "ordered" });
        rich = toggleMark(content, rich, 11, 13, "bold");
        const lines = richRenderLines(content, rich);
        expect(lines.map((line) => line.orderedIndex)).toEqual([undefined, 1, 2, undefined]);
        expect(lines[0].format?.heading).toBe(1);
        expect(lines[3].segments).toEqual([{ text: "正文", kinds: ["bold"] }]);
        expect(richRenderLines("纯\n文本", undefined).map((line) => line.segments[0].text)).toEqual(["纯", "文本"]);
        expect(richRenderLines("", undefined)[0].segments).toEqual([{ text: "", kinds: [] }]);
    });
});
