import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";
import { readNodeStoryboardMirror } from "./storyboard-mirror";
import { sanitizeRichFormat, type RichLineFormat } from "./text-rich-format";

/**
 * 文本节点自适应尺寸（UI 换新泳道 D，用户确认口径）：
 * - 宽按内容分档：短文小卡 176，中长文 224 / 260 / 300，长文上限 332；
 * - 高按折行后的行数派生，上限 332，超高由节点内既有 overflow-y-auto 内部滚动；
 * - 尺寸全部是世界坐标（与画布缩放无关，缩放只影响屏幕呈现，不参与测量）；
 * - 尺寸由标题 + 正文（+字号/富文本行格式/批次与分镜表预留区）派生，不新增存储格式；
 *   唯一新增的是可选标记 metadata.textAutoSize：缺省/true = 自适应，
 *   用户手动拖拽改尺寸后写 false 并尊重该尺寸，直到悬停工具栏「恢复自适应」写回 true。
 *   旧项目没有该字段即自适应，老代码读到该字段也只是忽略，不需要版本迁移。
 */

export const TEXT_NODE_WIDTH_TIERS = [176, 224, 260, 300, 332] as const;
export const TEXT_NODE_MAX_HEIGHT = 332;
export const TEXT_NODE_MIN_HEIGHT = 96;
/** 空文本节点要容纳占位文案 + 快捷动作行，固定中档，不缩成小卡。 */
export const TEXT_NODE_EMPTY_SIZE = { width: 260, height: 168 } as const;

// 与 text-node-content 的实际排版对齐：p-4 内边距、font-mono、lineHeight=round(fontSize*1.65)。
const PADDING_X = 32; // 左右各 16
const TITLE_FONT_SIZE = 12; // 节点上方标题行 text-xs
const TITLE_CHROME = 24; // 标题容器 left-3 + 右侧留白
// 每档可接受的视觉行数上限：短文在 176 内不超过 4 行才停留小卡，
// 中长文逐档放宽，避免「越宽行数上限越严」把中等文本一路推到上限宽。
const TIER_MAX_LINES = [4, 6, 7, 8, Number.POSITIVE_INFINITY] as const;
const HEADING_SCALE = { 1: 1.5, 2: 1.3, 3: 1.15 } as const;

export type TextNodeSize = { width: number; height: number; scrollable: boolean };

/** 宽字符（CJK/全角/emoji 等）按 1em，其余按等宽字体约 0.6em 估宽。 */
function charWidthEm(char: string): number {
    const code = char.codePointAt(0) || 0;
    if (
        (code >= 0x1100 && code <= 0x115f) || // Hangul Jamo
        (code >= 0x2e80 && code <= 0xa4cf) || // CJK 部首/汉字/假名
        (code >= 0xac00 && code <= 0xd7a3) || // Hangul 音节
        (code >= 0xf900 && code <= 0xfaff) || // CJK 兼容
        (code >= 0xfe30 && code <= 0xfe6f) || // CJK 兼容形式
        (code >= 0xff00 && code <= 0xff60) || // 全角
        (code >= 0x1f300 && code <= 0x1faff) || // emoji
        (code >= 0x20000 && code <= 0x3fffd) // CJK 扩展
    )
        return 1;
    return 0.6;
}

function textWidthPx(text: string, fontSize: number): number {
    let width = 0;
    for (const char of text) width += charWidthEm(char) * fontSize;
    return width;
}

/**
 * 单个源行在给定可用宽下的视觉行数。宽字符逐字可断，ASCII 按词断行
 * （break-words：单个词超宽时才逐字断），与浏览器 whitespace-pre-wrap 行为近似。
 */
function visualLines(line: string, availableWidth: number, fontSize: number): number {
    if (!line) return 1;
    const units: Array<{ width: number; space: boolean }> = [];
    let word = "";
    const flushWord = () => {
        if (word) units.push({ width: textWidthPx(word, fontSize), space: false });
        word = "";
    };
    for (const char of line) {
        if (char === " " || char === "\t") {
            flushWord();
            units.push({ width: charWidthEm(" ") * fontSize, space: true });
        } else if (charWidthEm(char) === 1) {
            flushWord();
            units.push({ width: fontSize, space: false });
        } else {
            word += char;
        }
    }
    flushWord();

    let lines = 1;
    let used = 0;
    for (const unit of units) {
        if (unit.space) {
            if (used > 0) used += unit.width;
            continue;
        }
        if (used > 0 && used + unit.width > availableWidth) {
            lines += 1;
            used = 0;
        }
        // 单个词比整行还宽：break-words 逐字断，占满若干整行后余宽续排。
        if (unit.width > availableWidth) {
            const extra = Math.floor((used + unit.width - 1) / availableWidth);
            lines += extra;
            used = used + unit.width - extra * availableWidth;
        } else {
            used += unit.width;
        }
    }
    return lines;
}

type MeasureInput = {
    title: string;
    content: string;
    fontSize: number;
    lineFormats: ReadonlyMap<number, RichLineFormat>;
    /** 纵向预留：编辑工具栏/批次徽标/分镜汇总条占用的上下内边距之和。 */
    verticalReserve: number;
};

/** 纯测量：标题 + 正文 -> 档位宽 + 派生高。无 DOM 依赖，缩放不参与。 */
export function measureTextNodeSize(input: MeasureInput): TextNodeSize {
    const { title, content, fontSize, lineFormats, verticalReserve } = input;
    const sourceLines = content.split("\n");
    const lineFontSize = (index: number) => {
        const heading = lineFormats.get(index)?.heading;
        return heading ? Math.round(fontSize * HEADING_SCALE[heading]) : fontSize;
    };
    const lineHeight = (index: number) => {
        const format = lineFormats.get(index);
        return format?.heading ? Math.round(lineFontSize(index) * 1.4) : Math.round(fontSize * 1.65);
    };
    // 列表前缀/引用边框占的横向宽（与 RichTextView 的展示一致）。
    const lineChrome = (index: number) => {
        const format = lineFormats.get(index);
        return (format?.list ? textWidthPx(format.list === "bullet" ? "• " : "9. ", fontSize) + 4 : 0) + (format?.quote ? 11 : 0);
    };
    const visualCountAt = (width: number) => sourceLines.reduce((sum, line, index) => sum + visualLines(line, Math.max(24, width - PADDING_X - lineChrome(index)), lineFontSize(index)), 0);

    let tierIndex = TEXT_NODE_WIDTH_TIERS.length - 1;
    for (let index = 0; index < TEXT_NODE_WIDTH_TIERS.length; index += 1) {
        const visual = visualCountAt(TEXT_NODE_WIDTH_TIERS[index]);
        // visual === 源行数说明每行都单行放下，再变宽也不能减少行数，停在最窄的这一档
        // （多行短句列表不被推成宽卡）；否则按每档行数上限决定是否继续变宽。
        if (visual <= TIER_MAX_LINES[index] || visual === sourceLines.length) {
            tierIndex = index;
            break;
        }
    }
    // 标题在节点上方单行截断显示：标题更宽时把档位抬到能放下标题为止（上限 332 截断）。
    const titleNeeded = textWidthPx(title.trim(), TITLE_FONT_SIZE) + TITLE_CHROME;
    while (tierIndex < TEXT_NODE_WIDTH_TIERS.length - 1 && TEXT_NODE_WIDTH_TIERS[tierIndex] < titleNeeded) tierIndex += 1;
    const width = TEXT_NODE_WIDTH_TIERS[tierIndex];

    const contentHeight = sourceLines.reduce((sum, line, index) => sum + visualLines(line, Math.max(24, width - PADDING_X - lineChrome(index)), lineFontSize(index)) * lineHeight(index), 0);
    const naturalHeight = contentHeight + verticalReserve;
    return {
        width,
        height: Math.max(TEXT_NODE_MIN_HEIGHT, Math.min(TEXT_NODE_MAX_HEIGHT, naturalHeight)),
        scrollable: naturalHeight > TEXT_NODE_MAX_HEIGHT,
    };
}

/** 节点当前是否处于自适应（缺省即自适应；手动拖拽后为 false）。 */
export function isTextAutoSize(node: CanvasNodeData): boolean {
    return node.type === CanvasNodeType.Text && node.metadata?.textAutoSize !== false;
}

/**
 * 由节点数据派生目标尺寸；返回 null 表示不接管：
 * 非文本节点、手动尺寸、或主版本槽位生成中/失败（保留占位面尺寸）。
 */
export function deriveTextNodeSize(node: CanvasNodeData): TextNodeSize | null {
    if (!isTextAutoSize(node)) return null;
    const texts = node.metadata?.texts || [];
    const primaryText = texts.find((text) => text.id === node.metadata?.primaryTextId) || texts[0];
    const content = primaryText?.content || node.metadata?.content || "";
    if (!content.trim()) {
        if (primaryText && primaryText.status !== "success") return null;
        return { ...TEXT_NODE_EMPTY_SIZE, scrollable: false };
    }
    const batchRoot = texts.length > 1;
    const storyboard = Boolean(readNodeStoryboardMirror(node));
    // 与 text-node-content 的内边距口径一致，并预留编辑态顶部格式工具栏的 48px，
    // 这样双击进编辑不跳高、不把正文挤进滚动；展示态多出的纵向空间由底部
    // 背景色/版本翻页/分镜汇总等浮层占用。
    const verticalReserve = batchRoot ? 112 : 48 + (storyboard ? 56 : 16);
    const rich = sanitizeRichFormat(node.metadata?.richText, content);
    return measureTextNodeSize({
        title: node.title || "",
        content,
        fontSize: node.metadata?.fontSize || 14,
        lineFormats: new Map((rich?.lines || []).map((entry) => [entry.line, entry])),
        verticalReserve,
    });
}

/** 把单个文本节点对齐到派生尺寸（左上角锚定）；无变化时返回原对象保 memo。 */
export function fitTextNode(node: CanvasNodeData): CanvasNodeData {
    const size = deriveTextNodeSize(node);
    if (!size || (node.width === size.width && node.height === size.height)) return node;
    return { ...node, width: size.width, height: size.height };
}

/**
 * 批量对齐：只测身份变化过的节点（previous 传上一轮节点表），
 * 无变化时返回原数组，避免整画布重渲染与无谓落盘。
 * 覆盖所有写入路径：双击编辑、Agent 改文本、导入、版本翻页、字号变化、撤销重做。
 */
export function applyTextAutoSizes(nodes: CanvasNodeData[], previous?: readonly CanvasNodeData[]): CanvasNodeData[] {
    const previousById = previous ? new Map(previous.map((node) => [node.id, node])) : null;
    let changed = false;
    const next = nodes.map((node) => {
        if (previousById?.get(node.id) === node) return node;
        const fitted = fitTextNode(node);
        if (fitted !== node) changed = true;
        return fitted;
    });
    return changed ? next : nodes;
}

/** 手动拖拽改尺寸：写用户尺寸并关自适应，之后编辑/外部更新都不再改尺寸。 */
export function manualTextNodeResize(node: CanvasNodeData, width: number, height: number, position?: Position): CanvasNodeData {
    return { ...node, width, height, position: position || node.position, metadata: { ...node.metadata, textAutoSize: false } };
}
