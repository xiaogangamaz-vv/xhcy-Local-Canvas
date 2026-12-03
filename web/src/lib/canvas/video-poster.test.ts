// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { classifyVideoPosterSource, videoPosterKey } from "./video-poster";

describe("videoPosterKey", () => {
    test("有 storageKey 时用 storageKey 作键（跨会话稳定）", () => {
        expect(videoPosterKey({ storageKey: "video:abc", content: "blob:http://localhost/1" })).toBe("video:abc");
    });

    test("只有远程 content 时用 url: 前缀的完整 URL 作键", () => {
        expect(videoPosterKey({ content: "https://cdn.example.com/v.mp4" })).toBe("url:https://cdn.example.com/v.mp4");
    });

    test("无 storageKey 无 content 时无键", () => {
        expect(videoPosterKey({})).toBeUndefined();
        expect(videoPosterKey(null)).toBeUndefined();
        expect(videoPosterKey(undefined)).toBeUndefined();
    });
});

describe("classifyVideoPosterSource", () => {
    test("有 storageKey 判 stored（本地 media 库）", () => {
        expect(classifyVideoPosterSource({ storageKey: "video:abc", content: "blob:http://localhost/1" })).toBe("stored");
    });

    test("http/https 直链判 remote（截帧取决于对方 CORS）", () => {
        expect(classifyVideoPosterSource({ content: "https://cdn.example.com/v.mp4" })).toBe("remote");
        expect(classifyVideoPosterSource({ content: "http://example.com/v.mp4" })).toBe("remote");
    });

    test("blob:/data: 判 direct（同源可截帧）", () => {
        expect(classifyVideoPosterSource({ content: "blob:http://localhost/xyz" })).toBe("direct");
        expect(classifyVideoPosterSource({ content: "data:video/mp4;base64,AAAA" })).toBe("direct");
    });

    test("什么都没有判 none", () => {
        expect(classifyVideoPosterSource({})).toBe("none");
        expect(classifyVideoPosterSource(null)).toBe("none");
    });
});
