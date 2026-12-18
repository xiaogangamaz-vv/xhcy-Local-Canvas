// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";
import { strToU8, zipSync, zlibSync } from "fflate";

import { TEXT_IMPORT_MAX_BYTES, decodePlainText, extractPdfText, importTextDocument, parseDocx, parseMarkdown } from "./text-document-import";

const encode = (text: string) => new TextEncoder().encode(text);

function makeDocx(documentXml: string, extra: Record<string, Uint8Array> = {}): Uint8Array {
    return zipSync({ "word/document.xml": strToU8(documentXml), ...extra });
}

function makePdf(contentStream: string, extraObjects = ""): Uint8Array {
    const compressed = zlibSync(strToU8(contentStream));
    const head = encode(`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n2 0 obj<</Length ${compressed.length}/Filter/FlateDecode>>stream\n`);
    const tail = encode(`\nendstream endobj\n${extraObjects}\ntrailer<</Root 1 0 R>>\n%%EOF`);
    const out = new Uint8Array(head.length + compressed.length + tail.length);
    out.set(head, 0);
    out.set(compressed, head.length);
    out.set(tail, head.length + compressed.length);
    return out;
}

describe("导入入口门控", () => {
    test("超限在解析前拒绝并带实际大小", () => {
        const result = importTextDocument("big.txt", new Uint8Array(TEXT_IMPORT_MAX_BYTES + 1));
        expect(result).toEqual({ ok: false, code: "tooLarge", detail: "20.0MB" });
    });
    test("空文件与不支持扩展名明示", () => {
        expect(importTextDocument("a.txt", new Uint8Array(0))).toEqual({ ok: false, code: "empty" });
        expect(importTextDocument("a.txt", encode("   \n "))).toEqual({ ok: false, code: "empty" });
        expect(importTextDocument("a.doc", encode("x")).ok).toBe(false);
        expect(importTextDocument("a.png", encode("x"))).toMatchObject({ ok: false, code: "unsupported" });
    });
});

describe("txt 解码", () => {
    test("UTF-8 / BOM / GB18030 回落", () => {
        expect(decodePlainText(encode("中文 abc"))).toBe("中文 abc");
        expect(decodePlainText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe("a");
        // “中文”的 GBK 编码字节，UTF-8 严格解码失败后走 GB18030。
        expect(decodePlainText(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]))).toBe("中文");
        const result = importTextDocument("笔记.txt", encode("第一行\n第二行"));
        expect(result).toMatchObject({ ok: true, format: "txt", text: "第一行\n第二行" });
    });
});

describe("md 解析", () => {
    test("标题/列表/引用/行内标记转纯文本+标记层", () => {
        const { text, rich } = parseMarkdown("# 大标题\n正文**加粗**与*斜体*和~~删除~~\n- 苹果\n- 香蕉\n1. 第一步\n> 引用句\n[链接文字](https://example.com)");
        expect(text).toBe("大标题\n正文加粗与斜体和删除\n苹果\n香蕉\n第一步\n引用句\n链接文字");
        expect(rich?.lines).toEqual([
            { line: 0, heading: 1 },
            { line: 2, list: "bullet" },
            { line: 3, list: "bullet" },
            { line: 4, list: "ordered" },
            { line: 5, quote: true },
        ]);
        expect(rich?.marks).toEqual([
            { start: 6, end: 8, kinds: ["bold"] },
            { start: 9, end: 11, kinds: ["italic"] },
            { start: 12, end: 14, kinds: ["strike"] },
        ]);
    });
    test("代码围栏保留内容、未闭合标记原样保留", () => {
        const { text } = parseMarkdown("```\nconst a = 1;\n```\n**未闭合");
        expect(text).toBe("const a = 1;\n**未闭合");
    });
});

describe("docx 解析", () => {
    const documentXml = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>产品标题</w:t></w:r></w:p>
        <w:p><w:r><w:t>普通</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>加粗</w:t></w:r><w:r><w:rPr><w:i/><w:u w:val="single"/></w:rPr><w:t>斜体下划线</w:t></w:r><w:r><w:t xml:space="preserve"> &amp; 符号</w:t></w:r></w:p>
        <w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>列表项一</w:t></w:r></w:p>
        <w:p><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>编号项</w:t></w:r></w:p>
        <w:p/>
        <w:p><w:r><w:t>末行</w:t><w:br/><w:t>换行后</w:t></w:r></w:p>
    </w:body></w:document>`;
    const numberingXml = `<w:numbering xmlns:w="x"><w:abstractNum w:abstractNumId="0"><w:lvl><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:lvl><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;

    test("构造最小 docx：段落/格式/标题/列表/实体/段内换行", () => {
        const { text, rich } = parseDocx(makeDocx(documentXml, { "word/numbering.xml": strToU8(numberingXml) }));
        expect(text).toBe("产品标题\n普通加粗斜体下划线 & 符号\n列表项一\n编号项\n\n末行\n换行后");
        expect(rich?.lines).toEqual([
            { line: 0, heading: 1 },
            { line: 2, list: "bullet" },
            { line: 3, list: "ordered" },
        ]);
        expect(rich?.marks).toEqual([
            { start: 7, end: 9, kinds: ["bold"] },
            { start: 9, end: 14, kinds: ["italic", "underline"] },
        ]);
    });
    test("损坏 docx 明示 corrupt，不产出半成品", () => {
        expect(importTextDocument("a.docx", encode("not a zip at all"))).toMatchObject({ ok: false, code: "corrupt" });
        expect(importTextDocument("a.docx", zipSync({ "word/styles.xml": strToU8("<x/>") }))).toMatchObject({ ok: false, code: "corrupt" });
        expect(importTextDocument("a.docx", makeDocx("<w:document><w:body/></w:document>"))).toEqual({ ok: false, code: "empty" });
    });
});

describe("pdf 提取", () => {
    test("FlateDecode 内容流 Tj/TJ/换行/转义", () => {
        const pdf = makePdf("BT /F1 12 Tf (Hello \\(World\\)) Tj T* [(Second) -200 (line) 40 (!)] TJ ET");
        expect(extractPdfText(pdf).text).toBe("Hello (World)\nSecond line!");
        expect(importTextDocument("a.pdf", pdf)).toMatchObject({ ok: true, format: "pdf" });
    });
    test("未压缩内容流与十六进制 UTF-16BE 字符串", () => {
        const pdf = encode("%PDF-1.4\n2 0 obj<</Length 60>>stream\nBT <FEFF4E2D6587> Tj ET\nendstream endobj\n%%EOF");
        expect(extractPdfText(pdf).text).toBe("中文");
    });
    test("ToUnicode CMap 映射双字节编码字体", () => {
        const cmap = "/CIDInit /ProcSet findresource begin 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0001> <4E2D> <0002> <6587> endbfchar end";
        const cmapCompressed = zlibSync(strToU8(cmap));
        const head = encode(`%PDF-1.4\n3 0 obj<</Length ${cmapCompressed.length}/Filter/FlateDecode>>stream\n`);
        const content = makePdf("BT <00010002> Tj ET");
        const out = new Uint8Array(head.length + cmapCompressed.length + 20 + content.length);
        out.set(head, 0);
        out.set(cmapCompressed, head.length);
        out.set(encode("\nendstream endobj\n"), head.length + cmapCompressed.length);
        out.set(content, head.length + cmapCompressed.length + 18);
        expect(extractPdfText(out).text).toBe("中文");
    });
    test("失败形态细化：扫描版 / 乱码 / 加密 / 非 pdf 分别明示", () => {
        const scanned = makePdf("q 612 0 0 792 0 0 cm /Im1 Do Q"); // 只有图片绘制，无文本算子
        expect(importTextDocument("scan.pdf", scanned)).toEqual({ ok: false, code: "pdfScanned" });
        const garbled = makePdf("BT <E001E002E003E004E005E006> Tj ET"); // 私用区编码，无 ToUnicode
        expect(importTextDocument("font.pdf", garbled)).toEqual({ ok: false, code: "pdfGarbled" });
        const encrypted = makePdf("BT (secret) Tj ET", "trailer<</Encrypt 5 0 R>>");
        expect(importTextDocument("lock.pdf", encrypted)).toEqual({ ok: false, code: "pdfEncrypted" });
        expect(importTextDocument("fake.pdf", encode("plain text renamed"))).toMatchObject({ ok: false, code: "corrupt" });
    });

    test("只有不支持过滤器的流报 pdfUnsupportedFilter 并带过滤器名", () => {
        const pdf = encode("%PDF-1.4\n2 0 obj<</Length 10/Filter/DCTDecode>>stream\n0123456789\nendstream endobj\n%%EOF");
        expect(importTextDocument("img.pdf", pdf)).toMatchObject({ ok: false, code: "pdfUnsupportedFilter", detail: "DCTDecode" });
    });

    test("部分页扫描部分页文本：导入文本部分并警告缺页（可恢复）", () => {
        const textPage = makePdf("BT (Hello page) Tj ET");
        const scanStream = zlibSync(strToU8("q 612 0 0 792 0 0 cm /Im1 Do Q"));
        const head = encode(`%PDF-1.4\n9 0 obj<</Length ${scanStream.length}/Filter/FlateDecode>>stream\n`);
        const tail = encode("\nendstream endobj\n");
        const out = new Uint8Array(head.length + scanStream.length + tail.length + textPage.length);
        out.set(head, 0);
        out.set(scanStream, head.length);
        out.set(tail, head.length + scanStream.length);
        out.set(textPage, head.length + scanStream.length + tail.length);
        const result = importTextDocument("mixed.pdf", out);
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.text).toContain("Hello page");
            expect(result.warnings?.join("")).toContain("扫描图片");
        }
    });

    test("每种失败形态都有可恢复路径，扫描版不冒充本地 OCR", async () => {
        const { textImportRecovery } = await import("./text-document-import");
        expect(textImportRecovery("pdfScanned").action).toBe("externalOcr");
        expect(textImportRecovery("pdfScanned").hint).toContain("不做 OCR");
        expect(textImportRecovery("pdfEncrypted").action).toBe("decrypt");
        expect(textImportRecovery("pdfGarbled").hint).toContain("乱码");
    });
});
