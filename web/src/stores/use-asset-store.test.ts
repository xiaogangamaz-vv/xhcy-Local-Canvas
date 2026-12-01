// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { beforeEach, describe, expect, test } from "bun:test";

import { insertPayloadForAsset } from "@/components/canvas/asset-picker-modal";
import { findDuplicateAsset, useAssetStore, type NewAsset } from "./use-asset-store";

// removeAsset schedules orphan cleanup through window.setTimeout; stub it out for the DOM-less test runtime.
if (typeof (globalThis as Record<string, unknown>).window === "undefined") {
    (globalThis as Record<string, unknown>).window = { setTimeout: () => 0 };
}

const store = () => useAssetStore.getState();

const imageAsset = (storageKey?: string, title = "图"): NewAsset => ({
    kind: "image",
    title,
    coverUrl: "",
    tags: [],
    data: { dataUrl: "blob:x", storageKey, width: 10, height: 10, bytes: 100, mimeType: "image/png" },
});

const audioAsset = (storageKey?: string): NewAsset => ({
    kind: "audio",
    title: "配音",
    coverUrl: "",
    tags: [],
    data: { url: "blob:audio", storageKey, bytes: 2048, mimeType: "audio/mpeg", durationMs: 3000 },
});

beforeEach(() => {
    useAssetStore.setState({ assets: [] });
});

describe("useAssetStore addAsset dedupe", () => {
    test("adds a new asset and returns its id", () => {
        const id = store().addAsset(imageAsset("image:1"));
        expect(id).toBeTruthy();
        expect(store().assets).toHaveLength(1);
        expect(store().assets[0]?.id).toBe(id);
    });

    test("same storageKey is a duplicate: no new entry, existing id returned", () => {
        const first = store().addAsset(imageAsset("image:1"));
        const second = store().addAsset(imageAsset("image:1", "另一个标题"));
        expect(second).toBe(first);
        expect(store().assets).toHaveLength(1);
    });

    test("same file re-uploaded under a new storageKey is NOT a duplicate", () => {
        store().addAsset(imageAsset("image:1"));
        store().addAsset(imageAsset("image:2"));
        expect(store().assets).toHaveLength(2);
    });

    test("media without a storageKey is never deduped", () => {
        store().addAsset(imageAsset(undefined));
        store().addAsset(imageAsset(undefined));
        expect(store().assets).toHaveLength(2);
    });

    test("text assets dedupe on identical content only", () => {
        const first = store().addAsset({ kind: "text", title: "甲", coverUrl: "", tags: [], data: { content: "同一段文案" } });
        const second = store().addAsset({ kind: "text", title: "乙", coverUrl: "", tags: [], data: { content: "同一段文案" } });
        expect(second).toBe(first);
        store().addAsset({ kind: "text", title: "丙", coverUrl: "", tags: [], data: { content: "另一段文案" } });
        expect(store().assets).toHaveLength(2);
    });

    test("findDuplicateAsset matches across kinds strictly", () => {
        store().addAsset(imageAsset("image:1"));
        expect(findDuplicateAsset(store().assets, audioAsset("image:1"))).toBeUndefined();
        expect(findDuplicateAsset(store().assets, imageAsset("image:1"))?.kind).toBe("image");
    });
});

describe("audio assets", () => {
    test("audio asset can be added, read back, and removed", () => {
        const id = store().addAsset(audioAsset("audio:1"));
        const saved = store().assets.find((asset) => asset.id === id);
        expect(saved?.kind).toBe("audio");
        if (saved?.kind === "audio") {
            expect(saved.data.url).toBe("blob:audio");
            expect(saved.data.storageKey).toBe("audio:1");
            expect(saved.data.durationMs).toBe(3000);
        }
        store().removeAsset(id);
        expect(store().assets).toHaveLength(0);
    });

    test("audio assets dedupe on storageKey like other media", () => {
        const first = store().addAsset(audioAsset("audio:1"));
        expect(store().addAsset(audioAsset("audio:1"))).toBe(first);
        expect(store().assets).toHaveLength(1);
    });

    test("insert payload for an audio asset targets an audio node", () => {
        const id = store().addAsset(audioAsset("audio:1"));
        const asset = store().assets.find((item) => item.id === id)!;
        const payload = insertPayloadForAsset(asset);
        expect(payload.kind).toBe("audio");
        if (payload.kind === "audio") {
            expect(payload.url).toBe("blob:audio");
            expect(payload.storageKey).toBe("audio:1");
            expect(payload.durationMs).toBe(3000);
        }
    });
});
