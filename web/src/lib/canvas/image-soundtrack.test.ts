// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildSoundtrackInstruction, formatSoundtrackText, parseSoundtrackPrompt } from "./image-soundtrack";

const valid = { style: "治愈系钢琴氛围", instruments: ["钢琴", "大提琴"], tempo: "舒缓流动", bpm: 72, prompt: "healing piano ambient, cello, slow flowing, 72 bpm" };

describe("soundtrack prompt parse", () => {
    test("parses strict JSON and fenced JSON", () => {
        expect(parseSoundtrackPrompt(JSON.stringify(valid))).toEqual(valid);
        expect(parseSoundtrackPrompt("```json\n" + JSON.stringify(valid) + "\n```")).toEqual(valid);
    });

    test("instruction pins the JSON shape and bpm range", () => {
        const instruction = buildSoundtrackInstruction();
        expect(instruction).toContain('"bpm"');
        expect(instruction).toContain("40–240");
    });

    test("malformed responses are rejected wholesale with field names", () => {
        expect(() => parseSoundtrackPrompt("不是 JSON")).toThrow("不是合法 JSON");
        expect(() => parseSoundtrackPrompt(JSON.stringify({ ...valid, style: " " }))).toThrow("style");
        expect(() => parseSoundtrackPrompt(JSON.stringify({ ...valid, instruments: [] }))).toThrow("instruments");
        expect(() => parseSoundtrackPrompt(JSON.stringify({ ...valid, instruments: ["钢琴", ""] }))).toThrow("instruments[1]");
        expect(() => parseSoundtrackPrompt(JSON.stringify({ ...valid, instruments: Array(9).fill("钢琴") }))).toThrow("instruments");
        expect(() => parseSoundtrackPrompt(JSON.stringify({ ...valid, bpm: 300 }))).toThrow("bpm");
        expect(() => parseSoundtrackPrompt(JSON.stringify({ ...valid, bpm: 72.5 }))).toThrow("bpm");
        expect(() => parseSoundtrackPrompt(JSON.stringify({ ...valid, prompt: "" }))).toThrow("prompt");
        expect(() => parseSoundtrackPrompt(JSON.stringify([valid]))).toThrow("不是 JSON 对象");
    });

    test("format includes structured fields and gated note", () => {
        const text = formatSoundtrackText(valid, { style: "风格", instruments: "乐器", tempo: "节奏", bpm: "BPM", prompt: "提示词", gatedNote: "平台暂无音乐模型" });
        expect(text).toContain("风格：治愈系钢琴氛围");
        expect(text).toContain("钢琴、大提琴");
        expect(text).toContain("72 BPM");
        expect(text).toContain("平台暂无音乐模型");
    });
});
