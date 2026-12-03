// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { beforeEach, describe, expect, test } from "bun:test";

import { useGenerationTaskStore, type GenerationTaskRecord } from "@/stores/use-generation-task-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeImage } from "@/types/canvas";
import { generationResultImageSource, isGenerationResultImageEligible, takeGenerationResultImage, type GenerationResultImageDeps } from "./generation-result-image";

const store = () => useGenerationTaskStore.getState();

beforeEach(() => {
    useGenerationTaskStore.setState({ tasks: [] });
});

const node = (partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData => ({
    type: CanvasNodeType.Image,
    title: "",
    position: { x: 0, y: 0 },
    width: 200,
    height: 200,
    ...partial,
});

const batchImage = (partial: Partial<CanvasNodeImage> & { id: string }): CanvasNodeImage => ({
    status: "success",
    content: "",
    naturalWidth: 100,
    naturalHeight: 100,
    bytes: 10,
    mimeType: "image/png",
    ...partial,
});

function startFinishedTask(patch: { source?: "agent" | "canvas"; kind?: "image" | "video"; status?: "succeeded" | "failed" }, nodeId = "node-1") {
    const task = store().startTask({ source: patch.source || "agent", kind: patch.kind || "image", nodeId, agentTurnId: "turn-1" });
    store().finishTask(task.id, { status: patch.status || "succeeded" });
    return store().tasks.find((item) => item.id === task.id) as GenerationTaskRecord;
}

const fakeDeps: GenerationResultImageDeps = {
    toDataUrl: async (source) => (source.url ? `data:image/png;base64,${source.url}` : ""),
    compress: async (dataUrl) => dataUrl,
};

describe("isGenerationResultImageEligible", () => {
    test("only finished, undelivered Agent image tasks qualify", () => {
        expect(isGenerationResultImageEligible(startFinishedTask({}))).toBe(true);
        expect(isGenerationResultImageEligible(startFinishedTask({ source: "canvas" }))).toBe(false);
        expect(isGenerationResultImageEligible(startFinishedTask({ kind: "video" }))).toBe(false);
        expect(isGenerationResultImageEligible(startFinishedTask({ status: "failed" }))).toBe(false);
        const delivered = startFinishedTask({});
        store().upsertTask({ id: delivered.id, deliveredResult: true });
        expect(isGenerationResultImageEligible(store().tasks.find((item) => item.id === delivered.id) as GenerationTaskRecord)).toBe(false);
    });
});

describe("generationResultImageSource", () => {
    test("prefers the primary batch image over node-level content", () => {
        const target = node({
            id: "node-1",
            metadata: {
                content: "node-level",
                storageKey: "node-key",
                primaryImageId: "img-2",
                images: [batchImage({ id: "img-1", content: "first" }), batchImage({ id: "img-2", content: "second", storageKey: "key-2" })],
            },
        });
        expect(generationResultImageSource(target)).toEqual({ url: "second", storageKey: "key-2" });
    });

    test("falls back to the first successful batch image, then to node-level content", () => {
        const batchOnly = node({ id: "node-1", metadata: { images: [batchImage({ id: "img-1", status: "error", content: "" }), batchImage({ id: "img-2", content: "ok" })] } });
        expect(generationResultImageSource(batchOnly)).toEqual({ url: "ok", storageKey: undefined });
        const single = node({ id: "node-1", metadata: { content: "single", storageKey: "key-1" } });
        expect(generationResultImageSource(single)).toEqual({ url: "single", storageKey: "key-1" });
    });

    test("returns undefined when the node holds no image", () => {
        expect(generationResultImageSource(node({ id: "node-1", metadata: {} }))).toBeUndefined();
        expect(generationResultImageSource(undefined)).toBeUndefined();
        expect(generationResultImageSource(null)).toBeUndefined();
    });
});

describe("takeGenerationResultImage", () => {
    const resultNode = node({ id: "node-1", metadata: { content: "https://example.test/result.png", storageKey: "key-1" } });

    test("delivers the compressed image once and stamps the record", async () => {
        const task = startFinishedTask({});
        const delivered = await takeGenerationResultImage(task, [resultNode], fakeDeps);
        expect(delivered).toBe("data:image/png;base64,https://example.test/result.png");
        const saved = store().tasks.find((item) => item.id === task.id);
        expect(saved?.deliveredResult).toBe(true);
        const second = await takeGenerationResultImage(saved as GenerationTaskRecord, [resultNode], fakeDeps);
        expect(second).toBeUndefined();
    });

    test("manual canvas tasks never carry a result image", async () => {
        const task = startFinishedTask({ source: "canvas" });
        expect(await takeGenerationResultImage(task, [resultNode], fakeDeps)).toBeUndefined();
        expect(store().tasks.find((item) => item.id === task.id)?.deliveredResult).toBeUndefined();
    });

    test("missing result node means no delivery and no stamp", async () => {
        const task = startFinishedTask({});
        expect(await takeGenerationResultImage(task, [], fakeDeps)).toBeUndefined();
        expect(store().tasks.find((item) => item.id === task.id)?.deliveredResult).toBeUndefined();
    });

    test("an unreachable image (empty dataUrl) is not stamped as delivered", async () => {
        const task = startFinishedTask({});
        const emptyDeps: GenerationResultImageDeps = { toDataUrl: async () => "", compress: async (dataUrl) => dataUrl };
        expect(await takeGenerationResultImage(task, [resultNode], emptyDeps)).toBeUndefined();
        expect(store().tasks.find((item) => item.id === task.id)?.deliveredResult).toBeUndefined();
    });
});
