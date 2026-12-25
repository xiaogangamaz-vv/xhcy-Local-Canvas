// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    applySequenceAiProposals,
    assessSubtitleGeneration,
    buildAiSelectionPrompt,
    buildAutoEditProposals,
    buildSfxSuggestionPrompt,
    parseAiSelectionResponse,
    parseSfxSuggestionResponse,
} from "./sequence-ai-edit";
import type { FilmSequence, SequenceEdits, SequenceShotClip } from "./sequence-model";

function shot(partial: Partial<SequenceShotClip> & { key: string; no: number }): SequenceShotClip {
    return {
        storyboardNodeId: "sb",
        productNodeId: `prod-${partial.key}`,
        productKind: "video",
        productMissing: false,
        referenceImageMissing: false,
        videoProductMissing: false,
        focusNodeId: `prod-${partial.key}`,
        durationSec: 5,
        durationSource: "mirror",
        transitionAfter: "dissolve",
        enabled: true,
        track: 0,
        startSec: 0,
        baseDurationSec: partial.durationSec ?? 5,
        speed: 1,
        volume: 1,
        fadeInSec: 0,
        fadeOutSec: 0,
        muted: false,
        trackMuted: false,
        trackHidden: false,
        segments: [],
        audioDetached: false,
        ...partial,
    };
}

function film(shots: SequenceShotClip[]): FilmSequence {
    const enabled = shots.filter((item) => item.enabled);
    return {
        storyboardNodeId: "sb",
        shots,
        audioClips: [],
        subtitles: enabled.filter((item) => item.dialogue).map((item) => ({ key: item.key, text: item.dialogue!, speaker: item.speaker, startSec: item.startSec, endSec: item.startSec + item.durationSec })),
        totalDurationSec: enabled.reduce((sum, item) => sum + item.durationSec, 0),
        axisDurationSec: shots.reduce((sum, item) => sum + item.durationSec, 0),
        enabledShots: enabled.length,
        missingProductShots: shots.filter((item) => item.productMissing).length,
        frame: { width: 1080, height: 1920 },
        trackCount: 1,
        trackStates: {},
        textClips: [],
        missingReport: [],
        enabledSegmentCount: enabled.length,
        overClipLimit: false,
    };
}

const baseEdits: SequenceEdits = { version: 1, order: [], durationOverridesSec: {}, disabledShotKeys: [], transitions: {} };

describe("自动剪提案（规则型）", () => {
    test("产物缺失/无产物启用镜建议停用，已停用不重复提", () => {
        const proposals = buildAutoEditProposals(
            film([
                shot({ key: "a", no: 1, productMissing: true }),
                shot({ key: "b", no: 2, productNodeId: undefined, productKind: undefined }),
                shot({ key: "c", no: 3, productMissing: true, enabled: false }),
                shot({ key: "d", no: 4 }),
            ]),
        );
        expect(proposals.map((item) => item.kind)).toEqual(["disable-missing", "disable-no-product"]);
        const next = proposals[0].apply(baseEdits);
        expect(next.disabledShotKeys).toEqual(["a"]);
        // 只提案不自动落：原 edits 不被改。
        expect(baseEdits.disabledShotKeys).toEqual([]);
    });

    test("超长镜修剪建议给目标时长与理由，apply 写时长覆盖（倍速换算基础口径）", () => {
        const proposals = buildAutoEditProposals(film([shot({ key: "a", no: 1, durationSec: 20, baseDurationSec: 40, speed: 2 })]));
        expect(proposals.length).toBe(1);
        expect(proposals[0].kind).toBe("trim-long");
        expect(proposals[0].description).toContain("20 秒");
        expect(proposals[0].description).toContain("12 秒");
        // 目标有效 12 秒 × 倍速 2 = 基础覆盖 24 秒。
        expect(proposals[0].apply(baseEdits).durationOverridesSec).toEqual({ a: 24 });
    });

    test("阈值内不提修剪；自定义阈值生效", () => {
        expect(buildAutoEditProposals(film([shot({ key: "a", no: 1, durationSec: 15 })]))).toEqual([]);
        expect(buildAutoEditProposals(film([shot({ key: "a", no: 1, durationSec: 10 })]), { longShotSec: 8 }).length).toBe(1);
    });

    test("重复台词停用后者保留首次，标点差异不影响判定", () => {
        const proposals = buildAutoEditProposals(
            film([shot({ key: "a", no: 1, dialogue: "你终于来了。" }), shot({ key: "b", no: 2, dialogue: "你终于来了" }), shot({ key: "c", no: 3, dialogue: "走吧" })]),
        );
        expect(proposals.length).toBe(1);
        expect(proposals[0].kind).toBe("duplicate-dialogue");
        expect(proposals[0].shotKey).toBe("b");
        expect(proposals[0].apply(baseEdits).disabledShotKeys).toEqual(["b"]);
    });

    test("已停用但产物齐全建议恢复启用；一键应用逐条折叠", () => {
        const proposals = buildAutoEditProposals(film([shot({ key: "a", no: 1, enabled: false }), shot({ key: "b", no: 2, productMissing: true })]));
        expect(proposals.map((item) => item.kind)).toEqual(["enable-ready", "disable-missing"]);
        const next = applySequenceAiProposals({ ...baseEdits, disabledShotKeys: ["a"] }, proposals);
        expect(next.disabledShotKeys).toEqual(["b"]);
    });
});

describe("AI 选片 prompt 与解析", () => {
    const sample = film([
        shot({ key: "a", no: 1, shotSize: "近景", dialogue: "开场白", speaker: "阿星" }),
        shot({ key: "b", no: 2, productNodeId: undefined, productKind: undefined }),
        shot({ key: "c", no: 3, enabled: false }),
    ]);

    test("prompt 含镜头清单（镜号/景别/台词/时长/产物）与严格 JSON 格式", () => {
        const prompt = buildAiSelectionPrompt(sample, "节奏快一点");
        expect(prompt).toContain("节奏快一点");
        expect(prompt).toContain("shotKey=a");
        expect(prompt).toContain("景别:近景");
        expect(prompt).toContain("阿星:开场白");
        expect(prompt).toContain("无产物");
        expect(prompt).toContain('"decisions"');
    });

    test("合法响应转提案：停用/恢复/顺序，只含与现状不同的动作", () => {
        const result = parseAiSelectionResponse(
            '```json\n{"decisions":[{"shotKey":"a","action":"keep","reason":"开场必需"},{"shotKey":"b","action":"disable","reason":"无产物"},{"shotKey":"c","action":"keep"}],"order":["c","a","b"]}\n```',
            sample,
        );
        expect(result.proposals.map((item) => item.kind)).toEqual(["ai-disable", "ai-keep", "ai-order"]);
        const next = applySequenceAiProposals({ ...baseEdits, disabledShotKeys: ["c"] }, result.proposals);
        expect(next.disabledShotKeys).toEqual(["b"]);
        expect(next.order).toEqual(["c", "a", "b"]);
    });

    test("与现状一致的判定不产提案，顺序相同不产顺序提案", () => {
        const result = parseAiSelectionResponse('{"decisions":[{"shotKey":"a","action":"keep"},{"shotKey":"b","action":"keep"},{"shotKey":"c","action":"disable"}],"order":["a","b","c"]}', sample);
        expect(result.proposals).toEqual([]);
    });

    test("畸形响应整单抛错显形：非 JSON/缺镜/未知键/非法 action/顺序非排列", () => {
        expect(() => parseAiSelectionResponse("我觉得都保留吧", sample)).toThrow("没有 JSON 对象");
        expect(() => parseAiSelectionResponse('{"decisions":[{"shotKey":"a","action":"keep"}]}', sample)).toThrow("没有覆盖全部镜头");
        expect(() =>
            parseAiSelectionResponse('{"decisions":[{"shotKey":"x","action":"keep"},{"shotKey":"b","action":"keep"},{"shotKey":"c","action":"keep"}]}', sample),
        ).toThrow("shotKey 不存在");
        expect(() =>
            parseAiSelectionResponse('{"decisions":[{"shotKey":"a","action":"drop"},{"shotKey":"b","action":"keep"},{"shotKey":"c","action":"keep"}]}', sample),
        ).toThrow("action 非法");
        expect(() =>
            parseAiSelectionResponse('{"decisions":[{"shotKey":"a","action":"keep"},{"shotKey":"b","action":"keep"},{"shotKey":"c","action":"keep"}],"order":["a","b"]}', sample),
        ).toThrow("不是全部 3 个镜头的排列");
        expect(() => parseAiSelectionResponse('{"decisions":[}', sample)).toThrow("JSON 解析失败");
    });
});

describe("音效建议 prompt 与解析", () => {
    const sample = film([shot({ key: "a", no: 1, title: "推门进屋" }), shot({ key: "b", no: 2 })]);

    test("prompt 含清单与格式；合法响应按镜号排序返回建议清单", () => {
        expect(buildSfxSuggestionPrompt(sample)).toContain('"suggestions"');
        const list = parseSfxSuggestionResponse(
            '{"suggestions":[{"shotKey":"b","sfx":"雨声渐强","timing":"转场处"},{"shotKey":"a","sfx":"木门吱呀声","reason":"配合推门动作"}]}',
            sample,
        );
        expect(list.map((item) => item.shotNo)).toEqual([1, 2]);
        expect(list[0].sfx).toBe("木门吱呀声");
        expect(list[1].timing).toBe("转场处");
    });

    test("畸形整单抛错：缺数组/未知键/sfx 为空", () => {
        expect(() => parseSfxSuggestionResponse("{}", sample)).toThrow("缺少 suggestions");
        expect(() => parseSfxSuggestionResponse('{"suggestions":[{"shotKey":"x","sfx":"雨声"}]}', sample)).toThrow("shotKey 不存在");
        expect(() => parseSfxSuggestionResponse('{"suggestions":[{"shotKey":"a","sfx":"  "}]}', sample)).toThrow("sfx 为空");
    });
});

describe("字幕生成 ASR 成片回填", () => {
    const sample = film([shot({ key: "a", no: 1, dialogue: "第一句" }), shot({ key: "b", no: 2 })]);

    test("成片转写通道已接线：不再门控，明示计费确认与回填去向，台词字幕已就绪", () => {
        const result = assessSubtitleGeneration(sample, ["image", "video", "text", "audio"]);
        expect(result.gated).toBe(false);
        expect(result.requiresChannel).toBe(false);
        expect(result.reason).toContain("Speech-to-Text");
        expect(result.reason).toContain("确认计费");
        expect(result.reason).toContain("回填字幕轨");
        expect(result.dialogueReady).toBe(true);
        expect(result.dialogueCues.map((cue) => cue.text)).toEqual(["第一句"]);
    });

    test("无台词时 dialogueReady 为 false；声明转写能力与否都不再门控", () => {
        expect(assessSubtitleGeneration(film([shot({ key: "a", no: 1 })])).dialogueReady).toBe(false);
        const declared = assessSubtitleGeneration(sample, ["Speech-to-Text"]);
        expect(declared.gated).toBe(false);
        expect(declared.requiresChannel).toBe(false);
    });
});
