// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { STORYBOARD_SHOT_SIZES } from "./storyboard-postprocess";
import { buildStoryboardDraftFromScript, mergeRuleDraftIssues, parseDialogueLine, toStoryboardShots, validateRuleDraft, type RuleDraftShotLike } from "./storyboard-rule-engine";

describe("buildStoryboardDraftFromScript · 双人对话覆盖", () => {
    const script = ["第一场 码头 黄昏 外", "林冲：你来了。", "陆谦：我等你很久了！", "林冲：那就动手吧？"].join("\n");
    const draft = buildStoryboardDraftFromScript(script);

    test("建立镜先行，其后逐句过肩中近景，感叹/疑问句后插入反应镜", () => {
        // 建立 + 林冲 + 陆谦 + 反应（陆谦句以 ！ 结尾） + 林冲 + 反应（林冲句以 ？ 结尾）
        expect(draft.shots.map((shot) => shot.speaker)).toEqual([undefined, "林冲", "陆谦", "林冲", "林冲", "陆谦"]);
        expect(draft.shots[0].shotSize).toBe("全景");
        expect(draft.shots[0].duration).toBe(3);
        expect(draft.shots.slice(1).map((shot) => shot.shotSize)).toEqual(["中近景", "中近景", "近景", "中近景", "近景"]);
        expect(draft.shots[3].title).toContain("反应");
        expect(draft.shots[3].duration).toBe(1.2);
        expect(draft.shots[3].dialogue).toBeUndefined();
        expect(draft.shots[5].title).toContain("反应");
    });

    test("同场机位恒同侧、景别全在规范词表、镜号连续", () => {
        expect(draft.shots.every((shot) => shot.cameraSide === "A")).toBe(true);
        expect(draft.shots.every((shot) => STORYBOARD_SHOT_SIZES.includes(shot.shotSize))).toBe(true);
        expect(draft.shots.map((shot) => shot.no)).toEqual([1, 2, 3, 4, 5, 6]);
        expect(draft.speakers).toEqual(["林冲", "陆谦"]);
        expect(draft.sceneCount).toBe(1);
        expect(draft.issues).toEqual([]);
    });

    test("黄昏氛围赋给全场镜头", () => {
        expect(draft.shots.every((shot) => shot.atmosphere?.timeId === "dusk" && shot.atmosphere?.lightingId === "dusk")).toBe(true);
    });
});

describe("buildStoryboardDraftFromScript · 台词时长公式与钳制", () => {
    test("rawDuration = 0.8 + 字数 × 0.25，duration 钳制 [1.5, 12]", () => {
        const draft = buildStoryboardDraftFromScript("甲：我们去码头边走走吧"); // 9 字 → 0.8+2.25=3.05
        const line = draft.shots.find((shot) => shot.dialogue);
        expect(line?.rawDuration).toBeCloseTo(3.05, 5);
        expect(line?.duration).toBeCloseTo(3.05, 5);
    });

    test("极短台词钳到 1.5，超长台词钳到 12 并报 line-overrun", () => {
        const short = buildStoryboardDraftFromScript("甲：嗯"); // 1 字 → 1.05 → 1.5
        expect(short.shots.find((shot) => shot.dialogue)?.duration).toBe(1.5);
        const long = buildStoryboardDraftFromScript(`甲：${"话".repeat(60)}`); // 60 字 → 15.8 → 12
        const longLine = long.shots.find((shot) => shot.dialogue);
        expect(longLine?.rawDuration).toBeCloseTo(15.8, 5);
        expect(longLine?.duration).toBe(12);
        expect(long.issues.some((issue) => issue.code === "line-overrun" && issue.level === "warning")).toBe(true);
    });
});

describe("buildStoryboardDraftFromScript · 说话人上限", () => {
    test("7 人场报 speaker-overflow（error），只按前 6 位生成，被舍弃者写进消息", () => {
        const names = ["甲一", "乙二", "丙三", "丁四", "戊五", "己六", "庚七"];
        const script = names.map((name) => `${name}：我有话说。`).join("\n");
        const draft = buildStoryboardDraftFromScript(script);
        const issue = draft.issues.find((item) => item.code === "speaker-overflow");
        expect(issue?.level).toBe("error");
        expect(issue?.message).toContain("庚七");
        expect(draft.shots.some((shot) => shot.speaker === "庚七")).toBe(false);
        // 3 人以上覆盖：建立 + 群像 + 6 句近景
        expect(draft.shots[1].title).toContain("群像");
        expect(draft.shots.filter((shot) => shot.dialogue)).toHaveLength(6);
        expect(draft.shots.filter((shot) => shot.dialogue).every((shot) => shot.shotSize === "近景")).toBe(true);
        expect(draft.speakers).toEqual(names);
    });
});

describe("buildStoryboardDraftFromScript · 氛围推断", () => {
    test("夜 + 雨 → time night、weather drizzle、lighting rainyNight", () => {
        const script = ["场景：茶馆 夜 内", "雨敲着窗棂，店里只剩一桌客。", "甲：坐吧。"].join("\n");
        const draft = buildStoryboardDraftFromScript(script);
        expect(draft.shots.length).toBeGreaterThan(0);
        for (const shot of draft.shots) {
            expect(shot.atmosphere).toEqual({ timeId: "night", weatherId: "drizzle", lightingId: "rainyNight" });
        }
    });

    test("无时间天气线索时不设氛围", () => {
        const draft = buildStoryboardDraftFromScript("甲：走吧。");
        expect(draft.shots.every((shot) => shot.atmosphere === undefined)).toBe(true);
    });
});

describe("buildStoryboardDraftFromScript · 单人场与空场/无台词", () => {
    test("单人台词中景/近景交替", () => {
        const draft = buildStoryboardDraftFromScript(["甲：第一句。", "甲：第二句。", "甲：第三句。"].join("\n"));
        expect(draft.shots.filter((shot) => shot.dialogue).map((shot) => shot.shotSize)).toEqual(["中景", "近景", "中景"]);
    });

    test("只有标题的场报 empty-scene 且不产镜头；只有叙述的场报 no-dialogue 但产建立镜", () => {
        const draft = buildStoryboardDraftFromScript(["第一场 空屋 夜 内", "第二场 院子", "落叶满地，无人说话。"].join("\n"));
        expect(draft.sceneCount).toBe(2);
        expect(draft.issues.some((issue) => issue.code === "empty-scene" && issue.sceneIndex === 0)).toBe(true);
        expect(draft.issues.some((issue) => issue.code === "no-dialogue" && issue.sceneIndex === 1)).toBe(true);
        expect(draft.shots).toHaveLength(1);
        expect(draft.shots[0].sceneIndex).toBe(1);
    });

    test("识别不到场景标题时全文作一场", () => {
        const draft = buildStoryboardDraftFromScript(["甲：你好。", "乙：你也好。"].join("\n"));
        expect(draft.sceneCount).toBe(1);
        expect(draft.shots[0].shotSize).toBe("全景");
    });
});

describe("validateRuleDraft", () => {
    test("同场机位侧不一致报 axis-crossing（error）", () => {
        const shots: RuleDraftShotLike[] = [
            { sceneIndex: 0, title: "码头建立镜头", cameraSide: "A" },
            { sceneIndex: 0, title: "林冲近景", cameraSide: "B" },
            { sceneIndex: 1, title: "茶馆建立镜头", cameraSide: "B" },
        ];
        const issues = validateRuleDraft(shots);
        expect(issues).toHaveLength(1);
        expect(issues[0].code).toBe("axis-crossing");
        expect(issues[0].level).toBe("error");
        expect(issues[0].sceneIndex).toBe(0);
    });

    test("rawDuration 超 12 或台词超 46 字报 line-overrun；同场 7 位说话人报 speaker-overflow", () => {
        const shots: RuleDraftShotLike[] = [{ sceneIndex: 0, title: "长台词镜一", rawDuration: 12.5 }, { sceneIndex: 0, title: "长台词镜二", dialogue: "话".repeat(47), rawDuration: 12.55 }, ...["一", "二", "三", "四", "五", "六", "七"].map((speaker) => ({ sceneIndex: 1, title: `${speaker}的近景`, speaker }))];
        const issues = validateRuleDraft(shots);
        expect(issues.filter((issue) => issue.code === "line-overrun")).toHaveLength(2);
        expect(issues.some((issue) => issue.code === "speaker-overflow" && issue.sceneIndex === 1)).toBe(true);
    });

    test("规则引擎自己的草稿过质检无 error（不越轴是构造保证）", () => {
        const draft = buildStoryboardDraftFromScript(["甲：你来了！", "乙：等你很久了？"].join("\n"));
        expect(validateRuleDraft(draft.shots).filter((issue) => issue.level === "error")).toEqual([]);
    });

    test("每镜必须有描述（#11b）：title 缺失/空串/纯空白逐镜报 missing-description error 并指出镜号", () => {
        const shots: RuleDraftShotLike[] = [
            { sceneIndex: 0, no: 1, title: "码头黄昏，林冲独行" },
            { sceneIndex: 0, no: 2 },
            { sceneIndex: 0, no: 3, title: "" },
            { sceneIndex: 1, no: 4, title: "   ", dialogue: "只有台词没有画面描述" },
            { sceneIndex: 1, no: 5, title: "茶馆内景，陆谦起身" },
        ];
        const issues = validateRuleDraft(shots).filter((issue) => issue.code === "missing-description");
        expect(issues.map((issue) => issue.shotNo)).toEqual([2, 3, 4]);
        expect(issues.every((issue) => issue.level === "error")).toBe(true);
        expect(issues[0].sceneIndex).toBe(0);
        expect(issues[2].sceneIndex).toBe(1);
        expect(issues[0].message).toContain("第2镜");
        // 面板合并口径：error 进合并结果即阻断写入（draftHasError 同判定）。
        expect(mergeRuleDraftIssues([], validateRuleDraft(shots)).some((issue) => issue.level === "error")).toBe(true);
    });

    test("每镜描述齐全时放行；没给镜号时按清单位置指出哪一镜", () => {
        expect(validateRuleDraft([{ sceneIndex: 0, title: "建立镜头" }, { sceneIndex: 0, title: "过肩近景" }])).toEqual([]);
        const issues = validateRuleDraft([{ sceneIndex: 0, title: "建立镜头" }, { sceneIndex: 0 }]);
        expect(issues).toHaveLength(1);
        expect(issues[0].shotNo).toBe(2);
        expect(issues[0].message).toContain("第2镜");
    });
});

describe("toStoryboardShots", () => {
    test("duration 按镜像口径钳制到 5–15 整数秒，state=draft，不分配 id，字段透传", () => {
        const draft = buildStoryboardDraftFromScript(["甲：我等你很久了！", "乙：那就走吧。"].join("\n"));
        const mirror = toStoryboardShots(draft);
        expect(mirror).toHaveLength(draft.shots.length);
        for (const shot of mirror) {
            expect(shot.state).toBe("draft");
            expect(shot.id).toBeUndefined();
            expect(Number.isInteger(shot.duration)).toBe(true);
            expect(shot.duration!).toBeGreaterThanOrEqual(5);
            expect(shot.duration!).toBeLessThanOrEqual(15);
        }
        // 建立镜 3s 与反应镜 1.2s 进镜像口径后都抬到下限 5s（口径差，见引擎文件头）。
        expect(mirror[0].duration).toBe(5);
        const reaction = mirror.find((shot) => shot.title?.includes("反应"));
        expect(reaction?.duration).toBe(5);
        // speaker/dialogue/cameraSide 是透传字段（镜像类型暂未声明），断言后读。
        const line = mirror.find((shot) => (shot as { dialogue?: string }).dialogue);
        expect((line as { speaker?: string })?.speaker).toBe("甲");
        expect((line as { cameraSide?: string })?.cameraSide).toBe("A");
    });

    test("长台词 12 秒在镜像口径内原样保留", () => {
        const draft = buildStoryboardDraftFromScript(`甲：${"话".repeat(60)}`);
        const mirror = toStoryboardShots(draft);
        expect(mirror.find((shot) => (shot as { dialogue?: string }).dialogue)?.duration).toBe(12);
    });
});

describe("mergeRuleDraftIssues · 面板预览合并口径（PT-042 回归）", () => {
    test("单场 8 位说话人：合并结果含点名被舍弃者的 speaker-overflow error，旧口径（只用 validate）则永远看不到", () => {
        const names = ["甲一", "甲二", "甲三", "甲四", "甲五", "甲六", "甲七", "甲八"];
        const script = names.map((name) => `${name}：我有话说。`).join("\n");
        const draft = buildStoryboardDraftFromScript(script);
        // 面板旧口径的反证：只对成稿镜头跑 validateRuleDraft —— 镜头只剩前 6 位说话人，反推不出溢出。
        expect(validateRuleDraft(draft.shots).some((issue) => issue.code === "speaker-overflow")).toBe(false);
        // 面板新口径（generateDraftPreview 的实际组装）：引擎 issues 在前 + validate 去重追加。
        const issues = mergeRuleDraftIssues(draft.issues, validateRuleDraft(draft.shots));
        const overflow = issues.find((issue) => issue.code === "speaker-overflow");
        expect(overflow?.level).toBe("error");
        expect(overflow?.message).toContain("甲七");
        expect(overflow?.message).toContain("甲八");
        // 面板 draftHasError 的判定：合并结果含 error 即阻断写入。
        expect(issues.some((issue) => issue.level === "error")).toBe(true);
    });

    test("validate 复检与引擎已报的问题不重复追加；无溢出的普通草稿合并后无 error", () => {
        // 长台词触发 line-overrun：引擎 issues 本就并入了 validate 的这条，合并后不许出现两遍。
        const draft = buildStoryboardDraftFromScript(`甲：${"话".repeat(60)}`);
        const merged = mergeRuleDraftIssues(draft.issues, validateRuleDraft(draft.shots));
        const overruns = merged.filter((issue) => issue.code === "line-overrun");
        expect(overruns.length).toBeGreaterThan(0);
        expect(overruns).toHaveLength(draft.issues.filter((issue) => issue.code === "line-overrun").length);
        expect(merged.filter((issue) => issue.level === "error")).toEqual([]);
    });
});

describe("parseDialogueLine · 间隔号连接名（#12a）", () => {
    test("总长超 8 字的间隔号全名也能识别为说话人", () => {
        const draft = buildStoryboardDraftFromScript(["迪丽热巴·迪力木拉提：你终于来了。", "亚历山大·尼古拉耶维奇：我等了很久。", "迪丽热巴·迪力木拉提：走吧。"].join("\n"));
        expect(draft.speakers).toEqual(["迪丽热巴·迪力木拉提", "亚历山大·尼古拉耶维奇"]);
        expect(draft.shots.filter((shot) => shot.dialogue).map((shot) => shot.speaker)).toEqual(["迪丽热巴·迪力木拉提", "亚历山大·尼古拉耶维奇", "迪丽热巴·迪力木拉提"]);
    });

    test("间隔号变体与括号提示共存；首尾/连写间隔号不认", () => {
        expect(parseDialogueLine("约翰•史密斯（低声）：走。")).toEqual({ speaker: "约翰•史密斯", text: "走。" });
        expect(parseDialogueLine("约翰・史密斯：走。")).toEqual({ speaker: "约翰・史密斯", text: "走。" });
        expect(parseDialogueLine("·史密斯：走。")).toBeNull();
        expect(parseDialogueLine("约翰··史密斯：走。")).toBeNull();
        expect(parseDialogueLine("约翰·：走。")).toBeNull();
        expect(parseDialogueLine("没有冒号的一行")).toBeNull();
    });
});
