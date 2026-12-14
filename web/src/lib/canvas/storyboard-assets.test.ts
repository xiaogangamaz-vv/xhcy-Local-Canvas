// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { anchoredSubjectReferences, applyAssetImport, buildAnchoredShotPrompt, buildAssetExtractionMessages, buildAssetImagePrompt, parseAssetExtraction, planAssetImport, runBatchAssetImages, type ExtractedAsset } from "./storyboard-assets";
import { createSubject, parseSubjectLibrary, serializeSubjectLibrary, type Subject } from "./subject-library";
import { requestImageQuestion } from "@/services/api/image";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";

const draft = (partial: Partial<ExtractedAsset> = {}): ExtractedAsset => ({
    kind: "character",
    name: "阿星",
    appearance: "短发圆脸",
    outfit: "蓝色卫衣",
    personality: "爽朗",
    assetPrompt: "",
    ...partial,
});

describe("parseAssetExtraction", () => {
    test("parses clean JSON and strips fences / surrounding prose", () => {
        const json = JSON.stringify({
            assets: [
                { kind: "character", name: "阿星", appearance: "短发", assetPrompt: "全身图" },
                { kind: "scene", name: "天台" },
                { kind: "prop", name: "旧相机" },
            ],
        });
        for (const raw of [json, "```json\n" + json + "\n```", `好的，抽取结果如下：\n${json}\n以上。`]) {
            const result = parseAssetExtraction(raw);
            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.assets.map((asset) => asset.name)).toEqual(["阿星", "天台", "旧相机"]);
                expect(result.dropped).toBe(0);
            }
        }
    });

    test("malformed JSON fails whole batch with visible error, no partial assets", () => {
        for (const raw of ["", "不是 JSON", '{"assets": [{"kind": "character", "name": "阿星"}', '{"foo": 1}', "42"]) {
            const result = parseAssetExtraction(raw);
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.error).toContain("未写入任何数据");
        }
    });

    test("invalid items dropped and counted, duplicates keep first", () => {
        const result = parseAssetExtraction(
            JSON.stringify({
                assets: [
                    { kind: "character", name: "阿星", appearance: "第一版" },
                    { kind: "character", name: "阿星", appearance: "重复版" },
                    { kind: "other", name: "旁白" },
                    { kind: "scene", name: "  " },
                    "脏条目",
                    { kind: "prop", name: "旧相机", appearance: 123 },
                ],
            }),
        );
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.assets.map((asset) => asset.name)).toEqual(["阿星", "旧相机"]);
            expect(result.assets[0].appearance).toBe("第一版");
            expect(result.assets[1].appearance).toBe("");
            expect(result.dropped).toBe(3);
        }
    });

    test("bare array form accepted", () => {
        const result = parseAssetExtraction(JSON.stringify([{ kind: "scene", name: "天台" }]));
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.assets[0].kind).toBe("scene");
    });
});

describe("buildAssetExtractionMessages", () => {
    test("includes script and existing names, demands JSON only", () => {
        const [message] = buildAssetExtractionMessages("阿星走上天台。", ["阿星", ""]);
        expect(message.content).toContain("阿星走上天台");
        expect(message.content).toContain("主体库已有资产：阿星");
        expect(message.content).toContain('"assets"');
    });
});

describe("planAssetImport / applyAssetImport", () => {
    test("creates new, merges existing without overwriting non-empty profile or lock images", () => {
        const existing = createSubject({ name: "阿星", kind: "character", profile: { appearance: "原外观" }, lockImages: [{ storageKey: "k1", url: "u1" }] }, { id: "sub-1", now: "2026-01-01T00:00:00.000Z" });
        const plan = planAssetImport([draft(), draft({ kind: "scene", name: "天台" })], [existing]);
        expect(plan[0].existingId).toBe("sub-1");
        expect(plan[1].existingId).toBeUndefined();

        const result = applyAssetImport([existing], [draft({ appearance: "", assetPrompt: "新提示词" }), draft({ kind: "scene", name: "天台", appearance: "水箱与晾衣绳" })], {
            createId: () => "sub-2",
            now: "2026-01-02T00:00:00.000Z",
        });
        expect(result.created).toBe(1);
        expect(result.merged).toBe(1);
        const merged = result.subjects.find((subject) => subject.id === "sub-1")!;
        expect(merged.profile.appearance).toBe("原外观");
        expect(merged.profile.outfit).toBe("蓝色卫衣");
        expect(merged.assetPrompt).toBe("新提示词");
        expect(merged.lockImages).toHaveLength(1);
        expect(result.subjects.find((subject) => subject.id === "sub-2")?.kind).toBe("scene");
    });

    test("empty drafts return same reference", () => {
        const subjects: Subject[] = [];
        expect(applyAssetImport(subjects, []).subjects).toBe(subjects);
    });
});

describe("buildAssetImagePrompt", () => {
    test("edited assetPrompt wins; otherwise composes by kind", () => {
        const base = createSubject({ name: "阿星", kind: "character", profile: { appearance: "短发" } }, { id: "a" });
        expect(buildAssetImagePrompt({ ...base, assetPrompt: " 用户写的 " })).toBe("用户写的");
        expect(buildAssetImagePrompt(base)).toContain("角色资产图「阿星」");
        expect(buildAssetImagePrompt(base)).toContain("短发");
        const scene = createSubject({ name: "天台", kind: "scene" }, { id: "b" });
        expect(buildAssetImagePrompt(scene)).toContain("无人空镜");
        const prop = createSubject({ name: "旧相机", kind: "prop" }, { id: "c" });
        expect(buildAssetImagePrompt(prop, "en")).toContain("Prop asset image");
    });
});

describe("anchored prompt injection", () => {
    const hero = createSubject({ name: "阿星", kind: "character", profile: { appearance: "短发圆脸", outfit: "蓝色卫衣" }, lockImages: [{ storageKey: "k1", url: "u1", role: "正面" }] }, { id: "hero" });
    const roof = createSubject({ name: "天台", kind: "scene", profile: { appearance: "水箱与晾衣绳" } }, { id: "roof" });

    test("injects anchored subjects after base prompt, lock image adds consistency line", () => {
        const prompt = buildAnchoredShotPrompt({ title: "阿星推开天台门", imagePrompt: "黄昏天台，中景", subjectIds: ["hero", "roof", "gone"] }, [hero, roof]);
        expect(prompt.startsWith("黄昏天台，中景")).toBe(true);
        expect(prompt).toContain("角色「阿星」：短发圆脸；蓝色卫衣；造型与参考图保持完全一致");
        expect(prompt).toContain("场景「天台」：水箱与晾衣绳。");
        expect(prompt).not.toContain("gone");
    });

    test("no anchors returns base prompt unchanged", () => {
        expect(buildAnchoredShotPrompt({ title: "画面", subjectIds: [] }, [hero])).toBe("画面");
        expect(buildAnchoredShotPrompt({ title: "画面" }, [hero])).toBe("画面");
    });

    test("references carry subject identity, unusable images filtered", () => {
        const refs = anchoredSubjectReferences({ subjectIds: ["hero", "roof"] }, [hero, roof]);
        expect(refs).toHaveLength(1);
        expect(refs[0].subjectId).toBe("hero");
        expect(refs[0].storageKey).toBe("k1");
    });
});

describe("runBatchAssetImages", () => {
    test("per-item failure is recorded and does not stop the batch", async () => {
        const subjects = ["甲", "乙", "丙"].map((name, index) => createSubject({ name, kind: "character" }, { id: `s${index}` }));
        const statuses: string[] = [];
        const { results, images } = await runBatchAssetImages(
            subjects.map((subject) => ({ subject, prompt: buildAssetImagePrompt(subject) })),
            async (item) => {
                if (item.subject.id === "s1") throw new Error("渠道 429 限流");
                return { storageKey: `k-${item.subject.id}`, url: `u-${item.subject.id}` };
            },
            (subjectId, status) => statuses.push(`${subjectId}:${status}`),
        );
        expect(results.map((result) => result.status)).toEqual(["succeeded", "failed", "succeeded"]);
        expect(results[1].error).toContain("429");
        expect([...images.keys()]).toEqual(["s0", "s2"]);
        expect(statuses).toContain("s1:failed");
    });
});

describe("subject assetPrompt storage", () => {
    test("round-trips, old data without field reads fine, corrupt type rejects whole library", () => {
        const subject = createSubject({ name: "阿星", assetPrompt: "全身设定图" }, { id: "a" });
        const parsed = parseSubjectLibrary(serializeSubjectLibrary([subject]));
        expect(parsed?.[0].assetPrompt).toBe("全身设定图");
        const legacy = JSON.stringify({ version: 1, subjects: [{ id: "x", name: "旧", kind: "scene", profile: { appearance: "", outfit: "", personality: "" }, lockImages: [], tags: [], createdAt: "t", updatedAt: "t" }] });
        expect(parseSubjectLibrary(legacy)?.[0].assetPrompt).toBeUndefined();
        const corrupt = JSON.stringify({ version: 1, subjects: [{ id: "x", name: "坏", kind: "scene", assetPrompt: 42, profile: {}, lockImages: [], tags: [], createdAt: "t", updatedAt: "t" }] });
        expect(parseSubjectLibrary(corrupt)).toBeNull();
    });
});

describe("extraction wiring via fake endpoint", () => {
    // 假端点验证接线：抽取指令经既有文本渠道 requestImageQuestion 发出，
    // 模型返回（含畸形）经 parseAssetExtraction 判定，全程零真实付费调用。
    let fetchSpy: ReturnType<typeof spyOn> | null = null;
    afterEach(() => {
        fetchSpy?.mockRestore();
        fetchSpy = null;
    });
    const config: AiConfig = {
        ...defaultConfig,
        model: "test-model",
        textModel: "test-model",
        systemPrompt: "",
        channels: [{ id: "c1", name: "假端点", baseUrl: "https://api.example.com", apiKey: "test-key", apiFormat: "openai-compat", models: [{ name: "test-model", capability: "text" }] }],
    };
    const mockModel = (content: string) => {
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "content-type": "application/json" } }));
    };

    test("well-formed model JSON flows to drafts", async () => {
        mockModel(JSON.stringify({ assets: [{ kind: "character", name: "阿星", appearance: "短发" }] }));
        const answer = await requestImageQuestion(config, buildAssetExtractionMessages("阿星走上天台。"), () => undefined);
        const result = parseAssetExtraction(answer);
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.assets[0].name).toBe("阿星");
    });

    test("malformed model output fails visibly, nothing importable", async () => {
        mockModel("抱歉，我无法按 JSON 输出。阿星是个角色。");
        const answer = await requestImageQuestion(config, buildAssetExtractionMessages("阿星走上天台。"), () => undefined);
        const result = parseAssetExtraction(answer);
        expect(result.ok).toBe(false);
    });
});
