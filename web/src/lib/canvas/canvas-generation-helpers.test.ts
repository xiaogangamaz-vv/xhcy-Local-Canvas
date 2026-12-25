// @ts-ignore bun:test 仅在 bun test 运行时可用。
import { describe, expect, test } from "bun:test";

import { hydrateCanvasImages } from "./canvas-generation-helpers";
import { setStackPrimary } from "./result-stack";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const resolver = (blobs: Record<string, string>) => async (key?: string) => (key && blobs[key] ? blobs[key] : null);

function videoNode(): CanvasNodeData {
    return {
        id: "v1", type: CanvasNodeType.Video, title: "镜1", position: { x: 0, y: 0 }, width: 320, height: 180,
        metadata: {
            status: "success", content: "blob:dead-1", storageKey: "video:s1", primaryVideoId: "s1", durationMs: 5000,
            videos: [
                { id: "s1", status: "success", content: "blob:dead-1", storageKey: "video:s1", durationMs: 5000, naturalWidth: 1280, naturalHeight: 720 },
                { id: "s2", status: "success", content: "blob:dead-2", storageKey: "video:s2", durationMs: 6000, naturalWidth: 1280, naturalHeight: 720 },
            ],
        },
    };
}

describe("A2 hydrate restores every candidate slot", () => {
    test("second slot re-resolves after reload; switching primary yields readable url", async () => {
        const [restored] = await hydrateCanvasImages([videoNode()], resolver({ "video:s1": "blob:new-1", "video:s2": "blob:new-2" }));
        expect(restored.metadata?.content).toBe("blob:new-1");
        expect(restored.metadata?.primaryVideoId).toBe("s1");
        const switched = setStackPrimary(restored, "s2");
        expect(switched.metadata?.content).toBe("blob:new-2");
        expect(switched.metadata?.storageKey).toBe("video:s2");
        expect(switched.metadata?.durationMs).toBe(6000);
    });

    test("missing backup slot is named, primary untouched; missing primary keeps id, backup still switchable", async () => {
        const [a] = await hydrateCanvasImages([videoNode()], resolver({ "video:s1": "blob:new-1" }));
        expect(a.metadata?.content).toBe("blob:new-1");
        const s2 = a.metadata?.videos?.find((v) => v.id === "s2")!;
        expect(s2.content).toBe("");
        expect(s2.status).toBe("error");
        expect(s2.errorDetails).toContain("video:s2");

        const [b] = await hydrateCanvasImages([videoNode()], resolver({ "video:s2": "blob:new-2" }));
        expect(b.metadata?.primaryVideoId).toBe("s1");
        expect(b.metadata?.content).toBe("");
        expect(b.metadata?.errorDetails).toContain("video:s1");
        expect(setStackPrimary(b, "s2").metadata?.content).toBe("blob:new-2");
    });

    test("audio slots, external link slot, loading slot and single video without slots", async () => {
        const audio: CanvasNodeData = {
            id: "a1", type: CanvasNodeType.Audio, title: "配音", position: { x: 0, y: 0 }, width: 320, height: 80,
            metadata: {
                status: "success", content: "blob:dead-a1", storageKey: "audio:a1", primaryAudioId: "a1",
                audios: [
                    { id: "a1", status: "success", content: "blob:dead-a1", storageKey: "audio:a1" },
                    { id: "a2", status: "success", content: "https://example.com/a2.mp3" },
                    { id: "a3", status: "loading", content: "" },
                ],
            },
        };
        const single: CanvasNodeData = { id: "v9", type: CanvasNodeType.Video, title: "单条", position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { status: "success", content: "blob:dead-9", storageKey: "video:s9" } };
        const [ra, rv] = await hydrateCanvasImages([audio, single], resolver({ "audio:a1": "blob:new-a1", "video:s9": "blob:new-9" }));
        expect(ra.metadata?.audios?.map((x) => x.content)).toEqual(["blob:new-a1", "https://example.com/a2.mp3", ""]);
        expect(ra.metadata?.audios?.[2].status).toBe("loading");
        expect(rv.metadata?.content).toBe("blob:new-9");
    });
});
