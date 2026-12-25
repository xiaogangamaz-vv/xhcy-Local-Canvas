// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { readNodeStoryboardMirror, validateStoryboardMirror, type StoryboardMirror, type StoryboardShotMirror } from "./storyboard-mirror";
import { defaultVisibleColumns, filterStoryboardShots, listStoryboardSceneRefs, paginateStoryboardShots, setStoryboardShotSubjectAnchor, STORYBOARD_TABLE_PAGE_SIZE, updateStoryboardShotField } from "./storyboard-table";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const shot = (partial: Partial<StoryboardShotMirror> & { no: number }): StoryboardShotMirror => ({ state: "draft", title: `第${partial.no}镜画面`, ...partial });
const mirror = (shots: StoryboardShotMirror[]): StoryboardMirror => ({ version: 1, step: 3, confirmedSteps: [1, 3], shots });
const boardNode = (shots: StoryboardShotMirror[]): CanvasNodeData => ({ id: "sb1", type: CanvasNodeType.Text, title: "分镜表", position: { x: 0, y: 0 }, width: 320, height: 200, metadata: { storyboard: mirror(shots) } }) as CanvasNodeData;

describe("filterStoryboardShots / paginateStoryboardShots", () => {
    const shots = [
        shot({ no: 1, title: "阿星推门", sceneRef: "天台", state: "ready", subjectIds: ["hero"], imagePrompt: "p", motionPrompt: "m" }),
        shot({ no: 2, title: "空镜", sceneRef: "天台", state: "draft" }),
        shot({ no: 3, title: "街道追逐", sceneRef: "街道", state: "failed", speaker: "阿星", dialogue: "站住" }),
    ];

    test("filters compose: query, state, scene, missing prompt, unanchored", () => {
        expect(filterStoryboardShots(shots, { query: "站住" }).map((s) => s.no)).toEqual([3]);
        expect(filterStoryboardShots(shots, { state: "draft" }).map((s) => s.no)).toEqual([2]);
        expect(filterStoryboardShots(shots, { sceneRef: "天台" }).map((s) => s.no)).toEqual([1, 2]);
        expect(filterStoryboardShots(shots, { onlyMissingPrompt: true }).map((s) => s.no)).toEqual([2, 3]);
        expect(filterStoryboardShots(shots, { onlyUnanchored: true }).map((s) => s.no)).toEqual([2, 3]);
        expect(filterStoryboardShots(shots, { sceneRef: "天台", onlyUnanchored: true }).map((s) => s.no)).toEqual([2]);
        expect(listStoryboardSceneRefs(shots)).toEqual(["天台", "街道"]);
    });

    test("pagination clamps page and reports counts", () => {
        const many = Array.from({ length: STORYBOARD_TABLE_PAGE_SIZE + 5 }, (_, index) => shot({ no: index + 1 }));
        const page2 = paginateStoryboardShots(many, 2);
        expect(page2.rows).toHaveLength(5);
        expect(page2.pageCount).toBe(2);
        expect(paginateStoryboardShots(many, 99).page).toBe(2);
        expect(paginateStoryboardShots([], 3)).toEqual({ rows: [], page: 1, pageCount: 1, total: 0 });
    });

    test("default visible columns hide detail fields", () => {
        const visible = defaultVisibleColumns();
        expect(visible.has("title")).toBe(true);
        expect(visible.has("dialogue")).toBe(false);
        expect(visible.has("imagePrompt")).toBe(false);
    });
});

describe("updateStoryboardShotField", () => {
    test("edits write back through postprocess, confirmedSteps untouched", () => {
        const nodes = [boardNode([shot({ no: 1, id: "s1" }), shot({ no: 2, id: "s2" })])];
        const result = updateStoryboardShotField(nodes, "sb1", "s1", "shotSize", "CU");
        expect(result.error).toBeUndefined();
        const next = readNodeStoryboardMirror(result.nodes[0])!;
        expect(next.shots[0].shotSize).toBe("特写");
        expect(next.confirmedSteps).toEqual([1, 3]);
        expect(next.step).toBe(3);
        const duration = updateStoryboardShotField(result.nodes, "sb1", "s1", "duration", "99");
        expect(readNodeStoryboardMirror(duration.nodes[0])!.shots[0].duration).toBe(15);
        const prompt = updateStoryboardShotField(duration.nodes, "sb1", "s2", "imagePrompt", "黄昏中景");
        expect(readNodeStoryboardMirror(prompt.nodes[0])!.shots[1].imagePrompt).toBe("黄昏中景");
        // 入参不被修改。
        expect(readNodeStoryboardMirror(nodes[0])!.shots[0].shotSize).toBeUndefined();
    });

    test("clearing title rejected for edited shot only, other missing titles do not block", () => {
        const nodes = [boardNode([shot({ no: 1, id: "s1" }), shot({ no: 2, id: "s2", title: undefined })])];
        const rejected = updateStoryboardShotField(nodes, "sb1", "s1", "title", "  ");
        expect(rejected.error).toContain("第 1 镜");
        expect(rejected.nodes).toBe(nodes);
        const fix = updateStoryboardShotField(nodes, "sb1", "s2", "title", "补齐的描述");
        expect(fix.error).toBeUndefined();
        expect(readNodeStoryboardMirror(fix.nodes[0])!.shots[1].title).toBe("补齐的描述");
    });

    test("invalid state / duration rejected visibly, no-op returns same reference", () => {
        const nodes = [boardNode([shot({ no: 1, id: "s1", title: "画面" })])];
        expect(updateStoryboardShotField(nodes, "sb1", "s1", "state", "bogus").error).toContain("不合法");
        expect(updateStoryboardShotField(nodes, "sb1", "s1", "duration", "abc").error).toContain("无法解析");
        expect(updateStoryboardShotField(nodes, "sb1", "missing", "title", "x").error).toContain("镜头不存在");
        expect(updateStoryboardShotField(nodes, "sb1", "s1", "title", "画面").nodes).toBe(nodes);
    });
});

describe("setStoryboardShotSubjectAnchor", () => {
    test("anchors dedupe, unanchor removes field, confirmedSteps untouched", () => {
        const nodes = [boardNode([shot({ no: 1, id: "s1" })])];
        const anchored = setStoryboardShotSubjectAnchor(nodes, "sb1", "s1", "hero", true);
        expect(readNodeStoryboardMirror(anchored.nodes[0])!.shots[0].subjectIds).toEqual(["hero"]);
        expect(setStoryboardShotSubjectAnchor(anchored.nodes, "sb1", "s1", "hero", true).nodes).toBe(anchored.nodes);
        const removed = setStoryboardShotSubjectAnchor(anchored.nodes, "sb1", "s1", "hero", false);
        const next = readNodeStoryboardMirror(removed.nodes[0])!;
        expect(next.shots[0].subjectIds).toBeUndefined();
        expect(next.confirmedSteps).toEqual([1, 3]);
    });
});

describe("mirror new fields storage", () => {
    test("subjectIds/prompts sanitize, legacy mirror reads identical", () => {
        const validated = validateStoryboardMirror({
            version: 1,
            step: 0,
            confirmedSteps: [],
            shots: [{ no: 1, title: "画面", state: "draft", subjectIds: ["a", "a", "", 42], imagePrompt: "p", motionPrompt: 7 }],
        });
        expect(validated?.shots[0].subjectIds).toEqual(["a"]);
        expect(validated?.shots[0].imagePrompt).toBe("p");
        expect(validated?.shots[0].motionPrompt).toBeUndefined();
        const legacy = validateStoryboardMirror({ version: 1, step: 0, confirmedSteps: [], shots: [{ no: 1, title: "画面", state: "draft" }] });
        expect(legacy?.shots[0].subjectIds).toBeUndefined();
        expect(legacy?.shots[0].imagePrompt).toBeUndefined();
    });
});

describe("C1 生产列", () => {
    test("production column is visible by default and table edits keep review", () => {
        expect(defaultVisibleColumns().has("production")).toBe(true);
        const review = { adopted: { nodeId: "v1", slotId: "s2", storageKey: "video:v1-2" }, continuityNote: "服装一致" };
        const nodes = [boardNode([shot({ no: 1, id: "s1", review })])];
        const result = updateStoryboardShotField(nodes, "sb1", "s1", "title", "新描述");
        expect(result.error).toBeUndefined();
        expect(readNodeStoryboardMirror(result.nodes[0])?.shots[0].review).toEqual(review);
    });
});
