// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildMaterialPackFromBreakdown, buildMaterialPackFromStoryboard, buildMaterialPackMarkdown } from "./breakdown-material-pack";
import { validateStoryboardMirror } from "./storyboard-mirror";
import { BREAKDOWN_AUDIO_NOT_ANALYZED, buildBreakdownMirrorShots, parseShotAnalysis } from "./video-breakdown";

const shots = [
    {
        start: 0,
        end: 4,
        duration: 4,
        frameDataUrl: "data:image/webp;base64,AAAA",
        shotSize: "特写",
        summary: "女子回头望向镜头",
        composition: "主体居中偏右",
        narrative: "情绪转折",
        cameraMovement: "单帧无法判断",
        action: "回头",
        audioNote: BREAKDOWN_AUDIO_NOT_ANALYZED,
    },
    { start: 4, end: 9, duration: 5, shotSize: "远景", summary: "古镇全景", analysisError: "boom" },
];

describe("multi-dimension breakdown analysis", () => {
    test("parseShotAnalysis keeps narrative/camera/action and drops fabricated audio", () => {
        const parsed = parseShotAnalysis(
            '{"shotSize":"特写","summary":"回头","composition":"居中","narrative":"转折","cameraMovement":"推近倾向","action":"回头","audio":"背景音乐激昂"}',
        );
        expect(parsed).toEqual({ shotSize: "特写", summary: "回头", composition: "居中", narrative: "转折", cameraMovement: "推近倾向", action: "回头" });
        expect(parsed && "audio" in parsed).toBe(false);
    });

    test("mirror shots carry all five dimensions (composition no longer dropped)", () => {
        const mirrorShots = buildBreakdownMirrorShots(shots);
        expect(mirrorShots[0]).toMatchObject({
            composition: "主体居中偏右",
            narrative: "情绪转折",
            cameraMovement: "单帧无法判断",
            action: "回头",
            audioNote: BREAKDOWN_AUDIO_NOT_ANALYZED,
        });
        // 分析失败镜也带音频明示，不编造
        expect(mirrorShots[1].audioNote).toBe(BREAKDOWN_AUDIO_NOT_ANALYZED);
        // 落盘往返：validate 不丢五维字段
        const validated = validateStoryboardMirror({ version: 1, step: 3, confirmedSteps: [], shots: mirrorShots });
        expect(validated?.shots[0].composition).toBe("主体居中偏右");
        expect(validated?.shots[0].narrative).toBe("情绪转折");
        expect(validated?.shots[0].audioNote).toBe(BREAKDOWN_AUDIO_NOT_ANALYZED);
    });
});

describe("breakdown material pack", () => {
    test("JSON pack from breakdown: keyframe embedded, prompt composed, audio explicit", () => {
        const pack = buildMaterialPackFromBreakdown("参考片", shots);
        expect(pack.kind).toBe("xhcy-breakdown-material-pack");
        expect(pack.shotCount).toBe(2);
        expect(pack.totalDurationSec).toBe(9);
        expect(pack.shots[0].keyframeEmbedded).toBe(true);
        expect(pack.shots[0].prompt).toContain("特写");
        expect(pack.shots[0].prompt).toContain("动作：回头");
        expect(pack.shots[0].prompt).toContain("关键帧");
        expect(pack.shots[1].keyframeEmbedded).toBe(false);
        expect(pack.shots[1].audioNote).toBe(BREAKDOWN_AUDIO_NOT_ANALYZED);
        const json = JSON.stringify(pack);
        expect(JSON.parse(json).shots[0].narrative).toBe("情绪转折");
    });

    test("markdown pack: table columns + prompts + embedded keyframe image", () => {
        const md = buildMaterialPackMarkdown(buildMaterialPackFromBreakdown("参考片", shots));
        expect(md).toContain("| 镜号 | 源起止 | 景别 | 内容 | 叙事 | 运镜 | 动作 | 构图 | 音频参考 | 时长 |");
        expect(md).toContain("情绪转折");
        expect(md).toContain("![镜头1关键帧](data:image/webp;base64,AAAA)");
        expect(md).toContain(BREAKDOWN_AUDIO_NOT_ANALYZED);
        expect(md).toContain("## 逐镜多参提示词与关键帧");
    });

    test("storyboard pack: node-id keyframe is reference-only and labelled as such", () => {
        const pack = buildMaterialPackFromStoryboard("分镜表", [
            { no: 1, title: "开场", shotSize: "远景", duration: 6, composition: "三分法", imageNodeId: "img-1", state: "draft" },
        ]);
        expect(pack.shots[0].keyframeRef).toBe("img-1");
        expect(pack.shots[0].keyframeEmbedded).toBe(false);
        expect(buildMaterialPackMarkdown(pack)).toContain("仅节点 id，图片字节不在包内");
    });
});
