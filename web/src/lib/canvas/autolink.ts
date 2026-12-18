/**
 * AutoLink 智能引用（LibTV 对照补齐）：提示词输入时按名称/主体/标签关键词
 * 自动匹配画布上已有的参考素材，命中后由接线层真建连线并把提及标签追加到
 * 提示词尾（芯片形态复用既有提及结构），不是只塞一个假芯片。
 *
 * 本模块只做纯匹配：候选构建（节点标题分词 + 主体库名称/标签归属）与
 * 提示词关键词命中。匹配不到不硬塞：泛称标题（图片/文本/参考图1 等）、
 * 过短词、纯数字一律不作关键词，避免误引用。UI/连线/移除在组件与页面层。
 */

import type { Subject } from "./subject-library";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export type AutoLinkKind = "image" | "video" | "audio" | "text";

export type AutoLinkCandidate = {
    nodeId: string;
    title: string;
    kind: AutoLinkKind;
    /** 可命中的关键词（标题分词/主体名/标签），已去重、去泛称。 */
    keywords: string[];
};

export type AutoLinkMatch = {
    nodeId: string;
    title: string;
    kind: AutoLinkKind;
    /** 命中的那个关键词（显形给用户看为什么被引用）。 */
    keyword: string;
};

/** 单条提示词最多自动引用的素材数：防一句话把半个画布连进来。 */
export const AUTOLINK_MAX_PER_PROMPT = 4;

/** 泛称标题/词：命中了也说明不了是哪张素材，永不作关键词。 */
const GENERIC_WORDS = new Set([
    "图片",
    "文本",
    "视频",
    "音频",
    "未命名",
    "参考图",
    "参考",
    "素材",
    "节点",
    "分组",
    "配置",
    "生成",
    "结果",
    "原图",
    "封面",
    "截图",
    "画布",
    "角色",
    "场景",
    "产品",
    "主体",
    "image",
    "text",
    "video",
    "audio",
    "untitled",
    "reference",
    "node",
    "group",
    "config",
    "result",
    "canvas",
    "character",
    "scene",
    "product",
    "copy",
    "new",
    "img",
    "pic",
    "photo",
]);

function resourceKind(node: CanvasNodeData): AutoLinkKind | null {
    if (!node.metadata?.content) return null;
    if (node.type === CanvasNodeType.Image) return "image";
    if (node.type === CanvasNodeType.Video) return "video";
    if (node.type === CanvasNodeType.Audio) return "audio";
    if (node.type === CanvasNodeType.Text) return "text";
    return null;
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

/** 关键词是否可用：中文 ≥2 字、英文/数字混合 ≥3 字符、非泛称、非纯数字/标点。 */
export function isUsableKeyword(raw: string): boolean {
    const word = raw.trim();
    if (!word) return false;
    if (GENERIC_WORDS.has(word.toLowerCase())) return false;
    if (/^[\d\s._-]+$/.test(word)) return false;
    if (/^(参考图|参考|图片|文本|视频|音频|image|text|video|audio)\s*\d+$/i.test(word)) return false;
    const cjkCount = [...word].filter((char) => CJK.test(char)).length;
    if (cjkCount >= 2) return true;
    if (cjkCount === 1) return word.length >= 3;
    return word.length >= 3;
}

/** 描述性停用词：机位/版式/状态词说明不了素材身份，n-gram 命中也不作关键词。 */
const DESCRIPTOR_WORDS = new Set([
    "正面",
    "背面",
    "侧面",
    "侧脸",
    "特写",
    "全景",
    "近景",
    "远景",
    "中景",
    "俯拍",
    "仰拍",
    "照片",
    "图像",
    "画面",
    "背景",
    "前景",
    "头像",
    "全身",
    "半身",
    "表情",
    "动作",
    "姿势",
    "服装",
    "造型",
    "效果",
    "展示",
    "详情",
    "主图",
    "白底",
    "透明",
    "高清",
    "目标",
    "最终",
    "完成",
    "修改",
    "编辑",
    "临时",
    "备份",
    "副本",
    "标题",
    "名称",
    "文件",
    "内容",
    "封面图",
    "参考图",
    "正面照",
    "侧面照",
    "背面照",
    "全身照",
    "半身照",
    "证件照",
    "生活照",
    "工作照",
]);

/**
 * 标题分词：去扩展名，按空白/下划线/连字符/括号/斜杠切分，整标题也保留；
 * 无分隔符的中文标题（如「小明正面照」）再补 2–4 字 n-gram，让提示词里
 * 只写「小明」也能命中；描述词（正面/特写等）经停用表过滤防误引。
 */
export function titleKeywords(title: string): string[] {
    const clean = (title || "").trim().replace(/\.(png|jpe?g|webp|gif|mp4|mov|mp3|wav|txt)$/i, "");
    if (!clean) return [];
    const parts = clean.split(/[\s_\-—–·/\\|()[\]「」《》:：,，;；]+/).filter(Boolean);
    const words = new Set([clean, ...parts].filter(isUsableKeyword));
    for (const run of clean.match(/[\u3400-\u9fff\uf900-\ufaff]+/g) || []) {
        if (run.length < 3) continue;
        for (let length = 2; length <= Math.min(4, run.length - 1); length++) {
            for (let start = 0; start + length <= run.length; start++) {
                const gram = run.slice(start, start + length);
                if (isUsableKeyword(gram) && !DESCRIPTOR_WORDS.has(gram)) words.add(gram);
            }
        }
    }
    return [...words].slice(0, 48);
}

/** 主体是否归属该节点：锁定图 storageKey/url 与节点一致，或主体名与标题互含。 */
function subjectOwnsNode(subject: Subject, node: CanvasNodeData): boolean {
    const storageKey = node.metadata?.storageKey;
    const content = node.metadata?.content;
    if (subject.lockImages.some((lock) => (storageKey && lock.storageKey === storageKey) || (content && lock.url === content))) return true;
    const name = subject.name.trim();
    const title = (node.title || "").trim();
    return Boolean(name && title && (title.includes(name) || name.includes(title)));
}

/**
 * 构建候选：画布上有内容的图片/视频/音频/文本节点（排除 excludeIds，
 * 通常是自身与已连入的参考）；关键词 = 标题分词 + 归属主体的名称与标签。
 * 没有可用关键词的节点不进候选（匹配不到不硬塞）。
 */
export function buildAutoLinkCandidates(nodes: readonly CanvasNodeData[], subjects: readonly Subject[], excludeIds: ReadonlySet<string>): AutoLinkCandidate[] {
    const candidates: AutoLinkCandidate[] = [];
    for (const node of nodes) {
        if (excludeIds.has(node.id)) continue;
        const kind = resourceKind(node);
        if (!kind) continue;
        const keywords = new Set(titleKeywords(node.title || ""));
        for (const subject of subjects) {
            if (!subjectOwnsNode(subject, node)) continue;
            if (isUsableKeyword(subject.name)) keywords.add(subject.name.trim());
            for (const tag of subject.tags) if (isUsableKeyword(tag)) keywords.add(tag.trim());
        }
        if (!keywords.size) continue;
        candidates.push({ nodeId: node.id, title: node.title || node.id, kind, keywords: [...keywords] });
    }
    return candidates;
}

function keywordHits(promptLower: string, keyword: string): boolean {
    const word = keyword.toLowerCase();
    if (CJK.test(word)) return promptLower.includes(word);
    // 英文词按词边界命中，避免 cat 命中 category。
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(promptLower);
}

/**
 * 提示词匹配：每候选取最长命中关键词，按关键词长度降序（越具体越优先），
 * 截到 max 个。dismissed 里的节点（用户逐个移除/忽略过）不再自动引用。
 */
export function matchAutoLink(prompt: string, candidates: readonly AutoLinkCandidate[], options: { max?: number; dismissed?: ReadonlySet<string> } = {}): AutoLinkMatch[] {
    const text = (prompt || "").toLowerCase();
    if (!text.trim()) return [];
    const max = options.max ?? AUTOLINK_MAX_PER_PROMPT;
    const matches: AutoLinkMatch[] = [];
    for (const candidate of candidates) {
        if (options.dismissed?.has(candidate.nodeId)) continue;
        const hit = candidate.keywords.filter((keyword) => keywordHits(text, keyword)).sort((a, b) => b.length - a.length)[0];
        if (hit) matches.push({ nodeId: candidate.nodeId, title: candidate.title, kind: candidate.kind, keyword: hit });
    }
    return matches.sort((a, b) => b.keyword.length - a.keyword.length).slice(0, max);
}
