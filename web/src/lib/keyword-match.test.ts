// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { matchesAnyKeyword, matchesKeyword } from "./keyword-match";

describe("matchesKeyword · 英文整词（#12c）", () => {
    test("整词命中：分隔符、空格、首尾都算边界，大小写不敏感", () => {
        expect(matchesKeyword("minimax-music-2.6", "music")).toBe(true);
        expect(matchesKeyword("Music Generation", "music")).toBe(true);
        expect(matchesKeyword("voice-clone", "voice")).toBe(true);
        expect(matchesKeyword("gpt-image-2", "gpt-image")).toBe(true);
        expect(matchesKeyword("close-up shot", "close-up")).toBe(true);
    });

    test("子串误命中被挡：字母粘连的更长单词不算", () => {
        expect(matchesKeyword("musical-theatre", "music")).toBe(false);
        expect(matchesKeyword("invoice-ocr", "voice")).toBe(false);
        expect(matchesKeyword("wander-chat", "wan")).toBe(false);
        expect(matchesKeyword("background", "back")).toBe(false);
        expect(matchesKeyword("surface", "face")).toBe(false);
        expect(matchesKeyword("inside", "side")).toBe(false);
        expect(matchesKeyword("imagery", "image")).toBe(false);
    });

    test("版本数字粘连仍命中（模型名口径）", () => {
        expect(matchesKeyword("veo3-fast", "veo")).toBe(true);
        expect(matchesKeyword("wan2.2-t2v", "wan")).toBe(true);
        expect(matchesKeyword("flux1-dev", "flux")).toBe(true);
        expect(matchesKeyword("tts-1", "tts")).toBe(true);
    });

    test("中文关键词保持子串；空输入不命中", () => {
        expect(matchesKeyword("左侧面", "侧")).toBe(true);
        expect(matchesKeyword("正面特写", "特写")).toBe(true);
        expect(matchesKeyword("", "music")).toBe(false);
        expect(matchesKeyword("music", "")).toBe(false);
        expect(matchesAnyKeyword("speech-2.8-hd", ["music", "speech"])).toBe(true);
        expect(matchesAnyKeyword("chat-model", ["music", "speech"])).toBe(false);
    });
});
