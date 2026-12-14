// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildScriptBodyCards, buildScriptBodyText, deriveScriptStageRing } from "./storyboard-forms";
import type { StoryboardMirror, StoryboardShotMirror } from "./storyboard-mirror";
import { createSubject } from "./subject-library";

const shot = (partial: Partial<StoryboardShotMirror> & { no: number }): StoryboardShotMirror => ({ state: "draft", title: `第${partial.no}镜画面`, ...partial });

describe("deriveScriptStageRing", () => {
    const hero = createSubject({ name: "阿星", lockImages: [{ storageKey: "k1" }] }, { id: "hero" });
    const roof = createSubject({ name: "天台", kind: "scene" }, { id: "roof" });

    test("three stages derive from mirror + subjects, confirm reads Step 3 bit", () => {
        const mirror: StoryboardMirror = {
            version: 1,
            step: 3,
            confirmedSteps: [3],
            shots: [shot({ no: 1, subjectIds: ["hero", "roof"], imagePrompt: "p", motionPrompt: "m" }), shot({ no: 2, subjectIds: ["hero"], imagePrompt: "p" })],
        };
        const ring = deriveScriptStageRing(mirror, [hero, roof]);
        expect(ring.map((item) => item.id)).toEqual(["confirmShots", "prepareAssets", "composePrompts"]);
        expect(ring[0]).toMatchObject({ total: 1, ready: 1, done: true, ratio: 1 });
        expect(ring[1]).toMatchObject({ total: 2, ready: 1, done: false, ratio: 0.5 });
        expect(ring[2]).toMatchObject({ total: 2, ready: 1, done: false, ratio: 0.5 });
    });

    test("empty mirror: nothing done, no division by zero; unconfirmed stays open", () => {
        const empty: StoryboardMirror = { version: 1, step: 0, confirmedSteps: [], shots: [] };
        for (const item of deriveScriptStageRing(empty, [])) {
            expect(item.done).toBe(false);
            expect(item.ratio).toBe(0);
        }
        const unconfirmed: StoryboardMirror = { version: 1, step: 3, confirmedSteps: [1], shots: [shot({ no: 1 })] };
        expect(deriveScriptStageRing(unconfirmed, [])[0].done).toBe(false);
        // 无锚定资产时 prepareAssets total 为 0，不算完成。
        expect(deriveScriptStageRing(unconfirmed, [])[1]).toMatchObject({ total: 0, done: false });
    });
});

describe("buildScriptBodyCards / buildScriptBodyText", () => {
    const mirror: StoryboardMirror = {
        version: 1,
        step: 3,
        confirmedSteps: [],
        shots: [
            shot({ no: 1, sceneRef: "天台", title: "推门", duration: 5, speaker: "阿星", dialogue: "我回来了" }),
            shot({ no: 2, title: "无场景镜", duration: 8 }),
            shot({ no: 3, sceneRef: "天台", title: "远眺", duration: 6 }),
            shot({ no: 4, sceneRef: "街道", title: "追逐" }),
        ],
    };

    test("groups by scene in first-seen order, anonymous shots keep position", () => {
        const cards = buildScriptBodyCards(mirror);
        expect(cards.map((card) => card.sceneRef)).toEqual(["天台", undefined, "街道"]);
        expect(cards[0].shots.map((s) => s.no)).toEqual([1, 3]);
        expect(cards[0].totalDurationSec).toBe(11);
        expect(cards[1].shots.map((s) => s.no)).toEqual([2]);
    });

    test("body text carries scenes, shots and dialogue for extraction input", () => {
        const text = buildScriptBodyText(mirror);
        expect(text).toContain("");
        expect(text).toContain("第1镜 推门");
        expect(text).toContain("阿星：我回来了");
        expect(buildScriptBodyText({ version: 1, step: 0, confirmedSteps: [], shots: [] })).toBe("");
    });
});
