/**
 * 关键词匹配（ComfyReel 小项 #12c）：英文关键词按整词匹配，避免子串误命中
 * （如 music 命中 musical、voice 命中 invoice、back 命中 background）；
 * 中文关键词无词界概念，保持子串匹配。
 *
 * 整词口径：关键词前后都不能紧贴英文字母；数字与分隔符（- _ . 空格等）算边界，
 * 所以模型名里的版本粘连仍命中（veo3、wan2.2、flux1、tts-1、gpt-image-2），
 * 而字母粘连的更长单词不命中（musical、invoice、wander、background）。
 * 关键词本身可带连字符（gpt-image、close-up、stable-diffusion），按整串判边界。
 */

const ASCII_KEYWORD_RE = /^[a-z0-9][a-z0-9-]*$/i;

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** text 是否命中 keyword：英文整词、中文子串；大小写不敏感。空关键词恒不命中。 */
export function matchesKeyword(text: string, keyword: string): boolean {
    if (!text || !keyword) return false;
    if (!ASCII_KEYWORD_RE.test(keyword)) return text.toLowerCase().includes(keyword.toLowerCase());
    return new RegExp(`(?<![a-z])${escapeRegExp(keyword)}(?![a-z])`, "i").test(text);
}

/** 任一关键词命中（与各调用方原有的 some(includes) 同形，只换匹配口径）。 */
export function matchesAnyKeyword(text: string, keywords: readonly string[]): boolean {
    return keywords.some((keyword) => matchesKeyword(text, keyword));
}
