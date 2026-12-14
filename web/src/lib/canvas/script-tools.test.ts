// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { applyScriptAction, buildCreateScript, checkEpisode, sanitizeScriptShots } from "./script-tools";
import type { StoryboardMirror } from "./storyboard-mirror";

const mirror = (confirmedSteps: number[] = [1]): StoryboardMirror => ({
    version: 1,
    step: 3,
    confirmedSteps,
    shots: [
        { id: "s1", no: 1, title: "开场", shotSize: "远景", duration: 5, state: "ready", imageNodeId: "img-1" },
        { id: "s2", no: 2, title: "冲突", shotSize: "中景", duration: 6, state: "draft" },
    ],
});

describe("buildCreateScript", () => {
    test("shots normalize, ids assigned, confirmedSteps always empty", () => {
        const result = buildCreateScript({ episodeNo: 2, shots: [{ title: "开场", shotSize: "MS", duration: 30 }, { title: "收尾", shotSize: "特写", duration: 5 }] });
        if ("errors" in result) throw new Error(result.errors.join(";"));
        expect(result.title).toBe("第 2 集分镜表");
        expect(result.mirror.confirmedSteps).toEqual([]);
        expect(result.mirror.shots[0].shotSize).toBe("中景");
        expect(result.mirror.shots[0].duration).toBe(15);
        expect(result.mirror.shots[0].id).toBeTruthy();
        expect(result.content).toContain("镜 1");
    });

    test("scriptText-only creation keeps text; empty input errors visibly", () => {
        const textOnly = buildCreateScript({ title: "剧本", scriptText: "第一场…" });
        if ("errors" in textOnly) throw new Error("unexpected");
        expect(textOnly.content).toBe("第一场…");
        expect(textOnly.mirror.shots).toEqual([]);
        const empty = buildCreateScript({});
        expect("errors" in empty && empty.errors.length).toBeTruthy();
        const badEpisode = buildCreateScript({ episodeNo: 0, scriptText: "x" });
        expect("errors" in badEpisode).toBe(true);
    });
});

describe("applyScriptAction · 确认位仅用户", () => {
    test("append/replace/update/remove/set_step all preserve confirmedSteps", () => {
        const base = mirror([1, 3]);
        const appended = applyScriptAction(base, { action: "append_shots", shots: [{ title: "新镜" }] });
        if ("errors" in appended) throw new Error(appended.errors.join(";"));
        expect(appended.mirror.confirmedSteps).toEqual([1, 3]);
        expect(appended.mirror.shots.map((shot) => shot.no)).toEqual([1, 2, 3]);

        const stepped = applyScriptAction(base, { action: "set_step", step: 4 });
        if ("errors" in stepped) throw new Error("unexpected");
        expect(stepped.mirror.step).toBe(4);
        expect(stepped.mirror.confirmedSteps).toEqual([1, 3]);

        const updated = applyScriptAction(base, { action: "update_shot", shotId: "s1", patch: { title: "新开场" } });
        if ("errors" in updated) throw new Error("unexpected");
        expect(updated.mirror.shots[0].title).toBe("新开场");
        expect(updated.mirror.shots[0].imageNodeId).toBe("img-1");
        expect(updated.mirror.confirmedSteps).toEqual([1, 3]);

        const removed = applyScriptAction(base, { action: "remove_shots", shotNo: 1 });
        if ("errors" in removed) throw new Error("unexpected");
        expect(removed.mirror.shots.map((shot) => [shot.no, shot.title])).toEqual([[1, "冲突"]]);
        expect(removed.mirror.confirmedSteps).toEqual([1, 3]);
    });

    test("invalid actions fail with reasons and no mirror", () => {
        expect("errors" in applyScriptAction(mirror(), { action: "update_shot", shotId: "ghost", patch: { title: "x" } })).toBe(true);
        expect("errors" in applyScriptAction(mirror(), { action: "set_step", step: 9 })).toBe(true);
        expect("errors" in applyScriptAction(mirror(), { action: "append_shots", shots: [] })).toBe(true);
        expect("errors" in applyScriptAction(null as never, { action: "set_step", step: 1 })).toBe(true);
    });
});

describe("sanitizeScriptShots", () => {
    test("bad entries report per-index errors", () => {
        const { errors } = sanitizeScriptShots([{ title: "ok" }, "junk", { state: "bogus" }]);
        expect(errors.length).toBe(2);
        expect(errors[0]).toContain("shots[1]");
    });
});

describe("checkEpisode", () => {
    test("reports gaps, missing fields, failed shots and dangling character refs", () => {
        const report = checkEpisode(
            "sb1",
            "第 1 集",
            {
                version: 1,
                step: 3,
                confirmedSteps: [1],
                shots: [
                    { id: "s1", no: 1, title: "开场", shotSize: "远景", duration: 5, state: "ready", characterNodeIds: ["ghost"] },
                    { id: "s3", no: 3, state: "failed" },
                ],
            },
            () => false,
        );
        expect(report.shotCount).toBe(2);
        expect(report.totalDurationSec).toBe(5);
        expect(report.confirmedSteps).toEqual([1]);
        expect(report.issues.some((issue) => issue.includes("镜号不连续"))).toBe(true);
        expect(report.issues.some((issue) => issue.includes("镜 3 缺"))).toBe(true);
        expect(report.issues.some((issue) => issue.includes("failed"))).toBe(true);
        expect(report.issues.some((issue) => issue.includes("ghost"))).toBe(true);
        expect(report.stages.length).toBe(6);
    });

    test("clean episode has no issues", () => {
        const report = checkEpisode("sb1", "第 1 集", mirror(), () => true);
        expect(report.issues).toEqual([]);
        expect(report.stateCounts).toEqual({ ready: 1, draft: 1 });
    });
});
