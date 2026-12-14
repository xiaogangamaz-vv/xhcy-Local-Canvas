// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    VIDEO_CAMERA_PRESETS,
    VIDEO_EFFECT_PRESETS,
    addCustomVideoPreset,
    insertVideoPresetPrompt,
    loadVideoPresetLibrary,
    removeCustomVideoPreset,
    sanitizeVideoPresetLibrary,
    saveVideoPresetLibrary,
    toggleVideoPresetFavorite,
    videoPresetPrompt,
} from "./video-camera-presets";

describe("预设库规模与内容", () => {
    test("特效 16 种、运镜 19 种，id 全局唯一", () => {
        expect(VIDEO_EFFECT_PRESETS.length).toBe(16);
        expect(VIDEO_CAMERA_PRESETS.length).toBe(19);
        const ids = [...VIDEO_EFFECT_PRESETS, ...VIDEO_CAMERA_PRESETS].map((preset) => preset.id);
        expect(new Set(ids).size).toBe(ids.length);
    });
    test("每条预设中英名称/说明/片段齐全且不带模型专有参数", () => {
        for (const preset of [...VIDEO_EFFECT_PRESETS, ...VIDEO_CAMERA_PRESETS]) {
            expect(preset.name.zh.length).toBeGreaterThan(0);
            expect(preset.name.en.length).toBeGreaterThan(0);
            expect(preset.prompt.zh.length).toBeGreaterThan(10);
            expect(preset.prompt.en.length).toBeGreaterThan(20);
            expect(preset.prompt.zh).not.toContain("--");
            expect(preset.prompt.en.toLowerCase()).not.toContain("seed");
        }
    });
    test("按语言取片段", () => {
        const preset = VIDEO_EFFECT_PRESETS[0];
        expect(videoPresetPrompt(preset, "zh-CN")).toBe(preset.prompt.zh);
        expect(videoPresetPrompt(preset, "en-US")).toBe(preset.prompt.en);
    });
});

describe("insertVideoPresetPrompt", () => {
    test("中文追加用全角逗号衔接", () => {
        expect(insertVideoPresetPrompt("一只猫在草地上奔跑", "镜头缓慢推近", "append", "zh-CN")).toEqual({ prompt: "一只猫在草地上奔跑，镜头缓慢推近", inserted: true });
    });
    test("已有标点不重复加分隔符", () => {
        expect(insertVideoPresetPrompt("一只猫奔跑。", "镜头推近", "append", "zh-CN").prompt).toBe("一只猫奔跑。镜头推近");
        expect(insertVideoPresetPrompt("a cat runs", "slow push in", "append", "en-US").prompt).toBe("a cat runs, slow push in");
    });
    test("空提示词直接落片段；重复片段不重复插入", () => {
        expect(insertVideoPresetPrompt("", "镜头推近", "append", "zh-CN")).toEqual({ prompt: "镜头推近", inserted: true });
        expect(insertVideoPresetPrompt("猫，镜头推近", "镜头推近", "append", "zh-CN")).toEqual({ prompt: "猫，镜头推近", inserted: false });
    });
    test("replace 整体替换", () => {
        expect(insertVideoPresetPrompt("旧提示词", "新片段", "replace", "zh-CN")).toEqual({ prompt: "新片段", inserted: true });
        expect(insertVideoPresetPrompt("新片段", "新片段", "replace", "zh-CN").inserted).toBe(false);
    });
});

describe("我的运镜/收藏", () => {
    test("收藏切换与自建增删", () => {
        let state = sanitizeVideoPresetLibrary(null);
        state = toggleVideoPresetFavorite(state, "push-in");
        expect(state.favorites).toEqual(["push-in"]);
        state = toggleVideoPresetFavorite(state, "push-in");
        expect(state.favorites).toEqual([]);
        state = addCustomVideoPreset(state, { id: "mine-1", name: " 我的环绕 ", prompt: " 绕产品半圈 ", createdAt: 1 });
        expect(state.custom[0]).toEqual({ id: "mine-1", name: "我的环绕", prompt: "绕产品半圈", createdAt: 1 });
        state = toggleVideoPresetFavorite(state, "mine-1");
        state = removeCustomVideoPreset(state, "mine-1");
        expect(state.custom).toEqual([]);
        expect(state.favorites).toEqual([]);
    });
    test("消毒丢弃坏条目并去重", () => {
        const state = sanitizeVideoPresetLibrary({
            custom: [
                { id: "a", name: "甲", prompt: "片段", createdAt: 1 },
                { id: "a", name: "重复", prompt: "片段", createdAt: 2 },
                { id: "", name: "无 id", prompt: "片段" },
                { id: "b", name: "", prompt: "片段" },
                "junk",
            ],
            favorites: ["push-in", "push-in", 42, ""],
        });
        expect(state.custom.map((item) => item.id)).toEqual(["a"]);
        expect(state.favorites).toEqual(["push-in"]);
    });
    test("经注入存储往返落盘", async () => {
        const store = new Map<string, string>();
        const storage = {
            getItem: async (key: string) => store.get(key) ?? null,
            setItem: async (key: string, value: string) => void store.set(key, value),
        };
        await saveVideoPresetLibrary({ custom: [{ id: "x", name: "名", prompt: "片段", createdAt: 3 }], favorites: ["orbit-360"] }, storage);
        expect(await loadVideoPresetLibrary(storage)).toEqual({ custom: [{ id: "x", name: "名", prompt: "片段", createdAt: 3 }], favorites: ["orbit-360"] });
        store.set("canvas-video-camera-presets-v1", "{坏 json");
        expect(await loadVideoPresetLibrary(storage)).toEqual({ custom: [], favorites: [] });
    });
});
