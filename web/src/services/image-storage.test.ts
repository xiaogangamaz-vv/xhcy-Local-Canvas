// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { collectVideoPosterKeys } from "./image-storage";

describe("collectVideoPosterKeys (video poster orphan cleanup)", () => {
    test("keeps posters for stored videos referenced by nodes, assets and logs", () => {
        const keys = collectVideoPosterKeys({
            projects: [{ nodes: [{ id: "n1", type: "video", metadata: { storageKey: "video:aaa", content: "blob:x" } }] }],
            assets: [{ kind: "video", data: { storageKey: "video:bbb" } }],
            extra: [{ video: { storageKey: "video:ccc" } }],
        });
        expect([...keys].sort()).toEqual(["video:aaa", "video:bbb", "video:ccc"]);
    });

    test("keeps url-keyed posters for remote videos without a storageKey", () => {
        const keys = collectVideoPosterKeys({ nodes: [{ id: "n1", type: "video", metadata: { content: "https://cdn.example.com/a.mp4" } }] });
        expect([...keys]).toEqual(["url:https://cdn.example.com/a.mp4"]);
    });

    test("ignores images, audio and text content so their posters are collected as orphans", () => {
        const keys = collectVideoPosterKeys({
            nodes: [
                { id: "n1", type: "image", metadata: { storageKey: "image:aaa", content: "blob:y" } },
                { id: "n2", type: "audio", metadata: { storageKey: "audio:bbb", content: "blob:z" } },
                { id: "n3", type: "video", metadata: {} },
            ],
        });
        expect(keys.size).toBe(0);
    });
});
