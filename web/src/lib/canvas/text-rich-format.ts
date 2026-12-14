/**
 * 文本节点富文本标记层（ComfyReel 第三批泳道B，纯逻辑可单测）。
 *
 * 存储选型（双写，纯文本为权威）：
 * - 节点 metadata.content / prompt / texts[].content 永远是纯文本，下游提示词消费
 *   （生成组装、配音、@ 引用、导出、搜索、Agent ops）一行不用改、不会吃到格式标记。
 * - 格式单独存 metadata.richText（本文件 TextRichFormat，v=1）：marks 是作用在纯文本
 *   字符区间 [start,end) 上的行内标记，lines 是按行号（0 起，\n 分行）的块级格式。
 * - richText 带 baseHash/baseLength 锁定它对应的纯文本。纯文本被别处改动（面板编辑、
 *   AI 改写、Agent 写入、版本翻页切到另一稿）后哈希对不上，sanitizeRichFormat 直接
 *   判定失效并回落纯文本展示——格式可丢，文本永不乱。旧项目没有 richText 字段，
 *   即 v0 纯文本，打开原样显示；未知版本同样回落纯文本（向前兼容不崩）。
 * - 在节点内编辑时经 remapRichFormat 把标记随文本增删平移/收缩，双写同批落盘。
 */

export type RichMarkKind = "bold" | "italic" | "underline" | "strike";
export type RichMark = { start: number; end: number; kinds: RichMarkKind[] };
export type RichLineFormat = { line: number; heading?: 1 | 2 | 3; list?: "bullet" | "ordered"; quote?: boolean };
export type TextRichFormat = { v: 1; baseHash: string; baseLength: number; marks: RichMark[]; lines: RichLineFormat[] };

const MARK_KINDS: RichMarkKind[] = ["bold", "italic", "underline", "strike"];

/** FNV-1a 32 位哈希（hex），只用于标记层与纯文本的对应校验，不作安全用途。 */
export function hashText(text: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * 纯文本提取口径：下游消费永远取 content 本身，标记层不参与拼接，
 * 因此提取结果与无格式时逐字相同（单测锁定）。
 */
export function extractPlainText(content: string): string {
    return content;
}

function normalizeMarks(marks: RichMark[], length: number): RichMark[] {
    const cleaned = marks
        .map((mark) => ({ start: Math.max(0, Math.min(mark.start, length)), end: Math.max(0, Math.min(mark.end, length)), kinds: MARK_KINDS.filter((kind) => mark.kinds.includes(kind)) }))
        .filter((mark) => mark.end > mark.start && mark.kinds.length)
        .sort((a, b) => a.start - b.start || a.end - b.end);
    // 按边界点切成基本段，合并重叠标记的 kinds，再并回相邻同 kinds 段。
    const points = Array.from(new Set(cleaned.flatMap((mark) => [mark.start, mark.end]))).sort((a, b) => a - b);
    const merged: RichMark[] = [];
    for (let i = 0; i + 1 < points.length; i += 1) {
        const start = points[i];
        const end = points[i + 1];
        const kinds = MARK_KINDS.filter((kind) => cleaned.some((mark) => mark.start <= start && mark.end >= end && mark.kinds.includes(kind)));
        if (!kinds.length) continue;
        const last = merged[merged.length - 1];
        if (last && last.end === start && last.kinds.join() === kinds.join()) last.end = end;
        else merged.push({ start, end, kinds });
    }
    return merged;
}

function normalizeLines(lines: RichLineFormat[], lineCount: number): RichLineFormat[] {
    const byLine = new Map<number, RichLineFormat>();
    for (const entry of lines) {
        if (!Number.isInteger(entry.line) || entry.line < 0 || entry.line >= lineCount) continue;
        const next: RichLineFormat = { line: entry.line };
        if (entry.heading === 1 || entry.heading === 2 || entry.heading === 3) next.heading = entry.heading;
        if (entry.list === "bullet" || entry.list === "ordered") next.list = entry.list;
        if (entry.quote) next.quote = true;
        if (next.heading || next.list || next.quote) byLine.set(entry.line, next);
        else byLine.delete(entry.line);
    }
    return Array.from(byLine.values()).sort((a, b) => a.line - b.line);
}

/** 组装标记层；无任何格式时返回 undefined（不落空壳字段）。 */
export function makeRichFormat(content: string, marks: RichMark[], lines: RichLineFormat[]): TextRichFormat | undefined {
    const normalizedMarks = normalizeMarks(marks, content.length);
    const normalizedLines = normalizeLines(lines, content.split("\n").length);
    if (!normalizedMarks.length && !normalizedLines.length) return undefined;
    return { v: 1, baseHash: hashText(content), baseLength: content.length, marks: normalizedMarks, lines: normalizedLines };
}

/**
 * 读出消毒 + 版本/对应校验：缺失、未知版本、与当前纯文本对不上（被别处改过）
 * 一律返回 undefined 回落纯文本；结构坏的单条标记丢弃，其余保留。
 */
export function sanitizeRichFormat(value: unknown, content: string): TextRichFormat | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>;
    if (raw.v !== 1 || raw.baseHash !== hashText(content) || raw.baseLength !== content.length) return undefined;
    const marks: RichMark[] = [];
    if (Array.isArray(raw.marks)) {
        for (const item of raw.marks) {
            if (!item || typeof item !== "object") continue;
            const mark = item as Record<string, unknown>;
            if (typeof mark.start !== "number" || typeof mark.end !== "number" || !Array.isArray(mark.kinds)) continue;
            marks.push({ start: mark.start, end: mark.end, kinds: mark.kinds.filter((kind): kind is RichMarkKind => MARK_KINDS.includes(kind as RichMarkKind)) });
        }
    }
    const lines: RichLineFormat[] = [];
    if (Array.isArray(raw.lines)) {
        for (const item of raw.lines) {
            if (!item || typeof item !== "object") continue;
            const entry = item as Record<string, unknown>;
            if (typeof entry.line !== "number") continue;
            lines.push({ line: entry.line, heading: entry.heading as RichLineFormat["heading"], list: entry.list as RichLineFormat["list"], quote: entry.quote === true });
        }
    }
    return makeRichFormat(content, marks, lines);
}

function clampRange(content: string, start: number, end: number): [number, number] {
    const from = Math.max(0, Math.min(start, end, content.length));
    const to = Math.max(from, Math.min(Math.max(start, end), content.length));
    return [from, to];
}

/** 选区是否整段带某行内标记（工具栏激活态）。无选区返回 false。 */
export function isMarkActive(rich: TextRichFormat | undefined, start: number, end: number, kind: RichMarkKind): boolean {
    if (!rich || end <= start) return false;
    let covered = start;
    for (const mark of rich.marks) {
        if (!mark.kinds.includes(kind) || mark.end <= covered) continue;
        if (mark.start > covered) return false;
        covered = Math.max(covered, mark.end);
        if (covered >= end) return true;
    }
    return covered >= end;
}

/**
 * 行内标记开关：选区整段已有该标记则整段去掉，否则整段加上（保留其它标记）。
 * 无选区不动作（工具栏此时禁用并明示先选中文本），原样返回。
 */
export function toggleMark(content: string, rich: TextRichFormat | undefined, start: number, end: number, kind: RichMarkKind): TextRichFormat | undefined {
    const [from, to] = clampRange(content, start, end);
    if (to <= from) return rich;
    const remove = isMarkActive(rich, from, to, kind);
    const marks: RichMark[] = [];
    for (const mark of rich?.marks || []) {
        // 选区外部分原样保留，选区内部分按开关增删 kind。
        if (mark.start < from) marks.push({ ...mark, end: Math.min(mark.end, from) });
        if (mark.end > to) marks.push({ ...mark, start: Math.max(mark.start, to) });
        const innerStart = Math.max(mark.start, from);
        const innerEnd = Math.min(mark.end, to);
        if (innerEnd > innerStart) {
            const kinds = remove ? mark.kinds.filter((item) => item !== kind) : Array.from(new Set([...mark.kinds, kind]));
            if (kinds.length) marks.push({ start: innerStart, end: innerEnd, kinds });
        }
    }
    if (!remove) marks.push({ start: from, end: to, kinds: [kind] });
    return makeRichFormat(content, marks, rich?.lines || []);
}

/** 偏移所在行号（0 起）。 */
export function lineIndexAt(content: string, offset: number): number {
    let line = 0;
    const limit = Math.min(offset, content.length);
    for (let i = 0; i < limit; i += 1) if (content[i] === "\n") line += 1;
    return line;
}

/** 选区（无选区=光标行）覆盖的行号区间。选区正好结束在行首时不含该行。 */
export function selectedLineRange(content: string, start: number, end: number): [number, number] {
    const [from, to] = clampRange(content, start, end);
    const first = lineIndexAt(content, from);
    const last = to > from && content[to - 1] !== "\n" ? lineIndexAt(content, to - 1) : first;
    return [first, Math.max(first, last)];
}

export type RichLinePatch = { heading?: 1 | 2 | 3; list?: "bullet" | "ordered"; quote?: boolean };

/**
 * 块级格式开关：作用于选区覆盖的全部行（无选区=光标所在行）。
 * 所选行已全部是目标值则整批取消，否则整批设为目标值；标题/列表/引用互不清除。
 */
export function toggleLineFormat(content: string, rich: TextRichFormat | undefined, start: number, end: number, patch: RichLinePatch): TextRichFormat | undefined {
    const [first, last] = selectedLineRange(content, start, end);
    const byLine = new Map((rich?.lines || []).map((entry) => [entry.line, { ...entry }]));
    const key = patch.heading ? "heading" : patch.list ? "list" : "quote";
    const target = patch.heading ?? patch.list ?? true;
    let allSet = true;
    for (let line = first; line <= last; line += 1) if (byLine.get(line)?.[key] !== target) allSet = false;
    for (let line = first; line <= last; line += 1) {
        const entry = byLine.get(line) || { line };
        if (allSet) delete entry[key];
        else if (key === "heading") entry.heading = patch.heading;
        else if (key === "list") entry.list = patch.list;
        else entry.quote = true;
        byLine.set(line, entry);
    }
    return makeRichFormat(content, rich?.marks || [], Array.from(byLine.values()));
}

/** 光标/选区首行当前的块级格式（工具栏激活态）。 */
export function lineFormatAt(content: string, rich: TextRichFormat | undefined, offset: number): RichLineFormat | undefined {
    return rich?.lines.find((entry) => entry.line === lineIndexAt(content, offset));
}

/**
 * 清除格式：有选区清选区内行内标记 + 所选行块级格式；无选区清整段全部格式
 * （工具栏 title 明示该口径）。
 */
export function clearFormat(content: string, rich: TextRichFormat | undefined, start: number, end: number): TextRichFormat | undefined {
    if (!rich) return undefined;
    const [from, to] = clampRange(content, start, end);
    if (to <= from) return undefined;
    const [first, last] = selectedLineRange(content, from, to);
    const marks: RichMark[] = [];
    for (const mark of rich.marks) {
        if (mark.start < from) marks.push({ ...mark, end: Math.min(mark.end, from) });
        if (mark.end > to) marks.push({ ...mark, start: Math.max(mark.start, to) });
    }
    const lines = rich.lines.filter((entry) => entry.line < first || entry.line > last);
    return makeRichFormat(content, marks, lines);
}

/**
 * 文本编辑后标记层平移：用公共前后缀定位单段增删（打字/粘贴/删除/@ 插入都是单段）。
 * 标记内部插入随标记扩张（在加粗中间打字仍加粗），边界插入不扩张；被删覆盖的部分收缩。
 * 块级格式：编辑起始行保留其格式，其后行按换行数差平移，被吞掉的中间行格式丢弃。
 */
export function remapRichFormat(oldContent: string, newContent: string, rich: TextRichFormat | undefined): TextRichFormat | undefined {
    if (!rich || oldContent === newContent) return rich && oldContent === newContent ? rich : makeRichFormat(newContent, [], []);
    if (!newContent) return undefined;
    let prefix = 0;
    const maxPrefix = Math.min(oldContent.length, newContent.length);
    while (prefix < maxPrefix && oldContent[prefix] === newContent[prefix]) prefix += 1;
    let suffix = 0;
    while (suffix < Math.min(oldContent.length - prefix, newContent.length - prefix) && oldContent[oldContent.length - 1 - suffix] === newContent[newContent.length - 1 - suffix]) suffix += 1;
    const oldMidEnd = oldContent.length - suffix;
    const newMidEnd = newContent.length - suffix;
    const delta = newContent.length - oldContent.length;
    const mapStart = (pos: number) => (pos < prefix ? pos : pos >= oldMidEnd ? pos + delta : prefix);
    const mapEnd = (pos: number) => (pos <= prefix ? pos : pos >= oldMidEnd ? pos + delta : newMidEnd);
    const marks = rich.marks.map((mark) => ({ start: mapStart(mark.start), end: mapEnd(mark.end), kinds: mark.kinds }));
    const startLine = lineIndexAt(oldContent, prefix);
    const endLine = lineIndexAt(oldContent, oldMidEnd);
    const lineDelta = newContent.slice(prefix, newMidEnd).split("\n").length - oldContent.slice(prefix, oldMidEnd).split("\n").length;
    const lines: RichLineFormat[] = [];
    for (const entry of rich.lines) {
        if (entry.line <= startLine) lines.push(entry);
        else if (entry.line > endLine) lines.push({ ...entry, line: entry.line + lineDelta });
        // startLine < line <= endLine：该行被编辑吞掉，格式丢弃。
    }
    return makeRichFormat(newContent, marks, lines);
}

export type RichRenderSegment = { text: string; kinds: RichMarkKind[] };
export type RichRenderLine = { segments: RichRenderSegment[]; format?: RichLineFormat; orderedIndex?: number };

/** 展示渲染切分：逐行、行内按标记切段；有序列表给出连续编号（非有序行打断计数）。 */
export function richRenderLines(content: string, rich: TextRichFormat | undefined): RichRenderLine[] {
    const formatByLine = new Map((rich?.lines || []).map((entry) => [entry.line, entry]));
    let ordered = 0;
    let offset = 0;
    return content.split("\n").map((lineText, line) => {
        const format = formatByLine.get(line);
        ordered = format?.list === "ordered" ? ordered + 1 : 0;
        const lineStart = offset;
        offset += lineText.length + 1;
        const points = new Set<number>([0, lineText.length]);
        for (const mark of rich?.marks || []) {
            const start = Math.max(mark.start, lineStart) - lineStart;
            const end = Math.min(mark.end, lineStart + lineText.length) - lineStart;
            if (end > start) {
                points.add(start);
                points.add(end);
            }
        }
        const sorted = Array.from(points).sort((a, b) => a - b);
        const segments: RichRenderSegment[] = [];
        for (let i = 0; i + 1 < sorted.length; i += 1) {
            const start = sorted[i];
            const end = sorted[i + 1];
            if (end <= start) continue;
            const kinds = MARK_KINDS.filter((kind) => (rich?.marks || []).some((mark) => mark.kinds.includes(kind) && mark.start <= lineStart + start && mark.end >= lineStart + end));
            segments.push({ text: lineText.slice(start, end), kinds });
        }
        if (!segments.length) segments.push({ text: "", kinds: [] });
        return { segments, format, orderedIndex: format?.list === "ordered" ? ordered : undefined };
    });
}
