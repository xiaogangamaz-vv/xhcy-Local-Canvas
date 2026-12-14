import type { CanvasNodeMetadata, CanvasNodeText } from "@/types/canvas";

/**
 * 文本节点背景色与版本翻页的纯逻辑（ComfyReel 第二批泳道B）。
 * 背景色存 metadata.textBackground（色板 id，不是裸色值）：浅/深主题各解析一份
 * 兼容色，换主题不刺眼；读出时经 sanitizeTextBackground 消毒，未知值回落无背景。
 * 版本翻页复用既有备选批次模型（texts[] + primaryTextId）：翻页即切 primary，
 * 与展开叠卡共存；改写留版本走 appendTextVersion 把新稿追加为新版本并设为当前。
 */

export type TextBackgroundId = "none" | "yellow" | "rose" | "peach" | "mint" | "sky" | "lavender" | "gray";

export const TEXT_BACKGROUNDS: ReadonlyArray<{ id: TextBackgroundId; light: string | null; dark: string | null; swatch: string }> = [
    { id: "none", light: null, dark: null, swatch: "transparent" },
    { id: "yellow", light: "#fef3c7", dark: "#453a16", swatch: "#fde68a" },
    { id: "rose", light: "#ffe4e6", dark: "#4a1f28", swatch: "#fda4af" },
    { id: "peach", light: "#ffedd5", dark: "#4a2c14", swatch: "#fdba74" },
    { id: "mint", light: "#d1fae5", dark: "#173d2c", swatch: "#6ee7b7" },
    { id: "sky", light: "#dbeafe", dark: "#1c3350", swatch: "#93c5fd" },
    { id: "lavender", light: "#ede9fe", dark: "#322452", swatch: "#c4b5fd" },
    { id: "gray", light: "#e7e5e4", dark: "#33302c", swatch: "#d6d3d1" },
];

export function sanitizeTextBackground(value: unknown): TextBackgroundId {
    return TEXT_BACKGROUNDS.some((item) => item.id === value) ? (value as TextBackgroundId) : "none";
}

/** metadata 里读背景色 id（字段未进 CanvasNodeMetadata 类型前按 unknown 读，消毒后用）。 */
export function readTextBackground(metadata: CanvasNodeMetadata | undefined): TextBackgroundId {
    return sanitizeTextBackground((metadata as Record<string, unknown> | undefined)?.textBackground);
}

/** 按当前主题解析实际背景色；none 返回 undefined（沿用节点面板底色）。 */
export function resolveTextBackground(id: TextBackgroundId, themeName: string): string | undefined {
    const item = TEXT_BACKGROUNDS.find((entry) => entry.id === id);
    if (!item) return undefined;
    return (themeName === "dark" ? item.dark : item.light) ?? undefined;
}

/** 写背景色的 metadata patch（none 也显式写，覆盖旧值；持久化随节点 metadata 走）。 */
export function textBackgroundPatch(id: TextBackgroundId): Partial<CanvasNodeMetadata> {
    return { textBackground: id } as Partial<CanvasNodeMetadata>;
}

// --- 版本翻页（texts[] 即版本表，primaryTextId 即当前版本） ---

export type TextVersionPager = { index: number; total: number; currentId?: string; prevId?: string; nextId?: string };

/** 当前版本位置 i/N 与前后版本 id；无版本或单版本时 total<=1，UI 不渲染翻页器。 */
export function textVersionPager(texts: readonly CanvasNodeText[] | undefined, primaryTextId: string | undefined): TextVersionPager {
    const list = texts ?? [];
    const found = list.findIndex((text) => text.id === primaryTextId);
    const index = found >= 0 ? found : 0;
    return {
        index,
        total: list.length,
        currentId: list[index]?.id,
        prevId: index > 0 ? list[index - 1].id : undefined,
        nextId: index < list.length - 1 ? list[index + 1].id : undefined,
    };
}

/**
 * 改写/新生成稿追加为新版本并设为当前（原文留版本）。
 * 尚无版本表时先把现有 content 立为第一版，再追加新稿；新稿与当前版逐字相同则不追加。
 * id 由调用方生成传入，保持纯函数可测。
 */
export function appendTextVersion(metadata: CanvasNodeMetadata | undefined, nextContent: string, makeId: () => string): Partial<CanvasNodeMetadata> {
    const texts = [...(metadata?.texts ?? [])];
    const current = texts.find((text) => text.id === metadata?.primaryTextId) ?? texts[0];
    const currentContent = current?.content ?? metadata?.content ?? "";
    if (nextContent === currentContent) return {};
    if (!texts.length && currentContent) texts.push({ id: makeId(), status: "success", content: currentContent });
    const version: CanvasNodeText = { id: makeId(), status: "success", content: nextContent };
    texts.push(version);
    return { texts, primaryTextId: version.id, content: nextContent };
}
