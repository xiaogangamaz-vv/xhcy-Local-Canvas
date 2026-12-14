// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    buildScriptCsv,
    buildScriptCsvRows,
    buildScriptEntryInstruction,
    downloadScriptCsv,
    escapeCsvCell,
    evaluateWritingInput,
    loadScriptPresets,
    parseScriptPresets,
    planScriptEntry,
    removeScriptPreset,
    sanitizeScriptParams,
    saveScriptPresets,
    serializeScriptPresets,
    summarizeStoryboard,
    upsertScriptPreset,
    SCRIPT_CSV_HEADERS,
    SCRIPT_PRESET_STORAGE_KEY,
    type ScriptPreset,
} from "./script-entry";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return { type: CanvasNodeType.Text, title: partial.id, position: { x: 0, y: 0 }, width: 320, height: 200, metadata: {}, ...partial } as CanvasNodeData;
}

function boardNode(shots: unknown[], metadata: Record<string, unknown> = {}): CanvasNodeData {
    return node({ id: "board", title: "分镜表", metadata: { storyboard: { version: 1, step: 3, confirmedSteps: [], shots }, ...metadata } as CanvasNodeData["metadata"] });
}

describe("summarizeStoryboard", () => {
    test("counts shots and total duration, missing durations counted separately", () => {
        expect(
            summarizeStoryboard({
                version: 1,
                step: 0,
                confirmedSteps: [],
                shots: [
                    { no: 1, duration: 8, state: "draft" },
                    { no: 2, state: "draft" },
                    { no: 3, duration: 5, state: "ready" },
                ],
            }),
        ).toEqual({
            shotCount: 3,
            totalDurationSec: 13,
            missingDurationCount: 1,
        });
        expect(summarizeStoryboard(null)).toEqual({ shotCount: 0, totalDurationSec: 0, missingDurationCount: 0 });
    });
});

describe("planScriptEntry", () => {
    test("character entry connects existing characters and names them in the instruction", () => {
        const plan = planScriptEntry("characterStoryboard", [node({ id: "c1", type: CanvasNodeType.Character, title: "阿星" }), node({ id: "c2", type: CanvasNodeType.Character, title: "小满" })]);
        expect(plan.connectCharacterIds).toEqual(["c1", "c2"]);
        expect(plan.nodes).toHaveLength(1);
        expect(plan.nodes[0].content).toContain("阿星、小满");
        expect(plan.nodes[0].content).toContain("不要直接生成图片或视频");
    });

    test("character entry without characters creates an empty character node first", () => {
        const plan = planScriptEntry("characterStoryboard", []);
        expect(plan.nodes.map((item) => item.type)).toEqual([CanvasNodeType.Character, CanvasNodeType.Text]);
        expect(plan.connectCharacterIds).toEqual([]);
        expect(plan.nodes[1].content).toContain("角色节点");
    });

    test("writeOwn creates an empty storyboard board when none exists, script text node otherwise", () => {
        const fresh = planScriptEntry("writeOwn", []);
        expect(fresh.nodes).toEqual([{ type: CanvasNodeType.Text, titleKey: "writeOwn", content: "", storyboardEmpty: true }]);
        const existing = planScriptEntry("writeOwn", [boardNode([])]);
        expect(existing.nodes[0].storyboardEmpty).toBeUndefined();
        expect(existing.nodes[0].content).toContain("剧本正文");
    });

    test("longForm instruction asks for episode outline before expanding shots, params included", () => {
        const text = buildScriptEntryInstruction("longFormEpisodes", { params: { version: 1, aspectRatio: "9:16", shotDurationSec: 6, styleInstruction: "都市悬疑" } });
        expect(text).toContain("分集大纲");
        expect(text).toContain("9:16");
        expect(text).toContain("都市悬疑");
        expect(text).toContain("长篇原文");
    });
});

describe("script params and presets", () => {
    test("sanitize falls back per field and clamps duration", () => {
        expect(sanitizeScriptParams(null)).toEqual({ version: 1, aspectRatio: "16:9", shotDurationSec: 8, styleInstruction: "" });
        expect(sanitizeScriptParams({ aspectRatio: "9:16", shotDurationSec: 99, styleInstruction: "x" })).toEqual({ version: 1, aspectRatio: "9:16", shotDurationSec: 15, styleInstruction: "x" });
        expect(sanitizeScriptParams({ aspectRatio: "21:9", shotDurationSec: 1 })).toEqual({ version: 1, aspectRatio: "16:9", shotDurationSec: 5, styleInstruction: "" });
    });

    test("preset envelope round-trips; corrupt or unknown version rejected whole", () => {
        const presets = upsertScriptPreset([], "竖屏短剧", { version: 1, aspectRatio: "9:16", shotDurationSec: 6, styleInstruction: "" }, "2026-12-14T00:00:00.000Z", "p1");
        expect(parseScriptPresets(serializeScriptPresets(presets))).toEqual(presets);
        expect(parseScriptPresets("{bad json")).toBeNull();
        expect(parseScriptPresets(JSON.stringify({ version: 2, presets: [] }))).toBeNull();
        expect(parseScriptPresets(null)).toEqual([]);
    });

    test("upsert overwrites same-name preset keeping id; remove drops by id", () => {
        const first = upsertScriptPreset([], "A", { version: 1, aspectRatio: "16:9", shotDurationSec: 8, styleInstruction: "" }, "t1", "p1");
        const second = upsertScriptPreset(first, "A", { version: 1, aspectRatio: "1:1", shotDurationSec: 10, styleInstruction: "s" }, "t2", "p2");
        expect(second).toHaveLength(1);
        expect(second[0]).toMatchObject({ id: "p1", createdAt: "t1", updatedAt: "t2", params: { aspectRatio: "1:1" } });
        expect(removeScriptPreset(second, "p1")).toEqual([]);
        expect(upsertScriptPreset(second, "  ", second[0].params)).toEqual(second);
    });

    test("load/save through injected storage; corrupt storage flagged, not overwritten", async () => {
        const store = new Map<string, string>();
        const storage = {
            getItem: async (key: string) => store.get(key) ?? null,
            setItem: async (key: string, value: string) => void store.set(key, value),
            removeItem: async (key: string) => void store.delete(key),
        };
        const presets: ScriptPreset[] = [{ id: "p1", name: "A", params: { version: 1, aspectRatio: "16:9", shotDurationSec: 8, styleInstruction: "" }, createdAt: "t", updatedAt: "t" }];
        await saveScriptPresets(presets, storage);
        expect(await loadScriptPresets(storage)).toEqual({ presets, corrupt: false });
        store.set(SCRIPT_PRESET_STORAGE_KEY, "{corrupt");
        expect(await loadScriptPresets(storage)).toEqual({ presets: [], corrupt: true });
        expect(store.get(SCRIPT_PRESET_STORAGE_KEY)).toBe("{corrupt");
    });
});

describe("evaluateWritingInput", () => {
    test("image limit 9 / video limit 1 are advisory flags; any video is unsupported", () => {
        expect(evaluateWritingInput({ imageCount: 9, videoCount: 0 })).toMatchObject({ imageOver: false, videoOver: false, videoUnsupported: false });
        expect(evaluateWritingInput({ imageCount: 10, videoCount: 2 })).toMatchObject({ imageOver: true, videoOver: true, videoUnsupported: true });
        expect(evaluateWritingInput({ videoCount: 1 })).toMatchObject({ videoOver: false, videoUnsupported: true });
        expect(evaluateWritingInput({})).toMatchObject({ imageCount: 0, videoCount: 0 });
    });
});

describe("script CSV", () => {
    const nodes = [
        boardNode([
            {
                no: 1,
                title: "开场,雨夜",
                shotSize: "全景",
                duration: 8,
                sceneRef: "巷口",
                characterNodeIds: ["c1", "gone"],
                speaker: "阿星",
                dialogue: '他说："走吧"\n转身离开',
                imageNodeId: "img1",
                videoNodeId: "vid1",
                state: "video_done",
            },
            { no: 2, title: "追逐", duration: 5, characterNodeIds: ["c1"], state: "draft" },
        ]),
        node({ id: "c1", type: CanvasNodeType.Character, title: "阿星", metadata: { prompt: "黑发,红外套", content: "data:image/png;base64,AAAA", storageKey: "img-key-1" } }),
        node({ id: "img1", type: CanvasNodeType.Image, metadata: { prompt: "雨夜巷口全景,霓虹反光" } }),
        node({ id: "vid1", type: CanvasNodeType.Video, metadata: { prompt: "镜头缓推,雨丝斜落" } }),
    ];

    test("rows carry character/description/image and image/video prompts", () => {
        const rows = buildScriptCsvRows(nodes)!;
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({
            no: 1,
            characters: "阿星",
            characterDescriptions: "黑发,红外套",
            characterImages: "img-key-1",
            imagePrompt: "雨夜巷口全景,霓虹反光",
            videoPrompt: "镜头缓推,雨丝斜落",
            speaker: "阿星",
        });
        // 无产物节点时按镜头字段拼草稿提示词，不留空列。
        expect(rows[1].imagePrompt).toContain("追逐");
        expect(rows[1].videoPrompt).toContain("镜头运动");
        expect(buildScriptCsvRows([node({ id: "plain" })])).toBeNull();
        expect(downloadScriptCsv([node({ id: "plain" })], "项目", [])).toBeNull();
    });

    test("escapeCsvCell handles quotes, commas and newlines (RFC 4180)", () => {
        expect(escapeCsvCell("plain")).toBe("plain");
        expect(escapeCsvCell("a,b")).toBe('"a,b"');
        expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
        expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
        expect(escapeCsvCell(3)).toBe("3");
    });

    test("buildScriptCsv emits BOM, CRLF and escaped dialogue", () => {
        const rows = buildScriptCsvRows(nodes)!;
        const csv = buildScriptCsv(rows, SCRIPT_CSV_HEADERS as unknown as string[]);
        expect(csv.startsWith("\uFEFF")).toBe(true);
        expect(csv).toContain('"开场,雨夜"');
        expect(csv).toContain('"他说：""走吧""\n转身离开"');
        expect(csv.endsWith("\r\n")).toBe(true);
        expect(csv.split("\r\n")).toHaveLength(4);
    });
});
