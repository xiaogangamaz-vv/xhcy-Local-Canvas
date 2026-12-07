// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { uploadMediaFile } from "./file-storage";

// Observe a promise's settlement without expect().rejects (本机 Bun 对 pending promise 的
// .rejects 会阻塞事件循环)；与 media-proxy-fallback.test.ts 的 track() 同一模式。
function track<T>(promise: Promise<T>) {
    const state = { settled: false, rejected: false, error: null as Error | null, value: undefined as T | undefined };
    const done = promise.then(
        (value) => {
            state.settled = true;
            state.value = value;
        },
        (error: Error) => {
            state.settled = true;
            state.rejected = true;
            state.error = error;
        },
    );
    return { state, done };
}

let fetchSpy: ReturnType<typeof spyOn> | null = null;

afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
});

describe("uploadMediaFile", () => {
    test("an HTTP error response is rejected instead of being stored as media", async () => {
        // fetch 不为 4xx/5xx 抛错：平台成片地址要鉴权时，无鉴权直下回 401 的 JSON 错误体，
        // 旧实现会把这段错误体当成视频存进节点（黑屏 0:00）。回归点：非 2xx 必须抛错。
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ error: { message: "unauthorized" } }), { status: 401, headers: { "content-type": "application/json" } }));
        const tracked = track(uploadMediaFile("https://ai.xhcyai.org/v1/video/generations/task-9/content", "video"));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toContain("401");
    });
});
