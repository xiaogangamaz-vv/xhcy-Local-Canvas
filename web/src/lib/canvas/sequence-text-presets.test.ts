// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import type { SequenceTextClip } from "./sequence-model";
import {
    activeTextClips,
    animationCss,
    createTextClip,
    DEFAULT_TEXT_FONT_ID,
    DEFAULT_TEXT_PRESET_ID,
    removeTextClip,
    resolveTextAnimation,
    resolveTextFont,
    resolveTextPreset,
    sanitizeTextClipsForEditor,
    SEQUENCE_TEXT_ANIMATIONS,
    SEQUENCE_TEXT_FONTS,
    SEQUENCE_TEXT_KINDS,
    SEQUENCE_TEXT_PRESETS,
    sortTextClips,
    textAnimationDurationSec,
    textAnimationStyleSheet,
    textClipStyle,
    textPresetsForKind,
    updateTextClip,
} from "./sequence-text-presets";

const clip = (patch: Partial<SequenceTextClip> = {}): SequenceTextClip => ({
    id: "c1",
    kind: "subtitle",
    text: "你好",
    startSec: 1,
    durationSec: 2.5,
    ...patch,
});

describe("预设库", () => {
    test("四类每类至少 4 个具名预设，id 不重复，样式字段齐全", () => {
        const ids = SEQUENCE_TEXT_PRESETS.map((preset) => preset.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const kind of SEQUENCE_TEXT_KINDS) {
            expect(textPresetsForKind(kind).length).toBeGreaterThanOrEqual(4);
        }
        for (const preset of SEQUENCE_TEXT_PRESETS) {
            expect(preset.fontSizeRatio).toBeGreaterThan(0);
            expect(preset.fontSizeRatio).toBeLessThan(0.3);
            expect(preset.fontWeight).toBeGreaterThanOrEqual(100);
            expect(preset.color.length).toBeGreaterThan(0);
            expect(preset.anchor.length).toBeGreaterThan(0);
            expect(["left", "center", "right"]).toContain(preset.align);
            expect(preset.suggestedDurationSec).toBeGreaterThan(0);
            // 每预设至少有描边或底衬，保证压画面可读
            expect(Boolean(preset.stroke || preset.backdrop)).toBe(true);
        }
    });

    test("创意片头预设含多行结构（主+副占位与时长建议）", () => {
        for (const preset of textPresetsForKind("opener")) {
            expect(preset.lines?.length).toBeGreaterThanOrEqual(2);
            expect(preset.lines?.some((line) => line.role === "main")).toBe(true);
            expect(preset.lines?.some((line) => line.role === "sub")).toBe(true);
            for (const line of preset.lines || []) {
                expect(line.placeholderKey.startsWith("timeline4b.openerLine.")).toBe(true);
                expect(line.scale).toBeGreaterThan(0);
                expect(line.scale).toBeLessThanOrEqual(1);
            }
            expect(preset.suggestedDurationSec).toBeGreaterThanOrEqual(3);
        }
    });

    test("resolveTextPreset：命中不回落，未知/类别不符回落默认且可判定，缺省用默认不算回落", () => {
        expect(resolveTextPreset("subtitle-yellow-pop", "subtitle")).toEqual({
            preset: SEQUENCE_TEXT_PRESETS.find((p) => p.id === "subtitle-yellow-pop")!,
            fellBack: false,
        });
        const unknown = resolveTextPreset("no-such-preset", "title");
        expect(unknown.fellBack).toBe(true);
        expect(unknown.preset.id).toBe(DEFAULT_TEXT_PRESET_ID.title);
        const wrongKind = resolveTextPreset("subtitle-classic", "opener");
        expect(wrongKind.fellBack).toBe(true);
        expect(wrongKind.preset.id).toBe(DEFAULT_TEXT_PRESET_ID.opener);
        const missing = resolveTextPreset(undefined, "annotation");
        expect(missing.fellBack).toBe(false);
        expect(missing.preset.id).toBe(DEFAULT_TEXT_PRESET_ID.annotation);
    });
});

describe("可商用字体库", () => {
    test("每项许可证字段齐全（OFL-1.1 或 system），默认 Noto Sans CJK SC", () => {
        expect(DEFAULT_TEXT_FONT_ID).toBe("noto-sans-cjk-sc");
        for (const font of SEQUENCE_TEXT_FONTS) {
            expect(["OFL-1.1", "system"]).toContain(font.license);
            expect(font.family.length).toBeGreaterThan(0);
            expect(font.fontFamily).toContain(font.family.replace("system-ui", "system-ui"));
            // 栈尾必须有通用回落
            expect(/(sans-serif|serif|monospace)$/.test(font.fontFamily)).toBe(true);
        }
        const families = SEQUENCE_TEXT_FONTS.map((font) => font.family);
        for (const name of ["Noto Sans CJK SC", "Noto Serif CJK SC", "Noto Sans Mono CJK SC"]) {
            expect(families).toContain(name);
        }
        // OFL 字体至少 3 项，系统回落至少 1 项
        expect(SEQUENCE_TEXT_FONTS.filter((f) => f.license === "OFL-1.1").length).toBeGreaterThanOrEqual(3);
        expect(SEQUENCE_TEXT_FONTS.filter((f) => f.license === "system").length).toBeGreaterThanOrEqual(1);
    });

    test("resolveTextFont：未知 id 回落默认并可判定", () => {
        expect(resolveTextFont("noto-serif-cjk-sc").fellBack).toBe(false);
        const unknown = resolveTextFont("comic-sans");
        expect(unknown.fellBack).toBe(true);
        expect(unknown.font.id).toBe(DEFAULT_TEXT_FONT_ID);
        expect(resolveTextFont(undefined).fellBack).toBe(false);
    });
});

describe("文字动画", () => {
    test("none 之外至少 10 种，id/keyframes 名不重复", () => {
        const real = SEQUENCE_TEXT_ANIMATIONS.filter((item) => item.id !== "none");
        expect(real.length).toBeGreaterThanOrEqual(10);
        for (const id of ["fade-in", "rise-up", "typewriter", "pop-scale", "slide-left", "slide-right", "letter-spacing", "stroke-blink", "float-loop", "rotate-in"]) {
            expect(real.map((item) => item.id)).toContain(id);
        }
        expect(new Set(SEQUENCE_TEXT_ANIMATIONS.map((i) => i.id)).size).toBe(SEQUENCE_TEXT_ANIMATIONS.length);
        expect(new Set(real.map((i) => i.keyframesName)).size).toBe(real.length);
        for (const item of real) expect(item.keyframesBody.length).toBeGreaterThan(0);
    });

    test("样式表含全部 keyframes 与 prefers-reduced-motion 禁用", () => {
        const css = textAnimationStyleSheet();
        for (const item of SEQUENCE_TEXT_ANIMATIONS.filter((i) => i.id !== "none")) {
            expect(css).toContain(`@keyframes ${item.keyframesName}`);
        }
        expect(css).toContain("@media (prefers-reduced-motion: reduce)");
        expect(css).toContain("animation: none !important");
    });

    test("animationCss：时长按片段比例钳制，负 delay 对齐片段内进度", () => {
        const fade = resolveTextAnimation("fade-in").animation;
        // 2.5s × 0.35 = 0.875，在 [0.3, 1.6] 内
        expect(textAnimationDurationSec(fade, 2.5)).toBe(0.875);
        // 长片段钳到 maxSec，短片段不超过片段时长
        expect(textAnimationDurationSec(fade, 30)).toBe(1.6);
        expect(textAnimationDurationSec(fade, 0.4)).toBe(0.3);
        expect(textAnimationDurationSec(fade, 0.2)).toBe(0.2);
        const { style, keyframesCss, fellBack } = animationCss(clip({ animationId: "rise-up" }), 0.5);
        expect(fellBack).toBe(false);
        expect(style.animationName).toBe("xhcy-seq-text-rise-up");
        expect(style.animationDelay).toBe("-0.5s");
        expect(style.animationFillMode).toBe("both");
        expect(keyframesCss).toContain("@keyframes xhcy-seq-text-rise-up");
        // none 与未知动画：无样式，未知可判定
        expect(animationCss(clip({ animationId: "none" })).style).toEqual({});
        expect(animationCss(clip({ animationId: "nope" })).fellBack).toBe(true);
        expect(animationCss(clip({})).fellBack).toBe(false);
    });
});

describe("变换样式合成 textClipStyle", () => {
    test("锚点 + x/y 百分比偏移 + scale/rotate 合成，字号按画幅高换算", () => {
        const style = textClipStyle(clip({ presetId: "subtitle-classic", transform: { x: 10, y: -5, scale: 1.5, rotate: 30 } }), { width: 1920, height: 1080 });
        // subtitle-classic 锚点 bottom-center (50,92)，偏移后 (60,87)
        expect(style.left).toBe("60%");
        expect(style.top).toBe("87%");
        expect(style.transform).toBe("translate(-50%, -100%) scale(1.5) rotate(30deg)");
        expect(style.fontSize).toBe(`${Math.round(1080 * 0.045 * 100) / 100}px`);
        expect(style.fontFamily).toContain("Noto Sans CJK SC");
        expect(style.WebkitTextStroke).toContain("rgba(0,0,0,.8)");
    });

    test("变换越界钳制，画幅未知时字号用 cqh，底衬预设带背景与内边距", () => {
        const style = textClipStyle(clip({ presetId: "subtitle-backdrop", transform: { x: 999, y: -999, scale: 99, rotate: 720 } }), { width: 0, height: 0 });
        expect(style.left).toBe("100%");
        expect(style.top).toBe("42%"); // 锚点 92 + 钳制后 y=-50
        expect(style.transform).toContain("scale(4)");
        expect(style.transform).toContain("rotate(180deg)");
        expect(String(style.fontSize)).toEndWith("cqh");
        expect(style.backgroundColor).toBe("rgba(0,0,0,.62)");
        expect(style.padding).toBeDefined();
        expect(style.borderRadius).toBeDefined();
    });

    test("未知预设/字体在样式合成时回落默认（不抛错）", () => {
        const style = textClipStyle(clip({ presetId: "gone", fontId: "gone" }), { width: 1080, height: 1920 });
        expect(style.fontFamily).toContain("Noto Sans CJK SC");
        expect(style.fontSize).toBe(`${Math.round(1920 * 0.045 * 100) / 100}px`);
    });
});

describe("编辑器纯逻辑", () => {
    test("createTextClip：默认预设/字体，片头默认淡入，起点钳制到片尾", () => {
        const opener = createTextClip("opener", { id: "o1", startSec: 99, totalDurationSec: 20, text: "主\n副" });
        expect(opener.presetId).toBe(DEFAULT_TEXT_PRESET_ID.opener);
        expect(opener.fontId).toBe(DEFAULT_TEXT_FONT_ID);
        expect(opener.animationId).toBe("fade-in");
        expect(opener.startSec).toBe(20);
        expect(opener.durationSec).toBeGreaterThanOrEqual(3);
        const title = createTextClip("title", { id: "t1" });
        expect(title.startSec).toBe(0);
        expect(title.animationId).toBe("none");
    });

    test("排序/更新/删除与消毒出口同口径（排序、取整、变换钳制、未知 id 保留）", () => {
        const clips = [clip({ id: "b", startSec: 5 }), clip({ id: "a", startSec: 1 })];
        expect(sortTextClips(clips).map((c) => c.id)).toEqual(["a", "b"]);
        expect(updateTextClip(clips, "a", { text: "新文案" }).find((c) => c.id === "a")?.text).toBe("新文案");
        expect(removeTextClip(clips, "a").map((c) => c.id)).toEqual(["b"]);

        const sanitized = sanitizeTextClipsForEditor([clip({ id: "b", startSec: 5.04, presetId: "unknown-preset", transform: { x: 999, scale: 1 } }), clip({ id: "a", startSec: 1 })]);
        expect(sanitized.map((c) => c.id)).toEqual(["a", "b"]);
        expect(sanitized[1].startSec).toBe(5);
        // 未知 presetId 消毒保留、渲染回落（与 sequence-model 口径一致）
        expect(sanitized[1].presetId).toBe("unknown-preset");
        expect(resolveTextPreset(sanitized[1].presetId, sanitized[1].kind).fellBack).toBe(true);
        // 越界 x 被消毒钳制到 50、scale=1 不落盘
        expect(sanitized[1].transform).toEqual({ x: 50 });
    });

    test("activeTextClips：命中区间左闭右开，按开始排序", () => {
        const clips = [clip({ id: "b", startSec: 3, durationSec: 2 }), clip({ id: "a", startSec: 1, durationSec: 2.5 })];
        expect(activeTextClips(clips, 0.9)).toEqual([]);
        expect(activeTextClips(clips, 1).map((c) => c.id)).toEqual(["a"]);
        expect(activeTextClips(clips, 3.2).map((c) => c.id)).toEqual(["a", "b"]);
        expect(activeTextClips(clips, 3.5).map((c) => c.id)).toEqual(["b"]);
        expect(activeTextClips(clips, 5)).toEqual([]);
    });
});
