import { inflateSync, unzlibSync, unzipSync } from "fflate";

import { makeRichFormat, type RichLineFormat, type RichMark, type RichMarkKind, type TextRichFormat } from "./text-rich-format";

/**
 * 导入 docx/pdf/md/txt 进文本节点（ComfyReel 第三批泳道B，纯逻辑可单测，零新依赖）。
 *
 * - txt：直读，UTF-8 优先，失败回落 GB18030（中文记事本常见），BOM 识别 UTF-16。
 * - md：剥 Markdown 标记转纯文本，标题/列表/引用/加粗/斜体/删除线转富文本标记层。
 * - docx：fflate 解 zip + 解析 word/document.xml，段落/加粗/斜体/下划线/删除线/
 *   标题样式/列表（numbering.xml 判有序无序）转纯文本 + 标记层。图片/表格结构不保留，
 *   表格内段落按阅读顺序逐段落出文本。
 * - pdf：尽力文本提取——解 FlateDecode 内容流，解析 Tj/TJ/'/" 与 Td/TD/T* 换行，
 *   支持 ToUnicode CMap（bfchar/bfrange）与 UTF-16BE/WinAnsi 编码。失败形态细化
 *   （泳道 B）：扫描版（只有图片绘制、无文本层）pdfScanned、编码字体无 ToUnicode
 *   乱码 pdfGarbled、内容流只有不支持的过滤器（DCT/JBIG2/CCITT 等）
 *   pdfUnsupportedFilter、加密 pdfEncrypted、其余无文本 pdfNoText；每种都带
 *   可恢复路径说明（textImportRecovery），绝不把乱码当成功填进节点，
 *   也不做本地 OCR 冒充扫描版提取。部分页有文本、部分页扫描时导入有文本部分
 *   并在 warnings 里报扫描页数（可恢复：缺页另行处理）。
 * - 大小上限 20MB，超限在解析前拒绝并说明（调用方文案带上限数字）。
 */

export const TEXT_IMPORT_MAX_BYTES = 20 * 1024 * 1024;
export const TEXT_IMPORT_ACCEPT = ".txt,.md,.markdown,.docx,.pdf,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type TextImportFormat = "txt" | "md" | "docx" | "pdf";
export type TextImportErrorCode = "tooLarge" | "empty" | "unsupported" | "corrupt" | "pdfNoText" | "pdfEncrypted" | "pdfScanned" | "pdfGarbled" | "pdfUnsupportedFilter";
export type TextImportResult = { ok: true; format: TextImportFormat; text: string; rich?: TextRichFormat; warnings?: string[] } | { ok: false; code: TextImportErrorCode; detail?: string };

/**
 * 每种失败形态的可恢复路径（界面文案口径与此一致，i18n key 见报告清单）：
 * action=convert 转格式再导入 / decrypt 先解密 / externalOcr 用外部 OCR 后导入文本 /
 * shrink 压缩或拆分 / pickOther 换文件。扫描版不做本地 OCR 冒充。
 */
export function textImportRecovery(code: TextImportErrorCode): { action: "convert" | "decrypt" | "externalOcr" | "shrink" | "pickOther"; hint: string } {
    switch (code) {
        case "pdfScanned":
            return { action: "externalOcr", hint: "这是扫描版 PDF（只有图片、没有文本层），本机不做 OCR 冒充提取；请用外部 OCR 工具转成 txt/docx 后再导入，或把页面截图作为图片节点连入" };
        case "pdfGarbled":
            return { action: "convert", hint: "PDF 字体编码无法还原（缺 ToUnicode 映射），提取结果会是乱码已拦截；请用原软件另存为 txt/docx，或换一份带文本层的 PDF 再导入" };
        case "pdfUnsupportedFilter":
            return { action: "convert", hint: "PDF 内容流用了本机不支持的压缩/图像过滤器（如 DCT/JBIG2/CCITT）；请用 PDF 软件另存/打印为新 PDF，或转 txt/docx 后再导入" };
        case "pdfEncrypted":
            return { action: "decrypt", hint: "PDF 已加密，无法提取文本；请先解密，再转 txt/docx 或重新导入" };
        case "pdfNoText":
            return { action: "convert", hint: "PDF 里提取不到文本（可能是扫描版或编码字体）；请转成 txt/docx 再导入" };
        case "tooLarge":
            return { action: "shrink", hint: "文件超过导入上限；请拆分或压缩后再导入" };
        case "unsupported":
            return { action: "pickOther", hint: "只支持导入 .txt/.md/.docx/.pdf 文件" };
        case "empty":
            return { action: "pickOther", hint: "导入文件内容为空，未填入" };
        default:
            return { action: "convert", hint: "文件损坏或结构无法解析；请确认文件完整，或转成 txt/docx 后再导入" };
    }
}

export function textImportFormatOf(name: string): TextImportFormat | undefined {
    const ext = name.toLowerCase().split(".").pop();
    if (ext === "txt" || ext === "text" || ext === "log") return "txt";
    if (ext === "md" || ext === "markdown") return "md";
    if (ext === "docx") return "docx";
    if (ext === "pdf") return "pdf";
    return undefined;
}

/** 入口：先查大小与空文件，再按扩展名分派解析；任何失败都带明确错误码，不产出半成品。 */
export function importTextDocument(name: string, bytes: Uint8Array): TextImportResult {
    if (bytes.length > TEXT_IMPORT_MAX_BYTES) return { ok: false, code: "tooLarge", detail: `${(bytes.length / 1024 / 1024).toFixed(1)}MB` };
    if (!bytes.length) return { ok: false, code: "empty" };
    const format = textImportFormatOf(name);
    if (!format) return { ok: false, code: "unsupported", detail: name };
    try {
        const parsed: { text: string; rich?: TextRichFormat; warnings?: string[] } = format === "txt" ? { text: decodePlainText(bytes) } : format === "md" ? parseMarkdown(decodePlainText(bytes)) : format === "docx" ? parseDocx(bytes) : extractPdfText(bytes);
        if (!parsed.text.trim()) return { ok: false, code: format === "pdf" ? "pdfNoText" : "empty" };
        return { ok: true, format, text: parsed.text, rich: parsed.rich, warnings: parsed.warnings };
    } catch (error) {
        if (error instanceof TextImportFailure) return { ok: false, code: error.code, detail: error.detail };
        return { ok: false, code: "corrupt", detail: error instanceof Error ? error.message : String(error) };
    }
}

class TextImportFailure extends Error {
    constructor(
        readonly code: TextImportErrorCode,
        readonly detail?: string,
    ) {
        super(code);
    }
}

// --- txt / md 文本解码 ---

export function decodePlainText(bytes: Uint8Array): string {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes).replace(/^\uFEFF/, "");
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes).replace(/^\uFEFF/, "");
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
    } catch {
        try {
            return new TextDecoder("gb18030").decode(bytes);
        } catch {
            return new TextDecoder("windows-1252").decode(bytes);
        }
    }
}

// --- Markdown ---

/** 行内标记剥离：**加粗** *斜体* ~~删除线~~ `代码` [文字](链接) ![说明](图)。未闭合标记原样保留。 */
function parseMarkdownInline(source: string, baseOffset: number, marks: RichMark[]): string {
    let text = "";
    let rest = source;
    const patterns: Array<{ regex: RegExp; kind?: RichMarkKind }> = [
        { regex: /^\*\*([^*]+)\*\*/, kind: "bold" },
        { regex: /^__([^_]+)__/, kind: "bold" },
        { regex: /^~~([^~]+)~~/, kind: "strike" },
        { regex: /^\*([^*\n]+)\*/, kind: "italic" },
        { regex: /^_([^_\n]+)_/, kind: "italic" },
        { regex: /^`([^`]+)`/ },
        { regex: /^!\[([^\]]*)\]\([^)]*\)/ },
        { regex: /^\[([^\]]+)\]\([^)]*\)/ },
    ];
    while (rest) {
        const hit = patterns.map((pattern) => ({ pattern, match: pattern.regex.exec(rest) })).find((item) => item.match);
        if (hit?.match) {
            const inner = parseMarkdownInline(hit.match[1], baseOffset + text.length, marks);
            if (hit.pattern.kind && inner) marks.push({ start: baseOffset + text.length, end: baseOffset + text.length + inner.length, kinds: [hit.pattern.kind] });
            text += inner;
            rest = rest.slice(hit.match[0].length);
        } else {
            text += rest[0];
            rest = rest.slice(1);
        }
    }
    return text;
}

export function parseMarkdown(source: string): { text: string; rich?: TextRichFormat } {
    const lines: string[] = [];
    const marks: RichMark[] = [];
    const lineFormats: RichLineFormat[] = [];
    let offset = 0;
    let inFence = false;
    for (const rawLine of source.replace(/\r\n?/g, "\n").split("\n")) {
        if (/^\s*```/.test(rawLine)) {
            inFence = !inFence;
            continue;
        }
        let line = rawLine;
        let format: RichLineFormat | undefined;
        if (!inFence) {
            const heading = /^(#{1,6})\s+(.*)$/.exec(line);
            const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
            const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
            const quote = /^\s*>\s?(.*)$/.exec(line);
            if (heading) {
                format = { line: lines.length, heading: Math.min(heading[1].length, 3) as 1 | 2 | 3 };
                line = heading[2];
            } else if (bullet) {
                format = { line: lines.length, list: "bullet" };
                line = bullet[1];
            } else if (ordered) {
                format = { line: lines.length, list: "ordered" };
                line = ordered[1];
            } else if (quote) {
                format = { line: lines.length, quote: true };
                line = quote[1];
            }
            line = inFence ? line : parseMarkdownInline(line, offset, marks);
        }
        if (format) lineFormats.push(format);
        lines.push(line);
        offset += line.length + 1;
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    const text = lines.join("\n");
    return { text, rich: makeRichFormat(text, marks, lineFormats) };
}

// --- docx ---

function decodeXmlEntities(value: string): string {
    return value
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&");
}

function xmlAttr(tag: string, name: string): string | undefined {
    const match = new RegExp(`${name.replace(":", "\\:")}="([^"]*)"`).exec(tag);
    return match ? decodeXmlEntities(match[1]) : undefined;
}

/** numbering.xml：numId -> 是否有序（numFmt 非 bullet 即有序）；解析不到回落无序。 */
function docxNumberingKinds(files: Record<string, Uint8Array>): Map<string, "bullet" | "ordered"> {
    const kinds = new Map<string, "bullet" | "ordered">();
    const numbering = files["word/numbering.xml"];
    if (!numbering) return kinds;
    const xml = new TextDecoder().decode(numbering);
    const abstractKind = new Map<string, "bullet" | "ordered">();
    for (const match of xml.matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="([^"]*)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g)) {
        const fmt = /<w:numFmt\b[^>]*w:val="([^"]*)"/.exec(match[2])?.[1];
        abstractKind.set(match[1], fmt && fmt !== "bullet" && fmt !== "none" ? "ordered" : "bullet");
    }
    for (const match of xml.matchAll(/<w:num\b[^>]*w:numId="([^"]*)"[^>]*>([\s\S]*?)<\/w:num>/g)) {
        const abstractId = /<w:abstractNumId\b[^>]*w:val="([^"]*)"/.exec(match[2])?.[1];
        if (abstractId && abstractKind.has(abstractId)) kinds.set(match[1], abstractKind.get(abstractId)!);
    }
    return kinds;
}

export function parseDocx(bytes: Uint8Array): { text: string; rich?: TextRichFormat } {
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(bytes);
    } catch {
        throw new TextImportFailure("corrupt", "not a zip/docx package");
    }
    const documentXml = files["word/document.xml"];
    if (!documentXml) throw new TextImportFailure("corrupt", "word/document.xml missing");
    const xml = new TextDecoder().decode(documentXml);
    const numberingKinds = docxNumberingKinds(files);
    const lines: string[] = [];
    const marks: RichMark[] = [];
    const lineFormats: RichLineFormat[] = [];
    let offset = 0;
    const paragraphs = xml.match(/<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g) || [];
    for (const paragraph of paragraphs) {
        const style = /<w:pStyle\b[^>]*w:val="([^"]*)"/.exec(paragraph)?.[1] || "";
        const headingMatch = /(?:heading|标题)\s*([1-6])/i.exec(style);
        const numId = /<w:numPr>[\s\S]*?<w:numId\b[^>]*w:val="([^"]*)"/.exec(paragraph)?.[1];
        const hasNumPr = /<w:numPr>/.test(paragraph);
        let line = "";
        for (const run of paragraph.match(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g) || []) {
            const kinds: RichMarkKind[] = [];
            const flag = (tag: string) => {
                const match = new RegExp(`<w:${tag}(?:\\s[^>]*)?/?>`).exec(run);
                if (!match) return false;
                const val = xmlAttr(match[0], "w:val");
                return val === undefined || !["false", "0", "off", "none"].includes(val.toLowerCase());
            };
            if (flag("b")) kinds.push("bold");
            if (flag("i")) kinds.push("italic");
            if (flag("u")) kinds.push("underline");
            if (flag("strike")) kinds.push("strike");
            let runText = "";
            for (const token of run.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/g)) {
                runText += token[1] !== undefined ? decodeXmlEntities(token[1]) : token[0].startsWith("<w:tab") ? "\t" : "\n";
            }
            if (runText && kinds.length) marks.push({ start: offset + line.length, end: offset + line.length + runText.length, kinds });
            line += runText;
        }
        // 段内换行拆成多行，块级格式只挂首行。
        const subLines = line.split("\n");
        subLines.forEach((subLine, index) => {
            if (index === 0 && (headingMatch || hasNumPr)) {
                lineFormats.push({
                    line: lines.length,
                    heading: headingMatch ? (Math.min(Number(headingMatch[1]), 3) as 1 | 2 | 3) : undefined,
                    list: hasNumPr ? (numId ? numberingKinds.get(numId) || "bullet" : "bullet") : undefined,
                });
            }
            lines.push(subLine);
        });
        offset += line.length + 1;
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    const text = lines.join("\n");
    return { text, rich: makeRichFormat(text, marks, lineFormats) };
}

// --- pdf ---

const WIN_ANSI_HIGH: Record<number, string> = {
    0x80: "€",
    0x82: "‚",
    0x83: "ƒ",
    0x84: "„",
    0x85: "…",
    0x86: "†",
    0x87: "‡",
    0x88: "ˆ",
    0x89: "‰",
    0x8a: "Š",
    0x8b: "‹",
    0x8c: "Œ",
    0x8e: "Ž",
    0x91: "‘",
    0x92: "’",
    0x93: "“",
    0x94: "”",
    0x95: "•",
    0x96: "–",
    0x97: "—",
    0x98: "˜",
    0x99: "™",
    0x9a: "š",
    0x9b: "›",
    0x9c: "œ",
    0x9e: "ž",
    0x9f: "Ÿ",
};

function decodePdfBytes(bytes: Uint8Array, toUnicode: Map<number, string>): string {
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        let text = "";
        for (let i = 2; i + 1 < bytes.length; i += 2) text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
        return text;
    }
    // 双字节编码字体：偶数长度且多数码在 ToUnicode 表内才走映射，避免误伤单字节文本。
    if (toUnicode.size && bytes.length >= 2 && bytes.length % 2 === 0) {
        let hits = 0;
        for (let i = 0; i < bytes.length; i += 2) if (toUnicode.has((bytes[i] << 8) | bytes[i + 1])) hits += 1;
        if (hits >= bytes.length / 4) {
            let text = "";
            for (let i = 0; i < bytes.length; i += 2) text += toUnicode.get((bytes[i] << 8) | bytes[i + 1]) ?? "";
            return text;
        }
    }
    let text = "";
    for (const byte of bytes) text += WIN_ANSI_HIGH[byte] ?? String.fromCharCode(byte);
    return text;
}

function parseToUnicode(streamText: string, map: Map<number, string>) {
    const hexToText = (hex: string) => {
        let text = "";
        for (let i = 0; i + 3 < hex.length + 1 && i + 4 <= hex.length; i += 4) text += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
        return text || String.fromCharCode(parseInt(hex, 16) || 0);
    };
    for (const section of streamText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
        for (const pair of section[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) map.set(parseInt(pair[1], 16), hexToText(pair[2]));
    }
    for (const section of streamText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
        for (const range of section[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
            const from = parseInt(range[1], 16);
            const to = parseInt(range[2], 16);
            if (to - from > 0x10000) continue;
            if (range[3]) {
                const base = parseInt(range[3], 16);
                for (let code = from; code <= to; code += 1) map.set(code, String.fromCharCode(base + (code - from)));
            } else if (range[4]) {
                const targets = Array.from(range[4].matchAll(/<([0-9a-fA-F]+)>/g)).map((item) => hexToText(item[1]));
                targets.forEach((target, index) => map.set(from + index, target));
            }
        }
    }
}

type PdfStream = { dict: string; data: Uint8Array };

function pdfStreams(bytes: Uint8Array): PdfStream[] {
    const latin = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
    const streams: PdfStream[] = [];
    let cursor = 0;
    while (true) {
        const start = latin.indexOf("stream", cursor);
        if (start < 0) break;
        // 跳过 endstream 里的 stream 与字典里的误命中：stream 后必须是换行。
        if (latin.slice(start - 3, start) === "end" || !/^\r?\n/.test(latin.slice(start + 6, start + 8))) {
            cursor = start + 6;
            continue;
        }
        const dataStart = start + 6 + (latin[start + 6] === "\r" ? 2 : 1);
        const end = latin.indexOf("endstream", dataStart);
        if (end < 0) break;
        let dataEnd = end;
        if (latin[dataEnd - 1] === "\n") dataEnd -= 1;
        if (latin[dataEnd - 1] === "\r") dataEnd -= 1;
        const dict = latin.slice(Math.max(0, start - 1024), start);
        let data = bytes.slice(dataStart, dataEnd);
        if (/FlateDecode/.test(dict)) {
            try {
                data = unzlibSync(data);
            } catch {
                try {
                    data = inflateSync(data);
                } catch {
                    cursor = end + 9;
                    continue; // 解不开的流跳过，其它流仍可提取；全失败时由无文本判定明示。
                }
            }
        }
        streams.push({ dict, data });
        cursor = end + 9;
    }
    return streams;
}

/** 内容流文本算子解析：Tj/TJ/'/" 出字，Td/TD/T* 换行，TJ 大间距补空格。 */
function pdfContentText(data: Uint8Array, toUnicode: Map<number, string>): string {
    const source = Array.from(data, (byte) => String.fromCharCode(byte)).join("");
    let text = "";
    let operands: Array<{ kind: "string"; bytes: Uint8Array } | { kind: "number"; value: number } | { kind: "array"; items: Array<Uint8Array | number> }> = [];
    let i = 0;
    const readLiteral = (): Uint8Array => {
        const out: number[] = [];
        let depth = 1;
        i += 1;
        while (i < source.length && depth > 0) {
            const char = source[i];
            if (char === "\\") {
                const next = source[i + 1];
                const escapes: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
                if (next in escapes) {
                    out.push(escapes[next]);
                    i += 2;
                } else if (/[0-7]/.test(next || "")) {
                    const octal = /^[0-7]{1,3}/.exec(source.slice(i + 1, i + 4))![0];
                    out.push(parseInt(octal, 8) & 0xff);
                    i += 1 + octal.length;
                } else if (next === "\n" || next === "\r") {
                    i += next === "\r" && source[i + 2] === "\n" ? 3 : 2;
                } else {
                    out.push(next?.charCodeAt(0) ?? 92);
                    i += 2;
                }
            } else if (char === "(") {
                depth += 1;
                out.push(40);
                i += 1;
            } else if (char === ")") {
                depth -= 1;
                if (depth > 0) out.push(41);
                i += 1;
            } else {
                out.push(char.charCodeAt(0) & 0xff);
                i += 1;
            }
        }
        return new Uint8Array(out);
    };
    const readHex = (): Uint8Array => {
        const end = source.indexOf(">", i);
        const hex = source.slice(i + 1, end < 0 ? source.length : end).replace(/\s/g, "");
        i = end < 0 ? source.length : end + 1;
        const padded = hex.length % 2 ? `${hex}0` : hex;
        const out = new Uint8Array(padded.length / 2);
        for (let j = 0; j < out.length; j += 1) out[j] = parseInt(padded.slice(j * 2, j * 2 + 2), 16);
        return out;
    };
    const showBytes = (bytes: Uint8Array) => {
        text += decodePdfBytes(bytes, toUnicode);
    };
    while (i < source.length) {
        const char = source[i];
        if (char === "(") operands.push({ kind: "string", bytes: readLiteral() });
        else if (char === "<" && source[i + 1] !== "<") operands.push({ kind: "string", bytes: readHex() });
        else if (char === "[") {
            const items: Array<Uint8Array | number> = [];
            i += 1;
            while (i < source.length && source[i] !== "]") {
                if (source[i] === "(") items.push(readLiteral());
                else if (source[i] === "<" && source[i + 1] !== "<") items.push(readHex());
                else {
                    const number = /^[+-]?(\d+\.?\d*|\.\d+)/.exec(source.slice(i));
                    if (number) {
                        items.push(Number(number[0]));
                        i += number[0].length;
                    } else i += 1;
                }
            }
            i += 1;
            operands.push({ kind: "array", items });
        } else if (/[^\s]/.test(char)) {
            const token = /^[^\s[\]()<>/%]+/.exec(source.slice(i))?.[0] || char;
            i += token.length;
            if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(token)) operands.push({ kind: "number", value: Number(token) });
            else {
                const lastString = [...operands].reverse().find((item) => item.kind === "string");
                const lastArray = [...operands].reverse().find((item) => item.kind === "array");
                const numbers = operands.filter((item): item is { kind: "number"; value: number } => item.kind === "number").map((item) => item.value);
                if (token === "Tj" && lastString?.kind === "string") showBytes(lastString.bytes);
                else if (token === "TJ" && lastArray?.kind === "array") {
                    for (const item of lastArray.items) {
                        if (typeof item === "number") {
                            if (item < -100 && text && !text.endsWith(" ") && !text.endsWith("\n")) text += " ";
                        } else showBytes(item);
                    }
                } else if ((token === "'" || token === '"') && lastString?.kind === "string") {
                    if (text && !text.endsWith("\n")) text += "\n";
                    showBytes(lastString.bytes);
                } else if (token === "T*" || ((token === "Td" || token === "TD") && numbers.length >= 2 && numbers[numbers.length - 1] !== 0)) {
                    if (text && !text.endsWith("\n")) text += "\n";
                } else if (token === "ET") {
                    if (text && !text.endsWith("\n")) text += "\n";
                }
                operands = [];
            }
        } else i += 1;
    }
    return text;
}

export function extractPdfText(bytes: Uint8Array): { text: string; warnings?: string[] } {
    const head = Array.from(bytes.slice(0, 1024), (byte) => String.fromCharCode(byte)).join("");
    if (!head.includes("%PDF-")) throw new TextImportFailure("corrupt", "missing %PDF- header");
    const streams = pdfStreams(bytes);
    // 加密判定只看流外字典，避免内容流里的字面量误报。
    const latin = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
    const outsideStreams = latin.replace(/stream\r?\n[\s\S]*?endstream/g, "");
    if (/\/Encrypt\b/.test(outsideStreams)) throw new TextImportFailure("pdfEncrypted");
    const toUnicode = new Map<number, string>();
    for (const stream of streams) {
        const streamText = Array.from(stream.data, (byte) => String.fromCharCode(byte)).join("");
        if (streamText.includes("beginbfchar") || streamText.includes("beginbfrange")) parseToUnicode(streamText, toUnicode);
    }
    const pages: string[] = [];
    let scannedStreams = 0;
    let sawTextOperators = false;
    for (const stream of streams) {
        const streamText = Array.from(stream.data, (byte) => String.fromCharCode(byte)).join("");
        const hasText = /\bBT\b/.test(streamText) && /(Tj|TJ|'|")/.test(streamText);
        if (hasText) sawTextOperators = true;
        // 只有图片绘制（Do 算子）没有文本算子的内容流 = 扫描页形态。
        if (!hasText && /\/[A-Za-z0-9]+\s+Do\b/.test(streamText)) scannedStreams += 1;
        if (!hasText) continue;
        const pageText = pdfContentText(stream.data, toUnicode)
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
        if (pageText) pages.push(pageText);
    }
    const text = pages.join("\n\n");
    // 乱码防线：控制符/私用区/替换符占比过高，或根本没有可读字符，判定提取失败明示。
    const readable = (text.match(/[\p{L}\p{N}]/gu) || []).length;
    const garbled = (text.match(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD\uE000-\uF8FF]/g) || []).length;
    if (!text.trim() || readable === 0 || garbled > Math.max(4, text.length * 0.3)) {
        // 失败形态细化（恢复路径见 textImportRecovery）：
        // 有文本算子但读不出可读字 = 编码字体乱码；只有图片绘制 = 扫描版；
        // 流字典只有不支持的过滤器且无可读内容流 = 过滤器不支持；其余无文本。
        if (sawTextOperators && text.trim()) throw new TextImportFailure("pdfGarbled");
        if (scannedStreams > 0 || /\/Subtype\s*\/Image\b/.test(outsideStreams)) throw new TextImportFailure("pdfScanned");
        const filters = Array.from(outsideStreams.matchAll(/\/Filter\s*(?:\[\s*)?\/([A-Za-z0-9]+)/g)).map((match) => match[1]);
        const unsupported = filters.filter((filter) => filter !== "FlateDecode" && filter !== "Fl");
        if (unsupported.length && !filters.some((filter) => filter === "FlateDecode" || filter === "Fl")) {
            throw new TextImportFailure("pdfUnsupportedFilter", unsupported.join("/"));
        }
        throw new TextImportFailure("pdfNoText");
    }
    // 部分页扫描、部分页有文本：导入有文本部分并报缺页数（可恢复，不整份拒绝）。
    const warnings = scannedStreams > 0 ? [`有 ${scannedStreams} 页是扫描图片、无文本层，未导入（本机不做 OCR）；已导入其余 ${pages.length} 页文本，缺页请用外部 OCR 转文本后补入`] : undefined;
    return { text, warnings };
}
